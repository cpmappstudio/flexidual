import { isCourseTeacher } from "./model/courseAssignments";
import { MAX_TASK_SUBMISSION_FILES } from "../lib/course-task-files";
import {
  MAX_QUIZ_QUESTIONS,
  quizTaskForRecipient,
} from "../lib/course-quizzes";
import {
  paginationOptsValidator,
  paginationResultValidator,
} from "convex/server";
import { ConvexError, v, type Infer } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { internalMutation, mutation } from "./functions";
import {
  canSubmitCourseTask,
  getCourseTaskAccess,
  getCourseEndAt,
  getTaskClosedAt,
  isTaskOpen,
  requireOpenCourse,
  requireTaskManager,
} from "./model/courseTaskAccess";
import { validateTaskDates } from "./model/courseTaskDates";
import {
  cancelQuizClose,
  deleteQuizDataBatch,
  quizEndsAt,
  requireQuiz,
  scheduleQuizClose,
  validateQuizDuration,
  updateQuizQuestions,
} from "./model/courseQuizzes";
import { deleteCourseTaskRecipient } from "./model/courseTaskRecipients";
import {
  courseTaskKindValidator,
  courseQuizConfigurationValidator,
  courseQuizQuestionEditValidator,
} from "./model/courseQuizValidators";
import { isStudentEnrolled } from "./model/enrollments";
import {
  canViewStudentCourse,
  listViewableStudentClasses,
  resolveStudentDashboardAccess,
  studentDashboardTargetValidator,
} from "./model/studentDashboardAccess";
import { getClassTimeZone } from "./model/timeZone";
import {
  assignCurrentStudentsToTask,
  releaseCourseTask,
  scheduleTaskRelease,
} from "./model/courseTaskPublication";
import { refreshCourseTaskReminder } from "./model/courseTaskReminders";
import {
  deleteCourseTaskFile,
  replaceCourseTaskMaterials,
} from "./model/courseTaskFiles";
import { canManageClass } from "./permissions";
import { getCurrentUserOrThrow } from "./users";
import {
  findTaskGrade,
  gradingConfigurationValidator,
  resolveTaskGrading,
} from "./model/grading";
import { createPublishedGradeReader } from "./model/gradebookCutState";
import {
  gradingCategoryValidator,
  resolveTaskGradingCategory,
} from "./model/gradingWeights";
import {
  getDirectGradeEndAt,
  resolveTaskAcademicPeriodGroup,
  taskAcademicPeriodGroupFields,
  taskAcademicPeriodGroupSelectionValidator,
} from "./model/academicPeriodGroups";

const taskValidator = v.object({
  _id: v.id("courseTasks"),
  _creationTime: v.number(),
  classId: v.id("classes"),
  createdBy: v.id("users"),
  kind: v.optional(courseTaskKindValidator),
  quiz: v.optional(courseQuizConfigurationValidator),
  isDraft: v.optional(v.boolean()),
  title: v.string(),
  description: v.optional(v.string()),
  grading: v.optional(gradingConfigurationValidator),
  gradingCategory: v.optional(gradingCategoryValidator),
  ...taskAcademicPeriodGroupFields,
  availableAt: v.optional(v.number()),
  availabilitySortAt: v.optional(v.number()),
  releasedAt: v.optional(v.number()),
  announcementMessageId: v.optional(
    v.union(v.id("courseChatMessages"), v.null()),
  ),
  dueAt: v.optional(v.number()),
  maxPublishedDueAt: v.optional(v.number()),
  allowLateSubmissions: v.boolean(),
  manuallyClosedAt: v.optional(v.number()),
  manuallyClosedBy: v.optional(v.id("users")),
  reminderScheduledId: v.optional(v.id("_scheduled_functions")),
  reminderGeneration: v.optional(v.number()),
  reminderPublishedGeneration: v.optional(v.number()),
  updatedAt: v.number(),
});
const PUBLISH_ATTEMPT_TTL_MS = 2 * 60 * 60 * 1000;
const DELETE_BATCH_SIZE = 50;
const PENDING_RECIPIENTS_PER_CLASS_LIMIT = 200;

async function deleteUnpublishedTask(
  ctx: MutationCtx,
  task: Doc<"courseTasks">,
) {
  for await (const file of ctx.db
    .query("courseTaskFiles")
    .withIndex("by_taskId_and_kind_and_state", (q) =>
      q.eq("taskId", task._id),
    )) {
    await deleteCourseTaskFile(ctx, file);
  }
  await ctx.db.delete("courseTasks", task._id);
}

export const removeByClass = internalMutation({
  args: { classId: v.id("classes") },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (await ctx.db.get("classes", args.classId)) return null;
    if (
      await ctx.db
        .query("courseTaskGrades")
        .withIndex("by_classId", (q) => q.eq("classId", args.classId))
        .first()
    )
      throw new ConvexError("COURSE_HAS_GRADES");

    const task = await ctx.db
      .query("courseTasks")
      .withIndex("by_classId_and_releasedAt", (q) =>
        q.eq("classId", args.classId),
      )
      .first();
    if (task) {
      const [files, recipients] = await Promise.all([
        ctx.db
          .query("courseTaskFiles")
          .withIndex("by_taskId_and_kind_and_state", (q) =>
            q.eq("taskId", task._id),
          )
          .take(DELETE_BATCH_SIZE),
        ctx.db
          .query("courseTaskRecipients")
          .withIndex("by_taskId_and_studentId", (q) => q.eq("taskId", task._id))
          .take(DELETE_BATCH_SIZE),
      ]);
      await Promise.all(files.map((file) => deleteCourseTaskFile(ctx, file)));
      if (files.length < DELETE_BATCH_SIZE) {
        await Promise.all(
          recipients.map((recipient) =>
            deleteCourseTaskRecipient(ctx, recipient),
          ),
        );
        if (recipients.length < DELETE_BATCH_SIZE) {
          if (task.reminderScheduledId) {
            const scheduled = await ctx.db.system.get(
              "_scheduled_functions",
              task.reminderScheduledId,
            );
            if (scheduled?.state.kind === "pending") {
              await ctx.scheduler.cancel(task.reminderScheduledId);
            }
          }
          await cancelQuizClose(ctx, task);
          await ctx.db.delete("courseTasks", task._id);
          await ctx.scheduler.runAfter(
            0,
            internal.courseTasks.removeDeletedTask,
            { taskId: task._id },
          );
        }
      }
      await ctx.scheduler.runAfter(0, internal.courseTasks.removeByClass, args);
      return null;
    }

    const kinds = ["course_task", "course_task_reminder"] as const;
    const notifications = await Promise.all(
      kinds.map((kind) =>
        ctx.db
          .query("systemNotifications")
          .withIndex("by_class_and_kind", (q) =>
            q.eq("classId", args.classId).eq("kind", kind),
          )
          .take(DELETE_BATCH_SIZE),
      ),
    );
    await Promise.all(
      notifications
        .flat()
        .map((notification) =>
          ctx.db.delete("systemNotifications", notification._id),
        ),
    );
    if (notifications.some((group) => group.length === DELETE_BATCH_SIZE)) {
      await ctx.scheduler.runAfter(0, internal.courseTasks.removeByClass, args);
    }
    return null;
  },
});

