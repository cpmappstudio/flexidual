import rateLimiter from "@convex-dev/rate-limiter/test";
import { withoutSystemFields } from "convex-helpers";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { modules } from "./test.setup";

const policy = { scaleMax: 100, decimalPlaces: 1, defaultMaxPoints: 100 };
const weights = [
  { category: "quiz" as const, weightBps: 3000 },
  { category: "assignment" as const, weightBps: 3000 },
  { category: "custom:tests", name: "Tests", weightBps: 4000 },
];
const groups = [
  { id: "q1", name: "Quarter 1", endDate: "2026-10-16", weightBps: 2500 },
  { id: "q2", name: "Quarter 2", endDate: "2026-12-17", weightBps: 2500 },
  { id: "q3", name: "Quarter 3", endDate: "2027-03-12", weightBps: 2500 },
  { id: "q4", name: "Quarter 4", endDate: "2027-05-28", weightBps: 2500 },
];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2027, 2, 15, 18));
});
afterEach(() => vi.useRealTimers());

async function setup() {
  const t = convexTest(schema, modules);
  rateLimiter.register(t);
  const ids = await t.run(async ({ db }) => {
    const user = (name: string) =>
      db.insert("users", {
        clerkId: name,
        firstName: name,
        lastName: "Test",
        fullName: `${name} Test`,
        isActive: true,
        createdAt: 1,
      });
    const adminId = await user("admin");
    const principalId = await user("principal");
    const teacherId = await user("teacher");
    const studentId = await user("student");
    const otherId = await user("other");
    const base = { isActive: true, createdAt: 1, createdBy: adminId };
    const schoolId = await db.insert("schools", {
      name: "School",
      slug: "school",
      timeZone: "America/Tegucigalpa",
      gradingPolicy: policy,
      gradingWeights: weights,
      ...base,
    });
    const campusId = await db.insert("campuses", {
      schoolId,
      name: "Campus",
      slug: "campus",
      ...base,
    });
    await db.insert("institutionGrades", {
      schoolId,
      code: "07",
      name: "7th Grade",
      order: 7,
      createdAt: 1,
      createdBy: adminId,
    });
    for (const [userId, role] of [
      [adminId, "admin"],
      [principalId, "principal"],
      [teacherId, "teacher"],
      [studentId, "student"],
      [otherId, "student"],
    ] as const)
      await db.insert("roleAssignments", {
        userId,
        role,
        orgType: role === "admin" ? "school" : "campus",
        orgId: role === "admin" ? schoolId : campusId,
        schoolId,
        gradeCode: role === "student" ? "07" : undefined,
        assignedAt: 1,
        assignedBy: adminId,
      });
    const curriculumId = await db.insert("curriculums", {
      schoolId,
      title: "Curriculum",
      ...base,
    });
    const periodId = await db.insert("academicPeriods", {
      schoolId,
      name: "2026-2027",
      startDate: "2026-08-17",
      endDate: "2027-05-28",
      groups,
      groupsVersion: 0,
      createdAt: 1,
      createdBy: adminId,
    });
    const course = async (name: string) => {
      const classId = await db.insert("classes", {
        schoolId,
        campusId,
        curriculumId,
        academicPeriodId: periodId,
        name,
        teacherId,
        enrollmentsMigratedAt: 1,
        ...base,
      });
      await db.insert("classEnrollments", {
        classId,
        studentId,
        enrolledAt: 1,
        enrolledBy: adminId,
      });
      return classId;
    };
    return {
      schoolId,
      studentId,
      teacherId,
      periodId,
      scienceId: await course("Science 7"),
      mathId: await course("Math 7"),
    };
  });
  let operation = 0;
  /** Publishes a cut: with activities, or only its final grade. */
  const publish = (
    classId: Id<"classes">,
    groupId: string,
    grade: number,
    activities: [category: string, points: number, maxPoints: number][] = [],
  ) =>
    t.run(async ({ db }) => {
      const operationId = `publish-${++operation}`;
      const columns = await Promise.all(
        (activities.length ? activities : [["final", grade, 100] as const]).map(
          async ([category, points, maxPoints], index) => {
            const grading = { maxPoints, scaleMax: 100, decimalPlaces: 1 };
            const title = `${category} ${index}`;
            const id = await db.insert("courseGradebookColumns", {
              classId,
              schoolId: ids.schoolId,
              title,
              category,
              grading,
              academicPeriodGroup: { periodId: ids.periodId, groupId },
              version: 0,
              operationId: `${operationId}-${index}`,
              createdAt: 1,
              createdBy: ids.teacherId,
            });
            return {
              points,
              activity: {
                id,
                source: "manual" as const,
                title,
                category,
                grading,
                // The last one is the earliest.
                startAt: Date.UTC(2027, 1, 20 - index),
              },
            };
          },
        ),
      );
      const publicationId = await db.insert("courseGradebookPublications", {
        classId,
        schoolId: ids.schoolId,
        periodId: ids.periodId,
        groupId,
        context: {
          className: "Course",
          periodName: null,
          groupName: groupId,
          policy,
          weights,
        },
        activities: columns.map(({ activity }) => activity),
        operationId,
        createdBy: ids.teacherId,
        createdAt: 1,
        status: "published",
        batch: 1,
        legacyOffset: 0,
        processedStudents: 1,
        blockedStudents: 0,
        revision: operation,
        publishedBy: ids.teacherId,
        publishedAt: Date.now(),
      });
      await db.insert("courseGradebookPublicationResults", {
        publicationId,
        studentId: ids.studentId,
        studentName: "student Test",
        cells: columns.map(({ activity, points }) => ({
          activityId: activity.id,
          assigned: true,
          points,
          version: 1,
        })),
        complete: true,
        canPublish: true,
        total: { percentage: grade, grade, provisional: false },
      });
      return publicationId;
    });
  const as = (subject: string) => t.withIdentity({ subject });
  const target = { studentId: ids.studentId, orgSlug: "campus" };
  return {
    t,
    ...ids,
    publish,
    target,
    cut: (groupId: string) => ({ ...target, periodId: ids.periodId, groupId }),
    admin: as("admin"),
    principal: as("principal"),
    teacher: as("teacher"),
    student: as("student"),
    other: as("other"),
  };
}

