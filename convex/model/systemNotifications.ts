import type { PaginationOptions } from "convex/server";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { isValidTimeZone } from "../../lib/time-zone";
import { canAccessClass } from "../permissions";
import { canAccessEvent } from "./eventAccess";
import { getCourseTaskAccess } from "./courseTaskAccess";
import { createPublishedGradeReader } from "./gradebookCutState";
import { getSurveyStaffRole } from "./surveyAccess";
import { getClassTimeZone } from "./timeZone";
import { getBroadcastRole } from "./broadcastAccess";
import { isStudentEnrolled } from "./enrollments";
import { quizTaskForRecipient } from "../../lib/course-quizzes";

export type SystemNotificationKind =
  | "course_enrollment"
  | "course_assignment"
  | "class_starting_soon"
  | "class_cancelled"
  | "calendar_closure"
  | "recording_available"
  | "role_changed"
  | "organization_membership_changed"
  | "course_chat"
  | "event_chat"
  | "event_schedule"
  | "event_deleted"
  | "broadcast_chat"
  | "course_task"
  | "course_task_reminder"
  | "course_quiz_access"
  | "survey_invitation"
  | "gradebook_published"
  | "gradebook_final_published"
  | "announcement";

export type SystemNotificationAction = "added" | "removed" | "changed";

export type SystemNotificationInput = {
  recipientId: Id<"users">;
  kind: SystemNotificationKind;
  action?: SystemNotificationAction;
  actorId?: Id<"users">;
  schoolId?: Id<"schools">;
  campusId?: Id<"campuses">;
  classId?: Id<"classes">;
  eventId?: Id<"events">;
  eventTitle?: string;
  eventChatMessageId?: Id<"eventChatMessages">;
  broadcastId?: Id<"broadcasts">;
  taskId?: Id<"courseTasks">;
  messageId?: Id<"courseChatMessages">;
  taskTitle?: string;
  taskReminderGeneration?: number;
  scheduleId?: Id<"classSchedule">;
  recordingId?: Id<"recordings">;
  cancellationEventId?: Id<"classCancellationEvents">;
  calendarClosureId?: Id<"calendarClosures">;
  organizationSlug?: string;
  roomName?: string;
  className?: string;
  schoolName?: string;
  campusName?: string;
  previousOrganizationName?: string;
  role?: string;
  previousRole?: string;
  reason?: string;
  scheduledStart?: number;
  scheduledEnd?: number;
  announcementTitle?: string;
  announcementBody?: string;
  announcementUrl?: string;
  dedupeKey: string;
  surveyId?: string;
  gradebookPublicationId?: Id<"courseGradebookPublications">;
  gradebookFinalId?: Id<"courseGradebookFinals">;
  gradebookGroupName?: string;
  gradebookGroupId?: string;
  createdAt?: number;
  chatMessageCount?: number;
  chatReadThrough?: number;
};

type VisibleNotification = Doc<"systemNotifications"> & {
  taskKind?: Doc<"courseTasks">["kind"];
  taskDueAt?: number;
  taskTimeZone?: string;
};

// Includes independent task/event notices, not only human chat singletons.
export function isChatBadgeNotification(
  notification: Pick<
    SystemNotificationInput,
    "kind" | "classId" | "broadcastId" | "messageId"
  >,
) {
  return Boolean(
    (notification.classId || notification.broadcastId) &&
      (notification.kind === "course_chat" ||
        notification.kind === "broadcast_chat" ||
        notification.messageId),
  );
}