export const remove = mutation({
  args: { taskId: v.id("courseTasks") },
  returns: v.null(),
  handler: async (ctx, { taskId }) => {
    const user = await getCurrentUserOrThrow(ctx);
    const task = await ctx.db.get("courseTasks", taskId);
    if (!task || task.isDraft) throw new ConvexError("TASK_NOT_FOUND");
    await requireTaskManager(ctx, task.classId, user._id);

    if (
      await ctx.db
        .query("courseTaskGrades")
        .withIndex("by_taskId_and_studentId", (q) => q.eq("taskId", taskId))
        .first()
    )
      throw new ConvexError("TASK_HAS_GRADES");

    if (task.reminderScheduledId) {
      const scheduled = await ctx.db.system.get(
        "_scheduled_functions",
        task.reminderScheduledId,
      );
      if (scheduled?.state.kind === "pending") {
        await ctx.scheduler.cancel(task.reminderScheduledId);
      }
    }

    await cancelQuizClose(ctx, task);
    await ctx.db.delete("courseTasks", taskId);
    await ctx.scheduler.runAfter(0, internal.courseTasks.removeDeletedTask, {
      taskId,
    });
    return null;
  },
});

export const removeDeletedTask = internalMutation({
  args: { taskId: v.id("courseTasks") },
  returns: v.null(),
  handler: async (ctx, { taskId }) => {
    if (await ctx.db.get("courseTasks", taskId)) return null;
    if (
      await ctx.db
        .query("courseTaskGrades")
        .withIndex("by_taskId_and_studentId", (q) => q.eq("taskId", taskId))
        .first()
    )
      throw new ConvexError("TASK_HAS_GRADES");

    if (await deleteQuizDataBatch(ctx, taskId)) {
      await ctx.scheduler.runAfter(0, internal.courseTasks.removeDeletedTask, {
        taskId,
      });
      return null;
    }

    const files = await ctx.db
      .query("courseTaskFiles")
      .withIndex("by_taskId_and_kind_and_state", (q) => q.eq("taskId", taskId))
      .take(DELETE_BATCH_SIZE);
    await Promise.all(files.map((file) => deleteCourseTaskFile(ctx, file)));
    if (files.length === DELETE_BATCH_SIZE) {
      await ctx.scheduler.runAfter(0, internal.courseTasks.removeDeletedTask, {
        taskId,
      });
      return null;
    }

    const recipients = await ctx.db
      .query("courseTaskRecipients")
      .withIndex("by_taskId_and_studentId", (q) => q.eq("taskId", taskId))
      .take(DELETE_BATCH_SIZE);
    await Promise.all(
      recipients.map((recipient) => deleteCourseTaskRecipient(ctx, recipient)),
    );
    if (recipients.length === DELETE_BATCH_SIZE) {
      await ctx.scheduler.runAfter(0, internal.courseTasks.removeDeletedTask, {
        taskId,
      });
      return null;
    }

    const notifications = await ctx.db
      .query("systemNotifications")
      .withIndex("by_taskId", (q) => q.eq("taskId", taskId))
      .take(DELETE_BATCH_SIZE);
    await Promise.all(
      notifications.map((notification) =>
        ctx.db.delete("systemNotifications", notification._id),
      ),
    );
    if (notifications.length === DELETE_BATCH_SIZE) {
      await ctx.scheduler.runAfter(0, internal.courseTasks.removeDeletedTask, {
        taskId,
      });
    }
    return null;
  },
});

export const create = mutation({
  args: {
    classId: v.id("classes"),
    title: v.string(),
    description: v.optional(v.string()),
    availableAt: v.optional(v.number()),
    dueAt: v.optional(v.number()),
    allowLateSubmissions: v.optional(v.boolean()),
    draft: v.optional(v.boolean()),
    grading: v.optional(v.union(v.null(), v.object({ maxPoints: v.number() }))),
    gradingCategory: v.optional(gradingCategoryValidator),
    academicPeriodGroup: v.optional(taskAcademicPeriodGroupSelectionValidator),
  },
  returns: v.id("courseTasks"),
  handler: async (ctx, args) => {
    const user = await getCurrentUserOrThrow(ctx);
    const course = await requireTaskManager(ctx, args.classId, user._id);
    const now = Date.now();
    const courseEndAt = await requireOpenCourse(ctx, course, now);
    const grading = await resolveTaskGrading(ctx, course, args.grading);
    const gradingCategory = await resolveTaskGradingCategory(
      ctx,
      course,
      args.gradingCategory,
      grading !== undefined,
      "assignment",
    );
    const title = args.title.trim();
    if (!title) throw new ConvexError("TASK_TITLE_REQUIRED");
    if (title.length > 160) throw new ConvexError("TASK_TITLE_TOO_LONG");
    const description = args.description?.trim() || undefined;
    if (description && description.length > 10_000)
      throw new ConvexError("TASK_DESCRIPTION_TOO_LONG");
    if (args.dueAt === undefined && args.allowLateSubmissions === false) {
      throw new ConvexError("INVALID_LATE_SUBMISSIONS");
    }
    validateTaskDates({
      availableAt: args.availableAt,
      dueAt: args.dueAt,
      now,
      courseEndAt,
      requireFutureDue: true,
    });

    const academicPeriodGroup = await resolveTaskAcademicPeriodGroup(
      ctx,
      course,
      grading !== undefined,
      args.academicPeriodGroup,
    );
    const taskId = await ctx.db.insert("courseTasks", {
      classId: course._id,
      createdBy: user._id,
      isDraft: args.draft ? true : undefined,
      title,
      description,
      grading,
      gradingCategory,
      academicPeriodGroup,
      availableAt: args.availableAt,
      availabilitySortAt:
        !args.draft && args.availableAt !== undefined && args.availableAt > now
          ? args.availableAt
          : undefined,
      dueAt: args.dueAt,
      allowLateSubmissions:
        args.dueAt === undefined ? true : (args.allowLateSubmissions ?? false),
      updatedAt: now,
    });
    const task = (await ctx.db.get("courseTasks", taskId))!;
    if (args.draft) {
      await ctx.scheduler.runAfter(
        PUBLISH_ATTEMPT_TTL_MS,
        internal.courseTasks.expireUnpublished,
        { taskId },
      );
      return taskId;
    }
    if (args.availableAt !== undefined && args.availableAt > now) {
      await scheduleTaskRelease(ctx, taskId, args.availableAt);
    } else {
      if (!(await releaseCourseTask(ctx, task, course, now))) {
        throw new ConvexError("TASK_RELEASE_FAILED");
      }
    }
    return taskId;
  },
});

