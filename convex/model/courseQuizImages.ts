import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { isValidQuizImageAlt } from "../../lib/course-quiz-images";

export async function deleteQuizImage(
  ctx: MutationCtx,
  id: Id<"courseQuizImages">,
) {
  const image = await ctx.db.get("courseQuizImages", id);
  if (!image) return;
  if (image.storageId) await ctx.storage.delete(image.storageId);
  await ctx.db.delete("courseQuizImages", id);
}

export async function attachQuizImage(
  ctx: MutationCtx,
  task: Doc<"courseTasks">,
  questionId: Id<"courseQuizQuestions">,
  image: { id: Id<"courseQuizImages">; alt?: string },
  userId: Id<"users">,
) {
  const file = await ctx.db.get("courseQuizImages", image.id);
  if (
    !isValidQuizImageAlt(image.alt) ||
    !file?.storageId ||
    file.classId !== task.classId ||
    (file.taskId !== undefined && file.taskId !== task._id) ||
    (file.questionId !== undefined
      ? file.questionId !== questionId
      : file.uploadedBy !== userId || (file.expiresAt ?? 0) <= Date.now())
  )
    throw new ConvexError("INVALID_QUIZ_IMAGE");
  if (file.questionId === undefined)
    await ctx.db.patch("courseQuizImages", image.id, {
      taskId: task._id,
      questionId,
      expiresAt: undefined,
    });
}
