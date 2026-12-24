import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import workflow from "@convex-dev/workflow/test";
import type { WorkflowId } from "@convex-dev/workflow";
import rateLimiter from "@convex-dev/rate-limiter/test";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { modules } from "./test.setup";
import {
  encryptSession,
  encryptCredentials,
  decryptCredentials,
  decryptSession,
} from "../lib/abeka/encryption";
import * as loginProbe from "../lib/abeka/login-probe";
import {
  ABEKA_MANUAL_SYNC_INTERVAL_MS,
  ABEKA_MAX_AUTOMATIC_RECOVERIES,
  ABEKA_RECOVERY_DELAY_MS,
} from "../lib/abeka/request-policy";
import {
  setAbekaNextSync,
  refreshAbekaSchedule,
  selectAbekaPeriod,
  sameAbekaSyncDay,
} from "./model/abekaScheduling";
import type { AbekaSchedule } from "../lib/abeka/schedule";
import { startAbekaSync } from "./abeka";

async function finishCurrentSync(
  t: Awaited<ReturnType<typeof setup>>["t"],
  maxIterations = 100,
) {
  let advanced = 0;
  // convex-test supports this bound at runtime but omits it from its declarations.
  const finish = t.finishAllScheduledFunctions as (
    advanceTimers: () => void,
    maxIterations: number,
  ) => Promise<void>;
  await finish(() => {
    advanced += 1_000;
    // Pump short workflow timers, never jump forward to the recurring weekly job.
    if (advanced > 3_600_000) throw new Error("Current sync did not settle");
    vi.advanceTimersByTime(1_000);
  }, maxIterations);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const dailySchedule: AbekaSchedule = {
  mode: "weekdays",
  time: "08:00",
  weekday: 1,
  stopAtPeriodEnd: true,
};
async function scheduleSetup() {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-25T12:00:00Z")); // Friday, 7 AM in Bogota.
  const fixture = await setup();
  await fixture.t.run((ctx) =>
    ctx.db.patch(fixture.schoolId, { timeZone: "America/Bogota" }),
  );
  const periodId = await fixture.adminClient.mutation(
    api.academicSettings.createPeriod,
    {
      schoolId: fixture.schoolId,
      name: "Current year",
      startDate: "2026-09-01",
      endDate: "2026-09-30",
    },
  );
  return { ...fixture, periodId };
}

test("schedule settings replace one job atomically; manual fences stale jobs without touching reports or links", async () => {
  const { t, adminClient, schoolId, connectionId } = await scheduleSetup();
  const before = await t.run(async (ctx) => ({
    students: await ctx.db.query("abekaStudents").collect(),
    progress: await ctx.db.query("abekaProgress").collect(),
  }));
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  await adminClient.mutation(api.abeka.updateSchedule, {
    schoolId,
    schedule: dailySchedule,
  });
  const first = (await t.run((ctx) => ctx.db.get(connectionId)))!;
  expect(first.nextSyncAt).toBe(Date.parse("2026-09-25T13:00Z"));
  await adminClient.mutation(api.abeka.updateSchedule, {
    schoolId,
    schedule: { ...dailySchedule, mode: "manual" },
  });
  expect(
    (await t.run((ctx) => ctx.db.system.get(first.scheduledSyncId!)))?.state
      .kind,
  ).toBe("canceled");
  vi.setSystemTime(first.nextSyncAt!);
  await t.mutation(internal.abekaSync.runScheduled, {
    connectionId,
    generation: first.syncScheduleGeneration!,
  });
  const state = await adminClient.query(api.abeka.status, { schoolId });
  expect(state.connection?.scheduledSyncId).toBeUndefined();
  expect(state.connection?.nextSyncAt).toBeUndefined();
  expect(state.schedule?.mode).toBe("manual");
  expect(request).not.toHaveBeenCalled();
  expect(
    await t.run(async (ctx) => ({
      students: await ctx.db.query("abekaStudents").collect(),
      progress: await ctx.db.query("abekaProgress").collect(),
    })),
  ).toEqual(before);
});

test.each([
  ["2026-09-25T12:59:59Z", "2026-09-25T13:00Z"],
  ["2026-09-25T13:00Z", "2026-09-28T13:00Z"],
  ["2026-09-25T13:01Z", "2026-09-28T13:00Z"],
])(
  "saving a schedule at %s only arms the next future slot (%s)",
  async (now, next) => {
    const {
      t,
      adminClient,
      schoolId,
      connectionId,
      runId,
      studentId,
      student,
    } = await scheduleSetup();
    vi.setSystemTime(new Date(now));
    await t.run(async (ctx) => {
      await ctx.db.patch(studentId, { userId: student });
      await ctx.db.insert("abekaProgress", {
        studentId,
        subjectId: "math",
        subjectName: "Math",
        lessons: [],
        syncedAt: 123,
        runId,
      });
    });
    const snapshot = () =>
      t.run(async (ctx) => ({
        students: await ctx.db.query("abekaStudents").collect(),
        progress: await ctx.db.query("abekaProgress").collect(),
        runs: await ctx.db.query("abekaSyncRuns").collect(),
      }));
    const before = await snapshot();
    const request = vi.fn();
    vi.stubGlobal("fetch", request);
    await adminClient.mutation(api.abeka.updateSchedule, {
      schoolId,
      schedule: dailySchedule,
    });
    const connection = (await t.run((ctx) => ctx.db.get(connectionId)))!;
    expect(connection.nextSyncAt).toBe(Date.parse(next));
    expect(connection.nextSyncAt).toBeGreaterThan(Date.now());
    const job = await t.run((ctx) =>
      ctx.db.system.get(connection.scheduledSyncId!),
    );
    expect(job?.scheduledTime).toBe(Date.parse(next));
    expect(job?.state.kind).toBe("pending");
    // Even a premature invocation cannot start the download before its configured slot.
    await t.mutation(internal.abekaSync.runScheduled, {
      connectionId,
      generation: connection.syncScheduleGeneration!,
    });
    expect(await snapshot()).toEqual(before);
    expect(request).not.toHaveBeenCalled();
  },
);

test("schedule changes validate admin, timezone, time and weekday without contacting Abeka", async () => {
  const { t, adminClient, schoolId } = await setup();
  await expect(
    adminClient.mutation(api.abeka.updateSchedule, {
      schoolId,
      schedule: dailySchedule,
    }),
  ).rejects.toThrow("INVALID_TIME_ZONE");
  await adminClient.mutation(api.abeka.updateSchedule, {
    schoolId,
    schedule: { ...dailySchedule, mode: "manual" },
  });
  for (const subject of ["principal", "student", "other-admin"]) {
    await expect(
      t.withIdentity({ subject }).mutation(api.abeka.updateSchedule, {
        schoolId,
        schedule: dailySchedule,
      }),
    ).rejects.toThrow();
  }
  for (const schedule of [
    { ...dailySchedule, time: "24:00" },
    { ...dailySchedule, weekday: 7 },
    { ...dailySchedule, weekday: 1.5 },
  ]) {
    await expect(
      adminClient.mutation(api.abeka.updateSchedule, { schoolId, schedule }),
    ).rejects.toThrow("INVALID_SYNC_SCHEDULE");
  }
});

test.each(["weekdays", "weekly"] as const)(
  "%s sync uses the institution timezone, not the campus override, and saving only schedules 8 PM",
  async (mode) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-21T23:00:00Z")); // Wednesday, before 8 PM in Honduras.
    const {
      t,
      adminClient,
      schoolId,
      connectionId,
      campusId,
      studentId,
      student,
      runId,
    } = await setup();
    await t.run((ctx) =>
      ctx.db.patch(campusId, { timeZone: "America/Tegucigalpa" }),
    );
    await t.run(async (ctx) => {
      await ctx.db.patch(studentId, { userId: student, hasProgress: true });
      const reportId = await ctx.db.insert("abekaProgress", {
        studentId,
        subjectId: "biology",
        subjectName: "Biology",
        lessons: [
          {
            subjectName: "Biology",
            lessonNumber: 1,
            percentage: 75,
            completed: false,
            lengthSeconds: 1200,
            watchedSeconds: 900,
            lastViewed: "2026-10-20",
            segmentId: null,
            subscriptionItem: null,
            subscriptionNumber: null,
          },
        ],
        syncedAt: Date.now() - 1,
        runId,
      });
      await ctx.db.insert("abekaProgressHistory", {
        reportId,
        date: "2026-10-20",
        percentage: 75,
      });
    });
    const request = vi.fn();
    vi.stubGlobal("fetch", request);
    const schedule: AbekaSchedule = {
      mode,
      time: "20:00",
      weekday: 3,
      stopAtPeriodEnd: false,
    };
    const snapshot = () =>
      t.run(async (ctx) => ({
        students: await ctx.db.query("abekaStudents").collect(),
        progress: await ctx.db.query("abekaProgress").collect(),
        history: await ctx.db.query("abekaProgressHistory").collect(),
        runs: await ctx.db.query("abekaSyncRuns").collect(),
        permissions: await ctx.db.query("roleAssignments").collect(),
      }));
    const before = await snapshot();
    await expect(
      adminClient.mutation(api.abeka.updateSchedule, { schoolId, schedule }),
    ).rejects.toThrow("INVALID_TIME_ZONE");
    expect(
      (await adminClient.query(api.abeka.status, { schoolId }))
        .scheduleTimeZone,
    ).toBeNull();
    expect(
      (await t.run((ctx) => ctx.db.get(connectionId)))?.scheduledSyncId,
    ).toBeUndefined();

    // Use the existing institutional setting; a campus override must not determine this institution-wide job.
    await adminClient.mutation(api.schools.updateInstitutionSettings, {
      id: schoolId,
      name: "School",
      timeZone: "America/New_York",
    });
    await adminClient.mutation(api.abeka.updateSchedule, {
      schoolId,
      schedule,
    });
    const state = await adminClient.query(api.abeka.status, { schoolId });
    expect(state.scheduleTimeZone).toBe("America/New_York");
    expect(state.connection?.nextSyncAt).toBe(
      Date.parse("2026-10-22T00:00:00Z"),
    );
    const connection = state.connection!;
    const job = await t.run((ctx) =>
      ctx.db.system.get(connection.scheduledSyncId!),
    );
    expect(job?.state.kind).toBe("pending");
    expect(job?.scheduledTime).toBe(connection.nextSyncAt);
    await t.mutation(internal.abekaSync.runScheduled, {
      connectionId,
      generation: connection.syncScheduleGeneration!,
    });
    expect(await snapshot()).toEqual(before);
    expect(request).not.toHaveBeenCalled();
    vi.setSystemTime(new Date("2026-10-22T01:00:00Z")); // Now past Wednesday's institutional 8 PM.
    await adminClient.mutation(api.abeka.updateSchedule, {
      schoolId,
      schedule,
    });
    const next = await adminClient.query(api.abeka.status, { schoolId });
    expect(next.connection?.nextSyncAt).toBe(
      Date.parse(
        mode === "weekly" ? "2026-10-29T00:00:00Z" : "2026-10-23T00:00:00Z",
      ),
    );
    expect(
      (await t.run((ctx) => ctx.db.system.get(connection.scheduledSyncId!)))
        ?.state.kind,
    ).toBe("canceled");
    expect(await snapshot()).toEqual(before);
    expect(request).not.toHaveBeenCalled();
  },
);

test("institution timezone changes reschedule the same wall time and cancel the old job", async () => {
  const { t, adminClient, schoolId, connectionId } = await scheduleSetup();
  await adminClient.mutation(api.abeka.updateSchedule, {
    schoolId,
    schedule: dailySchedule,
  });
  const before = (await t.run((ctx) => ctx.db.get(connectionId)))!;
  await adminClient.mutation(api.schools.updateInstitutionSettings, {
    id: schoolId,
    name: "School",
    timeZone: "America/Tegucigalpa",
  });
  const after = (await t.run((ctx) => ctx.db.get(connectionId)))!;
  expect(after.nextSyncAt).toBe(Date.parse("2026-09-25T14:00Z"));
  expect(
    (await t.run((ctx) => ctx.db.system.get(before.scheduledSyncId!)))?.state
      .kind,
  ).toBe("canceled");
});

test("calendar end changes and deletion pause schedules without silently switching academic periods", async () => {
  const { t, adminClient, schoolId, connectionId, periodId } =
    await scheduleSetup();
  await adminClient.mutation(api.abeka.updateSchedule, {
    schoolId,
    schedule: dailySchedule,
  });
  await adminClient.mutation(api.academicSettings.createPeriod, {
    schoolId,
    name: "Next year",
    startDate: "2027-09-01",
    endDate: "2027-12-01",
  });
  await adminClient.mutation(api.academicSettings.updatePeriod, {
    id: periodId,
    name: "Current year",
    startDate: "2026-09-01",
    endDate: "2026-09-24",
  });
  expect(
    (await t.run((ctx) => ctx.db.get(connectionId)))?.nextSyncAt,
  ).toBeUndefined();
  expect(
    (await t.run((ctx) => ctx.db.get(connectionId)))?.syncAcademicPeriodId,
  ).toBe(periodId);
  await adminClient.mutation(api.academicSettings.removePeriod, {
    id: periodId,
  });
  expect(
    (await adminClient.query(api.abeka.status, { schoolId })).schedulePeriod,
  ).toBeNull();
  expect(
    (await t.run((ctx) => ctx.db.get(connectionId)))?.nextSyncAt,
  ).toBeUndefined();
});

test("missing period pauses scheduling; creating the period arms it and opting out removes the bound", async () => {
  const { t, adminClient, schoolId, connectionId, periodId } =
    await scheduleSetup();
  await adminClient.mutation(api.academicSettings.removePeriod, {
    id: periodId,
  });
  await adminClient.mutation(api.abeka.updateSchedule, {
    schoolId,
    schedule: dailySchedule,
  });
  expect(
    (await t.run((ctx) => ctx.db.get(connectionId)))?.nextSyncAt,
  ).toBeUndefined();
  await adminClient.mutation(api.academicSettings.createPeriod, {
    schoolId,
    name: "Upcoming",
    startDate: "2026-10-01",
    endDate: "2026-10-02",
  });
  expect((await t.run((ctx) => ctx.db.get(connectionId)))?.nextSyncAt).toBe(
    Date.parse("2026-10-01T13:00Z"),
  );
  await adminClient.mutation(api.abeka.updateSchedule, {
    schoolId,
    schedule: { ...dailySchedule, stopAtPeriodEnd: false },
  });
  const connection = (await t.run((ctx) => ctx.db.get(connectionId)))!;
  expect(connection.syncAcademicPeriodId).toBeUndefined();
  expect(connection.nextSyncAt).toBe(Date.parse("2026-09-25T13:00Z"));
});

test("late scheduled invocation after the academic end makes no external requests", async () => {
  const { t, adminClient, schoolId, connectionId, runId } =
    await scheduleSetup();
  await adminClient.mutation(api.abeka.updateSchedule, {
    schoolId,
    schedule: dailySchedule,
  });
  const connection = (await t.run((ctx) => ctx.db.get(connectionId)))!;
  vi.setSystemTime(new Date("2026-10-01T12:00Z"));
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  await t.mutation(internal.abekaSync.runScheduled, {
    connectionId,
    generation: connection.syncScheduleGeneration!,
  });
  expect((await t.run((ctx) => ctx.db.get(connectionId)))?.latestRunId).toBe(
    runId,
  );
  expect(
    (await t.run((ctx) => ctx.db.get(connectionId)))?.nextSyncAt,
  ).toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
});

test.each(["manual", "weekdays"] as const)(
  "full sync completion honors current %s setting, not seven days after the manual update",
  async (mode) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-25T12:00Z"));
    const { t, adminClient, schoolId, connectionId, runId } =
      await renewalSetup();
    await t.run(async (ctx) => {
      await ctx.db.patch(schoolId, { timeZone: "America/Bogota" });
      await ctx.db.patch(runId, { status: "completed" });
    });
    await adminClient.mutation(api.abeka.updateSchedule, {
      schoolId,
      schedule: { ...dailySchedule, mode, stopAtPeriodEnd: false },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => reportResponse(url)),
    );
    await adminClient.mutation(api.abeka.syncNow, { schoolId });
    await finishCurrentSync(t);
    const state = await adminClient.query(api.abeka.status, { schoolId });
    expect(state.run?.status).toBe("completed");
    expect(state.connection?.nextSyncAt).toBe(
      mode === "manual" ? undefined : Date.parse("2026-09-25T13:00Z"),
    );
    expect(
      (await t.run((ctx) => ctx.db.get(connectionId)))?.syncSchedule?.mode,
    ).toBe(mode);
  },
);

test("bounded schedule initialization preserves the old local weekday/time and is idempotent", async () => {
  const { t, adminClient, schoolId, connectionId, periodId } =
    await scheduleSetup();
  await t.run((ctx) =>
    setAbekaNextSync(ctx, connectionId, Date.parse("2026-09-29T15:29:58Z")),
  );
  const before = await t.run((ctx) => ctx.db.query("abekaStudents").collect());
  const args = { paginationOpts: { numItems: 50, cursor: null } };
  expect(
    (await t.mutation(internal.abekaSync.initializeSchedules, args)).updated,
  ).toBe(1);
  expect(
    (await t.mutation(internal.abekaSync.initializeSchedules, args)).updated,
  ).toBe(0);
  const state = await adminClient.query(api.abeka.status, { schoolId });
  expect(state.schedule).toEqual({
    mode: "weekly",
    weekday: 2,
    time: "10:29",
    stopAtPeriodEnd: true,
  });
  expect(state.connection?.syncAcademicPeriodId).toBe(periodId);
  expect(state.connection?.nextSyncAt).toBe(Date.parse("2026-09-29T15:29Z"));
  expect(await t.run((ctx) => ctx.db.query("abekaStudents").collect())).toEqual(
    before,
  );
});

test("academic lookup supports legacy numeric dates alongside civil dates", async () => {
  const { t, schoolId, periodId } = await scheduleSetup();
  await t.run((ctx) =>
    ctx.db.patch(periodId, {
      startDate: Date.parse("2026-09-01T00:00Z"),
      endDate: Date.parse("2026-09-30T00:00Z"),
    }),
  );
  expect(
    (
      await t.run((ctx) =>
        selectAbekaPeriod(ctx, schoolId, "America/Bogota", Date.now()),
      )
    )?._id,
  ).toBe(periodId);
});

test("finishing a deferred student sync keeps an already due automatic update", async () => {
  const { t, adminClient, schoolId, connectionId } = await scheduleSetup();
  await adminClient.mutation(api.abeka.updateSchedule, {
    schoolId,
    schedule: dailySchedule,
  });
  vi.setSystemTime(new Date("2026-09-25T13:01Z"));
  await t.run((ctx) =>
    refreshAbekaSchedule(ctx, connectionId, undefined, true),
  );
  expect((await t.run((ctx) => ctx.db.get(connectionId)))?.nextSyncAt).toBe(
    Date.parse("2026-09-25T13:00Z"),
  );
});

test("successful login probe returns metadata without modifying the connection or saving secrets", async () => {
  const { t, adminClient, schoolId } = await setup();
  vi.stubEnv("ABEKA_LOGIN_PROBE_ENABLED", "true");
  const before = await t.run((ctx) =>
    ctx.db.query("abekaConnections").collect(),
  );
  vi.spyOn(loginProbe, "probeAbekaLogin").mockResolvedValue({
    externalSchoolId: "123",
    externalSchoolName: "Example",
    students: 2,
  });
  const response = await adminClient.fetch(
    `/abeka-login-probe?schoolId=${schoolId}`,
    {
      method: "POST",
      headers: {
        Authorization: "Bearer test",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        username: "test",
        password: "private-test-password",
      }),
    },
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(await response.json()).toEqual({
    verified: true,
    externalSchoolId: "123",
    externalSchoolName: "Example",
    students: 2,
  });
  expect(
    await t.run((ctx) => ctx.db.query("abekaConnections").collect()),
  ).toEqual(before);
  expect(await t.run((ctx) => ctx.db.query("abekaSecrets").collect())).toEqual(
    [],
  );
});

const rosterHtml =
  '<select id="ddlSchools"><option selected value="123">Example</option></select><table id="gdvUsers"><tr><td id="lbldisplayName">Provider Student</td><td id="lblUserType">Student</td><td><input id="hidLoginId" value="42"><ul id="bulUserStatus"><li>1</li></ul></td></tr></table>';

function reportResponse(url: string) {
  if (url.endsWith("StreamingDetails.aspx")) return new Response(rosterHtml);
  if (url.includes("?loginId="))
    return new Response(
      '<input id="hidLoginId" value="42"><select id="ddlClasses"><option value="117">Math</option></select>',
    );
  return Response.json({
    d: [
      JSON.stringify({
        SessionName: "Math",
        LessonDisplayName: "Lesson 1",
        PercentDisplay: "100%",
        SegmentId: "1",
        SubscriptionItem: "2",
        SubscriptionNumber: "3",
        LessonLengthDisplay: "20 Mins 0 Secs",
        LessonProgressDisplay: "21 Mins 0 Secs",
        Completed: "Yes",
        LastViewed: "09/24/2026",
      }),
    ],
  });
}

const testKey = "ab".repeat(32);
const testCredentials = {
  username: "test-account",
  password: "private-test-password",
};
const verifiedLogin = {
  cookie: "session=renewed",
  externalSchoolId: "123",
  externalSchoolName: "Example",
  students: 1,
};
const credentialHeaders = {
  Authorization: "Bearer test",
  "Content-Type": "application/json",
};

const twoStudentRoster = rosterHtml.replace(
  "</table>",
  `${rosterHtml.match(/<tr>.*<\/tr>/)![0].replace('value="42"', 'value="43"')}</table>`,
);

async function resumableSetup() {
  vi.useFakeTimers();
  const fixture = await renewalSetup();
  const secondUser = await fixture.t.run(async (ctx) => {
    await ctx.db.patch(fixture.schoolId, { timeZone: "America/Tegucigalpa" });
    await ctx.db.patch(fixture.runId, { status: "completed" });
    await ctx.db.patch(fixture.connectionId, {
      syncSchedule: { ...dailySchedule, mode: "manual" },
    });
    const userId = await ctx.db.insert("users", {
      clerkId: "resume-student",
      firstName: "Second",
      lastName: "Student",
      fullName: "Second Student",
      isActive: true,
      createdAt: 1,
    });
    await ctx.db.insert("roleAssignments", {
      userId,
      orgType: "school",
      orgId: fixture.schoolId,
      role: "student",
      assignedAt: 1,
    });
    return userId;
  });
  await fixture.adminClient.mutation(api.abeka.linkStudent, {
    studentId: fixture.studentId,
    userId: fixture.student,
  });
  await fixture.adminClient.mutation(api.abeka.linkStudent, {
    studentId: fixture.secondId,
    userId: secondUser,
  });
  return { ...fixture, secondUser };
}

async function twoStudentResponse(url: string) {
  if (url.endsWith("StreamingDetails.aspx"))
    return new Response(twoStudentRoster);
  const response = reportResponse(url);
  return url.includes("loginId=43")
    ? new Response((await response.text()).replace('value="42"', 'value="43"'))
    : response;
}

async function interruptedUpdate(first = "2026-11-14T02:00Z") {
  const fixture = await resumableSetup();
  vi.setSystemTime(Date.parse(first));
  await fixture.t.run((ctx) =>
    ctx.db.patch(fixture.connectionId, {
      lastSyncedAt: Date.now() - 86_400_000,
    }),
  );
  const provider = { available: false };
  const request = vi.fn(async (url: string) =>
    !provider.available && url.includes("loginId=43")
      ? new Response("Unavailable", { status: 503 })
      : twoStudentResponse(url),
  );
  vi.stubGlobal("fetch", request);
  await fixture.adminClient.mutation(api.abeka.syncNow, {
    schoolId: fixture.schoolId,
  });
  await finishCurrentSync(fixture.t);
  const failed = await fixture.adminClient.query(api.abeka.status, {
    schoolId: fixture.schoolId,
  });
  expect(failed.run).toMatchObject({
    status: "failed",
    studentsSynced: 1,
    errorCode: "PROVIDER_UNAVAILABLE",
  });
  request.mockClear();
  return { ...fixture, failed, request, provider };
}