export const update = mutation({
  args: {
    taskId: v.id("courseTasks"),
    title: v.optional(v.string()),
    description: v.optional(v.union(v.string(), v.null())),
    availableAt: v.optional(v.union(v.number(), v.null())),
    dueAt: v.optional(v.union(v.number(), v.null())),
    allowLateSubmissions: v.optional(v.boolean()),
    materialFileIds: v.optional(v.array(v.id("courseTaskFiles"))),
    durationMinutes: v.optional(v.number()),
    shuffleQuestions: v.optional(v.boolean()),
    questions: v.optional(v.array(courseQuizQuestionEditValidator)),
    expectedUpdatedAt: v.optional(v.number()),
    grading: v.optional(v.union(v.null(), v.object({ maxPoints: v.number() }))),
    gradingCategory: v.optional(v.union(gradingCategoryValidator, v.null())),
    academicPeriodGroup: v.optional(taskAcademicPeriodGroupSelectionValidator),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await getCurrentUserOrThrow(ctx);
    const task = await ctx.db.get("courseTasks", args.taskId);
    if (!task) throw new ConvexError("TASK_NOT_FOUND");
    const course = await requireTaskManager(ctx, task.classId, user._id);
    const now = Date.now();
    const courseEndAt = await requireOpenCourse(ctx, course, now);
    if (
      args.academicPeriodGroup !== undefined &&
      args.expectedUpdatedAt !== task.updatedAt
    )
      throw new ConvexError("TASK_PERIOD_GROUP_CHANGED");
    if (
      args.gradingCategory !== undefined &&
      args.expectedUpdatedAt !== task.updatedAt
    )
      throw new ConvexError("GRADING_CATEGORY_CHANGED");
    if (task.kind === "quiz") {
      requireQuiz(task);
      if (
        (args.questions !== undefined ||
          args.expectedUpdatedAt !== undefined) &&
        args.expectedUpdatedAt !== task.updatedAt
      )
        throw new ConvexError("QUIZ_SETTINGS_CHANGED");
      if (
        args.grading !== undefined &&
        (args.grading === null ||
          args.grading.maxPoints !== task.grading.maxPoints)
      )
        throw new ConvexError("QUIZ_QUESTIONS_LOCKED");
      if (
        args.dueAt === null ||
        args.allowLateSubmissions === true ||
        (args.materialFileIds?.length ?? 0) > 0
      )
        throw new ConvexError("INVALID_QUIZ_SETTINGS");
      if (
        args.dueAt !== undefined &&
        args.dueAt !== task.dueAt &&
        (now >= task.dueAt || args.dueAt <= now)
      )
        throw new ConvexError("QUIZ_CLOSED");
      if (args.durationMinutes !== undefined) {
        validateQuizDuration(args.durationMinutes);
        if (
          args.durationMinutes !== task.quiz.durationMinutes &&
          task.quiz.firstStartedAt !== undefined
        )
          throw new ConvexError("QUIZ_DURATION_LOCKED");
      }
      if (
        args.shuffleQuestions !== undefined &&
        args.shuffleQuestions !== (task.quiz.shuffleQuestions ?? false) &&
        task.quiz.firstStartedAt !== undefined
      )
        throw new ConvexError("QUIZ_SHUFFLE_LOCKED");
    } else if (
      args.durationMinutes !== undefined ||
      args.shuffleQuestions !== undefined ||
      args.questions !== undefined
    )
      throw new ConvexError("QUIZ_NOT_FOUND");
    let grading = await resolveTaskGrading(ctx, course, args.grading, task);
    const title = args.title === undefined ? task.title : args.title.trim();
    if (!title) throw new ConvexError("TASK_TITLE_REQUIRED");
    if (title.length > 160) throw new ConvexError("TASK_TITLE_TOO_LONG");
    const description =
      args.description === undefined
        ? task.description
        : args.description?.trim() || undefined;
    if (description && description.length > 10_000)
      throw new ConvexError("TASK_DESCRIPTION_TOO_LONG");
    const availableAt =
      args.availableAt === undefined
        ? task.availableAt
        : (args.availableAt ?? undefined);
    const dueAt =
      args.dueAt === undefined ? task.dueAt : (args.dueAt ?? undefined);
    if (dueAt === undefined && args.allowLateSubmissions === false) {
      throw new ConvexError("INVALID_LATE_SUBMISSIONS");
    }
    if (task.releasedAt !== undefined && availableAt !== task.availableAt) {
      throw new ConvexError("TASK_ALREADY_RELEASED");
    }
    validateTaskDates({
      availableAt,
      releasedAt: task.releasedAt,
      dueAt,
      now,
      courseEndAt,
      requireFutureDue: task.releasedAt === undefined,
    });
    if (args.questions !== undefined) {
      requireQuiz(task);
      grading = await updateQuizQuestions(ctx, task, args.questions, user._id);
    }
    const gradingCategory = await resolveTaskGradingCategory(
      ctx,
      course,
      args.gradingCategory,
      grading !== undefined,
      "assignment",
      task,
    );
    const academicPeriodGroup = await resolveTaskAcademicPeriodGroup(
      ctx,
      course,
      grading !== undefined,
      args.academicPeriodGroup,
      task,
    );
    const updatedAt = Math.max(now, task.updatedAt + 1);
    const updatedTask = {
      ...task,
      quiz: task.quiz
        ? {
            ...task.quiz,
            ...(args.questions !== undefined && {
              questionCount: args.questions.length,
            }),
            ...(args.durationMinutes !== undefined && {
              durationMinutes: args.durationMinutes,
            }),
            ...(args.shuffleQuestions !== undefined && {
              shuffleQuestions: args.shuffleQuestions,
            }),
          }
        : task.quiz,
      grading,
      gradingCategory,
      academicPeriodGroup,
      title,
      description,
      availableAt,
      availabilitySortAt:
        task.releasedAt === undefined && !task.isDraft
          ? availableAt !== undefined && availableAt > now
            ? availableAt
            : now
          : task.availabilitySortAt,
      dueAt,
      allowLateSubmissions:
        dueAt === undefined
          ? true
          : (args.allowLateSubmissions ??
            (task.dueAt === undefined ? false : task.allowLateSubmissions)),
      updatedAt,
    };
    const wasOpen = await canSubmitCourseTask(ctx, course, task, now);
    await ctx.db.patch("courseTasks", task._id, {
      quiz: updatedTask.quiz,
      grading,
      gradingCategory,
      academicPeriodGroup,
      title,
      description,
      availableAt,
      availabilitySortAt: updatedTask.availabilitySortAt,
      dueAt,
      allowLateSubmissions: updatedTask.allowLateSubmissions,
      updatedAt,
    });
    if (task.kind === "quiz" && dueAt !== task.dueAt) {
      requireQuiz(updatedTask);
      await scheduleQuizClose(ctx, updatedTask);
    }
    if (args.materialFileIds !== undefined) {
      await replaceCourseTaskMaterials(
        ctx,
        task._id,
        user._id,
        args.materialFileIds,
        now,
      );
    }
    if (task.releasedAt !== undefined && dueAt !== task.dueAt) {
      await refreshCourseTaskReminder(ctx, updatedTask, course, now);
    }
    if (task.releasedAt !== undefined) {
      if (
        !wasOpen &&
        (await canSubmitCourseTask(ctx, course, updatedTask, now))
      ) {
        await assignCurrentStudentsToTask(ctx, updatedTask, course);
      }
    } else if (!task.isDraft) {
      if (availableAt !== undefined && availableAt > now) {
        if (availableAt !== task.availableAt) {
          await scheduleTaskRelease(ctx, task._id, availableAt);
        }
      } else {
        if (!(await releaseCourseTask(ctx, updatedTask, course, now))) {
          throw new ConvexError("TASK_RELEASE_FAILED");
        }
      }
    }
    return null;
  },
});

