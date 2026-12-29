import { convexTest } from "convex-test";
import type { FunctionReturnType } from "convex/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { canSubmitCourseTask } from "./model/courseTaskAccess";
import { assignOpenCourseTasksToStudent } from "./model/courseTaskPublication";
import schema from "./schema";
import { taskChatReference } from "../lib/chat-references";
import { modules } from "./test.setup";

const NOW = Date.UTC(2026, 8, 28, 12);
const HOUR = 3_600_000;
const DAY = 86_400_000;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

async function setup() {
  const t = convexTest(schema, modules);
  const data = await t.run(async (ctx) => {
    const roles = [
      "admin",
      "teacher",
      "tutor",
      "student",
      "classmate",
      "newStudent",
      "outsider",
    ] as const;
    const users = {} as Record<(typeof roles)[number], Id<"users">>;
    for (const role of roles) {
      users[role] = await ctx.db.insert("users", {
        clerkId: role,
        firstName: role,
        lastName: "Test",
        fullName: `${role} Test`,
        isActive: true,
        createdAt: NOW,
      });
    }
    const schoolId = await ctx.db.insert("schools", {
      name: "School",
      slug: "school",
      isActive: true,
      createdAt: NOW,
      createdBy: users.admin,
    });
    const campusId = await ctx.db.insert("campuses", {
      schoolId,
      name: "Campus",
      slug: "campus",
      timeZone: "UTC",
      isActive: true,
      createdAt: NOW,
      createdBy: users.admin,
    });
    const curriculumId = await ctx.db.insert("curriculums", {
      schoolId,
      title: "Math",
      gradeCodes: ["05"],
      isActive: true,
      createdAt: NOW,
      createdBy: users.admin,
    });
    await ctx.db.insert("roleAssignments", {
      userId: users.admin,
      role: "admin",
      orgType: "school",
      orgId: schoolId,
      schoolId,
      assignedAt: NOW,
      assignedBy: users.admin,
    });
    for (const studentId of [
      users.student,
      users.classmate,
      users.newStudent,
    ]) {
      await ctx.db.insert("roleAssignments", {
        userId: studentId,
        role: "student",
        orgType: "campus",
        orgId: campusId,
        schoolId,
        gradeCode: "05",
        assignedAt: NOW,
        assignedBy: users.admin,
      });
    }
    const classId = await ctx.db.insert("classes", {
      schoolId,
      campusId,
      curriculumId,
      teacherId: users.teacher,
      tutorId: users.tutor,
      name: "Math 5",
      gradeCode: "05",
      endDate: NOW + 7 * DAY,
      enrollmentsMigratedAt: NOW,
      isActive: true,
      createdAt: NOW,
      createdBy: users.admin,
    });
    for (const studentId of [users.student, users.classmate]) {
      await ctx.db.insert("classEnrollments", {
        classId,
        studentId,
        enrolledAt: NOW,
        enrolledBy: users.admin,
      });
    }
    return { users, classId, campusId, schoolId };
  });
  return {
    t,
    ...data,
    teacher: t.withIdentity({ subject: "teacher" }),
    admin: t.withIdentity({ subject: "admin" }),
    tutor: t.withIdentity({ subject: "tutor" }),
    student: t.withIdentity({ subject: "student" }),
    classmate: t.withIdentity({ subject: "classmate" }),
    outsider: t.withIdentity({ subject: "outsider" }),
    newStudent: t.withIdentity({ subject: "newStudent" }),
  };
}

test("chat task suggestions and references respect publication, open state, recipients and external-link permissions", async () => {
  const s = await setup();
  const openId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Open task www.example.com",
  });
  const closedId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Closed task",
  });
  await s.teacher.mutation(api.courseTasks.setClosed, {
    taskId: closedId,
    closed: true,
  });
  const futureId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Future task",
    availableAt: NOW + HOUR,
  });
  const draftId = await s.t.run((ctx) =>
    ctx.db.insert("courseTasks", {
      classId: s.classId,
      createdBy: s.users.teacher,
      isDraft: true,
      title: "Draft task",
      allowLateSubmissions: true,
      updatedAt: NOW,
    }),
  );
  const args = {
    classId: s.classId,
    now: NOW,
    search: "",
    paginationOpts: { numItems: 1, cursor: null as string | null },
  };
  const ids: Id<"courseTasks">[] = [];
  let isDone = false;
  for (let page = 0; page < 10 && !isDone; page++) {
    const result: FunctionReturnType<
      typeof api.courseChatMessages.listReferenceTasks
    > = await s.student.query(api.courseChatMessages.listReferenceTasks, args);
    ids.push(...result.page.map((task) => task.taskId));
    args.paginationOpts.cursor = result.continueCursor;
    isDone = result.isDone;
  }
  expect(isDone).toBe(true);
  expect(ids).toEqual([openId]);
  const queryArgs = {
    ...args,
    search: "Open",
    paginationOpts: { numItems: 20, cursor: null },
  };
  expect(
    (
      await s.teacher.query(
        api.courseChatMessages.listReferenceTasks,
        queryArgs,
      )
    ).page.map((task) => task.taskId),
  ).toEqual([openId]);
  expect(
    (await s.tutor.query(api.courseChatMessages.listReferenceTasks, queryArgs))
      .page,
  ).toEqual([]);
  await expect(
    s.outsider.query(api.courseChatMessages.listReferenceTasks, queryArgs),
  ).rejects.toThrow("PERMISSION_DENIED");
  const body = taskChatReference(openId, "Open task www.example.com");
  await s.student.mutation(api.courseChatMessages.send, {
    classId: s.classId,
    body,
  });
  await expect(
    s.student.mutation(api.courseChatMessages.send, {
      classId: s.classId,
      body: body + " https://example.com",
    }),
  ).rejects.toThrow("CHAT_ATTACHMENTS_DISABLED");
  for (const id of [futureId, draftId])
    await expect(
      s.teacher.mutation(api.courseChatMessages.send, {
        classId: s.classId,
        body: taskChatReference(id, "Hidden"),
      }),
    ).rejects.toThrow("INVALID_CHAT_REFERENCE");
  const otherId = await s.t.run(async (ctx) => {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- omit system fields when cloning the fixture
    const { _id, _creationTime, ...course } = (await ctx.db.get(s.classId))!;
    const classId = await ctx.db.insert("classes", {
      ...course,
      name: "Other course",
    });
    return ctx.db.insert("courseTasks", {
      classId,
      title: "Other course task",
      createdBy: s.users.teacher,
      releasedAt: NOW,
      allowLateSubmissions: true,
      updatedAt: NOW,
    });
  });
  await expect(
    s.teacher.mutation(api.courseChatMessages.send, {
      classId: s.classId,
      body: taskChatReference(otherId, "Other"),
    }),
  ).rejects.toThrow("INVALID_CHAT_REFERENCE");
  await s.t.run(async (ctx) => {
    const recipient = await ctx.db
      .query("courseTaskRecipients")
      .withIndex("by_taskId_and_studentId", (q) =>
        q.eq("taskId", openId).eq("studentId", s.users.student),
      )
      .unique();
    await ctx.db.delete(recipient!._id);
  });
  await expect(
    s.student.mutation(api.courseChatMessages.send, {
      classId: s.classId,
      body,
    }),
  ).rejects.toThrow("INVALID_CHAT_REFERENCE");
  expect(
    (
      await s.student.query(
        api.courseChatMessages.listReferenceTasks,
        queryArgs,
      )
    ).page,
  ).toEqual([]);
});

test("chat references follow each reader's current task access without changing the stored message", async () => {
  const s = await setup();
  const taskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Fractions",
  });
  const reference = taskChatReference(taskId, "Fractions");
  const body = `Review ${reference} and ${reference}`;
  const messageId = await s.teacher.mutation(api.courseChatMessages.send, {
    classId: s.classId,
    body,
  });
  await s.teacher.mutation(api.courseChatMessages.setPinned, {
    messageId,
    pinned: true,
  });
  const args = {
    classId: s.classId,
    paginationOpts: { cursor: null, numItems: 20 },
  };
  async function checkReader(
    reader: typeof s.student,
    availableTaskIds: Id<"courseTasks">[],
  ) {
    const [message, feed, pins] = await Promise.all([
      reader.query(api.courseChatMessages.get, { messageId }),
      reader.query(api.courseChatMessages.list, args),
      reader.query(api.courseChatMessages.listPinned, args),
    ]);
    for (const result of [
      message,
      feed.page.find((item) => item._id === messageId),
      pins.page.find((item) => item._id === messageId),
    ])
      expect(result).toMatchObject({ body, availableTaskIds });
  }
  for (const reader of [s.teacher, s.admin, s.student, s.classmate])
    await checkReader(reader, [taskId]);
  await checkReader(s.tutor, []);
  await expect(
    s.outsider.query(api.courseChatMessages.list, args),
  ).rejects.toThrow("PERMISSION_DENIED");

  await s.teacher.mutation(api.courseTasks.setClosed, { taskId, closed: true });
  await checkReader(s.student, [taskId]);
  await s.t.run(async (ctx) => {
    const recipient = await ctx.db
      .query("courseTaskRecipients")
      .withIndex("by_taskId_and_studentId", (q) =>
        q.eq("taskId", taskId).eq("studentId", s.users.student),
      )
      .unique();
    await ctx.db.delete(recipient!._id);
  });
  await checkReader(s.student, []);
  await checkReader(s.classmate, [taskId]);
  await expect(
    s.student.query(api.courseTasks.get, { taskId }),
  ).rejects.toThrow("PERMISSION_DENIED");
  await s.teacher.mutation(api.courseTasks.remove, { taskId });
  await checkReader(s.teacher, []);
  const stored = await s.t.run((ctx) =>
    ctx.db.get("courseChatMessages", messageId),
  );
  expect(stored).toMatchObject({ body });
  expect(stored).not.toHaveProperty("availableTaskIds");
});

test("publishes immediately to enrolled students and protects access", async () => {
  const s = await setup();
  await expect(
    s.tutor.mutation(api.courseTasks.create, {
      classId: s.classId,
      title: "Tutor task",
    }),
  ).rejects.toThrow("PERMISSION_DENIED");
  const taskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "  Fractions  ",
  });
  const task = await s.student.query(api.courseTasks.get, { taskId });
  expect(task).toMatchObject({ title: "Fractions", releasedAt: NOW });
  expect(
    await s.student.query(api.courseTasks.get, { taskId: "invalid-id" }),
  ).toBeNull();
  expect(
    await s.student.query(api.courseTasks.get, { taskId: s.classId }),
  ).toBeNull();
  expect(task?.allowLateSubmissions).toBe(true);
  await expect(s.tutor.query(api.courseTasks.get, { taskId })).rejects.toThrow(
    "PERMISSION_DENIED",
  );
  await expect(
    s.outsider.query(api.courseTasks.listForClass, {
      classId: s.classId,
      paginationOpts: { cursor: null, numItems: 10 },
    }),
  ).rejects.toThrow("PERMISSION_DENIED");
  const studentPage = await s.student.query(api.courseTasks.listForClass, {
    classId: s.classId,
    paginationOpts: { cursor: null, numItems: 10 },
  });
  expect(studentPage.page.map((item) => item._id)).toEqual([taskId]);
  await vi.advanceTimersByTimeAsync(0);
  await s.t.finishInProgressScheduledFunctions();
  const rows = await s.t.run(async (ctx) => ({
    recipients: await ctx.db
      .query("courseTaskRecipients")
      .withIndex("by_taskId_and_studentId", (q) => q.eq("taskId", taskId))
      .collect(),
    notifications: await ctx.db
      .query("systemNotifications")
      .withIndex("by_class_and_kind", (q) =>
        q.eq("classId", s.classId).eq("kind", "course_task"),
      )
      .collect(),
  }));
  expect(rows.recipients).toHaveLength(2);
  expect(rows.notifications).toHaveLength(2);
  expect(rows.notifications[0]).toMatchObject({
    taskId,
    taskTitle: "Fractions",
  });
});

test("student pending assignments follow delivery access, deadlines, and submission state", async () => {
  const s = await setup();
  const laterId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Later deadline",
    dueAt: NOW + 2 * DAY,
    allowLateSubmissions: false,
  });
  const soonerId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Sooner deadline",
    description: "Show your calculations",
    dueAt: NOW + HOUR,
    allowLateSubmissions: false,
  });
  const undatedId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "No deadline",
  });
  await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Scheduled",
    availableAt: NOW + HOUR,
  });
  const pending = () =>
    s.student.query(api.courseTasks.listMyPending, {
      classIds: [s.classId],
      now: NOW,
    });
  expect((await pending()).map((task) => task.taskId)).toEqual([
    soonerId,
    laterId,
    undatedId,
  ]);
  expect((await pending())[0].description).toBe("Show your calculations");
  expect(
    await s.outsider.query(api.courseTasks.listMyPending, {
      classIds: [s.classId],
      now: NOW,
    }),
  ).toEqual([]);
  await s.t.run(async (ctx) => {
    const recipient = await ctx.db
      .query("courseTaskRecipients")
      .withIndex("by_taskId_and_studentId", (q) =>
        q.eq("taskId", soonerId).eq("studentId", s.users.student),
      )
      .unique();
    await ctx.db.patch("courseTaskRecipients", recipient!._id, {
      submittedAt: NOW,
    });
  });
  expect((await pending()).map((task) => task.taskId)).toEqual([
    laterId,
    undatedId,
  ]);
  expect(
    (
      await s.student.query(api.courseTasks.listMyPending, {
        classIds: [],
        now: NOW,
      })
    ).length,
  ).toBe(0);
  expect((await pending()).every((task) => task.className === "Math 5")).toBe(
    true,
  );
});