test("interrupted updates resume only unfinished students, preserve old snapshots, and the next update refreshes everybody", async () => {
  const {
    t,
    adminClient,
    schoolId,
    connectionId,
    studentId,
    secondId,
    runId,
    secondUser,
  } = await resumableSetup();
  // The unfinished student already has a historical report: 'ever synced' is not a checkpoint.
  await t.run(async (ctx) => {
    await ctx.db.patch(secondId, {
      lastSyncedAt: 1,
      syncPending: undefined,
      hasProgress: true,
    });
    await ctx.db.insert("abekaProgress", {
      studentId: secondId,
      subjectId: "117",
      subjectName: "Old Math",
      runId,
      syncedAt: 1,
      lessons: [
        {
          subjectName: "Math",
          lessonNumber: 1,
          percentage: 54,
          completed: false,
          lengthSeconds: 100,
          watchedSeconds: 54,
          lastViewed: null,
          segmentId: null,
          subscriptionItem: null,
          subscriptionNumber: null,
        },
      ],
    });
  });
  let failSecond = true;
  const request = vi.fn(async (url: string) =>
    failSecond && url.includes("loginId=43")
      ? new Response("Unavailable", { status: 503 })
      : twoStudentResponse(url),
  );
  vi.stubGlobal("fetch", request);
  await adminClient.mutation(api.abeka.syncNow, { schoolId });
  await finishCurrentSync(t);
  const interrupted = await adminClient.query(api.abeka.status, { schoolId });
  expect(interrupted.run).toMatchObject({
    status: "failed",
    studentsSynced: 1,
  });
  expect(interrupted.hasPendingUpdate).toBe(true);
  expect(
    (await adminClient.query(api.abeka.progress, { studentId: secondId }))[0],
  ).toMatchObject({ syncedAt: 1, subjectName: "Old Math" });
  const firstReport = await adminClient.query(api.abeka.progress, {
    studentId,
  });
  const rows = await adminClient.query(api.abeka.students, {
    schoolId,
    paginationOpts: { numItems: 25, cursor: null },
  });
  expect(rows.page.map((s) => s.syncPending)).toEqual([false, true]);
  expect((await t.run((ctx) => ctx.db.get(secondId)))?.userId).toBe(secondUser);

  // Restoring authentication never resets checkpoints or starts report downloads.
  vi.spyOn(loginProbe, "signInAbeka").mockResolvedValue(verifiedLogin);
  request.mockClear();
  expect(
    (
      await adminClient.fetch(`/abeka-credentials?schoolId=${schoolId}`, {
        method: "POST",
        headers: credentialHeaders,
        body: JSON.stringify(testCredentials),
      })
    ).status,
  ).toBe(202);
  await finishCurrentSync(t);
  expect(request).not.toHaveBeenCalled();
  const authenticated = await adminClient.query(api.abeka.status, { schoolId });
  expect(authenticated.connection?.pendingUpdateId).toBe(
    interrupted.run?.updateId,
  );
  expect(authenticated.connection?.revision).toBe(
    interrupted.connection!.revision + 1,
  );
  expect(authenticated.run?._id).toBe(interrupted.run?._id);
  expect(await adminClient.query(api.abeka.progress, { studentId })).toEqual(
    firstReport,
  );

  failSecond = false;
  request.mockClear();
  vi.advanceTimersByTime(60_000); // Provider Retry-After, but less than a new-update cooldown.
  await adminClient.mutation(api.abeka.syncNow, { schoolId });
  const retry = await adminClient.query(api.abeka.status, { schoolId });
  expect(retry.run?._id).not.toBe(interrupted.run?._id);
  expect(retry.run?.updateId).toBe(interrupted.run?.updateId);
  // A canceled/failed physical attempt can never write into the continuation.
  expect(
    await t.mutation(internal.abekaSync.saveProgress, {
      runId: interrupted.run!._id,
      studentId,
      subjectId: "117",
      lessons: firstReport[0].lessons,
    }),
  ).toBe(false);
  await finishCurrentSync(t);
  expect(request).toHaveBeenCalledTimes(3); // One roster check, only the unfinished student's two reads.
  expect(request.mock.calls.some(([url]) => url.includes("loginId=42"))).toBe(
    false,
  );
  expect(await adminClient.query(api.abeka.progress, { studentId })).toEqual(
    firstReport,
  );
  const resumed = await adminClient.query(api.abeka.status, { schoolId });
  expect(resumed.run).toMatchObject({ status: "completed", studentsSynced: 2 });
  expect(await t.run((ctx) => ctx.db.get(interrupted.run!._id))).toMatchObject({
    status: interrupted.run!.status,
    errorCode: interrupted.run!.errorCode,
    finishedAt: interrupted.run!.finishedAt,
  });
  expect(resumed.connection?.lastSyncStartedAt).toBe(
    interrupted.run?.startedAt,
  );
  expect(resumed.hasPendingUpdate).toBe(false);
  expect(
    (await t.run((ctx) => ctx.db.get(connectionId)))?.pendingUpdateId,
  ).toBeUndefined();

  request.mockClear();
  vi.advanceTimersByTime(ABEKA_MANUAL_SYNC_INTERVAL_MS);
  await adminClient.mutation(api.abeka.syncNow, { schoolId });
  await finishCurrentSync(t);
  expect(request).toHaveBeenCalledTimes(5);
  const fresh = await adminClient.query(api.abeka.status, { schoolId });
  expect(fresh.run?.updateId).not.toBe(resumed.run?.updateId);
  expect(fresh.run?.studentsSynced).toBe(2);
});

test.each([
  {
    name: "Friday to Monday, manual",
    first: "2026-11-14T02:00Z",
    retry: "2026-11-17T02:00Z",
    resume: false,
    scheduled: false,
    timeZone: "America/Tegucigalpa",
  },
  {
    name: "Friday to Monday, scheduled",
    first: "2026-11-14T02:00Z",
    retry: "2026-11-17T02:00Z",
    resume: false,
    scheduled: true,
    timeZone: "America/Tegucigalpa",
  },
  {
    name: "UTC midnight, same Honduras day",
    first: "2026-11-13T23:58Z",
    retry: "2026-11-14T00:02Z",
    resume: true,
    scheduled: false,
    timeZone: "America/Tegucigalpa",
  },
  {
    name: "Honduras midnight, same UTC day",
    first: "2026-11-14T05:58Z",
    retry: "2026-11-14T06:02Z",
    resume: false,
    scheduled: false,
    timeZone: "America/Tegucigalpa",
  },
  {
    name: "unknown institution timezone",
    first: "2026-11-14T02:00Z",
    retry: "2026-11-17T02:00Z",
    resume: false,
    scheduled: false,
    timeZone: undefined,
  },
])(
  "update checkpoints respect the institution day: $name",
  async ({ first, retry, resume, scheduled, timeZone }) => {
    const {
      t,
      adminClient,
      schoolId,
      connectionId,
      studentId,
      secondId,
      failed,
      request,
      provider,
    } = await interruptedUpdate(first);
    const reports = await adminClient.query(api.abeka.progress, { studentId });
    const original = failed.run!;
    provider.available = true;
    vi.setSystemTime(Date.parse(retry));
    await t.run((ctx) => ctx.db.patch(schoolId, { timeZone }));
    if (scheduled) {
      await adminClient.mutation(api.abeka.updateSchedule, {
        schoolId,
        schedule: { ...dailySchedule, time: "20:00", stopAtPeriodEnd: false },
      });
      await t.run((ctx) => setAbekaNextSync(ctx, connectionId, Date.now()));
      const connection = (await t.run((ctx) => ctx.db.get(connectionId)))!;
      await t.mutation(internal.abekaSync.runScheduled, {
        connectionId,
        generation: connection.syncScheduleGeneration!,
      });
    } else {
      await adminClient.mutation(api.abeka.syncNow, { schoolId });
    }
    const started = await adminClient.query(api.abeka.status, { schoolId });
    expect(started.run?.updateId === original.updateId).toBe(resume);
    expect(started.run?.studentsSynced).toBe(resume ? 1 : 0);
    // Starting a new day must not erase yesterday's visible report or claim success.
    expect(await adminClient.query(api.abeka.progress, { studentId })).toEqual(
      reports,
    );
    expect(started.connection?.lastSyncedAt).toBe(
      failed.connection?.lastSyncedAt,
    );
    await finishCurrentSync(t);
    expect(request).toHaveBeenCalledTimes(resume ? 3 : 5);
    const completed = await adminClient.query(api.abeka.status, { schoolId });
    expect(completed.run).toMatchObject({
      status: "completed",
      studentsSynced: 2,
    });
    expect(completed.hasPendingUpdate).toBe(false);
    expect(completed.connection?.lastSyncStartedAt).toBe(
      resume ? original.startedAt : started.run?.startedAt,
    );
    expect(completed.connection?.lastSyncedAt).toBe(completed.run?.finishedAt);
    for (const id of [studentId, secondId]) {
      const report = (
        await adminClient.query(api.abeka.progress, { studentId: id })
      )[0];
      expect(report.runId).toBe(
        resume && id === studentId ? original._id : completed.run?._id,
      );
    }
    expect(await t.run((ctx) => ctx.db.get(original._id))).toMatchObject({
      status: original.status,
      errorCode: original.errorCode,
      finishedAt: original.finishedAt,
    });
  },
);

test("an invalid timezone cannot reuse a dated checkpoint", () => {
  expect(sameAbekaSyncDay(1, 1, "Invalid/Zone")).toBe(false);
});

test("a failed new-day update keeps its own checkpoint and does not advance the completed-cycle date", async () => {
  const { t, adminClient, schoolId, failed, request } =
    await interruptedUpdate();
  vi.setSystemTime(Date.parse("2026-11-17T02:00Z"));
  await adminClient.mutation(api.abeka.syncNow, { schoolId });
  const started = await adminClient.query(api.abeka.status, { schoolId });
  expect(started.run?.updateId).not.toBe(failed.run?.updateId);
  await finishCurrentSync(t);
  const stopped = await adminClient.query(api.abeka.status, { schoolId });
  expect(stopped.run).toMatchObject({ status: "failed", studentsSynced: 0 });
  expect(stopped.connection?.pendingUpdateId).toBe(started.run?._id);
  expect(stopped.connection?.lastSyncedAt).toBe(
    failed.connection?.lastSyncedAt,
  );
  expect(stopped.connection?.lastSyncStartedAt).toBe(
    failed.connection?.lastSyncStartedAt,
  );
  expect(request.mock.calls.some(([url]) => url.includes("loginId=43"))).toBe(
    true,
  );
  expect(await t.run((ctx) => ctx.db.get(failed.run!._id))).toMatchObject({
    status: failed.run!.status,
    errorCode: failed.run!.errorCode,
    failure: failed.run!.failure,
    finishedAt: failed.run!.finishedAt,
  });
  expect(
    (await t.run((ctx) => ctx.db.get(failed.run!._id)))?.recoveryJobId,
  ).toBeUndefined();
});

test.each(["2026-11-17T02:00Z", "2026-11-14T02:30Z"])(
  "a legacy recovery started at %s refreshes the completion day once and fences duplicate callbacks",
  async (startedAt) => {
    const {
      t,
      adminClient,
      schoolId,
      connectionId,
      studentId,
      failed,
      provider,
      request,
    } = await interruptedUpdate();
    provider.available = true;
    vi.setSystemTime(Date.parse(startedAt));
    await adminClient.mutation(api.abeka.syncNow, { schoolId });
    const started = await adminClient.query(api.abeka.status, { schoolId });
    const legacy = started.run!;
    // Emulate the old deployment's pending cycle without changing its workflow journal.
    await t.run(async (ctx) => {
      await ctx.db.patch(legacy._id, {
        updateId: failed.run!._id,
        studentsSynced: 1,
      });
      await ctx.db.patch(connectionId, { pendingUpdateId: failed.run!._id });
    });
    vi.setSystemTime(Date.parse("2026-11-17T02:00Z"));
    await finishCurrentSync(t);
    const completed = await adminClient.query(api.abeka.status, { schoolId });
    expect(request).toHaveBeenCalledTimes(8); // Finish the old student, then one full current-day pass.
    expect(completed.run?._id).not.toBe(legacy._id);
    expect(completed.run?.updateId).toBe(completed.run?._id);
    expect(completed.run?.status).toBe("completed");
    expect(completed.connection?.lastSyncStartedAt).toBe(
      completed.run?.startedAt,
    );
    expect(
      (await adminClient.query(api.abeka.progress, { studentId }))[0].runId,
    ).toBe(completed.run?._id);
    expect(await t.run((ctx) => ctx.db.get(failed.run!._id))).toMatchObject({
      status: failed.run!.status,
      errorCode: failed.run!.errorCode,
      finishedAt: failed.run!.finishedAt,
    });
    const before = await t.run((ctx) =>
      ctx.db
        .query("abekaSyncRuns")
        .withIndex("by_connection", (q) => q.eq("connectionId", connectionId))
        .take(10),
    );
    for (let i = 0; i < 2; i++) {
      await t.mutation(internal.abekaSync.onComplete, {
        workflowId: legacy.workflowId as WorkflowId,
        result: { kind: "success", returnValue: null },
        context: { runId: legacy._id },
      });
    }
    await finishCurrentSync(t);
    expect(
      await t.run((ctx) =>
        ctx.db
          .query("abekaSyncRuns")
          .withIndex("by_connection", (q) => q.eq("connectionId", connectionId))
          .take(10),
      ),
    ).toEqual(before);
    expect(
      (await adminClient.query(api.abeka.status, { schoolId })).connection,
    ).toEqual(completed.connection);
  },
);

test.each([
  {
    name: "original Friday run finishes after Monday's slot",
    finished: "2026-11-17T02:02Z",
    catchUp: true,
  },
  {
    name: "completion exactly at the next slot",
    finished: "2026-11-17T02:00Z",
    catchUp: true,
  },
  {
    name: "multiple missed slots collapse into one pass",
    finished: "2026-11-19T02:02Z",
    catchUp: true,
  },
  {
    name: "the new pass crosses midnight without starting a third pass",
    finished: "2026-11-17T05:59Z",
    crossMidnight: true,
    catchUp: true,
  },
  {
    name: "same civil day but a scheduled slot elapsed",
    first: "2026-11-17T01:00Z",
    finished: "2026-11-17T03:00Z",
    catchUp: true,
  },
  {
    name: "local midnight is not a missed slot",
    finished: "2026-11-14T06:02Z",
    catchUp: false,
  },
  {
    name: "Monday's slot is still in the future",
    finished: "2026-11-17T01:00Z",
    catchUp: false,
  },
  {
    name: "weekly slot is still in the future",
    finished: "2026-11-17T02:02Z",
    mode: "weekly" as const,
    catchUp: false,
  },
  {
    name: "manual mode does not create a scheduled catch-up",
    finished: "2026-11-17T02:02Z",
    mode: "manual" as const,
    catchUp: false,
  },
  {
    name: "expired academic period does not restart",
    first: "2026-11-13T02:00Z",
    finished: "2026-11-17T02:02Z",
    endedPeriod: true,
    catchUp: false,
  },
])(
  "original sync catches up only elapsed scheduled slots: $name",
  async ({
    first = "2026-11-14T02:00Z",
    finished,
    mode = "weekdays" as const,
    endedPeriod = false,
    crossMidnight = false,
    catchUp,
  }) => {
    const { t, adminClient, schoolId, connectionId, studentId } =
      await resumableSetup();
    vi.setSystemTime(Date.parse(first));
    if (endedPeriod) {
      await adminClient.mutation(api.academicSettings.createPeriod, {
        schoolId,
        name: "Ending period",
        startDate: "2026-11-01",
        endDate: "2026-11-13",
      });
    }
    await adminClient.mutation(api.abeka.updateSchedule, {
      schoolId,
      schedule: {
        ...dailySchedule,
        mode,
        time: "20:00",
        weekday: 5,
        stopAtPeriodEnd: endedPeriod,
      },
    });
    const request = vi.fn(twoStudentResponse);
    if (crossMidnight)
      request.mockImplementation(async (url) => {
        if (request.mock.calls.length === 6)
          vi.setSystemTime(Date.parse(finished) + 120_000);
        return twoStudentResponse(url);
      });
    vi.stubGlobal("fetch", request);
    await adminClient.mutation(api.abeka.syncNow, { schoolId });
    const original = (await adminClient.query(api.abeka.status, { schoolId }))
      .run!;
    expect(original.updateId).toBe(original._id);
    vi.setSystemTime(Date.parse(finished));
    // Another request must not run concurrently with the delayed original.
    await adminClient.mutation(api.abeka.syncNow, { schoolId });
    expect(
      (await adminClient.query(api.abeka.status, { schoolId })).run?._id,
    ).toBe(original._id);
    await finishCurrentSync(t);
    const completed = await adminClient.query(api.abeka.status, { schoolId });
    expect(completed.run?.status).toBe("completed");
    expect(completed.run?._id !== original._id).toBe(catchUp);
    expect(request).toHaveBeenCalledTimes(catchUp ? 10 : 5);
    const runs = () =>
      t.run((ctx) =>
        ctx.db
          .query("abekaSyncRuns")
          .withIndex("by_connection", (q) => q.eq("connectionId", connectionId))
          .take(10),
      );
    const before = await runs();
    expect(before).toHaveLength(catchUp ? 3 : 2); // Historical fixture, original, at most one new pass.
    expect(completed.connection?.lastSyncStartedAt).toBe(
      completed.run?.startedAt,
    );
    expect(
      (await adminClient.query(api.abeka.progress, { studentId }))[0].runId,
    ).toBe(completed.run?._id);
    for (let i = 0; i < 2; i++) {
      await t.mutation(internal.abekaSync.onComplete, {
        workflowId: original.workflowId as WorkflowId,
        result: { kind: "success", returnValue: null },
        context: { runId: original._id },
      });
    }
    await finishCurrentSync(t);
    expect(await runs()).toEqual(before);
    expect(request).toHaveBeenCalledTimes(catchUp ? 10 : 5);
    expect(
      (await adminClient.query(api.abeka.status, { schoolId })).connection,
    ).toEqual(completed.connection);
    expect(completed.connection?.nextSyncAt).toEqual(
      mode === "manual" || endedPeriod ? undefined : expect.any(Number),
    );
    if (completed.connection?.nextSyncAt !== undefined)
      expect(completed.connection.nextSyncAt).toBeGreaterThan(Date.now());
  },
);

test("a failed scheduled catch-up preserves the original completion and its own error without looping", async () => {
  const { t, adminClient, schoolId, connectionId } = await resumableSetup();
  vi.setSystemTime(Date.parse("2026-11-14T02:00Z"));
  await adminClient.mutation(api.abeka.updateSchedule, {
    schoolId,
    schedule: { ...dailySchedule, time: "20:00", stopAtPeriodEnd: false },
  });
  const request = vi.fn(async (url: string) =>
    request.mock.calls.length > 5
      ? new Response("Unavailable", { status: 503 })
      : twoStudentResponse(url),
  );
  vi.stubGlobal("fetch", request);
  await adminClient.mutation(api.abeka.syncNow, { schoolId });
  const original = (await adminClient.query(api.abeka.status, { schoolId }))
    .run!;
  vi.setSystemTime(Date.parse("2026-11-17T02:02Z"));
  await finishCurrentSync(t);
  const failed = await adminClient.query(api.abeka.status, { schoolId });
  expect(failed.run?._id).not.toBe(original._id);
  expect(failed.run).toMatchObject({
    status: "failed",
    errorCode: "PROVIDER_UNAVAILABLE",
  });
  expect(failed.connection?.pendingUpdateId).toBe(failed.run?._id);
  expect(failed.connection?.errorCode).toBe("PROVIDER_UNAVAILABLE");
  expect(failed.connection?.lastSyncStartedAt).toBe(original.startedAt);
  const completedOriginal = await t.run((ctx) => ctx.db.get(original._id));
  expect(completedOriginal?.status).toBe("completed");
  expect(failed.connection?.lastSyncedAt).toBe(completedOriginal?.finishedAt);
  await t.mutation(internal.abekaSync.onComplete, {
    workflowId: original.workflowId as WorkflowId,
    result: { kind: "success", returnValue: null },
    context: { runId: original._id },
  });
  await finishCurrentSync(t);
  expect(request).toHaveBeenCalledTimes(6);
  expect(await adminClient.query(api.abeka.status, { schoolId })).toEqual(
    failed,
  );
  expect(await t.run((ctx) => ctx.db.get(original._id))).toEqual(
    completedOriginal,
  );
  expect(
    await t.run((ctx) =>
      ctx.db
        .query("abekaSyncRuns")
        .withIndex("by_connection", (q) => q.eq("connectionId", connectionId))
        .take(10),
    ),
  ).toHaveLength(3);
});

async function recoverQueuedUpdate(
  f: Pick<Awaited<ReturnType<typeof setup>>, "t" | "adminClient" | "schoolId">,
) {
  const before = await f.adminClient.query(api.abeka.status, {
    schoolId: f.schoolId,
  });
  const run = before.run!;
  expect(run.recoveryJobId).toBeDefined();
  expect(
    (await f.t.run((ctx) => ctx.db.system.get(run.recoveryJobId!)))?.state.kind,
  ).toBe("pending");
  await vi.advanceTimersByTimeAsync(run.recoveryAt! - Date.now());
  await finishCurrentSync(f.t);
  return f.adminClient.query(api.abeka.status, { schoolId: f.schoolId });
}

test.each([undefined, "America/Tegucigalpa"])(
  "recoveries cannot chain fresh updates when timezone is %s",
  async (timeZone) => {
    const f = await resumableSetup();
    vi.setSystemTime(Date.parse("2026-11-18T02:00Z"));
    await f.t.run((ctx) => ctx.db.patch(f.schoolId, { timeZone }));
    const validTimeZone = timeZone === "America/Tegucigalpa";
    let rosters = 0;
    const request = vi.fn(async (url: string) => {
      if (url.endsWith("StreamingDetails.aspx")) rosters++;
      if (url.includes("loginId=43") && rosters % 2 === 1)
        return new Response(null, {
          status: 503,
          headers: { "Retry-After": validTimeZone ? "86400" : "60" },
        });
      return twoStudentResponse(url);
    });
    vi.stubGlobal("fetch", request);
    await f.adminClient.mutation(api.abeka.syncNow, { schoolId: f.schoolId });
    await finishCurrentSync(f.t);
    const original = await f.adminClient.query(api.abeka.status, {
      schoolId: f.schoolId,
    });
    let done = await recoverQueuedUpdate(f);
    if (validTimeZone) {
      // One current-day pass is allowed, but its own delayed recovery is terminal.
      expect(done.run).toMatchObject({ catchUp: true, status: "failed" });
      const catchUp = done.run!.updateId;
      expect(catchUp).not.toBe(original.run!.updateId);
      const firstRecovery = await f.t.run((ctx) =>
        ctx.db.get(original.run!._id),
      );
      expect(firstRecovery?.recoveries).toBe(1);
      done = await recoverQueuedUpdate(f);
      expect(done.run?.updateId).toBe(catchUp);
      expect(rosters).toBe(4);
    } else {
      expect(done.run?.updateId).toBe(original.run!.updateId);
      expect(rosters).toBe(2);
    }
    // Old or unknown recovery dates cannot advertise today's data as fresh.
    expect(done.connection?.lastSyncedAt).toBe(
      original.connection?.lastSyncedAt,
    );
    expect(done.connection?.lastSyncStartedAt).toBe(
      original.connection?.lastSyncStartedAt,
    );
    expect(done.run).toMatchObject({ status: "completed", studentsSynced: 2 });
    expect(done.hasPendingUpdate).toBe(false);
    expect(done.connection?.nextSyncAt).toBeUndefined();
    const calls = request.mock.calls.length;
    await vi.advanceTimersByTimeAsync(86_400_000);
    await finishCurrentSync(f.t);
    expect(request).toHaveBeenCalledTimes(calls);
    for (let n = 0; n < 2; n++) {
      await f.t.mutation(internal.abekaSync.onComplete, {
        workflowId: done.run!.workflowId as WorkflowId,
        result: { kind: "success", returnValue: null },
        context: { runId: done.run!._id },
      });
    }
    await finishCurrentSync(f.t);
    expect(
      (await f.adminClient.query(api.abeka.status, { schoolId: f.schoolId }))
        .run?._id,
    ).toBe(done.run!._id);
    expect(request).toHaveBeenCalledTimes(calls);
  },
);

test("a real scheduled deadline may start a new update after recovering a catch-up", async () => {
  const f = await interruptedUpdate("2026-11-17T02:00Z");
  await f.t.run((ctx) => ctx.db.patch(f.failed.run!._id, { catchUp: true }));
  await f.adminClient.mutation(api.abeka.updateSchedule, {
    schoolId: f.schoolId,
    schedule: { ...dailySchedule, time: "20:00", stopAtPeriodEnd: false },
  });
  f.provider.available = true;
  vi.setSystemTime(Date.parse("2026-11-18T02:01Z"));
  await f.t.mutation(internal.abekaSync.recover, { runId: f.failed.run!._id });
  await finishCurrentSync(f.t);
  const done = await f.adminClient.query(api.abeka.status, {
    schoolId: f.schoolId,
  });
  expect(done.run).toMatchObject({ status: "completed", studentsSynced: 2 });
  expect(done.run?.updateId).toBe(done.run?._id);
  expect(done.run?.updateId).not.toBe(f.failed.run!._id);
  expect(done.run?.catchUp).toBe(true);
  expect(done.connection?.lastSyncStartedAt).toBe(done.run?.startedAt);
  expect(done.connection?.nextSyncAt).toBe(Date.parse("2026-11-19T02:00Z"));
  expect(f.request).toHaveBeenCalledTimes(8);
});

