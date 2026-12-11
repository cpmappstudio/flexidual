import { ConvexError, v } from "convex/values";
import { query } from "./_generated/server";
import { mutation } from "./functions";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import {
  canAccessSchool,
  canManageInstitution,
  canViewCampusOperations,
  canViewInstitutionSettings,
} from "./permissions";
import { getCurrentUserOrThrow } from "./users";
import { rescheduleAbekaForSchool } from "./model/abekaScheduling";
import {
  getCourseGradingPolicy,
  gradingPolicyValidator,
} from "./model/grading";
import { DEFAULT_GRADING_POLICY, isValidGradingPolicy } from "../lib/grading";
import { canAccessClass } from "./permissions";
import { requireTaskManager } from "./model/courseTaskAccess";
import {
  getCourseGradingWeights,
  gradingWeightsUpdate,
  gradingWeightsValidator,
  assertInstitutionCategoriesRetained,
} from "./model/gradingWeights";
import {
  DEFAULT_SCHEDULE_END_MINUTES,
  DEFAULT_SCHEDULE_START_MINUTES,
  isValidScheduleWindow,
} from "../lib/academic-settings";
import { toCivilDate } from "../lib/time-zone";
import schema from "./schema";
import {
  academicPeriodGroupValidator,
  coursePeriodGroupsValidator,
  getCoursePeriodGroups,
  hasPeriodGroupReferences,
} from "./model/academicPeriodGroups";
import {
  academicPeriodDayCount,
  isValidAcademicPeriodGroups,
} from "../lib/academic-period-groups";

const periodValidator = schema.tables.academicPeriods.validator.extend({
  _id: v.id("academicPeriods"),
  _creationTime: v.number(),
  startDate: v.string(),
  endDate: v.string(),
});

const groupsInputValidator = v.optional(
  v.union(v.array(academicPeriodGroupValidator), v.null()),
);

function validatePeriod(name: string, startDate: string, endDate: string) {
  const normalizedName = name.trim();
  if (!normalizedName || normalizedName.length > 100) {
    throw new ConvexError("INVALID_ACADEMIC_PERIOD_NAME");
  }
  if (!academicPeriodDayCount(startDate, endDate)) {
    throw new ConvexError("INVALID_ACADEMIC_PERIOD");
  }
  return normalizedName;
}

async function hasPeriodOverlap(
  ctx: QueryCtx | MutationCtx,
  schoolId: Id<"schools">,
  startDate: string,
  endDate: string,
  excludeId?: Id<"academicPeriods">,
) {
  const periods = await ctx.db
    .query("academicPeriods")
    .withIndex("by_school_and_start", (q) => q.eq("schoolId", schoolId))
    .collect();
  return periods.some(
    (period) =>
      period._id !== excludeId &&
      toCivilDate(period.startDate) <= endDate &&
      toCivilDate(period.endDate) >= startDate,
  );
}

export const get = query({
  args: {
    schoolId: v.id("schools"),
    campusId: v.optional(v.id("campuses")),
  },
  returns: v.union(
    v.null(),
    v.object({
      periods: v.array(periodValidator),
      scheduleStartMinutes: v.number(),
      scheduleEndMinutes: v.number(),
      timeZone: v.optional(v.string()),
      institutionTimeZone: v.union(v.string(), v.null()),
    }),
  ),
  handler: async (ctx, args) => {
    const user = await getCurrentUserOrThrow(ctx);
    const school = await ctx.db.get(args.schoolId);
    if (!school) return null;

    const campus = args.campusId ? await ctx.db.get(args.campusId) : null;
    if (args.campusId) {
      if (!campus || campus.schoolId !== args.schoolId) {
        throw new ConvexError("INVALID_CAMPUS");
      }
    }

    const canRead = campus
      ? await canViewCampusOperations(ctx, user._id, campus._id, args.schoolId)
      : await canViewInstitutionSettings(ctx, user._id, args.schoolId);
    if (!canRead) {
      throw new ConvexError("PERMISSION_DENIED");
    }

    const periods = (
      await ctx.db
        .query("academicPeriods")
        .withIndex("by_school_and_start", (q) =>
          q.eq("schoolId", args.schoolId),
        )
        .collect()
    )
      .map((period) => ({
        ...period,
        startDate: toCivilDate(period.startDate),
        endDate: toCivilDate(period.endDate),
      }))
      .sort((a, b) => b.startDate.localeCompare(a.startDate));

    return {
      periods,
      scheduleStartMinutes:
        school.scheduleStartMinutes ?? DEFAULT_SCHEDULE_START_MINUTES,
      scheduleEndMinutes:
        school.scheduleEndMinutes ?? DEFAULT_SCHEDULE_END_MINUTES,
      timeZone: campus?.timeZone ?? school.timeZone,
      institutionTimeZone: school.timeZone ?? null,
    };
  },
});

