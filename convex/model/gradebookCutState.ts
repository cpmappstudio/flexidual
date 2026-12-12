import type { Id, Doc } from "../_generated/dataModel";
import type { QueryCtx, MutationCtx } from "../_generated/server";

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