export const previewDeadlineChange = query({
  args: { taskId: v.id("courseTasks") },
  returns: v.object({ hasSubmissions: v.boolean() }),
  handler: async (ctx, { taskId }) => {
    const user = await getCurrentUserOrThrow(ctx);
    const task = await ctx.db.get("courseTasks", taskId);
    if (!task) throw new ConvexError("TASK_NOT_FOUND");
    await requireTaskManager(ctx, task.classId, user._id);
    if (task.kind === "quiz") {
      const recipient = await ctx.db
        .query("courseTaskRecipients")
        .withIndex("by_taskId_and_submittedAt", (q) =>
          q.eq("taskId", taskId).gte("submittedAt", 0),
        )
        .first();
      return { hasSubmissions: recipient !== null };
    }
    const submission = await ctx.db
      .query("courseTaskFiles")
      .withIndex("by_taskId_and_kind_and_state", (q) =>
        q.eq("taskId", taskId).eq("kind", "submission").eq("state", "active"),
      )
      .first();
    return { hasSubmissions: submission !== null };
  },
});

export const publish = mutation({
  args: {
    taskId: v.id("courseTasks"),
    materialFileIds: v.array(v.id("courseTaskFiles")),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await getCurrentUserOrThrow(ctx);
    const task = await ctx.db.get("courseTasks", args.taskId);
    if (!task) throw new ConvexError("TASK_NOT_FOUND");
    const course = await requireTaskManager(ctx, task.classId, user._id);
    const now = Date.now();
    const courseEndAt = await requireOpenCourse(ctx, course, now);
    if (!task.isDraft) throw new ConvexError("TASK_ALREADY_PUBLISHED");
    await resolveTaskAcademicPeriodGroup(
      ctx,
      course,
      task.grading !== undefined,
      task.academicPeriodGroup,
    );
    validateTaskDates({
      availableAt: task.availableAt,
      dueAt: task.dueAt,
      now,
      courseEndAt,
      requireFutureDue: true,
    });
    await replaceCourseTaskMaterials(
      ctx,
      task._id,
      user._id,
      args.materialFileIds,
      now,
    );
    await ctx.db.patch("courseTasks", task._id, {
      isDraft: undefined,
      availabilitySortAt:
        task.availableAt !== undefined && task.availableAt > now
          ? task.availableAt
          : now,
    });
    if (task.availableAt !== undefined && task.availableAt > now) {
      await scheduleTaskRelease(ctx, task._id, task.availableAt);
    } else {
      if (!(await releaseCourseTask(ctx, task, course, now))) {
        throw new ConvexError("TASK_RELEASE_FAILED");
      }
    }
    return null;
  },
});

export const discardUnpublished = mutation({
  args: { taskId: v.id("courseTasks") },
  returns: v.union(
    v.literal("discarded"),
    v.literal("published"),
    v.literal("missing"),
  ),
  handler: async (ctx, { taskId }) => {
    const user = await getCurrentUserOrThrow(ctx);
    const task = await ctx.db.get("courseTasks", taskId);
    if (!task) return "missing";
    if (task.createdBy !== user._id) throw new ConvexError("PERMISSION_DENIED");
    if (!task.isDraft) return "published";
    await deleteUnpublishedTask(ctx, task);
    return "discarded";
  },
});

export const expireUnpublished = internalMutation({
  args: { taskId: v.id("courseTasks") },
  returns: v.null(),
  handler: async (ctx, { taskId }) => {
    const task = await ctx.db.get("courseTasks", taskId);
    if (
      task?.isDraft &&
      task._creationTime + PUBLISH_ATTEMPT_TTL_MS <= Date.now()
    ) {
      await deleteUnpublishedTask(ctx, task);
    }
    return null;
  },
});