test("the student home separates open work, missed graded work and reviewed work", async () => {
  const s = await setup();
  const grading = { maxPoints: 20, scaleMax: 100, decimalPlaces: 0 };
  const add = (
    title: string,
    task: Partial<Doc<"courseTasks">>,
    recipient: Partial<Doc<"courseTaskRecipients">> = {},
    grade?: Partial<Doc<"courseTaskGrades">["published"]> & { points: number },
  ) =>
    s.t.run(async (ctx) => {
      const taskId = await ctx.db.insert("courseTasks", {
        classId: s.classId,
        createdBy: s.users.teacher,
        title,
        grading,
        releasedAt: NOW - 5 * DAY,
        allowLateSubmissions: false,
        updatedAt: NOW,
        ...task,
      });
      const recipientId = await ctx.db.insert("courseTaskRecipients", {
        taskId,
        studentId: s.users.student,
        classId: s.classId,
        releasedAt: NOW - 5 * DAY,
        assignedAt: NOW - 5 * DAY,
        submissionRevision: recipient.submittedAt === undefined ? 0 : 1,
        ...recipient,
      });
      if (grade)
        await ctx.db.insert("courseTaskGrades", {
          taskId,
          classId: s.classId,
          studentId: s.users.student,
          recipientId,
          version: 1,
          published: {
            submissionRevision: recipient.submittedAt === undefined ? 0 : 1,
            updatedAt: NOW - HOUR,
            authorId: s.users.teacher,
            ...grade,
          } as Doc<"courseTaskGrades">["published"],
          lastOperationId: title,
          lastOperationBy: s.users.teacher,
          lastOperationKind: "publish",
        });
      return { taskId, recipientId };
    });
  const quiz = { durationMinutes: 30 };
  const feedback = (updatedAt: number) => ({
    text: "Well done",
    authorId: s.users.teacher,
    createdAt: updatedAt,
    updatedAt,
    forRevision: 1,
  });
  await add("Late", { dueAt: NOW - HOUR, allowLateSubmissions: true });
  await add(
    "Quiz in progress",
    { kind: "quiz", quiz, dueAt: NOW + 10 * 60_000 },
    { quizAttempt: { startedAt: NOW, timeLimitAt: NOW + 30 * 60_000 } },
  );
  await add("Missed", { dueAt: NOW - DAY });
  await add("Closed by teacher", { manuallyClosedAt: NOW - HOUR });
  await add("Missed without grading", { dueAt: NOW - 2, grading: undefined });
  await add("Late without grading", {
    dueAt: NOW - HOUR,
    allowLateSubmissions: true,
    grading: undefined,
  });
  await add(
    "Late but graded on paper",
    { dueAt: NOW - HOUR, allowLateSubmissions: true },
    {},
    { points: 11, updatedAt: NOW - DAY },
  );
  await add(
    "Graded before its date",
    { dueAt: NOW + DAY },
    {},
    {
      points: 12,
      updatedAt: NOW - DAY,
    },
  );
  await add("Due today without grading", {
    dueAt: NOW + 11 * 60_000,
    grading: undefined,
  });
  await add("Missed long ago", { dueAt: NOW - 3 * DAY });
  await add(
    "Missed quiz with a zero",
    { kind: "quiz", quiz: { ...quiz, closedAt: NOW - 2 }, dueAt: NOW - 2 },
    {},
    { points: 0, source: "no_attempt" } as { points: number },
  );
  await add("Graded on paper", { dueAt: NOW - 3 }, {}, { points: 18 });
  await add(
    "Commented",
    {},
    { submittedAt: NOW - DAY, feedback: feedback(NOW - 2 * HOUR) },
  );
  await add(
    "Resubmitted after its grade",
    {},
    { submittedAt: NOW, submissionRevision: 2 },
    { points: 5 },
  );
  await add("Waiting for review", {}, { submittedAt: NOW });
  const corrected = await add("Corrected", {}, { submittedAt: NOW - DAY });
  await s.t.run((ctx) =>
    ctx.db.insert("courseTaskFiles", {
      taskId: corrected.taskId,
      recipientId: corrected.recipientId,
      kind: "submission",
      uploadedBy: s.users.student,
      name: "work.pdf",
      contentType: "application/pdf",
      size: 1,
      state: "active",
      lastCorrection: {
        authorId: s.users.teacher,
        updatedAt: NOW - 3 * HOUR,
        saveId: "one",
      },
    }),
  );

  const home = await s.student.query(api.courseTasks.listMyHomeTasks, {
    classIds: [s.classId],
    now: NOW,
  });
  expect(home.pending).toMatchObject([
    { title: "Late", quiz: false },
    {
      title: "Quiz in progress",
      quiz: true,
      quizEndsAt: NOW + 10 * 60_000,
      individualAccess: false,
    },
    { title: "Due today without grading" },
  ]);
  expect(
    home.missed.map(({ title, closedAt, quiz }) => [title, closedAt, quiz]),
  ).toEqual([
    ["Closed by teacher", NOW - HOUR, false],
    ["Missed", NOW - DAY, false],
    ["Missed long ago", NOW - 3 * DAY, false],
  ]);
  expect(
    (await s.student.query(api.courseTasks.listMyReviewed, {})).map(
      ({ title, grade, comment, correctedFile }) => ({
        title,
        grade,
        comment,
        correctedFile,
      }),
    ),
  ).toEqual([
    {
      title: "Missed quiz with a zero",
      grade: { points: 0, max: 20 },
      comment: undefined,
      correctedFile: false,
    },
    {
      title: "Graded on paper",
      grade: { points: 18, max: 20 },
      comment: undefined,
      correctedFile: false,
    },
    {
      title: "Commented",
      grade: undefined,
      comment: "Well done",
      correctedFile: false,
    },
  ]);
  const history = await s.student.query(
    api.courseTasks.listStudentTasksForClass,
    {
      classId: s.classId,
      now: NOW,
      paginationOpts: { cursor: null, numItems: 50 },
    },
  );
  const statuses = Object.fromEntries(
    history.page.map(({ title, status }) => [title, status]),
  );
  expect(statuses).toMatchObject({
    "Graded before its date": "graded",
    "Graded on paper": "graded",
    "Missed quiz with a zero": "graded",
    "Resubmitted after its grade": "submitted",
    "Late without grading": "pending",
    Missed: "closed",
  });
  // For the staff: no grade yet, or handed in again after its grade.
  const graded = await add("Graded", {}, { submittedAt: NOW }, { points: 9 });
  // Correcting a grade the student already sees leaves nothing to grade.
  await s.t.run(async (ctx) => {
    const grade = await ctx.db
      .query("courseTaskGrades")
      .withIndex("by_taskId_and_studentId", (q) =>
        q.eq("taskId", graded.taskId).eq("studentId", s.users.student),
      )
      .unique();
    await ctx.db.patch("courseTaskGrades", grade!._id, {
      draft: {
        points: 10,
        submissionRevision: 1,
        updatedAt: NOW,
        authorId: s.users.teacher,
      },
    });
  });
  const drafted = await add("Draft saved", {}, { submittedAt: NOW + 1 });
  await s.t.run((ctx) =>
    ctx.db.insert("courseTaskGrades", {
      taskId: drafted.taskId,
      classId: s.classId,
      studentId: s.users.student,
      recipientId: drafted.recipientId,
      version: 1,
      draft: {
        points: 7,
        submissionRevision: 1,
        updatedAt: NOW,
        authorId: s.users.teacher,
      },
      lastOperationId: "draft",
      lastOperationBy: s.users.teacher,
      lastOperationKind: "draft",
    }),
  );
  await add("Not graded work", { grading: undefined }, { submittedAt: NOW });
  await add("Older quiz", { kind: "quiz", quiz }, { submittedAt: NOW - 9 });
  const campus = await s.t.run((ctx) => ctx.db.get("campuses", s.campusId));
  const target = { studentId: s.users.student, orgSlug: campus!.slug };
  const toGrade = await s.admin.query(
    api.courseTasks.listStudentToGrade,
    target,
  );
  // The newest submission, yet last: its grade only has to be published.
  expect(toGrade.at(-1)).toMatchObject({ title: "Draft saved", draft: true });
  expect(
    toGrade.map(({ title, quiz, draft }) => [title, quiz, draft]).sort(),
  ).toEqual([
    ["Commented", false, false],
    ["Corrected", false, false],
    ["Draft saved", false, true],
    ["Older quiz", true, false],
    ["Resubmitted after its grade", false, false],
    ["Waiting for review", false, false],
  ]);
  expect(
    await s.student.query(api.courseTasks.listStudentToGrade, target),
  ).toEqual([]);
  expect(
    await s.outsider.query(api.courseTasks.listMyHomeTasks, {
      classIds: [s.classId],
      now: NOW,
    }),
  ).toEqual({ pending: [], missed: [] });
  expect(await s.outsider.query(api.courseTasks.listMyReviewed, {})).toEqual(
    [],
  );
});

test("work from quarters that take only a final grade leaves the lists to act on", async () => {
  const s = await setup();
  const q2End = Date.UTC(2026, 11, 18);
  const now = Date.UTC(2027, 0, 20);
  const periodId = await s.t.run(async (ctx) => {
    const id = await ctx.db.insert("academicPeriods", {
      schoolId: s.schoolId,
      name: "2026-2027",
      startDate: "2026-08-17",
      endDate: "2027-05-28",
      createdAt: NOW,
      createdBy: s.users.admin,
    });
    await ctx.db.patch("classes", s.classId, {
      academicPeriodId: id,
      endDate: undefined,
    });
    return id;
  });
  const add = (
    title: string,
    task: Partial<Doc<"courseTasks">>,
    submittedAt?: number,
  ) =>
    s.t.run(async (ctx) => {
      const taskId = await ctx.db.insert("courseTasks", {
        classId: s.classId,
        createdBy: s.users.teacher,
        title,
        grading: { maxPoints: 20, scaleMax: 100, decimalPlaces: 0 },
        releasedAt: NOW,
        allowLateSubmissions: false,
        updatedAt: NOW,
        ...task,
      });
      await ctx.db.insert("courseTaskRecipients", {
        taskId,
        studentId: s.users.student,
        classId: s.classId,
        releasedAt: NOW,
        assignedAt: NOW,
        submissionRevision: submittedAt === undefined ? 0 : 1,
        submittedAt,
      });
    });
  const q3 = { periodId, groupId: "q3" };
  for (const submittedAt of [undefined, NOW]) {
    const name = submittedAt ? "Submitted" : "Missed";
    await add(`${name} in Q2`, { dueAt: q2End - 1 }, submittedAt);
    await add(
      `${name} closed in Q2`,
      { manuallyClosedAt: q2End - DAY },
      submittedAt,
    );
    await add(`${name} after Q2`, { dueAt: q2End }, submittedAt);
    await add(
      `${name} of Q3`,
      { dueAt: q2End - 1, academicPeriodGroup: q3 },
      submittedAt,
    );
  }
  await add("Late in Q2", { dueAt: q2End - 1, allowLateSubmissions: true });
  await add("Undated", {});
  const lists = async () => {
    const home = await s.student.query(api.courseTasks.listMyHomeTasks, {
      classIds: [s.classId],
      now,
    });
    const toGrade = await s.admin.query(api.courseTasks.listStudentToGrade, {
      studentId: s.users.student,
      orgSlug: "campus",
    });
    return [home.pending, home.missed, toGrade].map((tasks) =>
      tasks.map(({ title }) => title).sort(),
    );
  };
  expect((await lists()).map(({ length }) => length)).toEqual([2, 4, 4]);
  await s.t.run((ctx) =>
    ctx.db.patch("academicPeriods", periodId, {
      groups: [
        { id: "q1", name: "Q1", endDate: "2026-10-16", weightBps: 2500 },
        { id: "q2", name: "Q2", endDate: "2026-12-17", weightBps: 2500 },
        { id: "q3", name: "Q3", endDate: "2027-03-12", weightBps: 2500 },
        { id: "q4", name: "Q4", endDate: "2027-05-28", weightBps: 2500 },
      ],
    }),
  );
  expect(await lists()).toEqual([
    ["Undated"],
    ["Missed after Q2", "Missed of Q3"],
    ["Submitted after Q2", "Submitted of Q3"],
  ]);
});

test("the next class of each course skips cancelled ones", async () => {
  const s = await setup();
  await s.t.run(async (ctx) => {
    for (const [hours, status] of [
      [-2, "completed"],
      [1, "cancelled"],
      [26, "scheduled"],
      [50, "scheduled"],
    ] as const)
      await ctx.db.insert("classSchedule", {
        classId: s.classId,
        scheduledStart: NOW + hours * HOUR,
        scheduledEnd: NOW + (hours + 1) * HOUR,
        roomName: `room-${hours}`,
        status,
        isLive: false,
        isRecurring: false,
        createdAt: NOW,
        createdBy: s.users.teacher,
      });
  });
  expect(
    await s.student.query(api.student.listMyNextClasses, { from: NOW }),
  ).toEqual([{ classId: s.classId, start: NOW + 26 * HOUR, timeZone: "UTC" }]);
  expect(
    await s.outsider.query(api.student.listMyNextClasses, { from: NOW }),
  ).toEqual([]);
});

test("profile visitors see only the selected student's pending assignments", async () => {
  const s = await setup();
  await s.t.run(async (ctx) => {
    await ctx.db.insert("roleAssignments", {
      userId: s.users.teacher,
      role: "teacher",
      orgType: "campus",
      orgId: s.campusId,
      schoolId: s.schoolId,
      assignedAt: NOW,
      assignedBy: s.users.admin,
    });
  });
  const taskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Student work",
  });
  await s.t.run(async (ctx) => {
    const recipient = await ctx.db
      .query("courseTaskRecipients")
      .withIndex("by_taskId_and_studentId", (q) =>
        q.eq("taskId", taskId).eq("studentId", s.users.classmate),
      )
      .unique();
    await ctx.db.patch("courseTaskRecipients", recipient!._id, {
      submittedAt: NOW,
    });
  });
  const args = {
    classIds: [s.classId],
    now: NOW,
    studentId: s.users.student,
    orgSlug: "campus",
  };
  expect(
    (await s.admin.query(api.courseTasks.listMyPending, args)).map(
      (task) => task.taskId,
    ),
  ).toEqual([taskId]);
  expect(
    (await s.teacher.query(api.courseTasks.listMyPending, args)).map(
      (task) => task.taskId,
    ),
  ).toEqual([taskId]);
  expect(
    await s.admin.query(api.courseTasks.listMyPending, {
      ...args,
      studentId: s.users.classmate,
    }),
  ).toEqual([]);
  expect(await s.outsider.query(api.courseTasks.listMyPending, args)).toEqual(
    [],
  );
  expect(await s.classmate.query(api.courseTasks.listMyPending, args)).toEqual(
    [],
  );
  expect(
    await s.admin.query(api.courseTasks.listMyPending, {
      ...args,
      orgSlug: "other-campus",
    }),
  ).toEqual([]);
});

