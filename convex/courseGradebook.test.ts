import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import type { Doc, Id } from "./_generated/dataModel";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { modules } from "./test.setup";
import { ensureCourseTaskRecipient } from "./model/courseTaskRecipients";
import {
  calculatePeriodGradebookTotal,
  getGradebookPublicationReadiness,
  GRADEBOOK_CELL_BUDGET,
  MAX_GRADEBOOK_ACTIVITIES,
} from "../lib/gradebook";

const now = Date.UTC(2027, 0, 2, 12);
const policy = { scaleMax: 5, decimalPlaces: 2, defaultMaxPoints: 20 };
const grading = { maxPoints: 20, scaleMax: 5, decimalPlaces: 2 };
const groups = [
  { id: "first", name: "First term", endDate: "2027-01-05", weightBps: 5000 },
  { id: "second", name: "Second term", endDate: "2027-01-10", weightBps: 5000 },
];

async function setup(grouped = true) {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const user = (clerkId: string) =>
      ctx.db.insert("users", {
        clerkId,
        firstName: clerkId,
        lastName: "Test",
        fullName: clerkId,
        isActive: true,
        createdAt: now,
      });
    const teacherId = await user("teacher");
    const outsiderId = await user("outsider");
    const students = await Promise.all(
      ["ana", "zoe", "bea"].map((name) => user(name)),
    );
    const schoolId = await ctx.db.insert("schools", {
      name: "School",
      slug: "school",
      timeZone: "America/Bogota",
      gradingPolicy: policy,
      gradingWeights: [
        { category: "assignment", weightBps: 4000 },
        { category: "quiz", weightBps: 6000 },
      ],
      isActive: true,
      createdAt: now,
      createdBy: teacherId,
    });
    const curriculumId = await ctx.db.insert("curriculums", {
      schoolId,
      title: "Math",
      isActive: true,
      createdAt: now,
      createdBy: teacherId,
    });
    const periodId = await ctx.db.insert("academicPeriods", {
      schoolId,
      name: "2027",
      startDate: "2027-01-01",
      endDate: "2027-01-10",
      groups: grouped ? groups : undefined,
      groupsVersion: 0,
      createdAt: now,
      createdBy: teacherId,
    });
    const classId = await ctx.db.insert("classes", {
      schoolId,
      curriculumId,
      academicPeriodId: periodId,
      academicYear: "2027",
      teacherId,
      name: "Math",
      isActive: true,
      enrollmentsMigratedAt: now,
      endDate: Date.UTC(2027, 0, 11),
      createdAt: now,
      createdBy: teacherId,
    });
    for (const studentId of students)
      await ctx.db.insert("classEnrollments", {
        classId,
        studentId,
        enrolledAt: now,
        enrolledBy: teacherId,
      });
    const task = (title: string, groupId?: string, quiz = false) =>
      ctx.db.insert("courseTasks", {
        classId,
        createdBy: teacherId,
        title,
        kind: quiz ? "quiz" : undefined,
        quiz: quiz ? { durationMinutes: 30 } : undefined,
        dueAt: now + 86_400_000,
        releasedAt: now,
        allowLateSubmissions: !quiz,
        updatedAt: now,
        grading: quiz ? { ...grading, maxPoints: 10 } : grading,
        gradingCategory: quiz ? "quiz" : "assignment",
        academicPeriodGroup:
          grouped && groupId ? { periodId, groupId } : undefined,
      });
    const assignmentId = await task("Fractions", "first");
    const quizId = await task("Decimals quiz", "first", true);
    const secondId = await task("Second term assignment", "second");
    const legacyId = await task("Legacy assignment");
    await ctx.db.patch("courseTasks", legacyId, { isDraft: false });
    for (const taskId of [assignmentId, quizId, legacyId])
      for (const studentId of students)
        await ensureCourseTaskRecipient(ctx, taskId, studentId);
    return {
      teacherId,
      outsiderId,
      students,
      schoolId,
      classId,
      periodId,
      assignmentId,
      quizId,
      secondId,
      legacyId,
    };
  });
  return {
    t,
    ...ids,
    teacher: t.withIdentity({ subject: "teacher" }),
    args: { classId: ids.classId, studentIds: ids.students, pageIndex: 0, now },
  };
}

type Fixture = Awaited<ReturnType<typeof setup>>;

async function setGrade(
  f: Fixture,
  taskId: Id<"courseTasks">,
  {
    published,
    draft,
    institutionalScale,
  }: { published?: number; draft?: number; institutionalScale?: true },
) {
  return f.t.run(async (ctx) => {
    const studentId = f.students[0];
    const recipient = await ctx.db
      .query("courseTaskRecipients")
      .withIndex("by_taskId_and_studentId", (q) =>
        q.eq("taskId", taskId).eq("studentId", studentId),
      )
      .unique();
    if (!recipient) throw new Error("Test activity must have a recipient");
    const task = await ctx.db.get("courseTasks", taskId);
    const questionId =
      task?.kind === "quiz"
        ? await ctx.db.insert("courseQuizQuestions", {
            taskId,
            kind: "text",
            order: 0,
            prompt: "Explain",
            maxPoints: 10,
          })
        : undefined;
    if (questionId) {
      await ctx.db.patch("courseTaskRecipients", recipient._id, {
        submittedAt: now,
        quizAttempt: { startedAt: now - 1000, timeLimitAt: now + 1000 },
      });
      await ctx.db.insert("courseQuizAnswers", {
        taskId,
        recipientId: recipient._id,
        questionId,
        answer: { kind: "text", text: "My answer" },
        version: 1,
        updatedAt: now,
      });
    }
    const result = {
      authorId: f.teacherId,
      institutionalScale,
      submissionRevision: 0,
      updatedAt: now,
    };
    await ctx.db.insert("courseTaskGrades", {
      taskId,
      classId: f.classId,
      studentId,
      recipientId: recipient._id,
      version: 1,
      lastOperationId: "fixture",
      lastOperationBy: f.teacherId,
      lastOperationKind: draft === undefined ? "publish" : "draft",
      published:
        published === undefined
          ? undefined
          : {
              ...result,
              points: published,
              comment: "Published feedback",
              ...(questionId
                ? { quizScores: [{ questionId, points: published }] }
                : {}),
            },
      draft:
        draft === undefined
          ? undefined
          : {
              ...result,
              points: draft,
              comment: "Private feedback",
              ...(questionId
                ? { quizScores: [{ questionId, points: draft }] }
                : {}),
            },
    });
    return recipient._id;
  });
}

