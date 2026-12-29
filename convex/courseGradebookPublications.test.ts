import { convexTest } from "convex-test";
import type { FunctionReturnType, FunctionArgs } from "convex/server";
import { beforeEach, afterEach, expect, test, vi } from "vitest";
import { Triggers } from "convex-helpers/server/triggers";
import type { DataModel } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { GradingCategory } from "../lib/grading-weights";
import {
  completeGradebookReport,
  gradebookReadiness,
} from "../lib/gradebook-report";
import { modules } from "./test.setup";
import { registerGradebookPublicationTriggers } from "./model/gradebookPublicationTriggers";

const grading = { maxPoints: 20, scaleMax: 5, decimalPlaces: 2 };
const policy = { scaleMax: 5, decimalPlaces: 2, defaultMaxPoints: 20 };
const groups = [
  { id: "first", name: "First", endDate: "2030-03-31", weightBps: 3500 },
  { id: "second", name: "Second", endDate: "2030-06-30", weightBps: 6500 },
];
const publicationTriggers = new Triggers<DataModel>();
registerGradebookPublicationTriggers(publicationTriggers);
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function setup({
  students = 3,
  columns = 2,
  grouped = true,
  migrated = true,
} = {}) {
  const t = convexTest({ schema, modules, transactionLimits: true });
  const ids = await t.run(async ({ db }) => {
    const user = (name: string) =>
      db.insert("users", {
        clerkId: name,
        firstName: name,
        lastName: "Test",
        fullName: name,
        isActive: true,
        createdAt: 1,
      });
    const teacherId = await user("teacher");
    const outsiderId = await user("outsider");
    const studentIds = [];
    for (let index = 0; index < students; index++)
      studentIds.push(await user(`student-${index}`));
    const schoolId = await db.insert("schools", {
      name: "School",
      slug: "school",
      timeZone: "America/Bogota",
      gradingPolicy: policy,
      gradingWeights: [{ category: "assignment", weightBps: 10000 }],
      isActive: true,
      createdAt: 1,
      createdBy: teacherId,
    });
    const curriculumId = await db.insert("curriculums", {
      schoolId,
      title: "Math",
      isActive: true,
      createdAt: 1,
      createdBy: teacherId,
    });
    const periodId = await db.insert("academicPeriods", {
      schoolId,
      name: "2030",
      startDate: "2030-01-01",
      endDate: "2030-06-30",
      groups: grouped ? groups : undefined,
      groupsVersion: 0,
      createdAt: 1,
      createdBy: teacherId,
    });
    const classId = await db.insert("classes", {
      schoolId,
      curriculumId,
      academicPeriodId: periodId,
      academicYear: "2030",
      name: "Math",
      teacherId,
      isActive: true,
      endDate: Date.UTC(2030, 6, 1),
      enrollmentsMigratedAt: migrated ? 1 : undefined,
      students: migrated ? undefined : studentIds,
      createdAt: 1,
      createdBy: teacherId,
    });
    for (const studentId of migrated ? studentIds : [])
      await db.insert("classEnrollments", {
        classId,
        studentId,
        enrolledAt: 1,
        enrolledBy: teacherId,
      });
    const columnIds = [];
    for (let index = 0; index < columns; index++) {
      const columnId = await db.insert("courseGradebookColumns", {
        classId,
        schoolId,
        title: `Column ${index}`,
        category: "assignment",
        grading,
        academicPeriodGroup: grouped
          ? { periodId, groupId: "first" }
          : undefined,
        version: 0,
        operationId: `column-${index}`,
        createdAt: 1,
        createdBy: teacherId,
      });
      columnIds.push(columnId);
      for (const studentId of studentIds)
        await db.insert("courseGradebookGrades", {
          classId,
          columnId,
          studentId,
          points: 20,
          version: 1,
          operationId: "initial",
          updatedAt: 1,
          updatedBy: teacherId,
        });
    }
    return {
      teacherId,
      outsiderId,
      studentIds,
      schoolId,
      periodId,
      classId,
      columnIds,
    };
  });
  return {
    t,
    ...ids,
    teacher: t.withIdentity({ subject: "teacher" }),
    args: { classId: ids.classId, groupId: grouped ? "first" : null },
  };
}
type Fixture = Awaited<ReturnType<typeof setup>>;
async function readReadiness(
  f: Fixture,
  args: FunctionArgs<typeof api.courseGradebookPublications.getReadiness>,
) {
  const report = await f.teacher.query(
    api.courseGradebookPublications.getReadiness,
    args,
  );
  const batches = await Promise.all(
    report.cellBatches.map((cells) =>
      f.teacher.query(api.courseGradebook.getCells, {
        classId: f.classId,
        cells,
      }),
    ),
  );
  return gradebookReadiness(completeGradebookReport(report, batches));
}
async function prepare(f: Fixture, operationId = "prepare") {
  const id = await f.teacher.mutation(api.courseGradebookPublications.prepare, {
    ...f.args,
    operationId,
  });
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
  return id;
}
async function state(f: Fixture) {
  return f.teacher.query(api.courseGradebookPublications.getState, f.args);
}
async function rows(
  f: Fixture,
  publicationId: Awaited<ReturnType<typeof prepare>>,
) {
  return f.teacher.query(api.courseGradebookPublications.getResults, {
    publicationId,
    paginationOpts: { cursor: null, numItems: 25 },
  });
}
async function change(
  f: Fixture,
  edit: (ctx: MutationCtx) => Promise<unknown>,
) {
  await f.t.run((ctx) => edit(publicationTriggers.wrapDB(ctx)));
}

async function addTask(
  f: Fixture,
  {
    quiz = false,
    closed = true,
    incomplete = false,
    stale = false,
    automatic = false,
    questions = 1,
    text = "Explain",
  } = {},
) {
  return f.t.run(async ({ db }) => {
    const taskGrading = { ...grading, maxPoints: quiz ? questions * 10 : 20 };
    const taskId = await db.insert("courseTasks", {
      classId: f.classId,
      title: quiz ? "Quiz" : "Assignment",
      kind: quiz ? "quiz" : "files",
      createdBy: f.teacherId,
      releasedAt: 1,
      dueAt: 1000,
      updatedAt: 1,
      allowLateSubmissions: false,
      grading: taskGrading,
      gradingCategory: "assignment",
      academicPeriodGroup: f.args.groupId
        ? { periodId: f.periodId, groupId: f.args.groupId }
        : undefined,
      ...(quiz
        ? { quiz: { durationMinutes: 30, closedAt: closed ? 1000 : undefined } }
        : {}),
    });
    const questionIds = [];
    if (quiz)
      for (let index = 0; index < questions; index++) {
        questionIds.push(
          await db.insert(
            "courseQuizQuestions",
            automatic
              ? {
                  taskId,
                  kind: "single_choice",
                  order: index,
                  prompt: text,
                  maxPoints: 10,
                  options: [
                    { id: "yes", label: "Yes" },
                    { id: "no", label: "No" },
                  ],
                  correctOptionId: "yes",
                }
              : {
                  taskId,
                  kind: "text",
                  order: index,
                  prompt: text,
                  maxPoints: 10,
                },
          ),
        );
      }
    const recipientIds = [];
    const gradeIds = [];
    for (const studentId of f.studentIds) {
      const recipientId = await db.insert("courseTaskRecipients", {
        taskId,
        studentId,
        classId: f.classId,
        assignedAt: 1,
        releasedAt: 1,
        submittedAt: 500,
        submissionRevision: stale ? 2 : 1,
        ...(quiz ? { quizAttempt: { startedAt: 1, timeLimitAt: 1000 } } : {}),
      });
      recipientIds.push(recipientId);
      for (const questionId of questionIds)
        await db.insert("courseQuizAnswers", {
          taskId,
          recipientId,
          questionId,
          answer: automatic
            ? { kind: "single_choice", optionId: "yes" }
            : { kind: "text", text },
          version: 1,
          updatedAt: 1,
        });
      const quizScores = questionIds.map((questionId, index) => ({
        questionId,
        points:
          incomplete && index === questions - 1 ? null : automatic ? 10 : 8,
      }));
      const base = { submissionRevision: 1, updatedAt: 1 };
      const draft = {
        ...base,
        authorId: f.teacherId,
        points: quiz ? (questions - (incomplete ? 1 : 0)) * 8 : 14,
        comment: "Latest review",
        ...(quiz ? { quizScores } : {}),
      };
      gradeIds.push(
        await db.insert("courseTaskGrades", {
          classId: f.classId,
          taskId,
          studentId,
          recipientId,
          version: 1,
          draft: automatic ? undefined : draft,
          published: automatic
            ? {
                ...base,
                source: "automatic",
                points: questions * 10,
                quizScores: quizScores.map((score) => ({
                  ...score,
                  points: score.points ?? 0,
                })),
              }
            : quiz
              ? undefined
              : {
                  ...base,
                  authorId: f.teacherId,
                  points: 4,
                  comment: "Earlier publication",
                },
          lastOperationId: "review",
          lastOperationKind: automatic ? "publish" : "draft",
          lastOperationBy: automatic ? null : f.teacherId,
        }),
      );
    }
    return { taskId, questionIds, recipientIds, gradeIds };
  });
}

test.each([true, false])(
  "unassigned quiz redistributes only its student's weight and a missed quiz zero stays private until publication (grouped=%s)",
  async (grouped) => {
    const f = await setup({ students: 2, columns: 1, grouped });
    const { taskId } = await addTask({ ...f, studentIds: [] }, { quiz: true });
    const [studentId] = f.studentIds;
    const preview = () =>
      readReadiness(f, { ...f.args, studentIds: f.studentIds });
    await f.t.run(async ({ db }) => {
      await db.patch("schools", f.schoolId, {
        gradingWeights: [
          { category: "assignment", weightBps: 6000 },
          { category: "quiz", weightBps: 4000 },
        ],
      });
      await db.patch("courseTasks", taskId, {
        gradingCategory: "quiz",
        releasedAt: undefined,
      });
    });
    expect((await preview()).map((r) => r.canPublish)).toEqual([false, false]);
    await f.t.run(async ({ db }) => {
      await db.patch("courseTasks", taskId, { releasedAt: 1 });
      await db.insert("courseTaskRecipients", {
        taskId,
        studentId,
        classId: f.classId,
        releasedAt: 1,
        assignedAt: 1,
        submissionRevision: 0,
      });
    });
    expect((await preview()).map((r) => r.canPublish)).toEqual([false, true]);
    const student = f.t.withIdentity({ subject: "student-0" });
    const read = () => student.query(api.courseTaskGrades.get, { taskId });
    vi.setSystemTime(Date.UTC(2030, 6, 2));
    await f.teacher.mutation(api.courseTaskGrades.saveMissedQuizZero, {
      taskId,
      studentId,
      expectedVersion: 0,
      expectedGrading: { ...grading, maxPoints: 10 },
      expectedSubmissionRevision: 0,
      operationId: "absence",
    });
    expect(await read()).toMatchObject({ published: null, draft: null });
    expect((await preview()).map((r) => r.canPublish)).toEqual([true, true]);
    const publicationId = await prepare(f);
    expect(
      (await rows(f, publicationId)).page.map((row) => row.total.grade).sort(),
    ).toEqual([3, 5]);
    await f.teacher.mutation(api.courseGradebookPublications.publish, {
      publicationId,
    });
    const report = await f.teacher.query(api.courseGradebook.get, {
      ...f.args,
      studentIds: f.studentIds,
      pageIndex: 0,
      now: Date.now(),
    });
    expect(report.rows[0].scores[taskId]).toMatchObject({
      points: 0,
      hasDraft: false,
    });
    expect(await read()).toMatchObject({
      published: { points: 0, source: "no_attempt" },
    });
    const result = { grade: 3, scaleMax: 5, decimalPlaces: 2 };
    expect(
      await student.query(api.courseGradebookPublications.listMyGrades, {}),
    )
      // A school without cuts only has the course's final grade.
      .toEqual([
        grouped
          ? {
              classId: f.classId,
              cuts: [
                { name: "First", result },
                { name: "Second", result: null },
              ],
              final: null,
            }
          : { classId: f.classId, cuts: [], final: result },
      ]);
    expect(
      await f.t
        .withIdentity({ subject: "outsider" })
        .query(api.courseGradebookPublications.listMyGrades, {}),
    ).toEqual([]);
    expect(
      await student.query(api.courseGradebookPublications.getMyGrades, f.args),
    ).toMatchObject({ publication: { total: { grade: 3 } } });
  },
);

test("preparation is private and one confirmation publishes the whole group with frozen configuration", async () => {
  const f = await setup();
  const id = await prepare(f);
  const before = await state(f);
  expect(before.latest).toMatchObject({
    status: "ready",
    processedStudents: 3,
    blockedStudents: 0,
    groupId: "first",
    context: {
      policy,
      weights: [{ category: "assignment", weightBps: 10000 }],
      periodGroups: { groups },
    },
  });
  expect(before.published).toBeNull();
  expect((await rows(f, id)).page).toHaveLength(3);
  expect(
    await f.teacher.mutation(api.courseGradebookPublications.publish, {
      publicationId: id,
    }),
  ).toBe("published");
  expect((await state(f)).published).toMatchObject({
    _id: id,
    revision: 1,
    publishedBy: f.teacherId,
  });
  for (const row of (await rows(f, id)).page)
    expect(row).toMatchObject({
      complete: true,
      canPublish: true,
      total: { grade: 5, percentage: 100, provisional: false },
    });
  await change(f, (ctx) =>
    ctx.db.patch("schools", f.schoolId, {
      gradingPolicy: { ...policy, scaleMax: 100, defaultMaxPoints: 100 },
      gradingWeights: [{ category: "quiz", weightBps: 10000 }],
    }),
  );
  expect((await state(f)).published!.context.policy.scaleMax).toBe(5);
  expect((await rows(f, id)).page[0].total.grade).toBe(5);
});

