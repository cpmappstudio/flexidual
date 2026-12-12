import {
  paginationOptsValidator,
  paginationResultValidator,
} from "convex/server";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { query } from "./_generated/server";
import { internalMutation, mutation } from "./functions";
import {
  createSystemNotification,
  deleteStartingSoonNotifications,
  filterVisibleNotifications,
  notificationPaginationOptions,
  type SystemNotificationInput,
} from "./model/systemNotifications";
import {
  getClassNotificationContext,
  listClassNotificationRecipients,
} from "./model/systemNotificationEvents";
import { getCurrentUserOrThrow } from "./users";
import { courseTaskKindValidator } from "./model/courseQuizValidators";

const notificationKindValidator = v.union(
  v.literal("course_enrollment"),
  v.literal("course_assignment"),
  v.literal("class_starting_soon"),
  v.literal("class_cancelled"),
  v.literal("calendar_closure"),
  v.literal("recording_available"),
  v.literal("role_changed"),
  v.literal("organization_membership_changed"),
  v.literal("announcement"),
  v.literal("course_chat"),
  v.literal("event_chat"),
  v.literal("event_schedule"),
  v.literal("event_deleted"),
  v.literal("broadcast_chat"),
  v.literal("course_task"),
  v.literal("course_task_reminder"),
  v.literal("course_quiz_access"),
  v.literal("survey_invitation"),
  v.literal("gradebook_published"),
  v.literal("gradebook_final_published"),
);

const notificationActionValidator = v.union(
  v.literal("added"),
  v.literal("removed"),
  v.literal("changed"),
);

const notificationPayloadFields = {
  recipientId: v.id("users"),
  kind: notificationKindValidator,
  action: v.optional(notificationActionValidator),
  actorId: v.optional(v.id("users")),
  schoolId: v.optional(v.id("schools")),
  campusId: v.optional(v.id("campuses")),
  classId: v.optional(v.id("classes")),
  eventId: v.optional(v.id("events")),
  eventTitle: v.optional(v.string()),
  eventChatMessageId: v.optional(v.id("eventChatMessages")),
  broadcastId: v.optional(v.id("broadcasts")),
  taskId: v.optional(v.id("courseTasks")),
  messageId: v.optional(v.id("courseChatMessages")),
  taskTitle: v.optional(v.string()),
  taskReminderGeneration: v.optional(v.number()),
  scheduleId: v.optional(v.id("classSchedule")),
  recordingId: v.optional(v.id("recordings")),
  cancellationEventId: v.optional(v.id("classCancellationEvents")),
  calendarClosureId: v.optional(v.id("calendarClosures")),
  organizationSlug: v.optional(v.string()),
  roomName: v.optional(v.string()),
  className: v.optional(v.string()),
  schoolName: v.optional(v.string()),
  campusName: v.optional(v.string()),
  previousOrganizationName: v.optional(v.string()),
  role: v.optional(v.string()),
  previousRole: v.optional(v.string()),
  reason: v.optional(v.string()),
  scheduledStart: v.optional(v.number()),
  scheduledEnd: v.optional(v.number()),
  announcementTitle: v.optional(v.string()),
  announcementBody: v.optional(v.string()),
  announcementUrl: v.optional(v.string()),
  dedupeKey: v.string(),
  surveyId: v.optional(v.string()),
  gradebookPublicationId: v.optional(v.id("courseGradebookPublications")),
  gradebookFinalId: v.optional(v.id("courseGradebookFinals")),
  gradebookGroupName: v.optional(v.string()),
  gradebookGroupId: v.optional(v.string()),
  chatMessageCount: v.optional(v.number()),
  chatReadThrough: v.optional(v.number()),
};

const notificationFields = {
  ...notificationPayloadFields,
  createdAt: v.number(),
  readAt: v.optional(v.number()),
  chatBadgeRelevant: v.optional(v.boolean()),
};

const notificationValidator = v.object({
  _id: v.id("systemNotifications"),
  _creationTime: v.number(),
  ...notificationFields,
  taskKind: v.optional(courseTaskKindValidator),
  taskDueAt: v.optional(v.number()),
  taskTimeZone: v.optional(v.string()),
});

const publishArgs = {
  ...notificationPayloadFields,
  createdAt: v.optional(v.number()),
};

const unreadLimit = 100;
const markReadBatchSize = 100;
const upcomingClassWindowMs = 5 * 60 * 1000;
const upcomingClassBatchSize = 500;