test("recovering a scheduled catch-up after midnight does not create a date-only successor", async () => {
  const f = await resumableSetup();
  vi.setSystemTime(Date.parse("2026-11-17T02:00Z"));
  await f.adminClient.mutation(api.abeka.updateSchedule, {
    schoolId: f.schoolId,
    schedule: { ...dailySchedule, time: "20:00", stopAtPeriodEnd: false },
  });
  let rosters = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.endsWith("StreamingDetails.aspx")) rosters++;
      if (rosters === 2 && url.includes("loginId=43"))
        return new Response(null, {
          status: 503,
          headers: { "Retry-After": "10800" },
        });
      return twoStudentResponse(url);
    }),
  );
  await f.adminClient.mutation(api.abeka.syncNow, { schoolId: f.schoolId });
  vi.setSystemTime(Date.parse("2026-11-18T04:00Z"));
  await finishCurrentSync(f.t);
  const catchUp = await f.adminClient.query(api.abeka.status, {
    schoolId: f.schoolId,
  });
  expect(catchUp.run?.status).toBe("failed");
  const done = await recoverQueuedUpdate(f);
  expect(done.run).toMatchObject({
    status: "completed",
    studentsSynced: 2,
    updateId: catchUp.run!._id,
  });
  expect(rosters).toBe(3);
  expect(done.connection?.lastSyncedAt).toBe(catchUp.connection?.lastSyncedAt);
  expect(done.connection?.nextSyncAt).toBe(Date.parse("2026-11-19T02:00Z"));
});

test("a freshly renewed session that expires resumes pending students without discarding credentials or dates", async () => {
  const f = await resumableSetup();
  vi.setSystemTime(Date.parse("2026-11-18T02:00Z"));
  await f.adminClient.mutation(api.abeka.updateSchedule, {
    schoolId: f.schoolId,
    schedule: { ...dailySchedule, time: "20:00", stopAtPeriodEnd: false },
  });
  const login = vi
    .spyOn(loginProbe, "signInAbeka")
    .mockResolvedValueOnce({ ...verifiedLogin, cookie: "session=first" })
    .mockResolvedValueOnce({ ...verifiedLogin, cookie: "session=second" });
  const request = vi.fn(async (url: string, init?: RequestInit) => {
    const cookie = new Headers(init?.headers).get("Cookie");
    if (
      cookie === "session=first" ||
      (cookie === "session=expired" && url.includes("loginId=43"))
    )
      return new Response(null, { status: 302 });
    return twoStudentResponse(url);
  });
  vi.stubGlobal("fetch", request);
  await f.adminClient.mutation(api.abeka.syncNow, { schoolId: f.schoolId });
  await finishCurrentSync(f.t);
  const failed = await f.adminClient.query(api.abeka.status, {
    schoolId: f.schoolId,
  });
  expect(failed.run).toMatchObject({
    status: "failed",
    studentsSynced: 1,
    failure: { stage: "subjects", reason: "SESSION_EXPIRED" },
  });
  expect(failed.connection?.status).toBe("error");
  expect(failed.connection?.scheduledSyncId).toBeDefined();
  expect(failed.hasCredentials).toBe(true);
  expect(login).toHaveBeenCalledTimes(1);
  const firstReport = await f.adminClient.query(api.abeka.progress, {
    studentId: f.studentId,
  });
  const encrypted = await f.t.run(
    async (ctx) =>
      (
        await ctx.db
          .query("abekaSecrets")
          .withIndex("by_connection", (q) =>
            q.eq("connectionId", f.connectionId),
          )
          .unique()
      )?.encrypted,
  );
  expect(await decryptSession(encrypted!, testKey, f.schoolId)).toBe(
    "session=first",
  );
  request.mockClear();
  const done = await recoverQueuedUpdate(f);
  expect(login).toHaveBeenCalledTimes(2);
  expect(done.run).toMatchObject({
    status: "completed",
    studentsSynced: 2,
    updateId: failed.run!._id,
  });
  expect(request).toHaveBeenCalledTimes(4);
  expect(request.mock.calls.some(([url]) => url.includes("loginId=42"))).toBe(
    false,
  );
  expect(
    await f.adminClient.query(api.abeka.progress, { studentId: f.studentId }),
  ).toEqual(firstReport);
  expect(await f.t.run((ctx) => ctx.db.get(failed.run!._id))).toMatchObject({
    status: "failed",
    failure: failed.run!.failure,
    finishedAt: failed.run!.finishedAt,
  });
  expect(done.connection?.lastSyncedAt).toBe(done.run?.finishedAt);
});

test("repeated fresh-session expiry exhausts the existing recovery budget without a login loop", async () => {
  const f = await resumableSetup();
  const login = vi
    .spyOn(loginProbe, "signInAbeka")
    .mockResolvedValue(verifiedLogin);
  const request = vi.fn(async () => new Response(null, { status: 302 }));
  vi.stubGlobal("fetch", request);
  await f.adminClient.mutation(api.abeka.syncNow, { schoolId: f.schoolId });
  await finishCurrentSync(f.t);
  let stopped = await f.adminClient.query(api.abeka.status, {
    schoolId: f.schoolId,
  });
  const root = stopped.run!._id;
  for (let n = 0; n < ABEKA_MAX_AUTOMATIC_RECOVERIES; n++)
    stopped = await recoverQueuedUpdate(f);
  expect(stopped.run).toMatchObject({
    status: "failed",
    updateId: root,
    failure: { reason: "SESSION_EXPIRED" },
  });
  expect(stopped.run?.recoveryJobId).toBeUndefined();
  expect(stopped.hasCredentials).toBe(true);
  expect(login).toHaveBeenCalledTimes(4);
  expect(request).toHaveBeenCalledTimes(8);
  await vi.advanceTimersByTimeAsync(86_400_000);
  await finishCurrentSync(f.t);
  expect(login).toHaveBeenCalledTimes(4);
});

test("a timeout automatically resumes only pending students and preserves the failed attempt's evidence", async () => {
  const f = await interruptedUpdate("2026-11-18T02:00Z");
  const firstReport = await f.adminClient.query(api.abeka.progress, {
    studentId: f.studentId,
  });
  f.request.mockImplementation(async (url: string) => {
    if (url.includes("loginId=43"))
      throw new DOMException("private URL and cookie", "TimeoutError");
    return twoStudentResponse(url);
  });
  const timedOut = await recoverQueuedUpdate(f);
  expect(timedOut.run).toMatchObject({
    status: "failed",
    studentsSynced: 1,
    updateId: f.failed.run!._id,
    failure: { stage: "subjects", reason: "TIMEOUT" },
  });
  f.request.mockImplementation(twoStudentResponse);
  f.request.mockClear();
  const done = await recoverQueuedUpdate(f);
  expect(done.run).toMatchObject({
    status: "completed",
    studentsSynced: 2,
    updateId: f.failed.run!._id,
  });
  expect(f.request).toHaveBeenCalledTimes(3);
  expect(f.request.mock.calls.some(([url]) => url.includes("loginId=42"))).toBe(
    false,
  );
  expect(
    await f.adminClient.query(api.abeka.progress, { studentId: f.studentId }),
  ).toEqual(firstReport);
  expect(await f.t.run((ctx) => ctx.db.get(timedOut.run!._id))).toMatchObject({
    status: "failed",
    errorCode: "PROVIDER_UNAVAILABLE",
    failure: timedOut.run!.failure,
    finishedAt: timedOut.run!.finishedAt,
  });
  expect(done.hasPendingUpdate).toBe(false);
});

test("automatic recovery has one shared budget and duplicate jobs or callbacks cannot restart it", async () => {
  const f = await interruptedUpdate("2026-11-18T02:00Z");
  let stopped = f.failed;
  for (let i = 0; i < ABEKA_MAX_AUTOMATIC_RECOVERIES; i++) {
    const previous = stopped.run!;
    expect(previous.recoveryAt! - previous.finishedAt!).toBe(
      ABEKA_RECOVERY_DELAY_MS * 2 ** i,
    );
    stopped = await recoverQueuedUpdate(f);
    await f.t.mutation(internal.abekaSync.recover, { runId: previous._id });
    await f.t.mutation(internal.abekaSync.onComplete, {
      workflowId: previous.workflowId as WorkflowId,
      result: { kind: "success", returnValue: null },
      context: { runId: previous._id },
    });
    await finishCurrentSync(f.t);
    expect(
      (await f.adminClient.query(api.abeka.status, { schoolId: f.schoolId }))
        .run?._id,
    ).toBe(stopped.run!._id);
  }
  expect(stopped.run?.recoveryJobId).toBeUndefined();
  expect(
    (await f.t.run((ctx) => ctx.db.get(f.failed.run!._id)))?.recoveries,
  ).toBe(3);
  const runs = await f.t.run((ctx) =>
    ctx.db
      .query("abekaSyncRuns")
      .withIndex("by_connection", (q) => q.eq("connectionId", f.connectionId))
      .take(20),
  );
  expect(runs).toHaveLength(5); // Fixture, initial attempt and three continuations.
  const calls = f.request.mock.calls.length;
  await vi.advanceTimersByTimeAsync(86_400_000);
  await finishCurrentSync(f.t);
  expect(f.request).toHaveBeenCalledTimes(calls);
  expect(
    (await f.adminClient.query(api.abeka.status, { schoolId: f.schoolId })).run
      ?._id,
  ).toBe(stopped.run!._id);
});

test("a recovery across Honduras midnight does not replace today's update or publish a false completion date", async () => {
  const f = await interruptedUpdate("2026-11-18T05:58Z");
  const old = f.failed.run!;
  f.request.mockImplementation(async (url: string) => {
    // The remaining old student works, but today's full pass fails on the first.
    if (url.includes("loginId=42"))
      throw new DOMException("read expired", "TimeoutError");
    return twoStudentResponse(url);
  });
  vi.setSystemTime(Date.parse("2026-11-18T06:01Z"));
  await f.t.mutation(internal.abekaSync.recover, { runId: old._id });
  const recovery = (
    await f.adminClient.query(api.abeka.status, { schoolId: f.schoolId })
  ).run!;
  expect(recovery.updateId).toBe(old._id);
  await finishCurrentSync(f.t);
  const today = await f.adminClient.query(api.abeka.status, {
    schoolId: f.schoolId,
  });
  expect(today.run).toMatchObject({
    status: "failed",
    studentsSynced: 0,
    failure: { reason: "TIMEOUT" },
  });
  expect(today.run?.updateId).toBe(today.run?._id);
  expect(today.run?.updateId).not.toBe(old._id);
  expect(today.connection?.lastSyncedAt).toBe(
    f.failed.connection?.lastSyncedAt,
  );
  expect(today.connection?.lastSyncStartedAt).toBe(
    f.failed.connection?.lastSyncStartedAt,
  );
  expect(await f.t.run((ctx) => ctx.db.get(old._id))).toMatchObject({
    status: "failed",
    errorCode: old.errorCode,
    finishedAt: old.finishedAt,
  });
  await f.t.mutation(internal.abekaSync.onComplete, {
    workflowId: recovery.workflowId as WorkflowId,
    result: { kind: "success", returnValue: null },
    context: { runId: recovery._id },
  });
  expect(
    (await f.adminClient.query(api.abeka.status, { schoolId: f.schoolId })).run
      ?._id,
  ).toBe(today.run?._id);
});

test("saved subjects allow another session renewal before student completion without counting repeated writes", async () => {
  const f = await resumableSetup();
  const login = vi
    .spyOn(loginProbe, "signInAbeka")
    .mockResolvedValueOnce({ ...verifiedLogin, cookie: "session=first" })
    .mockResolvedValueOnce({ ...verifiedLogin, cookie: "session=second" });
  const request = vi.fn(async (url: string, init?: RequestInit) => {
    const cookie = new Headers(init?.headers).get("Cookie");
    if (cookie === "session=expired")
      return new Response(null, { status: 302 });
    if (url.endsWith("StreamingDetails.aspx")) return new Response(rosterHtml);
    if (url.includes("?loginId="))
      return new Response(
        '<input id="hidLoginId" value="42"><select id="ddlClasses"><option value="117">Math</option><option value="118">English</option></select>',
      );
    const subject = JSON.parse(init!.body as string).subjectId;
    if (subject === "118" && cookie === "session=first")
      return new Response(null, { status: 302 });
    if (subject === "117" && cookie === "session=first")
      vi.advanceTimersByTime(61_000);
    return reportResponse(url);
  });
  vi.stubGlobal("fetch", request);
  await f.adminClient.mutation(api.abeka.syncNow, { schoolId: f.schoolId });
  await finishCurrentSync(f.t);
  const done = await f.adminClient.query(api.abeka.status, {
    schoolId: f.schoolId,
  });
  expect(done.run).toMatchObject({
    status: "completed",
    studentsSynced: 1,
    reportsSynced: 2,
    renewals: 2,
  });
  expect(login).toHaveBeenCalledTimes(2);
  expect(done.run?.recoveryJobId).toBeUndefined();
});

test("a repeated report write cannot unlock another password attempt and renewal pauses are diagnosed locally", async () => {
  vi.useFakeTimers();
  const f = await renewalSetup();
  await f.t.run(async (ctx) => {
    await ctx.db.patch(f.runId, { updateId: f.runId, reportsSynced: 1 });
    await ctx.db.patch(f.connectionId, { pendingUpdateId: f.runId });
    await ctx.db.patch(f.studentId, { userId: f.student });
  });
  await f.t.mutation(internal.abekaSync.claimRenewal, { runId: f.runId });
  await f.t.mutation(internal.abekaSync.commitRenewal, {
    runId: f.runId,
    externalSchoolId: "123",
    encrypted: await encryptSession("session=old", testKey, f.schoolId),
  });
  await f.t.run((ctx) =>
    ctx.db.insert("abekaProgress", {
      studentId: f.studentId,
      subjectId: "117",
      subjectName: "Math",
      runId: f.runId,
      syncedAt: 1,
      lessons: [lessonSnapshot],
    }),
  );
  await f.t.mutation(internal.abekaSync.saveProgress, {
    runId: f.runId,
    studentId: f.studentId,
    subjectId: "117",
    lessons: [lessonSnapshot],
  });
  expect((await f.t.run((ctx) => ctx.db.get(f.runId)))?.reportsSynced).toBe(1);
  vi.advanceTimersByTime(61_000);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(null, { status: 302 })),
  );
  const login = vi.spyOn(loginProbe, "signInAbeka");
  await f.t.action(internal.abekaActions.progress, {
    runId: f.runId,
    studentId: f.studentId,
    subjectId: "118",
  });
  const failed = await f.adminClient.query(api.abeka.status, {
    schoolId: f.schoolId,
  });
  expect(failed.run?.failure).toEqual({
    stage: "renewal",
    reason: "SESSION_NO_PROGRESS",
  });
  expect(failed.run?.recoveryJobId).toBeDefined();
  expect(login).not.toHaveBeenCalled();
});

test.each(["disconnect", "revision", "inactive", "new-update"] as const)(
  "an automatic continuation is fenced after %s",
  async (change) => {
    const f = await interruptedUpdate("2026-11-18T02:00Z");
    const old = f.failed.run!;
    vi.setSystemTime(old.recoveryAt!);
    if (change === "disconnect")
      await f.adminClient.mutation(api.abeka.disconnect, {
        schoolId: f.schoolId,
      });
    if (change === "revision")
      await f.t.run((ctx) => ctx.db.patch(f.connectionId, { revision: 2 }));
    if (change === "inactive")
      await f.t.run((ctx) => ctx.db.patch(f.schoolId, { isActive: false }));
    if (change === "new-update") {
      vi.setSystemTime(Date.parse("2026-11-19T02:00Z"));
      await f.adminClient.mutation(api.abeka.syncNow, { schoolId: f.schoolId });
    }
    const latest = (await f.t.run((ctx) => ctx.db.get(f.connectionId)))
      ?.latestRunId;
    await f.t.mutation(internal.abekaSync.recover, { runId: old._id });
    expect(
      (await f.t.run((ctx) => ctx.db.get(f.connectionId)))?.latestRunId,
    ).toBe(latest);
    expect(
      (await f.t.run((ctx) => ctx.db.get(old._id)))?.recoveries,
    ).toBeUndefined();
    if (change === "new-update") await finishCurrentSync(f.t);
    else expect(f.request).not.toHaveBeenCalled();
  },
);

test.each([429, 503])(
  "automatic recovery respects HTTP %s Retry-After without immediate calls",
  async (status) => {
    const f = await resumableSetup();
    const request = vi.fn(
      async () =>
        new Response(null, { status, headers: { "Retry-After": "300" } }),
    );
    vi.stubGlobal("fetch", request);
    await f.adminClient.mutation(api.abeka.syncNow, { schoolId: f.schoolId });
    await finishCurrentSync(f.t);
    const failed = await f.adminClient.query(api.abeka.status, {
      schoolId: f.schoolId,
    });
    expect(failed.run?.failure).toMatchObject({
      stage: "roster",
      reason: "HTTP_STATUS",
      httpStatus: status,
    });
    expect(failed.run?.recoveryAt).toBeGreaterThanOrEqual(
      failed.run!.finishedAt! + 300_000,
    );
    vi.setSystemTime(failed.run!.recoveryAt! - 1);
    await f.t.mutation(internal.abekaSync.recover, { runId: failed.run!._id });
    expect(request).toHaveBeenCalledTimes(1);
  },
);

test.each(["format", "not-found", "credentials"] as const)(
  "automatic recovery does not repeat nonrecoverable %s failures",
  async (kind) => {
    const f = await resumableSetup();
    const login = vi
      .spyOn(loginProbe, "signInAbeka")
      .mockRejectedValue(new loginProbe.LoginProbeError("SIGN_IN_REJECTED"));
    const request = vi.fn(
      async () =>
        new Response(kind === "format" ? "<html>changed</html>" : null, {
          status:
            kind === "credentials" ? 302 : kind === "not-found" ? 404 : 200,
        }),
    );
    vi.stubGlobal("fetch", request);
    await f.adminClient.mutation(api.abeka.syncNow, { schoolId: f.schoolId });
    await finishCurrentSync(f.t);
    const failed = await f.adminClient.query(api.abeka.status, {
      schoolId: f.schoolId,
    });
    expect(failed.run?.status).toBe("failed");
    expect(failed.run?.recoveryJobId).toBeUndefined();
    expect(failed.run?.failure).toMatchObject({
      reason:
        kind === "format"
          ? "RESPONSE_FORMAT"
          : kind === "not-found"
            ? "HTTP_STATUS"
            : "AUTHENTICATION",
    });
    expect(login).toHaveBeenCalledTimes(kind === "credentials" ? 1 : 0);
  },
);

test("an excessive Retry-After preserves the failure instead of scheduling outside Convex limits", async () => {
  const f = await resumableSetup();
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(null, {
          status: 503,
          headers: { "Retry-After": "999999999999" },
        }),
    ),
  );
  await f.adminClient.mutation(api.abeka.syncNow, { schoolId: f.schoolId });
  await finishCurrentSync(f.t);
  const failed = await f.adminClient.query(api.abeka.status, {
    schoolId: f.schoolId,
  });
  expect(failed.run).toMatchObject({
    status: "failed",
    errorCode: "PROVIDER_UNAVAILABLE",
    failure: { reason: "HTTP_STATUS", httpStatus: 503 },
  });
  expect(failed.run?.recoveryJobId).toBeUndefined();
  expect(failed.hasPendingUpdate).toBe(true);
});

test("pending associations run before old reports, with stable pagination and no second-pass duplicate", async () => {
  const { t, adminClient, schoolId, studentId } = await resumableSetup();
  await t.run((ctx) =>
    ctx.db.patch(studentId, { lastSyncedAt: 1, syncPending: undefined }),
  );
  const request = vi.fn(twoStudentResponse);
  vi.stubGlobal("fetch", request);
  await adminClient.mutation(api.abeka.syncNow, { schoolId });
  await finishCurrentSync(t);
  expect(request).toHaveBeenCalledTimes(5);
  expect(request.mock.calls[1][0]).toContain("loginId=43");
  expect(request.mock.calls[3][0]).toContain("loginId=42");
});

test("priority scans across multiple pages do not skip records as completion clears pending flags", async () => {
  const { t, adminClient, schoolId, connectionId, runId, studentId } =
    await resumableSetup();
  const ids = await t.run(async (ctx) => {
    await ctx.db.patch(studentId, { lastSyncedAt: 1, syncPending: undefined });
    const logins: string[] = [];
    for (let i = 44; i < 66; i++) {
      const userId = await ctx.db.insert("users", {
        clerkId: `page-${i}`,
        firstName: "Page",
        lastName: `${i}`,
        fullName: `Page ${i}`,
        isActive: true,
        createdAt: 1,
      });
      await ctx.db.insert("roleAssignments", {
        userId,
        orgType: "school",
        orgId: schoolId,
        role: "student",
        assignedAt: 1,
      });
      await ctx.db.insert("abekaStudents", {
        connectionId,
        rosterRunId: runId,
        loginId: `${i}`,
        name: `Provider ${i}`,
        userId,
        syncPending: true,
      });
      logins.push(`${i}`);
    }
    return logins;
  });
  const roster = twoStudentRoster.replace(
    "</table>",
    `${ids.map((id) => rosterHtml.match(/<tr>.*<\/tr>/)![0].replace('value="42"', `value="${id}"`)).join("")}</table>`,
  );
  const request = vi.fn(async (url: string) => {
    if (url.endsWith("StreamingDetails.aspx")) return new Response(roster);
    const loginId = new URL(url).searchParams.get("loginId");
    const response = reportResponse(url);
    return loginId
      ? new Response(
          (await response.text()).replace('value="42"', `value="${loginId}"`),
        )
      : response;
  });
  vi.stubGlobal("fetch", request);
  await adminClient.mutation(api.abeka.syncNow, { schoolId });
  await finishCurrentSync(t, 1000);
  const calls = request.mock.calls.filter(([url]) => url.includes("?loginId="));
  expect(calls).toHaveLength(24);
  expect(new Set(calls.map(([url]) => url)).size).toBe(24);
  expect(calls.at(-1)![0]).toContain("loginId=42");
  expect(
    (await adminClient.query(api.abeka.status, { schoolId })).run,
  ).toMatchObject({ status: "completed", studentsSynced: 24 });
});

test("renewal permits another expired session only after student progress, with cooldown and an attempt ceiling", async () => {
  const { t, runId, connectionId } = await renewalSetup();
  await t.run(async (ctx) => {
    await ctx.db.patch(runId, { updateId: runId });
    await ctx.db.patch(connectionId, { pendingUpdateId: runId });
  });
  expect(
    await t.mutation(internal.abekaSync.claimRenewal, { runId }),
  ).not.toBeNull();
  expect(await t.mutation(internal.abekaSync.claimRenewal, { runId })).toEqual({
    paused: true,
    reason: "SESSION_IN_FLIGHT",
  });
  await t.mutation(internal.abekaSync.commitRenewal, {
    runId,
    externalSchoolId: "123",
    encrypted: { iv: "00", ciphertext: "00" },
  });
  expect(await t.mutation(internal.abekaSync.claimRenewal, { runId })).toEqual({
    paused: true,
    reason: "SESSION_NO_PROGRESS",
  });
  await t.run(async (ctx) => {
    await ctx.db.patch(runId, { studentsSynced: 1 });
    await ctx.db.patch(connectionId, {
      lastRenewalAttemptAt: Date.now() - 60_001,
    });
  });
  expect(
    await t.mutation(internal.abekaSync.claimRenewal, { runId }),
  ).not.toBeNull();
  await t.run((ctx) =>
    ctx.db.patch(runId, {
      renewals: 6,
      renewalInFlight: false,
      studentsSynced: 2,
    }),
  );
  expect(await t.mutation(internal.abekaSync.claimRenewal, { runId })).toEqual({
    paused: true,
    reason: "RENEWAL_LIMIT",
  });
});