test("prepare and publish retries are idempotent and another operation cannot reuse a review", async () => {
  const f = await setup();
  const id = await prepare(f);
  expect(
    await f.teacher.mutation(api.courseGradebookPublications.prepare, {
      ...f.args,
      operationId: "prepare",
    }),
  ).toBe(id);
  await expect(
    f.teacher.mutation(api.courseGradebookPublications.prepare, {
      ...f.args,
      operationId: "another",
    }),
  ).rejects.toThrow("GRADEBOOK_PUBLICATION_IN_PROGRESS");
  await expect(
    f.teacher.mutation(api.courseGradebookPublications.prepare, {
      ...f.args,
      groupId: "second",
      operationId: "prepare",
    }),
  ).rejects.toThrow("INVALID_GRADEBOOK_REQUEST");
  await f.teacher.mutation(api.courseGradebookPublications.publish, {
    publicationId: id,
  });
  await f.teacher.mutation(api.courseGradebookPublications.publish, {
    publicationId: id,
  });
  const next = await prepare(f, "next");
  await f.teacher.mutation(api.courseGradebookPublications.publish, {
    publicationId: next,
  });
  expect((await state(f)).published).toMatchObject({
    _id: next,
    revision: 2,
    previousPublicationId: id,
  });
  expect(
    await f.t.run(({ db }) =>
      db.query("courseGradebookPublications").collect(),
    ),
  ).toHaveLength(2);
});

test("students and unrelated teachers cannot inspect, prepare, cancel or publish another course", async () => {
  const f = await setup();
  const id = await prepare(f);
  for (const actor of [
    f.t,
    f.t.withIdentity({ subject: "student-0" }),
    f.t.withIdentity({ subject: "outsider" }),
  ]) {
    await expect(
      actor.query(api.courseGradebookPublications.getState, f.args),
    ).rejects.toThrow();
    await expect(
      actor.query(api.courseGradebookPublications.getResults, {
        publicationId: id,
        paginationOpts: { cursor: null, numItems: 25 },
      }),
    ).rejects.toThrow();
    await expect(
      actor.mutation(api.courseGradebookPublications.prepare, {
        ...f.args,
        operationId: "intruder",
      }),
    ).rejects.toThrow();
    await expect(
      actor.mutation(api.courseGradebookPublications.publish, {
        publicationId: id,
      }),
    ).rejects.toThrow();
    await expect(
      actor.mutation(api.courseGradebookPublications.cancel, {
        publicationId: id,
      }),
    ).rejects.toThrow();
  }
  expect((await state(f)).latest?.status).toBe("ready");
});

test("one pending student blocks the entire cut and zero is a complete grade", async () => {
  const f = await setup();
  const grade = await f.t.run(({ db }) =>
    db
      .query("courseGradebookGrades")
      .withIndex("by_columnId_and_studentId", (q) =>
        q.eq("columnId", f.columnIds[0]).eq("studentId", f.studentIds[0]),
      )
      .unique(),
  );
  await change(f, (ctx) =>
    ctx.db.patch("courseGradebookGrades", grade!._id, { points: undefined }),
  );
  const blocked = await prepare(f);
  expect((await state(f)).latest).toMatchObject({
    status: "blocked",
    processedStudents: 3,
    blockedStudents: 1,
  });
  expect(
    (await rows(f, blocked)).page.find(
      (row) => row.studentId === f.studentIds[0],
    )!.cells[0].issue,
  ).toBe("pending");
  await expect(
    f.teacher.mutation(api.courseGradebookPublications.publish, {
      publicationId: blocked,
    }),
  ).rejects.toThrow("GRADEBOOK_PUBLICATION_NOT_READY");
  await f.teacher.mutation(api.courseGradebookColumns.saveGrade, {
    columnId: f.columnIds[0],
    studentId: f.studentIds[0],
    points: 0,
    comment: "Zero is intentional",
    expectedVersion: 1,
    expectedColumnVersion: 0,
    operationId: "zero",
  });
  const id = await prepare(f, "corrected");
  expect((await state(f)).latest!.status).toBe("ready");
  const row = (await rows(f, id)).page.find(
    (row) => row.studentId === f.studentIds[0],
  )!;
  expect(row.total.grade).toBe(2.5);
  expect(row.cells[0]).toMatchObject({
    points: 0,
    comment: "Zero is intentional",
  });
  expect(
    await f.t.run(({ db }) => db.get("courseGradebookPublications", blocked)),
  ).toBeNull();
});

test("server batches cover every student beyond a visible page and never expose a partially prepared cut", async () => {
  const f = await setup({ students: 31, columns: 9 });
  const id = await f.teacher.mutation(api.courseGradebookPublications.prepare, {
    ...f.args,
    operationId: "large",
  });
  await f.t.mutation(internal.courseGradebookPublications.processBatch, {
    publicationId: id,
    expectedBatch: 0,
  });
  const partial = await state(f);
  expect(partial.latest).toMatchObject({
    status: "preparing",
    batch: 1,
    processedStudents: 22,
  });
  expect(partial.published).toBeNull();
  await expect(
    f.teacher.mutation(api.courseGradebookPublications.publish, {
      publicationId: id,
    }),
  ).rejects.toThrow("GRADEBOOK_PUBLICATION_NOT_READY");
  await f.t.mutation(internal.courseGradebookPublications.processBatch, {
    publicationId: id,
    expectedBatch: 0,
  });
  expect((await state(f)).latest!.processedStudents).toBe(22);
  await f.t.mutation(internal.courseGradebookPublications.advance, {
    publicationId: id,
    expectedBatch: 1,
  });
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect((await state(f)).latest).toMatchObject({
    status: "ready",
    processedStudents: 31,
    blockedStudents: 0,
  });
  const first = await rows(f, id);
  const rest = await f.teacher.query(
    api.courseGradebookPublications.getResults,
    {
      publicationId: id,
      paginationOpts: { cursor: first.continueCursor, numItems: 25 },
    },
  );
  expect(first.page).toHaveLength(25);
  expect(rest.page).toHaveLength(6);
  expect(
    new Set([...first.page, ...rest.page].map((row) => row.studentId)).size,
  ).toBe(31);
});

test("a real grade save invalidates the review while the prior publication stays unchanged", async () => {
  const f = await setup();
  const original = await prepare(f);
  await f.teacher.mutation(api.courseGradebookPublications.publish, {
    publicationId: original,
  });
  const replacement = await prepare(f, "replacement");
  await f.teacher.mutation(api.courseGradebookColumns.saveGrade, {
    columnId: f.columnIds[0],
    studentId: f.studentIds[0],
    points: 1,
    comment: "Correction",
    expectedVersion: 1,
    expectedColumnVersion: 0,
    operationId: "edit",
  });
  expect((await state(f)).latest).toMatchObject({
    _id: replacement,
    status: "failed",
    failure: "GRADEBOOK_PUBLICATION_CHANGED",
  });
  expect((await state(f)).published!._id).toBe(original);
  expect(
    (await rows(f, original)).page.every((row) => row.total.grade === 5),
  ).toBe(true);
  await expect(
    f.teacher.mutation(api.courseGradebookPublications.publish, {
      publicationId: replacement,
    }),
  ).rejects.toThrow("GRADEBOOK_PUBLICATION_NOT_READY");
});

test("category backfill skips courses under review or already published", async () => {
  const f = await setup({ grouped: false });
  const preview = () =>
    f.t.mutation(internal.migration.backfillGradebookCategories, {
      classId: f.classId,
    });
  const publicationId = await prepare(f);
  await expect(preview()).rejects.toThrow("GRADEBOOK_PUBLICATION_IN_PROGRESS");
  await f.teacher.mutation(api.courseGradebookPublications.publish, {
    publicationId,
  });
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
  await expect(preview()).rejects.toThrow("GRADEBOOK_CUT_PUBLISHED");
});

test.each([true, false])(
  "reclassification invalidates a review and keeps the student's last publication until confirmed (grouped=%s)",
  async (grouped) => {
    const f = await setup({ grouped, columns: 1, students: 1 });
    const file = await addTask(f);
    const quiz = await addTask(f, { quiz: true });
    await f.t.run(async ({ db }) => {
      await db.patch("schools", f.schoolId, {
        gradingWeights: [
          { category: "assignment", weightBps: 6000 },
          { category: "quiz", weightBps: 4000 },
        ],
      });
      await db.patch("courseTasks", quiz.taskId, { gradingCategory: "quiz" });
    });
    const student = f.t.withIdentity({ subject: "student-0" });
    const read = () =>
      student.query(api.courseGradebookPublications.getMyGrades, f.args);
    const original = await prepare(f);
    await f.teacher.mutation(api.courseGradebookPublications.publish, {
      publicationId: original,
    });
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    const before = await read();
    expect(before.publication?.total.grade).toBe(4.15);
    const pending = await prepare(f, "pending");
    expect((await state(f)).latest?.status).toBe("ready");
    await f.teacher.mutation(api.courseGradebook.setActivityCategory, {
      taskId: file.taskId,
      category: "quiz",
      expectedUpdatedAt: 1,
    });
    expect((await state(f)).latest).toMatchObject({
      _id: pending,
      status: "failed",
      failure: "GRADEBOOK_PUBLICATION_CHANGED",
    });
    expect(await read()).toEqual(before);
    const overview = await f.teacher.query(
      api.courseGradebookPublications.getOverview,
      f.args,
    );
    expect(overview.hasUnpublishedChanges).toBe(true);
    const replacement = await prepare(f, "corrected");
    expect((await rows(f, replacement)).page[0].total.grade).toBe(4.5);
    expect(await read()).toEqual(before);
    await f.teacher.mutation(api.courseGradebookPublications.publish, {
      publicationId: replacement,
      expectedFinalId: overview.finalPublished?.id,
    });
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    const after = await read();
    expect(after.publication?.total.grade).toBe(4.5);
    expect(
      after.publication?.activities.find((a) => a.id === file.taskId),
    ).toMatchObject({ quiz: false, category: "quiz" });
    expect(after.publication?.cells).toEqual(before.publication?.cells);
    if (!grouped) expect(after.final?.total.grade).toBe(4.5);
  },
);

test("changed effective institution settings invalidate a ready review at confirmation", async () => {
  const f = await setup();
  const id = await prepare(f);
  await change(f, (ctx) =>
    ctx.db.patch("schools", f.schoolId, {
      gradingWeights: [{ category: "quiz", weightBps: 10000 }],
    }),
  );
  expect(
    await f.teacher.mutation(api.courseGradebookPublications.publish, {
      publicationId: id,
    }),
  ).toBe("failed");
  expect((await state(f)).published).toBeNull();
  expect((await state(f)).latest!.failure).toBe(
    "GRADEBOOK_PUBLICATION_CHANGED",
  );
});

test("legacy rosters and periods without cuts retain a single whole-period publication", async () => {
  const f = await setup({ migrated: false, grouped: false });
  const id = await prepare(f);
  expect((await state(f)).latest).toMatchObject({
    groupId: null,
    status: "ready",
    processedStudents: 3,
  });
  await f.teacher.mutation(api.courseGradebookPublications.publish, {
    publicationId: id,
  });
  expect((await state(f)).published?._id).toBe(id);
});

test("cancellation and late duplicate workers cannot publish or advance an obsolete review", async () => {
  const f = await setup();
  const id = await f.teacher.mutation(api.courseGradebookPublications.prepare, {
    ...f.args,
    operationId: "cancel",
  });
  await f.teacher.mutation(api.courseGradebookPublications.cancel, {
    publicationId: id,
  });
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect((await state(f)).latest).toMatchObject({
    status: "failed",
    failure: "GRADEBOOK_PUBLICATION_CANCELLED",
    processedStudents: 0,
  });
  await f.t.mutation(internal.courseGradebookPublications.advance, {
    publicationId: id,
    expectedBatch: 0,
  });
  expect((await state(f)).published).toBeNull();
});

test("empty courses and invalid cut selections do not create publishable reviews", async () => {
  const empty = await setup({ columns: 0 });
  await expect(
    empty.teacher.mutation(api.courseGradebookPublications.prepare, {
      ...empty.args,
      operationId: "empty",
    }),
  ).rejects.toThrow("GRADEBOOK_PUBLICATION_EMPTY");
  const f = await setup();
  await expect(
    f.teacher.mutation(api.courseGradebookPublications.prepare, {
      ...f.args,
      groupId: null,
      operationId: "ungrouped",
    }),
  ).rejects.toThrow("INVALID_TASK_PERIOD_GROUP");
  await expect(
    f.teacher.mutation(api.courseGradebookPublications.prepare, {
      ...f.args,
      groupId: "unknown",
      operationId: "unknown",
    }),
  ).rejects.toThrow("INVALID_TASK_PERIOD_GROUP");
  const noStudents = await setup({ students: 0 });
  await prepare(noStudents);
  expect((await state(noStudents)).latest).toMatchObject({
    status: "blocked",
    processedStudents: 0,
  });
});

test("the latest complete assignment draft is consolidated in activity points", async () => {
  const f = await setup({ students: 1, columns: 0 });
  const task = await addTask(f);
  const preview = await f.teacher.query(api.courseGradebook.get, {
    ...f.args,
    studentIds: f.studentIds,
    pageIndex: 0,
    now: Date.now(),
  });
  expect(preview.rows[0].scores[task.taskId]).toMatchObject({
    points: 14,
    comment: "Latest review",
  });
  const id = await prepare(f);
  const row = (await rows(f, id)).page[0];
  expect(row).toMatchObject({
    canPublish: true,
    total: { percentage: 70, grade: 3.5 },
  });
  expect(row.cells[0]).toMatchObject({
    activityId: task.taskId,
    points: 14,
    comment: "Latest review",
    version: 1,
  });
  expect(preview.rows[0].total).toEqual(row.total);
  await f.teacher.mutation(api.courseGradebookPublications.publish, {
    publicationId: id,
  });
  const original = await f.t.run(({ db }) =>
    db.get("courseTaskGrades", task.gradeIds[0]),
  );
  expect(original!.published!.points).toBe(4);
  expect(original!.draft!.points).toBe(14);
});

