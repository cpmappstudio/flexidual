import { v } from "convex/values";
import { coursePeriodGroupsValidator } from "./academicPeriodGroups";
import {
  gradingConfigurationValidator,
  gradingPolicyValidator,
} from "./grading";
import { gradingWeightsValidator } from "./gradingWeights";
import { gradebookTotalValidator } from "./gradebook";

export const gradebookPublicationStatus = v.union(
  v.literal("preparing"),
  v.literal("ready"),
  v.literal("blocked"),
  v.literal("published"),
  v.literal("failed"),
);
const activityFields = {
  title: v.string(),
  startAt: v.number(),
  dueAt: v.optional(v.number()),
  category: v.optional(v.string()),
  categoryName: v.optional(v.string()),
  grading: gradingConfigurationValidator,
};
export const publicationActivity = v.union(
  v.object({
    ...activityFields,
    id: v.id("courseTasks"),
    source: v.literal("task"),
    quiz: v.boolean(),
  }),
  v.object({
    ...activityFields,
    id: v.id("courseGradebookColumns"),
    source: v.literal("manual"),
  }),
);
export const publicationCell = v.object({
  activityId: v.union(v.id("courseTasks"), v.id("courseGradebookColumns")),
  assigned: v.boolean(),
  points: v.union(v.number(), v.null()),
  institutionalPoints: v.optional(v.number()),
  comment: v.optional(v.string()),
  version: v.number(),
  submissionRevision: v.optional(v.number()),
  issue: v.optional(
    v.union(
      v.literal("pending"),
      v.literal("invalid"),
      v.literal("submission_changed"),
      v.literal("quiz_incomplete"),
      // Retained for stored reviews created before quiz closure stopped blocking cut publication.
      v.literal("quiz_unavailable"),
      v.literal("activity_unavailable"),
    ),
  ),
});
// Only the locked quiz review endpoint may expose the per-question breakdown to students.
export const storedPublicationCell = publicationCell.extend({
  quizPoints: v.optional(v.array(v.number())),
  automatic: v.optional(v.literal(true)),
  noAttempt: v.optional(v.literal(true)),
});
export const publicationContext = v.object({
  className: v.string(),
  periodName: v.union(v.string(), v.null()),
  groupName: v.union(v.string(), v.null()),
  policy: gradingPolicyValidator,
  weights: gradingWeightsValidator,
  periodGroups: v.optional(coursePeriodGroupsValidator),
});
export const gradebookPublicationFields = v.object({
  classId: v.id("classes"),
  schoolId: v.id("schools"),
  periodId: v.optional(v.id("academicPeriods")),
  groupId: v.union(v.string(), v.null()),
  context: publicationContext,
  activities: v.array(publicationActivity),
  operationId: v.string(),
  createdBy: v.id("users"),
  createdAt: v.number(),
  sourceRevision: v.optional(v.number()),
  rosterRevision: v.optional(v.number()),
  status: gradebookPublicationStatus,
  batch: v.number(),
  lastStudentId: v.optional(v.id("users")),
  legacyOffset: v.number(),
  processedStudents: v.number(),
  blockedStudents: v.number(),
  previousPublicationId: v.optional(v.id("courseGradebookPublications")),
  revision: v.number(),
  failure: v.optional(v.string()),
  publishedBy: v.optional(v.id("users")),
  publishedAt: v.optional(v.number()),
  notificationCursor: v.optional(v.id("users")),
  notificationsComplete: v.optional(v.boolean()),
});
export const gradebookPublicationResultFields = v.object({
  publicationId: v.id("courseGradebookPublications"),
  studentId: v.id("users"),
  studentName: v.string(),
  cells: v.array(storedPublicationCell),
  complete: v.boolean(),
  canPublish: v.boolean(),
  total: gradebookTotalValidator,
});
export const publicationDocument = gradebookPublicationFields.extend({
  _id: v.id("courseGradebookPublications"),
  _creationTime: v.number(),
});
export const publicationResultDocument =
  gradebookPublicationResultFields.extend({
    _id: v.id("courseGradebookPublicationResults"),
    _creationTime: v.number(),
  });