test("administration generates, the student sees it, and nobody else does", async () => {
  const f = await setup();
  await f.publish(f.mathId, "q1", 90);
  await f.publish(f.scienceId, "q1", 88.5);
  expect(await f.student.query(api.gradeReports.list, {})).toMatchObject([
    { name: "Quarter 1", isFinal: false, report: null, grades: null },
    { name: "Quarter 2" },
    { name: "Quarter 3" },
    { name: "Quarter 4", isFinal: true },
  ]);
  const reportId = await f.principal.mutation(
    api.gradeReports.generate,
    f.cut("q1"),
  );
  const [first] = await f.student.query(api.gradeReports.list, {});
  expect(first.report).toEqual({ id: reportId, generatedAt: Date.now() });
  const own = await f.student.query(api.gradeReports.get, { reportId });
  expect(own?.content).toMatchObject({
    schoolName: "School",
    campusName: "Campus",
    studentName: "student Test",
    gradeName: "7th Grade",
    cutIndex: 0,
    courses: [
      {
        name: "Math 7",
        teacherName: "teacher Test",
        grades: [{ grade: 90, decimalPlaces: 1 }],
        final: null,
      },
      { name: "Science 7", grades: [{ grade: 88.5 }] },
    ],
  });
  expect(
    await f.admin.query(api.gradeReports.get, { ...f.target, reportId }),
  ).toEqual(own);

  expect(await f.teacher.query(api.gradeReports.list, f.target)).toEqual([]);
  for (const outsider of [f.teacher, f.other]) {
    expect(
      await outsider.query(api.gradeReports.get, { ...f.target, reportId }),
    ).toBeNull();
    expect(await outsider.query(api.gradeReports.get, { reportId })).toBeNull();
  }
  for (const client of [f.teacher, f.student, f.other]) {
    await expect(
      client.mutation(api.gradeReports.generate, f.cut("q1")),
    ).rejects.toThrow("PERMISSION_DENIED");
    await expect(
      client.query(api.gradeReports.preview, f.cut("q1")),
    ).rejects.toThrow("PERMISSION_DENIED");
  }
});