test("an older grade blocks the cut until the teacher confirms its number", async () => {
  const f = await setup({ students: 1, columns: 0 });
  const task = await addTask(f);
  await f.t.run(async ({ db }) => {
    const grade = (await db.get("courseTaskGrades", task.gradeIds[0]))!;
    await db.patch("courseTaskGrades", grade._id, {
      draft: { ...grade.draft!, points: 3.5, institutionalScale: true },
    });
  });
  const row = (await rows(f, await prepare(f))).page[0];
  expect(row.canPublish).toBe(false);
  expect(row.total.grade).toBeNull();
  expect(row.cells[0]).toMatchObject({ points: null, issue: "invalid" });
  expect(row.cells[0]).not.toHaveProperty("institutionalPoints");
});

test.each([
  [{ stale: true }, "submission_changed"],
  [{ quiz: true, incomplete: true }, "quiz_incomplete"],
] as const)(
  "unreviewed activity results block the cut: %s",
  async (options, issue) => {
    const f = await setup({ students: 1, columns: 0 });
    await addTask(f, options);
    const id = await prepare(f);
    expect((await state(f)).latest).toMatchObject({
      status: "blocked",
      blockedStudents: 1,
    });
    expect((await rows(f, id)).page[0].cells[0].issue).toBe(issue);
  },
);

test.each([false, true])(
  "completed manual and automatic quiz results can be consolidated: automatic=%s",
  async (automatic) => {
    const f = await setup({ students: 1, columns: 0 });
    await addTask(f, { quiz: true, automatic });
    const id = await prepare(f);
    expect((await state(f)).latest!.status).toBe("ready");
    expect((await rows(f, id)).page[0]).toMatchObject({
      canPublish: true,
      total: { percentage: automatic ? 100 : 80 },
    });
  },
);

test("byte budgets checkpoint a student's partial row and resume without duplicating cells", async () => {
  const f = await setup({ students: 1, columns: 0 });
  for (let index = 0; index < 4; index++)
    await addTask(f, { quiz: true, questions: 50, text: "界".repeat(10_000) });
  const id = await f.teacher.mutation(api.courseGradebookPublications.prepare, {
    ...f.args,
    operationId: "heavy",
  });
  await f.t.mutation(internal.courseGradebookPublications.processBatch, {
    publicationId: id,
    expectedBatch: 0,
  });
  const partial = await rows(f, id);
  expect(partial.page[0].complete).toBe(false);
  expect(partial.page[0].cells.length).toBeGreaterThan(0);
  expect(partial.page[0].cells.length).toBeLessThan(4);
  expect((await state(f)).published).toBeNull();
  await f.t.mutation(internal.courseGradebookPublications.advance, {
    publicationId: id,
    expectedBatch: 1,
  });
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
  const complete = (await rows(f, id)).page[0];
  expect((await state(f)).latest).toMatchObject({
    status: "ready",
    processedStudents: 1,
  });
  expect(complete).toMatchObject({
    complete: true,
    canPublish: true,
    total: { percentage: 80 },
  });
  expect(new Set(complete.cells.map((cell) => cell.activityId)).size).toBe(4);
});

test("roster changes invalidate an in-progress review and no partial publication becomes official", async () => {
  const f = await setup({ students: 31, columns: 9 });
  const id = await f.teacher.mutation(api.courseGradebookPublications.prepare, {
    ...f.args,
    operationId: "roster",
  });
  await f.t.mutation(internal.courseGradebookPublications.processBatch, {
    publicationId: id,
    expectedBatch: 0,
  });
  await change(f, (ctx) =>
    ctx.db.insert("classEnrollments", {
      classId: f.classId,
      studentId: f.outsiderId,
      enrolledAt: 2,
      enrolledBy: f.teacherId,
    }),
  );
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect((await state(f)).latest).toMatchObject({
    status: "failed",
    failure: "GRADEBOOK_PUBLICATION_CHANGED",
    processedStudents: 22,
  });
  expect((await state(f)).published).toBeNull();
});

test("course-owned category weights remain independent of institutional changes during review", async () => {
  const f = await setup();
  await change(f, (ctx) =>
    ctx.db.patch("classes", f.classId, {
      gradingWeights: [{ category: "assignment", weightBps: 10000 }],
    }),
  );
  const id = await prepare(f);
  await change(f, (ctx) =>
    ctx.db.patch("schools", f.schoolId, {
      gradingWeights: [{ category: "quiz", weightBps: 10000 }],
    }),
  );
  expect(
    await f.teacher.mutation(api.courseGradebookPublications.publish, {
      publicationId: id,
    }),
  ).toBe("published");
  expect((await state(f)).published!.context.weights).toEqual([
    { category: "assignment", weightBps: 10000 },
  ]);
});

test("preparation failures roll back the current batch and keep the existing publication intact", async () => {
  const f = await setup();
  const original = await prepare(f);
  await f.teacher.mutation(api.courseGradebookPublications.publish, {
    publicationId: original,
  });
  await f.t.run(({ db }) => db.delete("users", f.studentIds[1]));
  vi.spyOn(console, "error").mockImplementation(() => {});
  const id = await prepare(f, "broken-roster");
  expect((await state(f)).latest).toMatchObject({
    status: "failed",
    failure: "GRADEBOOK_PUBLICATION_FAILED",
    processedStudents: 0,
  });
  expect((await rows(f, id)).page).toHaveLength(0);
  expect((await state(f)).published!._id).toBe(original);
  expect((await rows(f, original)).page).toHaveLength(3);
});

test("historical publications protect their course and cut even if their original sources are removed", async () => {
  const f = await setup();
  const id = await prepare(f);
  await f.teacher.mutation(api.courseGradebookPublications.publish, {
    publicationId: id,
  });
  await f.t.run(async ({ db }) => {
    for (const columnId of f.columnIds)
      await db.delete("courseGradebookColumns", columnId);
    for (const grade of await db.query("courseGradebookGrades").collect())
      await db.delete("courseGradebookGrades", grade._id);
    await db.insert("roleAssignments", {
      userId: f.teacherId,
      role: "admin",
      orgType: "school",
      orgId: f.schoolId,
      schoolId: f.schoolId,
      assignedAt: 1,
    });
  });
  await expect(
    f.teacher.mutation(api.classes.remove, { id: f.classId }),
  ).rejects.toThrow("COURSE_HAS_GRADES");
  await expect(
    f.teacher.mutation(api.academicSettings.updatePeriod, {
      id: f.periodId,
      name: "2030",
      startDate: "2030-01-01",
      endDate: "2030-06-30",
      groups: null,
      expectedGroupsVersion: 0,
    }),
  ).rejects.toThrow("ACADEMIC_PERIOD_GROUP_IN_USE");
  await f.t.mutation(internal.courseGradebookPublications.removeUnpublished, {
    publicationId: id,
  });
  expect((await rows(f, id)).page).toHaveLength(3);
});

test("source activity edits invalidate the review, while edits in another cut do not", async () => {
  const f = await setup();
  const id = await prepare(f);
  const otherColumn = await f.t.run((ctx) =>
    publicationTriggers.wrapDB(ctx).db.insert("courseGradebookColumns", {
      classId: f.classId,
      schoolId: f.schoolId,
      title: "Another cut",
      category: "assignment",
      grading,
      academicPeriodGroup: { periodId: f.periodId, groupId: "second" },
      version: 0,
      operationId: "other-cut",
      createdAt: 2,
      createdBy: f.teacherId,
    }),
  );
  await f.teacher.mutation(api.courseGradebookColumns.saveGrade, {
    columnId: otherColumn,
    studentId: f.studentIds[0],
    points: 10,
    comment: "",
    expectedVersion: 0,
    expectedColumnVersion: 0,
    operationId: "other-cut-grade",
  });
  expect((await state(f)).latest!.status).toBe("ready");
  await f.teacher.mutation(api.courseGradebookColumns.update, {
    columnId: f.columnIds[0],
    title: "Renamed",
    category: "assignment",
    maxPoints: 20,
    academicPeriodGroup: { periodId: f.periodId, groupId: "first", version: 0 },
    expectedGrading: grading,
    expectedVersion: 0,
  });
  expect((await state(f)).latest).toMatchObject({
    _id: id,
    status: "failed",
    failure: "GRADEBOOK_PUBLICATION_CHANGED",
  });
});

test("new assignment grading invalidates the review but feedback-only edits preserve it", async () => {
  const f = await setup({ students: 1, columns: 0 });
  const task = await addTask(f);
  const id = await prepare(f);
  await change(f, (ctx) =>
    ctx.db.patch("courseTaskRecipients", task.recipientIds[0], {
      feedback: {
        text: "Feedback",
        authorId: f.teacherId,
        forRevision: 1,
        createdAt: 2,
        updatedAt: 2,
      },
    }),
  );
  expect((await state(f)).latest!.status).toBe("ready");
  await f.teacher.mutation(api.courseTaskGrades.saveDraft, {
    taskId: task.taskId,
    studentId: f.studentIds[0],
    points: 16,
    comment: "Changed",
    expectedVersion: 1,
    expectedSubmissionRevision: 1,
    operationId: "new-review",
    expectedGrading: grading,
  });
  expect((await state(f)).latest).toMatchObject({
    _id: id,
    status: "failed",
    failure: "GRADEBOOK_PUBLICATION_CHANGED",
  });
});

test("changes to configured period percentages or removal of inherited weights invalidate confirmation", async () => {
  for (const changePeriod of [false, true]) {
    const f = await setup();
    const id = await prepare(f);
    if (changePeriod)
      await change(f, (ctx) =>
        ctx.db.patch("academicPeriods", f.periodId, {
          groups: groups.map((group) => ({ ...group, weightBps: 5000 })),
          groupsVersion: 1,
        }),
      );
    else
      await change(f, (ctx) =>
        ctx.db.patch("schools", f.schoolId, { gradingWeights: undefined }),
      );
    expect(
      await f.teacher.mutation(api.courseGradebookPublications.publish, {
        publicationId: id,
      }),
    ).toBe("failed");
    expect((await state(f)).published).toBeNull();
  }
});

test("permission revocation between review and confirmation prevents publication", async () => {
  const f = await setup();
  const id = await prepare(f);
  await change(f, (ctx) =>
    ctx.db.patch("classes", f.classId, { teacherId: f.outsiderId }),
  );
  await expect(
    f.teacher.mutation(api.courseGradebookPublications.publish, {
      publicationId: id,
    }),
  ).rejects.toThrow("PERMISSION_DENIED");
  expect(
    await f.t.run(({ db }) => db.get("courseGradebookPublications", id)),
  ).toMatchObject({ status: "ready" });
});

test("students only see their own official snapshot, including private manual grades after publication", async () => {
  const f = await setup();
  const student = f.t.withIdentity({ subject: "student-0" });
  const query = () =>
    student.query(api.courseGradebookPublications.getMyGrades, f.args);
  const id = await prepare(f);
  expect((await query()).publication).toBeNull();
  await f.teacher.mutation(api.courseGradebookPublications.publish, {
    publicationId: id,
  });
  const report = await query();
  expect(report.publication?.total.grade).toBe(5);
  expect(report.publication?.cells).toHaveLength(2);
  expect(report.publication).not.toHaveProperty("studentId");
  expect(report.publication).not.toHaveProperty("createdBy");
  await expect(
    f.t
      .withIdentity({ subject: "outsider" })
      .query(api.courseGradebookPublications.getMyGrades, f.args),
  ).rejects.toThrow("PERMISSION_DENIED");
  await change(f, async ({ db }) => {
    const row = await db
      .query("courseGradebookGrades")
      .withIndex("by_columnId_and_studentId", (q) =>
        q.eq("columnId", f.columnIds[0]).eq("studentId", f.studentIds[0]),
      )
      .unique();
    await db.patch("courseGradebookGrades", row!._id, { points: 0 });
  });
  expect((await query()).publication?.cells[0].points).toBe(20);
});

test("before cut publication students see only assigned released tasks and their visible published grades", async () => {
  const f = await setup();
  const { taskId, gradeIds, recipientIds } = await addTask(f);
  await f.t.run(({ db }) =>
    db.patch("courseTaskGrades", gradeIds[0], { published: undefined }),
  );
  const student = f.t.withIdentity({ subject: "student-0" });
  const query = () =>
    student.query(api.courseGradebookPublications.getMyGrades, f.args);
  let report = await query();
  expect(report.publication).toBeNull();
  expect(report.activities.map((activity) => activity.id)).toEqual([taskId]);
  expect(report.cells).toMatchObject([{ points: null }]);
  expect(JSON.stringify(report)).not.toContain("Latest review");
  await f.t.run(async ({ db }) => {
    const grade = (await db.get("courseTaskGrades", gradeIds[0]))!;
    await db.patch("courseTaskGrades", gradeIds[0], {
      published: { ...grade.draft!, points: 0, comment: "Visible feedback" },
    });
  });
  report = await query();
  expect(report.cells).toMatchObject([
    { points: 0, comment: "Visible feedback", version: 0 },
  ]);
  expect(report.cells[0]).not.toHaveProperty("authorId");
  expect(report.cells[0]).not.toHaveProperty("draft");
  await f.t.run(({ db }) =>
    db.patch("courseTasks", taskId, { releasedAt: Date.now() + 60_000 }),
  );
  expect((await query()).activities).toHaveLength(0);
  await f.t.run(({ db }) =>
    db.patch("courseTasks", taskId, { releasedAt: undefined }),
  );
  expect((await query()).activities).toHaveLength(0);
  await f.t.run(async ({ db }) => {
    await db.patch("courseTasks", taskId, { releasedAt: 1 });
    await db.delete("courseTaskRecipients", recipientIds[0]);
  });
  expect((await query()).activities).toHaveLength(0);
});