export const getGradingPolicy = query({
  args: { schoolId: v.id("schools") },
  returns: v.union(gradingPolicyValidator, v.null()),
  handler: async (ctx, { schoolId }) => {
    const user = await getCurrentUserOrThrow(ctx);
    if (!(await canViewInstitutionSettings(ctx, user._id, schoolId)))
      throw new ConvexError("PERMISSION_DENIED");
    const school = await ctx.db.get("schools", schoolId);
    return school ? (school.gradingPolicy ?? DEFAULT_GRADING_POLICY) : null;
  },
});

export const getGradingForCourse = query({
  args: { classId: v.id("classes") },
  returns: gradingPolicyValidator.extend({
    periodGroups: v.optional(coursePeriodGroupsValidator),
  }),
  handler: async (ctx, { classId }) => {
    const user = await getCurrentUserOrThrow(ctx);
    const course = await requireTaskManager(ctx, classId, user._id);
    const [policy, periodGroups] = await Promise.all([
      getCourseGradingPolicy(ctx, course),
      getCoursePeriodGroups(ctx, course),
    ]);
    return { ...policy, ...(periodGroups ? { periodGroups } : {}) };
  },
});

export const updateGradingPolicy = mutation({
  args: { schoolId: v.id("schools"), policy: gradingPolicyValidator },
  returns: v.null(),
  handler: async (ctx, { schoolId, policy }) => {
    const user = await getCurrentUserOrThrow(ctx);
    if (!(await canManageInstitution(ctx, user._id, schoolId)))
      throw new ConvexError("PERMISSION_DENIED");
    const school = await ctx.db.get("schools", schoolId);
    if (!school) throw new ConvexError("INSTITUTION_NOT_FOUND");
    if (!isValidGradingPolicy(policy))
      throw new ConvexError("INVALID_GRADING_POLICY");
    const current = school.gradingPolicy;
    if (
      current?.scaleMax !== policy.scaleMax ||
      current.decimalPlaces !== policy.decimalPlaces ||
      current.defaultMaxPoints !== policy.defaultMaxPoints ||
      current.passingPercentage !== policy.passingPercentage
    )
      await ctx.db.patch("schools", schoolId, { gradingPolicy: policy });
    return null;
  },
});

export const getGradingWeights = query({
  args: { schoolId: v.id("schools") },
  returns: v.union(
    v.object({
      weights: v.union(gradingWeightsValidator, v.null()),
      version: v.number(),
    }),
    v.null(),
  ),
  handler: async (ctx, { schoolId }) => {
    const user = await getCurrentUserOrThrow(ctx);
    if (!(await canViewInstitutionSettings(ctx, user._id, schoolId)))
      throw new ConvexError("PERMISSION_DENIED");
    const school = await ctx.db.get("schools", schoolId);
    return school
      ? {
          weights: school.gradingWeights ?? null,
          version: school.gradingWeightsVersion ?? 0,
        }
      : null;
  },
});

export const getGradingWeightsForCourse = query({
  args: { classId: v.id("classes") },
  returns: v.object({
    weights: v.union(gradingWeightsValidator, v.null()),
    institutionalWeights: v.union(gradingWeightsValidator, v.null()),
    overridden: v.boolean(),
    version: v.number(),
  }),
  handler: async (ctx, { classId }) => {
    const user = await getCurrentUserOrThrow(ctx);
    const course = await ctx.db.get("classes", classId);
    if (!course) throw new ConvexError("CLASS_NOT_FOUND");
    if (!(await canAccessClass(ctx, user._id, course)))
      throw new ConvexError("PERMISSION_DENIED");
    return await getCourseGradingWeights(ctx, course);
  },
});

