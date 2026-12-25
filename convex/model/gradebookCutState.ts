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

/** The latest published cut and what it says about a student. */
async function getStudentCut(
  ctx: QueryCtx,
  classId: Id<"classes">,
  groupId: string | null,
  studentId: Id<"users">,
) {
  const published = await latestPublished(ctx, classId, groupId);
  return (
    published && {
      published,
      result: await getStudentCutResult(ctx, published, studentId),
    }
  );
}

/** A student's grade in a published cut, with the cut it belongs to. */
export async function getStudentCutGrade(
  ctx: QueryCtx,
  classId: Id<"classes">,
  groupId: string | null,
  studentId: Id<"users">,
) {
  const cut = await getStudentCut(ctx, classId, groupId, studentId);
  const grade = cut?.result?.total.grade ?? null;
  return cut?.result && grade !== null
    ? { published: cut.published, result: cut.result, grade }
    : null;
}
export type StudentCutGrade = Awaited<ReturnType<typeof getStudentCutGrade>>;

export function latestPublishedFinal(ctx: QueryCtx, classId: Id<"classes">) {
  return ctx.db
    .query("courseGradebookFinals")
    .withIndex("by_classId_and_status", (q) =>
      q.eq("classId", classId).eq("status", "published"),
    )
    .order("desc")
    .first();
}

export async function getStudentFinal(
  ctx: QueryCtx,
  classId: Id<"classes">,
  studentId: Id<"users">,
) {
  const final = await latestPublishedFinal(ctx, classId);
  if (!final) return null;
  const result = await ctx.db
    .query("courseGradebookFinalResults")
    .withIndex("by_finalId_and_studentId", (q) =>
      q.eq("finalId", final._id).eq("studentId", studentId),
    )
    .unique();
  return result?.total
    ? { ...final, total: result.total, contributions: result.contributions }
    : null;
}

/** A student's grade in every cut of a course, and the final they add up to. */
export async function getStudentCourseGrades(
  ctx: QueryCtx,
  classId: Id<"classes">,
  groups: { id: string }[],
  studentId: Id<"users">,
) {
  const [cuts, final] = await Promise.all([
    Promise.all(
      groups.map(({ id }) => getStudentCutGrade(ctx, classId, id, studentId)),
    ),
    getStudentFinal(ctx, classId, studentId),
  ]);
  // Correcting a cut leaves the old final published until the new one is ready.
  const isCurrent = cuts.every(
    (cut) =>
      cut &&
      final?.contributions.some(
        ({ groupId, grade, scaleMax }) =>
          groupId === cut.published.groupId &&
          grade === cut.grade &&
          scaleMax === cut.published.context.policy.scaleMax,
      ),
  );
  return { cuts, final: isCurrent ? final : null };
}

function taskCutGrade(
  cut: Doc<"courseGradebookPublications">,
  result: Awaited<ReturnType<typeof getStudentCutResult>>,
  task: Doc<"courseTasks">,
) {
  const cell = result?.cells.find(
    (c) => c.activityId === task._id && c.assigned,
  );
  return { cell, publishedBy: cut.publishedBy!, publishedAt: cut.publishedAt! };
}

export async function getTaskCutGrade(
  ctx: QueryCtx,
  task: Doc<"courseTasks">,
  studentId: Id<"users">,
  publication?: Doc<"courseGradebookPublications"> | null,
) {
  const cut =
    publication === undefined ? await getTaskCut(ctx, task) : publication;
  return (
    cut &&
    taskCutGrade(cut, await getStudentCutResult(ctx, cut, studentId), task)
  );
}

/**
 * Reads the grade a student sees for an activity, unless it is for older work.
 * Activities of the same cut share its publication and result.
 */
export function createPublishedGradeReader(ctx: QueryCtx) {
  const cuts = new Map<string, ReturnType<typeof getStudentCut>>();
  return async (
    task: Doc<"courseTasks">,
    recipient: Doc<"courseTaskRecipients">,
  ) => {
    if (!task.grading) return null;
    const { studentId } = recipient;
    const groupId = task.academicPeriodGroup?.groupId ?? null;
    const key = `${task.classId}:${groupId}:${studentId}`;
    if (!cuts.has(key))
      cuts.set(key, getStudentCut(ctx, task.classId, groupId, studentId));
    const cut = await cuts.get(key);
    const { published, needsReview } = projectGradeEditorState(
      quizTaskForRecipient(task, recipient),
      // Once the cut is published, only its copy of the grade counts.
      cut ? null : await findTaskGrade(ctx, task._id, studentId),
      recipient.submissionRevision,
      false,
      cut && taskCutGrade(cut.published, cut.result, task),
    );
    return needsReview ? null : published;
  };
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