test("students only see confirmed zero weights for their own visible activities", async () => {
  const f = await setup({ students: 1, columns: 0 });
  const { taskId } = await addTask(f);
  const student = f.t.withIdentity({ subject: "student-0" });
  const query = () =>
    student.query(api.courseGradebookPublications.getMyGrades, f.args);
  expect((await query()).zeroWeightCategories).toEqual([]);
  await f.t.run(({ db }) =>
    db.patch("classes", f.classId, {
      gradingWeights: [{ category: "quiz", weightBps: 10000 }],
    }),
  );
  expect((await query()).zeroWeightCategories).toEqual(["assignment"]);
  await f.t.run(({ db }) =>
    db.patch("courseTasks", taskId, { releasedAt: undefined }),
  );
  expect((await query()).zeroWeightCategories).toEqual([]);
});

test("a live grade still identifies the graded submission after a replacement", async () => {
  const f = await setup({ students: 1, columns: 0 });
  await addTask(f, { stale: true });
  const report = await f.t
    .withIdentity({ subject: "student-0" })
    .query(api.courseGradebookPublications.getMyGrades, f.args);
  expect(report.cells).toMatchObject([
    { submissionRevision: 1, comment: "Earlier publication" },
  ]);
});

test("the student gradebook never returns a partial list when the activity limit is exceeded", async () => {
  const f = await setup();
  await f.t.run(async ({ db }) => {
    for (let index = 0; index < 101; index++)
      await db.insert("courseTasks", {
        classId: f.classId,
        title: `Task ${index}`,
        kind: "files",
        createdBy: f.teacherId,
        releasedAt: 1,
        updatedAt: 1,
        allowLateSubmissions: false,
        grading,
        academicPeriodGroup: { periodId: f.periodId, groupId: "first" },
      });
  });
  const report = await f.t
    .withIdentity({ subject: "student-0" })
    .query(api.courseGradebookPublications.getMyGrades, f.args);
  expect(report.tooManyActivities).toBe(true);
  expect(report.activities).toEqual([]);
  expect(report.cells).toEqual([]);
  expect(report.publication).toBeNull();
});

test("an open quiz never exposes an early individual grade through the student gradebook", async () => {
  const f = await setup();
  const { taskId } = await addTask(f, {
    quiz: true,
    automatic: true,
    closed: false,
  });
  const student = f.t.withIdentity({ subject: "student-0" });
  const query = () =>
    student.query(api.courseGradebookPublications.getMyGrades, f.args);
  expect((await query()).cells).toMatchObject([{ points: null }]);
  await f.t.run(({ db }) =>
    db.patch("courseTasks", taskId, {
      quiz: { durationMinutes: 30, closedAt: 1000 },
    }),
  );
  expect((await query()).cells).toMatchObject([{ points: 10 }]);
});

test("publication notifies the complete cohort once and enrollment loss hides both grades and notification", async () => {
  const f = await setup({ students: 17 });
  const id = await prepare(f);
  expect(
    await f.t.run(({ db }) => db.query("systemNotifications").collect()),
  ).toHaveLength(0);
  await f.teacher.mutation(api.courseGradebookPublications.publish, {
    publicationId: id,
  });
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
  await f.t.mutation(internal.courseGradebookPublications.notifyStudents, {
    publicationId: id,
  });
  const notifications = await f.t.run(({ db }) =>
    db.query("systemNotifications").collect(),
  );
  expect(notifications).toHaveLength(17);
  expect(new Set(notifications.map((row) => row.recipientId)).size).toBe(17);
  expect(notifications[0]).toMatchObject({
    kind: "gradebook_published",
    classId: f.classId,
    gradebookGroupId: "first",
  });
  await change(f, async ({ db }) => {
    const enrollment = await db
      .query("classEnrollments")
      .withIndex("by_class", (q) =>
        q.eq("classId", f.classId).eq("studentId", f.studentIds[0]),
      )
      .unique();
    await db.delete("classEnrollments", enrollment!._id);
  });
  const student = f.t.withIdentity({ subject: "student-0" });
  await expect(
    student.query(api.courseGradebookPublications.getMyGrades, f.args),
  ).rejects.toThrow("PERMISSION_DENIED");
  const feed = await student.query(api.systemNotifications.list, {
    paginationOpts: { numItems: 25, cursor: null },
  });
  expect(feed.page).toHaveLength(0);
});

async function publishCut(
  f: Fixture,
  groupId: string,
  operationId: string,
  expectedFinalId?: import("./_generated/dataModel").Id<"courseGradebookFinals">,
) {
  const publicationId = await f.teacher.mutation(
    api.courseGradebookPublications.prepare,
    { classId: f.classId, groupId, operationId },
  );
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
  await f.teacher.mutation(api.courseGradebookPublications.publish, {
    publicationId,
    ...(expectedFinalId ? { expectedFinalId } : {}),
  });
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
  return publicationId;
}
async function addSecondCut(f: Fixture, points = 10) {
  return f.t.run(async ({ db }) => {
    const id = await db.insert("courseGradebookColumns", {
      classId: f.classId,
      schoolId: f.schoolId,
      title: "Second cut",
      category: "assignment",
      grading,
      academicPeriodGroup: { periodId: f.periodId, groupId: "second" },
      version: 0,
      operationId: "second",
      createdAt: 1,
      createdBy: f.teacherId,
    });
    for (const studentId of f.studentIds)
      await db.insert("courseGradebookGrades", {
        classId: f.classId,
        columnId: id,
        studentId,
        points,
        version: 1,
        operationId: "second",
        updatedAt: 1,
        updatedBy: f.teacherId,
      });
    return id;
  });
}
test("the final grade publishes automatically from actual 35/65 cut weights before the period ends", async () => {
  const f = await setup({ students: 31 });
  await addSecondCut(f);
  await publishCut(f, "first", "first");
  const student = f.t.withIdentity({ subject: "student-0" });
  expect(
    (await student.query(api.courseGradebookPublications.getMyGrades, f.args))
      .final,
  ).toBeNull();
  await publishCut(f, "second", "second");
  const report = await student.query(
    api.courseGradebookPublications.getMyGrades,
    f.args,
  );
  expect(report.final).toMatchObject({
    total: { grade: 3.38, percentage: 67.5 },
    scaleMax: 5,
    cuts: [
      {
        groupId: "first",
        name: "First",
        grade: 5,
        scaleMax: 5,
        weightBps: 3500,
      },
      {
        groupId: "second",
        name: "Second",
        grade: 2.5,
        scaleMax: 5,
        weightBps: 6500,
      },
    ],
  });
  const finals = await f.t.run(({ db }) =>
    db.query("courseGradebookFinals").collect(),
  );
  const published = finals.find((row) => row.status === "published")!;
  expect(published.processedStudents).toBe(31);
  expect(
    await f.t.run(({ db }) =>
      db
        .query("courseGradebookFinalResults")
        .withIndex("by_finalId_and_studentId", (q) =>
          q.eq("finalId", published._id),
        )
        .collect(),
    ),
  ).toHaveLength(31);
  const notices = await f.t.run(({ db }) =>
    db.query("systemNotifications").collect(),
  );
  expect(
    notices.filter((row) => row.kind === "gradebook_final_published"),
  ).toHaveLength(31);
  await f.t.mutation(internal.courseGradebookFinals.advance, {
    finalId: published._id,
    expectedBatch: published.batch,
  });
  await f.t.mutation(internal.courseGradebookFinals.notifyStudents, {
    finalId: published._id,
  });
  expect(
    await f.t.run(({ db }) => db.query("systemNotifications").collect()),
  ).toHaveLength(notices.length);
});
test("correcting a cut requires explicit final confirmation and preserves both historical results", async () => {
  const f = await setup();
  const columnId = await addSecondCut(f);
  await publishCut(f, "first", "first");
  await publishCut(f, "second", "second");
  const oldFinal = (await state(f)).final!;
  await change(f, async ({ db }) => {
    const row = await db
      .query("courseGradebookGrades")
      .withIndex("by_columnId_and_studentId", (q) =>
        q.eq("columnId", columnId).eq("studentId", f.studentIds[0]),
      )
      .unique();
    await db.patch("courseGradebookGrades", row!._id, { points: 20 });
  });
  const id = await f.teacher.mutation(api.courseGradebookPublications.prepare, {
    classId: f.classId,
    groupId: "second",
    operationId: "correction",
  });
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
  await expect(
    f.teacher.mutation(api.courseGradebookPublications.publish, {
      publicationId: id,
    }),
  ).rejects.toThrow("GRADEBOOK_FINAL_CHANGED");
  await f.teacher.mutation(api.courseGradebookPublications.publish, {
    publicationId: id,
    expectedFinalId: oldFinal.id,
  });
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
  const report = await f.t
    .withIdentity({ subject: "student-0" })
    .query(api.courseGradebookPublications.getMyGrades, f.args);
  expect(report.final?.total.grade).toBe(5);
  expect((await state(f)).final!.id).not.toBe(oldFinal.id);
  const historical = await f.t.run(({ db }) =>
    db
      .query("courseGradebookFinalResults")
      .withIndex("by_finalId_and_studentId", (q) =>
        q.eq("finalId", oldFinal.id).eq("studentId", f.studentIds[0]),
      )
      .unique(),
  );
  expect(historical?.total?.grade).toBe(3.38);
});
test("a student missing from an earlier official cut prevents any partial final publication", async () => {
  const f = await setup();
  await addSecondCut(f);
  const first = await publishCut(f, "first", "first");
  await f.t.run(async ({ db }) => {
    const row = await db
      .query("courseGradebookPublicationResults")
      .withIndex("by_publicationId_and_studentId", (q) =>
        q.eq("publicationId", first).eq("studentId", f.studentIds[1]),
      )
      .unique();
    await db.delete("courseGradebookPublicationResults", row!._id);
  });
  await publishCut(f, "second", "second");
  expect((await state(f)).final).toBeNull();
  const report = await f.t
    .withIdentity({ subject: "student-0" })
    .query(api.courseGradebookPublications.getMyGrades, f.args);
  expect(report.final).toBeNull();
});

test("the whole period is the implicit 100 percent cut and publishes its final automatically", async () => {
  const f = await setup({ grouped: false });
  const id = await prepare(f);
  await f.teacher.mutation(api.courseGradebookPublications.publish, {
    publicationId: id,
  });
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
  const report = await f.t
    .withIdentity({ subject: "student-0" })
    .query(api.courseGradebookPublications.getMyGrades, f.args);
  expect(report.groupId).toBeNull();
  expect(report.final?.total.grade).toBe(5);
  const notices = await f.t.run(({ db }) =>
    db.query("systemNotifications").collect(),
  );
  expect(notices).toHaveLength(f.studentIds.length);
  expect(new Set(notices.map((notice) => notice.recipientId))).toEqual(
    new Set(f.studentIds),
  );
});
test("staff see the published whole-period grade even if consolidation fails", async () => {
  const f = await setup({ grouped: false, columns: 1 });
  const student = f.t.withIdentity({ subject: "student-0" });
  const first = await prepare(f);
  await f.teacher.mutation(api.courseGradebookPublications.publish, {
    publicationId: first,
  });
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
  await f.teacher.mutation(api.courseGradebookColumns.saveGrade, {
    columnId: f.columnIds[0],
    studentId: f.studentIds[0],
    points: 12,
    comment: "",
    expectedVersion: 1,
    expectedColumnVersion: 0,
    operationId: "correction",
  });
  const correction = await prepare(f, "revised");
  const read = () =>
    f.teacher.query(api.courseGradebookFinals.getState, { classId: f.classId });
  const previous = (await read()).published!;
  expect(previous.id).toBe(first);
  await expect(
    f.teacher.query(api.courseGradebookFinals.getResults, {
      finalId: correction,
      paginationOpts: { cursor: null, numItems: 25 },
    }),
  ).rejects.toThrow("GRADEBOOK_PUBLICATION_NOT_READY");
  await f.teacher.mutation(api.courseGradebookPublications.publish, {
    publicationId: correction,
    expectedFinalId: (await state(f)).final!.id,
  });
  const current = (await read()).published!;
  expect(current).toMatchObject({ id: correction, wholePeriod: true });
  await change(f, ({ db }) => db.patch(f.classId, { name: "Updated" }));
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect((await read()).latest?.status).toBe("failed");
  expect((await read()).published).toEqual(current);
  const args = {
    finalId: current.id,
    paginationOpts: { cursor: null, numItems: 25 },
  };
  const { page } = await f.teacher.query(
    api.courseGradebookFinals.getResults,
    args,
  );
  const mine = await student.query(
    api.courseGradebookPublications.getMyGrades,
    f.args,
  );
  const result = page.find((row) => row.studentId === f.studentIds[0]);
  expect(result?.total?.grade).toBe(3);
  expect(result?.total?.grade).toBe(mine.publication?.total.grade);
  expect(current.publishedAt).toBe(mine.publication?.publishedAt);
  await expect(
    student.query(api.courseGradebookFinals.getResults, args),
  ).rejects.toThrow("PERMISSION_DENIED");
});