// Re-check course access on reads as enrollment/assignments can change independently.
async function getVisibleNotification(
  ctx: QueryCtx,
  notification: Doc<"systemNotifications">,
  includeTaskDetails: boolean,
): Promise<VisibleNotification | null> {
  if (notification.kind === "gradebook_final_published") {
    const final = notification.gradebookFinalId
      ? await ctx.db.get("courseGradebookFinals", notification.gradebookFinalId)
      : null;
    const course = final ? await ctx.db.get("classes", final.classId) : null;
    return final?.status === "published" &&
      course &&
      (await isStudentEnrolled(ctx, course, notification.recipientId))
      ? notification
      : null;
  }
  if (notification.kind === "gradebook_published") {
    const publication = notification.gradebookPublicationId
      ? await ctx.db.get(
          "courseGradebookPublications",
          notification.gradebookPublicationId,
        )
      : null;
    const course = publication
      ? await ctx.db.get("classes", publication.classId)
      : null;
    return publication?.status === "published" &&
      course &&
      (await isStudentEnrolled(ctx, course, notification.recipientId))
      ? notification
      : null;
  }
  if (notification.kind === "survey_invitation") {
    const campaign = await ctx.db
      .query("surveyCampaigns")
      .withIndex("by_survey_id", (q) =>
        q.eq("surveyId", notification.surveyId ?? ""),
      )
      .unique();
    if (!campaign?.enabled || !campaign.remoteActive) return null;
    const participation = await ctx.db
      .query("surveyParticipation")
      .withIndex("by_campaign_and_user", (q) =>
        q.eq("campaignId", campaign._id).eq("userId", notification.recipientId),
      )
      .unique();
    return participation &&
      participation.deliveryAllowed !== false &&
      participation.completedAt === undefined &&
      (await getSurveyStaffRole(
        ctx,
        participation.userId,
        participation.organizationSlug,
      ))
      ? notification
      : null;
  }
  if (
    notification.kind === "course_task" ||
    notification.kind === "course_task_reminder" ||
    notification.kind === "course_quiz_access"
  ) {
    const task = notification.taskId
      ? await ctx.db.get("courseTasks", notification.taskId)
      : null;
    if (!task) return null;
    const access = await getCourseTaskAccess(
      ctx,
      task,
      notification.recipientId,
    );
    if (access.kind !== "student") return null;
    if (
      notification.kind === "course_quiz_access" &&
      (!access.recipient.quizAccess ||
        notification.dedupeKey !==
          `quiz_access:${access.recipient._id}:${access.recipient.quizAccess.operationId}`)
    )
      return null;
    let reminderGeneration = notification.taskReminderGeneration;
    if (notification.messageId) {
      const message = await ctx.db.get(
        "courseChatMessages",
        notification.messageId,
      );
      if (
        !message?.event ||
        message.classId !== task.classId ||
        message.event.taskId !== task._id ||
        message.event.kind !== notification.kind ||
        access.course.chatArchivedAt !== undefined ||
        message._creationTime <=
          (access.course.chatNotificationsClearedThrough ?? 0)
      )
        return null;
      reminderGeneration = message.event.reminderGeneration;
      if (
        notification.kind === "course_task_reminder" &&
        task.dueAt !== message.event.reminderDueAt
      )
        return null;
    }
    if (
      notification.kind === "course_task_reminder" &&
      reminderGeneration !== undefined &&
      (access.recipient.submittedAt !== undefined ||
        !access.course.isActive ||
        task.manuallyClosedAt !== undefined ||
        task.reminderGeneration !== reminderGeneration ||
        (await createPublishedGradeReader(ctx)(task, access.recipient)))
    )
      return null;
    if (!includeTaskDetails) return notification;
    const effectiveTask =
      notification.kind === "course_quiz_access"
        ? quizTaskForRecipient(task, access.recipient)
        : task;
    const timeZone =
      effectiveTask.dueAt === undefined
        ? undefined
        : await getClassTimeZone(ctx, access.course);
    return {
      ...notification,
      taskTitle: task.title,
      taskKind: task.kind ?? "files",
      className: access.course.name,
      ...(effectiveTask.dueAt === undefined
        ? {}
        : { taskDueAt: effectiveTask.dueAt }),
      ...(timeZone && isValidTimeZone(timeZone)
        ? { taskTimeZone: timeZone }
        : {}),
    };
  }
  if (notification.kind === "event_chat") {
    if (!notification.eventId || !notification.chatMessageCount) return null;
    const event = await ctx.db.get("events", notification.eventId);
    return event &&
      event.chatArchivedAt === undefined &&
      notification.createdAt > (event.chatNotificationsClearedThrough ?? 0) &&
      (await canAccessEvent(ctx, notification.recipientId, event))
      ? notification
      : null;
  }
  if (notification.kind === "event_schedule") {
    const event = notification.eventId
      ? await ctx.db.get("events", notification.eventId)
      : null;
    return event && (await canAccessEvent(ctx, notification.recipientId, event))
      ? notification
      : null;
  }
  if (notification.kind === "recording_available" && notification.eventId) {
    const event = await ctx.db.get("events", notification.eventId);
    const recording = notification.recordingId
      ? await ctx.db.get("recordings", notification.recordingId)
      : null;
    const occurrence = recording?.eventOccurrenceId
      ? await ctx.db.get("eventOccurrences", recording.eventOccurrenceId)
      : null;
    return event &&
      occurrence?.eventId === event._id &&
      recording?.status === "complete" &&
      recording.url &&
      (await canAccessEvent(ctx, notification.recipientId, event))
      ? notification
      : null;
  }
  if (notification.kind === "broadcast_chat") {
    const broadcast = notification.broadcastId
      ? await ctx.db.get("broadcasts", notification.broadcastId)
      : null;
    return broadcast &&
      notification.chatMessageCount &&
      broadcast.chatArchivedAt === undefined &&
      notification.createdAt >
        (broadcast.chatNotificationsClearedThrough ?? 0) &&
      (await getBroadcastRole(ctx, notification.recipientId, broadcast))
      ? { ...notification, className: broadcast.name }
      : null;
  }
  if (notification.kind !== "course_chat") return notification;
  if (!notification.classId || !notification.chatMessageCount) return null;
  const course = await ctx.db.get("classes", notification.classId);
  return course &&
    course.chatArchivedAt === undefined &&
    notification.createdAt > (course.chatNotificationsClearedThrough ?? 0) &&
    (await canAccessClass(ctx, notification.recipientId, course))
    ? notification
    : null;
}

