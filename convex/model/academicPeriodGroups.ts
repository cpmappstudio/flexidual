import { ConvexError, v, type Infer } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import {
  getUtcDayRange,
  isValidTimeZone,
  toCivilDate,
} from "../../lib/time-zone";
import { acceptsFinalGrade, FINAL_GRADE_CATEGORY } from "../../lib/gradebook";
import { getCourseGradingSchool } from "./grading";
import { getClassTimeZone } from "./timeZone";

// Starts follow the previous end; storing both would allow gaps or overlaps.
export const academicPeriodGroupValidator = v.object({
  id: v.string(),
  name: v.string(),
  endDate: v.string(),
  weightBps: v.number(),
});

export const academicPeriodGroupsFields = {
  groups: v.optional(v.array(academicPeriodGroupValidator)),
  groupsVersion: v.optional(v.number()),
};

export const coursePeriodGroupsValidator = v.object({
  periodId: v.id("academicPeriods"),
  startDate: v.string(),
  endDate: v.string(),
  groups: v.array(academicPeriodGroupValidator),
  version: v.number(),
  timeZone: v.string(),
});
export const taskAcademicPeriodGroupValidator = v.object({
  periodId: v.id("academicPeriods"),
  groupId: v.string(),
});
export const taskAcademicPeriodGroupSelectionValidator =
  taskAcademicPeriodGroupValidator.extend({ version: v.number() });
export const taskAcademicPeriodGroupFields = {
  academicPeriodGroup: v.optional(taskAcademicPeriodGroupValidator),
};
export type CoursePeriodGroups = Infer<typeof coursePeriodGroupsValidator>;
export type TaskAcademicPeriodGroup = Infer<
  typeof taskAcademicPeriodGroupValidator
>;
export type TaskAcademicPeriodGroupSelection = Infer<
  typeof taskAcademicPeriodGroupSelectionValidator
>;

/** The course's academic period, or null when it is not its institution's. */
export async function getCoursePeriod(
  ctx: QueryCtx | MutationCtx,
  course: Doc<"classes">,
) {
  if (!course.academicPeriodId) return null;
  const period = await ctx.db.get("academicPeriods", course.academicPeriodId);
  const schoolId =
    course.schoolId ?? (await getCourseGradingSchool(ctx, course))._id;
  return period?.schoolId === schoolId ? period : null;
}

/** When the cuts whose grade is entered without activities end, if there are any. */
export async function getDirectGradeEndAt(
  ctx: QueryCtx,
  course: Doc<"classes">,
  timeZone: string,
) {
  if (!course.academicPeriodId) return undefined;
  const period = await ctx.db.get("academicPeriods", course.academicPeriodId);
  const group = period?.groups?.filter(acceptsFinalGrade).at(-1);
  return group && isValidTimeZone(timeZone)
    ? getUtcDayRange(group.endDate, timeZone).to
    : undefined;
}

export async function getCoursePeriodGroups(
  ctx: QueryCtx | MutationCtx,
  course: Doc<"classes">,
): Promise<CoursePeriodGroups | undefined> {
  if (!course.academicPeriodId) return undefined;
  const period = await getCoursePeriod(ctx, course);
  if (!period) throw new ConvexError("INVALID_ACADEMIC_PERIOD");
  if (!period.groups) return undefined;
  const timeZone = await getClassTimeZone(ctx, course);
  if (!timeZone || !isValidTimeZone(timeZone))
    throw new ConvexError("TIME_ZONE_REQUIRED");
  return {
    periodId: period._id,
    startDate: toCivilDate(period.startDate),
    endDate: toCivilDate(period.endDate),
    groups: period.groups,
    version: period.groupsVersion ?? 0,
    timeZone,
  };
}

export async function resolveTaskAcademicPeriodGroup(
  ctx: MutationCtx,
  course: Doc<"classes">,
  gradable: boolean,
  requested:
    | TaskAcademicPeriodGroup
    | TaskAcademicPeriodGroupSelection
    | undefined,
  task?: Doc<"courseTasks">,
): Promise<TaskAcademicPeriodGroup | undefined> {
  if (!gradable) {
    if (requested) throw new ConvexError("TASK_NOT_GRADABLE");
    return undefined;
  }
  if (task?.grading) {
    if (requested === undefined) return task.academicPeriodGroup;
    if (
      requested.periodId !== task.academicPeriodGroup?.periodId ||
      requested.groupId !== task.academicPeriodGroup.groupId
    )
      throw new ConvexError("TASK_PERIOD_GROUP_LOCKED");
  }
  const configuration = await getCoursePeriodGroups(ctx, course);
  if (!configuration) {
    if (requested) throw new ConvexError("ACADEMIC_PERIOD_GROUPS_CHANGED");
    return undefined;
  }
  if (!requested) throw new ConvexError("TASK_PERIOD_GROUP_REQUIRED");
  if (
    requested.periodId !== configuration.periodId ||
    ("version" in requested && requested.version !== configuration.version)
  )
    throw new ConvexError("ACADEMIC_PERIOD_GROUPS_CHANGED");
  const group = configuration.groups.find(({ id }) => id === requested.groupId);
  if (!group) throw new ConvexError("INVALID_TASK_PERIOD_GROUP");
  if (acceptsFinalGrade(group)) throw new ConvexError("CUT_HAS_FINAL_GRADE");
  // The cut may have been extended after its final grades were saved.
  const finals = await ctx.db
    .query("courseGradebookColumns")
    .withIndex("by_classId_and_category", (q) =>
      q.eq("classId", course._id).eq("category", FINAL_GRADE_CATEGORY),
    )
    .collect();
  if (
    finals.some(
      (column) => column.academicPeriodGroup?.groupId === requested.groupId,
    )
  )
    throw new ConvexError("CUT_HAS_FINAL_GRADE");
  return {
    periodId: configuration.periodId,
    groupId: requested.groupId,
  };
}

export async function hasPeriodGroupReferences(
  ctx: QueryCtx | MutationCtx,
  periodId: Id<"academicPeriods">,
  groupId?: string,
) {
  const task = await ctx.db
    .query("courseTasks")
    .withIndex("by_academic_period_group", (q) =>
      groupId === undefined
        ? q.eq("academicPeriodGroup.periodId", periodId)
        : q
            .eq("academicPeriodGroup.periodId", periodId)
            .eq("academicPeriodGroup.groupId", groupId),
    )
    .first();
  if (task) return true;
  const column = await ctx.db
    .query("courseGradebookColumns")
    .withIndex("by_periodId_and_groupId", (q) =>
      groupId === undefined
        ? q.eq("academicPeriodGroup.periodId", periodId)
        : q
            .eq("academicPeriodGroup.periodId", periodId)
            .eq("academicPeriodGroup.groupId", groupId),
    )
    .first();
  if (column) return true;
  return !!(await ctx.db
    .query("courseGradebookPublications")
    .withIndex("by_periodId_and_status_and_groupId", (q) => {
      const scope = q.eq("periodId", periodId).eq("status", "published");
      return groupId === undefined ? scope : scope.eq("groupId", groupId);
    })
    .first());
}
