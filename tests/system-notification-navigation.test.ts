import assert from "node:assert/strict";
import test from "node:test";
import { getSystemNotificationHref } from "../lib/system-notification-navigation";

test("individual quiz and review notices open the activity directly", () => {
  for (const kind of ["course_quiz_access", "course_task_reviewed"] as const)
    assert.equal(
      getSystemNotificationHref({
        kind,
        organizationSlug: "campus",
        classId: "course" as never,
        taskId: "quiz" as never,
      }),
      "/campus/classes/course?task=quiz",
    );
});

test("survey invitations open the catalog with the selected survey", () => {
  assert.equal(
    getSystemNotificationHref({
      kind: "survey_invitation",
      organizationSlug: "campus",
      surveyId: "test-id",
    }),
    "/campus/catalog?survey=test-id",
  );
  assert.equal(
    getSystemNotificationHref({
      kind: "survey_invitation",
      surveyId: "test-id",
    }),
    null,
  );
});

test("message-backed events open chat while direct task notices open the assignment", () => {
  assert.equal(
    getSystemNotificationHref({
      kind: "course_task",
      organizationSlug: "campus",
      classId: "course" as never,
      taskId: "task" as never,
      messageId: "message" as never,
    }),
    "/campus/chats/course?message=message",
  );
  assert.equal(
    getSystemNotificationHref({
      kind: "course_task",
      organizationSlug: "campus",
      classId: "course" as never,
      taskId: "task" as never,
    }),
    "/campus/classes/course?task=task",
  );
  assert.equal(
    getSystemNotificationHref({
      kind: "course_task_reminder",
      organizationSlug: "campus",
      classId: "course" as never,
      messageId: "message" as never,
      action: "removed",
    }),
    null,
  );
});

test("routes class notifications to their contextual destinations", () => {
  assert.equal(
    getSystemNotificationHref({
      kind: "course_chat",
      organizationSlug: "main-campus",
      classId: "class-id" as never,
    }),
    "/main-campus/chats/class-id",
  );
  assert.equal(
    getSystemNotificationHref({
      kind: "class_starting_soon",
      organizationSlug: "main-campus",
      roomName: "science room",
    }),
    "/main-campus/classroom/science%20room",
  );
  assert.equal(
    getSystemNotificationHref({
      kind: "class_cancelled",
      organizationSlug: "main-campus",
    }),
    "/main-campus/calendar",
  );
  assert.equal(
    getSystemNotificationHref({
      kind: "calendar_closure",
      organizationSlug: "main-campus",
    }),
    "/main-campus/calendar",
  );
  assert.equal(
    getSystemNotificationHref({
      kind: "recording_available",
      organizationSlug: "main-campus",
      classId: "class-id" as never,
    }),
    "/main-campus/classes/class-id",
  );
  assert.equal(
    getSystemNotificationHref({
      kind: "course_task",
      organizationSlug: "main-campus",
      classId: "class-id" as never,
    }),
    "/main-campus/classes/class-id",
  );
  assert.equal(
    getSystemNotificationHref({
      kind: "course_task_reminder",
      organizationSlug: "main-campus",
      classId: "class-id" as never,
      taskId: "task-id" as never,
    }),
    "/main-campus/classes/class-id?task=task-id",
  );
});

test("event notifications open the consolidated calendar view", () => {
  assert.equal(
    getSystemNotificationHref({
      kind: "event_schedule",
      organizationSlug: "main-campus",
      eventId: "event-id" as never,
    }),
    "/main-campus/calendar?eventId=event-id",
  );
  assert.equal(
    getSystemNotificationHref({
      kind: "recording_available",
      organizationSlug: "main-campus",
      eventId: "event-id" as never,
    }),
    "/main-campus/calendar?eventId=event-id&tab=recordings",
  );
  assert.equal(
    getSystemNotificationHref({
      kind: "recording_available",
      organizationSlug: "main-campus",
      eventId: "event-id" as never,
      recordingId: "recording-id" as never,
    }),
    "/main-campus/calendar?eventId=event-id&tab=recordings&recordingId=recording-id",
  );
  assert.equal(
    getSystemNotificationHref({
      kind: "event_chat",
      organizationSlug: "main-campus",
      eventId: "event-id" as never,
    }),
    "/main-campus/chats/events/event-id",
  );
});

test("removed memberships do not navigate to inaccessible organizations", () => {
  assert.equal(
    getSystemNotificationHref({
      kind: "organization_membership_changed",
      action: "removed",
      organizationSlug: "former-campus",
    }),
    null,
  );
});

test("removed course access does not navigate to an inaccessible course", () => {
  assert.equal(
    getSystemNotificationHref({
      kind: "course_enrollment",
      action: "removed",
      organizationSlug: "former-campus",
      classId: "class-id" as never,
    }),
    null,
  );
});

test("cut publication notices open the gradebook and encode the selected cut", () => {
  assert.equal(
    getSystemNotificationHref({
      kind: "gradebook_published",
      organizationSlug: "campus",
      classId: "course" as never,
      gradebookGroupId: "cut & 1",
    }),
    "/campus/classes/course?tab=gradebook&group=cut%20%26%201",
  );
});