test("student pending assignments exclude closed access but retain allowed late work", async () => {
  const s = await setup();
  await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Strict",
    dueAt: NOW + HOUR,
    allowLateSubmissions: false,
  });
  const lateId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Late allowed",
    description: "Attach your draft",
    dueAt: NOW + HOUR,
    allowLateSubmissions: true,
    grading: { maxPoints: 20 },
  });
  // The course page follows the home: late work without a grade is not asked for.
  await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Late without grading",
    dueAt: NOW + HOUR,
    allowLateSubmissions: true,
  });
  vi.setSystemTime(NOW + 2 * HOUR);
  const pending = () =>
    s.student.query(api.courseTasks.listMyPending, {
      classIds: [s.classId],
      now: NOW + 2 * HOUR,
    });
  expect((await pending()).map((task) => task.taskId)).toEqual([lateId]);
  expect((await pending())[0].description).toBe("Attach your draft");
  await s.teacher.mutation(api.courseTasks.setClosed, {
    taskId: lateId,
    closed: true,
  });
  expect(await pending()).toEqual([]);
});

test("student pending assignments include recipients created before class denormalization", async () => {
  const s = await setup();
  const taskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Legacy recipient",
  });
  await s.t.run(async (ctx) => {
    const recipient = await ctx.db
      .query("courseTaskRecipients")
      .withIndex("by_taskId_and_studentId", (q) =>
        q.eq("taskId", taskId).eq("studentId", s.users.student),
      )
      .unique();
    await ctx.db.patch("courseTaskRecipients", recipient!._id, {
      classId: undefined,
      releasedAt: undefined,
    });
  });
  const pending = await s.student.query(api.courseTasks.listMyPending, {
    classIds: [s.classId],
    now: NOW,
  });
  expect(pending.map((task) => task.taskId)).toEqual([taskId]);
});

test("student task history paginates every delivery state within an active course", async () => {
  const s = await setup();
  const submittedId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Submitted work",
    dueAt: NOW + HOUR,
    allowLateSubmissions: false,
  });
  const closedId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Expired work",
    dueAt: NOW + HOUR,
    allowLateSubmissions: false,
  });
  const pendingId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Open work",
    dueAt: NOW + DAY,
  });
  await s.t.run(async (ctx) => {
    const recipient = await ctx.db
      .query("courseTaskRecipients")
      .withIndex("by_taskId_and_studentId", (q) =>
        q.eq("taskId", submittedId).eq("studentId", s.users.student),
      )
      .unique();
    await ctx.db.patch("courseTaskRecipients", recipient!._id, {
      submittedAt: NOW,
    });
  });

  const items = [];
  let cursor: string | null = null;
  let isDone = false;
  while (!isDone) {
    const result: FunctionReturnType<
      typeof api.courseTasks.listStudentTasksForClass
    > = await s.student.query(api.courseTasks.listStudentTasksForClass, {
      classId: s.classId,
      now: NOW + 2 * HOUR,
      paginationOpts: { cursor, numItems: 1 },
    });
    items.push(...result.page);
    cursor = result.continueCursor;
    isDone = result.isDone;
  }
  expect(items).toHaveLength(3);
  expect(
    Object.fromEntries(items.map((item) => [item.taskId, item.status])),
  ).toEqual({
    [submittedId]: "submitted",
    [closedId]: "closed",
    [pendingId]: "pending",
  });
  expect(items.find((item) => item.taskId === submittedId)?.submittedAt).toBe(
    NOW,
  );
});

test("task history filters reach matches beyond empty pages", async () => {
  const s = await setup();
  const closedId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Closed work",
    dueAt: NOW + HOUR,
    allowLateSubmissions: false,
  });
  const submittedId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Submitted work",
    dueAt: NOW + HOUR,
    allowLateSubmissions: false,
  });
  await s.t.run(async (ctx) => {
    const recipient = await ctx.db
      .query("courseTaskRecipients")
      .withIndex("by_taskId_and_studentId", (q) =>
        q.eq("taskId", submittedId).eq("studentId", s.users.student),
      )
      .unique();
    await ctx.db.patch("courseTaskRecipients", recipient!._id, {
      submittedAt: NOW,
    });
  });
  const pendingIds: Id<"courseTasks">[] = [];
  for (let index = 0; index < 12; index++) {
    vi.setSystemTime(NOW + index + 1);
    pendingIds.push(
      await s.teacher.mutation(api.courseTasks.create, {
        classId: s.classId,
        title: `Open work ${index}`,
        dueAt: NOW + DAY,
      }),
    );
  }

  const queryPage = (
    status: "pending" | "submitted" | "closed",
    cursor: string | null,
  ) =>
    s.student.query(api.courseTasks.listStudentTasksForClass, {
      classId: s.classId,
      now: NOW + 2 * HOUR,
      status,
      paginationOpts: { cursor, numItems: 3 },
    });
  const firstClosedPage = await queryPage("closed", null);
  expect(firstClosedPage.page).toEqual([]);
  expect(firstClosedPage.isDone).toBe(false);
  let cursor = firstClosedPage.continueCursor;
  const closedIds: Id<"courseTasks">[] = [];
  let isDone = false;
  while (!isDone) {
    const result: FunctionReturnType<
      typeof api.courseTasks.listStudentTasksForClass
    > = await queryPage("closed", cursor);
    closedIds.push(...result.page.map((item) => item.taskId));
    cursor = result.continueCursor;
    isDone = result.isDone;
  }
  expect(closedIds).toEqual([closedId]);

  const pendingPage = await queryPage("pending", null);
  expect(pendingPage.page.every((item) => item.status === "pending")).toBe(
    true,
  );
  expect(
    pendingPage.page.every((item) => pendingIds.includes(item.taskId)),
  ).toBe(true);
  const submittedIds: Id<"courseTasks">[] = [];
  let submittedCursor: string | null = null;
  let submittedDone = false;
  while (!submittedDone) {
    const result: FunctionReturnType<
      typeof api.courseTasks.listStudentTasksForClass
    > = await queryPage("submitted", submittedCursor);
    submittedIds.push(...result.page.map((item) => item.taskId));
    submittedCursor = result.continueCursor;
    submittedDone = result.isDone;
  }
  expect(submittedIds).toEqual([submittedId]);
});

test("closed history follows submission availability and excludes delivered work", async () => {
  const s = await setup();
  const dueId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Due today",
    dueAt: NOW + HOUR,
    allowLateSubmissions: false,
  });
  const lateAllowedId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Late work allowed",
    dueAt: NOW + HOUR,
    allowLateSubmissions: true,
  });
  const manuallyClosedId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Closed by teacher",
  });
  await s.teacher.mutation(api.courseTasks.setClosed, {
    taskId: manuallyClosedId,
    closed: true,
  });
  const submittedId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Already delivered",
    dueAt: NOW + HOUR,
  });
  await s.t.run(async (ctx) => {
    const recipient = await ctx.db
      .query("courseTaskRecipients")
      .withIndex("by_taskId_and_studentId", (q) =>
        q.eq("taskId", submittedId).eq("studentId", s.users.student),
      )
      .unique();
    await ctx.db.patch("courseTaskRecipients", recipient!._id, {
      submittedAt: NOW,
    });
  });
  await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Not released",
    availableAt: NOW + 2 * HOUR,
  });

  const list = async (
    status: "pending" | "submitted" | "closed",
    now: number,
  ) =>
    (
      await s.student.query(api.courseTasks.listStudentTasksForClass, {
        classId: s.classId,
        now,
        status,
        paginationOpts: { cursor: null, numItems: 20 },
      })
    ).page.map((item) => item.taskId);

  expect(await list("pending", NOW + HOUR)).toContain(dueId);
  expect(await list("closed", NOW + HOUR)).toEqual([manuallyClosedId]);
  expect(await list("closed", NOW + HOUR + 1)).toEqual([
    manuallyClosedId,
    dueId,
  ]);
  expect(await list("pending", NOW + HOUR + 1)).toEqual([lateAllowedId]);
  expect(await list("submitted", NOW + HOUR + 1)).toEqual([submittedId]);

  await s.t.run((ctx) =>
    ctx.db.patch("classes", s.classId, { endDate: NOW + 2 * HOUR }),
  );
  expect(await list("closed", NOW + 2 * HOUR + 1)).toContain(lateAllowedId);
});

test("submitted history keeps task publication order", async () => {
  const s = await setup();
  const olderId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Published first",
  });
  vi.setSystemTime(NOW + 1);
  const newerId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Published second",
  });
  await s.t.run(async (ctx) => {
    for (const [taskId, submittedAt] of [
      [olderId, NOW + 3] as const,
      [newerId, NOW + 2] as const,
    ]) {
      const recipient = await ctx.db
        .query("courseTaskRecipients")
        .withIndex("by_taskId_and_studentId", (q) =>
          q.eq("taskId", taskId).eq("studentId", s.users.student),
        )
        .unique();
      await ctx.db.patch("courseTaskRecipients", recipient!._id, {
        submittedAt,
      });
    }
  });
  const page = await s.student.query(api.courseTasks.listStudentTasksForClass, {
    classId: s.classId,
    now: NOW + 3,
    status: "submitted",
    paginationOpts: { cursor: null, numItems: 10 },
  });
  expect(page.page.map((item) => item.taskId)).toEqual([newerId, olderId]);
});

test("task history preserves older recipients and protects student profiles", async () => {
  const s = await setup();
  const taskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Older assignment",
  });
  await s.t.run(async (ctx) => {
    const recipient = await ctx.db
      .query("courseTaskRecipients")
      .withIndex("by_taskId_and_studentId", (q) =>
        q.eq("taskId", taskId).eq("studentId", s.users.student),
      )
      .unique();
    await ctx.db.patch("courseTaskRecipients", recipient!._id, {
      classId: undefined,
      releasedAt: undefined,
    });
  });
  const args = {
    classId: s.classId,
    now: NOW,
    paginationOpts: { cursor: null, numItems: 10 },
  };
  expect(
    (await s.student.query(api.courseTasks.listStudentTasksForClass, args))
      .page,
  ).toMatchObject([{ taskId, status: "pending" }]);
  expect(
    (
      await s.student.query(api.courseTasks.listStudentTasksForClass, {
        ...args,
        status: "pending",
      })
    ).page,
  ).toMatchObject([{ taskId, status: "pending" }]);
  expect(
    (
      await s.admin.query(api.courseTasks.listStudentTasksForClass, {
        ...args,
        studentId: s.users.student,
        orgSlug: "campus",
      })
    ).page,
  ).toMatchObject([{ taskId }]);
  await expect(
    s.outsider.query(api.courseTasks.listStudentTasksForClass, {
      ...args,
      studentId: s.users.student,
      orgSlug: "campus",
    }),
  ).rejects.toThrow("PERMISSION_DENIED");
  await expect(
    s.classmate.query(api.courseTasks.listStudentTasksForClass, {
      ...args,
      studentId: s.users.student,
      orgSlug: "campus",
    }),
  ).rejects.toThrow("PERMISSION_DENIED");
  await expect(
    s.admin.query(api.courseTasks.listStudentTasksForClass, {
      ...args,
      studentId: s.users.student,
      orgSlug: "other-campus",
    }),
  ).rejects.toThrow("PERMISSION_DENIED");
  await s.t.run((ctx) =>
    ctx.db.patch("classes", s.classId, { isActive: false }),
  );
  await expect(
    s.student.query(api.courseTasks.listStudentTasksForClass, args),
  ).rejects.toThrow("PERMISSION_DENIED");
});

test("removing a course also removes its tasks, submissions, files, and task notifications", async () => {
  const s = await setup();
  const taskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Fractions",
    dueAt: NOW + 2 * DAY,
  });
  await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Unfinished upload",
    draft: true,
  });
  await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Future assignment",
    availableAt: NOW + DAY,
    dueAt: NOW + 3 * DAY,
  });
  const storageIds = await s.t.run(async (ctx) => {
    const recipient = await ctx.db
      .query("courseTaskRecipients")
      .withIndex("by_taskId_and_studentId", (q) =>
        q.eq("taskId", taskId).eq("studentId", s.users.student),
      )
      .unique();
    const materialStorageId = await ctx.storage.store(new Blob(["guide"]));
    const submissionStorageId = await ctx.storage.store(new Blob(["answer"]));
    await ctx.db.insert("courseTaskFiles", {
      taskId,
      kind: "material",
      uploadedBy: s.users.teacher,
      name: "guide.pdf",
      contentType: "application/pdf",
      size: 5,
      storageId: materialStorageId,
      state: "active",
    });
    await ctx.db.insert("courseTaskFiles", {
      taskId,
      recipientId: recipient!._id,
      kind: "submission",
      uploadedBy: s.users.student,
      name: "answer.pdf",
      contentType: "application/pdf",
      size: 6,
      storageId: submissionStorageId,
      state: "active",
    });
    for (let index = 0; index < 51; index++) {
      await ctx.db.insert("courseTaskFiles", {
        taskId,
        kind: "submission",
        uploadedBy: s.users.student,
        name: `staged-${index}.pdf`,
        contentType: "application/pdf",
        size: 1,
        state: "staged",
        expiresAt: NOW + HOUR,
      });
      await ctx.db.insert("systemNotifications", {
        recipientId: s.users.student,
        kind: "course_task_reminder",
        classId: s.classId,
        taskId,
        dedupeKey: `task-reminder:${taskId}:${index}`,
        createdAt: NOW,
      });
    }
    return [materialStorageId, submissionStorageId];
  });

  await s.admin.mutation(api.classes.remove, { id: s.classId });
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);

  const remaining = await s.t.run(async (ctx) => ({
    course: await ctx.db.get("classes", s.classId),
    tasks: await ctx.db.query("courseTasks").collect(),
    recipients: await ctx.db.query("courseTaskRecipients").collect(),
    files: await ctx.db.query("courseTaskFiles").collect(),
    taskNotifications: await ctx.db
      .query("systemNotifications")
      .withIndex("by_class_and_kind", (q) =>
        q.eq("classId", s.classId).eq("kind", "course_task"),
      )
      .collect(),
    reminderNotifications: await ctx.db
      .query("systemNotifications")
      .withIndex("by_class_and_kind", (q) =>
        q.eq("classId", s.classId).eq("kind", "course_task_reminder"),
      )
      .collect(),
    storedFiles: await Promise.all(storageIds.map((id) => ctx.storage.get(id))),
  }));
  expect(remaining).toMatchObject({
    course: null,
    tasks: [],
    recipients: [],
    files: [],
    taskNotifications: [],
    reminderNotifications: [],
    storedFiles: [null, null],
  });
});