export const setClosed = mutation({
  args: { taskId: v.id("courseTasks"), closed: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await getCurrentUserOrThrow(ctx);
    const task = await ctx.db.get("courseTasks", args.taskId);
    if (!task) throw new ConvexError("TASK_NOT_FOUND");
    const course = await requireTaskManager(ctx, task.classId, user._id);
    if (task.kind === "quiz") throw new ConvexError("QUIZ_USE_CLOSING_DATE");
    await requireOpenCourse(ctx, course, Date.now());
    if (task.releasedAt === undefined)
      throw new ConvexError("TASK_NOT_RELEASED");
    if ((task.manuallyClosedAt !== undefined) === args.closed) return null;
    const now = Date.now();
    const reopenedTask = {
      ...task,
      manuallyClosedAt: undefined,
      manuallyClosedBy: undefined,
    };
    if (
      !args.closed &&
      !(await canSubmitCourseTask(ctx, course, reopenedTask, now))
    ) {
      throw new ConvexError("TASK_SUBMISSION_CLOSED");
    }
    await ctx.db.patch("courseTasks", task._id, {
      manuallyClosedAt: args.closed ? now : undefined,
      manuallyClosedBy: args.closed ? user._id : undefined,
      updatedAt: Math.max(now, task.updatedAt + 1),
    });
    await refreshCourseTaskReminder(
      ctx,
      { ...task, manuallyClosedAt: args.closed ? now : undefined },
      course,
      now,
    );
    if (
      !args.closed &&
      (await canSubmitCourseTask(ctx, course, reopenedTask, now))
    ) {
      await assignCurrentStudentsToTask(ctx, reopenedTask, course);
    }
    return null;
  },
});

export const release = internalMutation({
  args: { taskId: v.id("courseTasks"), expectedAvailableAt: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const task = await ctx.db.get("courseTasks", args.taskId);
    if (!task || task.releasedAt !== undefined) return null;
    if (
      task.availableAt === undefined ||
      task.availableAt !== args.expectedAvailableAt ||
      Date.now() < task.availableAt
    ) {
      return null;
    }
    const course = await ctx.db.get("classes", task.classId);
    if (course) await releaseCourseTask(ctx, task, course, Date.now());
    return null;
  },
});

export const get = query({
  args: { taskId: v.string() },
  returns: v.union(taskValidator, v.null()),
  handler: async (ctx, args) => {
    const user = await getCurrentUserOrThrow(ctx);
    const taskId = ctx.db.normalizeId("courseTasks", args.taskId);
    if (!taskId) return null;
    const task = await ctx.db.get("courseTasks", taskId);
    if (!task) return null;
    const access = await getCourseTaskAccess(ctx, task, user._id);
    if (access.kind === "none") throw new ConvexError("PERMISSION_DENIED");
    const viewTask = quizTaskForRecipient(
      task,
      access.kind === "student" ? access.recipient : undefined,
    );
    if (
      task.kind === "quiz" &&
      task.quiz &&
      task.quiz.questionCount === undefined
    ) {
      const questions = await ctx.db
        .query("courseQuizQuestions")
        .withIndex("by_taskId_and_order", (q) => q.eq("taskId", taskId))
        .take(MAX_QUIZ_QUESTIONS);
      return {
        ...viewTask,
        quiz: { ...viewTask.quiz!, questionCount: questions.length },
      };
    }
    return viewTask;
  },
});

export const getStatus = query({
  args: { taskId: v.id("courseTasks"), now: v.number() },
  returns: v.object({
    canManage: v.boolean(),
    canSubmit: v.boolean(),
    submissionsOpen: v.boolean(),
    canReopen: v.boolean(),
  }),
  handler: async (ctx, { taskId, now }) => {
    const user = await getCurrentUserOrThrow(ctx);
    const task = await ctx.db.get("courseTasks", taskId);
    if (!task) throw new ConvexError("TASK_NOT_FOUND");
    const access = await getCourseTaskAccess(ctx, task, user._id);
    if (access.kind === "none") throw new ConvexError("PERMISSION_DENIED");
    const submissionsOpen = await canSubmitCourseTask(
      ctx,
      access.course,
      task,
      now,
      access.kind === "student" ? access.recipient : undefined,
    );
    let canSubmit = access.kind === "student" && submissionsOpen;
    if (task.kind === "quiz" && access.kind === "student") {
      requireQuiz(task);
      canSubmit =
        canSubmit &&
        access.recipient.quizAttempt !== undefined &&
        access.recipient.submittedAt === undefined &&
        now < quizEndsAt(task, access.recipient);
    }
    return {
      canManage: access.kind === "manager",
      canSubmit,
      submissionsOpen,
      canReopen:
        access.kind === "manager" &&
        task.manuallyClosedAt !== undefined &&
        (await canSubmitCourseTask(
          ctx,
          access.course,
          { ...task, manuallyClosedAt: undefined },
          now,
        )),
    };
  },
});

const pendingArgs = {
  now: v.number(),
  classIds: v.array(v.id("classes")),
  studentId: v.optional(v.string()),
  orgSlug: v.optional(v.string()),
};

/** Activities a student has not handed in, in the courses the viewer may see. */
async function listUnsubmitted(
  ctx: QueryCtx,
  {
    classIds,
    studentId,
    orgSlug,
  }: { classIds: Id<"classes">[]; studentId?: string; orgSlug?: string },
) {
  if (classIds.length === 0) return [];
  if (classIds.length > 100) throw new ConvexError("TOO_MANY_CLASSES");
  const access = studentId
    ? await resolveStudentDashboardAccess(ctx, { studentId, orgSlug })
    : null;
  const targetStudentId = studentId
    ? access?.student._id
    : (await getCurrentUserOrThrow(ctx))._id;
  if (!targetStudentId) return [];
  const allowedClassIds = new Set(classIds);
  const recipientGroups = await Promise.all(
    [...allowedClassIds].map((classId) =>
      ctx.db
        .query("courseTaskRecipients")
        .withIndex(
          "by_studentId_and_classId_and_submittedAt_and_releasedAt",
          (q) =>
            q
              .eq("studentId", targetStudentId)
              .eq("classId", classId)
              .eq("submittedAt", undefined),
        )
        .order("desc")
        .take(PENDING_RECIPIENTS_PER_CLASS_LIMIT),
    ),
  );
  const legacyRecipients = await ctx.db
    .query("courseTaskRecipients")
    .withIndex("by_studentId_and_classId_and_releasedAt", (q) =>
      q.eq("studentId", targetStudentId).eq("classId", undefined),
    )
    .order("desc")
    .take(PENDING_RECIPIENTS_PER_CLASS_LIMIT);
  const exceptions = await Promise.all(
    [...allowedClassIds].map((classId) =>
      ctx.db
        .query("courseTaskRecipients")
        .withIndex(
          "by_studentId_and_classId_and_quizAccess_state_and_submittedAt",
          (q) =>
            q
              .eq("studentId", targetStudentId)
              .eq("classId", classId)
              .eq("quizAccess.state", "open")
              .eq("submittedAt", undefined),
        )
        .take(PENDING_RECIPIENTS_PER_CLASS_LIMIT),
    ),
  );
  const recipients = [
    ...new Map(
      [
        ...recipientGroups.flat(),
        ...exceptions.flat(),
        ...legacyRecipients.filter(
          (recipient) => recipient.submittedAt === undefined,
        ),
      ].map((recipient) => [recipient.taskId, recipient]),
    ).values(),
  ];
  const recipientByTask = new Map(
    recipients.map((recipient) => [recipient.taskId, recipient]),
  );
  const tasks = await Promise.all(
    recipients.map((recipient) => ctx.db.get("courseTasks", recipient.taskId)),
  );
  const relevantTasks = tasks.filter(
    (task): task is Doc<"courseTasks"> =>
      task !== null && allowedClassIds.has(task.classId),
  );
  const courses = await Promise.all(
    [...new Set(relevantTasks.map((task) => task.classId))].map((id) =>
      ctx.db.get("classes", id),
    ),
  );
  const accessibleCourses = new Map(
    (
      await Promise.all(
        courses.map(async (course) => {
          if (
            !course ||
            (access && !canViewStudentCourse(access, course)) ||
            !(await isStudentEnrolled(ctx, course, targetStudentId))
          )
            return null;
          const timeZone = (await getClassTimeZone(ctx, course)) ?? "UTC";
          return {
            course,
            timeZone,
            endAt: await getCourseEndAt(ctx, course),
            directGradeEndAt: await getDirectGradeEndAt(ctx, course, timeZone),
          };
        }),
      )
    )
      .filter((item) => item !== null)
      .map((item) => [item.course._id, item] as const),
  );
  return relevantTasks.flatMap((task) => {
    const entry = accessibleCourses.get(task.classId);
    return entry
      ? [{ task, recipient: recipientByTask.get(task._id)!, ...entry }]
      : [];
  });
}