export const list = query({
  args: { paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(notificationValidator),
  handler: async (ctx, args) => {
    const user = await getCurrentUserOrThrow(ctx);
    const result = await ctx.db
      .query("systemNotifications")
      .withIndex("by_recipient_and_created_at", (index) =>
        index.eq("recipientId", user._id),
      )
      .order("desc")
      .paginate(notificationPaginationOptions(args.paginationOpts));
    return {
      ...result,
      page: await filterVisibleNotifications(ctx, result.page, true),
    };
  },
});

// Compatibility for already-open clients. The new bell uses listUnread below
// to count beyond this bounded window without skipping visible notifications.
export const getUnreadCount = query({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    const user = await getCurrentUserOrThrow(ctx);
    const notifications = await ctx.db
      .query("systemNotifications")
      .withIndex("by_recipient_and_read_at_and_created_at", (index) =>
        index.eq("recipientId", user._id).eq("readAt", undefined),
      )
      .order("desc")
      .take(unreadLimit);
    return (await filterVisibleNotifications(ctx, notifications)).length;
  },
});

export const listUnread = query({
  args: { paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(v.id("systemNotifications")),
  handler: async (ctx, args) => {
    const user = await getCurrentUserOrThrow(ctx);
    const result = await ctx.db
      .query("systemNotifications")
      .withIndex("by_recipient_and_read_at_and_created_at", (index) =>
        index.eq("recipientId", user._id).eq("readAt", undefined),
      )
      .order("desc")
      .paginate(notificationPaginationOptions(args.paginationOpts));
    const visible = await filterVisibleNotifications(ctx, result.page);
    return { ...result, page: visible.map((item) => item._id) };
  },
});

export const markRead = mutation({
  args: { notificationId: v.id("systemNotifications") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await getCurrentUserOrThrow(ctx);
    const notification = await ctx.db.get(
      "systemNotifications",
      args.notificationId,
    );
    if (!notification || notification.recipientId !== user._id) return null;
    // Chat navigation acknowledges only messages actually displayed in the chat.
    if (
      notification.kind === "course_chat" ||
      notification.kind === "event_chat" ||
      notification.kind === "broadcast_chat"
    )
      return null;
    if (notification.readAt === undefined) {
      await ctx.db.patch("systemNotifications", notification._id, {
        readAt: Date.now(),
      });
    }
    return null;
  },
});

async function markUnreadBatch(
  ctx: Parameters<typeof createSystemNotification>[0],
  recipientId: SystemNotificationInput["recipientId"],
  through: number,
) {
  const unread = await ctx.db
    .query("systemNotifications")
    .withIndex("by_recipient_and_read_at_and_created_at", (index) =>
      index
        .eq("recipientId", recipientId)
        .eq("readAt", undefined)
        .lte("createdAt", through),
    )
    .take(markReadBatchSize);
  const readAt = Date.now();
  await Promise.all(
    unread.map((notification) =>
      ctx.db.patch("systemNotifications", notification._id, {
        readAt,
        ...(notification.kind === "course_chat" ||
        notification.kind === "event_chat" ||
        notification.kind === "broadcast_chat"
          ? { chatReadThrough: through }
          : {}),
      }),
    ),
  );
  return unread.length;
}

export const markAllRead = mutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const user = await getCurrentUserOrThrow(ctx);
    const latest = await ctx.db
      .query("systemNotifications")
      .withIndex("by_recipient_and_created_at", (q) =>
        q.eq("recipientId", user._id),
      )
      .order("desc")
      .first();
    const through = latest?.createdAt ?? 0;
    const marked = await markUnreadBatch(ctx, user._id, through);
    if (marked === markReadBatchSize) {
      await ctx.scheduler.runAfter(
        0,
        internal.systemNotifications.markAllReadInternal,
        { recipientId: user._id, through },
      );
    }
    return null;
  },
});

export const markAllReadInternal = internalMutation({
  args: { recipientId: v.id("users"), through: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const through = args.through ?? Date.now();
    const marked = await markUnreadBatch(ctx, args.recipientId, through);
    if (marked === markReadBatchSize) {
      await ctx.scheduler.runAfter(
        0,
        internal.systemNotifications.markAllReadInternal,
        { ...args, through },
      );
    }
    return null;
  },
});

export const publish = internalMutation({
  args: publishArgs,
  returns: v.union(v.id("systemNotifications"), v.null()),
  handler: async (ctx, args) =>
    await createSystemNotification(ctx, args as SystemNotificationInput),
});

export const publishUpcomingClasses = internalMutation({
  args: { now: v.optional(v.number()) },
  returns: v.number(),
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    const schedules = await ctx.db
      .query("classSchedule")
      .withIndex("by_status", (index) =>
        index
          .eq("status", "scheduled")
          .gt("scheduledStart", now)
          .lte("scheduledStart", now + upcomingClassWindowMs),
      )
      .take(upcomingClassBatchSize);

    let published = 0;
    for (const schedule of schedules) {
      if (
        schedule.sessionType !== undefined &&
        schedule.sessionType !== "live"
      ) {
        continue;
      }
      const classData = await ctx.db.get("classes", schedule.classId);
      if (!classData?.isActive) continue;

      const [context, recipients] = await Promise.all([
        getClassNotificationContext(ctx, classData),
        listClassNotificationRecipients(ctx, classData),
      ]);
      for (const [recipientId, role] of recipients) {
        const notificationId = await createSystemNotification(ctx, {
          recipientId,
          kind: "class_starting_soon",
          classId: classData._id,
          scheduleId: schedule._id,
          className: classData.name,
          roomName: schedule.roomName,
          role,
          scheduledStart: schedule.scheduledStart,
          scheduledEnd: schedule.scheduledEnd,
          ...context,
          dedupeKey: `class_starting_soon:${schedule._id}:${recipientId}`,
        });
        if (notificationId) published += 1;
      }
    }

    return published;
  },
});