test("only a course manager can delete a published assignment", async () => {
  const s = await setup();
  const taskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Fractions",
  });
  for (const actor of [s.student, s.tutor, s.outsider]) {
    await expect(
      actor.mutation(api.courseTasks.remove, { taskId }),
    ).rejects.toThrow("PERMISSION_DENIED");
  }
  expect(await s.teacher.query(api.courseTasks.get, { taskId })).not.toBeNull();

  await s.admin.mutation(api.courseTasks.remove, { taskId });
  expect(await s.teacher.query(api.courseTasks.get, { taskId })).toBeNull();
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
});

test("a deleted scheduled assignment is never released to students", async () => {
  const s = await setup();
  const taskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Future assignment",
    availableAt: NOW + DAY,
  });
  await s.teacher.mutation(api.courseTasks.remove, { taskId });
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);

  const rows = await s.t.run(async (ctx) => ({
    task: await ctx.db.get("courseTasks", taskId),
    recipients: await ctx.db
      .query("courseTaskRecipients")
      .withIndex("by_taskId_and_studentId", (q) => q.eq("taskId", taskId))
      .collect(),
    notifications: await ctx.db
      .query("systemNotifications")
      .withIndex("by_taskId", (q) => q.eq("taskId", taskId))
      .collect(),
  }));
  expect(rows).toEqual({ task: null, recipients: [], notifications: [] });
});

test("deleting one assignment removes its files, submissions, feedback and notices without affecting another", async () => {
  const s = await setup();
  const taskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Fractions",
    dueAt: NOW + 2 * DAY,
  });
  const otherTaskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Geometry",
  });
  const storageIds = await s.t.run(async (ctx) => {
    const recipient = await ctx.db
      .query("courseTaskRecipients")
      .withIndex("by_taskId_and_studentId", (q) =>
        q.eq("taskId", taskId).eq("studentId", s.users.student),
      )
      .unique();
    const materialStorageId = await ctx.storage.store(new Blob(["guide"]));
    const submissionStorageId = await ctx.storage.store(new Blob(["answer"]));
    await ctx.db.insert("courseTaskFiles", {
      taskId,
      kind: "material",
      uploadedBy: s.users.teacher,
      name: "guide.pdf",
      contentType: "application/pdf",
      size: 5,
      storageId: materialStorageId,
      state: "active",
    });
    await ctx.db.insert("courseTaskFiles", {
      taskId,
      recipientId: recipient!._id,
      kind: "submission",
      uploadedBy: s.users.student,
      name: "answer.pdf",
      contentType: "application/pdf",
      size: 6,
      storageId: submissionStorageId,
      state: "active",
    });
    await ctx.db.patch("courseTaskRecipients", recipient!._id, {
      submittedAt: NOW,
      submissionRevision: 1,
      feedback: {
        text: "Well done",
        authorId: s.users.teacher,
        createdAt: NOW,
        updatedAt: NOW,
        forRevision: 1,
      },
    });
    for (let index = 0; index < 51; index++) {
      await ctx.db.insert("courseTaskFiles", {
        taskId,
        kind: "submission",
        uploadedBy: s.users.student,
        name: `staged-${index}.pdf`,
        contentType: "application/pdf",
        size: 1,
        state: "staged",
        expiresAt: NOW + HOUR,
      });
      await ctx.db.insert("systemNotifications", {
        recipientId: s.users.student,
        kind: "course_task_reminder",
        classId: s.classId,
        taskId,
        dedupeKey: `task-reminder:${taskId}:${index}`,
        createdAt: NOW,
      });
    }
    return [materialStorageId, submissionStorageId];
  });

  await s.teacher.mutation(api.courseTasks.remove, { taskId });
  expect(await s.student.query(api.courseTasks.get, { taskId })).toBeNull();
  const page = await s.student.query(api.courseTasks.listForClass, {
    classId: s.classId,
    paginationOpts: { cursor: null, numItems: 10 },
  });
  expect(page.page.map((task) => task._id)).toEqual([otherTaskId]);
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);

  const remaining = await s.t.run(async (ctx) => ({
    course: await ctx.db.get("classes", s.classId),
    otherTask: await ctx.db.get("courseTasks", otherTaskId),
    files: await ctx.db
      .query("courseTaskFiles")
      .withIndex("by_taskId_and_kind_and_state", (q) => q.eq("taskId", taskId))
      .collect(),
    recipients: await ctx.db
      .query("courseTaskRecipients")
      .withIndex("by_taskId_and_studentId", (q) => q.eq("taskId", taskId))
      .collect(),
    notifications: await ctx.db
      .query("systemNotifications")
      .withIndex("by_taskId", (q) => q.eq("taskId", taskId))
      .collect(),
    otherNotifications: await ctx.db
      .query("systemNotifications")
      .withIndex("by_taskId", (q) => q.eq("taskId", otherTaskId))
      .collect(),
    storedFiles: await Promise.all(storageIds.map((id) => ctx.storage.get(id))),
  }));
  expect(remaining.course).not.toBeNull();
  expect(remaining.otherTask).not.toBeNull();
  expect(remaining.otherNotifications).toHaveLength(2);
  expect(remaining.files).toEqual([]);
  expect(remaining.recipients).toEqual([]);
  expect(remaining.notifications).toEqual([]);
  expect(remaining.storedFiles).toEqual([null, null]);
  await s.t.mutation(internal.courseTasks.removeDeletedTask, { taskId });
});

test("lists assignments by availability, with scheduled tasks after visible tasks", async () => {
  const s = await setup();
  const olderId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Published first",
  });
  vi.setSystemTime(NOW + HOUR);
  const newerId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Published later",
  });
  const scheduledId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Scheduled",
    availableAt: NOW + 2 * HOUR,
  });
  const paginationOpts = { cursor: null, numItems: 10 };

  const teacherPage = await s.teacher.query(api.courseTasks.listForClass, {
    classId: s.classId,
    paginationOpts,
  });
  expect(teacherPage.page.map((task) => task._id)).toEqual([
    olderId,
    newerId,
    scheduledId,
  ]);
  const studentPage = await s.student.query(api.courseTasks.listForClass, {
    classId: s.classId,
    paginationOpts,
  });
  expect(studentPage.page.map((task) => task._id)).toEqual([olderId, newerId]);
});

test("students see an older assigned task even after twenty newer unassigned tasks", async () => {
  const s = await setup();
  const assignedTaskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Long-running project",
    dueAt: NOW + 5 * DAY,
  });
  for (let index = 0; index < 20; index++) {
    vi.setSystemTime(NOW + index + 1);
    await s.teacher.mutation(api.courseTasks.create, {
      classId: s.classId,
      title: `Short task ${index}`,
      dueAt: NOW + HOUR,
      allowLateSubmissions: false,
    });
  }
  vi.setSystemTime(NOW + 2 * HOUR);
  await s.admin.mutation(api.classes.addStudent, {
    classId: s.classId,
    studentId: s.users.newStudent,
  });

  const teacherPage = await s.teacher.query(api.courseTasks.listForClass, {
    classId: s.classId,
    paginationOpts: { cursor: null, numItems: 20 },
  });
  expect(teacherPage.page).toHaveLength(20);
  expect(teacherPage.isDone).toBe(false);

  const studentPage = await s.newStudent.query(api.courseTasks.listForClass, {
    classId: s.classId,
    paginationOpts: { cursor: null, numItems: 20 },
  });
  expect(studentPage.page.map((task) => task._id)).toEqual([assignedTaskId]);
  expect(studentPage.isDone).toBe(true);
});

test("student assignment pages keep release order without gaps", async () => {
  const s = await setup();
  const taskIds: Id<"courseTasks">[] = [];
  for (let index = 0; index < 23; index++) {
    vi.setSystemTime(NOW + index * 1_000);
    taskIds.push(
      await s.teacher.mutation(api.courseTasks.create, {
        classId: s.classId,
        title: `Task ${index}`,
      }),
    );
  }

  let cursor: string | null = null;
  const visibleIds: Id<"courseTasks">[] = [];
  for (let index = 0; index < 3; index++) {
    const result: FunctionReturnType<typeof api.courseTasks.listForClass> =
      await s.student.query(api.courseTasks.listForClass, {
        classId: s.classId,
        paginationOpts: { cursor, numItems: 10 },
      });
    visibleIds.push(...result.page.map((task) => task._id));
    cursor = result.continueCursor;
    expect(result.isDone).toBe(index === 2);
  }
  expect(visibleIds).toEqual(taskIds);
});

test("availability order remains correct across pages and after rescheduling", async () => {
  const s = await setup();
  const visibleId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Visible",
  });
  const earlierId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Earlier start",
    availableAt: NOW + 2 * HOUR,
  });
  const laterId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Later start",
    availableAt: NOW + 3 * HOUR,
  });
  const listIds = async () => {
    const first = await s.teacher.query(api.courseTasks.listForClass, {
      classId: s.classId,
      paginationOpts: { cursor: null, numItems: 2 },
    });
    const second = await s.teacher.query(api.courseTasks.listForClass, {
      classId: s.classId,
      paginationOpts: { cursor: first.continueCursor, numItems: 2 },
    });
    return [...first.page, ...second.page].map((task) => task._id);
  };

  expect(await listIds()).toEqual([visibleId, earlierId, laterId]);
  await s.teacher.mutation(api.courseTasks.update, {
    taskId: earlierId,
    availableAt: NOW + 4 * HOUR,
  });
  expect(await listIds()).toEqual([visibleId, laterId, earlierId]);
});

test("backfills availability order for existing tasks without changing upload attempts", async () => {
  const s = await setup();
  const [legacyId, draftId] = await s.t.run(async (ctx) => [
    await ctx.db.insert("courseTasks", {
      classId: s.classId,
      createdBy: s.users.teacher,
      title: "Legacy visible task",
      releasedAt: NOW - HOUR,
      allowLateSubmissions: true,
      updatedAt: NOW,
    }),
    await ctx.db.insert("courseTasks", {
      classId: s.classId,
      createdBy: s.users.teacher,
      isDraft: true,
      title: "Upload attempt",
      allowLateSubmissions: true,
      updatedAt: NOW,
    }),
  ]);
  await s.t.mutation(
    internal.migration.backfillCourseTaskAvailabilitySortAt,
    {},
  );
  const [legacy, draft] = await s.t.run(async (ctx) => [
    await ctx.db.get("courseTasks", legacyId),
    await ctx.db.get("courseTasks", draftId),
  ]);
  expect(legacy?.availabilitySortAt).toBe(NOW - HOUR);
  expect(draft?.availabilitySortAt).toBeUndefined();
});

test("backfills existing task recipients without losing their submissions", async () => {
  const s = await setup();
  const taskId = await s.t.run((ctx) =>
    ctx.db.insert("courseTasks", {
      classId: s.classId,
      createdBy: s.users.teacher,
      title: "Existing task",
      releasedAt: NOW - HOUR,
      allowLateSubmissions: true,
      updatedAt: NOW,
    }),
  );
  const recipientId = await s.t.run((ctx) =>
    ctx.db.insert("courseTaskRecipients", {
      taskId,
      studentId: s.users.student,
      assignedAt: NOW - HOUR,
      submittedAt: NOW,
      submissionRevision: 1,
    }),
  );
  const args = {
    classId: s.classId,
    paginationOpts: { cursor: null, numItems: 20 },
  };
  expect(
    (await s.student.query(api.courseTasks.listForClass, args)).page.map(
      (task) => task._id,
    ),
  ).toEqual([taskId]);

  await s.t.mutation(
    internal.migration.backfillCourseTaskRecipientOrdering,
    {},
  );
  await s.t.mutation(
    internal.migration.backfillCourseTaskRecipientOrdering,
    {},
  );

  const recipient = await s.t.run((ctx) =>
    ctx.db.get("courseTaskRecipients", recipientId),
  );
  expect(recipient).toMatchObject({
    classId: s.classId,
    releasedAt: NOW - HOUR,
    submittedAt: NOW,
    submissionRevision: 1,
  });
  expect(
    (await s.student.query(api.courseTasks.listForClass, args)).page.map(
      (task) => task._id,
    ),
  ).toEqual([taskId]);
});

test("recipient ordering backfill continues beyond one batch and remains idempotent", async () => {
  const s = await setup();
  const taskId = await s.t.run((ctx) =>
    ctx.db.insert("courseTasks", {
      classId: s.classId,
      createdBy: s.users.teacher,
      title: "Existing assignment",
      releasedAt: NOW - HOUR,
      allowLateSubmissions: true,
      updatedAt: NOW,
    }),
  );
  const recipientIds = await s.t.run(async (ctx) => {
    const ids: Id<"courseTaskRecipients">[] = [];
    for (let index = 0; index < 101; index++) {
      const studentId = await ctx.db.insert("users", {
        clerkId: `legacy-student-${index}`,
        firstName: "Legacy",
        lastName: String(index),
        fullName: `Legacy ${index}`,
        isActive: true,
        createdAt: NOW,
      });
      ids.push(
        await ctx.db.insert("courseTaskRecipients", {
          taskId,
          studentId,
          assignedAt: NOW - HOUR,
          submissionRevision: index === 100 ? 2 : 0,
          submittedAt: index === 100 ? NOW : undefined,
        }),
      );
    }
    return ids;
  });

  await s.t.mutation(
    internal.migration.backfillCourseTaskRecipientOrdering,
    {},
  );
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  await s.t.mutation(
    internal.migration.backfillCourseTaskRecipientOrdering,
    {},
  );

  const recipients = await s.t.run((ctx) =>
    Promise.all(
      recipientIds.map((id) => ctx.db.get("courseTaskRecipients", id)),
    ),
  );
  expect(recipients).toHaveLength(101);
  expect(
    recipients.every(
      (recipient) =>
        recipient?.classId === s.classId && recipient.releasedAt === NOW - HOUR,
    ),
  ).toBe(true);
  expect(recipients[100]).toMatchObject({
    submittedAt: NOW,
    submissionRevision: 2,
  });

  let cursor: string | null = null;
  const listedStudents: Id<"users">[] = [];
  do {
    const page: FunctionReturnType<
      typeof api.courseTaskSubmissions.listForTask
    > = await s.teacher.query(api.courseTaskSubmissions.listForTask, {
      taskId,
      paginationOpts: { cursor, numItems: 20 },
    });
    listedStudents.push(...page.page.map((row) => row.studentId));
    cursor = page.isDone ? null : page.continueCursor;
  } while (cursor !== null);
  expect(listedStudents).toHaveLength(101);
  expect(new Set(listedStudents).size).toBe(101);
});