test("a report waits for the cut to end and for every grade", async () => {
  const f = await setup();
  await expect(
    f.admin.mutation(api.gradeReports.generate, f.cut("q1")),
  ).rejects.toThrow("GRADE_REPORT_INCOMPLETE");
  await f.publish(f.mathId, "q1", 90);
  await expect(
    f.admin.mutation(api.gradeReports.generate, f.cut("q1")),
  ).rejects.toThrow("GRADE_REPORT_INCOMPLETE");
  await f.publish(f.scienceId, "q1", 80);
  await f.admin.mutation(api.gradeReports.generate, f.cut("q1"));
  await expect(
    f.admin.mutation(api.gradeReports.generate, f.cut("q4")),
  ).rejects.toThrow("GRADE_REPORT_CUT_OPEN");
  await expect(
    f.admin.mutation(api.gradeReports.generate, f.cut("gone")),
  ).rejects.toThrow("ACADEMIC_PERIOD_GROUPS_CHANGED");
});

test("the detail has the applied weights, averages and activities by date", async () => {
  const f = await setup();
  await f.publish(f.mathId, "q3", 90, [
    ["custom:tests", 45, 50],
    ["custom:tests", 80, 100],
    ["quiz", 97, 100],
  ]);
  const { content } = await f.admin.query(
    api.gradeReports.preview,
    f.cut("q3"),
  );
  const [math, science] = content.courses;
  expect(math.grades).toEqual([null, null, { grade: 90, decimalPlaces: 1 }]);
  // Assignments have no activities, so their 30 % is shared out.
  expect(math.categories).toMatchObject([
    { category: "quiz", share: 3 / 7, average: { grade: 97 } },
    {
      category: "custom:tests",
      name: "Tests",
      share: 4 / 7,
      average: { grade: 85 },
      activities: [
        { title: "custom:tests 1", points: 80, maxPoints: 100 },
        { title: "custom:tests 0", points: 45, maxPoints: 50 },
      ],
    },
  ]);
  expect(science).toMatchObject({ grades: [null, null, null], categories: [] });
});

test("a cut with only its final grade has no detail", async () => {
  const f = await setup();
  await f.publish(f.mathId, "q2", 90);
  const { content } = await f.admin.query(
    api.gradeReports.preview,
    f.cut("q2"),
  );
  expect(content.courses[0]).toMatchObject({
    grades: [null, { grade: 90 }],
    categories: [],
  });
});

test("a grade published later changes nothing until the report is updated", async () => {
  const f = await setup();
  const state = async () =>
    (await f.admin.query(api.gradeReports.list, f.target))[0];
  await f.publish(f.mathId, "q1", 90);
  expect((await state()).grades).toEqual({
    published: 1,
    missing: [{ name: "Science 7", teacherName: "teacher Test" }],
    changed: [],
  });
  await f.publish(f.scienceId, "q1", 80);
  const reportId = await f.admin.mutation(
    api.gradeReports.generate,
    f.cut("q1"),
  );
  // Neither the same grade again, a new name nor a later cut change it.
  await f.publish(f.mathId, "q1", 90);
  await f.publish(f.mathId, "q2", 70);
  await f.t.run(({ db }) => db.patch(f.mathId, { name: "Math 7B" }));
  expect((await state()).grades?.changed).toEqual([]);

  await f.publish(f.scienceId, "q1", 85);
  expect((await state()).grades).toMatchObject({
    published: 2,
    missing: [],
    changed: ["Science 7"],
  });
  const read = async () =>
    (await f.student.query(api.gradeReports.get, { reportId }))?.content
      .courses;
  expect((await read())?.[1].grades).toMatchObject([{ grade: 80 }]);

  vi.advanceTimersByTime(60_000);
  expect(await f.admin.mutation(api.gradeReports.generate, f.cut("q1"))).toBe(
    reportId,
  );
  expect((await read())?.[1].grades).toMatchObject([{ grade: 85 }]);
  expect(await state()).toMatchObject({
    report: { id: reportId, generatedAt: Date.now() },
    grades: { changed: [] },
  });
});

