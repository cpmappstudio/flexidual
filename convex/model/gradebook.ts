import { v } from "convex/values";
import {
  gradingPolicyValidator,
  gradingConfigurationValidator,
} from "./grading";

const activityFields = {
  title: v.string(),
  category: v.optional(v.string()),
  categoryName: v.optional(v.string()),
  startAt: v.number(),
  dueAt: v.optional(v.number()),
  maxPoints: v.number(),
  decimalPlaces: v.number(),
};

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
  manualPreview: v.optional(v.literal(true)),
  activities: v.array(
    v.union(
      v.object({
        ...activityFields,
        id: v.id("courseTasks"),
        quiz: v.boolean(),
      }),
      v.object({
        ...activityFields,
        id: v.id("courseGradebookColumns"),
        quiz: v.literal(false),
        manual: v.literal(true),
        version: v.number(),
        grading: gradingConfigurationValidator,
      }),
    ),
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
          version: v.optional(v.number()),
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
