import { v } from "convex/values";
import { publicationContext } from "./gradebookPublicationFields";
import type { Doc } from "../_generated/dataModel";

export const finalSource = v.object({
  publicationId: v.id("courseGradebookPublications"),
  groupId: v.union(v.string(), v.null()),
  scaleMax: v.number(),
});
export const finalContribution = v.object({
  groupId: v.union(v.string(), v.null()),
  grade: v.number(),
  scaleMax: v.number(),
});
export const finalTotal = v.object({
  percentage: v.number(),
  grade: v.number(),
});
export const gradebookFinalFields = v.object({
  classId: v.id("classes"),
  triggerPublicationId: v.id("courseGradebookPublications"),
  context: publicationContext,
  sources: v.array(finalSource),
  status: v.union(
    v.literal("preparing"),
    v.literal("blocked"),
    v.literal("failed"),
    v.literal("published"),
  ),
  sourcesComplete: v.boolean(),
  lastStudentId: v.optional(v.id("users")),
  legacyOffset: v.number(),
  processedStudents: v.number(),
  batch: v.number(),
  createdAt: v.number(),
  publishedAt: v.optional(v.number()),
  failure: v.optional(v.string()),
  blockedGroupId: v.optional(v.union(v.string(), v.null())),
  blockedStudentId: v.optional(v.id("users")),
  notificationCursor: v.optional(v.id("users")),
  notificationsComplete: v.optional(v.boolean()),
});
export const gradebookFinalResultFields = v.object({
  finalId: v.id("courseGradebookFinals"),
  studentId: v.id("users"),
  studentName: v.string(),
  contributions: v.array(finalContribution),
  total: v.union(v.null(), finalTotal),
});
export const finalSummary = v.object({
  failure: v.optional(v.string()),
  blockedGroupId: v.optional(v.union(v.string(), v.null())),
  blockedStudentId: v.optional(v.id("users")),
  id: v.id("courseGradebookFinals"),
  status: gradebookFinalFields.fields.status,
  publishedAt: v.optional(v.number()),
  processedStudents: v.number(),
});

export function summarizeFinal(row: Doc<"courseGradebookFinals">) {
  return {
    id: row._id,
    status: row.status,
    publishedAt: row.publishedAt,
    processedStudents: row.processedStudents,
    ...(row.failure ? { failure: row.failure } : {}),
    ...(row.blockedGroupId !== undefined
      ? { blockedGroupId: row.blockedGroupId }
      : {}),
    ...(row.blockedStudentId ? { blockedStudentId: row.blockedStudentId } : {}),
  };
}