test("final consolidation uses the configured cut weights at publication and keeps them after later settings edits", async () => {
  const f = await setup();
  await addSecondCut(f);
  await publishCut(f, "first", "first");
  await change(f, (ctx) =>
    ctx.db.patch("academicPeriods", f.periodId, {
      groups: groups.map((g, i) => ({ ...g, weightBps: i ? 8000 : 2000 })),
      groupsVersion: 1,
    }),
  );
  await publishCut(f, "second", "second");
  const student = f.t.withIdentity({ subject: "student-0" });
  expect(
    (await student.query(api.courseGradebookPublications.getMyGrades, f.args))
      .final?.total.grade,
  ).toBe(3);
  await change(f, (ctx) =>
    ctx.db.patch("academicPeriods", f.periodId, { groups, groupsVersion: 2 }),
  );
  expect(
    (await student.query(api.courseGradebookPublications.getMyGrades, f.args))
      .final?.total.grade,
  ).toBe(3);
});
test("final batches checkpoint within a student when the full cohort exceeds the cell budget", async () => {
  const f = await setup({ students: 31, columns: 0 });
  const nineGroups = Array.from({ length: 9 }, (_, i) => ({
    id: `cut-${i}`,
    name: `Cut ${i}`,
    endDate:
      i === 8 ? "2030-06-30" : `2030-01-${String(i + 2).padStart(2, "0")}`,
    weightBps: i === 8 ? 2000 : 1000,
  }));
  await f.t.run(async ({ db }) => {
    await db.patch("academicPeriods", f.periodId, { groups: nineGroups });
    for (const group of nineGroups) {
      const columnId = await db.insert("courseGradebookColumns", {
        classId: f.classId,
        schoolId: f.schoolId,
        title: group.name,
        category: "assignment",
        grading,
        academicPeriodGroup: { periodId: f.periodId, groupId: group.id },
        version: 0,
        operationId: group.id,
        createdAt: 1,
        createdBy: f.teacherId,
      });
      for (const studentId of f.studentIds)
        await db.insert("courseGradebookGrades", {
          classId: f.classId,
          columnId,
          studentId,
          points: 20,
          version: 1,
          operationId: group.id,
          updatedAt: 1,
          updatedBy: f.teacherId,
        });
    }
  });
  for (const group of nineGroups) await publishCut(f, group.id, group.id);
  const final = await f.teacher.query(api.courseGradebookFinals.getState, {
    classId: f.classId,
  });
  expect(final.published?.processedStudents).toBe(31);
  let cursor: string | null = null;
  const all = [];
  do {
    const page: FunctionReturnType<
      typeof api.courseGradebookFinals.getResults
    > = await f.teacher.query(api.courseGradebookFinals.getResults, {
      finalId: final.published!.id,
      paginationOpts: { cursor, numItems: 25 },
    });
    all.push(...page.page);
    cursor = page.isDone ? null : page.continueCursor;
  } while (cursor);
  expect(all).toHaveLength(31);
  expect(all.every((row) => row.total?.grade === 5)).toBe(true);
  await expect(
    f.t
      .withIdentity({ subject: "student-0" })
      .query(api.courseGradebookFinals.getResults, {
        finalId: final.published!.id,
        paginationOpts: { cursor: null, numItems: 25 },
      }),
  ).rejects.toThrow("PERMISSION_DENIED");
});

test("overview tracks published cuts and real unpublished changes without exposing any data to students", async () => {
  const f = await setup();
  await addSecondCut(f);
  const overview = () =>
    f.teacher.query(api.courseGradebookPublications.getOverview, f.args);
  expect(await overview()).toMatchObject({
    publishedCuts: 0,
    totalCuts: 2,
    publishedAt: null,
    hasUnpublishedChanges: false,
    finalPublished: null,
  });
  await publishCut(f, "first", "first");
  expect(await overview()).toMatchObject({
    publishedCuts: 1,
    totalCuts: 2,
    hasUnpublishedChanges: false,
  });
  await change(f, async ({ db }) => {
    const row = await db
      .query("courseGradebookGrades")
      .withIndex("by_columnId_and_studentId", (q) =>
        q.eq("columnId", f.columnIds[0]).eq("studentId", f.studentIds[0]),
      )
      .unique();
    await db.patch("courseGradebookGrades", row!._id, {
      points: 10,
      version: 2,
    });
  });
  expect((await overview()).hasUnpublishedChanges).toBe(true);
  await publishCut(f, "first", "corrected");
  expect((await overview()).hasUnpublishedChanges).toBe(false);
  await change(f, (ctx) =>
    ctx.db.patch("schools", f.schoolId, {
      gradingWeights: [
        { category: "assignment", weightBps: 9000 },
        { category: "quiz", weightBps: 1000 },
      ],
    }),
  );
  expect((await overview()).hasUnpublishedChanges).toBe(true);
  await expect(
    f.t
      .withIdentity({ subject: "student-0" })
      .query(api.courseGradebookPublications.getOverview, f.args),
  ).rejects.toThrow("PERMISSION_DENIED");
});
test("edits in another cut and feedback-only recipient changes do not mark the current official cut as changed", async () => {
  const f = await setup();
  const second = await addSecondCut(f);
  await publishCut(f, "first", "first");
  await change(f, async ({ db }) => {
    const row = await db
      .query("courseGradebookGrades")
      .withIndex("by_columnId_and_studentId", (q) =>
        q.eq("columnId", second).eq("studentId", f.studentIds[0]),
      )
      .unique();
    await db.patch("courseGradebookGrades", row!._id, {
      points: 1,
      version: 2,
    });
  });
  expect(
    (await f.teacher.query(api.courseGradebookPublications.getOverview, f.args))
      .hasUnpublishedChanges,
  ).toBe(false);
  await change(f, (ctx) =>
    ctx.db.patch("classes", f.classId, {
      students: [],
      enrollmentsMigratedAt: undefined,
    }),
  );
  expect(
    (await f.teacher.query(api.courseGradebookPublications.getOverview, f.args))
      .hasUnpublishedChanges,
  ).toBe(true);
});
test("backfill restores the small publication index idempotently and never rewrites official results", async () => {
  const f = await setup();
  await addSecondCut(f);
  await publishCut(f, "first", "first");
  await publishCut(f, "first", "second-version");
  const latest = (await state(f)).published!;
  await f.t.run(async ({ db }) => {
    for (const row of await db.query("courseGradebookCutStates").collect())
      await db.delete("courseGradebookCutStates", row._id);
  });
  for (let i = 0; i < 2; i++) {
    await f.t.mutation(internal.courseGradebookPublications.backfillCutStates, {
      cursor: null,
    });
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
  }
  expect(
    (await f.teacher.query(api.courseGradebookPublications.getOverview, f.args))
      .publishedCuts,
  ).toBe(1);
  const cut = await f.t.run(({ db }) =>
    db
      .query("courseGradebookCutStates")
      .withIndex("by_classId_and_groupId", (q) =>
        q.eq("classId", f.classId).eq("groupId", "first"),
      )
      .unique(),
  );
  expect(cut?.publicationId).toBe(latest._id);
  expect((await rows(f, latest._id)).page[0].total.grade).toBe(5);
});
test("a transient final failure can retry only the consolidation, with permissions and duplicate protection", async () => {
  const f = await setup();
  await addSecondCut(f);
  await publishCut(f, "first", "first");
  await publishCut(f, "second", "second");
  const published = (await state(f)).final!;
  const failedId = await f.t.run(async ({ db }) => {
    const old = await db.get("courseGradebookFinals", published.id);
    const { _id, _creationTime, ...fields } = old!;
    void _id;
    void _creationTime;
    return db.insert("courseGradebookFinals", {
      ...fields,
      status: "failed",
      failure: "GRADEBOOK_PUBLICATION_FAILED",
      publishedAt: undefined,
      notificationsComplete: undefined,
      notificationCursor: undefined,
    });
  });
  await expect(
    f.t
      .withIdentity({ subject: "student-0" })
      .mutation(api.courseGradebookFinals.retry, {
        classId: f.classId,
        expectedFinalId: failedId,
      }),
  ).rejects.toThrow("PERMISSION_DENIED");
  const newId = await f.teacher.mutation(api.courseGradebookFinals.retry, {
    classId: f.classId,
    expectedFinalId: failedId,
  });
  expect(
    await f.teacher.mutation(api.courseGradebookFinals.retry, {
      classId: f.classId,
      expectedFinalId: failedId,
    }),
  ).toBe(newId);
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect((await state(f)).final?.id).toBe(newId);
  expect(
    (await f.teacher.query(api.courseGradebookPublications.getOverview, f.args))
      .publishedCuts,
  ).toBe(2);
  const notices = await f.t.run(({ db }) =>
    db.query("systemNotifications").collect(),
  );
  expect(
    notices.filter((row) => row.kind === "gradebook_published"),
  ).toHaveLength(6);
});

test("task and manual comments are drafts only until the next cut publication", async () => {
  const f = await setup({ students: 1, columns: 1 });
  const { taskId } = await addTask(f);
  const [studentId] = f.studentIds;
  const [columnId] = f.columnIds;
  async function checkDrafts(expected: boolean, manual = expected) {
    const cells = await f.teacher.query(api.courseGradebook.getCells, {
      classId: f.classId,
      cells: [taskId, columnId].map((activityId) => ({
        activityId,
        studentId,
      })),
    });
    expect(cells.map((c) => c.score.hasDraft)).toEqual([expected, manual]);
    const editor = await f.teacher.query(api.courseTaskGrades.get, {
      taskId,
      studentId,
    });
    expect(!!editor.draft).toBe(expected);
    return cells;
  }
  await checkDrafts(true);
  await publishCut(f, "first", "initial");
  await checkDrafts(false);
  const taskComment = (comment: string, expectedVersion: number) =>
    f.teacher.mutation(api.courseTaskGrades.saveDraft, {
      taskId,
      studentId,
      points: 3.5,
      comment,
      expectedVersion,
      expectedSubmissionRevision: 1,
      expectedGrading: grading,
      operationId: `task-${expectedVersion}`,
    });
  const manualComment = (comment: string, expectedVersion: number) =>
    f.teacher.mutation(api.courseGradebookColumns.saveGrade, {
      columnId,
      studentId,
      points: 20,
      comment,
      expectedVersion,
      expectedColumnVersion: 0,
      operationId: `column-${expectedVersion}`,
    });
  const overview = () =>
    f.teacher.query(api.courseGradebookPublications.getOverview, f.args);
  await taskComment("Feedback", 1);
  await manualComment("Feedback", 1);
  await checkDrafts(true);
  await publishCut(f, "first", "comments");
  await checkDrafts(false);
  await taskComment("First edit", 2);
  await taskComment("Second edit", 3);
  await manualComment("", 2);
  await taskComment("Feedback", 4);
  const [task, manual] = await checkDrafts(false, true);
  expect(task.previous).toBeUndefined();
  expect(manual.previous).toEqual({ points: 20, comment: "Feedback" });
  expect(manual.publishedGrade).toBeTypeOf("number");
  expect((await overview()).hasUnpublishedChanges).toBe(true);
  await manualComment("Feedback", 3);
  await checkDrafts(false);
  expect((await overview()).hasUnpublishedChanges).toBe(false);
});

test("the same evaluation on a new submission stays in draft until publication", async () => {
  const f = await setup({ students: 1, columns: 0 });
  const { taskId, recipientIds } = await addTask(f);
  const [studentId] = f.studentIds;
  await publishCut(f, "first", "initial");
  await change(f, ({ db }) =>
    db.patch("courseTaskRecipients", recipientIds[0], {
      submissionRevision: 2,
      submittedAt: 700,
    }),
  );
  await f.teacher.mutation(api.courseTaskGrades.saveDraft, {
    taskId,
    studentId,
    points: 14,
    comment: "Latest review",
    expectedVersion: 1,
    expectedSubmissionRevision: 2,
    expectedGrading: grading,
    operationId: "regrade",
  });
  const read = () =>
    f.teacher.query(api.courseTaskGrades.get, { taskId, studentId });
  expect(await read()).toMatchObject({
    draft: { submissionRevision: 2, points: 14 },
    published: { submissionRevision: 1, points: 14 },
  });
  const [cell] = await f.teacher.query(api.courseGradebook.getCells, {
    classId: f.classId,
    cells: [{ studentId, activityId: taskId }],
  });
  expect(cell.previous).toMatchObject({ points: 14, newSubmission: true });
  await publishCut(f, "first", "revised");
  expect(await read()).toMatchObject({
    draft: null,
    published: { submissionRevision: 2 },
  });
});

test("restoring individual feedback leaves nothing to publish in bulk", async () => {
  const f = await setup({ students: 1, columns: 0 });
  const { taskId, gradeIds } = await addTask(f);
  const [studentId] = f.studentIds;
  await f.t.run(async ({ db }) => {
    const grade = (await db.get("courseTaskGrades", gradeIds[0]))!;
    await db.patch("courseTaskGrades", grade._id, {
      draft: { ...grade.draft!, points: 14, institutionalScale: undefined },
      published: {
        ...grade.published!,
        points: 4,
        institutionalScale: undefined,
      },
    });
  });
  await f.teacher.mutation(api.courseTaskGrades.saveDraft, {
    taskId,
    studentId,
    points: 4,
    comment: "Earlier publication",
    expectedVersion: 1,
    expectedSubmissionRevision: 1,
    expectedGrading: grading,
    operationId: "restore",
  });
  expect(
    (await f.teacher.query(api.courseTaskGrades.get, { taskId, studentId }))
      .draft,
  ).toBeNull();
  expect(
    await f.teacher.query(api.courseTaskGrades.hasPublishableDrafts, {
      taskId,
    }),
  ).toBe(false);
});

test("saving the same manual value with a new version does not invent unpublished changes", async () => {
  const f = await setup();
  await publishCut(f, "first", "first");
  await f.teacher.mutation(api.courseGradebookColumns.saveGrade, {
    columnId: f.columnIds[0],
    studentId: f.studentIds[0],
    points: 20,
    comment: "",
    expectedVersion: 1,
    expectedColumnVersion: 0,
    operationId: "same-grade",
  });
  const [cell] = await f.teacher.query(api.courseGradebook.getCells, {
    classId: f.classId,
    cells: [{ studentId: f.studentIds[0], activityId: f.columnIds[0] }],
  });
  expect(cell.score.hasDraft).toBe(false);
  expect(
    (await f.teacher.query(api.courseGradebookPublications.getOverview, f.args))
      .hasUnpublishedChanges,
  ).toBe(false);
});

test("per-cut metadata is retained for existing courses and cleaned in batches after course deletion", async () => {
  const f = await setup();
  const id = await prepare(f);
  void id;
  await f.t.mutation(
    internal.courseGradebookPublications.removeCutStatesByClass,
    { classId: f.classId },
  );
  expect(
    await f.t.run(({ db }) => db.query("courseGradebookCutStates").collect()),
  ).toHaveLength(2);
  await f.t.run(({ db }) => db.delete("classes", f.classId));
  await f.t.mutation(
    internal.courseGradebookPublications.removeCutStatesByClass,
    { classId: f.classId },
  );
  expect(
    await f.t.run(({ db }) => db.query("courseGradebookCutStates").collect()),
  ).toHaveLength(0);
});

