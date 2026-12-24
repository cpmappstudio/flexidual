import { convexTest } from "convex-test";
import type { FunctionArgs } from "convex/server";
import { expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { modules } from "./test.setup";
import { syncCourseGradeAssignments } from "./model/courseAssignments";

async function setup(migrated = true) {
  const t = convexTest(schema, modules);
  const data = await t.run(async (ctx) => {
    const now = Date.now();
    const createUser = (name: string) =>
      ctx.db.insert("users", {
        clerkId: name,
        firstName: name,
        lastName: "Test",
        fullName: `${name} Test`,
        isActive: true,
        createdAt: now,
        externalPassword: "never-expose",
      });
    const teacherId = await createUser("teacher");
    const gradeTeacherId = await createUser("grade-teacher");
    const otherTeacherId = await createUser("other-teacher");
    const adminId = await createUser("admin");
    const studentId = await createUser("student");
    const otherStudentId = await createUser("other-student");
    const outsideStudentId = await createUser("outside-student");
    const schoolId = await ctx.db.insert("schools", {
      name: "School",
      slug: "school",
      timeZone: "America/Bogota",
      isActive: true,
      createdAt: now,
      createdBy: adminId,
    });
    const campusId = await ctx.db.insert("campuses", {
      schoolId,
      name: "Campus",
      slug: "campus",
      isActive: true,
      createdAt: now,
      createdBy: adminId,
    });
    const otherCampusId = await ctx.db.insert("campuses", {
      schoolId,
      name: "Other",
      slug: "other-campus",
      isActive: true,
      createdAt: now,
      createdBy: adminId,
    });
    for (const userId of [
      teacherId,
      gradeTeacherId,
      otherTeacherId,
      adminId,
      studentId,
      otherStudentId,
      outsideStudentId,
    ]) {
      const role =
        userId === adminId
          ? "admin"
          : [teacherId, gradeTeacherId, otherTeacherId].includes(userId)
            ? "teacher"
            : "student";
      await ctx.db.insert("roleAssignments", {
        userId,
        orgType: role === "admin" ? "school" : "campus",
        orgId:
          role === "admin"
            ? schoolId
            : userId === outsideStudentId
              ? otherCampusId
              : campusId,
        schoolId,
        role,
        gradeCode: role === "student" ? "05" : undefined,
        assignedAt: now,
        assignedBy: adminId,
      });
    }
    const curriculumId = await ctx.db.insert("curriculums", {
      schoolId,
      title: "Science",
      gradeCodes: ["05", "06"],
      isActive: true,
      createdAt: now,
      createdBy: adminId,
    });
    const academicPeriodId = await ctx.db.insert("academicPeriods", {
      schoolId,
      name: "Period",
      startDate: "2026-01-01",
      endDate: "2026-12-31",
      createdAt: now,
      createdBy: adminId,
    });
    const classId = await ctx.db.insert("classes", {
      name: "Science",
      campusId,
      schoolId,
      curriculumId,
      academicPeriodId,
      teacherId,
      gradeCode: "05",
      gradeAssignments: [
        { gradeCode: "05" },
        { gradeCode: "06", teacherId: gradeTeacherId },
      ],
      students: [studentId],
      enrollmentsMigratedAt: migrated ? now : undefined,
      isActive: true,
      createdAt: now,
      createdBy: adminId,
    });
    await syncCourseGradeAssignments(
      ctx,
      (await ctx.db.get("classes", classId))!,
    );
    if (migrated)
      await ctx.db.insert("classEnrollments", {
        classId,
        studentId,
        enrolledAt: now,
        enrolledBy: adminId,
      });
    const otherClassId = await ctx.db.insert("classes", {
      name: "Other Science",
      campusId,
      schoolId,
      curriculumId,
      teacherId: otherTeacherId,
      students: [studentId, otherStudentId],
      isActive: true,
      createdAt: now,
      createdBy: adminId,
    });
    const scheduleId = await ctx.db.insert("classSchedule", {
      classId,
      scheduledStart: now - 3_600_000,
      scheduledEnd: now - 1,
      roomName: "finished",
      status: "completed",
      sessionClosureStatus: "completed",
      createdAt: now,
      createdBy: teacherId,
    });
    const otherScheduleId = await ctx.db.insert("classSchedule", {
      classId: otherClassId,
      scheduledStart: now - 3_600_000,
      scheduledEnd: now - 1,
      roomName: "other-finished",
      status: "completed",
      sessionClosureStatus: "completed",
      createdAt: now,
      createdBy: otherTeacherId,
    });
    for (const id of [scheduleId, otherScheduleId])
      await ctx.db.insert("studentAttendanceRecords", {
        scheduleId: id,
        studentId,
        status: "present",
        confirmedBy: adminId,
        confirmedAt: now,
        lastUpdatedBy: adminId,
        lastUpdatedAt: now,
      });
    return {
      teacherId,
      gradeTeacherId,
      otherTeacherId,
      adminId,
      studentId,
      otherStudentId,
      outsideStudentId,
      campusId,
      otherCampusId,
      schoolId,
      classId,
      otherClassId,
      scheduleId,
      otherScheduleId,
    };
  });
  const teacher = t.withIdentity({ subject: "teacher" });
  return { t, data, teacher };
}

test.each([false, true])(
  "teacher roster and profiles use existing enrollments (migrated=%s)",
  async (migrated) => {
    const { t, data, teacher } = await setup(migrated);
    const list = {
      orgType: "campus" as const,
      orgId: data.campusId,
      role: "student" as const,
    };
    const roster = await teacher.query(api.users.getUsers, list);
    expect(roster.map(({ _id }) => _id)).toEqual([data.studentId]);
    expect(roster[0]).not.toHaveProperty("externalPassword");
    const target = { studentId: data.studentId, orgSlug: "campus" };
    expect(
      (
        await teacher.query(api.classes.getStudents, { classId: data.classId })
      ).map(({ _id }) => _id),
    ).toEqual([data.studentId]);
    const chat = await teacher.query(api.classes.getChatContext, {
      classId: data.classId,
    });
    expect(chat?.canModerate).toBe(true);
    expect(chat?.participants).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ _id: data.studentId, role: "student" }),
      ]),
    );
    const profile = await teacher.query(
      api.student.getStudentDashboardStats,
      target,
    );
    expect(profile?.student._id).toBe(data.studentId);
    expect(profile?.canEdit).toBe(false);
    expect(profile?.classes.map(({ classId }) => classId)).toEqual([
      data.classId,
    ]);
    const history = await teacher.query(
      api.student.listStudentAttendanceHistory,
      { ...target, paginationOpts: { numItems: 10, cursor: null } },
    );
    expect(history.page).toEqual([
      expect.objectContaining({
        scheduleId: data.scheduleId,
        canEditAttendance: true,
      }),
    ]);
    await teacher.mutation(api.schedule.updateAttendance, {
      scheduleId: data.scheduleId,
      studentId: data.studentId,
      status: "excused",
      excuseReason: "Medical",
    });
    await expect(
      teacher.mutation(api.schedule.updateAttendance, {
        scheduleId: data.otherScheduleId,
        studentId: data.studentId,
        status: "absent",
      }),
    ).rejects.toThrow("Unauthorized");
    await expect(
      teacher.query(internal.users.assertCanManageUsers, {
        orgType: "campus",
        orgId: data.campusId,
        roles: ["student"],
      }),
    ).rejects.toThrow("Unauthorized");
    for (const studentId of [data.otherStudentId, data.outsideStudentId]) {
      expect(
        await teacher.query(api.student.getStudentDashboardStats, {
          studentId,
          orgSlug: "campus",
        }),
      ).toBeNull();
      await expect(
        teacher.query(api.student.listStudentAttendanceHistory, {
          studentId,
          orgSlug: "campus",
          paginationOpts: { numItems: 10, cursor: null },
        }),
      ).rejects.toThrow("PERMISSION_DENIED");
      expect(
        await teacher.query(api.courseTasks.listMyPending, {
          studentId,
          orgSlug: "campus",
          now: Date.now(),
          classIds: [data.classId],
        }),
      ).toEqual([]);
    }
    const gradeTeacher = t.withIdentity({ subject: "grade-teacher" });
    expect(
      (await gradeTeacher.query(api.users.getUsers, list)).map(
        ({ _id }) => _id,
      ),
    ).toEqual([data.studentId]);
    expect(
      (await gradeTeacher.query(api.student.getStudentDashboardStats, target))
        ?.canEdit,
    ).toBe(false);
    const admin = t.withIdentity({ subject: "admin" });
    expect(
      (await admin.query(api.users.getUsers, list)).map(({ _id }) => _id),
    ).toEqual(expect.arrayContaining([data.studentId, data.otherStudentId]));
    expect(
      (await admin.query(api.student.getStudentDashboardStats, target))
        ?.canEdit,
    ).toBe(true);
    const context = await teacher.query(api.organizations.getStaffContext, {
      orgSlug: "campus",
    });
    expect(context).toMatchObject({
      canViewStudents: true,
      canViewPeople: false,
      canManagePeople: false,
    });
  },
);