export function notificationPaginationOptions(options: PaginationOptions) {
  return {
    ...options,
    maximumRowsRead: Math.max(1, Math.min(options.maximumRowsRead ?? 100, 100)),
    maximumBytesRead: Math.max(
      1,
      Math.min(options.maximumBytesRead ?? 1_000_000, 1_000_000),
    ),
  };
}

export async function filterVisibleNotifications(
  ctx: QueryCtx,
  notifications: Doc<"systemNotifications">[],
  includeTaskDetails = false,
) {
  const visible = await Promise.all(
    notifications.map((item) =>
      getVisibleNotification(ctx, item, includeTaskDetails),
    ),
  );
  return visible.filter((item): item is VisibleNotification => item !== null);
}

export async function createSystemNotification(
  ctx: MutationCtx,
  input: SystemNotificationInput,
) {
  const recipient = await ctx.db.get("users", input.recipientId);
  if (!recipient?.isActive) return null;

  const existing = await ctx.db
    .query("systemNotifications")
    .withIndex("by_dedupe_key", (query) =>
      query.eq("dedupeKey", input.dedupeKey),
    )
    .unique();
  if (existing) return existing._id;

  const { createdAt = Date.now(), ...notification } = input;
  return await ctx.db.insert("systemNotifications", {
    ...notification,
    chatBadgeRelevant: isChatBadgeNotification(notification),
    createdAt,
  });
}

export async function deleteStartingSoonNotifications(
  ctx: MutationCtx,
  scheduleIds: Id<"classSchedule">[],
) {
  for (const scheduleId of new Set(scheduleIds)) {
    const notifications = await ctx.db
      .query("systemNotifications")
      .withIndex("by_schedule_and_kind", (query) =>
        query.eq("scheduleId", scheduleId).eq("kind", "class_starting_soon"),
      )
      .collect();
    await Promise.all(
      notifications.map((notification) =>
        ctx.db.delete("systemNotifications", notification._id),
      ),
    );
  }
}
