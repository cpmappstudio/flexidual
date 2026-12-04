import { HOUR } from "@convex-dev/rate-limiter";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation } from "./functions";
import { getCurrentUserOrThrow } from "./users";
import {
  getCourseTaskAccess,
  requireOpenCourse,
  requireTaskManager,
} from "./model/courseTaskAccess";
import { canEditQuizQuestions, requireQuiz } from "./model/courseQuizzes";
import { deleteQuizImage } from "./model/courseQuizImages";
import { taskFileLimiter } from "./model/courseTaskFiles";
import { isValidQuizImage } from "../lib/course-quiz-images";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";

async function authorizeUpload(
  ctx: MutationCtx,
  classId: Id<"classes">,
  taskId?: Id<"courseTasks">,
) {
  const user = await getCurrentUserOrThrow(ctx);
  const course = await requireTaskManager(ctx, classId, user._id);
  await requireOpenCourse(ctx, course, Date.now());
  if (taskId !== undefined) {
    const task = await ctx.db.get("courseTasks", taskId);
    requireQuiz(task);
    if (task.classId !== classId) throw new ConvexError("PERMISSION_DENIED");
    if (!canEditQuizQuestions(task))
      throw new ConvexError("QUIZ_QUESTIONS_LOCKED");
  }
  return user;
}

export const reserve = internalMutation({
  args: {
    classId: v.id("classes"),
    taskId: v.optional(v.id("courseTasks")),
    contentType: v.string(),
    size: v.number(),
  },
  returns: v.id("courseQuizImages"),
  handler: async (ctx, args) => {
    const user = await authorizeUpload(ctx, args.classId, args.taskId);
    if (!isValidQuizImage({ type: args.contentType, size: args.size }))
      throw new ConvexError("INVALID_QUIZ_IMAGE");
    await taskFileLimiter.limit(ctx, "taskUploads", {
      key: user._id,
      throws: true,
    });
    await taskFileLimiter.limit(ctx, "taskUploadBytes", {
      key: user._id,
      count: args.size,
      throws: true,
    });
    const expiresAt = Date.now() + HOUR;
    const id = await ctx.db.insert("courseQuizImages", {
      ...args,
      uploadedBy: user._id,
      expiresAt,
    });
    await ctx.scheduler.runAt(expiresAt, internal.courseQuizImages.expire, {
      id,
    });
    return id;
  },
});

export const complete = internalMutation({
  args: { id: v.id("courseQuizImages"), storageId: v.id("_storage") },
  returns: v.object({ expiresAt: v.number(), serverNow: v.number() }),
  handler: async (ctx, { id, storageId }) => {
    const image = await ctx.db.get("courseQuizImages", id);
    if (
      !image ||
      image.questionId !== undefined ||
      image.storageId ||
      (image.expiresAt ?? 0) <= Date.now()
    )
      throw new ConvexError("INVALID_QUIZ_IMAGE");
    const user = await authorizeUpload(ctx, image.classId, image.taskId);
    if (image.uploadedBy !== user._id)
      throw new ConvexError("PERMISSION_DENIED");
    const meta = await ctx.db.system.get("_storage", storageId);
    if (
      !meta ||
      meta.size !== image.size ||
      (meta.contentType !== undefined && meta.contentType !== image.contentType)
    )
      throw new ConvexError("INVALID_QUIZ_IMAGE");
    await ctx.db.patch("courseQuizImages", id, { storageId });
    return { expiresAt: image.expiresAt!, serverNow: Date.now() };
  },
});

export const expire = internalMutation({
  args: { id: v.id("courseQuizImages") },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    const image = await ctx.db.get("courseQuizImages", id);
    if (
      image &&
      image.questionId === undefined &&
      (image.expiresAt ?? 0) <= Date.now()
    )
      await deleteQuizImage(ctx, id);
    return null;
  },
});

export const read = internalMutation({
  args: { id: v.id("courseQuizImages") },
  returns: v.object({ storageId: v.id("_storage"), contentType: v.string() }),
  handler: async (ctx, { id }) => {
    const user = await getCurrentUserOrThrow(ctx);
    const image = await ctx.db.get("courseQuizImages", id);
    if (!image?.storageId || !image.taskId || !image.questionId)
      throw new ConvexError("PERMISSION_DENIED");
    const [task, question] = await Promise.all([
      ctx.db.get("courseTasks", image.taskId),
      ctx.db.get("courseQuizQuestions", image.questionId),
    ]);
    requireQuiz(task);
    if (question?.taskId !== task._id || question.image?.id !== id)
      throw new ConvexError("PERMISSION_DENIED");
    const access = await getCourseTaskAccess(ctx, task, user._id);
    if (
      access.kind === "none" ||
      (access.kind === "student" && !access.recipient.quizAttempt)
    )
      throw new ConvexError("PERMISSION_DENIED");
    await taskFileLimiter.limit(ctx, "taskDownloadBytes", {
      key: user._id,
      count: image.size,
      throws: true,
    });
    return { storageId: image.storageId, contentType: image.contentType };
  },
});