test("preparing and saving grades retain the public course contract for the real classes query", async () => {
  const f = await setup();
  await prepare(f);
  const course = await f.teacher.query(api.classes.get, { id: f.classId });
  expect(course?._id).toBe(f.classId);
  expect(course).not.toHaveProperty("gradebookRosterRevision");
  await change(f, (ctx) =>
    ctx.db.patch("classes", f.classId, { name: "Updated Math" }),
  );
  expect(
    (await f.teacher.query(api.classes.get, { id: f.classId }))?.name,
  ).toBe("Updated Math");
});

test("read-only readiness shares publication rules without creating a review", async () => {
  const f = await setup();
  const readiness = await readReadiness(f, {
    ...f.args,
    studentIds: f.studentIds,
  });
  expect(readiness).toHaveLength(3);
  expect(readiness.every((row) => row.canPublish && !row.issues.length)).toBe(
    true,
  );
  expect(
    await f.t.run(({ db }) => db.query("courseGradebookPublications").take(1)),
  ).toEqual([]);
  const publicationId = await prepare(f);
  const official = await rows(f, publicationId);
  expect(readiness.map((row) => row.canPublish)).toEqual(
    official.page.map((row) => row.canPublish),
  );
  await expect(
    f.t
      .withIdentity({ subject: "outsider" })
      .query(api.courseGradebookPublications.getReadiness, {
        ...f.args,
        studentIds: f.studentIds,
      }),
  ).rejects.toThrow();
  await expect(
    readReadiness(f, {
      ...f.args,
      studentIds: [f.outsiderId],
    }),
  ).rejects.toThrow("INVALID_STUDENT");
});

test("readiness counts missing grades, accepts zero and follows saved changes", async () => {
  const f = await setup();
  const gradeId = await f.t.run(
    async ({ db }) =>
      (await db
        .query("courseGradebookGrades")
        .withIndex("by_columnId_and_studentId", (q) =>
          q.eq("columnId", f.columnIds[0]).eq("studentId", f.studentIds[2]),
        )
        .unique())!._id,
  );
  await f.t.run(({ db }) =>
    db.patch("courseGradebookGrades", gradeId, { points: undefined }),
  );
  const result = await readReadiness(f, {
    ...f.args,
    studentIds: f.studentIds,
  });
  expect(result.find((row) => row.studentId === f.studentIds[2])).toMatchObject(
    {
      canPublish: false,
      issues: [{ activityId: f.columnIds[0], issue: "pending" }],
    },
  );
  expect(result.filter((row) => row.canPublish)).toHaveLength(2);
  await f.t.run(({ db }) =>
    db.patch("courseGradebookGrades", gradeId, { points: 0 }),
  );
  expect(
    (
      await readReadiness(f, {
        ...f.args,
        studentIds: f.studentIds,
      })
    ).every((row) => row.canPublish),
  ).toBe(true);
});

test.each([
  [{ quiz: true, incomplete: true }, "quiz_incomplete"],
  [{ stale: true }, "submission_changed"],
])(
  "readiness distinguishes incomplete or stale reviews: %s",
  async (options, issue) => {
    const f = await setup();
    const task = await addTask(f, options);
    const result = await readReadiness(f, {
      ...f.args,
      studentIds: f.studentIds,
    });
    expect(
      result.every(
        (row) =>
          !row.canPublish &&
          row.issues.some(
            (cell) => cell.activityId === task.taskId && cell.issue === issue,
          ),
      ),
    ).toBe(true);
  },
);

test("readiness rejects oversized and duplicate batches and detects missing weighted categories", async () => {
  const f = await setup({ students: 26, columns: 12 });
  await expect(
    readReadiness(f, {
      ...f.args,
      studentIds: f.studentIds,
    }),
  ).rejects.toThrow("INVALID_GRADEBOOK_PAGE");
  await expect(
    readReadiness(f, {
      ...f.args,
      studentIds: [f.studentIds[0], f.studentIds[0]],
    }),
  ).rejects.toThrow("INVALID_GRADEBOOK_PAGE");
  await f.t.run(({ db }) =>
    db.patch("schools", f.schoolId, {
      gradingWeights: [
        { category: "assignment", weightBps: 5000 },
        { category: "quiz", weightBps: 5000 },
      ],
    }),
  );
  const result = await readReadiness(f, {
    ...f.args,
    studentIds: f.studentIds.slice(0, 16),
  });
  expect(result.every((row) => !row.canPublish && !row.issues.length)).toBe(
    true,
  );
});

test("the selector receives each cut's official state even when another cut is selected", async () => {
  const f = await setup();
  await addSecondCut(f);
  const overview = () =>
    f.teacher.query(api.courseGradebookPublications.getOverview, {
      ...f.args,
      groupId: "second",
    });
  expect((await overview()).cuts).toEqual([
    { groupId: "first", publishedAt: null, hasUnpublishedChanges: false },
    { groupId: "second", publishedAt: null, hasUnpublishedChanges: false },
  ]);
  await publishCut(f, "first", "selector-first");
  expect((await overview()).cuts[0]).toMatchObject({
    publishedAt: expect.any(Number),
    hasUnpublishedChanges: false,
  });
  await change(f, async ({ db }) => {
    const grade = await db
      .query("courseGradebookGrades")
      .withIndex("by_columnId_and_studentId", (q) =>
        q.eq("columnId", f.columnIds[0]).eq("studentId", f.studentIds[0]),
      )
      .unique();
    await db.patch("courseGradebookGrades", grade!._id, {
      points: 10,
      version: 2,
    });
  });
  const changed = await overview();
  expect(changed.hasUnpublishedChanges).toBe(false);
  expect(changed.cuts[0]).toMatchObject({ hasUnpublishedChanges: true });
  expect(changed.cuts[1]).toMatchObject({
    publishedAt: null,
    hasUnpublishedChanges: false,
  });
  await publishCut(f, "first", "selector-corrected");
  expect((await overview()).cuts[0].hasUnpublishedChanges).toBe(false);
});

test("a confirmed cut publishes one quiz revision until its replacement is confirmed", async () => {
  const f = await setup({ students: 1, columns: 0 });
  const { taskId, questionIds } = await addTask(f, {
    quiz: true,
    questions: 2,
  });
  const student = f.t.withIdentity({ subject: "student-0" });
  const target = { taskId, studentId: f.studentIds[0] };
  const check = async (points: number[], comment: string) => {
    const total = points.reduce((a, b) => a + b);
    const { publication } = await student.query(
      api.courseGradebookPublications.getMyGrades,
      f.args,
    );
    expect(publication?.cells[0]).toMatchObject({ points: total, comment });
    expect(publication?.cells[0]).not.toHaveProperty("quizPoints");
    expect(
      await student.query(api.courseTaskGrades.get, { taskId }),
    ).toMatchObject({
      draft: null,
      published: { points: total, comment },
    });
    const review = await student.query(api.courseQuizzes.getReview, { taskId });
    expect(review?.scores).toEqual(
      questionIds.map((questionId, i) => ({ questionId, points: points[i] })),
    );
    expect(review?.comment).toBe(comment);
  };
  const first = await prepare(f);
  expect(
    await student.query(api.courseQuizzes.getReview, { taskId }),
  ).toBeNull();
  await f.teacher.mutation(api.courseGradebookPublications.publish, {
    publicationId: first,
  });
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
  await check([8, 8], "Latest review");
  const edit = {
    ...target,
    expectedVersion: 1,
    expectedGrading: grading,
    expectedSubmissionRevision: 1,
    scores: questionIds.map((questionId, i) => ({
      questionId,
      points: i ? 6 : 10,
    })),
    comment: "Correction",
    operationId: "edit",
  };
  await expect(
    f.teacher.mutation(api.courseQuizzes.saveReview, {
      ...edit,
      publish: true,
    }),
  ).rejects.toThrow("GRADEBOOK_CUT_PUBLISHED");
  await f.teacher.mutation(api.courseQuizzes.saveReview, edit);
  await check([8, 8], "Latest review");
  const cancelled = await prepare(f, "cancel");
  await check([8, 8], "Latest review");
  await f.teacher.mutation(api.courseGradebookPublications.cancel, {
    publicationId: cancelled,
  });
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
  await check([8, 8], "Latest review");
  await publishCut(f, "first", "corrected");
  await check([10, 6], "Correction");
  expect(await f.teacher.query(api.courseTaskGrades.get, target)).toMatchObject(
    { draft: null, published: { comment: "Correction" } },
  );
});

test("a legacy cut uses its exact grade revision and never a later private review", async () => {
  const f = await setup({ students: 1, columns: 0 });
  const { taskId, questionIds } = await addTask(f, { quiz: true });
  const review = (points: number, expectedVersion: number, publish: boolean) =>
    f.teacher.mutation(api.courseQuizzes.saveReview, {
      taskId,
      studentId: f.studentIds[0],
      expectedVersion,
      expectedSubmissionRevision: 1,
      expectedGrading: { ...grading, maxPoints: 10 },
      operationId: `edit-${expectedVersion}`,
      publish,
      scores: [{ questionId: questionIds[0], points }],
    });
  const student = f.t.withIdentity({ subject: "student-0" });
  const read = () => student.query(api.courseQuizzes.getReview, { taskId });
  const individual = await review(2, 1, true);
  const draft = await review(8, individual, false);
  expect((await read())?.scores[0].points).toBe(2);
  const publicationId = await publishCut(f, "first", "legacy");
  expect((await read())?.scores[0].points).toBe(8);
  const row = (await rows(f, publicationId)).page[0];
  await f.t.run(({ db }) =>
    db.patch("courseGradebookPublicationResults", row._id, {
      cells: row.cells.map((cell) => ({ ...cell, quizPoints: undefined })),
    }),
  );
  expect((await read())?.scores[0].points).toBe(8);
  await review(4, draft, false);
  expect(await read()).toBeNull();
  expect(
    (await student.query(api.courseTaskGrades.get, { taskId })).published
      ?.points,
  ).toBe(8);
});

test("automatic quizzes submitted after publication wait for the next cut update", async () => {
  const f = await setup({ students: 1, columns: 1 });
  await publishCut(f, "first", "official");
  const { taskId, gradeIds, recipientIds } = await addTask(f, {
    quiz: true,
    automatic: true,
    closed: false,
  });
  await f.t.run(async ({ db }) => {
    await db.delete("courseTaskGrades", gradeIds[0]);
    await db.patch("courseTaskRecipients", recipientIds[0], {
      submittedAt: undefined,
      submissionRevision: 0,
    });
  });
  await f.t.mutation(internal.courseQuizzes.close, {
    taskId,
    expectedDueAt: 1000,
  });
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
  const student = f.t.withIdentity({ subject: "student-0" });
  const read = () => student.query(api.courseTaskGrades.get, { taskId });
  expect(await read()).toMatchObject({ published: null, draft: null });
  expect(
    await student.query(api.courseQuizzes.getReview, { taskId }),
  ).toBeNull();
  const rows = await f.teacher.query(api.courseTaskSubmissions.listForTask, {
    taskId,
    paginationOpts: { cursor: null, numItems: 20 },
  });
  expect(rows.page[0].grade).toMatchObject({
    cutPublished: true,
    draft: { points: 10, source: "automatic" },
    published: null,
  });
  await publishCut(f, "first", "updated");
  expect((await read()).published).toMatchObject({
    points: 10,
    source: "automatic",
  });
  expect(
    (await student.query(api.courseQuizzes.getReview, { taskId }))?.scores[0]
      .points,
  ).toBe(10);
});

test("a late enrollment sees the activities but waits for the cut update in both views", async () => {
  const f = await setup({ students: 2, columns: 0, migrated: false });
  const { taskId } = await addTask(f, { quiz: true, automatic: true });
  await f.t.run(({ db }) =>
    db.patch("classes", f.classId, { students: [f.studentIds[0]] }),
  );
  await publishCut(f, "first", "official");
  await change(f, ({ db }) =>
    db.patch("classes", f.classId, { students: f.studentIds }),
  );
  const student = f.t.withIdentity({ subject: "student-1" });
  const read = () =>
    student.query(api.courseGradebookPublications.getMyGrades, f.args);
  expect(await read()).toMatchObject({
    publication: null,
    cells: [{ activityId: taskId, points: null }],
  });
  expect(
    (await student.query(api.courseTaskGrades.get, { taskId })).published,
  ).toBeNull();
  expect(
    await student.query(api.courseQuizzes.getReview, { taskId }),
  ).toBeNull();
  await publishCut(f, "first", "updated");
  expect((await read()).publication?.cells[0].points).toBe(10);
  expect(
    (await student.query(api.courseTaskGrades.get, { taskId })).published
      ?.points,
  ).toBe(10);
});

test("the submissions list pages through every official grade without repeating students", async () => {
  const f = await setup({ students: 12, columns: 0 });
  const { taskId } = await addTask(f);
  await publishCut(f, "first", "official");
  const page = (cursor: string | null) =>
    f.teacher.query(api.courseTaskSubmissions.listForTask, {
      taskId,
      paginationOpts: { cursor, numItems: 20 },
    });
  const first = await page(null);
  expect(first.isDone).toBe(false);
  const second = await page(first.continueCursor);
  expect(second.isDone).toBe(true);
  const students = [...first.page, ...second.page];
  expect(students.map((row) => row.studentId).sort()).toEqual(
    [...f.studentIds].sort(),
  );
  for (const row of students)
    expect(row.grade).toMatchObject({
      cutPublished: true,
      draft: null,
      published: { points: 14 },
    });
});