async function addTask(
  f: Fixture,
  changes: Partial<Omit<Doc<"courseTasks">, "_id" | "_creationTime">> = {},
) {
  return f.t.run(({ db }) =>
    db.insert("courseTasks", {
      classId: f.classId,
      createdBy: f.teacherId,
      title: "Additional assignment",
      updatedAt: now,
      allowLateSubmissions: true,
      grading,
      gradingCategory: "assignment",
      academicPeriodGroup: { periodId: f.periodId, groupId: "first" },
      ...changes,
    }),
  );
}

test("the default group uses the course civil date and the matrix includes both activity kinds", async () => {
  const f = await setup();
  const report = await f.teacher.query(api.courseGradebook.get, {
    ...f.args,
    now: Date.UTC(2027, 0, 6, 2),
  });
  expect(report.groupId).toBe("first");
  expect(report.groups).toEqual(groups.map(({ id, name }) => ({ id, name })));
  expect(report.timeZone).toBe("America/Bogota");
  expect(report.policy).toEqual(policy);
  expect(report.activities).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: f.assignmentId,
        quiz: false,
        released: true,
      }),
      expect.objectContaining({ id: f.quizId, quiz: true, released: true }),
    ]),
  );
  expect(report.activities).toHaveLength(2);
  const next = await f.teacher.query(api.courseGradebook.get, {
    ...f.args,
    now: Date.UTC(2027, 0, 6, 6),
  });
  expect(next.groupId).toBe("second");
});

test("selecting another group or legacy activities never mixes their columns or grades", async () => {
  const f = await setup();
  const second = await f.teacher.query(api.courseGradebook.get, {
    ...f.args,
    groupId: "second",
  });
  expect(second.activities.map(({ id }) => id)).toEqual([f.secondId]);
  expect(second.rows[0].scores[f.secondId]).toMatchObject({
    assigned: false,
    points: null,
  });
  const legacy = await f.teacher.query(api.courseGradebook.get, {
    ...f.args,
    groupId: null,
  });
  expect(legacy.groupId).toBeNull();
  expect(legacy.ungroupedAvailable).toBe(true);
  expect(legacy.activities.map(({ id }) => id)).toEqual([f.legacyId]);
});

test("stale grades are pending even when an earlier activity grade was published", async () => {
  const f = await setup();
  const recipientId = await setGrade(f, f.assignmentId, {
    published: 20,
    draft: 0,
  });
  await setGrade(f, f.quizId, { published: 0 });
  await f.t.run(({ db }) =>
    db.patch("courseTaskRecipients", recipientId, { submissionRevision: 1 }),
  );
  const report = await f.teacher.query(api.courseGradebook.get, f.args);
  const row = report.rows[0];
  expect(row.scores[f.assignmentId]).toMatchObject({
    points: null,
    hasDraft: true,
    needsReview: true,
  });
  expect(row.scores[f.quizId].points).toBe(0);
  expect(JSON.stringify(report)).not.toContain("Private feedback");
  expect(row.total).toEqual({ percentage: 0, grade: 0, provisional: true });
});

test("the teacher preview uses the latest saved draft and preserves real zero grades", async () => {
  const f = await setup();
  await setGrade(f, f.assignmentId, { draft: 0 });
  const report = await f.teacher.query(api.courseGradebook.get, f.args);
  expect(report.rows[0].scores[f.assignmentId]).toMatchObject({
    assigned: true,
    points: 0,
    hasDraft: true,
  });
  expect(report.rows[0].total).toMatchObject({
    percentage: 0,
    grade: 0,
    provisional: true,
  });
  await setGrade(f, f.quizId, { published: 5 });
  const updated = await f.teacher.query(api.courseGradebook.get, f.args);
  expect(updated.rows[0].total).toEqual({
    percentage: 30,
    grade: 1.5,
    provisional: false,
  });
});

test("course weights override institutional weights without applying the academic group weight", async () => {
  const f = await setup();
  await setGrade(f, f.assignmentId, { published: 20 });
  await setGrade(f, f.quizId, { published: 0 });
  await f.t.run(({ db }) =>
    db.patch("classes", f.classId, {
      gradingWeights: [
        { category: "assignment", weightBps: 10000 },
        { category: "quiz", weightBps: 0 },
      ],
    }),
  );
  const report = await f.teacher.query(api.courseGradebook.get, f.args);
  expect(report.rows[0].total).toEqual({
    percentage: 100,
    grade: 5,
    provisional: false,
  });
});

test("an older grade is not shown or counted until the teacher confirms its number", async () => {
  const f = await setup();
  await setGrade(f, f.assignmentId, {
    published: 2.5,
    institutionalScale: true,
  });
  const report = await f.teacher.query(api.courseGradebook.get, f.args);
  expect(report.rows[0].scores[f.assignmentId]).toMatchObject({
    points: null,
    issue: "invalid",
  });
  expect(report.rows[0].total).toMatchObject({ grade: null });
});