test("a student profile shows teachers only the courses they teach", async () => {
  const { t, data } = await setup();
  const now = Date.now();
  await t.run(async (ctx) => {
    const base = { createdAt: now, createdBy: data.adminId };
    const principalId = await ctx.db.insert("users", {
      clerkId: "principal",
      firstName: "Principal",
      lastName: "Test",
      fullName: "Principal Test",
      isActive: true,
      createdAt: now,
    });
    // This principal also teaches one of the courses.
    await ctx.db.patch("classes", data.otherClassId, {
      gradeAssignments: [{ gradeCode: "05", teacherId: principalId }],
    });
    for (const role of ["principal", "teacher"] as const)
      await ctx.db.insert("roleAssignments", {
        userId: principalId,
        orgType: "campus",
        orgId: data.campusId,
        schoolId: data.schoolId,
        role,
        assignedAt: now,
        assignedBy: data.adminId,
      });
    for (const classId of [data.classId, data.otherClassId]) {
      await ctx.db.patch("classes", classId, { endDate: now + 86_400_000 });
      await ctx.db.insert("classSchedule", {
        ...base,
        classId,
        scheduledStart: now + 60_000,
        scheduledEnd: now + 120_000,
        roomName: `next-${classId}`,
        status: "scheduled",
      });
      await ctx.db.insert("classSchedule", {
        ...base,
        classId,
        scheduledStart: now - 7_200_000,
        scheduledEnd: now - 3_600_000,
        roomName: `unverified-${classId}`,
        status: "completed",
        sessionClosureStatus: "pending",
      });
      const taskId = await ctx.db.insert("courseTasks", {
        classId,
        createdBy: data.adminId,
        title: "Task",
        releasedAt: now - 1,
        allowLateSubmissions: true,
        updatedAt: now,
      });
      await ctx.db.insert("courseTaskRecipients", {
        taskId,
        classId,
        studentId: data.studentId,
        releasedAt: now - 1,
        assignedAt: now - 1,
        submissionRevision: 0,
      });
      for (const title of ["To grade", "Commented"]) {
        const submittedId = await ctx.db.insert("courseTasks", {
          classId,
          createdBy: data.adminId,
          title,
          grading:
            title === "To grade"
              ? { maxPoints: 10, scaleMax: 100, decimalPlaces: 0 }
              : undefined,
          releasedAt: now - 1,
          allowLateSubmissions: true,
          updatedAt: now,
        });
        await ctx.db.insert("courseTaskRecipients", {
          taskId: submittedId,
          classId,
          studentId: data.studentId,
          releasedAt: now - 1,
          assignedAt: now - 1,
          submittedAt: now - 1,
          submissionRevision: 1,
          ...(title === "Commented" && {
            feedback: {
              text: "Good",
              authorId: data.adminId,
              createdAt: now,
              updatedAt: now,
              forRevision: 1,
            },
          }),
        });
      }
      const missedId = await ctx.db.insert("classSchedule", {
        ...base,
        classId,
        scheduledStart: now - 90_000_000,
        scheduledEnd: now - 88_000_000,
        roomName: `missed-${classId}`,
        status: "completed",
        sessionClosureStatus: "completed",
      });
      await ctx.db.insert("studentAttendanceRecords", {
        scheduleId: missedId,
        studentId: data.studentId,
        status: "excused",
        excuseReason: "Trip",
        confirmedBy: data.adminId,
        confirmedAt: now,
        lastUpdatedBy: data.adminId,
        lastUpdatedAt: now,
      });
    }
    const eventId = await ctx.db.insert("events", {
      ...base,
      schoolId: data.schoolId,
      title: "Assembly",
      responsibleId: data.adminId,
      teacherIds: [],
      timeZone: "America/Bogota",
    });
    await ctx.db.insert("eventOccurrences", {
      ...base,
      eventId,
      schoolId: data.schoolId,
      scheduledStart: now + 60_000,
      scheduledEnd: now + 120_000,
      status: "scheduled",
      roomName: "assembly",
    });
  });
  const courses = [data.classId, data.otherClassId];
  const view = async (subject: string) => {
    const client = t.withIdentity({ subject });
    const target = { studentId: data.studentId, orgSlug: "campus" };
    const paginationOpts = { numItems: 10, cursor: null };
    const range = { from: now - 1, to: now + 3_600_000 };
    const stats = await client.query(api.student.getStudentDashboardStats, {
      ...target,
      now,
    });
    const [schedule, unverified, history, pendingTasks, events] =
      await Promise.all([
        client.query(api.student.getStudentDashboardSchedule, {
          ...target,
          ...range,
        }),
        client.query(api.student.listStudentPendingAttendance, {
          ...target,
          paginationOpts,
        }),
        client.query(api.student.listStudentAttendanceHistory, {
          ...target,
          paginationOpts,
        }),
        client.query(api.courseTasks.listMyPending, {
          ...target,
          now,
          // The browser sends this list, so it must not widen the access.
          classIds: courses,
        }),
        client.query(api.student.getStudentDashboardEvents, {
          ...target,
          ...range,
          scope: "school",
          paginationOpts,
        }),
      ]);
    const taskHistory = await Promise.all(
      courses.map((classId) =>
        client
          .query(api.courseTasks.listStudentTasksForClass, {
            ...target,
            classId,
            now,
            paginationOpts,
          })
          .then(
            ({ page }) => page.length,
            (error: Error) => {
              expect(error.message).toContain("PERMISSION_DENIED");
              return 0;
            },
          ),
      ),
    );
    const [home, reviewed, toGrade, grades, nextClasses, absences] =
      await Promise.all([
        client.query(api.courseTasks.listMyHomeTasks, {
          ...target,
          now,
          classIds: courses,
        }),
        client.query(api.courseTasks.listMyReviewed, target),
        client.query(api.courseTasks.listStudentToGrade, target),
        client.query(api.courseGradebookPublications.listMyGrades, target),
        client.query(api.student.listMyNextClasses, { ...target, from: now }),
        client.query(api.student.listStudentAbsences, target),
      ]);
    const ids = (rows: { classId: string }[]) =>
      courses.filter((id) => rows.some(({ classId }) => classId === id));
    return {
      courses: ids(stats!.classes),
      upcoming: stats!.upcomingLessons.length,
      unverifiedCount: stats!.overall.pendingVerification,
      attended: stats!.overall.attendanceCounts.present,
      schedule: courses.filter((id) =>
        schedule!.some(({ roomName }) => roomName === `next-${id}`),
      ),
      unverified: ids(unverified.page),
      history: ids(history.page),
      pendingTasks: ids(pendingTasks),
      taskHistory: courses.filter((_, index) => taskHistory[index] > 0),
      events: events.page.length,
      homeTasks: ids(home.pending),
      reviewed: ids(reviewed),
      toGrade: ids(toGrade),
      grades: ids(grades),
      nextClasses: ids(nextClasses),
      absences: ids(absences),
    };
  };
  const expected = (visible: typeof courses, events: number) => ({
    courses: visible,
    upcoming: visible.length,
    unverifiedCount: visible.length,
    attended: visible.length,
    schedule: visible,
    unverified: visible,
    history: visible,
    pendingTasks: visible,
    taskHistory: visible,
    events,
    homeTasks: visible,
    reviewed: visible,
    toGrade: visible,
    grades: visible,
    nextClasses: visible,
    absences: visible,
  });
  expect(await view("teacher")).toEqual(expected([data.classId], 0));
  expect(await view("grade-teacher")).toEqual(expected([data.classId], 0));
  expect(await view("other-teacher")).toEqual(expected([data.otherClassId], 0));
  for (const subject of ["principal", "admin"])
    expect(await view(subject)).toEqual(expected(courses, 1));
  // What is still to grade is only for the staff.
  expect(await view("student")).toEqual({
    ...expected(courses, 1),
    toGrade: [],
  });
  const target = { studentId: data.studentId, orgSlug: "campus" };
  for (const client of [t, t.withIdentity({ subject: "other-student" })]) {
    expect(
      await Promise.all([
        client.query(api.courseTasks.listMyReviewed, target),
        client.query(api.courseTasks.listStudentToGrade, target),
        client.query(api.courseGradebookPublications.listMyGrades, target),
        client.query(api.student.listMyNextClasses, { ...target, from: now }),
        client.query(api.student.listStudentAbsences, target),
      ]),
    ).toEqual([[], [], [], [], []]);
  }
  // A teacher of both courses sees both, and nothing beyond courses.
  await t.run((ctx) =>
    ctx.db.patch("classes", data.otherClassId, { teacherId: data.teacherId }),
  );
  expect(await view("teacher")).toEqual(expected(courses, 0));
});