test("individual and bulk publishing cannot bypass a confirmed cut", async () => {
  const f = await setup({ students: 1, columns: 0 });
  const { taskId } = await addTask(f);
  const student = f.t.withIdentity({ subject: "student-0" });
  const read = () => student.query(api.courseTaskGrades.get, { taskId });
  expect((await read()).published?.points).toBe(4);
  await publishCut(f, "first", "official");
  const target = {
    taskId,
    studentId: f.studentIds[0],
    expectedGrading: grading,
    expectedSubmissionRevision: 1,
  };
  const version = await f.teacher.mutation(api.courseTaskGrades.saveDraft, {
    ...target,
    expectedVersion: 1,
    points: 0,
    operationId: "save",
  });
  expect((await read()).published?.points).toBe(14);
  expect(
    await f.teacher.query(api.courseTaskGrades.hasPublishableDrafts, {
      taskId,
    }),
  ).toBe(false);
  await expect(
    f.teacher.mutation(api.courseTaskGrades.publish, {
      ...target,
      expectedVersion: version,
      operationId: "direct",
    }),
  ).rejects.toThrow("GRADEBOOK_CUT_PUBLISHED");
  await expect(
    f.teacher.mutation(api.courseTaskGrades.publishAll, {
      taskId,
      operationId: "bulk",
    }),
  ).rejects.toThrow("GRADEBOOK_CUT_PUBLISHED");
  await publishCut(f, "first", "corrected");
  expect((await read()).published?.points).toBe(0);
  expect((await read()).published?.institutionalPoints).toBeUndefined();
});

test("discarding a graded upload keeps the published period and active review intact", async () => {
  const f = await setup({ students: 1, columns: 1, grouped: false });
  await f.teacher.mutation(api.courseGradebookPublications.publish, {
    publicationId: await prepare(f),
  });
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
  await prepare(f, "review");
  const overview = () =>
    f.teacher.query(api.courseGradebookPublications.getOverview, f.args);
  const upload = () =>
    f.teacher.mutation(api.courseTasks.create, {
      classId: f.classId,
      title: "Upload",
      grading: { maxPoints: 10 },
      gradingCategory: "assignment",
      draft: true,
    });
  const taskId = await upload();
  expect((await overview()).hasUnpublishedChanges).toBe(false);
  await f.teacher.mutation(api.courseTasks.discardUnpublished, { taskId });
  expect((await overview()).hasUnpublishedChanges).toBe(false);
  expect((await state(f)).latest?.status).toBe("ready");

  await f.teacher.mutation(api.courseTasks.publish, {
    taskId: await upload(),
    materialFileIds: [],
  });
  expect((await overview()).hasUnpublishedChanges).toBe(true);
  expect((await state(f)).latest?.status).toBe("failed");
});

test("removing a new empty column restores the published period without restoring an obsolete review", async () => {
  const f = await setup({ students: 2, columns: 1, grouped: false });
  await f.teacher.mutation(api.courseGradebookPublications.publish, {
    publicationId: await prepare(f),
  });
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
  const overview = () =>
    f.teacher.query(api.courseGradebookPublications.getOverview, f.args);
  await prepare(f, "review");
  const columnId = await f.teacher.mutation(api.courseGradebookColumns.create, {
    classId: f.classId,
    title: "Extra",
    category: "assignment",
    maxPoints: 20,
    expectedGrading: grading,
    operationId: "extra",
  });
  expect((await overview()).hasUnpublishedChanges).toBe(true);
  expect((await state(f)).latest?.status).toBe("failed");
  await f.teacher.mutation(api.courseGradebookColumns.remove, {
    columnId,
    expectedVersion: 0,
  });
  expect((await overview()).hasUnpublishedChanges).toBe(false);
  expect((await state(f)).latest?.status).toBe("failed");
});

test("moving a new column transfers the pending change between cuts", async () => {
  const f = await setup({ students: 1, columns: 1 });
  await addSecondCut(f);
  await publishCut(f, "first", "first");
  await publishCut(f, "second", "second");
  const pending = async () => {
    const { cuts } = await f.teacher.query(
      api.courseGradebookPublications.getOverview,
      f.args,
    );
    return cuts
      .filter((cut) => cut.hasUnpublishedChanges)
      .map((cut) => cut.groupId);
  };
  const columnId = await f.teacher.mutation(api.courseGradebookColumns.create, {
    classId: f.classId,
    title: "Extra",
    category: "assignment",
    maxPoints: 20,
    expectedGrading: grading,
    academicPeriodGroup: { periodId: f.periodId, groupId: "first", version: 0 },
    operationId: "extra",
  });
  expect(await pending()).toEqual(["first"]);
  await f.teacher.mutation(api.courseGradebookColumns.update, {
    columnId,
    title: "Extra",
    category: "assignment",
    maxPoints: 10,
    expectedGrading: { ...grading, maxPoints: 10 },
    academicPeriodGroup: {
      periodId: f.periodId,
      groupId: "second",
      version: 0,
    },
    expectedVersion: 0,
  });
  expect(await pending()).toEqual(["second"]);
  await f.teacher.mutation(api.courseGradebookColumns.remove, {
    columnId,
    expectedVersion: 1,
  });
  expect(await pending()).toEqual([]);
});

test("restoring the published title clears only the title change", async () => {
  const f = await setup({ students: 1, columns: 1 });
  await publishCut(f, "first", "initial");
  const [columnId] = f.columnIds;
  const overview = () =>
    f.teacher.query(api.courseGradebookPublications.getOverview, f.args);
  const rename = (title: string, expectedVersion: number) =>
    f.teacher.mutation(api.courseGradebookColumns.update, {
      columnId,
      title,
      category: "assignment",
      maxPoints: 20,
      academicPeriodGroup: {
        periodId: f.periodId,
        groupId: "first",
        version: 0,
      },
      expectedGrading: grading,
      expectedVersion,
    });
  await rename("New title", 0);
  expect((await overview()).hasUnpublishedChanges).toBe(true);
  await rename("Another title", 1);
  await rename("Column 0", 2);
  expect((await overview()).hasUnpublishedChanges).toBe(false);

  await rename("New title", 3);
  await f.teacher.mutation(api.courseGradebookColumns.saveGrade, {
    columnId,
    studentId: f.studentIds[0],
    points: 17,
    comment: "Correction",
    expectedVersion: 1,
    expectedColumnVersion: 4,
    operationId: "correction",
  });
  await rename("Column 0", 4);
  expect((await overview()).hasUnpublishedChanges).toBe(true);
});

test("reverting a category clears only that activity's change", async () => {
  const f = await setup({ students: 1, columns: 0 });
  const first = await addTask(f);
  const second = await addTask(f);
  await publishCut(f, "first", "initial");
  const overview = () =>
    f.teacher.query(api.courseGradebookPublications.getOverview, f.args);
  const setCategory = async (
    taskId: typeof first.taskId,
    category: GradingCategory,
  ) => {
    const task = await f.t.run(({ db }) => db.get("courseTasks", taskId));
    await f.teacher.mutation(api.courseGradebook.setActivityCategory, {
      taskId,
      category,
      expectedUpdatedAt: task!.updatedAt,
    });
  };
  await setCategory(first.taskId, "quiz");
  expect((await overview()).hasUnpublishedChanges).toBe(true);
  await setCategory(first.taskId, "assignment");
  expect((await overview()).hasUnpublishedChanges).toBe(false);

  await setCategory(first.taskId, "quiz");
  await setCategory(second.taskId, "quiz");
  await setCategory(first.taskId, "assignment");
  expect((await overview()).hasUnpublishedChanges).toBe(true);
  await setCategory(second.taskId, "assignment");
  expect((await overview()).hasUnpublishedChanges).toBe(false);
});

test("only enabling grading on an ungraded task changes the published period", async () => {
  const f = await setup({ students: 1, columns: 1, grouped: false });
  const publicationId = await prepare(f);
  await f.teacher.mutation(api.courseGradebookPublications.publish, {
    publicationId,
  });
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
  const overview = () =>
    f.teacher.query(api.courseGradebookPublications.getOverview, f.args);
  const taskId = await f.teacher.mutation(api.courseTasks.create, {
    classId: f.classId,
    title: "Reading",
    grading: null,
  });
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect((await overview()).hasUnpublishedChanges).toBe(false);
  const task = await f.t.run(({ db }) => db.get("courseTasks", taskId));
  await f.teacher.mutation(api.courseTasks.update, {
    taskId,
    grading: { maxPoints: 10 },
    gradingCategory: "assignment",
    expectedUpdatedAt: task!.updatedAt,
  });
  expect((await overview()).hasUnpublishedChanges).toBe(true);
});

test("an open quiz keeps comment-only corrections private and reviewable after publication", async () => {
  const f = await setup({ students: 1, columns: 0 });
  const { taskId, questionIds } = await addTask(f, {
    quiz: true,
    closed: false,
  });
  await f.t.run(({ db }) =>
    db.patch("courseTasks", taskId, { dueAt: Date.now() + 86_400_000 }),
  );
  const publicationId = await prepare(f);
  await f.teacher.mutation(api.courseGradebookPublications.publish, {
    publicationId,
  });
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
  const target = { taskId, studentId: f.studentIds[0] };
  await f.teacher.mutation(api.courseQuizzes.saveReview, {
    ...target,
    expectedVersion: 1,
    expectedGrading: { ...grading, maxPoints: 10 },
    expectedSubmissionRevision: 1,
    scores: [{ questionId: questionIds[0], points: 8 }],
    comment: "Correction",
    operationId: "edit",
    publish: false,
  });
  const [row] = await readReadiness(f, { ...f.args, studentIds: f.studentIds });
  expect(row.drafts).toMatchObject([
    {
      previous: { points: 8, comment: "Latest review" },
      score: { points: 8, publishedPoints: 8, comment: "Correction" },
    },
  ]);
  const student = f.t.withIdentity({ subject: "student-0" });
  expect(
    await student.query(api.courseTaskGrades.get, { taskId }),
  ).toMatchObject({
    draft: null,
    published: { points: 8, comment: "Latest review" },
  });
});

test.each([false, true])(
  "complete quiz grades can publish before closing without unlocking correct answers: automatic=%s",
  async (automatic) => {
    const f = await setup({ students: 1, columns: 0 });
    const task = await addTask(f, { quiz: true, closed: false, automatic });
    const dueAt = Date.now() + 86_400_000;
    await f.t.run(({ db }) => db.patch("courseTasks", task.taskId, { dueAt }));
    const readiness = await readReadiness(f, {
      ...f.args,
      studentIds: f.studentIds,
    });
    expect(readiness[0]).toMatchObject({ canPublish: true, issues: [] });
    expect(readiness[0].drafts).toHaveLength(automatic ? 0 : 1);
    const readTable = () =>
      f.teacher.query(api.courseGradebook.get, {
        ...f.args,
        studentIds: f.studentIds,
        pageIndex: 0,
        now: Date.now(),
      });
    const preview = await readTable();
    const before = preview.rows[0].scores[task.taskId];
    expect(before.availableAt).toBe(automatic ? dueAt : undefined);
    expect(before.points).toBe(automatic ? 10 : 8);
    const student = f.t.withIdentity({ subject: "student-0" });
    await expect(
      student.query(api.courseQuizzes.getReview, { taskId: task.taskId }),
    ).rejects.toThrow("QUIZ_REVIEW_LOCKED");
    const publicationId = await prepare(f);
    expect((await state(f)).latest?.status).toBe("ready");
    expect((await rows(f, publicationId)).page[0].canPublish).toBe(true);
    expect(
      await student.query(api.courseGradebookPublications.getMyGrades, {
        classId: f.classId,
        groupId: "first",
      }),
    ).toMatchObject({ publication: null });
    await f.teacher.mutation(api.courseGradebookPublications.publish, {
      publicationId,
    });
    const after = (await readTable()).rows[0].scores[task.taskId];
    expect(after.availableAt).toBeUndefined();
    expect(after.hasDraft).toBe(false);
    const official = await student.query(
      api.courseGradebookPublications.getMyGrades,
      { classId: f.classId, groupId: "first" },
    );
    expect(official.publication?.cells[0]).toMatchObject({
      activityId: task.taskId,
      points: automatic ? 10 : 8,
    });
    expect(official.publication?.cells[0]).not.toHaveProperty("quizPoints");
    expect(
      await student.query(api.courseTaskGrades.get, { taskId: task.taskId }),
    ).toMatchObject({
      draft: null,
      published: { points: automatic ? 10 : 8 },
    });
    expect(preview.rows[0].total).toEqual(official.publication?.total);
    await expect(
      student.query(api.courseQuizzes.getReview, { taskId: task.taskId }),
    ).rejects.toThrow("QUIZ_REVIEW_LOCKED");
    expect(
      (await f.t.run(({ db }) => db.get("courseTasks", task.taskId)))?.quiz
        ?.closedAt,
    ).toBeUndefined();
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
  },
);

test.each(["pending", "quiz_incomplete", "submission_changed"])(
  "an open quiz still blocks the cut when its grading needs attention: %s",
  async (issue) => {
    const f = await setup({ students: 1, columns: 0 });
    const task = await addTask(f, {
      quiz: true,
      closed: false,
      incomplete: issue === "quiz_incomplete",
      stale: issue === "submission_changed",
    });
    if (issue === "pending")
      await f.t.run(({ db }) =>
        db.patch("courseTaskGrades", task.gradeIds[0], {
          draft: undefined,
          published: undefined,
        }),
      );
    const result = await readReadiness(f, {
      ...f.args,
      studentIds: f.studentIds,
    });
    expect(result[0]).toMatchObject({
      canPublish: false,
      issues: [{ activityId: task.taskId, issue }],
    });
    const publicationId = await prepare(f);
    expect((await state(f)).latest?.status).toBe("blocked");
    await expect(
      f.teacher.mutation(api.courseGradebookPublications.publish, {
        publicationId,
      }),
    ).rejects.toThrow("GRADEBOOK_PUBLICATION_NOT_READY");
  },
);