test("missing category weights hide only the total, not the published activity grade", async () => {
  const f = await setup();
  await setGrade(f, f.assignmentId, { published: 10 });
  await f.t.run(({ db }) =>
    db.patch("schools", f.schoolId, { gradingWeights: undefined }),
  );
  const report = await f.teacher.query(api.courseGradebook.get, f.args);
  expect(report.rows[0].scores[f.assignmentId].points).toBe(10);
  expect(report.rows[0].total).toMatchObject({
    percentage: null,
    reason: "weights",
  });
});

test("students and unrelated users cannot read the teacher matrix", async () => {
  const f = await setup();
  for (const subject of ["ana", "outsider"])
    await expect(
      f.t.withIdentity({ subject }).query(api.courseGradebook.get, f.args),
    ).rejects.toThrow("PERMISSION_DENIED");
});

test("client-provided roster entries are deduplicated and checked against enrollment", async () => {
  const f = await setup();
  const report = await f.teacher.query(api.courseGradebook.get, {
    ...f.args,
    studentIds: [f.students[1], f.outsiderId, f.students[0], f.students[1]],
  });
  expect(report.rows.map(({ studentId }) => studentId)).toEqual([
    f.students[1],
    f.students[0],
  ]);
  await f.t.run(({ db }) =>
    db.patch("classes", f.classId, {
      enrollmentsMigratedAt: undefined,
      students: [f.students[0]],
    }),
  );
  const legacy = await f.teacher.query(api.courseGradebook.get, f.args);
  expect(legacy.rows.map(({ studentId }) => studentId)).toEqual([
    f.students[0],
  ]);
});

test("draft and ungraded activities cannot enter the matrix", async () => {
  const f = await setup();
  await addTask(f, { isDraft: true });
  await addTask(f, { grading: undefined, gradingCategory: undefined });
  const scheduledId = await addTask(f, {
    isDraft: false,
    availableAt: now + 86_400_000,
  });
  const report = await f.teacher.query(api.courseGradebook.get, f.args);
  expect(report.activities.map(({ id }) => id).sort()).toEqual(
    [f.assignmentId, f.quizId, scheduledId].sort(),
  );
  expect(report.activities.find(({ id }) => id === scheduledId)).toMatchObject({
    released: false,
  });
});

test("activities from another course cannot enter a group with the same identifier", async () => {
  const f = await setup();
  const foreignClassId = await f.t.run(async ({ db }) => {
    const course = await db.get("classes", f.classId);
    if (!course) throw new Error("Test course must exist");
    return db.insert("classes", {
      curriculumId: course.curriculumId,
      teacherId: f.outsiderId,
      name: "Another course",
      isActive: true,
      createdAt: now,
      createdBy: f.outsiderId,
    });
  });
  await addTask(f, { classId: foreignClassId });
  const report = await f.teacher.query(api.courseGradebook.get, f.args);
  expect(report.activities).toHaveLength(2);
  expect(report.activities.map(({ id }) => id).sort()).toEqual(
    [f.assignmentId, f.quizId].sort(),
  );
});

test("periods without groups retain all gradable activities without requiring a migration", async () => {
  const f = await setup(false);
  const report = await f.teacher.query(api.courseGradebook.get, f.args);
  expect(report.groups).toEqual([]);
  expect(report.groupId).toBeNull();
  expect(report.periodName).toBe("2027");
  expect(report.activities).toHaveLength(4);
});

test("student pages shrink with activity count to keep the matrix within its cell budget", async () => {
  const f = await setup();
  for (let index = 2; index < MAX_GRADEBOOK_ACTIVITIES; index++)
    await addTask(f);
  const first = await f.teacher.query(api.courseGradebook.get, f.args);
  expect(first.tooManyActivities).toBe(false);
  expect(first.pageSize).toBe(2);
  expect(first.rows).toHaveLength(2);
  expect(first.hasNext).toBe(true);
  expect(first.rows.length * first.activities.length).toBeLessThanOrEqual(
    GRADEBOOK_CELL_BUDGET,
  );
  const last = await f.teacher.query(api.courseGradebook.get, {
    ...f.args,
    pageIndex: 1,
  });
  expect(last.rows.map(({ studentId }) => studentId)).toEqual([f.students[2]]);
  expect(last.hasNext).toBe(false);
  const clamped = await f.teacher.query(api.courseGradebook.get, {
    ...f.args,
    pageIndex: 999,
  });
  expect(clamped.pageIndex).toBe(1);
});

test("exceeding the activity limit returns an explicit warning and no partial total", async () => {
  const f = await setup();
  for (let index = 2; index <= MAX_GRADEBOOK_ACTIVITIES; index++)
    await addTask(f);
  const report = await f.teacher.query(api.courseGradebook.get, f.args);
  expect(report.tooManyActivities).toBe(true);
  expect(report.activities).toEqual([]);
  expect(report.rows).toEqual([]);
});

test.each([-1, 0.5, Infinity, NaN])(
  "invalid page indexes are rejected: %s",
  async (pageIndex) => {
    const f = await setup();
    await expect(
      f.teacher.query(api.courseGradebook.get, { ...f.args, pageIndex }),
    ).rejects.toThrow("INVALID_GRADEBOOK_PAGE");
  },
);

test.each([NaN, Infinity, 8.64e15 + 1])(
  "invalid reporting dates are rejected: %s",
  async (date) => {
    const f = await setup();
    await expect(
      f.teacher.query(api.courseGradebook.get, { ...f.args, now: date }),
    ).rejects.toThrow("INVALID_GRADEBOOK_PAGE");
  },
);

