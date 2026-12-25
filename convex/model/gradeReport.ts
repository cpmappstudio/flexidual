import { compareValues } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { calculateGradebookTotal } from "../../lib/gradebook";
import { getGradingCategories } from "../../lib/grading-weights";
import { toCivilDate } from "../../lib/time-zone";
import { getCoursePeriod } from "./academicPeriodGroups";
import { getCourseTeacherForGrade } from "./courseAssignments";
import {
  getStudentCourseGrades,
  type StudentCutGrade,
} from "./gradebookCutState";
import type { GradeReportContent } from "./gradeReportFields";
import { getStudentGrade } from "./membership";
import {
  listViewableStudentClasses,
  resolveStudentDashboardAccess,
} from "./studentDashboardAccess";

type ReportCourse = GradeReportContent["courses"][number];

/** Reports belong to administration and the student, never to a teacher. */
export async function resolveReportAccess(
  ctx: QueryCtx,
  args: { studentId?: string; orgSlug?: string },
) {
  const access = await resolveStudentDashboardAccess(ctx, args);
  const campus = access?.campus;
  if (!campus || !access.viewsAllCourses) return null;
  const school = await ctx.db.get("schools", campus.schoolId);
  if (!school) return null;
  const timeZone = campus.timeZone ?? school.timeZone ?? "UTC";
  return { ...access, campus, school, timeZone };
}
export type ReportAccess = NonNullable<
  Awaited<ReturnType<typeof resolveReportAccess>>
>;

/** The student's courses that have cuts, by academic period. */
export async function listReportPeriods(ctx: QueryCtx, access: ReportAccess) {
  const periods = new Map<
    Id<"academicPeriods">,
    {
      period: Doc<"academicPeriods">;
      groups: NonNullable<Doc<"academicPeriods">["groups"]>;
      courses: Doc<"classes">[];
    }
  >();
  for (const course of await listViewableStudentClasses(ctx, access)) {
    const period = await getCoursePeriod(ctx, course);
    if (!period?.groups) continue;
    const listed = periods.get(period._id);
    if (listed) listed.courses.push(course);
    else
      periods.set(period._id, {
        period,
        groups: period.groups,
        courses: [course],
      });
  }
  return [...periods.values()];
}
type ReportPeriod = Awaited<ReturnType<typeof listReportPeriods>>[number];

/** Everything the reports of a period can say, read once for all its cuts. */
export async function readReportCourses(
  ctx: QueryCtx,
  { groups, courses }: ReportPeriod,
  { student, campus }: ReportAccess,
) {
  const { code } = await getStudentGrade(
    ctx,
    student._id,
    campus.schoolId,
    campus._id,
  );
  const sources = await Promise.all(
    courses.map(async (course) => {
      const teacherId = getCourseTeacherForGrade(course, code);
      const [teacher, grades] = await Promise.all([
        teacherId ? ctx.db.get("users", teacherId) : null,
        getStudentCourseGrades(ctx, course._id, groups, student._id),
      ]);
      return { course, teacherName: teacher?.fullName ?? "", ...grades };
    }),
  );
  return sources.sort((first, second) =>
    first.course.name.localeCompare(second.course.name, "en", {
      numeric: true,
    }),
  );
}
type SourceCourse = Awaited<ReturnType<typeof readReportCourses>>[number];

/** The activities behind a cut's grade; none when it is only a final grade. */
function reportCategories(cut: StudentCutGrade): ReportCourse["categories"] {
  if (!cut) return [];
  const { published, result } = cut;
  const { policy, weights } = published.context;
  const cells = new Map(result.cells.map((cell) => [cell.activityId, cell]));
  const graded = published.activities.flatMap((activity) => {
    const cell = cells.get(activity.id);
    return cell?.assigned && cell.points !== null
      ? [{ activity, cell, points: cell.points }]
      : [];
  });
  const categories = getGradingCategories(weights).filter(({ category }) =>
    graded.some(({ activity }) => activity.category === category),
  );
  // The gradebook shares out the weight of the categories without activities.
  const applied = categories.reduce((sum, { weightBps }) => sum + weightBps, 0);
  return categories.map(({ category, name, weightBps }) => {
    const items = graded.filter(
      ({ activity }) => activity.category === category,
    );
    const { grade } = calculateGradebookTotal(
      items.map(({ activity, points }) => ({
        category,
        points,
        maxPoints: activity.grading.maxPoints,
        assigned: true,
      })),
      weights,
      policy,
    );
    return {
      category,
      ...(name ? { name } : {}),
      share: applied ? weightBps / applied : 0,
      average:
        grade === null ? null : { grade, decimalPlaces: policy.decimalPlaces },
      activities: items
        .map(({ activity, cell, points }) => ({
          title: activity.title,
          date: activity.dueAt ?? activity.startAt,
          points: cell.institutionalPoints ?? points,
          maxPoints:
            cell.institutionalPoints === undefined
              ? activity.grading.maxPoints
              : activity.grading.scaleMax,
          decimalPlaces: activity.grading.decimalPlaces,
        }))
        .sort((first, second) => first.date - second.date),
    };
  });
}

/** What one cut's report says about each course. */
export function reportCourses(
  sources: SourceCourse[],
  cutIndex: number,
): ReportCourse[] {
  return sources.map(({ course, teacherName, cuts, final }) => ({
    classId: course._id,
    name: course.name,
    teacherName,
    grades: cuts.slice(0, cutIndex + 1).map(
      (cut) =>
        cut && {
          grade: cut.grade,
          decimalPlaces: cut.published.context.policy.decimalPlaces,
        },
    ),
    final:
      final && cutIndex === cuts.length - 1
        ? {
            grade: final.total.grade,
            decimalPlaces: final.context.policy.decimalPlaces,
          }
        : null,
    categories: reportCategories(cuts[cutIndex]),
  }));
}

/** The courses a cut's report still waits for; the last one needs the finals. */
export const missingCourses = (
  courses: ReportCourse[],
  cutIndex: number,
  isFinal: boolean,
) =>
  courses.filter(
    (course) => !course.grades[cutIndex] || (isFinal && !course.final),
  );

/** The courses whose published grades are no longer those of the report. */
export function changedCourses(saved: ReportCourse[], current: ReportCourse[]) {
  const grades = (course?: ReportCourse) =>
    course && {
      grades: course.grades,
      final: course.final,
      categories: course.categories,
    };
  return current.filter((course) => {
    const before = saved.find(({ classId }) => classId === course.classId);
    // A new course matters once it has something to report.
    if (!before && course.grades.every((grade) => grade === null)) return false;
    return compareValues(grades(before), grades(course)) !== 0;
  });
}

export async function buildReportContent(
  ctx: QueryCtx,
  { student, campus, school, timeZone }: ReportAccess,
  { period, groups }: ReportPeriod,
  cutIndex: number,
  courses: ReportCourse[],
): Promise<GradeReportContent> {
  const grade = await getStudentGrade(ctx, student._id, school._id, campus._id);
  return {
    schoolName: school.name,
    campusName: campus.name,
    studentName: student.fullName,
    ...(grade.name ? { gradeName: grade.name } : {}),
    startDate: toCivilDate(period.startDate),
    endDate: toCivilDate(period.endDate),
    timeZone,
    cuts: groups.map(({ id, name, weightBps }) => ({ id, name, weightBps })),
    cutIndex,
    courses,
  };
}