test.each(["PROVIDER_UNAVAILABLE", "LOGIN_FLOW_CHANGED"] as const)(
  "renewal %s is not misreported as rejected credentials",
  async (code) => {
    const { t, runId, adminClient, schoolId } = await renewalSetup();
    vi.spyOn(loginProbe, "signInAbeka").mockRejectedValue(
      new loginProbe.LoginProbeError(code),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 302 })),
    );
    expect(await t.action(internal.abekaActions.roster, { runId })).toBe(false);
    const state = await adminClient.query(api.abeka.status, { schoolId });
    expect(state.connection?.errorCode).toBe(
      code === "PROVIDER_UNAVAILABLE" ? code : "REPORT_FORMAT_CHANGED",
    );
    expect(state.connection?.status).toBe("error");
    expect(state.hasCredentials).toBe(true);
  },
);

async function renewalSetup() {
  const fixture = await setup();
  vi.stubEnv("ABEKA_SESSION_ENCRYPTION_KEY", testKey);
  const encrypted = await encryptSession(
    "session=expired",
    testKey,
    fixture.schoolId,
  );
  const credentials = await encryptCredentials(
    testCredentials,
    testKey,
    fixture.schoolId,
  );
  await fixture.t.run(async (ctx) => {
    await ctx.db.insert("abekaSecrets", {
      connectionId: fixture.connectionId,
      encrypted,
      credentials,
    });
    await ctx.db.patch(fixture.runId, { status: "running" });
  });
  return fixture;
}

test.each([false, true])(
  "operator recovery only downloads the missing student, renewing a missing session when needed (%s)",
  async (missingSession) => {
    vi.useFakeTimers();
    const { t, connectionId, runId, studentId, secondId, student } =
      await renewalSetup();
    await t.run(async (ctx) => {
      await ctx.db.patch(runId, { status: "failed" });
      await ctx.db.patch(connectionId, {
        status: missingSession ? "needs_reconnect" : "connected",
        lastSyncedAt: 123,
        syncSchedule: { ...dailySchedule, mode: "manual" },
      });
      await ctx.db.patch(studentId, { userId: student, syncPending: true });
      if (missingSession) {
        const secret = await ctx.db.query("abekaSecrets").unique();
        await ctx.db.patch(secret!._id, { encrypted: undefined });
      }
    });
    const otherStudent = await t.run((ctx) => ctx.db.get(secondId));
    const login = vi
      .spyOn(loginProbe, "signInAbeka")
      .mockResolvedValue(verifiedLogin);
    const request = vi.fn(async (url: string) => reportResponse(url));
    vi.stubGlobal("fetch", request);
    const args = { connectionId, expectedRosterRunId: runId, studentId };
    const recoveryRunId = await t.mutation(internal.abeka.recoverStudent, args);
    expect(recoveryRunId).not.toBeNull();
    await expect(
      t.mutation(internal.abeka.recoverStudent, args),
    ).rejects.toThrow("SYNC_RUNNING");
    await finishCurrentSync(t);
    expect(login).toHaveBeenCalledTimes(missingSession ? 1 : 0);
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[0][0]).toContain("?loginId=42");
    const state = await t.run(async (ctx) => ({
      run: await ctx.db.get(recoveryRunId!),
      connection: await ctx.db.get(connectionId),
      student: await ctx.db.get(studentId),
      other: await ctx.db.get(secondId),
    }));
    expect(state.run).toMatchObject({
      status: "completed",
      studentsSynced: 1,
      studentId,
    });
    expect(state.connection).toMatchObject({
      status: "connected",
      rosterRunId: runId,
      lastSyncedAt: 123,
    });
    expect(state.student?.userId).toBe(student);
    expect(state.student?.lastSyncedAt).toBeDefined();
    expect(state.student?.syncPending).toBeUndefined();
    expect(state.other).toEqual(otherStudent);
    // Repeating an operator command cannot refresh already recovered reports.
    expect(await t.mutation(internal.abeka.recoverStudent, args)).toBeNull();
    expect(request).toHaveBeenCalledTimes(2);
  },
);

test("operator recovery fences unlinked students, changed rosters and disconnected integrations", async () => {
  const { t, connectionId, runId, studentId, secondId, student } =
    await setup();
  const args = { connectionId, expectedRosterRunId: runId, studentId };
  await expect(t.mutation(internal.abeka.recoverStudent, args)).rejects.toThrow(
    "INVALID_STUDENT",
  );
  await t.run((ctx) => ctx.db.patch(studentId, { userId: student }));
  await expect(t.mutation(internal.abeka.recoverStudent, args)).rejects.toThrow(
    "NEEDS_CREDENTIALS",
  );
  await t.run((ctx) => ctx.db.patch(connectionId, { rosterRunId: undefined }));
  await expect(t.mutation(internal.abeka.recoverStudent, args)).rejects.toThrow(
    "CONNECTION_CHANGED",
  );
  await t.run((ctx) =>
    ctx.db.patch(connectionId, { rosterRunId: runId, status: "disconnected" }),
  );
  await expect(t.mutation(internal.abeka.recoverStudent, args)).rejects.toThrow(
    "NOT_CONNECTED",
  );
  expect(
    (await t.run((ctx) => ctx.db.get(secondId)))?.lastSyncedAt,
  ).toBeUndefined();
});

test("credential connect verifies first and persists only encrypted secrets", async () => {
  vi.useFakeTimers();
  const { t, adminClient, schoolId } = await setup();
  vi.stubEnv("ABEKA_SESSION_ENCRYPTION_KEY", testKey);
  const login = vi
    .spyOn(loginProbe, "signInAbeka")
    .mockResolvedValue(verifiedLogin);
  const request = vi.fn(async () => new Response(rosterHtml));
  vi.stubGlobal("fetch", request);
  const response = await adminClient.fetch(
    `/abeka-credentials?schoolId=${schoolId}`,
    {
      method: "POST",
      headers: credentialHeaders,
      body: JSON.stringify(testCredentials),
    },
  );
  expect(response.status).toBe(202);
  expect(await response.json()).toEqual({ accepted: true });
  expect(login).toHaveBeenCalledTimes(1);
  const secrets = await t.run((ctx) => ctx.db.query("abekaSecrets").collect());
  expect(secrets).toHaveLength(1);
  expect(JSON.stringify(secrets)).not.toContain(testCredentials.password);
  expect(JSON.stringify(secrets)).not.toContain(testCredentials.username);
  expect(
    await decryptCredentials(secrets[0].credentials!, testKey, schoolId),
  ).toEqual(testCredentials);
  expect(await decryptSession(secrets[0].encrypted!, testKey, schoolId)).toBe(
    verifiedLogin.cookie,
  );
  await finishCurrentSync(t);
  const state = await adminClient.query(api.abeka.status, { schoolId });
  expect(state.hasCredentials).toBe(true);
  expect(JSON.stringify(state)).not.toContain("ciphertext");
  expect(state.run?.status).toBe("completed");
  expect(state.run?.studentsSynced).toBe(0);
  expect(request).not.toHaveBeenCalled();
});

test("credential endpoint checks auth, permissions and body bounds before sign-in", async () => {
  const { t, adminClient, schoolId } = await setup();
  vi.stubEnv("ABEKA_SESSION_ENCRYPTION_KEY", testKey);
  const login = vi.spyOn(loginProbe, "signInAbeka");
  const path = `/abeka-credentials?schoolId=${schoolId}`;
  expect(
    (await t.fetch(path, { method: "POST", headers: credentialHeaders }))
      .status,
  ).toBe(401);
  for (const subject of ["principal", "student", "other-admin"]) {
    const response = await t.withIdentity({ subject }).fetch(path, {
      method: "POST",
      headers: credentialHeaders,
      body: JSON.stringify(testCredentials),
    });
    expect(response.status).toBe(400);
    await expect(
      t
        .withIdentity({ subject })
        .mutation(api.abeka.renewSession, { schoolId }),
    ).rejects.toThrow();
  }
  for (const body of [
    "null",
    "bad-json",
    JSON.stringify({ ...testCredentials, password: "x".repeat(9000) }),
  ]) {
    expect(
      (
        await adminClient.fetch(path, {
          method: "POST",
          headers: credentialHeaders,
          body,
        })
      ).status,
    ).toBe(400);
  }
  expect(login).not.toHaveBeenCalled();
});

test("failed or wrong-school credential replacement preserves the current connection", async () => {
  const { t, adminClient, schoolId } = await renewalSetup();
  const before = await t.run(async (ctx) => ({
    connections: await ctx.db.query("abekaConnections").collect(),
    secrets: await ctx.db.query("abekaSecrets").collect(),
  }));
  const login = vi
    .spyOn(loginProbe, "signInAbeka")
    .mockRejectedValue(new Error(testCredentials.password));
  for (const wrongSchool of [false, true]) {
    if (wrongSchool)
      login.mockResolvedValue({ ...verifiedLogin, externalSchoolId: "999" });
    const response = await adminClient.fetch(
      `/abeka-credentials?schoolId=${schoolId}`,
      {
        method: "POST",
        headers: credentialHeaders,
        body: JSON.stringify(testCredentials),
      },
    );
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain(testCredentials.password);
    expect(
      await t.run(async (ctx) => ({
        connections: await ctx.db.query("abekaConnections").collect(),
        secrets: await ctx.db.query("abekaSecrets").collect(),
      })),
    ).toEqual(before);
  }
});

test("disconnect during credential verification cannot be undone by the late response", async () => {
  const { t, adminClient, schoolId } = await setup();
  vi.stubEnv("ABEKA_SESSION_ENCRYPTION_KEY", testKey);
  vi.spyOn(loginProbe, "signInAbeka").mockImplementation(async () => {
    await adminClient.mutation(api.abeka.disconnect, { schoolId });
    return verifiedLogin;
  });
  const response = await adminClient.fetch(
    `/abeka-credentials?schoolId=${schoolId}`,
    {
      method: "POST",
      headers: credentialHeaders,
      body: JSON.stringify(testCredentials),
    },
  );
  expect(response.status).toBe(400);
  expect(
    (await adminClient.query(api.abeka.status, { schoolId })).connection
      ?.status,
  ).toBe("disconnected");
  expect(await t.run((ctx) => ctx.db.query("abekaSecrets").collect())).toEqual(
    [],
  );
});

test("expired session is renewed once and the failed report read is retried", async () => {
  const { t, adminClient, schoolId, runId } = await renewalSetup();
  const login = vi
    .spyOn(loginProbe, "signInAbeka")
    .mockResolvedValue(verifiedLogin);
  const request = vi.fn(async (_url: string, init: RequestInit) =>
    new Headers(init.headers).get("Cookie") === "session=renewed"
      ? new Response(rosterHtml)
      : new Response(null, { status: 302 }),
  );
  vi.stubGlobal("fetch", request);
  expect(await t.action(internal.abekaActions.roster, { runId })).toBe(true);
  expect(login).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledTimes(2);
  expect(
    (await adminClient.query(api.abeka.status, { schoolId })).connection
      ?.status,
  ).toBe("connected");
  // Expiring again in the same run must not submit the password a second time.
  request.mockImplementation(async () => new Response(null, { status: 302 }));
  expect(await t.action(internal.abekaActions.roster, { runId })).toBe(false);
  expect(login).toHaveBeenCalledTimes(1);
  const state = await adminClient.query(api.abeka.status, { schoolId });
  expect(state.connection?.status).toBe("error");
  expect(state.connection?.errorCode).toBe("PROVIDER_UNAVAILABLE");
  expect(state.hasCredentials).toBe(true);
});

test("failed renewal stops weekly work, discards the expired session and keeps encrypted credentials", async () => {
  const { t, adminClient, schoolId, runId } = await renewalSetup();
  const login = vi
    .spyOn(loginProbe, "signInAbeka")
    .mockRejectedValue(new loginProbe.LoginProbeError("SIGN_IN_REJECTED"));
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(null, { status: 302 })),
  );
  expect(await t.action(internal.abekaActions.roster, { runId })).toBe(false);
  expect(
    (await adminClient.query(api.abeka.status, { schoolId })).connection
      ?.scheduledSyncId,
  ).toBeUndefined();
  expect(login).toHaveBeenCalledTimes(1);
  const state = await adminClient.query(api.abeka.status, { schoolId });
  expect(state.connection?.status).toBe("needs_reconnect");
  expect(state.connection?.nextSyncAt).toBeUndefined();
  const secrets = await t.run((ctx) => ctx.db.query("abekaSecrets").collect());
  expect(secrets[0].encrypted).toBeUndefined();
  expect(secrets[0].credentials).toBeDefined();
  await expect(
    adminClient.mutation(api.abeka.renewSession, { schoolId }),
  ).rejects.toThrow("SYNC_COOLDOWN");
});

test("renewal claims are single-use and late renewal commits are revision-fenced", async () => {
  const { t, runId, connectionId } = await renewalSetup();
  expect(
    await t.mutation(internal.abekaSync.claimRenewal, { runId }),
  ).not.toBeNull();
  expect(await t.mutation(internal.abekaSync.claimRenewal, { runId })).toEqual({
    paused: true,
    reason: "SESSION_IN_FLIGHT",
  });
  await t.run((ctx) => ctx.db.patch(connectionId, { revision: 2 }));
  expect(
    await t.mutation(internal.abekaSync.commitRenewal, {
      runId,
      encrypted: { iv: "00", ciphertext: "00" },
      externalSchoolId: "123",
    }),
  ).toBe(false);
});

test("renewal cannot replace a confirmed institution with another account", async () => {
  const { t, adminClient, schoolId, runId } = await renewalSetup();
  vi.spyOn(loginProbe, "signInAbeka").mockResolvedValue({
    ...verifiedLogin,
    externalSchoolId: "999",
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(null, { status: 302 })),
  );
  expect(await t.action(internal.abekaActions.roster, { runId })).toBe(false);
  expect(
    (await adminClient.query(api.abeka.status, { schoolId })).connection
      ?.errorCode,
  ).toBe("SCHOOL_MISMATCH");
  expect(await t.run((ctx) => ctx.db.query("abekaSecrets").collect())).toEqual(
    [],
  );
});

test("manual renewal authenticates without importing reports or changing the completed-sync date", async () => {
  vi.useFakeTimers();
  const { t, adminClient, schoolId, runId, connectionId } =
    await renewalSetup();
  await t.run(async (ctx) => {
    await ctx.db.patch(runId, { status: "failed" });
    await ctx.db.patch(connectionId, { status: "needs_reconnect" });
  });
  const login = vi
    .spyOn(loginProbe, "signInAbeka")
    .mockResolvedValue(verifiedLogin);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(rosterHtml)),
  );
  await adminClient.mutation(api.abeka.renewSession, { schoolId });
  await finishCurrentSync(t);
  expect(login).toHaveBeenCalledTimes(1);
  const state = await adminClient.query(api.abeka.status, { schoolId });
  expect(state.run?.status).toBe("completed");
  expect(state.connection?.status).toBe("connected");
  expect(state.connection?.lastSyncedAt).toBeUndefined();
  expect(state.run?.authenticate).toBe(true);
  expect(state.run?.studentsSynced).toBe(0);
});

test.each([false, true])(
  "authentication-only renewal preserves a paused update and dates without catching up an overdue schedule (failure=%s)",
  async (providerFailure) => {
    vi.useFakeTimers();
    const { t, adminClient, schoolId, connectionId, runId } =
      await renewalSetup();
    const historicalSync = Date.now() - 86_400_000;
    await t.run(async (ctx) => {
      await ctx.db.patch(schoolId, { timeZone: "America/Bogota" });
      await ctx.db.patch(runId, {
        status: "failed",
        updateId: runId,
        studentsSynced: 1,
      });
      await ctx.db.patch(connectionId, {
        pendingUpdateId: runId,
        status: "needs_reconnect",
        lastSyncedAt: historicalSync,
        nextSyncAt: Date.now() - 60_000,
        syncSchedule: { ...dailySchedule, stopAtPeriodEnd: false },
      });
    });
    const login = vi.spyOn(loginProbe, "signInAbeka");
    if (providerFailure)
      login.mockRejectedValue(
        new loginProbe.LoginProbeError("PROVIDER_UNAVAILABLE"),
      );
    else login.mockResolvedValue(verifiedLogin);
    const request = vi.fn();
    vi.stubGlobal("fetch", request);
    await adminClient.mutation(api.abeka.renewSession, { schoolId });
    await finishCurrentSync(t);
    const state = await adminClient.query(api.abeka.status, { schoolId });
    expect(state.connection).toMatchObject({
      status: providerFailure ? "error" : "connected",
      pendingUpdateId: runId,
      lastSyncedAt: historicalSync,
    });
    expect(state.connection?.nextSyncAt).toBeGreaterThan(Date.now());
    expect(state.run).toMatchObject({
      authenticate: true,
      status: providerFailure ? "failed" : "completed",
      studentsSynced: 0,
    });
    expect(request).not.toHaveBeenCalled();
    expect((await t.run((ctx) => ctx.db.get(runId)))?.studentsSynced).toBe(1);
  },
);

test("relinking a completed student during a paused update clears its checkpoint and removes its previous completion count", async () => {
  const { t, adminClient, runId, connectionId, studentId, student } =
    await resumableSetup();
  await t.run(async (ctx) => {
    await ctx.db.patch(runId, {
      status: "failed",
      updateId: runId,
      studentsSynced: 1,
    });
    await ctx.db.patch(connectionId, { pendingUpdateId: runId });
    await ctx.db.patch(studentId, {
      completedUpdateId: runId,
      lastSyncedAt: 1,
      syncPending: undefined,
    });
  });
  await adminClient.mutation(api.abeka.linkStudent, {
    studentId,
    userId: null,
  });
  await adminClient.mutation(api.abeka.linkStudent, {
    studentId,
    userId: student,
  });
  expect(await t.run((ctx) => ctx.db.get(studentId))).toMatchObject({
    userId: student,
    syncPending: true,
    lastSyncedAt: 1,
  });
  expect(
    (await t.run((ctx) => ctx.db.get(studentId)))?.completedUpdateId,
  ).toBeUndefined();
  expect((await t.run((ctx) => ctx.db.get(runId)))?.studentsSynced).toBe(0);
});

test.each(["legacy", "curriculum"])(
  "student profiles expose only connected, linked course progress and react to replacement snapshots (%s)",
  async (mapping) => {
    const {
      t,
      adminClient,
      admin,
      schoolId,
      otherSchool,
      campusId,
      student,
      studentId,
      secondId,
      connectionId,
      runId,
    } = await setup();
    const fixture = await t.run(async (ctx) => {
      const curriculumId = await ctx.db.insert("curriculums", {
        title: "Math",
        schoolId,
        isActive: true,
        createdAt: 1,
        createdBy: admin,
      });
      const classId = await ctx.db.insert("classes", {
        name: "Math A",
        campusId,
        curriculumId,
        students: [student],
        isActive: true,
        createdAt: 1,
        createdBy: admin,
      });
      const unlinkedCurriculumId = await ctx.db.insert("curriculums", {
        title: "Unlinked",
        schoolId,
        isActive: true,
        createdAt: 1,
        createdBy: admin,
      });
      const unlinkedClass = await ctx.db.insert("classes", {
        name: "Math B",
        campusId,
        curriculumId: unlinkedCurriculumId,
        students: [student],
        isActive: true,
        createdAt: 1,
        createdBy: admin,
      });
      const courseId = await ctx.db.insert("abekaCourses", {
        connectionId,
        subjectId: "117",
        name: "Math",
        totalLessons: 170,
        available: true,
      });
      const linkId =
        mapping === "curriculum"
          ? await ctx.db.insert("abekaCurriculumLinks", {
              connectionId,
              courseId,
              curriculumId,
            })
          : await ctx.db.insert("abekaCourseLinks", {
              connectionId,
              courseId,
              classId,
            });
      if (mapping === "curriculum")
        await ctx.db.patch(connectionId, { curriculumLinksMigratedAt: 1 });
      await ctx.db.patch(studentId, { userId: student });
      const progressId = await ctx.db.insert("abekaProgress", {
        studentId,
        subjectId: "117",
        subjectName: "Math",
        runId,
        syncedAt: 1,
        lessons: [
          { ...lessonSnapshot, completed: true },
          {
            ...lessonSnapshot,
            lessonNumber: 2,
            completed: false,
            percentage: 0,
          },
        ],
      });
      // Another student's snapshot must never affect the linked student's percentage.
      await ctx.db.insert("abekaProgressHistory", {
        reportId: progressId,
        date: "2026-10-12",
        percentage: 0.0000013,
      });
      await ctx.db.insert("abekaProgress", {
        studentId: secondId,
        subjectId: "117",
        subjectName: "Math",
        runId,
        syncedAt: 1,
        lessons: [{ ...lessonSnapshot, completed: true }],
      });
      return { classId, unlinkedClass, courseId, linkId, progressId };
    });
    const args = { now: Date.now(), studentId: student, orgSlug: "north" };
    const read = () =>
      adminClient.query(api.student.getStudentDashboardStats, args);
    const ring = async () =>
      (await read())?.classes.find((c) => c.classId === fixture.classId)
        ?.abekaProgress;
    const detailArgs = {
      studentId: student,
      orgSlug: "north",
      classId: fixture.classId,
    };
    const detail = () =>
      adminClient.query(api.student.getAbekaCourseReport, detailArgs);
    const expectedReport = {
      subjectName: "Math",
      syncedAt: 1,
      history: [{ date: "2026-10-12", percentage: 0.0000013 }],
      lessons: [
        { ...lessonSnapshot, completed: true },
        { ...lessonSnapshot, lessonNumber: 2, completed: false, percentage: 0 },
      ].map(({ lessonNumber, percentage, completed, lastViewed }) => ({
        lessonNumber,
        percentage,
        completed,
        lastViewed,
      })),
    };
    expect(await detail()).toEqual(expectedReport);
    expect(
      await t
        .withIdentity({ subject: "student" })
        .query(api.student.getAbekaCourseReport, { classId: fixture.classId }),
    ).toEqual(expectedReport);
    expect(
      await t
        .withIdentity({ subject: "principal" })
        .query(api.student.getAbekaCourseReport, detailArgs),
    ).toEqual(expectedReport);
    const teacherRole = await t.run(async (ctx) => {
      const teacher = await ctx.db.insert("users", {
        clerkId: "teacher",
        firstName: "Teacher",
        lastName: "Test",
        fullName: "Teacher Test",
        isActive: true,
        createdAt: 1,
      });
      await ctx.db.patch(fixture.classId, { teacherId: teacher });
      return ctx.db.insert("roleAssignments", {
        userId: teacher,
        orgId: campusId,
        orgType: "campus",
        role: "teacher",
        assignedAt: 1,
      });
    });
    expect(
      await t
        .withIdentity({ subject: "teacher" })
        .query(api.student.getAbekaCourseReport, detailArgs),
    ).toEqual(expectedReport);
    // Still teaching the student elsewhere opens the profile, not this course.
    await t.run(async (ctx) => {
      const course = (await ctx.db.get(fixture.classId))!;
      await ctx.db.patch(fixture.unlinkedClass, {
        teacherId: course.teacherId,
        students: [student],
      });
      await ctx.db.patch(fixture.classId, { teacherId: undefined });
    });
    const asTeacher = t.withIdentity({ subject: "teacher" });
    expect(
      (
        await asTeacher.query(api.student.getStudentDashboardStats, args)
      )?.classes.map(({ classId }) => classId),
    ).toEqual([fixture.unlinkedClass]);
    expect(
      await asTeacher.query(api.student.getAbekaCourseReport, detailArgs),
    ).toBeNull();
    await t.run((ctx) => ctx.db.delete(teacherRole));
    expect(
      await t
        .withIdentity({ subject: "teacher" })
        .query(api.student.getAbekaCourseReport, detailArgs),
    ).toBeNull();
    for (const subject of ["outsider", "other-admin"]) {
      expect(
        await t
          .withIdentity({ subject })
          .query(api.student.getAbekaCourseReport, detailArgs),
      ).toBeNull();
    }
    expect(
      await t.query(api.student.getAbekaCourseReport, detailArgs),
    ).toBeNull();
    expect(
      await adminClient.query(api.student.getAbekaCourseReport, {
        ...detailArgs,
        classId: fixture.unlinkedClass,
      }),
    ).toBeNull();
    await t.run((ctx) => ctx.db.patch(fixture.classId, { students: [] }));
    expect(await detail()).toBeNull();
    await t.run((ctx) =>
      ctx.db.patch(fixture.classId, { students: [student] }),
    );
    expect(await ring()).toEqual({
      completed: 1,
      total: 2,
      percentage: 50,
      syncedAt: 1,
    });
    expect(
      (await read())?.classes.find((c) => c.classId === fixture.unlinkedClass)
        ?.abekaProgress,
    ).toBeNull();
    expect(
      (
        await t
          .withIdentity({ subject: "student" })
          .query(api.student.getStudentDashboardStats, { now: args.now })
      )?.classes[0].abekaProgress,
    ).toEqual({ completed: 1, total: 2, percentage: 50, syncedAt: 1 });
    expect(
      await t.query(api.student.getStudentDashboardStats, args),
    ).toBeNull();
    expect(
      await t
        .withIdentity({ subject: "outsider" })
        .query(api.student.getStudentDashboardStats, args),
    ).toBeNull();
    expect(
      await t
        .withIdentity({ subject: "other-admin" })
        .query(api.student.getStudentDashboardStats, args),
    ).toBeNull();

    await t.run((ctx) =>
      ctx.db.patch(fixture.progressId, {
        lessons: [{ ...lessonSnapshot, completed: false, percentage: 0 }],
        syncedAt: 2,
      }),
    );
    expect(await ring()).toEqual({
      completed: 0,
      total: 1,
      percentage: 0,
      syncedAt: 2,
    });
    expect(await detail()).toMatchObject({
      syncedAt: 2,
      lessons: [{ percentage: 0 }],
    });
    await t.run((ctx) =>
      ctx.db.patch(fixture.progressId, {
        lessons: [{ ...lessonSnapshot, completed: true }],
      }),
    );
    expect(await ring()).toEqual({
      completed: 1,
      total: 1,
      percentage: 100,
      syncedAt: 2,
    });
    for (const { percentages, expected } of [
      {
        percentages: Array.from({ length: 170 }, (_, i) => (i === 8 ? 54 : 0)),
        expected: 0.32,
      },
      { percentages: [100, 54, 0], expected: 51.33 },
      { percentages: [12.5, 37.5], expected: 25 },
      { percentages: [0, 0], expected: 0 },
      { percentages: [100, 100], expected: 100 },
    ]) {
      await t.run((ctx) =>
        ctx.db.patch(fixture.progressId, {
          lessons: percentages.map((percentage, i) => ({
            ...lessonSnapshot,
            lessonNumber: i + 1,
            percentage,
            completed: percentage === 100,
          })),
        }),
      );
      expect(await ring()).toEqual({
        completed: percentages.filter((p) => p === 100).length,
        total: percentages.length,
        percentage: expected,
        syncedAt: 2,
      });
    }
    for (const status of [
      "disconnected",
      "needs_reconnect",
      "error",
      "needs_confirmation",
      "connecting",
    ] as const) {
      await t.run((ctx) => ctx.db.patch(connectionId, { status }));
      expect(await ring()).toBeNull();
      expect(await detail()).toBeNull();
    }
    await t.run((ctx) =>
      ctx.db.patch(connectionId, { status: "connected", confirmed: false }),
    );
    expect(await ring()).toBeNull();
    await t.run((ctx) => ctx.db.patch(connectionId, { confirmed: true }));
    expect(await ring()).not.toBeNull();
    await t.run((ctx) => ctx.db.patch(studentId, { userId: undefined }));
    expect(await ring()).toBeNull();
    expect(await detail()).toBeNull();
    await t.run((ctx) => ctx.db.patch(studentId, { userId: student }));
    await t.run((ctx) => ctx.db.patch(fixture.courseId, { available: false }));
    expect(await ring()).toBeNull();
    expect(await detail()).toBeNull();
    await t.run((ctx) =>
      ctx.db.patch(fixture.courseId, { available: true, subjectId: "missing" }),
    );
    expect(await ring()).toBeNull();
    await t.run((ctx) => ctx.db.patch(fixture.courseId, { subjectId: "117" }));
    await t.run((ctx) =>
      ctx.db.patch(fixture.classId, { schoolId: otherSchool }),
    );
    expect(await ring()).toBeNull();
    await t.run((ctx) => ctx.db.patch(fixture.classId, { schoolId: schoolId }));
    await t.run((ctx) => ctx.db.delete(fixture.linkId));
    expect(await ring()).toBeNull();
  },
);