function manualDefinition(f: Fixture, patch: Record<string, unknown> = {}) {
  return {
    classId: f.classId,
    title: "Participation",
    category: "assignment",
    maxPoints: 20,
    academicPeriodGroup: { periodId: f.periodId, groupId: "first", version: 0 },
    expectedGrading: grading,
    operationId: "manual-create",
    ...patch,
  };
}

async function grantAdmin(f: Fixture, userId = f.teacherId) {
  await f.t.run(({ db }) =>
    db.insert("roleAssignments", {
      userId,
      role: "admin",
      orgType: "school",
      orgId: f.schoolId,
      schoolId: f.schoolId,
      assignedAt: now,
    }),
  );
}

test("a graded file can count as a quiz and back without changing submissions or grades", async () => {
  const f = await setup();
  const taskId = f.assignmentId;
  await setGrade(f, taskId, { published: 11, draft: 0 });
  await setGrade(f, f.quizId, { published: 10 });
  const snapshot = () =>
    f.t.run(async ({ db }) => ({
      task: await db.get("courseTasks", taskId),
      grades: await db.query("courseTaskGrades").collect(),
      recipients: await db.query("courseTaskRecipients").collect(),
    }));
  const before = await snapshot();
  const report = () => f.teacher.query(api.courseGradebook.get, f.args);
  const initial = await report();
  expect(initial.activities.find((a) => a.id === taskId)).toMatchObject({
    categoryVersion: now,
  });
  expect(initial.rows[0].total.grade).toBe(3);
  const update = api.courseGradebook.setActivityCategory;
  await f.teacher.mutation(update, {
    taskId,
    category: "quiz",
    expectedUpdatedAt: now,
  });
  const changed = await snapshot();
  const version = changed.task!.updatedAt;
  expect(version).toBeGreaterThan(now);
  expect(changed).toEqual({
    ...before,
    task: { ...before.task, gradingCategory: "quiz", updatedAt: version },
  });
  const result = await report();
  expect(result.activities.find((a) => a.id === taskId)).toMatchObject({
    category: "quiz",
    quiz: false,
  });
  expect(result.rows[0].total).toMatchObject({ grade: 2.5, provisional: true });
  await grantAdmin(f, f.outsiderId);
  const admin = f.t.withIdentity({ subject: "outsider" });
  await expect(
    admin.mutation(update, {
      taskId,
      category: "assignment",
      expectedUpdatedAt: now,
    }),
  ).rejects.toThrow("GRADING_CATEGORY_CHANGED");
  await admin.mutation(update, {
    taskId,
    category: "quiz",
    expectedUpdatedAt: version,
  });
  expect(await snapshot()).toEqual(changed);
  await admin.mutation(update, {
    taskId,
    category: "assignment",
    expectedUpdatedAt: version,
  });
  expect((await report()).rows).toEqual(initial.rows);
});

test("only course managers can classify gradable, non-draft activities in open courses", async () => {
  const f = await setup(false);
  const update = api.courseGradebook.setActivityCategory;
  const args = {
    taskId: f.quizId,
    category: "assignment" as const,
    expectedUpdatedAt: now,
  };
  for (const subject of ["ana", "outsider"]) {
    await expect(
      f.t.withIdentity({ subject }).mutation(update, args),
    ).rejects.toThrow("PERMISSION_DENIED");
  }
  for (const taskId of [
    await addTask(f, { grading: undefined, gradingCategory: undefined }),
    await addTask(f, { isDraft: true }),
  ]) {
    await expect(
      f.teacher.mutation(update, { ...args, taskId }),
    ).rejects.toThrow("INVALID_GRADEBOOK_REQUEST");
  }
  await f.t.run(({ db }) =>
    db.patch("courseTasks", f.quizId, { gradingCategory: undefined }),
  );
  await f.teacher.mutation(update, args);
  const quiz = await f.t.run(({ db }) => db.get("courseTasks", f.quizId));
  expect(quiz).toMatchObject({ kind: "quiz", gradingCategory: "assignment" });
  await f.t.run(({ db }) => db.patch("classes", f.classId, { endDate: 1 }));
  await expect(
    f.teacher.mutation(update, {
      ...args,
      expectedUpdatedAt: quiz!.updatedAt,
      category: "quiz",
    }),
  ).rejects.toThrow("COURSE_CLOSED");
  const report = await f.teacher.query(api.courseGradebook.get, f.args);
  expect(report.activities.find((a) => a.id === f.quizId)).not.toHaveProperty(
    "categoryVersion",
  );
});

test("legacy categories are previewed and applied in reviewed batches without touching grades", async () => {
  const f = await setup(false);
  const migrate = internal.migration.backfillGradebookCategories;
  const args = { classId: f.classId };
  await f.t.run(async ({ db }) => {
    for (const id of [f.assignmentId, f.quizId, f.secondId, f.legacyId]) {
      await db.patch("courseTasks", id, { gradingCategory: undefined });
    }
    await db.patch("courseTasks", f.legacyId, { grading: undefined });
    await db.patch("courseTasks", f.secondId, { isDraft: true });
  });
  await addTask(f, {
    academicPeriodGroup: undefined,
    gradingCategory: undefined,
  });
  await setGrade(f, f.assignmentId, { draft: 0, published: 15 });
  const read = () =>
    f.t.run(async ({ db }) => ({
      tasks: await db.query("courseTasks").collect(),
      grades: await db.query("courseTaskGrades").collect(),
    }));
  const before = await read();
  const preview = await f.t.mutation(migrate, args);
  expect(await read()).toEqual(before);
  expect(preview).toHaveLength(2);
  expect(preview).toContainEqual({
    taskId: f.assignmentId,
    updatedAt: now,
    category: "assignment",
    hasGrades: true,
  });
  expect(preview).toContainEqual({
    taskId: f.quizId,
    updatedAt: now,
    category: "quiz",
    hasGrades: false,
  });
  for (const graded of [false, true]) {
    const approved = preview.filter((t) => t.hasGrades === graded);
    expect(await f.t.mutation(migrate, { ...args, approved })).toEqual(
      approved,
    );
    expect(await f.t.mutation(migrate, { ...args, approved })).toEqual([]);
  }
  const after = await read();
  expect(after.grades).toEqual(before.grades);
  for (const task of before.tasks) {
    const candidate = preview.find((row) => row.taskId === task._id);
    const current = after.tasks.find((row) => row._id === task._id);
    expect(current).toEqual(
      candidate
        ? {
            ...task,
            gradingCategory: candidate.category,
            updatedAt: expect.any(Number),
          }
        : task,
    );
  }
});