test("keeps upload attempts out of the course and cleans discarded attempts", async () => {
  const s = await setup();
  const taskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Unfinished upload",
    draft: true,
  });
  const page = await s.teacher.query(api.courseTasks.listForClass, {
    classId: s.classId,
    paginationOpts: { cursor: null, numItems: 10 },
  });
  expect(page.page).toHaveLength(0);
  await expect(
    s.student.query(api.courseTasks.get, { taskId }),
  ).rejects.toThrow("PERMISSION_DENIED");
  await expect(
    s.admin.mutation(api.courseTasks.discardUnpublished, { taskId }),
  ).rejects.toThrow("PERMISSION_DENIED");
  expect(
    await s.teacher.mutation(api.courseTasks.discardUnpublished, { taskId }),
  ).toBe("discarded");
  expect(await s.t.run((ctx) => ctx.db.get("courseTasks", taskId))).toBeNull();
  const notifications = await s.t.run((ctx) =>
    ctx.db
      .query("systemNotifications")
      .withIndex("by_class_and_kind", (q) =>
        q.eq("classId", s.classId).eq("kind", "course_task"),
      )
      .collect(),
  );
  expect(notifications).toHaveLength(0);
});

test("expires abandoned attempts but never removes a published assignment", async () => {
  const s = await setup();
  const abandonedId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Abandoned",
    draft: true,
  });
  const publishedId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Completed",
    draft: true,
  });
  await s.teacher.mutation(api.courseTasks.publish, {
    taskId: publishedId,
    materialFileIds: [],
  });
  vi.setSystemTime(NOW + 2 * HOUR + 1);
  await s.t.mutation(internal.courseTasks.expireUnpublished, {
    taskId: abandonedId,
  });
  await s.t.mutation(internal.courseTasks.expireUnpublished, {
    taskId: publishedId,
  });
  expect(
    await s.t.run((ctx) => ctx.db.get("courseTasks", abandonedId)),
  ).toBeNull();
  expect(
    await s.t.run((ctx) => ctx.db.get("courseTasks", publishedId)),
  ).not.toBeNull();
});

test("a scheduled task published from an upload attempt waits before notifying students", async () => {
  const s = await setup();
  const taskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Scheduled upload",
    availableAt: NOW + HOUR,
    draft: true,
  });
  await s.teacher.mutation(api.courseTasks.publish, {
    taskId,
    materialFileIds: [],
  });
  const paginationOpts = { cursor: null, numItems: 10 };
  expect(
    (
      await s.teacher.query(api.courseTasks.listForClass, {
        classId: s.classId,
        paginationOpts,
      })
    ).page.map((task) => task._id),
  ).toEqual([taskId]);
  expect(
    (
      await s.student.query(api.courseTasks.listForClass, {
        classId: s.classId,
        paginationOpts,
      })
    ).page,
  ).toHaveLength(0);
  const listNotifications = () =>
    s.t.run((ctx) =>
      ctx.db
        .query("systemNotifications")
        .withIndex("by_class_and_kind", (q) =>
          q.eq("classId", s.classId).eq("kind", "course_task"),
        )
        .collect(),
    );
  expect(await listNotifications()).toHaveLength(0);
  vi.setSystemTime(NOW + HOUR);
  await s.t.mutation(internal.courseTasks.release, {
    taskId,
    expectedAvailableAt: NOW + HOUR,
  });
  expect(
    (
      await s.student.query(api.courseTasks.listForClass, {
        classId: s.classId,
        paginationOpts,
      })
    ).page.map((task) => task._id),
  ).toEqual([taskId]);
  await vi.advanceTimersByTimeAsync(0);
  await s.t.finishInProgressScheduledFunctions();
  expect(await listNotifications()).toHaveLength(2);
});

test("notification feed shows the current task, course, and deadline", async () => {
  const s = await setup();
  const taskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Fractions",
    dueAt: NOW + DAY,
  });
  const getNotification = async () => {
    await vi.advanceTimersByTimeAsync(0);
    await s.t.finishInProgressScheduledFunctions();
    const feed = await s.student.query(api.systemNotifications.list, {
      paginationOpts: { cursor: null, numItems: 10 },
    });
    return feed.page.find((item) => item.taskId === taskId);
  };

  expect(await getNotification()).toMatchObject({
    taskTitle: "Fractions",
    className: "Math 5",
    taskDueAt: NOW + DAY,
    taskTimeZone: "UTC",
  });

  await s.teacher.mutation(api.courseTasks.update, {
    taskId,
    title: "Fractions revised",
    dueAt: NOW + 2 * DAY,
  });
  await s.t.run((ctx) =>
    ctx.db.patch("classes", s.classId, { name: "Math 5 revised" }),
  );
  expect(await getNotification()).toMatchObject({
    taskTitle: "Fractions revised",
    className: "Math 5 revised",
    taskDueAt: NOW + 2 * DAY,
  });

  await s.teacher.mutation(api.courseTasks.update, {
    taskId,
    dueAt: null,
  });
  expect(await getNotification()).not.toHaveProperty("taskDueAt");
  const stored = await s.t.run((ctx) =>
    ctx.db
      .query("systemNotifications")
      .withIndex("by_dedupe_key", (q) =>
        q.eq("dedupeKey", `course_task:assigned:${taskId}:${s.users.student}`),
      )
      .unique(),
  );
  expect(stored).toMatchObject({
    taskTitle: "Fractions",
    className: "Math 5",
  });
});

test("rescheduling prevents stale publication and notifies once at release", async () => {
  const s = await setup();
  const taskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Scheduled",
    availableAt: NOW + HOUR,
    dueAt: NOW + 4 * HOUR,
  });
  await expect(
    s.student.query(api.courseTasks.get, { taskId }),
  ).rejects.toThrow("PERMISSION_DENIED");
  const managerPage = await s.teacher.query(api.courseTasks.listForClass, {
    classId: s.classId,
    paginationOpts: { cursor: null, numItems: 10 },
  });
  expect(managerPage.page).toHaveLength(1);
  expect(managerPage.page[0].releasedAt).toBeUndefined();
  await expect(
    s.teacher.mutation(api.courseTasks.update, {
      taskId,
      availableAt: NOW + 5 * HOUR,
    }),
  ).rejects.toThrow("INVALID_TASK_DATES");
  await expect(
    s.teacher.mutation(api.courseTasks.update, {
      taskId,
      dueAt: NOW + HOUR,
    }),
  ).rejects.toThrow("INVALID_TASK_DATES");
  await s.teacher.mutation(api.courseTasks.update, {
    taskId,
    availableAt: NOW + 2 * HOUR,
  });
  vi.setSystemTime(NOW + HOUR);
  await s.t.mutation(internal.courseTasks.release, {
    taskId,
    expectedAvailableAt: NOW + HOUR,
  });
  expect(
    (await s.teacher.query(api.courseTasks.get, { taskId }))?.releasedAt,
  ).toBeUndefined();
  vi.setSystemTime(NOW + 2 * HOUR);
  await s.t.mutation(internal.courseTasks.release, {
    taskId,
    expectedAvailableAt: NOW + 2 * HOUR,
  });
  await s.t.mutation(internal.courseTasks.release, {
    taskId,
    expectedAvailableAt: NOW + 2 * HOUR,
  });
  expect(
    (await s.student.query(api.courseTasks.get, { taskId }))?.releasedAt,
  ).toBe(NOW + 2 * HOUR);
  await vi.advanceTimersByTimeAsync(0);
  await s.t.finishInProgressScheduledFunctions();
  const counts = await s.t.run(async (ctx) => ({
    recipients: await ctx.db
      .query("courseTaskRecipients")
      .withIndex("by_taskId_and_studentId", (q) => q.eq("taskId", taskId))
      .collect(),
    notifications: await ctx.db
      .query("systemNotifications")
      .withIndex("by_class_and_kind", (q) =>
        q.eq("classId", s.classId).eq("kind", "course_task"),
      )
      .collect(),
  }));
  expect(counts.recipients).toHaveLength(2);
  expect(counts.notifications).toHaveLength(2);
});

test("the scheduled job publishes the task at its availability time", async () => {
  const s = await setup();
  const taskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Scheduled job",
    availableAt: NOW + HOUR,
    dueAt: NOW + 2 * HOUR,
  });
  await s.admin.mutation(api.classes.addStudent, {
    classId: s.classId,
    studentId: s.users.newStudent,
  });
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(
    (await s.student.query(api.courseTasks.get, { taskId }))?.releasedAt,
  ).toBe(NOW + HOUR);
  expect(
    await s.newStudent.query(api.courseTasks.get, { taskId }),
  ).not.toBeNull();
});

test("reminds only students without a submission on the previous local day", async () => {
  const s = await setup();
  const dueAt = NOW + 2 * DAY;
  const taskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Fractions",
    dueAt,
  });
  const task = (await s.teacher.query(api.courseTasks.get, { taskId }))!;
  expect(task.reminderScheduledId).toBeDefined();
  await s.t.run(async (ctx) => {
    const recipient = await ctx.db
      .query("courseTaskRecipients")
      .withIndex("by_taskId_and_studentId", (q) =>
        q.eq("taskId", taskId).eq("studentId", s.users.student),
      )
      .unique();
    await ctx.db.patch("courseTaskRecipients", recipient!._id, {
      submittedAt: NOW + HOUR,
    });
  });
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  const reminders = await s.t.run((ctx) =>
    ctx.db
      .query("systemNotifications")
      .withIndex("by_class_and_kind", (q) =>
        q.eq("classId", s.classId).eq("kind", "course_task_reminder"),
      )
      .collect(),
  );
  expect(reminders).toHaveLength(1);
  expect(reminders[0]).toMatchObject({
    taskId,
    recipientId: s.users.classmate,
  });
  expect(Math.floor(reminders[0].createdAt)).toBe(NOW + DAY - 4 * HOUR);
});

test("the next-day reminder continues through multiple recipient pages without duplicates", async () => {
  const s = await setup();
  const dueAt = NOW + 2 * DAY;
  const taskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Project",
    dueAt,
  });
  await s.t.run(async (ctx) => {
    for (let index = 0; index < 49; index++) {
      const studentId = await ctx.db.insert("users", {
        clerkId: `reminder-student-${index}`,
        firstName: "Student",
        lastName: String(index),
        fullName: `Student ${index}`,
        isActive: true,
        createdAt: NOW,
      });
      await ctx.db.insert("classEnrollments", {
        classId: s.classId,
        studentId,
        enrolledAt: NOW,
        enrolledBy: s.users.admin,
      });
      await ctx.db.insert("courseTaskRecipients", {
        taskId,
        studentId,
        classId: s.classId,
        releasedAt: NOW,
        assignedAt: NOW,
        submissionRevision: 0,
      });
    }
  });

  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  const reminders = await s.t.run((ctx) =>
    ctx.db
      .query("systemNotifications")
      .withIndex("by_class_and_kind", (q) =>
        q.eq("classId", s.classId).eq("kind", "course_task_reminder"),
      )
      .collect(),
  );
  expect(reminders).toHaveLength(51);
  expect(new Set(reminders.map((item) => item.recipientId)).size).toBe(51);
  expect(
    reminders.every(
      (item) => Math.floor(item.createdAt) === NOW + DAY - 4 * HOUR,
    ),
  ).toBe(true);
});

test("deadline changes and closure invalidate stale reminders", async () => {
  const s = await setup();
  const oldDueAt = NOW + 2 * DAY;
  const taskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Fractions",
    dueAt: oldDueAt,
  });
  const oldTask = (await s.teacher.query(api.courseTasks.get, { taskId }))!;
  await s.teacher.mutation(api.courseTasks.update, {
    taskId,
    dueAt: NOW + 3 * DAY,
  });
  vi.setSystemTime(NOW + DAY - 4 * HOUR);
  await s.t.mutation(internal.courseTaskReminders.send, {
    taskId,
    expectedDueAt: oldDueAt,
    generation: oldTask.reminderGeneration!,
  });
  const before = await s.t.run((ctx) =>
    ctx.db
      .query("systemNotifications")
      .withIndex("by_class_and_kind", (q) =>
        q.eq("classId", s.classId).eq("kind", "course_task_reminder"),
      )
      .collect(),
  );
  expect(before).toHaveLength(0);
  await s.teacher.mutation(api.courseTasks.setClosed, {
    taskId,
    closed: true,
  });
  expect(
    (await s.teacher.query(api.courseTasks.get, { taskId }))
      ?.reminderScheduledId,
  ).toBeUndefined();
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  const after = await s.t.run((ctx) =>
    ctx.db
      .query("systemNotifications")
      .withIndex("by_class_and_kind", (q) =>
        q.eq("classId", s.classId).eq("kind", "course_task_reminder"),
      )
      .collect(),
  );
  expect(after).toHaveLength(0);
});

test("an earlier deadline reschedules the reminder only when its send time is still ahead", async () => {
  const s = await setup();
  const taskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Fractions",
    dueAt: NOW + 3 * DAY,
  });
  await vi.advanceTimersByTimeAsync(0);
  await s.t.finishInProgressScheduledFunctions();
  await s.teacher.mutation(api.courseTasks.update, {
    taskId,
    dueAt: NOW + 2 * DAY,
  });
  const rescheduled = (await s.teacher.query(api.courseTasks.get, {
    taskId,
  }))!;
  expect(rescheduled.reminderScheduledId).toBeDefined();
  const reminder = await s.t.run((ctx) =>
    ctx.db.system.get("_scheduled_functions", rescheduled.reminderScheduledId!),
  );
  expect(reminder?.scheduledTime).toBe(NOW + DAY - 4 * HOUR);

  vi.setSystemTime(NOW + DAY);
  await s.teacher.mutation(api.courseTasks.update, {
    taskId,
    dueAt: NOW + HOUR,
  });
  const pastDeadline = await s.teacher.query(api.courseTasks.get, { taskId });
  expect(pastDeadline?.reminderScheduledId).toBeUndefined();
  const originalNotification = await s.student.query(
    api.systemNotifications.list,
    {
      paginationOpts: { cursor: null, numItems: 10 },
    },
  );
  expect(
    originalNotification.page.filter((item) => item.taskId === taskId),
  ).toHaveLength(1);
});