test("the last cut's report needs the final grades too", async () => {
  const f = await setup();
  vi.setSystemTime(Date.UTC(2027, 5, 2, 18));
  const cutGrades = { q1: 90, q2: 92, q3: 91.6, q4: 94 };
  for (const [groupId, grade] of Object.entries(cutGrades).slice(0, 3))
    await f.publish(f.mathId, groupId, grade);
  const trigger = await f.publish(f.mathId, "q4", 94);
  await f.publish(f.scienceId, "q4", 80);
  await f.t.run(async ({ db }) => {
    const finalId = await db.insert("courseGradebookFinals", {
      classId: f.mathId,
      triggerPublicationId: trigger,
      context: (await db.get(trigger))!.context,
      sources: [],
      status: "published",
      sourcesComplete: true,
      legacyOffset: 0,
      processedStudents: 1,
      batch: 1,
      createdAt: 1,
      publishedAt: 1,
    });
    await db.insert("courseGradebookFinalResults", {
      finalId,
      studentId: f.studentId,
      studentName: "student Test",
      contributions: Object.entries(cutGrades).map(([groupId, grade]) => ({
        groupId,
        grade,
        scaleMax: 100,
      })),
      total: { percentage: 91.9, grade: 91.9 },
    });
  });
  const cuts = await f.admin.query(api.gradeReports.list, f.target);
  expect(cuts[3].grades).toMatchObject({
    published: 2,
    missing: [{ name: "Science 7" }],
  });
  await expect(
    f.admin.mutation(api.gradeReports.generate, f.cut("q4")),
  ).rejects.toThrow("GRADE_REPORT_INCOMPLETE");
  const { content } = await f.admin.query(
    api.gradeReports.preview,
    f.cut("q4"),
  );
  expect(content.courses.map(({ final }) => final?.grade)).toEqual([
    91.9,
    undefined,
  ]);
  const third = await f.admin.query(api.gradeReports.preview, f.cut("q3"));
  expect(third.content.courses[0].final).toBeNull();

  // The corrected cut waits for the final that includes it.
  const finals = async () =>
    (await f.student.query(api.courseGradebookPublications.listMyGrades, {}))
      .filter(({ classId }) => classId === f.mathId)
      .map(({ cuts, final }) => [cuts[1].result?.grade, final?.grade]);
  expect(await finals()).toEqual([[92, 91.9]]);
  await f.publish(f.mathId, "q2", 80);
  expect(await finals()).toEqual([[80, undefined]]);
  const [, , , last] = await f.admin.query(api.gradeReports.list, f.target);
  expect(last.grades?.missing.map(({ name }) => name)).toEqual([
    "Math 7",
    "Science 7",
  ]);
});

test("a course with another institution's period does not break the rest", async () => {
  const f = await setup();
  await f.publish(f.mathId, "q1", 90);
  await f.t.run(async ({ db }) => {
    const school = withoutSystemFields((await db.get(f.schoolId))!);
    const schoolId = await db.insert("schools", { ...school, slug: "other" });
    const academicPeriodId = await db.insert("academicPeriods", {
      schoolId,
      name: "Other",
      startDate: "2026-08-17",
      endDate: "2027-05-28",
      groups,
      createdAt: 1,
      createdBy: f.teacherId,
    });
    await db.patch(f.scienceId, { academicPeriodId });
  });
  const grades = await f.student.query(
    api.courseGradebookPublications.listMyGrades,
    {},
  );
  expect(
    grades.find(({ classId }) => classId === f.mathId)?.cuts[0].result?.grade,
  ).toBe(90);
  expect(grades.find(({ classId }) => classId === f.scienceId)?.cuts).toEqual(
    [],
  );
  const reports = await f.admin.query(api.gradeReports.list, f.target);
  expect(reports).toHaveLength(4);
  expect(reports[0].grades).toMatchObject({ published: 1, missing: [] });
});

test("a report uses the time zone of the campus, not of a course", async () => {
  const f = await setup();
  await f.t.run(async ({ db }) => {
    await db.patch(f.mathId, { timeZone: "Asia/Tokyo" });
    const campus = (await db.get(f.scienceId))!.campusId!;
    await db.patch(campus, { timeZone: "America/Bogota" });
  });
  await f.publish(f.mathId, "q1", 90);
  const { content } = await f.admin.query(
    api.gradeReports.preview,
    f.cut("q1"),
  );
  expect(content.timeZone).toBe("America/Bogota");
});