async function curriculumLinkFixture(classCount = 2) {
  const base = await setup();
  const ids = await base.t.run(async (ctx) => {
    const curriculumId = await ctx.db.insert("curriculums", {
      title: "Shared Math",
      schoolId: base.schoolId,
      isActive: true,
      createdAt: 1,
      createdBy: base.admin,
    });
    const courseId = await ctx.db.insert("abekaCourses", {
      connectionId: base.connectionId,
      subjectId: "117",
      name: "Math",
      totalLessons: 170,
      available: true,
    });
    const classIds = [];
    for (let i = 0; i < classCount; i++) {
      const classId = await ctx.db.insert("classes", {
        name: `Math ${i}`,
        curriculumId,
        campusId: base.campusId,
        students: [base.student],
        isActive: true,
        createdAt: 1,
        createdBy: base.admin,
      });
      classIds.push(classId);
      await ctx.db.insert("abekaCourseLinks", {
        connectionId: base.connectionId,
        courseId,
        classId,
      });
    }
    await ctx.db.patch(base.studentId, { userId: base.student });
    const progressId = await ctx.db.insert("abekaProgress", {
      studentId: base.studentId,
      subjectId: "117",
      subjectName: "Math",
      runId: base.runId,
      syncedAt: 123,
      lessons: [
        { ...lessonSnapshot, completed: false, percentage: 54 },
        { ...lessonSnapshot, lessonNumber: 2, completed: false, percentage: 0 },
      ],
    });
    return { curriculumId, courseId, classIds, progressId };
  });
  return { ...base, ...ids };
}

test("curriculum migration deduplicates class links, preserves snapshots and both profile rings, and never resurrects removed links", async () => {
  const f = await curriculumLinkFixture();
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  const snapshot = () =>
    f.t.run(async (ctx) => ({
      progress: await ctx.db.query("abekaProgress").collect(),
      students: await ctx.db.query("abekaStudents").collect(),
      legacy: await ctx.db.query("abekaCourseLinks").collect(),
      secrets: await ctx.db.query("abekaSecrets").collect(),
    }));
  const before = await snapshot();
  const dashboardArgs = { studentId: f.student, orgSlug: "north", now: 1 };
  const beforeDashboard = await f.adminClient.query(
    api.student.getStudentDashboardStats,
    dashboardArgs,
  );
  const reportArgs = {
    studentId: f.student,
    orgSlug: "north",
    classId: f.classIds[0],
  };
  const beforeReport = await f.adminClient.query(
    api.student.getAbekaCourseReport,
    reportArgs,
  );
  const preview = await f.t.query(
    internal.abekaCurriculumLinks.previewMigration,
    {
      connectionId: f.connectionId,
      paginationOpts: { cursor: null, numItems: 50 },
    },
  );
  expect(preview.page.map((r) => r.curriculumId)).toEqual([
    f.curriculumId,
    f.curriculumId,
  ]);
  expect(await snapshot()).toEqual(before);
  expect(
    await f.t.mutation(internal.abekaCurriculumLinks.migrateBatch, {
      connectionId: f.connectionId,
    }),
  ).toEqual({ done: true, processed: 2 });
  expect(await snapshot()).toEqual(before);
  expect(
    await f.adminClient.query(
      api.student.getStudentDashboardStats,
      dashboardArgs,
    ),
  ).toEqual(beforeDashboard);
  expect(
    await f.adminClient.query(api.student.getAbekaCourseReport, reportArgs),
  ).toEqual(beforeReport);
  for (const subject of ["student", "principal"]) {
    expect(
      await f.t
        .withIdentity({ subject })
        .query(api.student.getAbekaCourseReport, reportArgs),
    ).toEqual(beforeReport);
  }
  for (const subject of ["outsider", "other-admin"]) {
    expect(
      await f.t
        .withIdentity({ subject })
        .query(api.student.getAbekaCourseReport, reportArgs),
    ).toBeNull();
  }
  const catalog = await f.adminClient.query(api.abekaCurriculumLinks.courses, {
    schoolId: f.schoolId,
    paginationOpts: { cursor: null, numItems: 25 },
  });
  expect(catalog.page[0].links).toEqual([
    { curriculumId: f.curriculumId, name: "Shared Math", active: true },
  ]);
  // New campus/period classes inherit the mapping, but the report remains personal.
  const newClass = await f.t.run(async (ctx) => {
    const campusId = await ctx.db.insert("campuses", {
      name: "South",
      slug: "south",
      schoolId: f.schoolId,
      isActive: true,
      createdAt: 1,
      createdBy: f.admin,
    });
    await ctx.db.insert("roleAssignments", {
      userId: f.student,
      orgId: campusId,
      orgType: "campus",
      role: "student",
      assignedAt: 1,
    });
    return ctx.db.insert("classes", {
      name: "New period",
      curriculumId: f.curriculumId,
      campusId,
      students: [f.student],
      isActive: true,
      createdAt: 1,
      createdBy: f.admin,
    });
  });
  expect(
    await f.adminClient.query(api.student.getAbekaCourseReport, {
      ...reportArgs,
      orgSlug: "south",
      classId: newClass,
    }),
  ).toEqual(beforeReport);
  const newDashboard = await f.adminClient.query(
    api.student.getStudentDashboardStats,
    { ...dashboardArgs, orgSlug: "south" },
  );
  expect(newDashboard?.classes[0].abekaProgress).toEqual({
    completed: 0,
    total: 2,
    percentage: 27,
    syncedAt: 123,
  });
  await f.adminClient.mutation(api.abekaCurriculumLinks.link, {
    courseId: f.courseId,
    curriculumId: f.curriculumId,
    remove: true,
  });
  expect(
    await f.adminClient.query(api.student.getAbekaCourseReport, reportArgs),
  ).toBeNull();
  expect(
    await f.t.mutation(internal.abekaCurriculumLinks.migrateBatch, {
      connectionId: f.connectionId,
    }),
  ).toEqual({ done: true, processed: 0 });
  expect(
    await f.adminClient.query(api.student.getAbekaCourseReport, reportArgs),
  ).toBeNull();
  await expect(
    f.adminClient.mutation(api.abekaCatalog.linkCourse, {
      courseId: f.courseId,
      classId: f.classIds[0],
      campusId: f.campusId,
    }),
  ).rejects.toThrow("CURRICULUM_LINKS_REQUIRED");
  expect(await snapshot()).toEqual(before);
  expect(request).not.toHaveBeenCalled();
});

test("curriculum migration resumes bounded batches without exposing partial mappings", async () => {
  const f = await curriculumLinkFixture(51);
  expect(
    await f.t.mutation(internal.abekaCurriculumLinks.migrateBatch, {
      connectionId: f.connectionId,
    }),
  ).toEqual({ done: false, processed: 50 });
  expect(
    (await f.t.run((ctx) => ctx.db.get(f.connectionId)))
      ?.curriculumLinksMigratedAt,
  ).toBeUndefined();
  await expect(
    f.adminClient.mutation(api.abekaCatalog.linkCourse, {
      courseId: f.courseId,
      classId: f.classIds[0],
      remove: true,
    }),
  ).rejects.toThrow("CURRICULUM_LINKS_REQUIRED");
  await expect(
    f.adminClient.mutation(api.abekaCurriculumLinks.link, {
      courseId: f.courseId,
      curriculumId: f.curriculumId,
    }),
  ).rejects.toThrow("MIGRATION_REQUIRED");
  expect(
    await f.adminClient.query(api.student.getAbekaCourseReport, {
      studentId: f.student,
      orgSlug: "north",
      classId: f.classIds[50],
    }),
  ).not.toBeNull();
  expect(
    await f.t.mutation(internal.abekaCurriculumLinks.migrateBatch, {
      connectionId: f.connectionId,
    }),
  ).toEqual({ done: true, processed: 1 });
  expect(
    (await f.t.run((ctx) => ctx.db.query("abekaCurriculumLinks").collect()))
      .length,
  ).toBe(1);
});

test.each(["admin", "principal"])(
  "curriculum migration fences linked class changes between batches for %s and releases them at completion",
  async (role) => {
    const f = await curriculumLinkFixture(51);
    const client = f.t.withIdentity({ subject: role });
    const {
      processedClassId,
      pendingClassId,
      otherCurriculumId,
      unlinkedClassId,
    } = await f.t.run(async (ctx) => {
      await ctx.db.patch(f.schoolId, { timeZone: "America/Bogota" });
      const academicPeriodId = await ctx.db.insert("academicPeriods", {
        schoolId: f.schoolId,
        name: "Test period",
        startDate: "2027-01-01",
        endDate: "2027-12-31",
        createdAt: 1,
        createdBy: f.admin,
      });
      const otherCurriculumId = await ctx.db.insert("curriculums", {
        schoolId: f.schoolId,
        title: "Other curriculum",
        isActive: true,
        createdAt: 1,
        createdBy: f.admin,
      });
      const links = await ctx.db
        .query("abekaCourseLinks")
        .withIndex("by_connectionId_and_classId", (q) =>
          q.eq("connectionId", f.connectionId),
        )
        .collect();
      const processedClassId = links[0].classId;
      const pendingClassId = links[50].classId;
      for (const classId of [processedClassId, pendingClassId]) {
        await ctx.db.patch(classId, { academicPeriodId, students: [] });
      }
      // Keep the legacy catalog within its 50-links-per-subject limit.
      const otherCourseId = await ctx.db.insert("abekaCourses", {
        connectionId: f.connectionId,
        subjectId: "118",
        name: "Other subject",
        totalLessons: 170,
        available: true,
      });
      await ctx.db.patch(links[50]._id, { courseId: otherCourseId });
      await ctx.db.patch(pendingClassId, { curriculumId: otherCurriculumId });
      const unlinkedClassId = await ctx.db.insert("classes", {
        name: "Unlinked course",
        curriculumId: f.curriculumId,
        campusId: f.campusId,
        academicPeriodId,
        students: [],
        isActive: true,
        createdAt: 1,
        createdBy: f.admin,
      });
      return {
        processedClassId,
        pendingClassId,
        otherCurriculumId,
        unlinkedClassId,
      };
    });
    const snapshot = () =>
      f.t.run(async (ctx) => ({
        classes: await ctx.db.query("classes").collect(),
        progress: await ctx.db.get(f.progressId),
        legacyLinks: await ctx.db.query("abekaCourseLinks").collect(),
        links: await ctx.db.query("abekaCurriculumLinks").collect(),
        jobs: await ctx.db.system.query("_scheduled_functions").collect(),
      }));
    // A pending (not yet started) migration must not block normal edits.
    await client.mutation(api.classes.update, {
      classId: processedClassId,
      curriculumId: otherCurriculumId,
    });
    await client.mutation(api.classes.update, {
      classId: processedClassId,
      curriculumId: f.curriculumId,
    });
    expect(
      await f.t.mutation(internal.abekaCurriculumLinks.migrateBatch, {
        connectionId: f.connectionId,
      }),
    ).toEqual({ done: false, processed: 50 });
    const before = await snapshot();
    // Both copied and not-yet-copied rows stay stable, even if disconnected.
    for (const status of ["connected", "disconnected"] as const) {
      await f.t.run((ctx) => ctx.db.patch(f.connectionId, { status }));
      for (const classId of [processedClassId, pendingClassId]) {
        await expect(
          client.mutation(api.classes.update, {
            classId,
            curriculumId:
              classId === processedClassId ? otherCurriculumId : f.curriculumId,
          }),
        ).rejects.toThrow("ABEKA_CURRICULUM_MIGRATION_IN_PROGRESS");
        await expect(
          client.mutation(api.classes.remove, {
            id: classId,
          }),
        ).rejects.toThrow("ABEKA_CURRICULUM_MIGRATION_IN_PROGRESS");
      }
    }
    expect(await snapshot()).toEqual(before);
    await client.mutation(api.classes.update, {
      classId: processedClassId,
      name: "Renamed safely",
      curriculumId: f.curriculumId,
    });
    await client.mutation(api.classes.update, {
      classId: unlinkedClassId,
      curriculumId: otherCurriculumId,
    });
    await client.mutation(api.classes.remove, { id: unlinkedClassId });
    await f.t.run((ctx) =>
      ctx.db.patch(f.connectionId, { status: "connected" }),
    );
    expect(
      await f.t.mutation(internal.abekaCurriculumLinks.migrateBatch, {
        connectionId: f.connectionId,
      }),
    ).toEqual({ done: true, processed: 1 });
    expect(
      await f.adminClient.query(api.student.getAbekaCourseReport, {
        studentId: f.student,
        orgSlug: "north",
        classId: f.classIds.find(
          (id) => id !== processedClassId && id !== pendingClassId,
        )!,
      }),
    ).not.toBeNull();
    await client.mutation(api.classes.update, {
      classId: processedClassId,
      curriculumId: otherCurriculumId,
    });
    await client.mutation(api.classes.remove, { id: pendingClassId });
    expect(await f.t.run((ctx) => ctx.db.get(f.progressId))).toEqual(
      before.progress,
    );
    expect(
      (await f.t.run((ctx) => ctx.db.get(f.connectionId)))
        ?.curriculumLinksMigrationCursor,
    ).toBeUndefined();
  },
);

test("curriculum migration refuses conflicting or unowned mappings atomically", async () => {
  const f = await curriculumLinkFixture();
  await f.t.run(async (ctx) => {
    const otherCourse = await ctx.db.insert("abekaCourses", {
      connectionId: f.connectionId,
      subjectId: "118",
      name: "Other",
      totalLessons: 170,
      available: true,
    });
    const link = await ctx.db
      .query("abekaCourseLinks")
      .withIndex("by_connectionId_and_classId", (q) =>
        q.eq("connectionId", f.connectionId).eq("classId", f.classIds[1]),
      )
      .unique();
    await ctx.db.patch(link!._id, { courseId: otherCourse });
  });
  await expect(
    f.t.mutation(internal.abekaCurriculumLinks.migrateBatch, {
      connectionId: f.connectionId,
    }),
  ).rejects.toThrow("CONFLICTING_CURRICULUM_LINKS");
  expect(
    await f.t.run((ctx) => ctx.db.query("abekaCurriculumLinks").collect()),
  ).toEqual([]);
  expect(
    (await f.t.run((ctx) => ctx.db.get(f.connectionId)))
      ?.curriculumLinksMigratedAt,
  ).toBeUndefined();
  await f.t.run((ctx) => ctx.db.patch(f.curriculumId, { schoolId: undefined }));
  const preview = await f.t.query(
    internal.abekaCurriculumLinks.previewMigration,
    {
      connectionId: f.connectionId,
      paginationOpts: { cursor: null, numItems: 50 },
    },
  );
  expect(preview.page.every((r) => r.curriculumId === null)).toBe(true);
  await expect(
    f.t.mutation(internal.abekaCurriculumLinks.migrateBatch, {
      connectionId: f.connectionId,
    }),
  ).rejects.toThrow("INVALID_LEGACY_LINK");
});

test("curriculum links are admin-only, institution-scoped, idempotent and survive disconnect", async () => {
  const f = await curriculumLinkFixture();
  await f.t.mutation(internal.abekaCurriculumLinks.migrateBatch, {
    connectionId: f.connectionId,
  });
  const ids = await f.t.run(async (ctx) => {
    const base = {
      title: "Another",
      isActive: true,
      createdAt: 1,
      createdBy: f.admin,
    };
    return {
      own: await ctx.db.insert("curriculums", {
        ...base,
        schoolId: f.schoolId,
      }),
      foreign: await ctx.db.insert("curriculums", {
        ...base,
        schoolId: f.otherSchool,
      }),
      legacy: await ctx.db.insert("curriculums", base),
      inactive: await ctx.db.insert("curriculums", {
        ...base,
        schoolId: f.schoolId,
        isActive: false,
      }),
      otherCourse: await ctx.db.insert("abekaCourses", {
        connectionId: f.connectionId,
        subjectId: "118",
        name: "Other",
        totalLessons: 170,
        available: true,
      }),
    };
  });
  const args = { courseId: f.courseId, curriculumId: ids.own };
  await f.adminClient.mutation(api.abekaCurriculumLinks.link, args);
  await f.adminClient.mutation(api.abekaCurriculumLinks.link, args);
  await expect(
    f.adminClient.mutation(api.abekaCurriculumLinks.link, {
      ...args,
      courseId: ids.otherCourse,
    }),
  ).rejects.toThrow("ALREADY_LINKED");
  for (const curriculumId of [ids.foreign, ids.legacy, ids.inactive]) {
    await expect(
      f.adminClient.mutation(api.abekaCurriculumLinks.link, {
        ...args,
        curriculumId,
      }),
    ).rejects.toThrow("INVALID_CURRICULUM");
  }
  for (const subject of ["student", "principal", "other-admin"]) {
    await expect(
      f.t
        .withIdentity({ subject })
        .mutation(api.abekaCurriculumLinks.link, args),
    ).rejects.toThrow("FORBIDDEN");
    await expect(
      f.t.withIdentity({ subject }).query(api.abekaCurriculumLinks.candidates, {
        schoolId: f.schoolId,
        paginationOpts: { cursor: null, numItems: 25 },
      }),
    ).rejects.toThrow("FORBIDDEN");
  }
  const candidates = await f.adminClient.query(
    api.abekaCurriculumLinks.candidates,
    { schoolId: f.schoolId, paginationOpts: { cursor: null, numItems: 25 } },
  );
  expect(new Set(candidates.page.map((c) => c.id))).toEqual(
    new Set([f.curriculumId, ids.own]),
  );
  await expect(
    f.adminClient.mutation(api.curriculums.remove, { id: ids.own }),
  ).rejects.toThrow("CURRICULUM_LINKED_TO_ABEKA");
  const links = await f.t.run((ctx) =>
    ctx.db.query("abekaCurriculumLinks").collect(),
  );
  await f.t.run((ctx) =>
    ctx.db.patch(f.runId, { status: "running", catalog: true }),
  );
  await f.t.mutation(internal.abekaCatalog.commit, {
    runId: f.runId,
    subjects: [{ subjectId: "118", name: "Other", totalLessons: 170 }],
  });
  expect(
    await f.t.run((ctx) => ctx.db.query("abekaCurriculumLinks").collect()),
  ).toEqual(links);
  await f.t.mutation(internal.abekaCatalog.commit, {
    runId: f.runId,
    subjects: [{ subjectId: "117", name: "Math", totalLessons: 170 }],
  });
  await f.t.run((ctx) =>
    ctx.db.patch(f.runId, { status: "completed", catalog: undefined }),
  );
  expect(
    await f.t.run((ctx) => ctx.db.query("abekaCurriculumLinks").collect()),
  ).toEqual(links);
  await f.adminClient.mutation(api.abeka.disconnect, { schoolId: f.schoolId });
  expect(
    await f.t.run((ctx) => ctx.db.query("abekaCurriculumLinks").collect()),
  ).toEqual(links);
  await f.t.run((ctx) => ctx.db.patch(f.connectionId, { status: "connected" }));
  expect(
    await f.adminClient.query(api.student.getAbekaCourseReport, {
      studentId: f.student,
      orgSlug: "north",
      classId: f.classIds[0],
    }),
  ).not.toBeNull();
  await f.t.run((ctx) => ctx.db.patch(ids.own, { isActive: false }));
  await f.adminClient.mutation(api.abekaCurriculumLinks.link, {
    ...args,
    remove: true,
  });
  expect(
    (await f.t.run((ctx) => ctx.db.query("abekaCurriculumLinks").collect()))
      .length,
  ).toBe(1);
});

async function setup() {
  const t = convexTest(schema, modules);
  workflow.register(t);
  rateLimiter.register(t);
  const ids = await t.run(async (ctx) => {
    const users = [];
    for (const name of [
      "admin",
      "principal",
      "student",
      "outsider",
      "other-admin",
    ])
      users.push(
        await ctx.db.insert("users", {
          clerkId: name,
          firstName: name,
          lastName: "Test",
          fullName: `${name} Test`,
          isActive: true,
          createdAt: 1,
        }),
      );
    const [admin, principal, student, outsider, otherAdmin] = users;
    const schoolId = await ctx.db.insert("schools", {
      name: "School",
      slug: "school",
      isActive: true,
      createdAt: 1,
      createdBy: admin,
    });
    const otherSchool = await ctx.db.insert("schools", {
      name: "Other",
      slug: "other",
      isActive: true,
      createdAt: 1,
      createdBy: otherAdmin,
    });
    const campusId = await ctx.db.insert("campuses", {
      name: "North",
      slug: "north",
      schoolId,
      isActive: true,
      createdAt: 1,
      createdBy: admin,
    });
    await ctx.db.insert("roleAssignments", {
      userId: admin,
      orgId: schoolId,
      orgType: "school",
      role: "admin",
      assignedAt: 1,
    });
    await ctx.db.insert("roleAssignments", {
      userId: otherAdmin,
      orgId: otherSchool,
      orgType: "school",
      role: "admin",
      assignedAt: 1,
    });
    await ctx.db.insert("roleAssignments", {
      userId: principal,
      orgId: campusId,
      orgType: "campus",
      role: "principal",
      schoolId,
      assignedAt: 1,
    });
    await ctx.db.insert("roleAssignments", {
      userId: student,
      orgId: campusId,
      orgType: "campus",
      role: "student",
      assignedAt: 1,
    }); // Legacy membership: no denormalized school.
    await ctx.db.insert("roleAssignments", {
      userId: outsider,
      orgId: otherSchool,
      orgType: "school",
      role: "student",
      assignedAt: 1,
    });
    const connectionId = await ctx.db.insert("abekaConnections", {
      schoolId,
      status: "connected",
      revision: 1,
      confirmed: true,
      connectedBy: admin,
      externalSchoolId: "123",
      catalogSyncedAt: 1,
    });
    const runId = await ctx.db.insert("abekaSyncRuns", {
      connectionId,
      revision: 1,
      status: "completed",
      startedAt: 1,
      studentsSynced: 0,
    });
    await ctx.db.patch(connectionId, {
      latestRunId: runId,
      rosterRunId: runId,
    });
    const studentId = await ctx.db.insert("abekaStudents", {
      connectionId,
      name: "Provider Student",
      loginId: "42",
      rosterRunId: runId,
    });
    const secondId = await ctx.db.insert("abekaStudents", {
      connectionId,
      name: "Provider Second",
      loginId: "43",
      rosterRunId: runId,
    });
    return {
      schoolId,
      otherSchool,
      campusId,
      connectionId,
      runId,
      studentId,
      secondId,
      student,
      outsider,
      admin,
    };
  });
  return { t, ...ids, adminClient: t.withIdentity({ subject: "admin" }) };
}

