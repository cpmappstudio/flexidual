import { ConvexError } from "convex/values";
import type { Id, Doc } from "../_generated/dataModel";
import type { QueryCtx, MutationCtx } from "../_generated/server";
import { quizTaskForRecipient } from "../../lib/course-quizzes";
import { findTaskGrade, projectGradeEditorState } from "./grading";

export async function activePublication(ctx: QueryCtx, classId: Id<"classes">) {
  for (const status of ["preparing", "ready"] as const) {
    const record = await ctx.db
      .query("courseGradebookPublications")
      .withIndex("by_classId_and_status", (q) =>
        q.eq("classId", classId).eq("status", status),
      )
      .unique();
    if (record) return record;
  }
  return null;
}

export async function latestPublished(
  ctx: QueryCtx,
  classId: Id<"classes">,
  groupId: string | null,
) {
  return ctx.db
    .query("courseGradebookPublications")
    .withIndex("by_classId_and_groupId_and_status", (q) =>
      q.eq("classId", classId).eq("groupId", groupId).eq("status", "published"),
    )
    .order("desc")
    .first();
}

export function getTaskCut(ctx: QueryCtx, task: Doc<"courseTasks">) {
  return latestPublished(
    ctx,
    task.classId,
    task.academicPeriodGroup?.groupId ?? null,
  );
}

export async function requireIndividualPublication(
  ctx: QueryCtx,
  task: Doc<"courseTasks">,
) {
  if (await getTaskCut(ctx, task))
    throw new ConvexError("GRADEBOOK_CUT_PUBLISHED");
}

export async function getStudentCutResult(
  ctx: QueryCtx,
  cut: Pick<Doc<"courseGradebookPublications">, "_id"> | null,
  studentId: Id<"users">,
) {
  if (!cut) return null;
  const row = await ctx.db
    .query("courseGradebookPublicationResults")
    .withIndex("by_publicationId_and_studentId", (q) =>
      q.eq("publicationId", cut._id).eq("studentId", studentId),
    )
    .unique();
  return row?.complete && row.canPublish ? row : null;
}

export async function getTaskCutGrade(
  ctx: QueryCtx,
  task: Doc<"courseTasks">,
  studentId: Id<"users">,
  publication?: Doc<"courseGradebookPublications"> | null,
) {
  const cut =
    publication === undefined ? await getTaskCut(ctx, task) : publication;
  if (!cut) return null;
  const result = await getStudentCutResult(ctx, cut, studentId);
  const cell = result?.cells.find(
    (c) => c.activityId === task._id && c.assigned,
  );
  return { cell, publishedBy: cut.publishedBy!, publishedAt: cut.publishedAt! };
}

/** The grade the student sees for an activity, unless it is for older work. */
export async function getPublishedTaskGrade(
  ctx: QueryCtx,
  task: Doc<"courseTasks">,
  recipient: Doc<"courseTaskRecipients">,
) {
  if (!task.grading) return null;
  const [grade, cut] = await Promise.all([
    findTaskGrade(ctx, task._id, recipient.studentId),
    getTaskCutGrade(ctx, task, recipient.studentId),
  ]);
  const { published, needsReview } = projectGradeEditorState(
    quizTaskForRecipient(task, recipient),
    grade,
    recipient.submissionRevision,
    false,
    cut,
  );
  return needsReview ? null : published;
}

export function getCutState(
  ctx: QueryCtx,
  classId: Id<"classes">,
  groupId: string | null,
) {
  return ctx.db
    .query("courseGradebookCutStates")
    .withIndex("by_classId_and_groupId", (q) =>
      q.eq("classId", classId).eq("groupId", groupId),
    )
    .unique();
}

export async function ensureCutState(
  ctx: MutationCtx,
  classId: Id<"classes">,
  groupId: string | null,
) {
  const state = await getCutState(ctx, classId, groupId);
  if (state) return state;
  const id = await ctx.db.insert("courseGradebookCutStates", {
    classId,
    groupId,
    sourceRevision: 0,
  });
  return (await ctx.db.get("courseGradebookCutStates", id))!;
}

export async function rememberPublishedCut(
  ctx: MutationCtx,
  publication: Doc<"courseGradebookPublications">,
) {
  // The null-group row also holds roster changes shared by all cuts.
  const roster = await ensureCutState(ctx, publication.classId, null);
  if ((publication.rosterRevision ?? 0) > (roster.rosterRevision ?? 0))
    await ctx.db.patch("courseGradebookCutStates", roster._id, {
      rosterRevision: publication.rosterRevision,
    });
  const state = await ensureCutState(
    ctx,
    publication.classId,
    publication.groupId,
  );
  if ((state.publishedCreatedAt ?? -1) > publication._creationTime) return;
  await ctx.db.patch("courseGradebookCutStates", state._id, {
    sourceRevision: Math.max(
      state.sourceRevision,
      publication.sourceRevision ?? 0,
    ),
    publicationId: publication._id,
    periodId: publication.periodId,
    publishedCreatedAt: publication._creationTime,
  });
}