type PublishedGradeReader = ReturnType<typeof createPublishedGradeReader>;
type UnsubmittedTask = Awaited<ReturnType<typeof listUnsubmitted>>[number];

/** Whether an activity adds to a grade, unlike those from before the cuts took any. */
function countsForGrade({
  task,
  recipient,
  endAt,
  directGradeEndAt,
}: Pick<UnsubmittedTask, "task" | "recipient" | "endAt" | "directGradeEndAt">) {
  if (!task.grading) return false;
  if (directGradeEndAt === undefined || task.academicPeriodGroup) return true;
  const lastAt =
    quizTaskForRecipient(task, recipient).dueAt ??
    getTaskClosedAt(task, endAt, recipient);
  return lastAt === undefined || lastAt >= directGradeEndAt;
}

/** Open work that still asks something of the student. */
async function filterOpen(
  items: UnsubmittedTask[],
  now: number,
  getPublishedGrade: PublishedGradeReader,
) {
  const open = await Promise.all(
    items.map(async (item) => {
      const { course, task, endAt, recipient } = item;
      if (!isTaskOpen(course, task, endAt, now, recipient)) return null;
      const { dueAt } = quizTaskForRecipient(task, recipient);
      if (dueAt !== undefined && dueAt <= now && !countsForGrade(item))
        return null;
      return (await getPublishedGrade(task, recipient))
        ? null
        : { ...item, dueAt };
    }),
  );
  return open
    .filter((item) => item !== null)
    .sort(
      (first, second) =>
        (first.dueAt ?? Infinity) - (second.dueAt ?? Infinity) ||
        first.task.title.localeCompare(second.task.title),
    );
}

export const listMyPending = query({
  args: pendingArgs,
  returns: v.array(
    v.object({
      taskId: v.id("courseTasks"),
      classId: v.id("classes"),
      className: v.string(),
      title: v.string(),
      description: v.optional(v.string()),
      dueAt: v.optional(v.number()),
      timeZone: v.string(),
    }),
  ),
  handler: async (ctx, { now, ...args }) =>
    (
      await filterOpen(
        await listUnsubmitted(ctx, args),
        now,
        createPublishedGradeReader(ctx),
      )
    ).map(({ task, course, dueAt, timeZone }) => ({
      taskId: task._id,
      classId: course._id,
      className: course.name,
      title: task.title,
      description: task.description,
      dueAt,
      timeZone,
    })),
});

const HOME_LIST_SIZE = 3;
const homeTaskFields = {
  taskId: v.id("courseTasks"),
  classId: v.id("classes"),
  title: v.string(),
};

/**
 * The student home: what can still be handed in, and what closed without it.
 * Once its date passes, an activity stays only if it counts for the grade and
 * has none yet.
 */
export const listMyHomeTasks = query({
  args: pendingArgs,
  returns: v.object({
    pending: v.array(
      v.object({
        ...homeTaskFields,
        dueAt: v.optional(v.number()),
        timeZone: v.string(),
        quiz: v.boolean(),
        quizEndsAt: v.optional(v.number()),
        individualAccess: v.boolean(),
      }),
    ),
    missed: v.array(
      v.object({
        ...homeTaskFields,
        closedAt: v.number(),
        timeZone: v.string(),
        quiz: v.boolean(),
      }),
    ),
  }),
  handler: async (ctx, { now, ...args }) => {
    const items = await listUnsubmitted(ctx, args);
    const getPublishedGrade = createPublishedGradeReader(ctx);
    const pending = await filterOpen(items, now, getPublishedGrade);
    const missed = await Promise.all(
      items.map(async (item) => {
        const { task, recipient, course, endAt, timeZone } = item;
        const closedAt = getTaskClosedAt(task, endAt, recipient);
        if (closedAt === undefined || closedAt > now) return null;
        if (!countsForGrade(item)) return null;
        // Work graded without a submission shows among the reviewed ones.
        if (await getPublishedGrade(task, recipient)) return null;
        return {
          taskId: task._id,
          classId: course._id,
          title: task.title,
          closedAt,
          timeZone,
          quiz: task.kind === "quiz",
        };
      }),
    );
    return {
      pending: pending.map(({ task, recipient, course, dueAt, timeZone }) => ({
        taskId: task._id,
        classId: course._id,
        title: task.title,
        dueAt,
        timeZone,
        quiz: task.kind === "quiz",
        quizEndsAt:
          recipient.quizAttempt &&
          Math.min(recipient.quizAttempt.timeLimitAt, dueAt ?? Infinity),
        individualAccess: recipient.quizAccess !== undefined,
      })),
      missed: missed
        .filter((item) => item !== null)
        .sort((first, second) => second.closedAt - first.closedAt),
    };
  },
});

// shortcut: looks at each course's 20 newest activities, index reviews by date
// if students stop finding late reviews of older work here.
const REVIEWED_RECIPIENTS_PER_CLASS = 20;