test("a report stays available after the student leaves its courses", async () => {
  const f = await setup();
  await f.publish(f.mathId, "q1", 90);
  await f.publish(f.scienceId, "q1", 80);
  await f.admin.mutation(api.gradeReports.generate, f.cut("q1"));
  await f.t.run(async ({ db }) => {
    await db.patch(f.mathId, { isActive: false });
    await db.patch(f.scienceId, { isActive: false });
  });
  expect(await f.student.query(api.gradeReports.list, {})).toMatchObject([
    { name: "Quarter 1", periodName: "2026-2027", report: {}, grades: null },
  ]);
});

test("a new institution does not see the reports of the former one", async () => {
  const f = await setup();
  await f.publish(f.mathId, "q1", 90);
  await f.publish(f.scienceId, "q1", 80);
  const reportId = await f.admin.mutation(
    api.gradeReports.generate,
    f.cut("q1"),
  );
  await f.t.run(async ({ db }) => {
    const school = withoutSystemFields((await db.get(f.schoolId))!);
    const schoolId = await db.insert("schools", { ...school, slug: "new" });
    const campusId = await db.insert("campuses", {
      schoolId,
      name: "New campus",
      slug: "new-campus",
      isActive: true,
      createdAt: 1,
      createdBy: f.teacherId,
    });
    const roles = await db.query("roleAssignments").collect();
    for (const role of roles)
      if (role.userId === f.studentId)
        await db.patch(role._id, { orgId: campusId, schoolId });
    const teacher = withoutSystemFields((await db.get(f.teacherId))!);
    const userId = await db.insert("users", {
      ...teacher,
      clerkId: "newAdmin",
    });
    await db.insert("roleAssignments", {
      userId,
      role: "admin",
      orgType: "school",
      orgId: schoolId,
      schoolId,
      assignedAt: 1,
      assignedBy: f.teacherId,
    });
  });
  const newAdmin = f.t.withIdentity({ subject: "newAdmin" });
  const target = { ...f.target, orgSlug: "new-campus" };
  expect(await newAdmin.query(api.gradeReports.list, target)).toEqual([]);
  expect(
    await newAdmin.query(api.gradeReports.get, { ...target, reportId }),
  ).toBeNull();
  expect(await f.student.query(api.gradeReports.list, {})).toMatchObject([
    { name: "Quarter 1", report: { id: reportId } },
  ]);
  expect(
    await f.student.query(api.gradeReports.get, { reportId }),
  ).not.toBeNull();
});

test("only the institution's administration changes its logo", async () => {
  const f = await setup();
  const bytes = Uint8Array.from(
    atob(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
    ),
    (character) => character.charCodeAt(0),
  );
  const upload = (client: typeof f.admin, type = "image/png") => {
    const body = new Blob([bytes], { type });
    return client.fetch(`/school-logo?schoolId=${f.schoolId}`, {
      method: "POST",
      body,
      headers: { "Content-Type": type, "X-File-Size": String(body.size) },
    });
  };
  for (const client of [f.principal, f.teacher, f.student])
    expect((await upload(client)).status).toBe(400);
  // Neither another format nor a file that is not what it says.
  expect((await upload(f.admin, "image/webp")).status).toBe(400);
  expect((await upload(f.admin, "image/jpeg")).status).toBe(400);
  const files = () =>
    f.t.run(({ db }) => db.system.query("_storage").collect());
  expect(await files()).toHaveLength(0);
  expect((await upload(f.admin)).status).toBe(200);
  expect((await upload(f.admin)).status).toBe(200);
  // The previous logo is not kept.
  expect(await files()).toHaveLength(1);
  const logoUrl = await f.admin.query(api.schools.getLogoUrl, {
    id: f.schoolId,
  });
  expect(logoUrl).toBeTruthy();
  await f.publish(f.mathId, "q1", 90);
  expect(
    await f.admin.query(api.gradeReports.preview, f.cut("q1")),
  ).toMatchObject({ logoUrl });
});