test("a new grade requires a fresh migration preview, and teacher selections win", async () => {
  const f = await setup(false);
  const migrate = internal.migration.backfillGradebookCategories;
  const args = { classId: f.classId };
  await f.t.run(({ db }) =>
    db.patch("courseTasks", f.assignmentId, { gradingCategory: undefined }),
  );
  const approved = await f.t.mutation(migrate, args);
  await setGrade(f, f.assignmentId, { draft: 13 });
  await expect(f.t.mutation(migrate, { ...args, approved })).rejects.toThrow(
    "GRADING_CATEGORY_CHANGED",
  );
  await f.teacher.mutation(api.courseGradebook.setActivityCategory, {
    taskId: f.assignmentId,
    category: "quiz",
    expectedUpdatedAt: now,
  });
  expect(await f.t.mutation(migrate, { ...args, approved })).toEqual([]);
  expect(
    await f.t.run(({ db }) => db.get("courseTasks", f.assignmentId)),
  ).toMatchObject({ gradingCategory: "quiz" });
});

test("manual columns join the selected group, reuse normalization and keep zero distinct from pending", async () => {
  const f = await setup();
  const columnId = await f.teacher.mutation(
    api.courseGradebookColumns.create,
    manualDefinition(f),
  );
  expect(
    await f.teacher.mutation(
      api.courseGradebookColumns.create,
      manualDefinition(f),
    ),
  ).toBe(columnId);
  await f.teacher.mutation(api.courseGradebookColumns.saveGrade, {
    columnId,
    studentId: f.students[0],
    points: 0,
    comment: "Private comment",
    expectedVersion: 0,
    expectedColumnVersion: 0,
    operationId: "manual-zero",
  });
  await setGrade(f, f.assignmentId, { published: 20 });
  await setGrade(f, f.quizId, { published: 5 });
  const report = await f.teacher.query(api.courseGradebook.get, f.args);
  expect(report.activities.find((a) => a.id === columnId)).toMatchObject({
    manual: true,
    maxPoints: 20,
    grading,
  });
  expect(report.rows[0].scores[columnId]).toMatchObject({
    points: 0,
    version: 1,
    comment: "Private comment",
  });
  expect(report.rows[1].scores[columnId]).toMatchObject({
    points: null,
    version: 0,
    assigned: true,
  });
  expect(report.rows[0].total).toEqual({
    percentage: 50,
    grade: 2.5,
    provisional: false,
  });
  const anotherGroup = await f.teacher.query(api.courseGradebook.get, {
    ...f.args,
    groupId: "second",
  });
  expect(anotherGroup.activities.some((a) => a.id === columnId)).toBe(false);
  await f.teacher.mutation(api.courseGradebookColumns.saveGrade, {
    columnId,
    studentId: f.students[0],
    points: null,
    comment: "",
    expectedVersion: 1,
    expectedColumnVersion: 0,
    operationId: "clear-zero",
  });
  expect(
    (await f.teacher.query(api.courseGradebook.get, f.args)).rows[0].scores[
      columnId
    ],
  ).toMatchObject({ points: null, version: 2 });
});

test("manual columns do not create tasks, recipients, notifications or student access", async () => {
  const f = await setup();
  const columnId = await f.teacher.mutation(api.courseGradebookColumns.create, {
    ...manualDefinition(f),
    category: "quiz",
  });
  await f.teacher.mutation(api.courseGradebookColumns.saveGrade, {
    columnId,
    studentId: f.students[0],
    points: 8,
    comment: "No quiz attempt needed",
    expectedVersion: 0,
    expectedColumnVersion: 0,
    operationId: "manual-quiz-category",
  });
  const matrix = await f.teacher.query(api.courseGradebook.get, f.args);
  expect(
    matrix.activities.find((entry) => entry.id === columnId),
  ).toMatchObject({ manual: true, quiz: false, category: "quiz" });
  for (const client of [
    f.t.withIdentity({ subject: "ana" }),
    f.t.withIdentity({ subject: "outsider" }),
  ]) {
    await expect(
      client.query(api.courseGradebookColumns.get, { columnId }),
    ).rejects.toThrow("PERMISSION_DENIED");
    await expect(
      client.mutation(api.courseGradebookColumns.create, {
        ...manualDefinition(f),
        operationId: "unauthorized",
      }),
    ).rejects.toThrow("PERMISSION_DENIED");
    await expect(
      client.mutation(api.courseGradebookColumns.saveGrade, {
        columnId,
        studentId: f.students[0],
        points: 10,
        comment: "",
        expectedVersion: 0,
        expectedColumnVersion: 0,
        operationId: "unauthorized",
      }),
    ).rejects.toThrow("PERMISSION_DENIED");
    await expect(
      client.mutation(api.courseGradebookColumns.remove, {
        columnId,
        expectedVersion: 0,
      }),
    ).rejects.toThrow("PERMISSION_DENIED");
  }
  const counts = await f.t.run(async ({ db }) => ({
    tasks: (await db.query("courseTasks").take(10)).length,
    notifications: await db.query("systemNotifications").first(),
  }));
  expect(counts).toEqual({ tasks: 4, notifications: null });
});

