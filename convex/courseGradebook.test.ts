import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import type { Doc, Id } from "./_generated/dataModel";
import { api } from "./_generated/api";
import schema from "./schema";
import { modules } from "./test.setup";
import { ensureCourseTaskRecipient } from "./model/courseTaskRecipients";
import {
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
          : { ...result, points: published, comment: "Published feedback" },
      draft:
        draft === undefined
          ? undefined
          : { ...result, points: draft, comment: "Private feedback" },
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
      expect.objectContaining({ id: f.assignmentId, quiz: false }),
      expect.objectContaining({ id: f.quizId, quiz: true }),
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

test("published zeros count and private drafts never replace published scores or comments", async () => {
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
    points: 20,
    comment: "Published feedback",
    hasDraft: true,
    needsReview: true,
  });
  expect(row.scores[f.quizId].points).toBe(0);
  expect(JSON.stringify(report)).not.toContain("Private feedback");
  expect(row.total).toEqual({ percentage: 40, grade: 2, provisional: false });
});

test("a draft-only grade stays pending and does not become a zero in the total", async () => {
  const f = await setup();
  await setGrade(f, f.assignmentId, { draft: 0 });
  const report = await f.teacher.query(api.courseGradebook.get, f.args);
  expect(report.rows[0].scores[f.assignmentId]).toMatchObject({
    assigned: true,
    points: null,
    hasDraft: true,
  });
  expect(report.rows[0].total).toMatchObject({
    percentage: null,
    reason: "empty",
  });
  await setGrade(f, f.quizId, { published: 5 });
  const updated = await f.teacher.query(api.courseGradebook.get, f.args);
  expect(updated.rows[0].total).toEqual({
    percentage: 50,
    grade: 2.5,
    provisional: true,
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

test("institutional-scale scores preserve their ratio when the current reporting scale changes", async () => {
  const f = await setup();
  await setGrade(f, f.assignmentId, {
    published: 2.5,
    institutionalScale: true,
  });
  await f.t.run(({ db }) =>
    db.patch("schools", f.schoolId, {
      gradingPolicy: { ...policy, scaleMax: 7 },
    }),
  );
  const report = await f.teacher.query(api.courseGradebook.get, f.args);
  expect(
    report.activities.find(({ id }) => id === f.assignmentId)?.maxPoints,
  ).toBe(20);
  expect(report.rows[0].scores[f.assignmentId].points).toBe(10);
  expect(report.rows[0].total).toEqual({
    percentage: 50,
    grade: 3.5,
    provisional: true,
  });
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