export const updateGradingWeights = mutation({
  args: {
    schoolId: v.id("schools"),
    weights: gradingWeightsValidator,
    expectedVersion: v.number(),
    replaceCategories: v.optional(v.boolean()),
  },
  returns: v.number(),
  handler: async (
    ctx,
    { schoolId, weights, expectedVersion, replaceCategories },
  ) => {
    const user = await getCurrentUserOrThrow(ctx);
    if (!(await canManageInstitution(ctx, user._id, schoolId)))
      throw new ConvexError("PERMISSION_DENIED");
    const school = await ctx.db.get("schools", schoolId);
    if (!school) throw new ConvexError("INSTITUTION_NOT_FOUND");
    const changes = gradingWeightsUpdate(
      school,
      weights,
      expectedVersion,
      replaceCategories,
    );
    await assertInstitutionCategoriesRetained(ctx, school, weights);
    if (Object.keys(changes).length)
      await ctx.db.patch("schools", schoolId, changes);
    return changes.gradingWeightsVersion ?? school.gradingWeightsVersion ?? 0;
  },
});

export const createPeriod = mutation({
  args: {
    schoolId: v.id("schools"),
    name: v.string(),
    startDate: v.string(),
    endDate: v.string(),
    groups: groupsInputValidator,
  },
  returns: v.id("academicPeriods"),
  handler: async (ctx, args) => {
    const user = await getCurrentUserOrThrow(ctx);
    const school = await ctx.db.get(args.schoolId);
    if (!school) throw new ConvexError("INSTITUTION_NOT_FOUND");
    if (!(await canManageInstitution(ctx, user._id, args.schoolId))) {
      throw new ConvexError("PERMISSION_DENIED");
    }

    const name = validatePeriod(args.name, args.startDate, args.endDate);
    if (
      args.groups &&
      !isValidAcademicPeriodGroups(args.startDate, args.endDate, args.groups)
    )
      throw new ConvexError("INVALID_ACADEMIC_PERIOD_GROUPS");
    if (
      await hasPeriodOverlap(ctx, args.schoolId, args.startDate, args.endDate)
    ) {
      throw new ConvexError("ACADEMIC_PERIOD_OVERLAP");
    }

    const periodId = await ctx.db.insert("academicPeriods", {
      schoolId: args.schoolId,
      name,
      startDate: args.startDate,
      endDate: args.endDate,
      ...(args.groups
        ? {
            groups: args.groups.map((group) => ({
              ...group,
              name: group.name.trim(),
            })),
          }
        : {}),
      createdAt: Date.now(),
      createdBy: user._id,
    });
    await rescheduleAbekaForSchool(ctx, args.schoolId);
    return periodId;
  },
});

export const updatePeriod = mutation({
  args: {
    id: v.id("academicPeriods"),
    name: v.string(),
    startDate: v.string(),
    endDate: v.string(),
    groups: groupsInputValidator,
    expectedGroupsVersion: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await getCurrentUserOrThrow(ctx);
    const period = await ctx.db.get(args.id);
    if (!period) throw new ConvexError("ACADEMIC_PERIOD_NOT_FOUND");
    if (!(await canManageInstitution(ctx, user._id, period.schoolId))) {
      throw new ConvexError("PERMISSION_DENIED");
    }

    const name = validatePeriod(args.name, args.startDate, args.endDate);
    if (
      await hasPeriodOverlap(
        ctx,
        period.schoolId,
        args.startDate,
        args.endDate,
        period._id,
      )
    ) {
      throw new ConvexError("ACADEMIC_PERIOD_OVERLAP");
    }

    const datesChanged =
      toCivilDate(period.startDate) !== args.startDate ||
      toCivilDate(period.endDate) !== args.endDate;
    if (datesChanged) {
      const classUsingPeriod = await ctx.db
        .query("classes")
        .withIndex("by_academic_period", (q) =>
          q.eq("academicPeriodId", period._id),
        )
        .first();
      if (classUsingPeriod) throw new ConvexError("ACADEMIC_PERIOD_IN_USE");
    }

    if (
      (args.groups !== undefined || (datesChanged && period.groups)) &&
      args.expectedGroupsVersion !== (period.groupsVersion ?? 0)
    )
      throw new ConvexError("ACADEMIC_PERIOD_GROUPS_CHANGED");
    const groups =
      args.groups === undefined
        ? period.groups
        : args.groups?.map((group) => ({
            ...group,
            name: group.name.trim(),
          }));
    if (
      groups &&
      !isValidAcademicPeriodGroups(args.startDate, args.endDate, groups)
    )
      throw new ConvexError("INVALID_ACADEMIC_PERIOD_GROUPS");
    const groupsChanged =
      (datesChanged && groups !== undefined) ||
      (period.groups?.length ?? 0) !== (groups?.length ?? 0) ||
      (groups ?? []).some((group, index) => {
        const previous = period.groups?.[index];
        return (
          previous?.id !== group.id ||
          previous.name !== group.name ||
          previous.endDate !== group.endDate ||
          previous.weightBps !== group.weightBps
        );
      });
    if (groupsChanged) {
      const retained = new Set(groups?.map((group) => group.id));
      for (const group of period.groups ?? []) {
        if (
          !retained.has(group.id) &&
          (await hasPeriodGroupReferences(ctx, period._id, group.id))
        )
          throw new ConvexError("ACADEMIC_PERIOD_GROUP_IN_USE");
      }
    }
    await ctx.db.patch("academicPeriods", period._id, {
      name,
      startDate: args.startDate,
      endDate: args.endDate,
      ...(groupsChanged
        ? { groups, groupsVersion: (period.groupsVersion ?? 0) + 1 }
        : {}),
    });
    if (datesChanged) await rescheduleAbekaForSchool(ctx, period.schoolId);
    return null;
  },
});