test("manual cells reject stale writes, bad points, unassigned students and operation reuse", async () => {
  const f = await setup();
  const columnId = await f.teacher.mutation(
    api.courseGradebookColumns.create,
    manualDefinition(f),
  );
  const args = {
    columnId,
    studentId: f.students[0],
    points: 12,
    comment: "Original",
    expectedVersion: 0,
    expectedColumnVersion: 0,
    operationId: "save-1",
  };
  expect(
    await f.teacher.mutation(api.courseGradebookColumns.saveGrade, args),
  ).toBe(1);
  expect(
    await f.teacher.mutation(api.courseGradebookColumns.saveGrade, args),
  ).toBe(1);
  await expect(
    f.teacher.mutation(api.courseGradebookColumns.saveGrade, {
      ...args,
      points: 13,
    }),
  ).rejects.toThrow("INVALID_GRADEBOOK_REQUEST");
  await expect(
    f.teacher.mutation(api.courseGradebookColumns.saveGrade, {
      ...args,
      operationId: "stale",
    }),
  ).rejects.toThrow("GRADEBOOK_CHANGED");
  for (const points of [-1, 21, 1.234, NaN, Infinity])
    await expect(
      f.teacher.mutation(api.courseGradebookColumns.saveGrade, {
        ...args,
        expectedVersion: 1,
        points,
        operationId: "invalid",
      }),
    ).rejects.toThrow("INVALID_TASK_GRADE");
  await expect(
    f.teacher.mutation(api.courseGradebookColumns.saveGrade, {
      ...args,
      studentId: f.outsiderId,
    }),
  ).rejects.toThrow("INVALID_STUDENT");
  await expect(
    f.teacher.mutation(api.courseGradebookColumns.saveGrade, {
      ...args,
      comment: "x".repeat(2001),
      expectedVersion: 1,
      operationId: "long",
    }),
  ).rejects.toThrow("INVALID_TASK_GRADE");
  expect(
    (await f.teacher.query(api.courseGradebook.get, f.args)).rows[0].scores[
      columnId
    ].points,
  ).toBe(12);
});

test("manual columns support custom categories and protect effective configuration references", async () => {
  const f = await setup();
  await grantAdmin(f);
  const weights = [
    { category: "assignment", weightBps: 4000 },
    { category: "quiz", weightBps: 4000 },
    {
      category: "custom:participation",
      name: "Participation",
      weightBps: 2000,
    },
  ];
  await f.teacher.mutation(api.academicSettings.updateGradingWeights, {
    schoolId: f.schoolId,
    weights,
    expectedVersion: 0,
    replaceCategories: true,
  });
  const columnId = await f.teacher.mutation(api.courseGradebookColumns.create, {
    ...manualDefinition(f),
    category: "custom:participation",
  });
  const report = await f.teacher.query(api.courseGradebook.get, f.args);
  expect(report.activities.find((a) => a.id === columnId)).toMatchObject({
    categoryName: "Participation",
  });
  await expect(
    f.teacher.mutation(api.academicSettings.updateGradingWeights, {
      schoolId: f.schoolId,
      weights: [
        { category: "assignment", weightBps: 4000 },
        { category: "quiz", weightBps: 6000 },
      ],
      expectedVersion: 1,
      replaceCategories: true,
    }),
  ).rejects.toThrow("GRADING_CATEGORY_IN_USE");
  await f.t.run(({ db }) =>
    db.patch("classes", f.classId, {
      gradingWeights: weights,
      gradingWeightsVersion: 1,
    }),
  );
  await f.teacher.mutation(api.academicSettings.updateGradingWeights, {
    schoolId: f.schoolId,
    weights: [
      { category: "assignment", weightBps: 4000 },
      { category: "quiz", weightBps: 6000 },
    ],
    expectedVersion: 1,
    replaceCategories: true,
  });
  await expect(
    f.teacher.mutation(api.classes.update, {
      classId: f.classId,
      gradingWeights: null,
      expectedGradingWeightsVersion: 1,
    }),
  ).rejects.toThrow("GRADING_CATEGORY_IN_USE");
  await expect(
    f.teacher.mutation(api.classes.update, {
      classId: f.classId,
      gradingWeights: [
        { category: "assignment", weightBps: 4000 },
        { category: "quiz", weightBps: 6000 },
      ],
      expectedGradingWeightsVersion: 1,
      replaceCategories: true,
    }),
  ).rejects.toThrow("GRADING_CATEGORY_IN_USE");
});

test("activities use the course's own categories, and a category in use cannot be removed", async () => {
  const f = await setup();
  await grantAdmin(f);
  const platform = [
    { category: "assignment", weightBps: 4000 },
    { category: "quiz", weightBps: 6000 },
  ];
  const weights = [
    platform[0],
    { category: "quiz", weightBps: 3000 },
    { category: "custom:test", name: "Test", weightBps: 3000 },
  ];
  const setInstitution = (next: typeof weights, expectedVersion: number) =>
    f.teacher.mutation(api.academicSettings.updateGradingWeights, {
      schoolId: f.schoolId,
      weights: next,
      expectedVersion,
      replaceCategories: true,
    });
  await setInstitution(weights, 0);
  const classify = (category: string) =>
    f.teacher.mutation(api.courseGradebook.setActivityCategory, {
      taskId: f.quizId,
      category,
      expectedUpdatedAt: now,
    });
  await expect(classify("custom:removed")).rejects.toThrow(
    "GRADING_CATEGORY_CHANGED",
  );
  await classify("custom:test");
  const report = await f.teacher.query(api.courseGradebook.get, f.args);
  expect(report.activities.find((a) => a.id === f.quizId)).toMatchObject({
    category: "custom:test",
    categoryName: "Test",
    quiz: true,
  });

  await expect(setInstitution(platform, 1)).rejects.toThrow(
    "GRADING_CATEGORY_IN_USE",
  );
  await f.t.run(({ db }) =>
    db.patch("classes", f.classId, {
      gradingWeights: weights,
      gradingWeightsVersion: 1,
    }),
  );
  await setInstitution(platform, 1);
  for (const gradingWeights of [null, platform])
    await expect(
      f.teacher.mutation(api.classes.update, {
        classId: f.classId,
        gradingWeights,
        expectedGradingWeightsVersion: 1,
        replaceCategories: true,
      }),
    ).rejects.toThrow("GRADING_CATEGORY_IN_USE");
});