/** The student home: the latest grades, comments and corrected files. */
export const listMyReviewed = query({
  args: studentDashboardTargetValidator.fields,
  returns: v.array(
    v.object({
      ...homeTaskFields,
      reviewedAt: v.number(),
      timeZone: v.string(),
      grade: v.optional(v.object({ points: v.number(), max: v.number() })),
      comment: v.optional(v.string()),
      correctedFile: v.boolean(),
    }),
  ),
  handler: async (ctx, args) => {
    const access = await resolveStudentDashboardAccess(ctx, args);
    if (!access) return [];
    const courses = await listViewableStudentClasses(ctx, access);
    const getPublishedGrade = createPublishedGradeReader(ctx);
    const reviewed = await Promise.all(
      courses.map(async (course) => {
        const [recipients, timeZone] = await Promise.all([
          ctx.db
            .query("courseTaskRecipients")
            .withIndex("by_studentId_and_classId_and_releasedAt", (q) =>
              q.eq("studentId", access.student._id).eq("classId", course._id),
            )
            .order("desc")
            .take(REVIEWED_RECIPIENTS_PER_CLASS),
          getClassTimeZone(ctx, course),
        ]);
        return Promise.all(
          recipients.map(async (recipient) => {
            const task = await ctx.db.get("courseTasks", recipient.taskId);
            if (!task || task.releasedAt === undefined) return null;
            const [grade, files] = await Promise.all([
              getPublishedGrade(task, recipient),
              recipient.submittedAt === undefined || task.kind === "quiz"
                ? []
                : ctx.db
                    .query("courseTaskFiles")
                    .withIndex("by_recipientId_and_state", (q) =>
                      q.eq("recipientId", recipient._id).eq("state", "active"),
                    )
                    .take(MAX_TASK_SUBMISSION_FILES),
            ]);
            const correctedAt = Math.max(
              0,
              ...files.map((file) => file.lastCorrection?.updatedAt ?? 0),
            );
            const reviewedAt = Math.max(
              correctedAt,
              grade?.updatedAt ?? 0,
              recipient.feedback?.updatedAt ?? 0,
            );
            if (!reviewedAt) return null;
            return {
              taskId: task._id,
              classId: course._id,
              title: task.title,
              reviewedAt,
              timeZone: timeZone ?? "UTC",
              grade: grade
                ? {
                    points: grade.institutionalPoints ?? grade.points,
                    max:
                      grade.institutionalPoints === undefined
                        ? task.grading!.maxPoints
                        : task.grading!.scaleMax,
                  }
                : undefined,
              comment: recipient.feedback?.text ?? grade?.comment,
              correctedFile: correctedAt > 0,
            };
          }),
        );
      }),
    );
    return reviewed
      .flat()
      .filter((item) => item !== null)
      .sort((first, second) => second.reviewedAt - first.reviewedAt)
      .slice(0, HOME_LIST_SIZE);
  },
});

// shortcut: looks at each course's 100 newest submissions, index the ungraded
// ones if a course ever has more activities than that.
const SUBMISSIONS_PER_CLASS = 100;

/** The student profile: what the student handed in and has no published grade yet. */
export const listStudentToGrade = query({
  args: { studentId: v.string(), orgSlug: v.string() },
  returns: v.array(
    v.object({
      ...homeTaskFields,
      submittedAt: v.number(),
      timeZone: v.string(),
      quiz: v.boolean(),
      draft: v.boolean(),
    }),
  ),
  handler: async (ctx, args) => {
    const access = await resolveStudentDashboardAccess(ctx, args);
    // Only for the staff: a prepared grade must not show before its time.
    if (!access || access.student._id === access.viewer._id) return [];
    const courses = await listViewableStudentClasses(ctx, access);
    const getPublishedGrade = createPublishedGradeReader(ctx);
    const toGrade = await Promise.all(
      courses.map(async (course) => {
        const timeZone = (await getClassTimeZone(ctx, course)) ?? "UTC";
        const [recipients, endAt, directGradeEndAt] = await Promise.all([
          ctx.db
            .query("courseTaskRecipients")
            .withIndex(
              "by_studentId_and_classId_and_submittedAt_and_releasedAt",
              (q) =>
                q
                  .eq("studentId", access.student._id)
                  .eq("classId", course._id)
                  .gt("submittedAt", 0),
            )
            .order("desc")
            .take(SUBMISSIONS_PER_CLASS),
          getCourseEndAt(ctx, course),
          getDirectGradeEndAt(ctx, course, timeZone),
        ]);
        return Promise.all(
          recipients.map(async (recipient) => {
            const task = await ctx.db.get("courseTasks", recipient.taskId);
            if (!task || task.releasedAt === undefined) return null;
            if (!countsForGrade({ task, recipient, endAt, directGradeEndAt }))
              return null;
            const grade = await findTaskGrade(
              ctx,
              task._id,
              recipient.studentId,
            );
            const result = grade?.draft ?? grade?.published;
            const graded =
              result?.submissionRevision === recipient.submissionRevision;
            // A saved grade waits here until the student can see it.
            if (
              graded &&
              (!grade?.draft || (await getPublishedGrade(task, recipient)))
            )
              return null;
            return {
              taskId: task._id,
              classId: course._id,
              title: task.title,
              submittedAt: recipient.submittedAt!,
              timeZone,
              quiz: task.kind === "quiz",
              draft: graded,
            };
          }),
        );
      }),
    );
    return toGrade
      .flat()
      .filter((item) => item !== null)
      .sort(
        (first, second) =>
          Number(first.draft) - Number(second.draft) ||
          second.submittedAt - first.submittedAt,
      );
  },
});

const studentTaskSummaryValidator = v.object({
  taskId: v.id("courseTasks"),
  title: v.string(),
  dueAt: v.optional(v.number()),
  submittedAt: v.optional(v.number()),
  submittedLate: v.optional(v.boolean()),
  status: v.union(
    v.literal("pending"),
    v.literal("submitted"),
    v.literal("closed"),
    v.literal("graded"),
  ),
});

const studentTaskStatusFilterValidator = v.union(
  v.literal("all"),
  v.literal("pending"),
  v.literal("submitted"),
  v.literal("closed"),
);

async function toStudentTaskSummary(
  ctx: QueryCtx,
  course: Doc<"classes">,
  task: Doc<"courseTasks">,
  recipient: Doc<"courseTaskRecipients">,
  now: number,
  getPublishedGrade: PublishedGradeReader,
) {
  return {
    taskId: task._id,
    title: task.title,
    dueAt: quizTaskForRecipient(task, recipient).dueAt,
    submittedAt: recipient.submittedAt,
    submittedLate: recipient.submittedLate,
    status:
      recipient.submittedAt !== undefined
        ? ("submitted" as const)
        : (await getPublishedGrade(task, recipient))
          ? ("graded" as const)
          : (await canSubmitCourseTask(ctx, course, task, now, recipient))
            ? ("pending" as const)
            : ("closed" as const),
  };
}