export const publishClassCancellation = internalMutation({
  args: { cancellationEventId: v.id("classCancellationEvents") },
  returns: v.number(),
  handler: async (ctx, args) => {
    const event = await ctx.db.get(
      "classCancellationEvents",
      args.cancellationEventId,
    );
    if (!event) return 0;

    await deleteStartingSoonNotifications(ctx, event.affectedScheduleIds);
    const [classData, schedule] = await Promise.all([
      ctx.db.get("classes", event.classId),
      ctx.db.get("classSchedule", event.scheduleId),
    ]);
    if (!classData || !schedule) return 0;

    const [context, recipients] = await Promise.all([
      getClassNotificationContext(ctx, classData),
      listClassNotificationRecipients(ctx, classData),
    ]);
    let published = 0;
    for (const [recipientId, role] of recipients) {
      if (recipientId === event.actorId) continue;
      const notificationId = await createSystemNotification(ctx, {
        recipientId,
        kind: "class_cancelled",
        actorId: event.actorId,
        classId: classData._id,
        scheduleId: schedule._id,
        cancellationEventId: event._id,
        className: classData.name,
        role,
        reason: event.reason,
        scheduledStart: schedule.scheduledStart,
        scheduledEnd: schedule.scheduledEnd,
        ...context,
        dedupeKey: `class_cancelled:${event._id}:${recipientId}`,
      });
      if (notificationId) published += 1;
    }
    return published;
  },
});

export const publishCalendarClosureBatch = internalMutation({
  args: {
    closureId: v.id("calendarClosures"),
    paginationOpts: paginationOptsValidator,
  },
  returns: v.number(),
  handler: async (ctx, args) => {
    const closure = await ctx.db.get("calendarClosures", args.closureId);
    if (!closure || closure.status !== "completed") return 0;

    const occurrences = await ctx.db
      .query("calendarClosureOccurrences")
      .withIndex("by_closure", (query) =>
        query.eq("closureId", closure._id).eq("status", "cancelled"),
      )
      .paginate(args.paginationOpts);
    const scheduleIds = occurrences.page.map(
      (occurrence) => occurrence.scheduleId,
    );

    await deleteStartingSoonNotifications(ctx, scheduleIds);
    const [school, campus] = await Promise.all([
      ctx.db.get("schools", closure.schoolId),
      closure.campusId
        ? ctx.db.get("campuses", closure.campusId)
        : Promise.resolve(null),
    ]);
    const recipients = new Map<
      SystemNotificationInput["recipientId"],
      {
        role: string;
        campusId?: SystemNotificationInput["campusId"];
        organizationSlug?: string;
      }
    >();
    for (const scheduleId of scheduleIds) {
      const schedule = await ctx.db.get("classSchedule", scheduleId);
      if (!schedule) continue;
      const classData = await ctx.db.get("classes", schedule.classId);
      if (!classData) continue;
      const classContext = await getClassNotificationContext(ctx, classData);
      for (const [recipientId, role] of await listClassNotificationRecipients(
        ctx,
        classData,
      )) {
        if (recipientId !== closure.createdBy && !recipients.has(recipientId)) {
          recipients.set(recipientId, {
            role,
            campusId: campus?._id ?? classContext.campusId,
            organizationSlug:
              campus?.slug ?? classContext.organizationSlug ?? school?.slug,
          });
        }
      }
    }

    let published = 0;
    for (const [recipientId, context] of recipients) {
      const notificationId = await createSystemNotification(ctx, {
        recipientId,
        kind: "calendar_closure",
        actorId: closure.createdBy,
        schoolId: school?._id,
        campusId: context.campusId,
        calendarClosureId: closure._id,
        organizationSlug: context.organizationSlug,
        schoolName: school?.name,
        campusName: campus?.name,
        role: context.role,
        reason: closure.reason,
        scheduledStart: closure.startsAt,
        scheduledEnd: closure.endsAt,
        dedupeKey: `calendar_closure:${closure._id}:${recipientId}`,
      });
      if (notificationId) published += 1;
    }

    if (!occurrences.isDone) {
      await ctx.scheduler.runAfter(
        0,
        internal.systemNotifications.publishCalendarClosureBatch,
        {
          closureId: closure._id,
          paginationOpts: {
            ...args.paginationOpts,
            cursor: occurrences.continueCursor,
          },
        },
      );
    }
    return published;
  },
});
