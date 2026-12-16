import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import type { Id } from "./_generated/dataModel";
import { api } from "./_generated/api";
import schema from "./schema";
import { modules } from "./test.setup";

afterEach(() => vi.useRealTimers());

const period = {
  name: "2027",
  startDate: "2027-01-01",
  endDate: "2027-01-10",
};
const groups = [
  { id: "first", name: " First term ", endDate: "2027-01-05", weightBps: 5000 },
  {
    id: "second",
    name: "Second term",
    endDate: period.endDate,
    weightBps: 5000,
  },
];

async function setup() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async ({ db }) => {
    const user = async (clerkId: string) =>
      db.insert("users", {
        clerkId,
        firstName: clerkId,
        lastName: "Test",
        fullName: clerkId,
        isActive: true,
        createdAt: Date.now(),
      });
    const adminId = await user("admin");
    const teacherId = await user("teacher");
    const principalId = await user("principal");
    const outsiderId = await user("outsider");
    const schoolId = await db.insert("schools", {
      name: "School",
      slug: "school",
      timeZone: "UTC",
      isActive: true,
      createdAt: Date.now(),
      createdBy: adminId,
    });
    const foreignSchoolId = await db.insert("schools", {
      name: "Foreign school",
      slug: "foreign",
      isActive: true,
      createdAt: Date.now(),
      createdBy: outsiderId,
    });
    const campusId = await db.insert("campuses", {
      schoolId,
      name: "Campus",
      slug: "campus",
      isActive: true,
      createdAt: Date.now(),
      createdBy: adminId,
    });
    for (const [userId, role, orgType, orgId, institution] of [
      [adminId, "admin", "school", schoolId, schoolId],
      [principalId, "principal", "campus", campusId, schoolId],
      [outsiderId, "admin", "school", foreignSchoolId, foreignSchoolId],
    ] as const)
      await db.insert("roleAssignments", {
        userId,
        role,
        orgType,
        orgId,
        schoolId: institution,
        assignedAt: Date.now(),
      });
    return {
      adminId,
      teacherId,
      principalId,
      schoolId,
      campusId,
      foreignSchoolId,
    };
  });
  return {
    t,
    ...ids,
    admin: t.withIdentity({ subject: "admin" }),
    teacher: t.withIdentity({ subject: "teacher" }),
    principal: t.withIdentity({ subject: "principal" }),
    outsider: t.withIdentity({ subject: "outsider" }),
  };
}

async function courseForPeriod(
  f: Awaited<ReturnType<typeof setup>>,
  academicPeriodId: Id<"academicPeriods">,
) {
  return f.t.run(async ({ db }) => {
    const curriculumId = await db.insert("curriculums", {
      title: "Math",
      schoolId: f.schoolId,
      isActive: true,
      createdAt: Date.now(),
      createdBy: f.adminId,
    });
    return db.insert("classes", {
      name: "Math",
      teacherId: f.teacherId,
      schoolId: f.schoolId,
      campusId: f.campusId,
      academicPeriodId,
      curriculumId,
      endDate: Date.parse(`${period.endDate}T23:59:59Z`),
      isActive: true,
      createdAt: Date.now(),
      createdBy: f.adminId,
    });
  });
}

async function groupedCourse() {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2027, 0, 2, 12));
  const f = await setup();
  const periodId = await f.admin.mutation(api.academicSettings.createPeriod, {
    schoolId: f.schoolId,
    ...period,
    groups,
  });
  const classId = await courseForPeriod(f, periodId);
  return {
    ...f,
    periodId,
    classId,
    selection: { periodId, groupId: "first", version: 0 },
  };
}

test("legacy numeric dates and ungrouped periods remain readable without a migration", async () => {
  const f = await setup();
  await f.t.run(({ db }) =>
    db.insert("academicPeriods", {
      ...period,
      startDate: Date.parse(period.startDate),
      endDate: Date.parse(period.endDate),
      schoolId: f.schoolId,
      createdAt: Date.now(),
      createdBy: f.adminId,
    }),
  );
  const result = await f.admin.query(api.academicSettings.get, {
    schoolId: f.schoolId,
  });
  expect(result?.periods[0]).toMatchObject(period);
  expect(result?.periods[0].groups).toBeUndefined();
});