function filterStudentTaskSummaries(
  items: (Awaited<ReturnType<typeof toStudentTaskSummary>> | null)[],
  status?: Infer<typeof studentTaskStatusFilterValidator>,
) {
  return items.filter(
    (item): item is NonNullable<typeof item> =>
      item !== null && (!status || status === "all" || item.status === status),
  );
}

export const listStudentTasksForClass = query({
  args: {
    classId: v.id("classes"),
    now: v.number(),
    status: v.optional(studentTaskStatusFilterValidator),
    studentId: v.optional(v.string()),
    orgSlug: v.optional(v.string()),
    paginationOpts: paginationOptsValidator,
  },
  returns: paginationResultValidator(studentTaskSummaryValidator),
  handler: async (ctx, args) => {
    const access = await resolveStudentDashboardAccess(ctx, args);
    if (!access) throw new ConvexError("PERMISSION_DENIED");
    const course = await ctx.db.get("classes", args.classId);
    if (
      !course?.isActive ||
      !canViewStudentCourse(access, course) ||
      !(await isStudentEnrolled(ctx, course, access.student._id))
    ) {
      throw new ConvexError("PERMISSION_DENIED");
    }

    const getPublishedGrade = createPublishedGradeReader(ctx);
    const toSummary = (
      task: Doc<"courseTasks">,
      recipient: Doc<"courseTaskRecipients">,
    ) =>
      toStudentTaskSummary(
        ctx,
        course,
        task,
        recipient,
        args.now,
        getPublishedGrade,
      );
    const unmigratedRecipient = await ctx.db
      .query("courseTaskRecipients")
      .withIndex("by_studentId_and_classId_and_releasedAt", (q) =>
        q.eq("studentId", access.student._id).eq("classId", undefined),
      )
      .first();
    if (unmigratedRecipient) {
      const result = await ctx.db
        .query("courseTasks")
        .withIndex("by_classId_and_isDraft_and_releasedAt", (q) =>
          q
            .eq("classId", course._id)
            .eq("isDraft", undefined)
            .gte("releasedAt", 0),
        )
        .order("desc")
        .paginate(args.paginationOpts);
      const page = await Promise.all(
        result.page.map(async (task) => {
          const recipient = await ctx.db
            .query("courseTaskRecipients")
            .withIndex("by_taskId_and_studentId", (q) =>
              q.eq("taskId", task._id).eq("studentId", access.student._id),
            )
            .unique();
          if (!recipient) return null;
          return toSummary(task, recipient);
        }),
      );
      return {
        ...result,
        page: filterStudentTaskSummaries(page, args.status),
      };
    }

    const result =
      !args.status || args.status === "all" || args.status === "submitted"
        ? await ctx.db
            .query("courseTaskRecipients")
            .withIndex("by_studentId_and_classId_and_releasedAt", (q) =>
              q.eq("studentId", access.student._id).eq("classId", course._id),
            )
            .order("desc")
            .paginate(args.paginationOpts)
        : await ctx.db
            .query("courseTaskRecipients")
            .withIndex(
              "by_studentId_and_classId_and_submittedAt_and_releasedAt",
              (q) =>
                q
                  .eq("studentId", access.student._id)
                  .eq("classId", course._id)
                  .eq("submittedAt", undefined),
            )
            .order("desc")
            .paginate(args.paginationOpts);
    const page = await Promise.all(
      result.page.map(async (recipient) => {
        const task = await ctx.db.get("courseTasks", recipient.taskId);
        if (
          !task ||
          task.classId !== course._id ||
          task.releasedAt === undefined
        )
          return null;
        return toSummary(task, recipient);
      }),
    );
    return {
      ...result,
      page: filterStudentTaskSummaries(page, args.status),
    };
  },
});

export const listForClass = query({
  args: { classId: v.id("classes"), paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(taskValidator),
  handler: async (ctx, args) => {
    const user = await getCurrentUserOrThrow(ctx);
    const course = await ctx.db.get("classes", args.classId);
    if (!course) throw new ConvexError("CLASS_NOT_FOUND");
    const isManager =
      isCourseTeacher(course, user._id) ||
      (await canManageClass(ctx, user._id, course));
    if (!isManager && !(await isStudentEnrolled(ctx, course, user._id))) {
      throw new ConvexError("PERMISSION_DENIED");
    }
    if (isManager) {
      return await ctx.db
        .query("courseTasks")
        .withIndex("by_classId_and_isDraft_and_availabilitySortAt", (q) =>
          q.eq("classId", course._id).eq("isDraft", undefined),
        )
        .order("asc")
        .paginate(args.paginationOpts);
    }

    // Keep pre-backfill assignments visible until their ordering fields exist.
    const unmigratedRecipient = await ctx.db
      .query("courseTaskRecipients")
      .withIndex("by_studentId_and_classId_and_releasedAt", (q) =>
        q.eq("studentId", user._id).eq("classId", undefined),
      )
      .first();
    if (unmigratedRecipient) {
      const result = await ctx.db
        .query("courseTasks")
        .withIndex("by_classId_and_isDraft_and_releasedAt", (q) =>
          q
            .eq("classId", course._id)
            .eq("isDraft", undefined)
            .gte("releasedAt", 0),
        )
        .order("asc")
        .paginate(args.paginationOpts);
      const page = await Promise.all(
        result.page.map(async (task) => {
          const recipient = await ctx.db
            .query("courseTaskRecipients")
            .withIndex("by_taskId_and_studentId", (q) =>
              q.eq("taskId", task._id).eq("studentId", user._id),
            )
            .unique();
          return recipient ? quizTaskForRecipient(task, recipient) : null;
        }),
      );
      return { ...result, page: page.filter((task) => task !== null) };
    }

    const result = await ctx.db
      .query("courseTaskRecipients")
      .withIndex("by_studentId_and_classId_and_releasedAt", (q) =>
        q.eq("studentId", user._id).eq("classId", course._id),
      )
      .order("asc")
      .paginate(args.paginationOpts);
    const page = await Promise.all(
      result.page.map(async (recipient) => {
        const task = await ctx.db.get("courseTasks", recipient.taskId);
        return task ? quizTaskForRecipient(task, recipient) : null;
      }),
    );
    return { ...result, page: page.filter((task) => task !== null) };
  },
});