test("outbound permits share one bucket across concurrent callers and do not burst", async () => {
  vi.useFakeTimers();
  const { t } = await setup();
  const permits = await Promise.all(
    Array.from({ length: 8 }, () =>
      t.mutation(internal.abekaSync.requestPermit, {}),
    ),
  );
  expect(permits.filter((p) => p.ok)).toHaveLength(1);
  expect(
    permits.filter((p) => !p.ok).every((p) => p.retryAfter === 1_000),
  ).toBe(true);
  vi.advanceTimersByTime(999);
  expect((await t.mutation(internal.abekaSync.requestPermit, {})).ok).toBe(
    false,
  );
  vi.advanceTimersByTime(1);
  expect((await t.mutation(internal.abekaSync.requestPermit, {})).ok).toBe(
    true,
  );
});

test("provider backoff applies to all callers, is never shortened, and preserves reports", async () => {
  vi.useFakeTimers();
  const { t } = await setup();
  const before = await t.run(async (ctx) => ({
    connections: await ctx.db.query("abekaConnections").collect(),
    students: await ctx.db.query("abekaStudents").collect(),
  }));
  await t.mutation(internal.abekaSync.pauseProvider, {
    until: Date.now() + 120_000,
  });
  await t.mutation(internal.abekaSync.pauseProvider, {
    until: Date.now() + 60_000,
  });
  vi.advanceTimersByTime(60_000);
  expect(await t.mutation(internal.abekaSync.requestPermit, {})).toMatchObject({
    ok: false,
    stopped: true,
    retryAfter: 60_000,
  });
  vi.advanceTimersByTime(60_000);
  expect((await t.mutation(internal.abekaSync.requestPermit, {})).ok).toBe(
    true,
  );
  expect(
    await t.run(async (ctx) => ({
      connections: await ctx.db.query("abekaConnections").collect(),
      students: await ctx.db.query("abekaStudents").collect(),
    })),
  ).toEqual(before);
});

const lessonSnapshot = {
  subjectName: "Math",
  lessonNumber: 1,
  percentage: 100,
  completed: true,
  lengthSeconds: 600,
  watchedSeconds: 700,
  lastViewed: "09/24/2026",
  segmentId: "1",
  subscriptionItem: "2",
  subscriptionNumber: "3",
};

async function linkedRunningSetup() {
  const fixture = await renewalSetup();
  await fixture.t.run(async (ctx) => {
    await ctx.db.patch(fixture.studentId, { userId: fixture.student });
  });
  return fixture;
}

test("progress replaces the provider snapshot, including decreases and removed lessons, without duplicates", async () => {
  const { t, adminClient, runId, studentId, connectionId } =
    await linkedRunningSetup();
  const args = { runId, studentId, subjectId: "117" };
  await t.mutation(internal.abekaSync.saveProgress, {
    ...args,
    lessons: [lessonSnapshot, { ...lessonSnapshot, lessonNumber: 2 }],
  });
  const before = await adminClient.query(api.abeka.progress, { studentId });
  const nextRunId = await t.run(async (ctx) => {
    await ctx.db.patch(runId, { status: "completed" });
    const next = await ctx.db.insert("abekaSyncRuns", {
      connectionId,
      revision: 1,
      status: "running",
      startedAt: Date.now(),
      studentsSynced: 0,
    });
    await ctx.db.patch(connectionId, { latestRunId: next, rosterRunId: next });
    await ctx.db.patch(studentId, { rosterRunId: next });
    return next;
  });
  const corrected = {
    ...lessonSnapshot,
    percentage: 9,
    completed: false,
    watchedSeconds: 54,
  };
  await t.mutation(internal.abekaSync.saveProgress, {
    ...args,
    runId: nextRunId,
    lessons: [corrected],
  });
  await t.mutation(internal.abekaSync.saveProgress, {
    ...args,
    runId: nextRunId,
    lessons: [corrected],
  });
  const after = await adminClient.query(api.abeka.progress, { studentId });
  expect(after).toHaveLength(1);
  expect(after[0]._id).toBe(before[0]._id);
  expect(after[0].lessons).toEqual([corrected]);
  expect(after[0].runId).toBe(nextRunId);
});

test("daily history uses institutional days and raw partial progress; retries replace only that day's point", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-25T04:59:00Z"));
  const { t, adminClient, runId, studentId, schoolId, student } =
    await linkedRunningSetup();
  await t.run((ctx) => ctx.db.patch(schoolId, { timeZone: "America/Bogota" }));
  const links = await t.run((ctx) =>
    ctx.db.query("abekaCurriculumLinks").collect(),
  );
  const save = (partial: number) =>
    t.mutation(internal.abekaSync.saveProgress, {
      runId,
      studentId,
      subjectId: "117",
      lessons: Array.from({ length: 170 }, (_, i) => ({
        ...lessonSnapshot,
        lessonNumber: i + 1,
        percentage: i === 0 ? partial : 0,
        completed: false,
      })),
    });
  await save(54);
  await save(53); // A provider correction, not a new lesson or a maximum.
  expect(
    (await adminClient.query(api.abeka.progress, { studentId }))[0].history,
  ).toEqual([{ date: "2026-09-24", percentage: 53 / 170 }]);
  vi.setSystemTime(new Date("2026-09-25T05:01:00Z"));
  await save(54);
  const report = (
    await adminClient.query(api.abeka.progress, { studentId })
  )[0];
  expect(report.history).toEqual([
    { date: "2026-09-24", percentage: 53 / 170 },
    { date: "2026-09-25", percentage: 54 / 170 },
  ]);
  expect(report.lessons[0].percentage).toBe(54);
  expect(await t.run((ctx) => ctx.db.get(studentId))).toMatchObject({
    userId: student,
  });
  expect(
    await t.run((ctx) => ctx.db.query("abekaCurriculumLinks").collect()),
  ).toEqual(links);
  await t.run((ctx) => ctx.db.patch(runId, { status: "failed" }));
  expect(await save(100)).toBe(false);
  expect(
    (await adminClient.query(api.abeka.progress, { studentId }))[0],
  ).toEqual(report);
});

test("history reads are bounded without deleting old points and cleanup never touches a live report", async () => {
  vi.useFakeTimers();
  const { t, adminClient, runId, studentId } = await linkedRunningSetup();
  await t.mutation(internal.abekaSync.saveProgress, {
    runId,
    studentId,
    subjectId: "117",
    lessons: [lessonSnapshot],
  });
  const [report] = await adminClient.query(api.abeka.progress, { studentId });
  await t.run(async (ctx) => {
    for (let i = 0; i < 105; i++)
      await ctx.db.insert("abekaProgressHistory", {
        reportId: report._id,
        date: new Date(Date.UTC(2025, 0, i + 1)).toISOString().slice(0, 10),
        percentage: i / 1_000,
      });
  });
  const read = (await adminClient.query(api.abeka.progress, { studentId }))[0]
    .history;
  expect(read).toHaveLength(30);
  expect(read[0].date < read[29].date).toBe(true);
  await t.mutation(internal.abekaSync.clearProgressHistory, {
    reportId: report._id,
  });
  expect(
    await t.run((ctx) => ctx.db.query("abekaProgressHistory").collect()),
  ).toHaveLength(106);
  await t.run((ctx) => ctx.db.delete(report._id));
  await t.mutation(internal.abekaSync.clearProgressHistory, {
    reportId: report._id,
  });
  await finishCurrentSync(t);
  expect(
    await t.run((ctx) => ctx.db.query("abekaProgressHistory").collect()),
  ).toEqual([]);
});

test("canceled or disconnected runs cannot obtain another outbound permit", async () => {
  const { t, adminClient, schoolId, runId } = await linkedRunningSetup();
  await adminClient.mutation(api.abeka.disconnect, { schoolId });
  expect(await t.mutation(internal.abekaSync.requestPermit, { runId })).toEqual(
    {
      ok: false,
      stopped: true,
      retryAfter: 0,
    },
  );
});

test("429 stops without retry, preserves progress and links, and pauses other institutions' traffic", async () => {
  const { t, adminClient, runId, studentId, schoolId } =
    await linkedRunningSetup();
  await t.mutation(internal.abekaSync.saveProgress, {
    runId,
    studentId,
    subjectId: "117",
    lessons: [lessonSnapshot],
  });
  const before = await adminClient.query(api.abeka.progress, { studentId });
  const studentBefore = await t.run((ctx) => ctx.db.get(studentId));
  const request = vi.fn(
    async () =>
      new Response(null, { status: 429, headers: { "Retry-After": "120" } }),
  );
  vi.stubGlobal("fetch", request);
  expect(
    await t.action(internal.abekaActions.progress, {
      runId,
      studentId,
      subjectId: "117",
    }),
  ).toBe(false);
  expect(request).toHaveBeenCalledTimes(1);
  expect(await adminClient.query(api.abeka.progress, { studentId })).toEqual(
    before,
  );
  expect(await t.run((ctx) => ctx.db.get(studentId))).toEqual(studentBefore);
  expect(
    (await adminClient.query(api.abeka.status, { schoolId })).run?.errorCode,
  ).toBe("PROVIDER_UNAVAILABLE");
  expect(await t.mutation(internal.abekaSync.requestPermit, {})).toMatchObject({
    ok: false,
    stopped: true,
  });
});

test("manual sync waits fifteen minutes and duplicate starts preserve the running workflow", async () => {
  vi.useFakeTimers();
  const { t, adminClient, schoolId, connectionId, runId } = await setup();
  await t.run((ctx) =>
    ctx.db.patch(connectionId, { lastAttemptAt: Date.now() }),
  );
  vi.advanceTimersByTime(ABEKA_MANUAL_SYNC_INTERVAL_MS - 1);
  await expect(
    adminClient.mutation(api.abeka.syncNow, { schoolId }),
  ).rejects.toThrow("SYNC_COOLDOWN");
  expect(
    (await adminClient.query(api.abeka.status, { schoolId })).run?._id,
  ).toBe(runId);
  vi.advanceTimersByTime(1);
  await adminClient.mutation(api.abeka.syncNow, { schoolId });
  const started = await adminClient.query(api.abeka.status, { schoolId });
  expect(started.run?.status).toBe("running");
  vi.advanceTimersByTime(ABEKA_MANUAL_SYNC_INTERVAL_MS);
  await adminClient.mutation(api.abeka.syncNow, { schoolId });
  expect(
    (await adminClient.query(api.abeka.status, { schoolId })).run?._id,
  ).toBe(started.run?._id);
  await finishCurrentSync(t);
});

test("only institution administrators can inspect, link or synchronize Abeka", async () => {
  const { t, schoolId, studentId, student, adminClient } = await setup();
  expect(
    (await adminClient.query(api.abeka.status, { schoolId })).connection
      ?.status,
  ).toBe("connected");
  for (const subject of ["principal", "student", "other-admin"]) {
    const client = t.withIdentity({ subject });
    await expect(
      client.query(api.abeka.status, { schoolId }),
    ).rejects.toThrow();
    await expect(
      client.query(api.abeka.progress, { studentId }),
    ).rejects.toThrow();
    await expect(
      client.mutation(api.abeka.linkStudent, { studentId, userId: student }),
    ).rejects.toThrow();
    await expect(
      client.mutation(api.abeka.syncNow, { schoolId }),
    ).rejects.toThrow();
    await expect(
      client.mutation(internal.abeka.authorizeConnection, { schoolId }),
    ).rejects.toThrow();
  }
  await expect(t.query(api.abeka.status, { schoolId })).rejects.toThrow();
});

test("student mapping rejects cross-school and duplicate links, derives legacy campus correctly", async () => {
  vi.useFakeTimers();
  const {
    t,
    adminClient,
    schoolId,
    campusId,
    studentId,
    secondId,
    student,
    outsider,
  } = await setup();
  await expect(
    adminClient.mutation(api.abeka.linkStudent, {
      studentId,
      userId: outsider,
    }),
  ).rejects.toThrow("INVALID_STUDENT");
  await adminClient.mutation(api.abeka.linkStudent, {
    studentId,
    userId: student,
  });
  await finishCurrentSync(t);
  await expect(
    adminClient.mutation(api.abeka.linkStudent, {
      studentId: secondId,
      userId: student,
    }),
  ).rejects.toThrow("ALREADY_LINKED");
  const result = await adminClient.query(api.abeka.students, {
    schoolId,
    paginationOpts: { numItems: 25, cursor: null },
  });
  expect(result.page[0]).toMatchObject({
    linkedName: "student Test",
    campusName: "North",
    campusId,
  });
  await adminClient.mutation(api.abeka.linkStudent, {
    studentId,
    userId: null,
  });
  expect(
    (
      await adminClient.query(api.abeka.students, {
        schoolId,
        paginationOpts: { numItems: 25, cursor: null },
      })
    ).page[0].linkedName,
  ).toBeNull();
});

test("candidate selector never lists another institution's campus", async () => {
  const { t, adminClient, schoolId, campusId, otherSchool, student } =
    await setup();
  const args = {
    schoolId,
    campusId,
    paginationOpts: { cursor: null, numItems: 50 },
  };
  expect(
    (await adminClient.query(api.abeka.studentCandidates, args)).page[0].id,
  ).toBe(student);
  await expect(
    t
      .withIdentity({ subject: "other-admin" })
      .query(api.abeka.studentCandidates, { ...args, schoolId: otherSchool }),
  ).rejects.toThrow("FORBIDDEN");
});

test("disconnect deletes encrypted session and fences all stale writes", async () => {
  const { t, adminClient, schoolId, connectionId, runId, studentId, student } =
    await setup();
  await t.run(async (ctx) => {
    await ctx.db.insert("abekaSecrets", {
      connectionId,
      encrypted: { iv: "01", ciphertext: "02" },
      credentials: { iv: "03", ciphertext: "04" },
    });
    await ctx.db.patch(runId, { status: "running" });
    await ctx.db.patch(studentId, { userId: student });
  });
  await adminClient.mutation(api.abeka.disconnect, { schoolId });
  expect(
    await t.mutation(internal.abekaSync.commitRenewal, {
      runId,
      encrypted: { iv: "00", ciphertext: "00" },
      externalSchoolId: "123",
    }),
  ).toBe(false);
  expect(await t.query(internal.abekaSync.credentials, { runId })).toBeNull();
  expect(
    await t.mutation(internal.abekaSync.saveRosterBatch, {
      runId,
      students: [{ loginId: "999", name: "Late" }],
    }),
  ).toBe(false);
  expect(await t.mutation(internal.abekaSync.commitRoster, { runId })).toBe(
    false,
  );
  expect(await t.run((ctx) => ctx.db.query("abekaSecrets").collect())).toEqual(
    [],
  );
  expect(
    (await adminClient.query(api.abeka.status, { schoolId })).connection
      ?.status,
  ).toBe("disconnected");
});

test("wrong Abeka institution stops the run and destroys the session", async () => {
  const { t, connectionId, runId, schoolId, adminClient } = await setup();
  await t.run(async (ctx) => {
    await ctx.db.patch(runId, { status: "running" });
    await ctx.db.insert("abekaSecrets", {
      connectionId,
      encrypted: { iv: "00", ciphertext: "00" },
    });
  });
  expect(
    await t.mutation(internal.abekaSync.identifySchool, {
      runId,
      externalSchoolId: "999",
      externalSchoolName: "Wrong School",
      unavailableStudents: 0,
    }),
  ).toBe(false);
  const result = await adminClient.query(api.abeka.status, { schoolId });
  expect(result.connection?.errorCode).toBe("SCHOOL_MISMATCH");
  expect(result.run?.status).toBe("failed");
  expect(await t.run((ctx) => ctx.db.query("abekaSecrets").collect())).toEqual(
    [],
  );
});

test("an unconfirmed institution can be corrected without importing its roster", async () => {
  const { t, connectionId, runId, schoolId, adminClient } = await setup();
  await t.run(async (ctx) => {
    await ctx.db.patch(connectionId, { confirmed: false });
    await ctx.db.patch(runId, { status: "running" });
  });
  expect(
    await t.mutation(internal.abekaSync.identifySchool, {
      runId,
      externalSchoolId: "999",
      externalSchoolName: "Corrected School",
      unavailableStudents: 0,
    }),
  ).toBe(false);
  const result = await adminClient.query(api.abeka.status, { schoolId });
  expect(result.connection?.externalSchoolId).toBe("999");
  expect(result.connection?.status).toBe("needs_confirmation");
  await expect(
    adminClient.mutation(api.abeka.confirm, {
      schoolId,
      externalSchoolId: "999",
    }),
  ).rejects.toThrow("SYNC_RUNNING");
});

test("cloud workflow uses encrypted session, imports linked progress and schedules next week", async () => {
  vi.useFakeTimers();
  const { t, adminClient, schoolId, connectionId, studentId, student } =
    await setup();
  const key = "ab".repeat(32);
  vi.stubEnv("ABEKA_SESSION_ENCRYPTION_KEY", key);
  await adminClient.mutation(api.abeka.linkStudent, {
    studentId,
    userId: student,
  });
  const requests: string[] = [];
  const requestTimes: number[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      requests.push(url);
      requestTimes.push(Date.now());
      expect(init.redirect).toBe("manual");
      expect((init.headers as Record<string, string>).Cookie).toBe(
        "session=test-only",
      );
      return reportResponse(url);
    }),
  );
  await adminClient.mutation(internal.abeka.saveSession, {
    schoolId,
    encrypted: await encryptSession("session=test-only", key, schoolId),
    externalSchoolId: "123",
    externalSchoolName: "Example",
  });
  expect(requests).toHaveLength(0);
  await adminClient.mutation(api.abeka.syncNow, { schoolId });
  await finishCurrentSync(t);
  const status = await adminClient.query(api.abeka.status, { schoolId });
  expect(status.run?.status).toBe("completed");
  expect(status.run?.studentsSynced).toBe(1);
  expect(status.connection?.nextSyncAt).toBeGreaterThan(
    status.connection!.lastSyncedAt!,
  );
  expect(JSON.stringify(status)).not.toContain("ciphertext");
  expect(
    (await adminClient.query(api.abeka.progress, { studentId }))[0].lessons[0]
      .completed,
  ).toBe(true);
  expect(requests).toHaveLength(3);
  for (let i = 1; i < requestTimes.length; i++)
    expect(requestTimes[i] - requestTimes[i - 1]).toBeGreaterThanOrEqual(1_000);
  expect(
    await t.run((ctx) =>
      ctx.db
        .query("abekaSecrets")
        .withIndex("by_connection", (q) => q.eq("connectionId", connectionId))
        .unique(),
    ),
  ).not.toBeNull();
});

test.each([false, true])(
  "update data reuses a valid session and renews only an expired one (expired=%s)",
  async (expired) => {
    vi.useFakeTimers();
    const { t, adminClient, schoolId, runId, studentId, student } =
      await renewalSetup();
    await t.run(async (ctx) => {
      await ctx.db.patch(runId, { status: "completed" });
      await ctx.db.patch(studentId, { userId: student });
    });
    const login = vi
      .spyOn(loginProbe, "signInAbeka")
      .mockResolvedValue(verifiedLogin);
    const request = vi.fn(async (url: string, init: RequestInit) =>
      expired && new Headers(init.headers).get("Cookie") !== "session=renewed"
        ? new Response(null, { status: 302 })
        : reportResponse(url),
    );
    vi.stubGlobal("fetch", request);
    await adminClient.mutation(api.abeka.syncNow, { schoolId });
    await finishCurrentSync(t);
    expect(login).toHaveBeenCalledTimes(expired ? 1 : 0);
    expect(request).toHaveBeenCalledTimes(expired ? 4 : 3);
    const state = await adminClient.query(api.abeka.status, { schoolId });
    expect(state.run?.status).toBe("completed");
    expect(state.run?.forceRenewal).toBeFalsy();
    expect(state.run?.studentsSynced).toBe(1);
    expect(
      (await adminClient.query(api.abeka.progress, { studentId }))[0].lessons[0]
        .completed,
    ).toBe(true);
  },
);

test("update data can recover a missing session using stored credentials", async () => {
  vi.useFakeTimers();
  const { t, adminClient, schoolId, connectionId, runId } =
    await renewalSetup();
  await t.run(async (ctx) => {
    await ctx.db.patch(runId, { status: "failed" });
    await ctx.db.patch(connectionId, { status: "needs_reconnect" });
    const secret = await ctx.db.query("abekaSecrets").unique();
    await ctx.db.patch(secret!._id, { encrypted: undefined });
  });
  const login = vi
    .spyOn(loginProbe, "signInAbeka")
    .mockResolvedValue(verifiedLogin);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => reportResponse(url)),
  );
  await adminClient.mutation(api.abeka.syncNow, { schoolId });
  await finishCurrentSync(t);
  expect(login).toHaveBeenCalledTimes(1);
  expect(
    (await adminClient.query(api.abeka.status, { schoolId })).connection
      ?.status,
  ).toBe("connected");
});

test("manual sync after linking groups optional lesson labels under the requested course", async () => {
  vi.useFakeTimers();
  const { t, adminClient, schoolId, runId, studentId, student } =
    await renewalSetup();
  await t.run((ctx) => ctx.db.patch(runId, { status: "completed" }));
  const request = vi.fn(async (url: string) => {
    const response = reportResponse(url);
    if (!url.includes("GetVideoLessonDetails")) return response;
    const { d } = await response.json();
    const lesson = JSON.parse(d[0]);
    return Response.json({
      d: [
        JSON.stringify({
          ...lesson,
          SessionName: "Optional Lesson 001",
          PercentDisplay: "54%",
          Completed: "No",
        }),
        JSON.stringify({ ...lesson, LessonDisplayName: "Lesson 2" }),
      ],
    });
  });
  vi.stubGlobal("fetch", request);
  await adminClient.mutation(api.abeka.linkStudent, {
    studentId,
    userId: student,
  });
  expect(request).not.toHaveBeenCalled();
  await adminClient.mutation(api.abeka.syncNow, { schoolId });
  await finishCurrentSync(t);
  expect(request).toHaveBeenCalledTimes(3);
  expect(
    (await adminClient.query(api.abeka.status, { schoolId })).run?.status,
  ).toBe("completed");
  const reports = await adminClient.query(api.abeka.progress, { studentId });
  expect(reports).toHaveLength(1);
  expect(reports[0]).toMatchObject({ subjectId: "117", subjectName: "Math" });
  expect(reports[0].lessons).toMatchObject([
    {
      subjectName: "Optional Lesson 001",
      lessonNumber: 1,
      percentage: 54,
      completed: false,
    },
    { subjectName: "Math", lessonNumber: 2, percentage: 100, completed: true },
  ]);
  expect(await t.run((ctx) => ctx.db.get(studentId))).toMatchObject({
    userId: student,
  });
});