test("manual column edits lock academic meaning after the first record and preserve course grades", async () => {
  const f = await setup();
  await grantAdmin(f);
  const columnId = await f.teacher.mutation(
    api.courseGradebookColumns.create,
    manualDefinition(f),
  );
  const values = {
    title: "Participation",
    category: "assignment",
    maxPoints: 20,
    academicPeriodGroup: { periodId: f.periodId, groupId: "first", version: 0 },
    expectedGrading: grading,
  };
  await f.teacher.mutation(api.courseGradebookColumns.update, {
    ...values,
    columnId,
    expectedVersion: 0,
    title: "Renamed",
  });
  await expect(
    f.teacher.mutation(api.courseGradebookColumns.saveGrade, {
      columnId,
      studentId: f.students[0],
      points: 10,
      comment: "",
      expectedVersion: 0,
      expectedColumnVersion: 0,
      operationId: "old-column",
    }),
  ).rejects.toThrow("GRADEBOOK_CHANGED");
  await f.teacher.mutation(api.courseGradebookColumns.saveGrade, {
    columnId,
    studentId: f.students[0],
    points: 10,
    comment: "",
    expectedVersion: 0,
    expectedColumnVersion: 1,
    operationId: "valid",
  });
  await expect(
    f.teacher.mutation(api.courseGradebookColumns.update, {
      ...values,
      columnId,
      expectedVersion: 1,
      maxPoints: 10,
      expectedGrading: { ...grading, maxPoints: 10 },
    }),
  ).rejects.toThrow("GRADEBOOK_COLUMN_LOCKED");
  await expect(
    f.teacher.mutation(api.courseGradebookColumns.remove, {
      columnId,
      expectedVersion: 1,
    }),
  ).rejects.toThrow("GRADEBOOK_COLUMN_LOCKED");
  await expect(
    f.teacher.mutation(api.classes.remove, { id: f.classId }),
  ).rejects.toThrow("COURSE_HAS_GRADES");
  await f.teacher.mutation(api.courseGradebookColumns.update, {
    ...values,
    columnId,
    expectedVersion: 1,
    title: "Name remains editable",
  });
  expect(
    (await f.teacher.query(api.courseGradebookColumns.get, { columnId }))!
      .locked,
  ).toBe(true);
});

test("a period group referenced only by a manual column cannot be removed", async () => {
  const f = await setup();
  await grantAdmin(f);
  await f.t.run(({ db }) => db.delete("courseTasks", f.secondId));
  await f.teacher.mutation(api.courseGradebookColumns.create, {
    ...manualDefinition(f),
    academicPeriodGroup: {
      periodId: f.periodId,
      groupId: "second",
      version: 0,
    },
  });
  await expect(
    f.teacher.mutation(api.academicSettings.updatePeriod, {
      id: f.periodId,
      name: "2027",
      startDate: "2027-01-01",
      endDate: "2027-01-10",
      groups: [groups[0], { ...groups[1], id: "replacement" }],
      expectedGroupsVersion: 0,
    }),
  ).rejects.toThrow("ACADEMIC_PERIOD_GROUP_IN_USE");
});

test("manual creation checks names, categories, group versions, scale and the combined column limit", async () => {
  const f = await setup();
  await expect(
    f.teacher.mutation(api.courseGradebookColumns.create, {
      ...manualDefinition(f),
      title: " ",
    }),
  ).rejects.toThrow("INVALID_GRADEBOOK_TITLE");
  await expect(
    f.teacher.mutation(api.courseGradebookColumns.create, {
      ...manualDefinition(f),
      category: "custom:missing",
    }),
  ).rejects.toThrow("GRADEBOOK_CATEGORY_CHANGED");
  await expect(
    f.teacher.mutation(api.courseGradebookColumns.create, {
      ...manualDefinition(f),
      academicPeriodGroup: {
        periodId: f.periodId,
        groupId: "first",
        version: 10,
      },
    }),
  ).rejects.toThrow("ACADEMIC_PERIOD_GROUPS_CHANGED");
  await expect(
    f.teacher.mutation(api.courseGradebookColumns.create, {
      ...manualDefinition(f),
      expectedGrading: { ...grading, scaleMax: 100 },
    }),
  ).rejects.toThrow("TASK_GRADING_CHANGED");
  await f.t.run(async ({ db }) => {
    for (let i = 0; i < MAX_GRADEBOOK_ACTIVITIES - 2; i++)
      await db.insert("courseGradebookColumns", {
        classId: f.classId,
        schoolId: f.schoolId,
        title: `Manual ${i}`,
        category: "assignment",
        grading,
        academicPeriodGroup: { periodId: f.periodId, groupId: "first" },
        version: 0,
        operationId: `limit-${i}`,
        createdBy: f.teacherId,
        createdAt: now,
      });
  });
  await expect(
    f.teacher.mutation(api.courseGradebookColumns.create, manualDefinition(f)),
  ).rejects.toThrow("GRADEBOOK_COLUMN_LIMIT");
  const report = await f.teacher.query(api.courseGradebook.get, f.args);
  expect(report.tooManyActivities).toBe(false);
  expect(report.activities.length * report.rows.length).toBeLessThanOrEqual(
    GRADEBOOK_CELL_BUDGET,
  );
});