test("creating a grouped period round-trips its stable identities and normalizes names", async () => {
  const f = await setup();
  const id = await f.admin.mutation(api.academicSettings.createPeriod, {
    schoolId: f.schoolId,
    ...period,
    groups,
  });
  const read = await f.admin.query(api.academicSettings.get, {
    schoolId: f.schoolId,
  });
  expect(read?.periods[0]).toMatchObject({
    _id: id,
    ...period,
    groups: [{ ...groups[0], name: "First term" }, groups[1]],
  });
});

test("the server rejects invalid partitions, names, identifiers and percentages atomically", async () => {
  const f = await setup();
  for (const invalid of [
    [],
    [{ ...groups[1], weightBps: 10000 }],
    [{ ...groups[0], id: "second" }, groups[1]],
    [{ ...groups[0], name: " " }, groups[1]],
    [{ ...groups[0], name: "x".repeat(101) }, groups[1]],
    [{ ...groups[0], endDate: "2026-12-31" }, groups[1]],
    [{ ...groups[0], endDate: period.endDate }, groups[1]],
    [groups[0], { ...groups[1], endDate: "2027-01-09" }],
    [groups[0], { ...groups[1], endDate: "2027-01-11" }],
    [groups[0], { ...groups[1], endDate: "2027-02-30" }],
    [{ ...groups[0], weightBps: 5000.1 }, groups[1]],
    [{ ...groups[0], weightBps: 4999 }, groups[1]],
  ])
    await expect(
      f.admin.mutation(api.academicSettings.createPeriod, {
        schoolId: f.schoolId,
        ...period,
        groups: invalid,
      }),
    ).rejects.toThrow("INVALID_ACADEMIC_PERIOD_GROUPS");
  expect(
    await f.t.run(({ db }) => db.query("academicPeriods").collect()),
  ).toHaveLength(0);
});

test("concurrent and old editors cannot erase groups or reinterpret their dates", async () => {
  const f = await setup();
  const id = await f.admin.mutation(api.academicSettings.createPeriod, {
    schoolId: f.schoolId,
    ...period,
    groups,
  });
  const changed = [
    { ...groups[0], name: "Renamed term", weightBps: 6000 },
    { ...groups[1], weightBps: 4000 },
  ];
  await f.admin.mutation(api.academicSettings.updatePeriod, {
    id,
    ...period,
    groups: changed,
    expectedGroupsVersion: 0,
  });
  await expect(
    f.admin.mutation(api.academicSettings.updatePeriod, {
      id,
      ...period,
      groups: null,
      expectedGroupsVersion: 0,
    }),
  ).rejects.toThrow("ACADEMIC_PERIOD_GROUPS_CHANGED");
  await f.admin.mutation(api.academicSettings.updatePeriod, {
    id,
    ...period,
    name: "Updated period name",
  });
  expect(
    await f.t.run(({ db }) => db.get("academicPeriods", id)),
  ).toMatchObject({
    name: "Updated period name",
    groups: changed,
    groupsVersion: 1,
  });
  await expect(
    f.admin.mutation(api.academicSettings.updatePeriod, {
      id,
      ...period,
      startDate: "2027-01-02",
    }),
  ).rejects.toThrow("ACADEMIC_PERIOD_GROUPS_CHANGED");
  await f.admin.mutation(api.academicSettings.updatePeriod, {
    id,
    ...period,
    groups: changed,
    expectedGroupsVersion: 1,
  });
  expect(
    (await f.t.run(({ db }) => db.get("academicPeriods", id)))?.groupsVersion,
  ).toBe(1);
  await f.admin.mutation(api.academicSettings.updatePeriod, {
    id,
    ...period,
    groups: null,
    expectedGroupsVersion: 1,
  });
  const disabled = await f.t.run(({ db }) => db.get("academicPeriods", id));
  expect(disabled?.groups).toBeUndefined();
  expect(disabled?.groupsVersion).toBe(2);
});

test("moving the implicit first start advances the version even when stored group ends are unchanged", async () => {
  const f = await setup();
  const id = await f.admin.mutation(api.academicSettings.createPeriod, {
    schoolId: f.schoolId,
    ...period,
    groups,
  });
  await f.admin.mutation(api.academicSettings.updatePeriod, {
    id,
    ...period,
    startDate: "2027-01-02",
    groups,
    expectedGroupsVersion: 0,
  });
  expect(
    (await f.t.run(({ db }) => db.get("academicPeriods", id)))?.groupsVersion,
  ).toBe(1);
  await expect(
    f.admin.mutation(api.academicSettings.updatePeriod, {
      id,
      ...period,
      groups,
      expectedGroupsVersion: 0,
    }),
  ).rejects.toThrow("ACADEMIC_PERIOD_GROUPS_CHANGED");
});

