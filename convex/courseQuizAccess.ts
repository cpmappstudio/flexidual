import { ConvexError, v } from "convex/values";
import {
  paginationOptsValidator,
  paginationResultValidator,
} from "convex/server";
import { stream } from "convex-helpers/server/stream";
import { query } from "./_generated/server";
import schema from "./schema";
import { mutation } from "./functions";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { getCurrentUserOrThrow } from "./users";
import {
  getCourseEndAt,
  requireOpenCourse,
  requireTaskManager,
} from "./model/courseTaskAccess";
import { requireQuiz } from "./model/courseQuizzes";
import { ensureCourseTaskRecipient } from "./model/courseTaskRecipients";
import { isStudentEnrolled } from "./model/enrollments";
import { findTaskGrade } from "./model/grading";
import {
  areQuizResultsAvailable,
  hasUnstartedQuizAttempt,
  MAX_QUIZ_ACCESS_STUDENTS,
} from "../lib/course-quizzes";

export const get = query({
  args: { taskId: v.id("courseTasks"), now: v.number() },
  returns: v.object({ canGrant: v.boolean() }),
  handler: async (ctx, { taskId, now }) => {
    const user = await getCurrentUserOrThrow(ctx);
    const task = await ctx.db.get("courseTasks", taskId);
    requireQuiz(task);
    const course = await requireTaskManager(ctx, task.classId, user._id);
    const endAt = await getCourseEndAt(ctx, course);
    return {
      canGrant:
        areQuizResultsAvailable(task) &&
        course.isActive &&
        endAt !== undefined &&
        Number.isFinite(now) &&
        now <= endAt,
    };
  },
});

export const listStudents = query({
  args: {
    taskId: v.id("courseTasks"),
    search: v.string(),
    paginationOpts: paginationOptsValidator,
  },
  returns: paginationResultValidator(
    v.object({
      studentId: v.id("users"),
      studentName: v.string(),
    }),
  ),
  handler: async (ctx, args) => {
    const user = await getCurrentUserOrThrow(ctx);
    const task = await ctx.db.get("courseTasks", args.taskId);
    requireQuiz(task);
    const course = await requireTaskManager(ctx, task.classId, user._id);
    const normalize = (text: string) =>
      text
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .trim();
    const search = normalize(args.search);
    return await stream(ctx.db, schema)
      .query("courseTaskRecipients")
      .withIndex("by_taskId_and_studentId", (q) => q.eq("taskId", task._id))
      .map(async (recipient) => {
        if (!hasUnstartedQuizAttempt(recipient) || recipient.quizAccess)
          return null;
        const student = await ctx.db.get("users", recipient.studentId);
        if (!student?.isActive || !normalize(student.fullName).includes(search))
          return null;
        if (
          !(await isStudentEnrolled(ctx, course, student._id)) ||
          (await findTaskGrade(ctx, task._id, student._id))
        )
          return null;
        return { studentId: student._id, studentName: student.fullName };
      })
      .paginate({
        ...args.paginationOpts,
        maximumRowsRead: Math.min(
          args.paginationOpts.maximumRowsRead ?? 100,
          100,
        ),
      });
  },
});

export const grant = mutation({
  args: {
    taskId: v.id("courseTasks"),
    studentIds: v.array(v.id("users")),
    availableAt: v.optional(v.number()),
    dueAt: v.number(),
    operationId: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await getCurrentUserOrThrow(ctx);
    const task = await ctx.db.get("courseTasks", args.taskId);
    requireQuiz(task);
    const course = await requireTaskManager(ctx, task.classId, user._id);
    const now = Date.now();
    const endAt = await requireOpenCourse(ctx, course, now);
    if (!areQuizResultsAvailable(task) || now < task.dueAt)
      throw new ConvexError("QUIZ_ACCESS_REQUIRES_CLOSED");
    if (
      !args.operationId.trim() ||
      args.operationId.length > 100 ||
      !args.studentIds.length ||
      args.studentIds.length > MAX_QUIZ_ACCESS_STUDENTS ||
      new Set(args.studentIds).size !== args.studentIds.length
    )
      throw new ConvexError("INVALID_QUIZ_ACCESS");
    const availableAt = args.availableAt ?? now;
    const recipients: Doc<"courseTaskRecipients">[] = [];
    const invalidStudentIds: Id<"users">[] = [];
    let eligibilityError = "QUIZ_ACCESS_NOT_ELIGIBLE";
    for (const studentId of args.studentIds) {
      const student = await ctx.db.get("users", studentId);
      if (
        !student?.isActive ||
        !(await isStudentEnrolled(ctx, course, studentId))
      ) {
        invalidStudentIds.push(studentId);
        eligibilityError = "INVALID_TASK_RECIPIENT";
        continue;
      }
      const recipientId = await ensureCourseTaskRecipient(
        ctx,
        task._id,
        studentId,
      );
      const recipient = (await ctx.db.get(
        "courseTaskRecipients",
        recipientId,
      ))!;
      const previous = recipient.quizAccess;
      if (
        previous?.operationId === args.operationId &&
        previous.grantedBy === user._id &&
        previous.dueAt === args.dueAt &&
        (args.availableAt === undefined || previous.availableAt === availableAt)
      )
        continue;
      if (
        !Number.isFinite(availableAt) ||
        !Number.isFinite(args.dueAt) ||
        args.dueAt <= now ||
        args.dueAt <= availableAt ||
        args.dueAt > endAt ||
        (args.availableAt !== undefined && availableAt <= now)
      )
        throw new ConvexError("INVALID_QUIZ_ACCESS_DATES");
      if (
        !hasUnstartedQuizAttempt(recipient) ||
        previous ||
        (await findTaskGrade(ctx, task._id, studentId))
      ) {
        invalidStudentIds.push(studentId);
        continue;
      }
      recipients.push(recipient);
    }
    if (invalidStudentIds.length)
      throw new ConvexError({ code: eligibilityError, invalidStudentIds });
    for (const { _id: recipientId } of recipients) {
      await ctx.db.patch("courseTaskRecipients", recipientId, {
        quizAccess: {
          operationId: args.operationId,
          availableAt,
          dueAt: args.dueAt,
          grantedAt: now,
          grantedBy: user._id,
          state: "scheduled",
        },
      });
      await ctx.scheduler.runAt(
        availableAt,
        internal.courseQuizzes.openAccess,
        { recipientId, operationId: args.operationId },
      );
      await ctx.scheduler.runAt(
        args.dueAt,
        internal.courseQuizzes.closeAccess,
        { recipientId, operationId: args.operationId },
      );
    }
    return null;
  },
});