test("the gradebook and quiz editor use the student's extended deadline", async () => {
  const f = await setup({ students: 1, columns: 0 });
  const { taskId, recipientIds } = await addTask(f, {
    quiz: true,
    automatic: true,
  });
  const dueAt = Date.now() + 86_400_000;
  await change(f, ({ db }) =>
    db.patch("courseTaskRecipients", recipientIds[0], {
      quizAccess: {
        operationId: "extension",
        availableAt: 1,
        dueAt,
        grantedAt: 1,
        grantedBy: f.teacherId,
        state: "open",
        openedAt: 1,
      },
    }),
  );
  const editor = await f.teacher.query(api.courseTaskGrades.get, {
    taskId,
    studentId: f.studentIds[0],
  });
  const table = await f.teacher.query(api.courseGradebook.get, {
    ...f.args,
    studentIds: f.studentIds,
    pageIndex: 0,
    now: Date.now(),
  });
  expect(editor.availableAt).toBe(dueAt);
  expect(table.rows[0].scores[taskId].availableAt).toBe(editor.availableAt);
});

test("quiz closures preserve ready reviews and official cut state while real grading changes remain tracked", async () => {
  const f = await setup({ students: 1, columns: 0 });
  const task = await addTask(f, { quiz: true, closed: false });
  const recipientId = task.recipientIds[0];
  await change(f, ({ db }) =>
    db.patch("courseTaskRecipients", recipientId, {
      quizAccess: {
        operationId: "extension",
        availableAt: 1,
        dueAt: 2000,
        grantedAt: 1,
        grantedBy: f.teacherId,
        state: "open",
        openedAt: 1,
      },
    }),
  );
  const publicationId = await prepare(f);
  expect((await state(f)).latest?.status).toBe("ready");
  await f.t.mutation(internal.courseQuizzes.close, {
    taskId: task.taskId,
    expectedDueAt: 1000,
  });
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect((await state(f)).latest?.status).toBe("ready");
  await f.teacher.mutation(api.courseGradebookPublications.publish, {
    publicationId,
  });
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
  const overview = () =>
    f.teacher.query(api.courseGradebookPublications.getOverview, f.args);
  expect((await overview()).hasUnpublishedChanges).toBe(false);
  await f.t.mutation(internal.courseQuizzes.closeAccess, {
    recipientId,
    operationId: "extension",
  });
  expect(
    (await f.t.run(({ db }) => db.get("courseTaskRecipients", recipientId)))
      ?.quizAccess?.state,
  ).toBe("closed");
  expect((await overview()).hasUnpublishedChanges).toBe(false);
  await change(f, async ({ db }) => {
    const grade = (await db.get("courseTaskGrades", task.gradeIds[0]))!;
    await db.patch("courseTaskGrades", grade._id, {
      version: grade.version + 1,
      draft: {
        ...grade.draft!,
        points: 7,
        quizScores: [{ questionId: task.questionIds[0], points: 7 }],
      },
    });
  });
  expect((await overview()).hasUnpublishedChanges).toBe(true);
});

test("large written quizzes load every student in bounded read batches without partial totals", async () => {
  const f = await setup({ students: 25, columns: 0 });
  const task = await addTask(f, { quiz: true, questions: 25 });
  const text = "界".repeat(10_000);
  await f.t.run(async ({ db }) => {
    for (const id of task.questionIds)
      await db.patch("courseQuizQuestions", id, { prompt: text });
  });
  for (const recipientId of task.recipientIds)
    await f.t.run(async ({ db }) => {
      const answers = await db
        .query("courseQuizAnswers")
        .withIndex("by_taskId_and_recipientId_and_questionId", (q) =>
          q.eq("taskId", task.taskId).eq("recipientId", recipientId),
        )
        .take(50);
      for (const answer of answers)
        await db.patch("courseQuizAnswers", answer._id, {
          answer: { kind: "text", text },
        });
    });
  const report = await f.teacher.query(api.courseGradebook.get, {
    ...f.args,
    studentIds: f.studentIds,
    pageIndex: 0,
    now: Date.now(),
  });
  expect(report.rows).toHaveLength(25);
  expect(report.cellBatches.length).toBeGreaterThan(0);
  expect(report.rows.every((row) => row.total.grade === null)).toBe(true);
  const batches = await Promise.all(
    report.cellBatches.map((cells) =>
      f.teacher.query(api.courseGradebook.getCells, {
        classId: f.classId,
        cells,
      }),
    ),
  );
  const completed = completeGradebookReport(report, batches);
  expect(completed.cellBatches).toEqual([]);
  expect(
    completed.rows.every(
      (row) => row.scores[task.taskId].points === 200 && row.total.grade === 4,
    ),
  ).toBe(true);
  expect(
    (await readReadiness(f, { ...f.args, studentIds: f.studentIds })).every(
      (row) => row.canPublish,
    ),
  ).toBe(true);
  expect((await state(f)).latest).toBeNull();
});

test("one student with several maximum-size quizzes is split across activities", async () => {
  const f = await setup({ students: 1, columns: 0 });
  for (let index = 0; index < 6; index++)
    await addTask(f, { quiz: true, questions: 50, text: "界".repeat(10_000) });
  const report = await f.teacher.query(api.courseGradebook.get, {
    ...f.args,
    studentIds: f.studentIds,
    pageIndex: 0,
    now: Date.now(),
  });
  expect(report.cellBatches).toHaveLength(5);
  expect(report.rows[0].total.grade).toBeNull();
  const completed = completeGradebookReport(
    report,
    await Promise.all(
      report.cellBatches.map((cells) =>
        f.teacher.query(api.courseGradebook.getCells, {
          classId: f.classId,
          cells,
        }),
      ),
    ),
  );
  expect(completed.rows[0].total).toMatchObject({
    grade: 4,
    percentage: 80,
    provisional: false,
  });
  expect(
    Object.values(completed.rows[0].scores).every(
      (score) => score.points === 400,
    ),
  ).toBe(true);
});

test("cell batches enforce course permissions, enrollment and read budgets", async () => {
  const f = await setup({ students: 2 });
  const cells = [{ studentId: f.studentIds[0], activityId: f.columnIds[0] }];
  for (const actor of [
    f.t,
    f.t.withIdentity({ subject: "outsider" }),
    f.t.withIdentity({ subject: "student-0" }),
  ])
    await expect(
      actor.query(api.courseGradebook.getCells, { classId: f.classId, cells }),
    ).rejects.toThrow();
  await expect(
    f.teacher.query(api.courseGradebook.getCells, {
      classId: f.classId,
      cells: [{ ...cells[0], studentId: f.outsiderId }],
    }),
  ).rejects.toThrow("INVALID_STUDENT");
  await expect(
    f.teacher.query(api.courseGradebook.getCells, {
      classId: f.classId,
      cells: Array(201).fill(cells[0]),
    }),
  ).rejects.toThrow("INVALID_GRADEBOOK_PAGE");
  const task = await addTask(f, { quiz: true, questions: 25 });
  await expect(
    f.teacher.query(api.courseGradebook.getCells, {
      classId: f.classId,
      cells: f.studentIds.map((studentId) => ({
        studentId,
        activityId: task.taskId,
      })),
    }),
  ).rejects.toThrow("INVALID_GRADEBOOK_PAGE");
});

test.each([true, false])(
  "deleting a student excludes their missing grade from new cuts and finals, migrated=%s",
  async (migrated) => {
    const f = await setup({ students: 2, columns: 1, migrated });
    await addSecondCut(f);
    const first = await publishCut(f, "second", "second");
    await prepare(f);
    const studentId = f.studentIds[0];
    await f.t.mutation(internal.users.deleteUserInternal, {
      userId: studentId,
    });
    expect((await state(f)).latest?.failure).toBe(
      "GRADEBOOK_PUBLICATION_CHANGED",
    );
    await f.t.run(async ({ db }) => {
      const grade = await db
        .query("courseGradebookGrades")
        .withIndex("by_columnId_and_studentId", (q) =>
          q.eq("columnId", f.columnIds[0]).eq("studentId", studentId),
        )
        .unique();
      await db.patch("courseGradebookGrades", grade!._id, {
        points: undefined,
      });
    });
    const report = await f.teacher.query(api.courseGradebook.get, {
      ...f.args,
      studentIds: f.studentIds,
      pageIndex: 0,
      now: 1,
    });
    expect(report.rows.map((row) => row.studentId)).toEqual([f.studentIds[1]]);
    const current = await publishCut(f, "first", "after-deletion");
    expect((await rows(f, current)).page.map((row) => row.studentId)).toEqual([
      f.studentIds[1],
    ]);
    expect((await rows(f, first)).page).toHaveLength(2);
    const final = await f.teacher.query(api.courseGradebookFinals.getState, {
      classId: f.classId,
    });
    expect(final.published?.processedStudents).toBe(1);
  },
);

test("a cut with no active students cannot be published", async () => {
  const f = await setup({ students: 1 });
  await f.t.mutation(internal.users.deleteUserInternal, {
    userId: f.studentIds[0],
  });
  await prepare(f);
  expect((await state(f)).latest).toMatchObject({
    status: "blocked",
    processedStudents: 0,
  });
});

async function closedCutCourse() {
  const f = await setup({ columns: 0 });
  vi.setSystemTime(Date.UTC(2027, 0, 5));
  await f.t.run(async ({ db }) => {
    await db.patch("academicPeriods", f.periodId, {
      startDate: "2026-08-19",
      endDate: "2027-05-28",
      groups: [
        { id: "first", name: "Q1", endDate: "2026-10-16", weightBps: 5000 },
        { id: "second", name: "Q3", endDate: "2027-05-28", weightBps: 5000 },
      ],
    });
    // Every weighted category stays empty in the closed cut.
    await db.patch("schools", f.schoolId, {
      gradingWeights: [
        { category: "assignment", weightBps: 4000 },
        { category: "quiz", weightBps: 6000 },
      ],
    });
  });
  return f;
}

test("a closed cut takes one final grade per student and publishes it without activities or categories", async () => {
  const f = await closedCutCourse();
  const read = () =>
    f.teacher.query(api.courseGradebook.get, {
      ...f.args,
      studentIds: f.studentIds,
      pageIndex: 0,
      now: Date.now(),
    });
  expect(await read()).toMatchObject({
    finalGradeOnly: true,
    finalGradeAvailable: true,
  });
  const [first, second, third] = f.studentIds;
  await f.teacher.mutation(api.courseGradebookColumns.saveFinalGrades, {
    ...f.args,
    groupId: "first",
    title: "Final grade",
    grades: [
      { studentId: first, points: 4.4 },
      { studentId: second, points: 0 },
    ],
  });
  const report = await read();
  expect(report).toMatchObject({
    finalGradeOnly: true,
    finalGradeAvailable: false,
  });
  expect(
    completeGradebookReport(report, []).rows.map(({ total }) => total.grade),
  ).toEqual([4.4, 0, null]);
  const readiness = () =>
    readReadiness(f, { ...f.args, studentIds: f.studentIds });
  expect((await readiness()).map((row) => row.canPublish)).toEqual([
    true,
    true,
    false,
  ]);
  await f.teacher.mutation(api.courseGradebookColumns.saveGrade, {
    columnId: report.activities[0].id as (typeof f.columnIds)[number],
    studentId: third,
    points: 3,
    comment: "",
    expectedVersion: 0,
    expectedColumnVersion: 0,
    operationId: "third",
  });
  const publicationId = await prepare(f);
  await f.teacher.mutation(api.courseGradebookPublications.publish, {
    publicationId,
  });
  expect(
    await f.t
      .withIdentity({ subject: "student-0" })
      .query(api.courseGradebookPublications.getMyGrades, f.args),
  ).toMatchObject({
    publication: {
      total: { grade: 4.4, provisional: false },
      activities: [{ title: "Final grade" }],
    },
  });
});

test("final grades are limited to empty closed cuts, staff of the course and valid enrolled grades", async () => {
  const f = await closedCutCourse();
  const [studentId] = f.studentIds;
  const args = {
    classId: f.classId,
    groupId: "first",
    title: "Final grade",
    grades: [{ studentId, points: 4 }],
  };
  const save = api.courseGradebookColumns.saveFinalGrades;
  await expect(
    f.teacher.mutation(save, { ...args, groupId: "second" }),
  ).rejects.toThrow("INVALID_TASK_PERIOD_GROUP");
  await expect(
    f.t.withIdentity({ subject: "outsider" }).mutation(save, args),
  ).rejects.toThrow("PERMISSION_DENIED");
  await expect(
    f.teacher.mutation(save, { ...args, grades: [{ studentId, points: 6 }] }),
  ).rejects.toThrow("INVALID_TASK_GRADE");
  await expect(
    f.teacher.mutation(save, {
      ...args,
      grades: [{ studentId: f.outsiderId, points: 4 }],
    }),
  ).rejects.toThrow("INVALID_STUDENT");
  const task = {
    classId: f.classId,
    title: "Essay",
    grading: { maxPoints: 5 },
    gradingCategory: "assignment",
  };
  const group = (groupId: string) => ({
    academicPeriodGroup: { periodId: f.periodId, groupId, version: 0 },
  });
  // Activities are refused even before the cut has its final grade.
  await expect(
    f.teacher.mutation(api.courseTasks.create, { ...task, ...group("first") }),
  ).rejects.toThrow("CUT_HAS_FINAL_GRADE");
  // A rejected list leaves nothing behind.
  expect(
    await f.t.run(({ db }) => db.query("courseGradebookColumns").collect()),
  ).toEqual([]);
  await f.teacher.mutation(save, args);
  await expect(f.teacher.mutation(save, args)).rejects.toThrow(
    "GRADEBOOK_CHANGED",
  );
  await f.teacher.mutation(api.courseTasks.create, {
    ...task,
    ...group("second"),
  });
});

test.each([true, false])(
  "a quiz that closes sends no review notice once its quarter is published (published=%s)",
  async (published) => {
    const f = await setup({ students: 1, columns: 0 });
    const { taskId } = await addTask(f, {
      quiz: true,
      closed: false,
      automatic: true,
    });
    if (published) await publishCut(f, "first", "initial");
    await f.t.mutation(internal.courseQuizzes.close, {
      taskId,
      expectedDueAt: 1000,
    });
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    const notices = await f.t.run(({ db }) =>
      db.query("systemNotifications").collect(),
    );
    expect(notices.map((notice) => notice.kind)).toEqual([
      published ? "gradebook_published" : "course_task_reviewed",
    ]);
  },
);