test("group-only updates do not change course scheduling or queue weekly refreshes", async () => {
  const f = await setup();
  const id = await f.admin.mutation(api.academicSettings.createPeriod, {
    schoolId: f.schoolId,
    ...period,
  });
  await courseForPeriod(f, id);
  const pending = () =>
    f.t.run(({ db }) => db.query("courseSessionWeekPending").collect());
  const before = await pending();
  await f.admin.mutation(api.academicSettings.updatePeriod, {
    id,
    ...period,
    groups,
    expectedGroupsVersion: 0,
  });
  expect(await pending()).toEqual(before);
  await expect(
    f.admin.mutation(api.academicSettings.updatePeriod, {
      id,
      ...period,
      endDate: "2027-01-11",
      groups: [groups[0], { ...groups[1], endDate: "2027-01-11" }],
      expectedGroupsVersion: 1,
    }),
  ).rejects.toThrow("ACADEMIC_PERIOD_IN_USE");
  expect(
    await f.admin.mutation(api.academicSettings.removePeriod, { id }),
  ).toEqual({ deleted: false });
});

test("institution administrators edit, principals read and foreign users cannot access groups", async () => {
  const f = await setup();
  const id = await f.admin.mutation(api.academicSettings.createPeriod, {
    schoolId: f.schoolId,
    ...period,
    groups,
  });
  expect(
    (
      await f.principal.query(api.academicSettings.get, {
        schoolId: f.schoolId,
      })
    )?.periods[0].groups,
  ).toHaveLength(2);
  for (const client of [f.principal, f.outsider])
    await expect(
      client.mutation(api.academicSettings.updatePeriod, {
        id,
        ...period,
        groups: null,
        expectedGroupsVersion: 0,
      }),
    ).rejects.toThrow("PERMISSION_DENIED");
  await expect(
    f.outsider.query(api.academicSettings.get, { schoolId: f.schoolId }),
  ).rejects.toThrow("PERMISSION_DENIED");
});

test("the existing authorized grading query supplies course-scoped groups and timezone", async () => {
  const f = await groupedCourse();
  const configuration = await f.teacher.query(
    api.academicSettings.getGradingForCourse,
    { classId: f.classId },
  );
  expect(configuration.periodGroups).toMatchObject({
    periodId: f.periodId,
    startDate: period.startDate,
    endDate: period.endDate,
    version: 0,
    timeZone: "UTC",
  });
  for (const subject of ["outsider", "student"])
    await expect(
      f.t
        .withIdentity({ subject })
        .query(api.academicSettings.getGradingForCourse, {
          classId: f.classId,
        }),
    ).rejects.toThrow();
});

test("assignments retain the chosen reference through temporary creation, publication and date edits", async () => {
  const f = await groupedCourse();
  const taskId = await f.teacher.mutation(api.courseTasks.create, {
    classId: f.classId,
    title: "Essay",
    draft: true,
    grading: { maxPoints: 100 },
    academicPeriodGroup: f.selection,
  });
  const reference = { periodId: f.periodId, groupId: "first" };
  expect(
    (await f.teacher.query(api.courseTasks.get, { taskId }))
      ?.academicPeriodGroup,
  ).toEqual(reference);
  await f.teacher.mutation(api.courseTasks.publish, {
    taskId,
    materialFileIds: [],
  });
  await f.teacher.mutation(api.courseTasks.update, {
    taskId,
    dueAt: Date.parse("2027-01-08T12:00Z"),
  });
  expect(
    (await f.teacher.query(api.courseTasks.get, { taskId }))
      ?.academicPeriodGroup,
  ).toEqual(reference);
});

test("quizzes accept an explicit choice even when their closing date is in another group", async () => {
  const f = await groupedCourse();
  const taskId = await f.teacher.mutation(api.courseQuizzes.create, {
    classId: f.classId,
    title: "Quiz",
    dueAt: Date.parse("2027-01-08T12:00Z"),
    durationMinutes: 10,
    questions: [{ kind: "text", prompt: "Explain", maxPoints: 10 }],
    academicPeriodGroup: f.selection,
  });
  expect(
    (await f.teacher.query(api.courseTasks.get, { taskId }))
      ?.academicPeriodGroup,
  ).toEqual({ periodId: f.periodId, groupId: "first" });
});