test.each([false, true])(
  "links are saved without downloads; bulk sync clears only completed students (failure=%s)",
  async (failSecond) => {
    vi.useFakeTimers();
    const {
      t,
      adminClient,
      schoolId,
      connectionId,
      runId,
      studentId,
      secondId,
      student,
    } = await renewalSetup();
    const secondUser = await t.run(async (ctx) => {
      await ctx.db.patch(runId, { status: "completed" });
      const userId = await ctx.db.insert("users", {
        clerkId: "second-student",
        firstName: "Second",
        lastName: "Student",
        fullName: "Second Student",
        isActive: true,
        createdAt: 1,
      });
      await ctx.db.insert("roleAssignments", {
        userId,
        orgType: "school",
        orgId: schoolId,
        role: "student",
        assignedAt: 1,
      });
      await ctx.db.patch(connectionId, {
        syncSchedule: { ...dailySchedule, mode: "manual" },
      });
      return userId;
    });
    const initialConnection = await t.run((ctx) => ctx.db.get(connectionId));
    const request = vi.fn(async (url: string) => {
      if (url.endsWith("StreamingDetails.aspx")) {
        const secondRow = rosterHtml
          .match(/<tr>.*<\/tr>/)![0]
          .replace('value="42"', 'value="43"');
        return new Response(
          rosterHtml.replace("</table>", `${secondRow}</table>`),
        );
      }
      if (url.includes("loginId=43")) {
        if (failSecond) return new Response("Unavailable", { status: 503 });
        return new Response(
          (await reportResponse(url).text()).replace(
            'value="42"',
            'value="43"',
          ),
        );
      }
      return reportResponse(url);
    });
    vi.stubGlobal("fetch", request);
    const read = async () =>
      (
        await adminClient.query(api.abeka.students, {
          schoolId,
          paginationOpts: { numItems: 25, cursor: null },
        })
      ).page;
    await adminClient.mutation(api.abeka.linkStudent, {
      studentId,
      userId: student,
    });
    await adminClient.mutation(api.abeka.linkStudent, {
      studentId: secondId,
      userId: secondUser,
    });
    await adminClient.mutation(api.abeka.linkStudent, {
      studentId,
      userId: student,
    });
    expect(request).not.toHaveBeenCalled();
    expect(await t.run((ctx) => ctx.db.get(connectionId))).toEqual(
      initialConnection,
    );
    expect((await read()).map((s) => [s.syncPending, s.hasProgress])).toEqual([
      [true, false],
      [true, false],
    ]);

    await adminClient.mutation(api.abeka.syncNow, { schoolId });
    await expect(
      adminClient.mutation(api.abeka.linkStudent, { studentId, userId: null }),
    ).rejects.toThrow("SYNC_RUNNING");
    await finishCurrentSync(t);
    const rows = await read();
    expect(rows[0]).toMatchObject({
      userId: student,
      syncPending: false,
      hasProgress: true,
    });
    expect(rows[1]).toMatchObject({
      userId: secondUser,
      syncPending: failSecond,
      hasProgress: !failSecond,
    });
    expect(
      (await adminClient.query(api.abeka.status, { schoolId })).run?.status,
    ).toBe(failSecond ? "failed" : "completed");
    const reports = await adminClient.query(api.abeka.progress, { studentId });
    expect(reports).toHaveLength(1);

    // A repeat save is idempotent. Unlinking hides, but never destroys reports.
    await adminClient.mutation(api.abeka.linkStudent, {
      studentId,
      userId: student,
    });
    expect((await read())[0].syncPending).toBe(false);
    await adminClient.mutation(api.abeka.linkStudent, {
      studentId,
      userId: null,
    });
    expect((await read())[0]).toMatchObject({
      syncPending: false,
      hasProgress: false,
    });
    expect(await adminClient.query(api.abeka.progress, { studentId })).toEqual(
      reports,
    );
    await adminClient.mutation(api.abeka.linkStudent, {
      studentId,
      userId: student,
    });
    expect((await read())[0]).toMatchObject({
      syncPending: true,
      hasProgress: true,
    });
    expect(await adminClient.query(api.abeka.progress, { studentId })).toEqual(
      reports,
    );

    if (!failSecond) {
      // Update data still refreshes *all* links, including already-synced rows.
      request.mockClear();
      vi.advanceTimersByTime(ABEKA_MANUAL_SYNC_INTERVAL_MS);
      await adminClient.mutation(api.abeka.syncNow, { schoolId });
      await finishCurrentSync(t);
      expect(request).toHaveBeenCalledTimes(5);
      expect((await read()).every((s) => !s.syncPending && s.hasProgress)).toBe(
        true,
      );
    }
  },
);

test("legacy links derive pending/report availability and zero-percent reports remain viewable", async () => {
  const { t, adminClient, schoolId, runId, studentId, student } = await setup();
  const read = async () =>
    (
      await adminClient.query(api.abeka.students, {
        schoolId,
        paginationOpts: { numItems: 25, cursor: null },
      })
    ).page[0];
  await t.run((ctx) => ctx.db.patch(studentId, { userId: student }));
  expect(await read()).toMatchObject({ syncPending: true, hasProgress: false });
  await t.run(async (ctx) => {
    await ctx.db.patch(runId, { status: "running" });
  });
  await t.mutation(internal.abekaSync.saveProgress, {
    runId,
    studentId,
    subjectId: "117",
    lessons: [
      {
        subjectName: "Math",
        lessonNumber: 1,
        percentage: 0,
        completed: false,
        lengthSeconds: 1200,
        watchedSeconds: 0,
        lastViewed: null,
        segmentId: null,
        subscriptionItem: null,
        subscriptionNumber: null,
      },
    ],
  });
  expect(await read()).toMatchObject({ syncPending: true, hasProgress: true });
  await t.mutation(internal.abekaSync.studentComplete, {
    runId,
    studentId,
    subjectIds: ["117", "missing"],
  });
  expect((await read()).syncPending).toBe(true);
  await t.mutation(internal.abekaSync.studentComplete, {
    runId,
    studentId,
    subjectIds: ["117"],
  });
  expect(await read()).toMatchObject({ syncPending: false, hasProgress: true });
  await t.run((ctx) => ctx.db.patch(studentId, { hasProgress: undefined }));
  expect(await read()).toMatchObject({ syncPending: false, hasProgress: true });
  // Existing successful links without the new optional field require no backfill.
  expect(
    (await t.run((ctx) => ctx.db.get(studentId)))?.syncPending,
  ).toBeUndefined();
});

async function studentCompletionSetup(
  obsoleteCount: number,
  currentCount: number,
) {
  const fixture = await setup();
  const subjectIds = Array.from(
    { length: currentCount },
    (_, i) => `z-current-${i}`,
  );
  const completion = await fixture.t.run(async (ctx) => {
    const historicalRunId = fixture.runId;
    const runId = await ctx.db.insert("abekaSyncRuns", {
      connectionId: fixture.connectionId,
      revision: 1,
      status: "running",
      startedAt: Date.now(),
      studentsSynced: 0,
    });
    await ctx.db.patch(runId, { updateId: runId });
    await ctx.db.patch(fixture.connectionId, {
      pendingUpdateId: runId,
      latestRunId: runId,
      rosterRunId: runId,
      syncSchedule: { ...dailySchedule, mode: "manual" },
    });
    await ctx.db.patch(fixture.studentId, {
      userId: fixture.student,
      syncPending: true,
      hasProgress: true,
      lastSyncedAt: 123,
      syncedRunId: historicalRunId,
      rosterRunId: runId,
    });
    const reportIds = [];
    for (const subjectId of [
      ...Array.from({ length: obsoleteCount }, (_, i) => `a-obsolete-${i}`),
      ...subjectIds,
    ]) {
      reportIds.push(
        await ctx.db.insert("abekaProgress", {
          studentId: fixture.studentId,
          subjectId,
          subjectName: subjectId,
          runId: subjectIds.includes(subjectId) ? runId : historicalRunId,
          syncedAt: 123,
          lessons: [
            {
              subjectName: subjectId,
              lessonNumber: 1,
              percentage: 54,
              completed: false,
              lengthSeconds: 100,
              watchedSeconds: 54,
              lastViewed: null,
              segmentId: null,
              subscriptionItem: null,
              subscriptionNumber: null,
            },
          ],
        }),
      );
    }
    const curriculumId = await ctx.db.insert("curriculums", {
      title: "Math",
      isActive: true,
      createdAt: 1,
      createdBy: fixture.admin,
    });
    const courseId = await ctx.db.insert("abekaCourses", {
      connectionId: fixture.connectionId,
      subjectId: subjectIds[0] ?? "empty",
      name: "Math",
      totalLessons: 170,
      available: true,
    });
    await ctx.db.insert("abekaCurriculumLinks", {
      connectionId: fixture.connectionId,
      curriculumId,
      courseId,
    });
    return {
      runId,
      reports: await Promise.all(reportIds.map((id) => ctx.db.get(id))),
    };
  });
  return { ...fixture, subjectIds, ...completion };
}

test("completion validates all 22 current reports despite four obsolete reports sorting before them", async () => {
  vi.useFakeTimers();
  const { t, runId, studentId, student, connectionId, subjectIds, reports } =
    await studentCompletionSetup(4, 22);
  const links = await t.run((ctx) =>
    ctx.db.query("abekaCurriculumLinks").collect(),
  );
  const args = { runId, studentId, subjectIds };
  await t.mutation(internal.abekaSync.studentComplete, args);
  expect(await t.run((ctx) => ctx.db.get(runId))).toMatchObject({
    status: "running",
    studentsSynced: 1,
  });
  expect(await t.run((ctx) => ctx.db.get(studentId))).toMatchObject({
    completedUpdateId: runId,
    syncedRunId: runId,
    userId: student,
  });
  await t.mutation(internal.abekaSync.studentComplete, args);
  await finishCurrentSync(t);
  expect((await t.run((ctx) => ctx.db.get(runId)))!.studentsSynced).toBe(1);
  expect(await t.run((ctx) => ctx.db.query("abekaProgress").collect())).toEqual(
    reports.filter((report) => subjectIds.includes(report!.subjectId)),
  );
  expect(
    await t.run((ctx) => ctx.db.query("abekaCurriculumLinks").collect()),
  ).toEqual(links);
  expect(
    (await t.run((ctx) => ctx.db.get(connectionId)))!.pendingUpdateId,
  ).toBe(runId);
});

test("incomplete current reports preserve all historical reports and student checkpoints without cleanup", async () => {
  vi.useFakeTimers();
  const { t, runId, studentId, subjectIds, reports } =
    await studentCompletionSetup(30, 2);
  const before = await t.run((ctx) => ctx.db.get(studentId));
  await t.mutation(internal.abekaSync.studentComplete, {
    runId,
    studentId,
    subjectIds: [...subjectIds, "missing-current"],
  });
  await finishCurrentSync(t);
  expect(await t.run((ctx) => ctx.db.get(studentId))).toEqual(before);
  expect(await t.run((ctx) => ctx.db.query("abekaProgress").collect())).toEqual(
    reports,
  );
  expect(await t.run((ctx) => ctx.db.get(runId))).toMatchObject({
    status: "failed",
    errorCode: "SYNC_FAILED",
    studentsSynced: 0,
  });
});

test.each(["same", "catalog", "authenticate"] as const)(
  "bounded cleanup removes every obsolete report after completion with latest %s job",
  async (successor) => {
    vi.useFakeTimers();
    const { t, runId, studentId, connectionId, subjectIds, reports } =
      await studentCompletionSetup(45, 22);
    const otherStudent = await t.run(async (ctx) => {
      const other = await ctx.db
        .query("abekaStudents")
        .withIndex("by_connection_login", (q) =>
          q.eq("connectionId", connectionId).eq("loginId", "43"),
        )
        .unique();
      const { _id, _creationTime, ...report } = reports[0]!;
      const reportId = await ctx.db.insert("abekaProgress", {
        ...report,
        studentId: other!._id,
      });
      return {
        student: await ctx.db.get(other!._id),
        report: await ctx.db.get(reportId),
      };
    });
    await t.mutation(internal.abekaSync.studentComplete, {
      runId,
      studentId,
      subjectIds,
    });
    expect(
      (await t.run((ctx) => ctx.db.query("abekaProgress").collect())).length,
    ).toBeGreaterThan(23);
    await t.run(async (ctx) => {
      await ctx.db.patch(runId, { status: "completed" });
      await ctx.db.patch(connectionId, { pendingUpdateId: undefined });
      if (successor !== "same") {
        const latestRunId = await ctx.db.insert("abekaSyncRuns", {
          connectionId,
          revision: 1,
          status: "running",
          startedAt: Date.now(),
          studentsSynced: 0,
          [successor]: true,
        });
        await ctx.db.patch(connectionId, { latestRunId });
      }
    });
    await finishCurrentSync(t);
    const current = await t.run((ctx) =>
      ctx.db
        .query("abekaProgress")
        .withIndex("by_student_subject", (q) => q.eq("studentId", studentId))
        .collect(),
    );
    expect(current).toHaveLength(subjectIds.length);
    expect(current).toEqual(
      expect.arrayContaining(
        reports.filter((report) => subjectIds.includes(report!.subjectId)),
      ),
    );
    expect(await t.run((ctx) => ctx.db.get(otherStudent.student!._id))).toEqual(
      otherStudent.student,
    );
    expect(await t.run((ctx) => ctx.db.get(otherStudent.report!._id))).toEqual(
      otherStudent.report,
    );
    expect(
      await t.run((ctx) => ctx.db.query("abekaProgress").collect()),
    ).toHaveLength(23);
  },
);

test.each(["new-progress", "revision", "relink"] as const)(
  "delayed cleanup is fenced after %s and preserves newly written reports",
  async (change) => {
    vi.useFakeTimers();
    const { t, runId, studentId, connectionId, subjectIds } =
      await studentCompletionSetup(45, 2);
    await t.mutation(internal.abekaSync.studentComplete, {
      runId,
      studentId,
      subjectIds,
    });
    await t.run(async (ctx) => {
      if (change === "new-progress") {
        const latestRunId = await ctx.db.insert("abekaSyncRuns", {
          connectionId,
          revision: 1,
          status: "running",
          startedAt: Date.now(),
          studentsSynced: 0,
        });
        await ctx.db.patch(connectionId, { latestRunId });
        await ctx.db.patch(studentId, { rosterRunId: latestRunId });
        const previous = await ctx.db
          .query("abekaProgress")
          .withIndex("by_student_subject", (q) =>
            q.eq("studentId", studentId).eq("subjectId", "a-obsolete-30"),
          )
          .unique();
        await ctx.db.patch(previous!._id, {
          runId: latestRunId,
          syncedAt: Date.now(),
        });
      } else if (change === "revision")
        await ctx.db.patch(connectionId, { revision: 2 });
      else
        await ctx.db.patch(studentId, {
          syncPending: true,
          completedUpdateId: undefined,
        });
    });
    const before = await t.run((ctx) =>
      ctx.db.query("abekaProgress").collect(),
    );
    await finishCurrentSync(t);
    expect(
      await t.run((ctx) => ctx.db.query("abekaProgress").collect()),
    ).toEqual(before);
    expect((await t.run((ctx) => ctx.db.get(runId)))!.studentsSynced).toBe(1);
  },
);

test.each([false, true])(
  "old cleanup preserves a newer partial report after failed progress followed by authentication (targeted=%s)",
  async (targeted) => {
    vi.useFakeTimers();
    const { t, runId, studentId, connectionId, subjectIds } =
      await studentCompletionSetup(45, 2);
    await t.mutation(internal.abekaSync.studentComplete, {
      runId,
      studentId,
      subjectIds,
    });
    const partial = await t.run(async (ctx) => {
      const newerRunId = await ctx.db.insert("abekaSyncRuns", {
        connectionId,
        revision: 1,
        status: "failed",
        startedAt: Date.now(),
        studentsSynced: 0,
        ...(targeted ? { studentId } : {}),
      });
      const report = await ctx.db
        .query("abekaProgress")
        .withIndex("by_student_subject", (q) =>
          q.eq("studentId", studentId).eq("subjectId", "a-obsolete-30"),
        )
        .unique();
      await ctx.db.patch(report!._id, {
        runId: newerRunId,
        syncedAt: Date.now(),
      });
      if (!targeted) await ctx.db.patch(studentId, { rosterRunId: newerRunId });
      const authRunId = await ctx.db.insert("abekaSyncRuns", {
        connectionId,
        revision: 1,
        status: "completed",
        startedAt: Date.now(),
        studentsSynced: 0,
        authenticate: true,
      });
      await ctx.db.patch(connectionId, { latestRunId: authRunId });
      return ctx.db.get(report!._id);
    });
    await finishCurrentSync(t);
    expect(await t.run((ctx) => ctx.db.get(partial!._id))).toEqual(partial);
    const remaining = await t.run((ctx) =>
      ctx.db.query("abekaProgress").collect(),
    );
    expect(remaining.map((report) => report.subjectId)).toEqual([
      "a-obsolete-30",
      ...subjectIds,
    ]);
    expect((await t.run((ctx) => ctx.db.get(runId)))!.studentsSynced).toBe(1);
  },
);

test("a successful empty subject list clears report availability and pending state", async () => {
  const { t, adminClient, schoolId, runId, studentId, student } = await setup();
  await adminClient.mutation(api.abeka.linkStudent, {
    studentId,
    userId: student,
  });
  await t.run((ctx) => ctx.db.patch(runId, { status: "running" }));
  await t.mutation(internal.abekaSync.saveProgress, {
    runId,
    studentId,
    subjectId: "117",
    lessons: [
      {
        subjectName: "Math",
        lessonNumber: 1,
        percentage: 0,
        completed: false,
        lengthSeconds: 1200,
        watchedSeconds: 0,
        lastViewed: null,
        segmentId: null,
        subscriptionItem: null,
        subscriptionNumber: null,
      },
    ],
  });
  await t.mutation(internal.abekaSync.studentComplete, {
    runId,
    studentId,
    subjectIds: [],
  });
  const { page } = await adminClient.query(api.abeka.students, {
    schoolId,
    paginationOpts: { numItems: 25, cursor: null },
  });
  expect(page[0]).toMatchObject({
    userId: student,
    hasProgress: false,
    syncPending: false,
  });
  expect(await adminClient.query(api.abeka.progress, { studentId })).toEqual(
    [],
  );
});

test("scheduled sync downloads saved pending links without changing the linking flow", async () => {
  vi.useFakeTimers();
  const { t, adminClient, schoolId, connectionId, runId, studentId, student } =
    await renewalSetup();
  await t.run(async (ctx) => {
    await ctx.db.patch(runId, { status: "completed" });
    await setAbekaNextSync(ctx, connectionId, Date.now());
  });
  const request = vi.fn(async (url: string) => reportResponse(url));
  vi.stubGlobal("fetch", request);
  await adminClient.mutation(api.abeka.linkStudent, {
    studentId,
    userId: student,
  });
  expect(request).not.toHaveBeenCalled();
  const connection = (await t.run((ctx) => ctx.db.get(connectionId)))!;
  await t.mutation(internal.abekaSync.runScheduled, {
    connectionId,
    generation: connection.syncScheduleGeneration!,
  });
  await finishCurrentSync(t);
  expect(request).toHaveBeenCalledTimes(3);
  const rows = await adminClient.query(api.abeka.students, {
    schoolId,
    paginationOpts: { numItems: 25, cursor: null },
  });
  expect(rows.page[0]).toMatchObject({ syncPending: false, hasProgress: true });
});

test("legacy targeted workflows remain replayable and corrections preserve provider snapshots", async () => {
  vi.useFakeTimers();
  const {
    t,
    adminClient,
    schoolId,
    connectionId,
    runId,
    studentId,
    secondId,
    student,
    admin,
  } = await renewalSetup();
  const nextSyncAt = Date.now() + 86_400_000;
  await t.run(async (ctx) => {
    await ctx.db.patch(runId, { status: "completed" });
    await ctx.db.patch(connectionId, { lastSyncedAt: 123, nextSyncAt });
  });
  const requestTimes: number[] = [];
  const request = vi.fn(async (url: string) => {
    requestTimes.push(Date.now());
    return reportResponse(url);
  });
  vi.stubGlobal("fetch", request);
  await adminClient.mutation(api.abeka.linkStudent, {
    studentId,
    userId: student,
  });
  // Simulate a targeted workflow started by the previous deployment.
  await t.run(async (ctx) =>
    startAbekaSync(ctx, (await ctx.db.get(connectionId))!, { studentId }),
  );
  const started = await adminClient.query(api.abeka.status, { schoolId });
  expect(started.run?.studentId).toBe(studentId);
  // Another student cannot be read or written through this targeted run.
  expect(
    await t.query(internal.abekaSync.studentContext, {
      runId: started.run!._id,
      studentId: secondId,
    }),
  ).toBeNull();
  await expect(
    adminClient.mutation(api.abeka.linkStudent, { studentId, userId: student }),
  ).rejects.toThrow("SYNC_RUNNING");
  await finishCurrentSync(t);
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[0][0]).toContain("?loginId=42");
  expect(request.mock.calls[1][0]).toContain("GetVideoLessonDetails");
  expect(requestTimes[1] - requestTimes[0]).toBeGreaterThanOrEqual(1_000);
  const state = await adminClient.query(api.abeka.status, { schoolId });
  expect(state.run?.status).toBe("completed");
  expect(state.run?.studentsSynced).toBe(1);
  expect(state.connection?.rosterRunId).toBe(runId);
  expect(state.connection?.lastSyncedAt).toBe(123);
  expect(state.connection?.nextSyncAt).toBe(nextSyncAt);
  const before = await adminClient.query(api.abeka.progress, { studentId });
  expect(before[0].lessons[0].completed).toBe(true);
  // A corrected Flexidual account does not change the provider identity or its data.
  await t.run((ctx) =>
    ctx.db.insert("roleAssignments", {
      userId: admin,
      orgType: "school",
      orgId: schoolId,
      role: "student",
      assignedAt: 1,
    }),
  );
  await adminClient.mutation(api.abeka.linkStudent, {
    studentId,
    userId: admin,
  });
  await adminClient.mutation(api.abeka.linkStudent, {
    studentId,
    userId: null,
  });
  await adminClient.mutation(api.abeka.linkStudent, {
    studentId,
    userId: student,
  });
  await finishCurrentSync(t);
  expect(request).toHaveBeenCalledTimes(2);
  expect(await adminClient.query(api.abeka.progress, { studentId })).toEqual(
    before,
  );
  expect(
    (await adminClient.query(api.abeka.status, { schoolId })).run?._id,
  ).toBe(started.run?._id);
});

test("failed legacy student download preserves the link and weekly date without retrying on repeated saves", async () => {
  vi.useFakeTimers();
  const { t, adminClient, schoolId, connectionId, runId, studentId, student } =
    await renewalSetup();
  const nextSyncAt = Date.now() + 86_400_000;
  await t.run(async (ctx) => {
    await ctx.db.patch(runId, { status: "completed" });
    await ctx.db.patch(connectionId, { lastSyncedAt: 123, nextSyncAt });
  });
  const request = vi.fn(
    async () => new Response("Unavailable", { status: 500 }),
  );
  vi.stubGlobal("fetch", request);
  await adminClient.mutation(api.abeka.linkStudent, {
    studentId,
    userId: student,
  });
  await t.run(async (ctx) =>
    startAbekaSync(ctx, (await ctx.db.get(connectionId))!, { studentId }),
  );
  await finishCurrentSync(t);
  const state = await adminClient.query(api.abeka.status, { schoolId });
  expect(state.run?.status).toBe("failed");
  expect(state.connection?.lastSyncedAt).toBe(123);
  expect(state.connection?.nextSyncAt).toBe(nextSyncAt);
  expect((await t.run((ctx) => ctx.db.get(studentId)))?.userId).toBe(student);
  await adminClient.mutation(api.abeka.linkStudent, {
    studentId,
    userId: student,
  });
  await finishCurrentSync(t);
  expect(request).toHaveBeenCalledTimes(1);
  expect(
    (await adminClient.query(api.abeka.status, { schoolId })).run?._id,
  ).toBe(state.run?._id);
});

function catalogResponse(url: string): Response | null {
  if (url.endsWith("ClassPermissions.aspx"))
    return new Response(
      '<select id="ddlSchools"><option value="123" selected>School</option></select><select id="ddlSubscriptions"><option value="4">ProTeach</option></select><a onclick=\'editPermissions("17", "Group");\'>Permissions</a>',
    );
  if (url.endsWith("GetGroupGrades"))
    return new Response('{"d":{"Grades":[{"GradeCode":12}]}}', {
      headers: { "content-type": "application/json" },
    });
  if (url.endsWith("GetGroupSubjects"))
    return new Response(
      '{"d":{"Subjects":[{"SubjectId":5298,"SubjectName":"English 12","TotalLessons":170,"Checked":false}]}}',
      { headers: { "content-type": "application/json" } },
    );
  return null;
}

