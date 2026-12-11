import { v } from "convex/values";
import { gradingPolicyValidator } from "./grading";
import { gradingCategoryValidator } from "./gradingWeights";

export const gradebookTotalValidator = v.object({
  percentage: v.union(v.number(), v.null()),
  grade: v.union(v.number(), v.null()),
  provisional: v.boolean(),
  reason: v.optional(
    v.union(
      v.literal("empty"),
      v.literal("weights"),
      v.literal("uncategorized"),
      v.literal("invalid"),
    ),
  ),
});

export const gradebookResponseValidator = v.object({
  groups: v.array(v.object({ id: v.string(), name: v.string() })),
  groupId: v.union(v.string(), v.null()),
  periodName: v.union(v.string(), v.null()),
  ungroupedAvailable: v.boolean(),
  timeZone: v.string(),
  policy: gradingPolicyValidator,
  activities: v.array(
    v.object({
      id: v.id("courseTasks"),
      title: v.string(),
      quiz: v.boolean(),
      category: v.optional(gradingCategoryValidator),
      startAt: v.number(),
      dueAt: v.optional(v.number()),
      maxPoints: v.number(),
      decimalPlaces: v.number(),
    }),
  ),
  rows: v.array(
    v.object({
      studentId: v.id("users"),
      scores: v.record(
        v.string(),
        v.object({
          points: v.union(v.number(), v.null()),
          comment: v.optional(v.string()),
          assigned: v.boolean(),
          hasDraft: v.boolean(),
          needsReview: v.boolean(),
          availableAt: v.optional(v.number()),
        }),
      ),
      total: gradebookTotalValidator,
    }),
  ),
  pageIndex: v.number(),
  pageSize: v.number(),
  hasNext: v.boolean(),
  tooManyActivities: v.boolean(),
});