test("grouped gradable creation requires a choice and rejects stale or invalid choices before writing", async () => {
  const f = await groupedCourse();
  const args = {
    classId: f.classId,
    title: "Essay",
    grading: { maxPoints: 100 },
  };
  await expect(
    f.teacher.mutation(api.courseTasks.create, args),
  ).rejects.toThrow("TASK_PERIOD_GROUP_REQUIRED");
  await expect(
    f.teacher.mutation(api.courseQuizzes.create, {
      classId: f.classId,
      title: "Quiz",
      dueAt: Date.parse("2027-01-08T12:00Z"),
      durationMinutes: 10,
      questions: [{ kind: "text", prompt: "Explain", maxPoints: 10 }],
    }),
  ).rejects.toThrow("TASK_PERIOD_GROUP_REQUIRED");
  for (const [selection, code] of [
    [{ ...f.selection, version: 1 }, "ACADEMIC_PERIOD_GROUPS_CHANGED"],
    [{ ...f.selection, groupId: "missing" }, "INVALID_TASK_PERIOD_GROUP"],
  ] as const)
    await expect(
      f.teacher.mutation(api.courseTasks.create, {
        ...args,
        academicPeriodGroup: selection,
      }),
    ).rejects.toThrow(code);
  expect(
    await f.t.run(({ db }) => db.query("courseTasks").collect()),
  ).toHaveLength(0);
  expect(
    await f.t.run(({ db }) => db.query("courseQuizQuestions").collect()),
  ).toHaveLength(0);
});

test("group references are scoped by period even when institutions use the same group identifiers", async () => {
  const f = await groupedCourse();
  const foreignId = await f.outsider.mutation(
    api.academicSettings.createPeriod,
    {
      schoolId: f.foreignSchoolId,
      ...period,
      groups,
    },
  );
  await expect(
    f.teacher.mutation(api.courseTasks.create, {
      classId: f.classId,
      title: "Essay",
      grading: { maxPoints: 100 },
      academicPeriodGroup: { ...f.selection, periodId: foreignId },
    }),
  ).rejects.toThrow("ACADEMIC_PERIOD_GROUPS_CHANGED");
  await f.teacher.mutation(api.courseTasks.create, {
    classId: f.classId,
    title: "Essay",
    grading: { maxPoints: 100 },
    academicPeriodGroup: f.selection,
  });
  await f.outsider.mutation(api.academicSettings.updatePeriod, {
    id: foreignId,
    ...period,
    groups: null,
    expectedGroupsVersion: 0,
  });
  expect(
    (await f.t.run(({ db }) => db.get("academicPeriods", foreignId)))?.groups,
  ).toBeUndefined();
});

test("used groups cannot be removed or disabled, while renaming them preserves task associations", async () => {
  const f = await groupedCourse();
  const taskId = await f.teacher.mutation(api.courseTasks.create, {
    classId: f.classId,
    title: "Essay",
    grading: { maxPoints: 100 },
    academicPeriodGroup: f.selection,
  });
  for (const next of [null, [{ ...groups[0], id: "replacement" }, groups[1]]])
    await expect(
      f.admin.mutation(api.academicSettings.updatePeriod, {
        id: f.periodId,
        ...period,
        groups: next,
        expectedGroupsVersion: 0,
      }),
    ).rejects.toThrow("ACADEMIC_PERIOD_GROUP_IN_USE");
  await f.admin.mutation(api.academicSettings.updatePeriod, {
    id: f.periodId,
    ...period,
    groups: [
      { ...groups[0], name: "Renamed term" },
      { ...groups[1], id: "third" },
    ],
    expectedGroupsVersion: 0,
  });
  expect(
    (await f.teacher.query(api.courseTasks.get, { taskId }))
      ?.academicPeriodGroup,
  ).toEqual({ periodId: f.periodId, groupId: "first" });
});

