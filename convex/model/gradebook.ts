import { v } from "convex/values";
import { gradingWeightsValidator } from "./gradingWeights";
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

export const gradebookScoreValidator = v.object({
  points: v.union(v.number(), v.null()),
  comment: v.optional(v.string()),
  assigned: v.boolean(),
  hasDraft: v.boolean(),
  publishedPoints: v.optional(v.number()),
  needsReview: v.boolean(),
  issue: v.optional(v.string()),
  availableAt: v.optional(v.number()),
  version: v.optional(v.number()),
});

export const gradebookCellRequest = v.object({
  studentId: v.id("users"),
  activityId: v.union(v.id("courseTasks"), v.id("courseGradebookColumns")),
});
export const gradebookCellValidator = gradebookCellRequest.extend({
  score: gradebookScoreValidator,
  publishedGrade: v.optional(v.number()),
  previous: v.optional(
    v.object({
      points: v.number(),
      comment: v.optional(v.string()),
      newSubmission: v.optional(v.boolean()),
    }),
  ),
  contribution: v.object({
    category: v.optional(v.string()),
    points: v.union(v.number(), v.null()),
    maxPoints: v.number(),
    assigned: v.boolean(),
  }),
});

export const gradebookResponseValidator = v.object({
  groups: v.array(v.object({ id: v.string(), name: v.string() })),
  groupId: v.union(v.string(), v.null()),
  periodName: v.union(v.string(), v.null()),
  ungroupedAvailable: v.boolean(),
  timeZone: v.string(),
  closed: v.optional(v.boolean()),
  // The cut takes final grades: neither activities nor columns.
  finalGradeOnly: v.optional(v.boolean()),
  finalGradeAvailable: v.optional(v.boolean()),
  policy: gradingPolicyValidator,
  weights: v.union(gradingWeightsValidator, v.null()),
  cellBatches: v.array(v.array(gradebookCellRequest)),
  cells: v.array(gradebookCellValidator),
  activities: v.array(
    v.union(
      v.object({
        ...activityFields,
        id: v.id("courseTasks"),
        quiz: v.boolean(),
        released: v.boolean(),
        categoryVersion: v.optional(v.number()),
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
      scores: v.record(v.string(), gradebookScoreValidator),
      total: gradebookTotalValidator,
    }),
  ),
  pageIndex: v.number(),
  pageSize: v.number(),
  hasNext: v.boolean(),
  tooManyActivities: v.boolean(),
});
