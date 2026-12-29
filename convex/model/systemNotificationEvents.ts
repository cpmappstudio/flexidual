import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import {
  areQuizResultsAvailable,
  quizTaskForRecipient,
} from "../../lib/course-quizzes";
import { listClassStudentIds } from "./enrollments";
import { getCourseTeacherIds } from "./courseAssignments";
import { getTaskCut } from "./gradebookCutState";
import { createSystemNotification } from "./systemNotifications";

export async function getClassNotificationContext(
  ctx: MutationCtx,
  classData: Doc<"classes">,
) {
  const [school, campus] = await Promise.all([
    classData.schoolId ? ctx.db.get("schools", classData.schoolId) : null,
    classData.campusId ? ctx.db.get("campuses", classData.campusId) : null,
  ]);

  return {
    schoolId: school?._id,
    campusId: campus?._id,
    schoolName: school?.name,
    campusName: campus?.name,
    organizationSlug: campus?.slug ?? school?.slug,
  };
}

// A grade, a comment and a corrected file share one notice per activity and
// student: each new review brings the same notice back as unread.
export async function notifyTaskReviewed(
  ctx: MutationCtx,
  {
    taskId,
    studentId,
  }: Pick<Doc<"courseTaskRecipients">, "taskId" | "studentId">,
) {
  const task = await ctx.db.get("courseTasks", taskId);
  const course = task && (await ctx.db.get("classes", task.classId));
  if (!course) return;
  // Closing the quiz sends the notice of the results that were still hidden.
  // Once its quarter is published, only a new quarter publication shows them.
  if (task.kind === "quiz") {
    const recipient = await ctx.db
      .query("courseTaskRecipients")
      .withIndex("by_taskId_and_studentId", (q) =>
        q.eq("taskId", taskId).eq("studentId", studentId),
      )
      .unique();
    if (
      !areQuizResultsAvailable(quizTaskForRecipient(task, recipient)) ||
      (await getTaskCut(ctx, task))
    )
      return;
  }
  const id = await createSystemNotification(ctx, {
    recipientId: studentId,
    kind: "course_task_reviewed",
    taskId,
    classId: course._id,
    taskTitle: task.title,
    className: course.name,
    ...(await getClassNotificationContext(ctx, course)),
    dedupeKey: `course_task_reviewed:${taskId}:${studentId}`,
  });
  // An earlier review returns the notice it already had.
  if (id)
    await ctx.db.patch("systemNotifications", id, {
      createdAt: Date.now(),
      readAt: undefined,
    });
}

export async function listClassNotificationRecipients(
  ctx: MutationCtx,
  classData: Doc<"classes">,
) {
  const recipients = new Map<Id<"users">, "student" | "teacher" | "tutor">();

  for (const teacherId of getCourseTeacherIds(classData))
    recipients.set(teacherId, "teacher");
  if (classData.tutorId && !recipients.has(classData.tutorId)) {
    recipients.set(classData.tutorId, "tutor");
  }
  for (const studentId of await listClassStudentIds(ctx, classData)) {
    if (!recipients.has(studentId)) recipients.set(studentId, "student");
  }

  return recipients;
}

export async function publishCourseNotification(
  ctx: MutationCtx,
  args: {
    recipientId: Id<"users">;
    actorId: Id<"users">;
    classData: Doc<"classes">;
    kind: "course_enrollment" | "course_assignment";
    action: "added" | "removed";
    eventKey: string;
    role: "student" | "teacher" | "tutor";
    className?: string;
  },
) {
  if (args.recipientId === args.actorId) return null;
  const context = await getClassNotificationContext(ctx, args.classData);
  return await createSystemNotification(ctx, {
    recipientId: args.recipientId,
    actorId: args.actorId,
    kind: args.kind,
    action: args.action,
    classId: args.classData._id,
    className: args.className ?? args.classData.name,
    role: args.role,
    ...context,
    dedupeKey: `${args.kind}:${args.action}:${args.eventKey}:${args.recipientId}`,
  });
}