test("non-gradable activities stay ungrouped; enabling grading asks for a choice and disabling clears it", async () => {
  const f = await groupedCourse();
  await expect(
    f.teacher.mutation(api.courseTasks.create, {
      classId: f.classId,
      title: "Material",
      academicPeriodGroup: f.selection,
    }),
  ).rejects.toThrow("TASK_NOT_GRADABLE");
  const taskId = await f.teacher.mutation(api.courseTasks.create, {
    classId: f.classId,
    title: "Material",
  });
  const task = (await f.teacher.query(api.courseTasks.get, { taskId }))!;
  await expect(
    f.teacher.mutation(api.courseTasks.update, {
      taskId,
      grading: { maxPoints: 100 },
    }),
  ).rejects.toThrow("TASK_PERIOD_GROUP_REQUIRED");
  await f.teacher.mutation(api.courseTasks.update, {
    taskId,
    grading: { maxPoints: 100 },
    academicPeriodGroup: f.selection,
    expectedUpdatedAt: task.updatedAt,
  });
  expect(
    (await f.teacher.query(api.courseTasks.get, { taskId }))
      ?.academicPeriodGroup,
  ).toEqual({ periodId: f.periodId, groupId: "first" });
  await f.teacher.mutation(api.courseTasks.update, { taskId, grading: null });
  expect(
    (await f.teacher.query(api.courseTasks.get, { taskId }))
      ?.academicPeriodGroup,
  ).toBeUndefined();
});

test("existing gradable activities cannot be reassigned or backfilled by a creation request", async () => {
  const f = await groupedCourse();
  const taskId = await f.teacher.mutation(api.courseTasks.create, {
    classId: f.classId,
    title: "Essay",
    grading: { maxPoints: 100 },
    academicPeriodGroup: f.selection,
  });
  const task = (await f.teacher.query(api.courseTasks.get, { taskId }))!;
  await expect(
    f.teacher.mutation(api.courseTasks.update, {
      taskId,
      academicPeriodGroup: { ...f.selection, groupId: "second" },
      expectedUpdatedAt: task.updatedAt,
    }),
  ).rejects.toThrow("TASK_PERIOD_GROUP_LOCKED");
  await expect(
    f.teacher.mutation(api.courseTasks.update, {
      taskId,
      academicPeriodGroup: f.selection,
      expectedUpdatedAt: task.updatedAt - 1,
    }),
  ).rejects.toThrow("TASK_PERIOD_GROUP_CHANGED");
  const legacyId = await f.t.run(({ db }) =>
    db.insert("courseTasks", {
      classId: f.classId,
      createdBy: f.teacherId,
      title: "Legacy essay",
      releasedAt: Date.now(),
      allowLateSubmissions: true,
      grading: { maxPoints: 100, scaleMax: 100, decimalPlaces: 2 },
      updatedAt: Date.now(),
    }),
  );
  await f.teacher.mutation(api.courseTasks.update, {
    taskId: legacyId,
    title: "Edited essay",
  });
  expect(
    (await f.teacher.query(api.courseTasks.get, { taskId: legacyId }))
      ?.academicPeriodGroup,
  ).toBeUndefined();
});

test("publication revalidates old temporary tasks when grouping was enabled during creation", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2027, 0, 2, 12));
  const f = await setup();
  const periodId = await f.admin.mutation(api.academicSettings.createPeriod, {
    schoolId: f.schoolId,
    ...period,
  });
  const classId = await courseForPeriod(f, periodId);
  expect(
    await f.teacher.query(api.academicSettings.getGradingForCourse, {
      classId,
    }),
  ).not.toHaveProperty("periodGroups");
  const taskId = await f.teacher.mutation(api.courseTasks.create, {
    classId,
    title: "Essay",
    grading: { maxPoints: 100 },
    draft: true,
  });
  await f.admin.mutation(api.academicSettings.updatePeriod, {
    id: periodId,
    ...period,
    groups,
    expectedGroupsVersion: 0,
  });
  await expect(
    f.teacher.mutation(api.courseTasks.publish, {
      taskId,
      materialFileIds: [],
    }),
  ).rejects.toThrow("TASK_PERIOD_GROUP_REQUIRED");
  expect(
    (await f.teacher.query(api.courseTasks.get, { taskId }))?.isDraft,
  ).toBe(true);
});

test("pending task cleanup keeps a period protected until its remaining references are deleted", async () => {
  const f = await groupedCourse();
  const taskId = await f.teacher.mutation(api.courseTasks.create, {
    classId: f.classId,
    title: "Temporary essay",
    draft: true,
    grading: { maxPoints: 100 },
    academicPeriodGroup: f.selection,
  });
  await f.t.run(({ db }) => db.delete("classes", f.classId));
  expect(
    await f.admin.mutation(api.academicSettings.removePeriod, {
      id: f.periodId,
    }),
  ).toEqual({ deleted: false });
  await f.teacher.mutation(api.courseTasks.discardUnpublished, { taskId });
  expect(
    await f.admin.mutation(api.academicSettings.removePeriod, {
      id: f.periodId,
    }),
  ).toEqual({ deleted: true });
});