test("schedules at 8 AM in the course time zone and skips undated tasks", async () => {
  const s = await setup();
  const course = (await s.t.run((ctx) => ctx.db.get("classes", s.classId)))!;
  await s.t.run((ctx) =>
    ctx.db.patch("campuses", course.campusId!, {
      timeZone: "America/Bogota",
    }),
  );
  const undatedTaskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Undated",
  });
  expect(
    (await s.teacher.query(api.courseTasks.get, { taskId: undatedTaskId }))
      ?.reminderScheduledId,
  ).toBeUndefined();
  const datedTaskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Dated",
    dueAt: Date.UTC(2026, 8, 30, 18),
  });
  const task = (await s.teacher.query(api.courseTasks.get, {
    taskId: datedTaskId,
  }))!;
  const scheduled = await s.t.run((ctx) =>
    ctx.db.system.get("_scheduled_functions", task.reminderScheduledId!),
  );
  expect(scheduled?.scheduledTime).toBe(Date.UTC(2026, 8, 29, 13));
});

test("published deadlines can move earlier without preceding availability", async () => {
  const s = await setup();
  const taskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Fractions",
    dueAt: NOW + HOUR,
    allowLateSubmissions: false,
  });
  await s.admin.mutation(api.courseTasks.update, {
    taskId,
    description: "Administrator clarification",
  });
  expect(
    await s.teacher.query(api.courseTasks.previewDeadlineChange, { taskId }),
  ).toEqual({ hasSubmissions: false });
  await expect(
    s.student.query(api.courseTasks.previewDeadlineChange, { taskId }),
  ).rejects.toThrow("PERMISSION_DENIED");
  await s.teacher.mutation(api.courseTasks.update, {
    taskId,
    dueAt: NOW + HOUR / 2,
  });
  expect((await s.teacher.query(api.courseTasks.get, { taskId }))?.dueAt).toBe(
    NOW + HOUR / 2,
  );
  await s.teacher.mutation(api.courseTasks.update, {
    taskId,
    title: "Fractions revised",
    dueAt: NOW + 2 * HOUR,
    allowLateSubmissions: true,
  });
  await s.teacher.mutation(api.courseTasks.update, {
    taskId,
    dueAt: null,
  });
  await s.teacher.mutation(api.courseTasks.update, {
    taskId,
    dueAt: NOW + HOUR + HOUR / 2,
  });
  await s.teacher.mutation(api.courseTasks.update, {
    taskId,
    dueAt: NOW + 2 * HOUR,
  });
  await expect(
    s.teacher.mutation(api.courseTasks.update, {
      taskId,
      availableAt: NOW + HOUR,
    }),
  ).rejects.toThrow("TASK_ALREADY_RELEASED");
  vi.setSystemTime(NOW + 3 * HOUR);
  await s.teacher.mutation(api.courseTasks.update, {
    taskId,
    description: "Updated after the deadline",
  });
  await s.teacher.mutation(api.courseTasks.update, {
    taskId,
    dueAt: NOW + 2 * HOUR + 1,
    allowLateSubmissions: false,
  });
  const pastDue = (await s.teacher.query(api.courseTasks.get, { taskId }))!;
  const course = await s.t.run((ctx) => ctx.db.get("classes", s.classId));
  expect(
    await s.t.run((ctx) =>
      canSubmitCourseTask(ctx, course!, pastDue, NOW + 3 * HOUR),
    ),
  ).toBe(false);
  await expect(
    s.teacher.mutation(api.courseTasks.update, { taskId, dueAt: NOW }),
  ).rejects.toThrow("INVALID_TASK_DATES");
  await s.teacher.mutation(api.courseTasks.update, {
    taskId,
    dueAt: null,
  });
  const task = await s.student.query(api.courseTasks.get, { taskId });
  expect(task).toMatchObject({
    title: "Fractions revised",
    description: "Updated after the deadline",
    allowLateSubmissions: true,
  });
  expect(task?.dueAt).toBeUndefined();
  await s.teacher.mutation(api.courseTasks.setClosed, {
    taskId,
    closed: true,
  });
  const closed = (await s.teacher.query(api.courseTasks.get, { taskId }))!;
  expect(
    await s.t.run((ctx) =>
      canSubmitCourseTask(ctx, course!, closed, NOW + 3 * HOUR),
    ),
  ).toBe(false);
  await s.teacher.mutation(api.courseTasks.setClosed, {
    taskId,
    closed: false,
  });
  const reopened = (await s.teacher.query(api.courseTasks.get, { taskId }))!;
  expect(
    await s.t.run((ctx) =>
      canSubmitCourseTask(ctx, course!, reopened, NOW + 3 * HOUR),
    ),
  ).toBe(true);
});

test("newly enrolled students receive only currently open tasks", async () => {
  const s = await setup();
  const openTaskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Open task",
  });
  const closedTaskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Closed task",
  });
  await s.teacher.mutation(api.courseTasks.setClosed, {
    taskId: closedTaskId,
    closed: true,
  });
  await s.admin.mutation(api.classes.addStudent, {
    classId: s.classId,
    studentId: s.users.newStudent,
  });
  const recipientIds = await s.t.run(async (ctx) =>
    (
      await ctx.db
        .query("courseTaskRecipients")
        .withIndex("by_studentId_and_taskId", (q) =>
          q.eq("studentId", s.users.newStudent),
        )
        .collect()
    ).map((item) => item.taskId),
  );
  expect(recipientIds).toEqual([openTaskId]);
  expect(
    await s.newStudent.query(api.courseTasks.get, { taskId: openTaskId }),
  ).not.toBeNull();
  await expect(
    s.newStudent.query(api.courseTasks.get, { taskId: closedTaskId }),
  ).rejects.toThrow("PERMISSION_DENIED");
  await s.teacher.mutation(api.courseTasks.setClosed, {
    taskId: closedTaskId,
    closed: false,
  });
  expect(
    await s.newStudent.query(api.courseTasks.get, { taskId: closedTaskId }),
  ).not.toBeNull();
  await s.admin.mutation(api.classes.removeStudent, {
    classId: s.classId,
    studentId: s.users.newStudent,
  });
  const feed = await s.newStudent.query(api.systemNotifications.list, {
    paginationOpts: { cursor: null, numItems: 20 },
  });
  expect(feed.page.some((item) => item.kind === "course_task")).toBe(false);
  expect(
    await s.t.run((ctx) =>
      ctx.db
        .query("courseTaskRecipients")
        .withIndex("by_taskId_and_studentId", (q) =>
          q.eq("taskId", openTaskId).eq("studentId", s.users.newStudent),
        )
        .unique(),
    ),
  ).not.toBeNull();
});

test("does not offer or accept reopening after a strict deadline", async () => {
  const s = await setup();
  const taskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Timed task",
    dueAt: NOW + HOUR,
    allowLateSubmissions: false,
  });
  await s.teacher.mutation(api.courseTasks.setClosed, {
    taskId,
    closed: true,
  });
  vi.setSystemTime(NOW + 2 * HOUR);
  expect(
    await s.teacher.query(api.courseTasks.getStatus, {
      taskId,
      now: NOW + 2 * HOUR,
    }),
  ).toMatchObject({ submissionsOpen: false, canReopen: false });
  await expect(
    s.teacher.mutation(api.courseTasks.setClosed, {
      taskId,
      closed: false,
    }),
  ).rejects.toThrow("TASK_SUBMISSION_CLOSED");
  expect(
    (await s.teacher.query(api.courseTasks.get, { taskId }))?.manuallyClosedAt,
  ).toBeDefined();
});

test("extending an expired deadline assigns students who enrolled while it was closed", async () => {
  const s = await setup();
  const taskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Short task",
    dueAt: NOW + HOUR,
    allowLateSubmissions: false,
  });
  vi.setSystemTime(NOW + 2 * HOUR);
  await s.admin.mutation(api.classes.addStudent, {
    classId: s.classId,
    studentId: s.users.newStudent,
  });
  await expect(
    s.newStudent.query(api.courseTasks.get, { taskId }),
  ).rejects.toThrow("PERMISSION_DENIED");
  await s.teacher.mutation(api.courseTasks.update, {
    taskId,
    dueAt: NOW + 3 * HOUR,
  });
  expect(
    await s.newStudent.query(api.courseTasks.get, { taskId }),
  ).not.toBeNull();
});

test("rejects unusable dates and edits after the course ends", async () => {
  const s = await setup();
  await expect(
    s.teacher.mutation(api.courseTasks.create, {
      classId: s.classId,
      title: "Past start",
      availableAt: NOW - 1,
    }),
  ).rejects.toThrow("INVALID_TASK_DATES");
  await expect(
    s.teacher.mutation(api.courseTasks.create, {
      classId: s.classId,
      title: "Past due",
      dueAt: NOW - 1,
    }),
  ).rejects.toThrow("INVALID_TASK_DATES");
  await expect(
    s.teacher.mutation(api.courseTasks.create, {
      classId: s.classId,
      title: "No due date",
      allowLateSubmissions: false,
    }),
  ).rejects.toThrow("INVALID_LATE_SUBMISSIONS");
  await expect(
    s.teacher.mutation(api.courseTasks.create, {
      classId: s.classId,
      title: "Inverted",
      availableAt: NOW + 2 * HOUR,
      dueAt: NOW + HOUR,
    }),
  ).rejects.toThrow("INVALID_TASK_DATES");
  const taskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "History",
  });
  vi.setSystemTime(NOW + 8 * DAY);
  expect(await s.student.query(api.courseTasks.get, { taskId })).not.toBeNull();
  await expect(
    s.teacher.mutation(api.courseTasks.update, { taskId, title: "Changed" }),
  ).rejects.toThrow("COURSE_CLOSED");
  await expect(
    s.teacher.mutation(api.courseTasks.setClosed, { taskId, closed: true }),
  ).rejects.toThrow("COURSE_CLOSED");
});

test("defaults dated tasks to on-time submissions unless the teacher opts in", async () => {
  const s = await setup();
  const taskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Dated task",
    dueAt: NOW + HOUR,
  });
  expect(
    (await s.teacher.query(api.courseTasks.get, { taskId }))
      ?.allowLateSubmissions,
  ).toBe(false);

  const undatedId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Undated task",
  });
  await s.teacher.mutation(api.courseTasks.update, {
    taskId: undatedId,
    dueAt: NOW + HOUR,
  });
  expect(
    (await s.teacher.query(api.courseTasks.get, { taskId: undatedId }))
      ?.allowLateSubmissions,
  ).toBe(false);

  const optInId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Late submissions allowed",
    dueAt: NOW + HOUR,
    allowLateSubmissions: true,
  });
  expect(
    (await s.teacher.query(api.courseTasks.get, { taskId: optInId }))
      ?.allowLateSubmissions,
  ).toBe(true);
});

test("rejects a scheduled start that has already passed when publishing or editing", async () => {
  const s = await setup();
  const taskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Scheduled task",
    availableAt: NOW + HOUR,
  });
  await expect(
    s.teacher.mutation(api.courseTasks.update, {
      taskId,
      availableAt: NOW - 1,
    }),
  ).rejects.toThrow("INVALID_TASK_DATES");

  const draftId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Upload attempt",
    availableAt: NOW + 1,
    draft: true,
  });
  vi.setSystemTime(NOW + 2);
  await expect(
    s.teacher.mutation(api.courseTasks.publish, {
      taskId: draftId,
      materialFileIds: [],
    }),
  ).rejects.toThrow("INVALID_TASK_DATES");
});

test("clearing a scheduled start publishes immediately and notifies once", async () => {
  const s = await setup();
  const taskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Scheduled task",
    availableAt: NOW + HOUR,
  });
  await s.teacher.mutation(api.courseTasks.update, {
    taskId,
    availableAt: null,
  });
  expect(
    (await s.student.query(api.courseTasks.get, { taskId }))?.releasedAt,
  ).toBe(NOW);
  await vi.advanceTimersByTimeAsync(0);
  await s.t.finishInProgressScheduledFunctions();
  const notifications = await s.t.run((ctx) =>
    ctx.db
      .query("systemNotifications")
      .withIndex("by_class_and_kind", (q) =>
        q.eq("classId", s.classId).eq("kind", "course_task"),
      )
      .collect(),
  );
  expect(notifications).toHaveLength(2);
});

test("task creation uses the academic period when a legacy course has no endDate", async () => {
  const s = await setup();
  await s.t.run(async (ctx) => {
    const course = (await ctx.db.get("classes", s.classId))!;
    const periodId = await ctx.db.insert("academicPeriods", {
      schoolId: course.schoolId!,
      name: "2026-II",
      startDate: "2026-09-01",
      endDate: "2026-09-30",
      createdAt: NOW,
      createdBy: s.users.admin,
    });
    await ctx.db.patch("classes", s.classId, {
      endDate: undefined,
      academicPeriodId: periodId,
    });
  });
  const taskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Legacy course task",
    dueAt: NOW + DAY,
  });
  expect(await s.student.query(api.courseTasks.get, { taskId })).not.toBeNull();
  await expect(
    s.teacher.mutation(api.courseTasks.create, {
      classId: s.classId,
      title: "Beyond course end",
      dueAt: NOW + 3 * DAY,
    }),
  ).rejects.toThrow("INVALID_TASK_DATES");
});

test("task events are canonical chat messages with independent, idempotent notifications", async () => {
  const s = await setup();
  const taskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Fractions",
  });
  const messages = await s.student.query(api.courseChatMessages.list, {
    classId: s.classId,
    paginationOpts: { cursor: null, numItems: 20 },
  });
  expect(messages.page).toHaveLength(1);
  const message = messages.page[0];
  expect(message).toMatchObject({
    authorRole: "system",
    authorName: "Flexidual",
    isOwn: false,
    event: { kind: "course_task", taskId, title: "Fractions", available: true },
  });
  expect(message.authorId).toBeUndefined();
  await s.t.mutation(internal.courseChatNotifications.publish, {
    messageId: message._id,
    cursor: null,
    legacyOffset: 0,
  });
  await s.t.mutation(internal.courseChatNotifications.publish, {
    messageId: message._id,
    cursor: null,
    legacyOffset: 0,
  });
  const humanId = await s.teacher.mutation(api.courseChatMessages.send, {
    classId: s.classId,
    body: "Hello",
  });
  await s.t.mutation(internal.courseChatNotifications.publish, {
    messageId: humanId,
    cursor: null,
    legacyOffset: 0,
  });
  const feed = await s.student.query(api.systemNotifications.list, {
    paginationOpts: { cursor: null, numItems: 20 },
  });
  expect(feed.page).toHaveLength(2);
  expect(feed.page.find((item) => item.kind === "course_task")).toMatchObject({
    messageId: message._id,
    taskId,
  });
  expect(
    feed.page.find((item) => item.kind === "course_chat")?.chatMessageCount,
  ).toBe(1);
  const unread = await s.student.query(api.courseChatNotifications.listUnread, {
    paginationOpts: { cursor: null, numItems: 20 },
  });
  expect(unread.page.map((item) => item.count)).toEqual([1, 1]);
  const badges = await s.student.query(
    api.courseChatNotifications.listUnreadForBadges,
    {
      orgSlug: "campus",
      legacy: false,
      paginationOpts: { cursor: null, numItems: 50 },
    },
  );
  expect(badges.page.map((item) => item.count)).toEqual([1, 1]);
  expect(
    await s.student.query(api.courseChatMessages.get, { messageId: "bad-id" }),
  ).toBeNull();
  expect(
    await s.outsider.query(api.courseChatMessages.get, {
      messageId: message._id,
    }),
  ).toBeNull();
  expect(
    await s.tutor.query(api.courseChatMessages.get, { messageId: message._id }),
  ).toMatchObject({ event: { available: false } });
  await s.t.run(async (ctx) => {
    const course = (await ctx.db.get("classes", s.classId))!;
    await ctx.db.patch("campuses", course.campusId!, {
      timeZone: "invalid/timezone",
    });
    await ctx.db.patch("courseTasks", taskId, { dueAt: NOW + DAY });
  });
  expect(
    (
      await s.student.query(api.courseChatMessages.get, {
        messageId: message._id,
      })
    )?.event?.timeZone,
  ).toBeUndefined();
});