export const removePeriod = mutation({
  args: { id: v.id("academicPeriods") },
  returns: v.object({ deleted: v.boolean() }),
  handler: async (ctx, args) => {
    const user = await getCurrentUserOrThrow(ctx);
    const period = await ctx.db.get(args.id);
    if (!period) return { deleted: true };
    if (!(await canManageInstitution(ctx, user._id, period.schoolId))) {
      throw new ConvexError("PERMISSION_DENIED");
    }

    const classUsingPeriod = await ctx.db
      .query("classes")
      .withIndex("by_academic_period", (q) =>
        q.eq("academicPeriodId", period._id),
      )
      .first();
    if (classUsingPeriod || (await hasPeriodGroupReferences(ctx, period._id)))
      return { deleted: false };

    await ctx.db.delete(period._id);
    await rescheduleAbekaForSchool(ctx, period.schoolId);
    return { deleted: true };
  },
});

export const getScheduleWindow = query({
  args: {
    schoolId: v.id("schools"),
    campusId: v.optional(v.id("campuses")),
  },
  returns: v.union(
    v.null(),
    v.object({
      startMinutes: v.number(),
      endMinutes: v.number(),
      scopeType: v.union(v.literal("institution"), v.literal("campus")),
      institutionTimeZone: v.optional(v.string()),
      campusTimeZone: v.optional(v.string()),
      schedulingTimeZone: v.optional(v.string()),
    }),
  ),
  handler: async (ctx, args) => {
    const user = await getCurrentUserOrThrow(ctx);
    const school = await ctx.db.get(args.schoolId);
    if (!school) return null;
    if (!(await canAccessSchool(ctx, user._id, school._id))) {
      throw new ConvexError("PERMISSION_DENIED");
    }
    const campus = args.campusId ? await ctx.db.get(args.campusId) : null;
    if (args.campusId) {
      if (!campus || campus.schoolId !== school._id) {
        throw new ConvexError("INVALID_CAMPUS");
      }
    }
    return {
      startMinutes:
        school.scheduleStartMinutes ?? DEFAULT_SCHEDULE_START_MINUTES,
      endMinutes: school.scheduleEndMinutes ?? DEFAULT_SCHEDULE_END_MINUTES,
      scopeType: campus ? ("campus" as const) : ("institution" as const),
      institutionTimeZone: school.timeZone,
      campusTimeZone: campus?.timeZone,
      schedulingTimeZone: campus?.timeZone ?? school.timeZone,
    };
  },
});

export const updateScheduleWindow = mutation({
  args: {
    schoolId: v.id("schools"),
    startMinutes: v.number(),
    endMinutes: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await getCurrentUserOrThrow(ctx);
    const school = await ctx.db.get(args.schoolId);
    if (!school) throw new ConvexError("INSTITUTION_NOT_FOUND");
    if (!(await canManageInstitution(ctx, user._id, args.schoolId))) {
      throw new ConvexError("PERMISSION_DENIED");
    }
    if (!isValidScheduleWindow(args.startMinutes, args.endMinutes)) {
      throw new ConvexError("INVALID_SCHEDULE_WINDOW");
    }

    await ctx.db.patch(args.schoolId, {
      scheduleStartMinutes: args.startMinutes,
      scheduleEndMinutes: args.endMinutes,
    });
    return null;
  },
});
