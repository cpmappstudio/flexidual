import { ConvexError, v } from "convex/values";
import { query, type QueryCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { mutation } from "./functions";
import {
  buildReportContent,
  changedCourses,
  listReportPeriods,
  missingCourses,
  readReportCourses,
  reportCourses,
  resolveReportAccess,
  type ReportAccess,
} from "./model/gradeReport";
import { gradeReportContent } from "./model/gradeReportFields";
import {
  managesStudent,
  studentDashboardTargetValidator,
} from "./model/studentDashboardAccess";
import { getSchoolLogoUrl } from "./schools";
import { todayInTimeZone } from "../lib/time-zone";

const cutArgs = {
  studentId: v.id("users"),
  orgSlug: v.string(),
  periodId: v.id("academicPeriods"),
  groupId: v.string(),
};
const courseName = v.object({ name: v.string(), teacherName: v.string() });

/** Administration sees the reports of its institution, not of a former one. */
const canViewPeriod = (access: ReportAccess, schoolId?: Id<"schools">) =>
  !managesStudent(access) || schoolId === access.school._id;

export const list = query({
  args: studentDashboardTargetValidator.fields,
  returns: v.array(
    v.object({
      periodId: v.id("academicPeriods"),
      periodName: v.string(),
      groupId: v.string(),
      name: v.string(),
      isFinal: v.boolean(),
      endDate: v.string(),
      timeZone: v.string(),
      report: v.union(
        v.null(),
        v.object({ id: v.id("studentGradeReports"), generatedAt: v.number() }),
      ),
      // Only for administration, who generates and updates.
      grades: v.union(
        v.null(),
        v.object({
          published: v.number(),
          missing: v.array(courseName),
          changed: v.array(v.string()),
        }),
      ),
    }),
  ),
  handler: async (ctx, args) => {
    const access = await resolveReportAccess(ctx, args);
    if (!access) return [];
    const [periods, saved] = await Promise.all([
      listReportPeriods(ctx, access),
      ctx.db
        .query("studentGradeReports")
        .withIndex("by_studentId_and_periodId_and_groupId", (q) =>
          q.eq("studentId", access.student._id),
        )
        .collect(),
    ]);
    const summary = (report: (typeof saved)[number] | undefined) =>
      report ? { id: report._id, generatedAt: report.generatedAt } : null;
    const current = await Promise.all(
      periods.map(async (reportPeriod) => {
        const { period, groups } = reportPeriod;
        const sources = managesStudent(access)
          ? await readReportCourses(ctx, reportPeriod, access)
          : null;
        return groups.map((group, index) => {
          const report = saved.find(
            (row) => row.periodId === period._id && row.groupId === group.id,
          );
          const isFinal = index === groups.length - 1;
          const courses = sources && reportCourses(sources, index);
          const missing = courses && missingCourses(courses, index, isFinal);
          return {
            periodId: period._id,
            periodName: period.name,
            groupId: group.id,
            name: group.name,
            isFinal,
            endDate: group.endDate,
            timeZone: access.timeZone,
            report: summary(report),
            grades:
              courses && missing
                ? {
                    published: courses.filter((course) => course.grades[index])
                      .length,
                    missing: missing.map(({ name, teacherName }) => ({
                      name,
                      teacherName,
                    })),
                    changed: report
                      ? changedCourses(report.content.courses, courses).map(
                          (course) => course.name,
                        )
                      : [],
                  }
                : null,
          };
        });
      }),
    );
    const listed = new Set(
      current.flat().map(({ periodId, groupId }) => `${periodId}:${groupId}`),
    );
    // A report outlives the student's enrollment in the courses of its period.
    const past = await Promise.all(
      saved
        .filter((row) => !listed.has(`${row.periodId}:${row.groupId}`))
        .map(async (row) => {
          const { cuts, cutIndex, endDate, timeZone } = row.content;
          const period = await ctx.db.get("academicPeriods", row.periodId);
          if (!canViewPeriod(access, period?.schoolId)) return null;
          return {
            periodId: row.periodId,
            periodName: period?.name ?? "",
            groupId: row.groupId,
            name: cuts[cutIndex].name,
            isFinal: cutIndex === cuts.length - 1,
            endDate,
            timeZone,
            report: summary(row),
            grades: null,
          };
        }),
    );
    return [...current.flat(), ...past.filter((report) => report !== null)];
  },
});

export const get = query({
  args: {
    ...studentDashboardTargetValidator.fields,
    reportId: v.id("studentGradeReports"),
  },
  returns: v.union(
    v.null(),
    v.object({
      content: gradeReportContent,
      generatedAt: v.number(),
      logoUrl: v.union(v.string(), v.null()),
    }),
  ),
  handler: async (ctx, { reportId, ...target }) => {
    const access = await resolveReportAccess(ctx, target);
    const report = await ctx.db.get("studentGradeReports", reportId);
    if (!access || report?.studentId !== access.student._id) return null;
    const period = await ctx.db.get("academicPeriods", report.periodId);
    if (!canViewPeriod(access, period?.schoolId)) return null;
    return {
      content: report.content,
      generatedAt: report.generatedAt,
      logoUrl: period && (await getSchoolLogoUrl(ctx, period.schoolId)),
    };
  },
});

/** The report of a cut with the grades published now. */
async function readCurrentReport(
  ctx: QueryCtx,
  {
    periodId,
    groupId,
    ...target
  }: {
    studentId: Id<"users">;
    orgSlug: string;
    periodId: Id<"academicPeriods">;
    groupId: string;
  },
) {
  const access = await resolveReportAccess(ctx, target);
  if (!access || !managesStudent(access))
    throw new ConvexError("PERMISSION_DENIED");
  const period = (await listReportPeriods(ctx, access)).find(
    ({ period }) => period._id === periodId,
  );
  const cutIndex =
    period?.groups.findIndex((group) => group.id === groupId) ?? -1;
  if (!period || cutIndex < 0)
    throw new ConvexError("ACADEMIC_PERIOD_GROUPS_CHANGED");
  const courses = reportCourses(
    await readReportCourses(ctx, period, access),
    cutIndex,
  );
  return {
    access,
    endDate: period.groups[cutIndex].endDate,
    content: await buildReportContent(ctx, access, period, cutIndex, courses),
  };
}

export const preview = query({
  args: cutArgs,
  returns: v.object({
    content: gradeReportContent,
    logoUrl: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, args) => {
    const { access, content } = await readCurrentReport(ctx, args);
    return {
      content,
      logoUrl: await getSchoolLogoUrl(ctx, access.school._id),
    };
  },
});

export const generate = mutation({
  args: cutArgs,
  returns: v.id("studentGradeReports"),
  handler: async (ctx, args) => {
    const { access, content, endDate } = await readCurrentReport(ctx, args);
    if (todayInTimeZone(content.timeZone) <= endDate)
      throw new ConvexError("GRADE_REPORT_CUT_OPEN");
    const { courses, cuts, cutIndex } = content;
    if (missingCourses(courses, cutIndex, cutIndex === cuts.length - 1).length)
      throw new ConvexError("GRADE_REPORT_INCOMPLETE");
    const { studentId, periodId, groupId } = args;
    const report = {
      content,
      generatedAt: Date.now(),
      generatedBy: access.viewer._id,
    };
    const existing = await ctx.db
      .query("studentGradeReports")
      .withIndex("by_studentId_and_periodId_and_groupId", (q) =>
        q
          .eq("studentId", studentId)
          .eq("periodId", periodId)
          .eq("groupId", groupId),
      )
      .unique();
    if (existing) {
      await ctx.db.patch("studentGradeReports", existing._id, report);
      return existing._id;
    }
    return ctx.db.insert("studentGradeReports", {
      studentId,
      periodId,
      groupId,
      ...report,
    });
  },
});