test("indexed badges skip 1000 task notices without a chat message and preserve task/reminder visibility", async () => {
  const s = await setup();
  const taskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Badge task",
    dueAt: NOW + 2 * DAY,
  });
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  for (let batch = 0; batch < 10; batch++) {
    await s.t.run(async (ctx) => {
      for (let i = 0; i < 100; i++) {
        await ctx.runMutation(internal.systemNotifications.publish, {
          recipientId: s.users.student,
          kind: "course_task",
          taskId,
          classId: s.classId,
          campusId: s.campusId,
          schoolId: s.schoolId,
          taskTitle: "x".repeat(1000),
          dedupeKey: `standalone-task-${batch}-${i}`,
        });
      }
    });
  }
  const read = () =>
    s.student.query(async (ctx) => {
      const page = await ctx.runQuery(
        api.courseChatNotifications.listUnreadForBadges,
        {
          orgSlug: "campus",
          legacy: false,
          paginationOpts: { cursor: null, numItems: 50 },
        },
      );
      return { page, metrics: await ctx.meta.getTransactionMetrics() };
    });
  const visible = await read();
  expect(visible.page.isDone).toBe(true);
  expect(visible.page.page.map((item) => item.count)).toEqual([1, 1]);
  expect(visible.metrics.documentsRead.used).toBeLessThan(35);
  expect(visible.metrics.bytesRead.used).toBeLessThan(20_000);
  await s.teacher.mutation(api.courseTasks.setClosed, { taskId, closed: true });
  // Closing invalidates the reminder but not the original task announcement.
  expect((await read()).page.page.map((item) => item.count)).toEqual([1]);
  await s.t.run(async (ctx) => {
    const recipient = await ctx.db
      .query("courseTaskRecipients")
      .withIndex("by_taskId_and_studentId", (q) =>
        q.eq("taskId", taskId).eq("studentId", s.users.student),
      )
      .unique();
    await ctx.db.delete("courseTaskRecipients", recipient!._id);
  });
  expect((await read()).page.page).toEqual([]);
});

test("legacy released tasks lazily create one announcement and notify only newly assigned students", async () => {
  const s = await setup();
  const taskId = await s.t.run(async (ctx) => {
    const taskId = await ctx.db.insert("courseTasks", {
      classId: s.classId,
      createdBy: s.users.teacher,
      title: "Legacy task",
      releasedAt: NOW - HOUR,
      allowLateSubmissions: true,
      updatedAt: NOW - HOUR,
    });
    for (const studentId of [s.users.student, s.users.classmate]) {
      await ctx.db.insert("courseTaskRecipients", {
        taskId,
        classId: s.classId,
        studentId,
        releasedAt: NOW - HOUR,
        assignedAt: NOW - HOUR,
        submissionRevision: 0,
      });
    }
    return taskId;
  });
  await s.admin.mutation(api.classes.addStudent, {
    classId: s.classId,
    studentId: s.users.newStudent,
  });
  await s.t.run(async (ctx) => {
    const course = (await ctx.db.get("classes", s.classId))!;
    await assignOpenCourseTasksToStudent(ctx, course, s.users.newStudent);
  });
  await vi.advanceTimersByTimeAsync(0);
  await s.t.finishInProgressScheduledFunctions();
  const result = await s.t.run(async (ctx) => ({
    task: await ctx.db.get("courseTasks", taskId),
    messages: await ctx.db
      .query("courseChatMessages")
      .withIndex("by_class", (q) => q.eq("classId", s.classId))
      .collect(),
    notifications: await ctx.db
      .query("systemNotifications")
      .withIndex("by_taskId", (q) => q.eq("taskId", taskId))
      .collect(),
  }));
  expect(result.messages).toHaveLength(1);
  expect(result.task?.announcementMessageId).toBe(result.messages[0]._id);
  expect(result.notifications).toHaveLength(1);
  expect(result.notifications[0]).toMatchObject({
    recipientId: s.users.newStudent,
    messageId: result.messages[0]._id,
  });
});

test("late enrollment reuses the announcement and chat cleanup never republishes it", async () => {
  const s = await setup();
  const taskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Fractions",
  });
  vi.advanceTimersByTime(10);
  await s.admin.mutation(api.classes.addStudent, {
    classId: s.classId,
    studentId: s.users.newStudent,
  });
  const feed = await s.newStudent.query(api.systemNotifications.list, {
    paginationOpts: { cursor: null, numItems: 20 },
  });
  expect(feed.page.filter((item) => item.taskId === taskId)).toHaveLength(1);
  const chat = await s.teacher.query(api.courseChatMessages.list, {
    classId: s.classId,
    paginationOpts: { cursor: null, numItems: 20 },
  });
  expect(chat.page).toHaveLength(1);
  expect(feed.page.find((item) => item.taskId === taskId)?.messageId).toBe(
    chat.page[0]._id,
  );
  await s.admin.mutation(api.courseChatMessages.clear, { classId: s.classId });
  await s.teacher.mutation(api.courseTasks.setClosed, { taskId, closed: true });
  await s.teacher.mutation(api.courseTasks.setClosed, {
    taskId,
    closed: false,
  });
  const cleared = await s.teacher.query(api.courseChatMessages.list, {
    classId: s.classId,
    paginationOpts: { cursor: null, numItems: 20 },
  });
  expect(cleared.page).toHaveLength(0);
  expect(
    (
      await s.newStudent.query(api.systemNotifications.list, {
        paginationOpts: { cursor: null, numItems: 20 },
      })
    ).page.filter((item) => item.taskId === taskId),
  ).toHaveLength(0);
});

test("chat read watermarks acknowledge events without clearing a newer human message", async () => {
  const s = await setup();
  const taskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Fractions",
  });
  const message = (
    await s.student.query(api.courseChatMessages.list, {
      classId: s.classId,
      paginationOpts: { cursor: null, numItems: 20 },
    })
  ).page[0];
  await s.student.mutation(api.courseChatNotifications.markRead, {
    messageId: message._id,
  });
  await s.t.mutation(internal.courseChatNotifications.publish, {
    messageId: message._id,
    cursor: null,
    legacyOffset: 0,
  });
  expect(
    (
      await s.student.query(api.systemNotifications.list, {
        paginationOpts: { cursor: null, numItems: 20 },
      })
    ).page.some((item) => item.taskId === taskId),
  ).toBe(false);
  vi.advanceTimersByTime(10);
  await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Second task",
  });
  const second = (
    await s.student.query(api.courseChatMessages.list, {
      classId: s.classId,
      paginationOpts: { cursor: null, numItems: 20 },
    })
  ).page[0];
  await s.t.mutation(internal.courseChatNotifications.publish, {
    messageId: second._id,
    cursor: null,
    legacyOffset: 0,
  });
  vi.advanceTimersByTime(10);
  const humanId = await s.teacher.mutation(api.courseChatMessages.send, {
    classId: s.classId,
    body: "Newer human message",
  });
  await s.t.mutation(internal.courseChatNotifications.publish, {
    messageId: humanId,
    cursor: null,
    legacyOffset: 0,
  });
  await s.student.mutation(api.courseChatNotifications.markRead, {
    messageId: second._id,
  });
  const feed = await s.student.query(api.systemNotifications.list, {
    paginationOpts: { cursor: null, numItems: 20 },
  });
  expect(
    feed.page.find((item) => item.messageId === second._id)?.readAt,
  ).toBeDefined();
  expect(
    feed.page.find((item) => item.kind === "course_chat")?.readAt,
  ).toBeUndefined();
});

test("a shared reminder is visible to everyone but only pending students are notified", async () => {
  const s = await setup();
  const taskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Fractions",
    dueAt: NOW + 2 * DAY,
  });
  await s.t.run(async (ctx) => {
    const recipient = await ctx.db
      .query("courseTaskRecipients")
      .withIndex("by_taskId_and_studentId", (q) =>
        q.eq("taskId", taskId).eq("studentId", s.users.student),
      )
      .unique();
    await ctx.db.patch("courseTaskRecipients", recipient!._id, {
      submittedAt: NOW,
    });
  });
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  const chat = await s.student.query(api.courseChatMessages.list, {
    classId: s.classId,
    paginationOpts: { cursor: null, numItems: 20 },
  });
  const reminder = chat.page.find(
    (item) => item.event?.kind === "course_task_reminder",
  )!;
  expect(reminder.event?.dueAt).toBe(NOW + 2 * DAY);
  expect(
    (
      await s.student.query(api.systemNotifications.list, {
        paginationOpts: { cursor: null, numItems: 20 },
      })
    ).page.some((item) => item.kind === "course_task_reminder"),
  ).toBe(false);
  const classmate = s.t.withIdentity({ subject: "classmate" });
  const list = () =>
    classmate.query(api.systemNotifications.list, {
      paginationOpts: { cursor: null, numItems: 20 },
    });
  expect(
    (await list()).page.find((item) => item.kind === "course_task_reminder"),
  ).toMatchObject({ messageId: reminder._id });
  await s.teacher.mutation(api.courseTasks.setClosed, { taskId, closed: true });
  await s.teacher.mutation(api.courseTasks.setClosed, {
    taskId,
    closed: false,
  });
  expect(
    (await list()).page.some((item) => item.kind === "course_task_reminder"),
  ).toBe(false);
  const reopened = (await s.teacher.query(api.courseTasks.get, { taskId }))!;
  const args = {
    taskId,
    expectedDueAt: NOW + 2 * DAY,
    generation: reopened.reminderGeneration!,
  };
  await s.t.mutation(internal.courseTaskReminders.send, args);
  await s.t.mutation(internal.courseTaskReminders.send, args);
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  const currentReminders = (await list()).page.filter(
    (item) => item.kind === "course_task_reminder",
  );
  expect(currentReminders).toHaveLength(1);
  expect(currentReminders[0].messageId).not.toBe(reminder._id);
});

test("an archived task announcement delivers directly and does not switch channel after unarchiving", async () => {
  const s = await setup();
  await s.admin.mutation(api.courseChatMessages.setArchived, {
    classId: s.classId,
    archived: true,
  });
  const taskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Fractions",
  });
  expect(await s.student.query(api.courseTasks.get, { taskId })).toMatchObject({
    title: "Fractions",
  });
  expect(
    (
      await s.student.query(api.systemNotifications.list, {
        paginationOpts: { cursor: null, numItems: 20 },
      })
    ).page.some((item) => item.taskId === taskId),
  ).toBe(false);
  await s.admin.mutation(api.courseChatMessages.setArchived, {
    classId: s.classId,
    archived: false,
  });
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  const feed = await s.student.query(api.systemNotifications.list, {
    paginationOpts: { cursor: null, numItems: 20 },
  });
  const notices = feed.page.filter((item) => item.taskId === taskId);
  expect(notices).toHaveLength(1);
  expect(notices[0].kind).toBe("course_task");
  expect(notices[0].messageId).toBeUndefined();
  expect(
    (
      await s.student.query(api.courseChatNotifications.listUnread, {
        paginationOpts: { cursor: null, numItems: 20 },
      })
    ).page,
  ).toHaveLength(0);
  expect(
    (
      await s.student.query(api.courseChatMessages.list, {
        classId: s.classId,
        paginationOpts: { cursor: null, numItems: 20 },
      })
    ).page,
  ).toHaveLength(0);
});

test("late enrollment while archived receives a direct notice even with an existing canonical announcement", async () => {
  const s = await setup();
  const taskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Fractions",
  });
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  const original = (await s.teacher.query(api.courseTasks.get, { taskId }))!
    .announcementMessageId;
  expect(original).toBeDefined();
  await s.admin.mutation(api.courseChatMessages.setArchived, {
    classId: s.classId,
    archived: true,
  });
  await s.admin.mutation(api.classes.addStudent, {
    classId: s.classId,
    studentId: s.users.newStudent,
  });
  const getNotice = async () =>
    (
      await s.newStudent.query(api.systemNotifications.list, {
        paginationOpts: { cursor: null, numItems: 20 },
      })
    ).page.filter((item) => item.taskId === taskId);
  const notices = await getNotice();
  expect(notices).toHaveLength(1);
  expect(notices[0].messageId).toBeUndefined();
  expect(
    (await s.teacher.query(api.courseTasks.get, { taskId }))
      ?.announcementMessageId,
  ).toBe(original);
  await s.admin.mutation(api.courseChatMessages.setArchived, {
    classId: s.classId,
    archived: false,
  });
  await s.teacher.mutation(api.courseTasks.setClosed, { taskId, closed: true });
  await s.teacher.mutation(api.courseTasks.setClosed, {
    taskId,
    closed: false,
  });
  expect(await getNotice()).toMatchObject([{ _id: notices[0]._id }]);
  const humanId = await s.teacher.mutation(api.courseChatMessages.send, {
    classId: s.classId,
    body: "Welcome back",
  });
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  await s.newStudent.mutation(api.courseChatNotifications.markRead, {
    messageId: humanId,
  });
  expect((await getNotice())[0].readAt).toBeUndefined();
  expect(
    (
      await s.newStudent.query(api.courseChatNotifications.listUnread, {
        paginationOpts: { cursor: null, numItems: 20 },
      })
    ).page,
  ).toHaveLength(0);
});