test("teacher listing fails closed for other scopes, mixed roles and removed assignments", async () => {
  const { t, data, teacher } = await setup();
  const deniedRequests: FunctionArgs<typeof api.users.getUsers>[] = [
    {},
    { orgType: "campus" as const, orgId: data.campusId },
    {
      orgType: "campus" as const,
      orgId: data.campusId,
      roles: ["student", "teacher"],
    },
    {
      orgType: "campus" as const,
      orgId: data.otherCampusId,
      role: "student" as const,
    },
  ];
  for (const args of deniedRequests)
    await expect(teacher.query(api.users.getUsers, args)).rejects.toThrow(
      "PERMISSION_DENIED",
    );
  await t.run((ctx) =>
    ctx.db.patch("classes", data.classId, { teacherId: data.otherTeacherId }),
  );
  expect(
    await teacher.query(api.users.getUsers, {
      orgType: "campus",
      orgId: data.campusId,
      role: "student",
    }),
  ).toEqual([]);
  expect(
    await teacher.query(api.student.getStudentDashboardStats, {
      studentId: data.studentId,
      orgSlug: "campus",
    }),
  ).toBeNull();
});

test("removing enrollment or the teacher role revokes the student profile", async () => {
  const { t, data, teacher } = await setup();
  const target = { studentId: data.studentId, orgSlug: "campus" };
  await t.run(async (ctx) => {
    for await (const row of ctx.db
      .query("classEnrollments")
      .withIndex("by_class", (q) => q.eq("classId", data.classId))) {
      await ctx.db.delete("classEnrollments", row._id);
    }
  });
  expect(
    await teacher.query(api.student.getStudentDashboardStats, target),
  ).toBeNull();
  expect(
    await teacher.query(api.users.getUsers, {
      orgType: "campus",
      orgId: data.campusId,
      role: "student",
    }),
  ).toEqual([]);
  await t.run(async (ctx) => {
    await ctx.db.insert("classEnrollments", {
      classId: data.classId,
      studentId: data.studentId,
      enrolledAt: Date.now(),
      enrolledBy: data.adminId,
    });
    for await (const role of ctx.db
      .query("roleAssignments")
      .withIndex("by_user", (q) => q.eq("userId", data.teacherId))) {
      await ctx.db.delete("roleAssignments", role._id);
    }
  });
  expect(
    await teacher.query(api.student.getStudentDashboardStats, target),
  ).toBeNull();
  await expect(
    teacher.query(api.users.getUsers, {
      orgType: "campus",
      orgId: data.campusId,
      role: "student",
    }),
  ).rejects.toThrow("PERMISSION_DENIED");
});