test("catalog commits are atomic, preserve IDs/links and never change student snapshots; stale runs cannot commit", async () => {
  const { t, adminClient, schoolId, connectionId, runId, campusId, admin } =
    await setup();
  const before = await t.run(async (ctx) => ({
    students: await ctx.db.query("abekaStudents").collect(),
    progress: await ctx.db.query("abekaProgress").collect(),
  }));
  await t.run((ctx) =>
    ctx.db.patch(runId, { status: "running", catalog: true }),
  );
  const subjects = [
    { subjectId: "5298", name: "English 12", totalLessons: 170 },
    { subjectId: "12314", name: "Economics", totalLessons: 85 },
  ];
  expect(
    await t.mutation(internal.abekaCatalog.commit, { runId, subjects }),
  ).toBe(true);
  const courses = (
    await adminClient.query(api.abekaCatalog.courses, {
      schoolId,
      paginationOpts: { numItems: 25, cursor: null },
    })
  ).page;
  const english = courses.find((c) => c.subjectId === "5298")!;
  const classId = await t.run(async (ctx) => {
    const curriculumId = await ctx.db.insert("curriculums", {
      title: "English",
      isActive: true,
      createdBy: admin,
      createdAt: 1,
    });
    return await ctx.db.insert("classes", {
      name: "English A",
      curriculumId,
      campusId,
      schoolId,
      isActive: true,
      createdBy: admin,
      createdAt: 1,
    });
  });
  await adminClient.mutation(api.abekaCatalog.linkCourse, {
    courseId: english._id,
    campusId,
    classId,
  });
  await t.mutation(internal.abekaCatalog.commit, {
    runId,
    subjects: [subjects[1]],
  });
  const missing = (
    await adminClient.query(api.abekaCatalog.courses, {
      schoolId,
      paginationOpts: { numItems: 25, cursor: null },
    })
  ).page.find((c) => c._id === english._id)!;
  expect(missing.available).toBe(false);
  expect(missing.links).toMatchObject([{ classId }]);
  await expect(
    t.mutation(internal.abekaCatalog.commit, {
      runId,
      subjects: [{ ...subjects[0], totalLessons: -1 }],
    }),
  ).rejects.toThrow("INVALID_CATALOG");
  await t.mutation(internal.abekaCatalog.commit, { runId, subjects });
  expect((await t.run((ctx) => ctx.db.get(english._id)))?.available).toBe(true);
  await t.run((ctx) => ctx.db.patch(connectionId, { revision: 2 }));
  expect(
    await t.mutation(internal.abekaCatalog.commit, {
      runId,
      subjects: [subjects[1]],
    }),
  ).toBe(false);
  expect(
    await t.run(async (ctx) => ({
      students: await ctx.db.query("abekaStudents").collect(),
      progress: await ctx.db.query("abekaProgress").collect(),
    })),
  ).toEqual(before);
});

test("course mappings allow multiple classes, reject cross-campus/tenant links, are idempotent, and require institution admin", async () => {
  const {
    t,
    adminClient,
    schoolId,
    otherSchool,
    connectionId,
    campusId,
    admin,
  } = await setup();
  const ids = await t.run(async (ctx) => {
    const courseId = await ctx.db.insert("abekaCourses", {
      connectionId,
      subjectId: "5298",
      name: "English 12",
      totalLessons: 170,
      available: true,
    });
    const otherCourse = await ctx.db.insert("abekaCourses", {
      connectionId,
      subjectId: "98",
      name: "Precalculus",
      totalLessons: 170,
      available: true,
    });
    const secondCampus = await ctx.db.insert("campuses", {
      schoolId,
      name: "South",
      slug: "south",
      isActive: true,
      createdBy: admin,
      createdAt: 1,
    });
    const curriculumId = await ctx.db.insert("curriculums", {
      title: "English",
      isActive: true,
      createdBy: admin,
      createdAt: 1,
    });
    const base = {
      name: "English",
      curriculumId,
      isActive: true,
      createdBy: admin,
      createdAt: 1,
    };
    const a = await ctx.db.insert("classes", { ...base, schoolId, campusId });
    const b = await ctx.db.insert("classes", {
      ...base,
      schoolId,
      campusId: secondCampus,
    });
    const foreign = await ctx.db.insert("classes", {
      ...base,
      schoolId: otherSchool,
      campusId,
    });
    return { courseId, otherCourse, secondCampus, a, b, foreign };
  });
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  const args = { courseId: ids.courseId, campusId, classId: ids.a };
  await adminClient.mutation(api.abekaCatalog.linkCourse, args);
  await adminClient.mutation(api.abekaCatalog.linkCourse, args);
  await adminClient.mutation(api.abekaCatalog.linkCourse, {
    ...args,
    campusId: ids.secondCampus,
    classId: ids.b,
  });
  await expect(
    adminClient.mutation(api.abekaCatalog.linkCourse, {
      ...args,
      courseId: ids.otherCourse,
    }),
  ).rejects.toThrow("ALREADY_LINKED");
  await expect(
    adminClient.mutation(api.abekaCatalog.linkCourse, {
      ...args,
      campusId: ids.secondCampus,
    }),
  ).rejects.toThrow("INVALID_COURSE");
  await expect(
    adminClient.mutation(api.abekaCatalog.linkCourse, {
      ...args,
      classId: ids.foreign,
    }),
  ).rejects.toThrow("INVALID_COURSE");
  await expect(
    t
      .withIdentity({ subject: "principal" })
      .mutation(api.abekaCatalog.linkCourse, args),
  ).rejects.toThrow("FORBIDDEN");
  await expect(
    t.withIdentity({ subject: "other-admin" }).query(api.abekaCatalog.courses, {
      schoolId,
      paginationOpts: { numItems: 25, cursor: null },
    }),
  ).rejects.toThrow("FORBIDDEN");
  expect(
    (await t.run((ctx) => ctx.db.query("abekaCourseLinks").collect())).length,
  ).toBe(2);
  expect(
    (
      await adminClient.query(api.abekaCatalog.courseCandidates, {
        schoolId,
        campusId,
        paginationOpts: { numItems: 25, cursor: null },
      })
    ).page.map((c) => c.id),
  ).toEqual([ids.a]);
  await adminClient.mutation(api.abekaCatalog.linkCourse, {
    courseId: ids.courseId,
    classId: ids.a,
    remove: true,
  });
  expect(
    (await t.run((ctx) => ctx.db.query("abekaCourseLinks").collect())).length,
  ).toBe(1);
  expect(request).not.toHaveBeenCalled();
});

test("legacy courses without denormalized schoolId remain selectable, linkable and visible through their campus", async () => {
  const { t, adminClient, schoolId, connectionId, campusId, admin } =
    await setup();
  const { classId, courseId } = await t.run(async (ctx) => {
    const curriculumId = await ctx.db.insert("curriculums", {
      title: "Biologia",
      schoolId,
      isActive: true,
      createdBy: admin,
      createdAt: 1,
    });
    const classId = await ctx.db.insert("classes", {
      name: "Biologia",
      curriculumId,
      campusId,
      isActive: true,
      createdBy: admin,
      createdAt: 1,
    });
    const courseId = await ctx.db.insert("abekaCourses", {
      connectionId,
      subjectId: "30291",
      name: "Biology",
      totalLessons: 170,
      available: true,
    });
    return { classId, courseId };
  });
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  const before = await t.run((ctx) => ctx.db.get(classId));
  const candidates = await adminClient.query(
    api.abekaCatalog.courseCandidates,
    { schoolId, campusId, paginationOpts: { numItems: 25, cursor: null } },
  );
  expect(candidates.page).toEqual([
    { id: classId, name: "Biologia", period: null },
  ]);
  await adminClient.mutation(api.abekaCatalog.linkCourse, {
    courseId,
    classId,
    campusId,
  });
  const catalog = await adminClient.query(api.abekaCatalog.courses, {
    schoolId,
    paginationOpts: { numItems: 25, cursor: null },
  });
  expect(catalog.page[0].links).toEqual([
    { classId, name: "Biologia", campusName: "North", campusId, active: true },
  ]);
  expect(await t.run((ctx) => ctx.db.get(classId))).toEqual(before);
  expect(request).not.toHaveBeenCalled();
});

test("failed catalog refresh preserves the complete catalog and sync timestamps, obeys cooldown, and disconnect fences it", async () => {
  vi.useFakeTimers();
  const { t, adminClient, schoolId, connectionId } = await setup();
  const key = "ab".repeat(32);
  vi.stubEnv("ABEKA_SESSION_ENCRYPTION_KEY", key);
  await t.run(async (ctx) => {
    await ctx.db.insert("abekaSecrets", {
      connectionId,
      encrypted: await encryptSession("session=test", key, schoolId),
    });
    await ctx.db.patch(connectionId, {
      catalogSyncedAt: 123,
      lastSyncedAt: 456,
      syncSchedule: {
        mode: "manual",
        time: "08:00",
        weekday: 1,
        stopAtPeriodEnd: false,
      },
    });
    await ctx.db.insert("abekaCourses", {
      connectionId,
      subjectId: "5298",
      name: "English 12",
      totalLessons: 170,
      available: true,
    });
  });
  const before = await t.run((ctx) => ctx.db.query("abekaCourses").collect());
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      url.endsWith("GetGroupSubjects")
        ? new Response("unavailable", { status: 500 })
        : catalogResponse(String(url))!,
    ),
  );
  await adminClient.mutation(api.abekaCatalog.refresh, { schoolId });
  await expect(
    adminClient.mutation(api.abekaCatalog.refresh, { schoolId }),
  ).rejects.toThrow("SYNC_RUNNING");
  await finishCurrentSync(t);
  const state = await adminClient.query(api.abeka.status, { schoolId });
  expect(state.connection).toMatchObject({
    status: "connected",
    catalogSyncedAt: 123,
    lastSyncedAt: 456,
    catalogError: "PROVIDER_UNAVAILABLE",
  });
  expect(state.connection?.nextSyncAt).toBeUndefined();
  expect(await t.run((ctx) => ctx.db.query("abekaCourses").collect())).toEqual(
    before,
  );
  await expect(
    adminClient.mutation(api.abekaCatalog.refresh, { schoolId }),
  ).rejects.toThrow("SYNC_COOLDOWN");
  vi.advanceTimersByTime(ABEKA_MANUAL_SYNC_INTERVAL_MS);
  await adminClient.mutation(api.abekaCatalog.refresh, { schoolId });
  const runId = (await adminClient.query(api.abeka.status, { schoolId })).run!
    ._id;
  await adminClient.mutation(api.abeka.disconnect, { schoolId });
  expect(
    await t.mutation(internal.abekaCatalog.commit, {
      runId,
      subjects: [{ subjectId: "98", name: "Precalculus", totalLessons: 170 }],
    }),
  ).toBe(false);
  await finishCurrentSync(t);
  expect(await t.run((ctx) => ctx.db.query("abekaCourses").collect())).toEqual(
    before,
  );
});

test("new connection confirms before roster and one initial catalog import; progress updates do not reload courses", async () => {
  vi.useFakeTimers();
  const { t, adminClient, schoolId, connectionId } = await setup();
  const key = "ab".repeat(32);
  vi.stubEnv("ABEKA_SESSION_ENCRYPTION_KEY", key);
  await t.run((ctx) =>
    ctx.db.patch(connectionId, {
      confirmed: false,
      externalSchoolId: undefined,
      rosterRunId: undefined,
      catalogSyncedAt: undefined,
    }),
  );
  const fetch = vi.fn(
    async (url: string | URL | Request) =>
      catalogResponse(String(url)) ?? new Response(rosterHtml),
  );
  vi.stubGlobal("fetch", fetch);
  await adminClient.mutation(internal.abeka.saveSession, {
    schoolId,
    encrypted: await encryptSession("session=test", key, schoolId),
    externalSchoolId: "123",
    externalSchoolName: "Example",
  });
  await finishCurrentSync(t);
  const pending = await adminClient.query(api.abeka.status, { schoolId });
  expect(pending.connection?.status).toBe("needs_confirmation");
  expect(pending.connection?.nextSyncAt).toBeUndefined();
  expect(
    (
      await adminClient.query(api.abeka.students, {
        schoolId,
        paginationOpts: { numItems: 25, cursor: null },
      })
    ).page,
  ).toEqual([]);
  await expect(
    adminClient.mutation(api.abeka.confirm, {
      schoolId,
      externalSchoolId: "999",
    }),
  ).rejects.toThrow("INVALID_CONFIRMATION");
  await adminClient.mutation(api.abeka.confirm, {
    schoolId,
    externalSchoolId: "123",
  });
  expect(fetch).not.toHaveBeenCalled();
  await adminClient.mutation(api.abeka.syncNow, { schoolId });
  await finishCurrentSync(t);
  expect(
    (await adminClient.query(api.abeka.status, { schoolId })).connection
      ?.status,
  ).toBe("connected");
  expect(fetch).toHaveBeenCalledTimes(4);
  expect(
    (await adminClient.query(api.abeka.status, { schoolId })).connection
      ?.lastAttemptAt,
  ).toBeUndefined();
  const catalog = await adminClient.query(api.abekaCatalog.courses, {
    schoolId,
    paginationOpts: { numItems: 25, cursor: null },
  });
  expect(catalog.page).toMatchObject([
    { subjectId: "5298", name: "English 12", available: true, links: [] },
  ]);
  const connection = (await adminClient.query(api.abeka.status, { schoolId }))
    .connection!;
  expect(connection.catalogSyncedAt).toBeDefined();
  vi.advanceTimersByTime(ABEKA_MANUAL_SYNC_INTERVAL_MS);
  fetch.mockClear();
  await adminClient.mutation(api.abeka.syncNow, { schoolId });
  await finishCurrentSync(t);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(String(fetch.mock.calls[0][0])).not.toContain("Permissions");
  expect(
    (await adminClient.query(api.abeka.status, { schoolId })).connection
      ?.catalogSyncedAt,
  ).toBe(connection.catalogSyncedAt);
});

test("repeated weekly triggers start one run; expired sessions stop future work", async () => {
  vi.useFakeTimers();
  const { t, schoolId, connectionId, adminClient } = await setup();
  const key = "ab".repeat(32);
  vi.stubEnv("ABEKA_SESSION_ENCRYPTION_KEY", key);
  const encrypted = await encryptSession("session=test", key, schoolId);
  await t.run(async (ctx) => {
    await ctx.db.insert("abekaSecrets", { connectionId, encrypted });
    await setAbekaNextSync(ctx, connectionId, Date.now());
  });
  const fetch = vi.fn(async () => new Response(null, { status: 302 }));
  vi.stubGlobal("fetch", fetch);
  const scheduled = await t.run((ctx) => ctx.db.get(connectionId));
  const args = { connectionId, generation: scheduled!.syncScheduleGeneration! };
  await t.mutation(internal.abekaSync.runScheduled, args);
  await t.mutation(internal.abekaSync.runScheduled, args);
  await finishCurrentSync(t);
  const result = await adminClient.query(api.abeka.status, { schoolId });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(result.run?.errorCode).toBe("NEEDS_RECONNECT");
  expect(result.connection?.nextSyncAt).toBeUndefined();
  expect(await t.run((ctx) => ctx.db.query("abekaSecrets").collect())).toEqual(
    [],
  );
});

test("manual updates replace the weekly job and disconnect cancels it without losing imported data", async () => {
  vi.useFakeTimers();
  const { t, adminClient, schoolId, connectionId, runId, studentId, student } =
    await renewalSetup();
  await t.run(async (ctx) => {
    await ctx.db.patch(runId, { status: "completed" });
    await ctx.db.patch(studentId, { userId: student });
    await setAbekaNextSync(ctx, connectionId, Date.now() + 86_400_000);
  });
  const original = (await t.run((ctx) => ctx.db.get(connectionId)))!;
  const fetch = vi.fn(async (url: string) => reportResponse(url));
  vi.stubGlobal("fetch", fetch);
  await adminClient.mutation(api.abeka.syncNow, { schoolId });
  expect(
    (await t.run((ctx) => ctx.db.system.get(original.scheduledSyncId!)))?.state
      .kind,
  ).toBe("canceled");
  await finishCurrentSync(t);
  const updated = (await t.run((ctx) => ctx.db.get(connectionId)))!;
  const job = await t.run((ctx) => ctx.db.system.get(updated.scheduledSyncId!));
  expect(job?.state.kind).toBe("pending");
  expect(job?.scheduledTime).toBe(updated.nextSyncAt);
  expect(updated.nextSyncAt! - updated.lastSyncedAt!).toBe(7 * 86_400_000);
  expect(updated.scheduledSyncId).not.toBe(original.scheduledSyncId);
  const progress = await adminClient.query(api.abeka.progress, { studentId });
  expect(progress).toHaveLength(1);
  await t.mutation(internal.abekaSync.runScheduled, {
    connectionId,
    generation: original.syncScheduleGeneration!,
  });
  expect((await t.run((ctx) => ctx.db.get(connectionId)))?.latestRunId).toBe(
    updated.latestRunId,
  );
  await adminClient.mutation(api.abeka.disconnect, { schoolId });
  expect(
    (await t.run((ctx) => ctx.db.system.get(updated.scheduledSyncId!)))?.state
      .kind,
  ).toBe("canceled");
  vi.setSystemTime(updated.nextSyncAt!);
  await t.mutation(internal.abekaSync.runScheduled, {
    connectionId,
    generation: updated.syncScheduleGeneration!,
  });
  await finishCurrentSync(t);
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(await adminClient.query(api.abeka.progress, { studentId })).toEqual(
    progress,
  );
  expect((await t.run((ctx) => ctx.db.get(studentId)))?.userId).toBe(student);
});

test("a weekly deadline during a student download waits for it, then runs one full sync", async () => {
  vi.useFakeTimers();
  const { t, adminClient, schoolId, connectionId, runId, studentId, student } =
    await renewalSetup();
  await t.run(async (ctx) => {
    await ctx.db.patch(runId, { status: "completed" });
    await setAbekaNextSync(ctx, connectionId, Date.now());
  });
  const request = vi.fn(async (url: string) => reportResponse(url));
  vi.stubGlobal("fetch", request);
  await adminClient.mutation(api.abeka.linkStudent, {
    studentId,
    userId: student,
  });
  await t.run(async (ctx) =>
    startAbekaSync(ctx, (await ctx.db.get(connectionId))!, { studentId }),
  );
  const during = (await t.run((ctx) => ctx.db.get(connectionId)))!;
  const args = { connectionId, generation: during.syncScheduleGeneration! };
  await t.mutation(internal.abekaSync.runScheduled, args);
  await t.mutation(internal.abekaSync.runScheduled, args);
  const deferred = (await t.run((ctx) => ctx.db.get(connectionId)))!;
  expect(deferred.scheduledSyncId).toBeUndefined();
  expect(deferred.latestRunId).toBe(during.latestRunId);
  expect(deferred.nextSyncAt).toBe(during.nextSyncAt);
  await finishCurrentSync(t);
  expect(request).toHaveBeenCalledTimes(5); // Two for the student, three for the full sync.
  const state = await adminClient.query(api.abeka.status, { schoolId });
  expect(state.run?.studentId).toBeUndefined();
  expect(state.run?.status).toBe("completed");
  expect(state.connection?.scheduledSyncId).toBeDefined();
  expect(state.connection?.nextSyncAt).toBeGreaterThan(Date.now());
  expect(
    await adminClient.query(api.abeka.progress, { studentId }),
  ).toHaveLength(1);
});

test("schedule backfill is bounded, idempotent and preserves existing dates and students", async () => {
  vi.useFakeTimers();
  const { t, connectionId, otherSchool, admin } = await setup();
  const nextSyncAt = Date.now() + 86_400_000;
  await t.run(async (ctx) => {
    await ctx.db.patch(connectionId, { nextSyncAt });
    await ctx.db.insert("abekaConnections", {
      schoolId: otherSchool,
      status: "connected",
      revision: 1,
      confirmed: true,
      connectedBy: admin,
      nextSyncAt: nextSyncAt + 1000,
    });
  });
  const students = await t.run((ctx) =>
    ctx.db.query("abekaStudents").collect(),
  );
  const firstArgs = {
    paginationOpts: { numItems: 1, cursor: null },
    dryRun: true,
  };
  const preview = await t.mutation(
    internal.abekaSync.backfillSchedules,
    firstArgs,
  );
  expect(preview).toMatchObject({
    scheduled: 1,
    pending: 0,
    overdue: 0,
    isDone: false,
  });
  expect(
    (await t.run((ctx) => ctx.db.get(connectionId)))?.scheduledSyncId,
  ).toBeUndefined();
  const first = await t.mutation(internal.abekaSync.backfillSchedules, {
    ...firstArgs,
    dryRun: false,
  });
  const second = await t.mutation(internal.abekaSync.backfillSchedules, {
    paginationOpts: { numItems: 1, cursor: first.continueCursor },
    dryRun: false,
  });
  expect(second.scheduled).toBe(1);
  const before = (await t.run((ctx) => ctx.db.get(connectionId)))!;
  const again = await t.mutation(internal.abekaSync.backfillSchedules, {
    paginationOpts: { numItems: 50, cursor: null },
    dryRun: false,
  });
  expect(again).toMatchObject({
    scheduled: 0,
    pending: 2,
    overdue: 0,
    isDone: true,
  });
  const after = await t.run((ctx) => ctx.db.get(connectionId));
  expect(after).toEqual(before);
  expect(after?.nextSyncAt).toBe(nextSyncAt);
  expect(await t.run((ctx) => ctx.db.query("abekaStudents").collect())).toEqual(
    students,
  );
});

test.each(["inactive", "unconfirmed", "needs_reconnect"])(
  "a scheduled sync cannot run for an %s connection",
  async (condition) => {
    vi.useFakeTimers();
    const { t, connectionId, schoolId, runId } = await setup();
    await t.run(async (ctx) => {
      await setAbekaNextSync(ctx, connectionId, Date.now());
      if (condition === "inactive")
        await ctx.db.patch(schoolId, { isActive: false });
      else if (condition === "unconfirmed")
        await ctx.db.patch(connectionId, { confirmed: false });
      else await ctx.db.patch(connectionId, { status: "needs_reconnect" });
    });
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await finishCurrentSync(t);
    const connection = await t.run((ctx) => ctx.db.get(connectionId));
    expect(connection?.latestRunId).toBe(runId);
    expect(connection?.nextSyncAt).toBeUndefined();
    expect(connection?.scheduledSyncId).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  },
);

test("HTTP session endpoint rejects anonymous, non-admin, malformed and oversized requests without echoing secrets", async () => {
  const { t, adminClient, schoolId } = await setup();
  vi.stubEnv("ABEKA_SESSION_ENCRYPTION_KEY", "ab".repeat(32));
  const path = `/abeka-session?schoolId=${schoolId}`;
  const headers = {
    Authorization: "Bearer test",
    "Content-Type": "text/plain",
  };
  const anonymous = await t.fetch(path, { method: "POST", body: "secret" });
  expect(anonymous.status).toBe(401);
  const principal = await t
    .withIdentity({ subject: "principal" })
    .fetch(path, { method: "POST", headers, body: "session=secret" });
  expect(principal.status).toBe(400);
  expect(await principal.text()).not.toContain("session=secret");
  for (const body of [
    "Cookie: secret",
    "session=" + "x".repeat(16_384),
    "session=secret\r\nX-Injected: yes",
  ]) {
    const response = await adminClient.fetch(path, {
      method: "POST",
      headers,
      body,
    });
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain(body);
  }
  expect(await t.run((ctx) => ctx.db.query("abekaSecrets").collect())).toEqual(
    [],
  );
});

test("login probe is opt-in, admin-only, bounded and never stores the submitted password", async () => {
  const { t, adminClient, schoolId } = await setup();
  const originalConnections = await t.run((ctx) =>
    ctx.db.query("abekaConnections").collect(),
  );
  const path = `/abeka-login-probe?schoolId=${schoolId}`;
  const headers = {
    Authorization: "Bearer test",
    "Content-Type": "application/json",
  };
  vi.stubEnv("ABEKA_LOGIN_PROBE_ENABLED", "false");
  expect(
    (await adminClient.fetch(path, { method: "POST", headers })).status,
  ).toBe(404);
  vi.stubEnv("ABEKA_LOGIN_PROBE_ENABLED", "true");
  expect((await t.fetch(path, { method: "POST", headers })).status).toBe(401);
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  const body = JSON.stringify({
    username: "example",
    password: "private-test-password",
  });
  const denied = await t
    .withIdentity({ subject: "principal" })
    .fetch(path, { method: "POST", headers, body });
  expect(denied.status).toBe(400);
  expect(await denied.text()).not.toContain("private-test-password");
  for (const invalid of [
    "null",
    "not json",
    JSON.stringify({ username: "a", password: "x".repeat(9000) }),
  ]) {
    expect(
      (
        await adminClient.fetch(path, {
          method: "POST",
          headers,
          body: invalid,
        })
      ).status,
    ).toBe(400);
  }
  expect(request).not.toHaveBeenCalled();
  expect(await t.run((ctx) => ctx.db.query("abekaSecrets").collect())).toEqual(
    [],
  );
  expect(
    await t.run((ctx) => ctx.db.query("abekaConnections").collect()),
  ).toEqual(originalConnections);
});