test("archiving a queued chat announcement never converts it to a direct notice", async () => {
  const s = await setup();
  const taskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Fractions",
  });
  expect(
    (await s.teacher.query(api.courseTasks.get, { taskId }))
      ?.announcementMessageId,
  ).toBeTruthy();
  await s.admin.mutation(api.courseChatMessages.setArchived, {
    classId: s.classId,
    archived: true,
  });
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  await s.admin.mutation(api.courseChatMessages.setArchived, {
    classId: s.classId,
    archived: false,
  });
  const notices = await s.t.run((ctx) =>
    ctx.db
      .query("systemNotifications")
      .withIndex("by_taskId", (q) => q.eq("taskId", taskId))
      .collect(),
  );
  expect(notices).toHaveLength(0);
});

test("direct reminders notify only pending students and become hidden on submission or stale generation", async () => {
  const s = await setup();
  await s.admin.mutation(api.courseChatMessages.setArchived, {
    classId: s.classId,
    archived: true,
  });
  const dueAt = NOW + 2 * DAY;
  const taskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Fractions",
    dueAt,
  });
  await s.t.run(async (ctx) => {
    const recipient = await ctx.db
      .query("courseTaskRecipients")
      .withIndex("by_taskId_and_studentId", (q) =>
        q.eq("taskId", taskId).eq("studentId", s.users.student),
      )
      .unique();
    await ctx.db.patch("courseTaskRecipients", recipient!._id, {
      submittedAt: NOW,
    });
  });
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  const classmate = s.t.withIdentity({ subject: "classmate" });
  const list = async () =>
    (
      await classmate.query(api.systemNotifications.list, {
        paginationOpts: { cursor: null, numItems: 20 },
      })
    ).page.filter((item) => item.kind === "course_task_reminder");
  const reminder = await list();
  expect(reminder).toHaveLength(1);
  expect(reminder[0].messageId).toBeUndefined();
  expect(reminder[0].taskReminderGeneration).toBeDefined();
  expect(
    (
      await s.student.query(api.systemNotifications.list, {
        paginationOpts: { cursor: null, numItems: 20 },
      })
    ).page.some((item) => item.kind === "course_task_reminder"),
  ).toBe(false);
  await s.t.run(async (ctx) => {
    const recipient = await ctx.db
      .query("courseTaskRecipients")
      .withIndex("by_taskId_and_studentId", (q) =>
        q.eq("taskId", taskId).eq("studentId", s.users.classmate),
      )
      .unique();
    await ctx.db.patch("courseTaskRecipients", recipient!._id, {
      submittedAt: NOW + DAY,
    });
  });
  expect(await list()).toHaveLength(0);
  await s.t.run(async (ctx) => {
    const recipient = await ctx.db
      .query("courseTaskRecipients")
      .withIndex("by_taskId_and_studentId", (q) =>
        q.eq("taskId", taskId).eq("studentId", s.users.classmate),
      )
      .unique();
    await ctx.db.patch("courseTaskRecipients", recipient!._id, {
      submittedAt: undefined,
    });
  });
  await s.teacher.mutation(api.courseTasks.setClosed, { taskId, closed: true });
  expect(await list()).toHaveLength(0);
  await s.teacher.mutation(api.courseTasks.setClosed, {
    taskId,
    closed: false,
  });
  expect(await list()).toHaveLength(0);
});

test("a published grade without a submission stops the reminder", async () => {
  const s = await setup();
  const taskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Oral presentation",
    dueAt: NOW + 2 * DAY,
    grading: { maxPoints: 20 },
  });
  const publish = (studentId: Id<"users">) =>
    s.t.run(async (ctx) => {
      const recipient = await ctx.db
        .query("courseTaskRecipients")
        .withIndex("by_taskId_and_studentId", (q) =>
          q.eq("taskId", taskId).eq("studentId", studentId),
        )
        .unique();
      await ctx.db.insert("courseTaskGrades", {
        taskId,
        classId: s.classId,
        studentId,
        recipientId: recipient!._id,
        version: 1,
        published: {
          points: 18,
          submissionRevision: 0,
          updatedAt: NOW,
          authorId: s.users.teacher,
        },
        lastOperationId: "publish",
        lastOperationBy: s.users.teacher,
        lastOperationKind: "publish",
      });
    });
  const reminders = (studentId: Id<"users">) =>
    s.t.run(async (ctx) =>
      (await ctx.db.query("systemNotifications").collect()).filter(
        (item) =>
          item.recipientId === studentId &&
          item.kind === "course_task_reminder",
      ),
    );
  const visible = async () =>
    (
      await s.classmate.query(api.systemNotifications.list, {
        paginationOpts: { cursor: null, numItems: 20 },
      })
    ).page.filter((item) => item.kind === "course_task_reminder");
  await publish(s.users.student);
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await reminders(s.users.student)).toEqual([]);
  expect(await visible()).toHaveLength(1);
  // Graded after the reminder went out: the bell drops it.
  await publish(s.users.classmate);
  expect(await visible()).toEqual([]);
});

test("direct reminder retries keep their channel during unarchiving and bounded fanout", async () => {
  const s = await setup();
  await s.admin.mutation(api.courseChatMessages.setArchived, {
    classId: s.classId,
    archived: true,
  });
  const dueAt = NOW + 2 * DAY;
  const taskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Fractions",
    dueAt,
  });
  await s.t.run(async (ctx) => {
    for (let index = 0; index < 20; index++) {
      const studentId = await ctx.db.insert("users", {
        clerkId: `pending-${index}`,
        firstName: "Pending",
        lastName: String(index),
        fullName: `Pending ${index}`,
        isActive: true,
        createdAt: NOW,
      });
      await ctx.db.insert("classEnrollments", {
        classId: s.classId,
        studentId,
        enrolledAt: NOW,
        enrolledBy: s.users.admin,
      });
      await ctx.db.insert("courseTaskRecipients", {
        taskId,
        classId: s.classId,
        studentId,
        assignedAt: NOW,
        releasedAt: NOW,
        submissionRevision: 0,
      });
    }
  });
  vi.setSystemTime(NOW + DAY - 4 * HOUR);
  const task = (await s.teacher.query(api.courseTasks.get, { taskId }))!;
  const args = {
    taskId,
    expectedDueAt: dueAt,
    generation: task.reminderGeneration!,
  };
  await s.t.mutation(internal.courseTaskReminders.send, args);
  expect(
    (await s.teacher.query(api.courseTasks.get, { taskId }))!
      .reminderPublishedGeneration,
  ).toBe(args.generation);
  const event = {
    taskId,
    kind: "course_task_reminder" as const,
    createdAt: NOW + DAY - 4 * HOUR,
    reminderDueAt: dueAt,
    reminderGeneration: args.generation,
  };
  await s.t.mutation(internal.courseChatNotifications.publishTask, {
    event,
    cursor: null,
  });
  await s.admin.mutation(api.courseChatMessages.setArchived, {
    classId: s.classId,
    archived: false,
  });
  await s.t.mutation(internal.courseTaskReminders.send, args);
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  const rows = await s.t.run((ctx) =>
    ctx.db
      .query("systemNotifications")
      .withIndex("by_taskId", (q) => q.eq("taskId", taskId))
      .collect(),
  );
  const reminders = rows.filter((item) => item.kind === "course_task_reminder");
  expect(reminders).toHaveLength(22);
  expect(new Set(reminders.map((item) => item.recipientId)).size).toBe(22);
  expect(reminders.every((item) => item.messageId === undefined)).toBe(true);
  expect(
    (
      await s.teacher.query(api.courseChatMessages.list, {
        classId: s.classId,
        paginationOpts: { cursor: null, numItems: 50 },
      })
    ).page,
  ).toHaveLength(0);
});

test("legacy reminder continuation preserves delivered notices without blocking a later generation", async () => {
  const s = await setup();
  await s.admin.mutation(api.courseChatMessages.setArchived, {
    classId: s.classId,
    archived: true,
  });
  const dueAt = NOW + 2 * DAY;
  const taskId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Fractions",
    dueAt,
  });
  const reminderAt = NOW + DAY - 4 * HOUR;
  vi.setSystemTime(reminderAt);
  const legacyId = await s.t.run((ctx) =>
    ctx.db.insert("systemNotifications", {
      recipientId: s.users.student,
      kind: "course_task_reminder",
      classId: s.classId,
      taskId,
      dedupeKey: `course_task:reminder:${taskId}:${dueAt}:${s.users.student}`,
      createdAt: reminderAt,
    }),
  );
  const task = (await s.teacher.query(api.courseTasks.get, { taskId }))!;
  await s.t.mutation(internal.courseTaskReminders.send, {
    taskId,
    expectedDueAt: dueAt,
    generation: task.reminderGeneration!,
    cursor: "legacy-continuation",
  });
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  const getReminders = () =>
    s.t.run(async (ctx) =>
      (
        await ctx.db
          .query("systemNotifications")
          .withIndex("by_taskId", (q) => q.eq("taskId", taskId))
          .collect()
      ).filter((item) => item.kind === "course_task_reminder"),
    );
  const first = await getReminders();
  expect(first).toHaveLength(2);
  expect(
    first.filter((item) => item.recipientId === s.users.student),
  ).toMatchObject([{ _id: legacyId }]);
  vi.setSystemTime(reminderAt + 1000);
  await s.teacher.mutation(api.courseTasks.setClosed, { taskId, closed: true });
  await s.teacher.mutation(api.courseTasks.setClosed, {
    taskId,
    closed: false,
  });
  const reopened = (await s.teacher.query(api.courseTasks.get, { taskId }))!;
  await s.t.mutation(internal.courseTaskReminders.send, {
    taskId,
    expectedDueAt: dueAt,
    generation: reopened.reminderGeneration!,
  });
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(
    (await getReminders()).some(
      (item) =>
        item.recipientId === s.users.student &&
        item.taskReminderGeneration === reopened.reminderGeneration,
    ),
  ).toBe(true);
});

test.each([undefined, "files", "quiz"] as const)(
  "activity notices resolve stored type %s on read, independently of grading category",
  async (kind) => {
    const s = await setup();
    const taskId = await s.teacher.mutation(api.courseTasks.create, {
      classId: s.classId,
      title: "Original title",
      dueAt: NOW + DAY,
    });
    // Old notices carry only a task reference; enrichment must use the task.
    await s.t.run(async (ctx) => {
      await ctx.db.patch("courseTasks", taskId, {
        kind,
        gradingCategory: kind === "quiz" ? "assignment" : "quiz",
        title: "Current title",
      });
    });
    const list = () =>
      s.student.query(api.courseChatMessages.list, {
        classId: s.classId,
        paginationOpts: { cursor: null, numItems: 20 },
      });
    const feed = () =>
      s.student.query(api.systemNotifications.list, {
        paginationOpts: { cursor: null, numItems: 20 },
      });
    const message = (await list()).page[0];
    expect(message.event).toMatchObject({
      title: "Current title",
      taskKind: kind ?? "files",
      available: true,
    });
    await s.t.mutation(internal.courseChatNotifications.publish, {
      messageId: message._id,
      cursor: null,
      legacyOffset: 0,
    });
    expect((await feed()).page[0]).toMatchObject({
      taskId,
      taskKind: kind ?? "files",
      taskTitle: "Current title",
      taskDueAt: NOW + DAY,
      taskTimeZone: "UTC",
    });
    await s.t.run(async (ctx) => {
      await ctx.db.patch("courseChatMessages", message._id, {
        event: {
          kind: "course_task_reminder",
          taskId,
          title: "Old title",
          reminderDueAt: NOW + DAY,
          reminderGeneration: 0,
        },
      });
      await ctx.db.patch("courseTasks", taskId, { reminderGeneration: 0 });
      const notice = (await ctx.db.query("systemNotifications").collect())[0];
      await ctx.db.patch("systemNotifications", notice._id, {
        kind: "course_task_reminder",
        taskReminderGeneration: 0,
      });
    });
    expect((await list()).page[0].event).toMatchObject({
      kind: "course_task_reminder",
      taskKind: kind ?? "files",
    });
    expect((await feed()).page[0]).toMatchObject({
      kind: "course_task_reminder",
      taskKind: kind ?? "files",
    });
    const inaccessible = await s.tutor.query(api.courseChatMessages.get, {
      messageId: message._id,
    });
    expect(inaccessible?.event?.available).toBe(false);
    expect(inaccessible?.event?.taskKind).toBeUndefined();
    await s.t.run((ctx) => ctx.db.delete("courseTasks", taskId));
    expect((await list()).page[0].event).toMatchObject({ available: false });
    expect((await list()).page[0].event?.taskKind).toBeUndefined();
    expect((await feed()).page).toHaveLength(0);
  },
);

test("chat reference picker returns normalized types for legacy files, assignments and real quizzes", async () => {
  const s = await setup();
  const legacyId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Legacy assignment",
  });
  const filesId = await s.teacher.mutation(api.courseTasks.create, {
    classId: s.classId,
    title: "Files assignment",
  });
  const quizId = await s.teacher.mutation(api.courseQuizzes.create, {
    classId: s.classId,
    title: "Quiz",
    dueAt: NOW + DAY,
    durationMinutes: 10,
    questions: [{ kind: "text", prompt: "Explain your answer", maxPoints: 1 }],
  });
  await s.t.run(async (ctx) => {
    await ctx.db.patch("courseTasks", legacyId, {
      kind: undefined,
      gradingCategory: "quiz",
    });
    await ctx.db.patch("courseTasks", filesId, { kind: "files" });
    await ctx.db.patch("courseTasks", quizId, {
      gradingCategory: "assignment",
    });
  });
  for (const client of [s.teacher, s.student]) {
    const actual = new Map<Id<"courseTasks">, "files" | "quiz">();
    let cursor: string | null = null;
    let done = false;
    for (let page = 0; page < 5 && !done; page++) {
      const result: FunctionReturnType<
        typeof api.courseChatMessages.listReferenceTasks
      > = await client.query(api.courseChatMessages.listReferenceTasks, {
        classId: s.classId,
        now: NOW,
        search: "",
        paginationOpts: { cursor, numItems: 1 },
      });
      for (const item of result.page) actual.set(item.taskId, item.taskKind);
      cursor = result.continueCursor;
      done = result.isDone;
    }
    expect(done).toBe(true);
    expect(actual).toEqual(
      new Map([
        [legacyId, "files"],
        [filesId, "files"],
        [quizId, "quiz"],
      ]),
    );
  }
});