test("periods without groups support manual notes and empty columns can be removed", async () => {
  const f = await setup(false);
  const columnId = await f.teacher.mutation(api.courseGradebookColumns.create, {
    ...manualDefinition(f),
    academicPeriodGroup: undefined,
  });
  expect(
    (await f.teacher.query(api.courseGradebook.get, f.args)).activities.some(
      (a) => a.id === columnId,
    ),
  ).toBe(true);
  await f.teacher.mutation(api.courseGradebookColumns.remove, {
    columnId,
    expectedVersion: 0,
  });
  expect(
    await f.teacher.query(api.courseGradebookColumns.get, { columnId }),
  ).toBeNull();
});

test("course cleanup removes empty manual columns only after the course is deleted", async () => {
  const f = await setup(false);
  const columnId = await f.teacher.mutation(api.courseGradebookColumns.create, {
    ...manualDefinition(f),
    academicPeriodGroup: undefined,
  });
  await f.t.mutation(internal.courseGradebookColumns.removeByClass, {
    classId: f.classId,
  });
  expect(
    await f.t.run(({ db }) => db.get("courseGradebookColumns", columnId)),
  ).not.toBeNull();
  await f.t.run(({ db }) => db.delete("classes", f.classId));
  await f.t.mutation(internal.courseGradebookColumns.removeByClass, {
    classId: f.classId,
  });
  expect(
    await f.t.run(({ db }) => db.get("courseGradebookColumns", columnId)),
  ).toBeNull();
});

test("enabling groups preserves existing whole-period manual grades in the ungrouped view", async () => {
  const f = await setup(false);
  await grantAdmin(f);
  await f.t.run(async ({ db }) => {
    for (const id of [f.assignmentId, f.quizId, f.secondId, f.legacyId])
      await db.delete("courseTasks", id);
  });
  const columnId = await f.teacher.mutation(api.courseGradebookColumns.create, {
    ...manualDefinition(f),
    academicPeriodGroup: undefined,
  });
  await f.teacher.mutation(api.courseGradebookColumns.saveGrade, {
    columnId,
    studentId: f.students[0],
    points: 8,
    comment: "",
    expectedVersion: 0,
    expectedColumnVersion: 0,
    operationId: "before-grouping",
  });
  await f.teacher.mutation(api.academicSettings.updatePeriod, {
    id: f.periodId,
    name: "2027",
    startDate: "2027-01-01",
    endDate: "2027-01-10",
    groups,
    expectedGroupsVersion: 0,
  });
  const report = await f.teacher.query(api.courseGradebook.get, {
    ...f.args,
    groupId: null,
  });
  expect(report.ungroupedAvailable).toBe(true);
  expect(report.activities.map((a) => a.id)).toEqual([columnId]);
  expect(report.rows[0].scores[columnId].points).toBe(8);
  expect(
    (
      await f.teacher.query(api.courseGradebook.get, {
        ...f.args,
        groupId: "first",
      })
    ).activities,
  ).toEqual([]);
});

test("publication calculations use resolved course inheritance and the actual academic period weights", async () => {
  const f = await setup();
  await grantAdmin(f);
  const contributions = [
    { category: "assignment", points: 9, maxPoints: 10, assigned: true },
    { category: "quiz", points: 2, maxPoints: 10, assigned: true },
  ];
  const inherited = await f.teacher.query(
    api.academicSettings.getGradingWeightsForCourse,
    { classId: f.classId },
  );
  const institutional = getGradebookPublicationReadiness(
    contributions,
    inherited.weights,
    policy,
  );
  expect(inherited.overridden).toBe(false);
  expect(institutional.canPublish).toBe(true);
  expect(institutional.total.grade).toBe(2.4);

  await f.teacher.mutation(api.classes.update, {
    classId: f.classId,
    gradingWeights: [
      { category: "assignment", weightBps: 8000 },
      { category: "quiz", weightBps: 2000 },
    ],
    expectedGradingWeightsVersion: 0,
    replaceCategories: true,
  });
  const personalized = await f.teacher.query(
    api.academicSettings.getGradingWeightsForCourse,
    { classId: f.classId },
  );
  const own = getGradebookPublicationReadiness(
    contributions,
    personalized.weights,
    policy,
  );
  expect(personalized.overridden).toBe(true);
  expect(own.canPublish).toBe(true);
  expect(own.total.grade).toBe(3.8);

  await f.teacher.mutation(api.academicSettings.updatePeriod, {
    id: f.periodId,
    name: "2027",
    startDate: "2027-01-01",
    endDate: "2027-01-10",
    groups: groups.map((group, index) => ({
      ...group,
      weightBps: index === 0 ? 3500 : 6500,
    })),
    expectedGroupsVersion: 0,
  });
  const resolved = await f.teacher.query(
    api.academicSettings.getGradingForCourse,
    { classId: f.classId },
  );
  expect(
    calculatePeriodGradebookTotal(
      resolved.periodGroups!.groups,
      [
        {
          groupId: "first",
          grade: institutional.total.grade!,
          scaleMax: policy.scaleMax,
        },
        {
          groupId: "second",
          grade: own.total.grade!,
          scaleMax: policy.scaleMax,
        },
      ],
      resolved,
    ),
  ).toEqual({ total: { percentage: 66.2, grade: 3.31 }, missingGroupIds: [] });
});
