import {
  mergedStream,
  stream,
  type QueryStream,
} from "convex-helpers/server/stream";
import { ConvexError, type Infer, v } from "convex/values";
import { internalQuery, query, type QueryCtx } from "./_generated/server";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation } from "./functions";
import { canManageInstitution, canViewCampusPeople } from "./permissions";
import { roleValidator, type UserRole } from "./model/roles";
import schema, {
  courseSessionWeekAttendance,
  courseSessionWeekCounts,
} from "./schema";
import { getCurrentUserOrThrow } from "./users";
import { isUserOnline } from "./presence";
import { sessionRecordValidator } from "./sessionRecords";
import { playableRecordingSummary } from "./model/sessionContent";
import {
  getCourseGradeCodes,
  getCourseTeacherIds,
  isCourseTeacher,
} from "./model/courseAssignments";
import { getInstitutionGrades } from "./model/grades";
import { courseProgressFields } from "./model/courseProgress";
import { readIndexedCourseProgress } from "./model/courseProgressSummary";
import { dashboardSummariesReady } from "./model/dashboardAggregates";
import { verifiedAttendanceCourse } from "./model/studentAttendance";
import {
  pendingWeek,
  periodWeekRange,
  queuePeriodWeeks,
  weeklySessionCategory,
} from "./model/courseSessionWeekRefresh";
import {
  addCivilDays,
  getUtcDayStart,
  isValidCivilDate,
  isValidTimeZone,
  toCivilDate,
  utcToLocalDateTime,
} from "../lib/time-zone";
import {
  COURSE_PROGRESS_PAGE_SIZE,
  DASHBOARD_WINDOW_DAYS,
  DEFAULT_SCHEDULE_END_MINUTES,
  DEFAULT_SCHEDULE_START_MINUTES,
} from "../lib/academic-settings";
import {
  getLiveSessionHardEnd,
  getLiveSessionStartAvailableAt,
} from "../lib/live-session-policy";
import {
  isExternalClassSession,
  isPastClassSession,
} from "../lib/class-session";

export const DASHBOARD_READ_BUDGET = 250 * 1024;
export const DASHBOARD_REFRESH_READ_BUDGET = 4 * 1024 * 1024;
const MAX_TIMETABLE_SLOTS = 500;
const SESSION_PAGE_SIZE = 20;
const countsValidator = v.object(courseSessionWeekCounts);
const scopeArgs = {
  academicPeriodId: v.id("academicPeriods"),
  weekStart: v.string(),
};
const courseScopeArgs = {
  academicPeriodId: scopeArgs.academicPeriodId,
  campusId: v.optional(v.id("campuses")),
  classId: v.optional(v.id("classes")),
};
const readLimits = { bytesRead: DASHBOARD_READ_BUDGET };
const weeklyArgs = {
  ...courseScopeArgs,
  weekStart: scopeArgs.weekStart,
  weekEnd: v.optional(v.string()),
};
const weeklyResult = v.object({
  timeZone: v.string(),
  weeks: v.array(
    v.object({
      weekStart: v.string(),
      refreshedAt: v.union(v.number(), v.null()),
      counts: v.union(countsValidator, v.null()),
      attendance: v.union(v.object(courseSessionWeekAttendance), v.null()),
    }),
  ),
});
const courseProgressArgs = {
  academicPeriodId: scopeArgs.academicPeriodId,
  campusId: courseScopeArgs.campusId,
  classIds: v.array(v.id("classes")),
  today: v.string(),
};
const courseProgressResult = v.array(
  v.object({
    classId: v.id("classes"),
    lessons: v.union(v.null(), v.object(courseProgressFields)),
    timetable: v.union(
      v.null(),
      v.object({ elapsedMs: v.number(), totalMs: v.number() }),
    ),
  }),
);
const courseOptionValidator = v.object({
  classId: v.id("classes"),
  name: v.string(),
  isActive: v.boolean(),
});
const peopleScopeArgs = {
  schoolId: v.id("schools"),
  campusId: courseScopeArgs.campusId,
};
const peopleCounts = { total: v.number(), online: v.number() };
const peopleSnapshotResult = v.object({
  ...peopleCounts,
  roles: v.array(v.object({ role: roleValidator, ...peopleCounts })),
});
// Each account counts once, under its most responsible role in the scope.
const ROLE_RANK: UserRole[] = [
  "superadmin",
  "admin",
  "principal",
  "teacher",
  "tutor",
  "student",
];
const reviewRowValidator = v.object({
  scheduleId: v.id("classSchedule"),
  className: v.string(),
  start: v.number(),
  end: v.number(),
  roomName: v.string(),
  reason: v.union(v.literal("noStart"), v.literal("reportPending")),
});
const reviewArgs = {
  ...courseScopeArgs,
  weekStart: scopeArgs.weekStart,
  weekEnd: v.string(),
  cursor: v.union(v.string(), v.null()),
};
const reviewResult = v.object({
  timeZone: v.string(),
  rows: v.array(reviewRowValidator),
  nextCursor: v.union(v.string(), v.null()),
});
const recordedRowValidator = reviewRowValidator
  .pick("scheduleId", "className", "start", "end")
  // Recorded length of every part; null when a part does not report it.
  .extend({ durationMs: v.union(v.number(), v.null()) });
type RecordedRow = Infer<typeof recordedRowValidator>;
const recordedArgs = {
  ...courseScopeArgs,
  gradeCode: v.optional(v.string()),
  teacherId: v.optional(v.id("users")),
  // A month of the institution's calendar, YYYY-MM.
  month: v.optional(v.string()),
  cursor: reviewArgs.cursor,
};
export const recordedResult = reviewResult
  .omit("rows")
  .extend({ rows: v.array(recordedRowValidator) });
const recordedFilterArgs = {
  academicPeriodId: courseScopeArgs.academicPeriodId,
  campusId: courseScopeArgs.campusId,
};
const recordedFiltersResult = v.object({
  courses: v.array(v.object({ value: v.id("classes"), label: v.string() })),
  grades: v.array(v.object({ value: v.string(), label: v.string() })),
  teachers: v.array(v.object({ value: v.id("users"), label: v.string() })),
});
const RECORDED_MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;
const MAX_GRADE_CODE_LENGTH = 64;

const emptyCounts = () => ({
  scheduled: 0,
  completed: 0,
  cancelled: 0,
  noStart: 0,
  other: 0,
});
const COUNT_KEYS = Object.keys(courseSessionWeekCounts) as (keyof ReturnType<
  typeof emptyCounts
>)[];
const emptyAttendance = () => ({
  present: 0,
  partial: 0,
  absent: 0,
  excused: 0,
});
const ATTENDANCE_KEYS = Object.keys(
  courseSessionWeekAttendance,
) as (keyof ReturnType<typeof emptyAttendance>)[];

function assertMonday(date: string) {
  if (!isValidCivilDate(date) || new Date(date).getUTCDay() !== 1) {
    throw new ConvexError("INVALID_DASHBOARD_WEEK");
  }
}

function dashboardWindowEnd(weekStart: string, requestedEnd?: string) {
  assertMonday(weekStart);
  const maxEnd = addCivilDays(weekStart, DASHBOARD_WINDOW_DAYS);
  const weekEnd = requestedEnd ?? maxEnd;
  assertMonday(weekEnd);
  if (weekEnd <= weekStart || weekEnd > maxEnd)
    throw new ConvexError("INVALID_DASHBOARD_WEEK");
  return weekEnd;
}

function academicPeriodBounds(
  period: Doc<"academicPeriods">,
  timeZone: string,
) {
  return {
    from: getUtcDayStart(toCivilDate(period.startDate), timeZone),
    to: getUtcDayStart(addCivilDays(toCivilDate(period.endDate), 1), timeZone),
  };
}

/** The period, or only the part of it in one month of the institution's calendar. */
function recordedBounds(
  period: Doc<"academicPeriods">,
  timeZone: string,
  month: string | undefined,
) {
  const bounds = academicPeriodBounds(period, timeZone);
  if (month === undefined) return bounds;
  const match = RECORDED_MONTH.exec(month);
  if (!match) throw new ConvexError("INVALID_DASHBOARD_FILTER");
  const [year, index] = [Number(match[1]), Number(match[2])];
  const next =
    index === 12
      ? `${year + 1}-01`
      : `${year}-${String(index + 1).padStart(2, "0")}`;
  return {
    from: Math.max(bounds.from, getUtcDayStart(`${month}-01`, timeZone)),
    to: Math.min(bounds.to, getUtcDayStart(`${next}-01`, timeZone)),
  };
}

function institutionTimeZone(school: Doc<"schools"> | null) {
  if (!school?.timeZone || !isValidTimeZone(school.timeZone)) {
    throw new ConvexError("INSTITUTION_TIME_ZONE_NOT_CONFIGURED");
  }
  return school.timeZone;
}

async function assertQuietWindow(
  ctx: Pick<QueryCtx, "db">,
  school: Doc<"schools">,
  timeZone: string,
  now: number,
) {
  const liveClass = await ctx.db
    .query("classSchedule")
    .withIndex("by_status_and_is_live", (q) =>
      q.eq("status", "active").eq("isLive", true),
    )
    .first();
  const liveEvent =
    !liveClass &&
    (await ctx.db
      .query("eventOccurrences")
      .withIndex("by_status_and_is_live", (q) =>
        q.eq("status", "active").eq("isLive", true),
      )
      .first());
  // The schedule stops reporting isLive before LiveKit deletes the room.
  const closingRoom =
    !liveClass &&
    !liveEvent &&
    (await ctx.db
      .query("liveRoomActivations")
      .withIndex("by_status_and_next_cleanup_at", (q) =>
        q.eq("status", "closing"),
      )
      .first());
  // The lifecycle repair job may not have adopted an older end claim yet.
  const legacyEndClaim =
    !liveClass &&
    !liveEvent &&
    !closingRoom &&
    (await ctx.db
      .query("classSchedule")
      .withIndex("by_live_room_name_and_live_end_claim_id", (q) =>
        q.eq("liveRoomName", undefined).gt("liveEndClaimId", undefined),
      )
      .first());
  if (liveClass || liveEvent || closingRoom || legacyEndClaim)
    throw new ConvexError("DASHBOARD_REFRESH_LIVE_ACTIVITY");

  const minuteMs = 60_000;
  const [hour, minute] = utcToLocalDateTime(now, timeZone)
    .slice(11)
    .split(":")
    .map(Number);
  const localTime = (hour * 60 + minute) * minuteMs;
  const day = 24 * 60 * minuteMs;
  const start = getLiveSessionStartAvailableAt(
    (school.scheduleStartMinutes ?? DEFAULT_SCHEDULE_START_MINUTES) * minuteMs,
  );
  const end = getLiveSessionHardEnd(
    (school.scheduleEndMinutes ?? DEFAULT_SCHEDULE_END_MINUTES) * minuteMs,
  );
  if (
    [localTime - day, localTime, localTime + day].some(
      (time) => time >= start && time < end,
    )
  )
    throw new ConvexError("DASHBOARD_REFRESH_DURING_SCHOOL_HOURS");
}

function countSession(
  counts: ReturnType<typeof emptyCounts>,
  session: Doc<"classSchedule">,
) {
  const category = weeklySessionCategory(session);
  if (!category) return;
  counts.scheduled++;
  counts[category]++;
}

async function courseBelongsToSchool(
  ctx: Pick<QueryCtx, "db">,
  course: Doc<"classes">,
  schoolId: Id<"schools">,
  campusMatches?: Map<Id<"campuses">, boolean>,
) {
  if (course.schoolId && course.schoolId !== schoolId) return false;
  if (course.campusId) {
    const known = campusMatches?.get(course.campusId);
    if (known !== undefined) return known;
    const campus = await ctx.db.get("campuses", course.campusId);
    const matches = campus?.schoolId === schoolId;
    campusMatches?.set(course.campusId, matches);
    return matches;
  }
  return (
    (course.schoolId ??
      (await ctx.db.get("curriculums", course.curriculumId))?.schoolId) ===
    schoolId
  );
}

type CourseScope = {
  academicPeriodId: Id<"academicPeriods">;
  campusId?: Id<"campuses">;
  classId?: Id<"classes">;
};

async function matchesDashboardCourse(
  ctx: QueryCtx,
  course: Doc<"classes"> | null,
  scope: CourseScope,
  schoolId: Id<"schools">,
  campusMatches?: Map<Id<"campuses">, boolean>,
) {
  return (
    course &&
    course.academicPeriodId === scope.academicPeriodId &&
    (!scope.campusId || course.campusId === scope.campusId) &&
    (await courseBelongsToSchool(ctx, course, schoolId, campusMatches))
  );
}

async function requireDashboardPeopleScope(
  ctx: QueryCtx,
  schoolId: Id<"schools">,
  campusId?: Id<"campuses">,
) {
  const user = await getCurrentUserOrThrow(ctx);
  if (campusId) {
    const campus = await ctx.db.get("campuses", campusId);
    if (
      campus?.schoolId !== schoolId ||
      !(await canViewCampusPeople(ctx, user._id, campusId, schoolId))
    )
      throw new ConvexError("PERMISSION_DENIED");
  } else if (!(await canManageInstitution(ctx, user._id, schoolId))) {
    throw new ConvexError("PERMISSION_DENIED");
  }
}

async function requireDashboardScope(
  ctx: QueryCtx,
  { academicPeriodId, campusId, classId }: CourseScope,
) {
  const period = await ctx.db.get("academicPeriods", academicPeriodId);
  if (!period) throw new ConvexError("PERMISSION_DENIED");
  await requireDashboardPeopleScope(ctx, period.schoolId, campusId);
  const course = classId ? await ctx.db.get("classes", classId) : null;
  if (
    classId &&
    !(await matchesDashboardCourse(
      ctx,
      course,
      { academicPeriodId, campusId },
      period.schoolId,
    ))
  )
    throw new ConvexError("PERMISSION_DENIED");
  return { period, course };
}

async function scopedCourses(
  ctx: QueryCtx,
  scope: CourseScope,
  schoolId: Id<"schools">,
) {
  const { academicPeriodId, campusId } = scope;
  const table = ctx.db.query("classes");
  const indexed = campusId
    ? table.withIndex("by_campus_period_grade", (q) =>
        q.eq("campusId", campusId).eq("academicPeriodId", academicPeriodId),
      )
    : table.withIndex("by_academic_period", (q) =>
        q.eq("academicPeriodId", academicPeriodId),
      );
  // shortcut: same course ceiling as weekly refresh; paginate the picker if it grows beyond this.
  const rows = await indexed.take(751);
  if (rows.length > 750)
    throw new ConvexError("DASHBOARD_READ_BUDGET_EXCEEDED");
  const campusMatches = new Map<Id<"campuses">, boolean>();
  const courses: Doc<"classes">[] = [];
  for (const row of rows) {
    if (await courseBelongsToSchool(ctx, row, schoolId, campusMatches))
      courses.push(row);
  }
  return courses;
}

export const listCourses = query({
  args: {
    academicPeriodId: scopeArgs.academicPeriodId,
    campusId: courseScopeArgs.campusId,
  },
  returns: v.array(courseOptionValidator),
  handler: (ctx, args): Promise<Infer<typeof courseOptionValidator>[]> =>
    ctx.runQuery(internal.adminSessionDashboard.readCourses, args, {
      transactionLimits: readLimits,
    }),
});

export const getPeopleSnapshot = query({
  args: peopleScopeArgs,
  returns: peopleSnapshotResult,
  handler: (ctx, args): Promise<Infer<typeof peopleSnapshotResult>> =>
    ctx.runQuery(internal.adminSessionDashboard.readPeopleSnapshot, args, {
      transactionLimits: readLimits,
    }),
});

export const readPeopleSnapshot = internalQuery({
  args: peopleScopeArgs,
  returns: peopleSnapshotResult,
  handler: async (ctx, { schoolId, campusId }) => {
    await requireDashboardPeopleScope(ctx, schoolId, campusId);
    const userRoles = new Map<Id<"users">, number>();
    let membershipsRead = 0;
    const readMembers = async (
      orgId: Id<"schools"> | Id<"campuses">,
      orgType: "school" | "campus",
    ) => {
      for await (const membership of ctx.db
        .query("roleAssignments")
        .withIndex("by_org", (q) =>
          q.eq("orgId", orgId).eq("orgType", orgType),
        )) {
        // shortcut: bounded snapshot; use scoped aggregates for larger directories.
        if (++membershipsRead > 1_000)
          throw new ConvexError("DASHBOARD_READ_BUDGET_EXCEEDED");
        const rank = ROLE_RANK.indexOf(membership.role);
        const known = userRoles.get(membership.userId);
        if (known === undefined || rank < known)
          userRoles.set(membership.userId, rank);
      }
    };
    if (campusId) {
      await readMembers(campusId, "campus");
    } else {
      await readMembers(schoolId, "school");
      const campuses = await ctx.db
        .query("campuses")
        .withIndex("by_school", (q) => q.eq("schoolId", schoolId))
        .take(101);
      if (campuses.length > 100)
        throw new ConvexError("DASHBOARD_READ_BUDGET_EXCEEDED");
      for (const campus of campuses) await readMembers(campus._id, "campus");
    }
    const members = [...userRoles];
    const counts = ROLE_RANK.map((role) => ({ role, total: 0, online: 0 }));
    for (let i = 0; i < members.length; i += 32) {
      const statuses = await Promise.all(
        members
          .slice(i, i + 32)
          .map(async ([id, rank]) =>
            (await ctx.db.get("users", id))?.isActive
              ? { rank, online: await isUserOnline(ctx, id) }
              : null,
          ),
      );
      for (const status of statuses) {
        if (!status) continue;
        counts[status.rank].total++;
        if (status.online) counts[status.rank].online++;
      }
    }
    const roles = counts.filter((count) => count.total > 0);
    return {
      total: roles.reduce((sum, count) => sum + count.total, 0),
      online: roles.reduce((sum, count) => sum + count.online, 0),
      roles,
    };
  },
});

export const readCourses = internalQuery({
  args: {
    academicPeriodId: scopeArgs.academicPeriodId,
    campusId: courseScopeArgs.campusId,
  },
  returns: v.array(courseOptionValidator),
  handler: async (ctx, args) => {
    const { period } = await requireDashboardScope(ctx, args);
    return (await scopedCourses(ctx, args, period.schoolId)).map(
      ({ _id, name, isActive }) => ({ classId: _id, name, isActive }),
    );
  },
});

export const getCourseProgress = query({
  args: courseProgressArgs,
  returns: courseProgressResult,
  handler: (ctx, args): Promise<Infer<typeof courseProgressResult>> =>
    ctx.runQuery(internal.adminSessionDashboard.readCourseProgress, args, {
      transactionLimits: readLimits,
    }),
});

export const readCourseProgress = internalQuery({
  args: courseProgressArgs,
  returns: courseProgressResult,
  handler: async (ctx, { classIds, today, ...scope }) => {
    const { period } = await requireDashboardScope(ctx, scope);
    if (!isValidCivilDate(today) || classIds.length > COURSE_PROGRESS_PAGE_SIZE)
      throw new ConvexError("INVALID_DASHBOARD_PROGRESS_REQUEST");
    const timeZone = institutionTimeZone(
      await ctx.db.get("schools", period.schoolId),
    );
    const { from, to } = academicPeriodBounds(period, timeZone);
    const cutoff = getUtcDayStart(today, timeZone);
    const ready = await dashboardSummariesReady(ctx);
    const campusMatches = new Map<Id<"campuses">, boolean>();
    const rows = [];
    const uniqueClassIds = [...new Set(classIds)];
    const schedule = stream(ctx.db, schema).query("classSchedule");
    for (const [index, classId] of uniqueClassIds.entries()) {
      const course = await ctx.db.get("classes", classId);
      if (
        !course ||
        !(await matchesDashboardCourse(
          ctx,
          course,
          scope,
          period.schoolId,
          campusMatches,
        ))
      )
        throw new ConvexError("PERMISSION_DENIED");
      const lessons = ready
        ? await readIndexedCourseProgress(ctx, course)
        : null;
      const remaining = (await ctx.meta.getTransactionMetrics()).bytesRead
        .remaining;
      // Leave headroom for the last row and the remaining courses' authorization and lesson counts.
      const slots = await schedule
        .withIndex("by_class", (q) =>
          q
            .eq("classId", classId)
            .gte("scheduledStart", from)
            .lt("scheduledStart", to),
        )
        .paginate({
          cursor: null,
          numItems: MAX_TIMETABLE_SLOTS + 1,
          maximumBytesRead: Math.max(
            1,
            Math.floor((remaining * 0.8) / (uniqueClassIds.length - index)),
          ),
        });
      let totalMs = 0;
      let elapsedMs = 0;
      // Never present a partial timetable as a complete denominator.
      if (slots.isDone) {
        for (const slot of slots.page) {
          if (
            slot.status === "cancelled" ||
            !Number.isFinite(slot.scheduledEnd)
          )
            continue;
          const end = Math.min(slot.scheduledEnd, to);
          const duration = end - slot.scheduledStart;
          if (duration <= 0) continue;
          totalMs += duration;
          elapsedMs += Math.max(0, Math.min(end, cutoff) - slot.scheduledStart);
        }
      }
      rows.push({
        classId,
        lessons,
        timetable: totalMs > 0 ? { elapsedMs, totalMs } : null,
      });
    }
    return rows;
  },
});

export const listReviewSessions = query({
  args: reviewArgs,
  returns: reviewResult,
  handler: (ctx, args): Promise<typeof reviewResult.type> =>
    ctx.runQuery(internal.adminSessionDashboard.readReviewSessions, args, {
      transactionLimits: readLimits,
    }),
});

export const readReviewSessions = internalQuery({
  args: reviewArgs,
  returns: reviewResult,
  handler: async (ctx, args) => {
    const scope = await requireDashboardScope(ctx, args);
    const { weekStart } = args;
    const weekEnd = dashboardWindowEnd(weekStart, args.weekEnd);
    const timeZone = institutionTimeZone(
      await ctx.db.get("schools", scope.period.schoolId),
    );
    const periodBounds = academicPeriodBounds(scope.period, timeZone);
    const windowEnd = getUtcDayStart(weekEnd, timeZone);
    const now = Date.now();
    if (windowEnd > now) throw new ConvexError("DASHBOARD_WEEK_NOT_FINISHED");
    const page = await pageScopedSessions(ctx, args, scope, {
      statuses: ["scheduled", "completed"],
      from: Math.max(getUtcDayStart(weekStart, timeZone), periodBounds.from),
      to: Math.min(windowEnd, periodBounds.to),
      skip: (row) =>
        isExternalClassSession(row.sessionType) ||
        !isPastClassSession(row, now) ||
        row.sessionClosureStatus === "completed" ||
        (row.status === "scheduled" && row.sessionStartedAt !== undefined),
      toRow: (row, className): Infer<typeof reviewRowValidator> => ({
        scheduleId: row._id,
        className,
        start: row.scheduledStart,
        end: row.scheduledEnd,
        roomName: row.roomName,
        reason: row.status === "scheduled" ? "noStart" : "reportPending",
      }),
    });
    return { timeZone, ...page };
  },
});

export const listRecordedFilters = query({
  args: recordedFilterArgs,
  returns: recordedFiltersResult,
  handler: (ctx, args): Promise<Infer<typeof recordedFiltersResult>> =>
    ctx.runQuery(internal.adminSessionDashboard.readRecordedFilters, args, {
      transactionLimits: readLimits,
    }),
});

/** Only the grades and teachers of the courses in scope, so no choice leads nowhere. */
export const readRecordedFilters = internalQuery({
  args: recordedFilterArgs,
  returns: recordedFiltersResult,
  handler: async (ctx, args) => {
    const { period } = await requireDashboardScope(ctx, args);
    const courses = await scopedCourses(ctx, args, period.schoolId);
    const gradeCodes = new Set(courses.flatMap(getCourseGradeCodes));
    const teachers = await Promise.all(
      [...new Set(courses.flatMap(getCourseTeacherIds))].map((id) =>
        ctx.db.get("users", id),
      ),
    );
    const byLabel = (a: { label: string }, b: { label: string }) =>
      a.label.localeCompare(b.label);
    return {
      courses: courses
        .map((course) => ({ value: course._id, label: course.name }))
        .sort(byLabel),
      // The institution's own grade order.
      grades: (await getInstitutionGrades(ctx, period.schoolId))
        .filter((grade) => gradeCodes.has(grade.code))
        .map((grade) => ({ value: grade.code, label: grade.name })),
      teachers: teachers
        .flatMap((user) =>
          user ? [{ value: user._id, label: user.fullName }] : [],
        )
        .sort(byLabel),
    };
  },
});

export const listRecordedSessions = query({
  args: recordedArgs,
  returns: recordedResult,
  handler: (ctx, args): Promise<Infer<typeof recordedResult>> =>
    ctx.runQuery(internal.adminSessionDashboard.readRecordedSessions, args, {
      transactionLimits: readLimits,
    }),
});

export const readRecordedSessions = internalQuery({
  args: recordedArgs,
  returns: recordedResult,
  handler: async (ctx, args) => {
    const scope = await requireDashboardScope(ctx, args);
    const timeZone = institutionTimeZone(
      await ctx.db.get("schools", scope.period.schoolId),
    );
    const { gradeCode, teacherId } = args;
    if (gradeCode !== undefined && gradeCode.length > MAX_GRADE_CODE_LENGTH)
      throw new ConvexError("INVALID_DASHBOARD_FILTER");
    const { from, to } = recordedBounds(scope.period, timeZone, args.month);
    if (to <= from) return { timeZone, rows: [], nextCursor: null };
    const courseName = scopedCourseNames(
      ctx,
      args,
      scope,
      (course) =>
        (!gradeCode || getCourseGradeCodes(course).includes(gradeCode)) &&
        (!teacherId || isCourseTeacher(course, teacherId)),
    );
    if (scope.course)
      return {
        timeZone,
        ...((await courseName(scope.course._id)) === null
          ? { rows: [], nextCursor: null }
          : await pageCourseRecordedSessions(
              ctx,
              scope.course,
              { from, to },
              args.cursor,
            )),
      };
    const summaries = new Map<
      Id<"classSchedule">,
      Awaited<ReturnType<typeof playableRecordingSummary>>
    >();
    // Few classes are recorded: walking sessions spent whole pages on unrecorded ones.
    const recordings = stream(ctx.db, schema)
      .query("recordings")
      .withIndex("by_status_and_started_at", (q) =>
        q.eq("status", "complete").gte("startedAt", from).lt("startedAt", to),
      )
      .order("desc")
      .map(async (recording): Promise<RecordedRow | null> => {
        const { scheduleId } = recording;
        if (!recording.url || !scheduleId) return null;
        const session = await ctx.db.get("classSchedule", scheduleId);
        if (
          !session ||
          session.status !== "completed" ||
          isExternalClassSession(session.sessionType)
        )
          return null;
        const className = await courseName(session.classId);
        if (className === null) return null;
        let summary = summaries.get(scheduleId);
        if (summary === undefined) {
          summary = await playableRecordingSummary(ctx, scheduleId);
          summaries.set(scheduleId, summary);
        }
        // A class recorded in several parts is listed once, at its first one.
        return summary?.firstId === recording._id
          ? recordedRow(session, className, summary.durationMs)
          : null;
      });
    return { timeZone, ...(await collectPage(ctx, recordings, args.cursor)) };
  },
});

function recordedRow(
  session: Doc<"classSchedule">,
  className: string,
  durationMs: number | null,
): RecordedRow {
  return {
    scheduleId: session._id,
    className,
    start: session.scheduledStart,
    end: session.scheduledEnd,
    durationMs,
  };
}

/**
 * One page of a course's recorded classes, newest first. A course holds few
 * classes, so its completed ones are walked by index and each probed once.
 */
export async function pageCourseRecordedSessions(
  ctx: QueryCtx,
  course: Doc<"classes">,
  { from, to }: { from: number; to: number },
  cursor: string | null,
) {
  const sessions = mergedStream(
    courseSessionStreams(ctx, course._id, "completed", from, to),
    ["scheduledStart"],
  ).map(async (session) => {
    const summary = await playableRecordingSummary(ctx, session._id);
    return summary && recordedRow(session, course.name, summary.durationMs);
  });
  return collectPage(ctx, sessions, cursor);
}

/** A course's sessions of one status, legacy rows without a type included. */
function courseSessionStreams(
  ctx: QueryCtx,
  classId: Id<"classes">,
  status: "scheduled" | "completed",
  from: number,
  to: number,
) {
  return ([undefined, "live"] as const).map((sessionType) =>
    stream(ctx.db, schema)
      .query("classSchedule")
      .withIndex(
        "by_class_and_status_and_session_type_and_scheduled_start",
        (q) =>
          q
            .eq("classId", classId)
            .eq("status", status)
            .eq("sessionType", sessionType)
            .gte("scheduledStart", from)
            .lt("scheduledStart", to),
      )
      .order("desc"),
  );
}

/** Pages scoped class sessions newest first, authorizing each course once. */
async function pageScopedSessions<T extends object>(
  ctx: QueryCtx,
  args: CourseScope & { cursor: string | null },
  {
    period,
    course,
  }: { period: Doc<"academicPeriods">; course: Doc<"classes"> | null },
  {
    statuses,
    from,
    to,
    skip,
    toRow,
  }: {
    statuses: ("scheduled" | "completed")[];
    from: number;
    to: number;
    // Cheap exclusions run before any course read.
    skip: (row: Doc<"classSchedule">) => boolean;
    toRow: (
      row: Doc<"classSchedule">,
      className: string,
    ) => T | null | Promise<T | null>;
  },
): Promise<{ rows: T[]; nextCursor: string | null }> {
  if (to <= from) return { rows: [], nextCursor: null };
  const table = stream(ctx.db, schema).query("classSchedule");
  // Two ranges per status regardless of the number of courses, including legacy rows.
  const streams = statuses.flatMap<QueryStream<Doc<"classSchedule">>>(
    (status) =>
      course
        ? courseSessionStreams(ctx, course._id, status, from, to)
        : [period.schoolId, undefined].map((schoolId) =>
            table
              .withIndex("by_school_and_status_and_scheduled_start", (q) =>
                q
                  .eq("schoolId", schoolId)
                  .eq("status", status)
                  .gte("scheduledStart", from)
                  .lt("scheduledStart", to),
              )
              .order("desc"),
          ),
  );
  const courseName = scopedCourseNames(ctx, args, { period, course });
  const sessionStream = mergedStream(streams, ["scheduledStart"]).map(
    async (row): Promise<T | null> => {
      if (skip(row)) return null;
      const className = await courseName(row.classId);
      return className === null ? null : toRow(row, className);
    },
  );
  return collectPage(ctx, sessionStream, args.cursor);
}

/**
 * Resolves each course once per page, or null when it is outside the scope or
 * the filters it must also `accept`.
 */
function scopedCourseNames(
  ctx: QueryCtx,
  args: CourseScope,
  {
    period,
    course,
  }: { period: Doc<"academicPeriods">; course: Doc<"classes"> | null },
  accept: (course: Doc<"classes">) => boolean = () => true,
) {
  const campusMatches = new Map<Id<"campuses">, boolean>();
  const courseNames = new Map<Id<"classes">, string | null>();
  if (course) courseNames.set(course._id, accept(course) ? course.name : null);
  return async (classId: Id<"classes">) => {
    let className = courseNames.get(classId);
    if (className === undefined) {
      // The denormalized schedule school is only a lookup hint.
      const candidate = await ctx.db.get("classes", classId);
      className =
        candidate &&
        accept(candidate) &&
        (await matchesDashboardCourse(
          ctx,
          candidate,
          args,
          period.schoolId,
          campusMatches,
        ))
          ? candidate.name
          : null;
      courseNames.set(classId, className);
    }
    return className;
  };
}

/** Fills one page from a newest-first stream within half the remaining reads. */
async function collectPage<T extends object>(
  ctx: QueryCtx,
  rowStream: QueryStream<T>,
  startCursor: string | null,
): Promise<{ rows: T[]; nextCursor: string | null }> {
  if (startCursor !== null && startCursor.length > 256)
    throw new ConvexError("INVALID_DASHBOARD_CURSOR");
  const readBudget = (await ctx.meta.getTransactionMetrics()).bytesRead;
  const stopAt = readBudget.used + readBudget.remaining / 2;
  const rows: T[] = [];
  let cursor = startCursor;
  do {
    const remaining = (await ctx.meta.getTransactionMetrics()).bytesRead
      .remaining;
    const page = await rowStream.paginate({
      cursor,
      numItems: SESSION_PAGE_SIZE - rows.length,
      // Filtered rows still require schedule/course reads, even on empty pages.
      maximumRowsRead: SESSION_PAGE_SIZE,
      maximumBytesRead: Math.max(1, Math.floor(remaining / 4)),
    });
    rows.push(...page.page);
    cursor = page.isDone ? null : page.continueCursor;
    // Account for course authorization too, not only the stream's own bytes.
  } while (
    cursor !== null &&
    rows.length < SESSION_PAGE_SIZE &&
    (await ctx.meta.getTransactionMetrics()).bytesRead.used < stopAt
  );
  return { rows, nextCursor: cursor };
}

const reviewRecordArgs = {
  ...courseScopeArgs,
  scheduleId: v.id("classSchedule"),
};

export const getReviewRecord = query({
  args: reviewRecordArgs,
  returns: sessionRecordValidator,
  handler: (ctx, args): Promise<Infer<typeof sessionRecordValidator>> =>
    ctx.runQuery(internal.adminSessionDashboard.readReviewRecord, args, {
      transactionLimits: readLimits,
    }),
});

export const readReviewRecord = internalQuery({
  args: reviewRecordArgs,
  returns: sessionRecordValidator,
  handler: async (
    ctx,
    { scheduleId, ...scope },
  ): Promise<Infer<typeof sessionRecordValidator>> => {
    const { period, course } = await requireDashboardScope(ctx, scope);
    const schedule = await ctx.db.get("classSchedule", scheduleId);
    const sessionCourse =
      schedule && (course ?? (await ctx.db.get("classes", schedule.classId)));
    if (
      !schedule ||
      !sessionCourse ||
      sessionCourse._id !== schedule.classId ||
      sessionCourse.academicPeriodId !== period._id ||
      (scope.campusId && sessionCourse.campusId !== scope.campusId) ||
      (!course &&
        !(await courseBelongsToSchool(ctx, sessionCourse, period.schoolId))) ||
      isExternalClassSession(schedule.sessionType) ||
      !isPastClassSession(schedule, Date.now())
    )
      throw new ConvexError("PERMISSION_DENIED");
    return ctx.runQuery(api.sessionRecords.get, {
      scheduleId,
      now: schedule.scheduledEnd,
    });
  },
});

export const getWeeklySessions = query({
  args: weeklyArgs,
  returns: weeklyResult,
  handler: (ctx, args): Promise<Infer<typeof weeklyResult>> =>
    ctx.runQuery(internal.adminSessionDashboard.readWeeklySessions, args, {
      transactionLimits: readLimits,
    }),
});

export const readWeeklySessions = internalQuery({
  args: weeklyArgs,
  returns: weeklyResult,
  handler: async (
    ctx,
    { academicPeriodId, weekStart, weekEnd, campusId, classId },
  ) => {
    const { period } = await requireDashboardScope(ctx, {
      academicPeriodId,
      campusId,
      classId,
    });
    const end = dashboardWindowEnd(weekStart, weekEnd);
    const timeZone = institutionTimeZone(
      await ctx.db.get("schools", period.schoolId),
    );
    const dates = [];
    for (let date = weekStart; date < end; date = addCivilDays(date, 7))
      dates.push(date);
    const refreshes = await ctx.db
      .query("courseSessionWeekRefreshes")
      .withIndex("by_academicPeriodId_and_weekStart", (q) =>
        q
          .eq("academicPeriodId", academicPeriodId)
          .gte("weekStart", weekStart)
          .lt("weekStart", end),
      )
      .take(dates.length);
    const refreshByWeek = new Map(refreshes.map((row) => [row.weekStart, row]));
    const weeks = new Map(
      dates.map((date) => {
        const refresh = refreshByWeek.get(date);
        const refreshedAt =
          refresh?.timeZone === timeZone ? refresh.refreshedAt : null;
        return [
          date,
          {
            weekStart: date,
            refreshedAt,
            counts: refreshedAt === null ? null : emptyCounts(),
            attendance:
              refreshedAt !== null && refresh?.attendanceReady
                ? emptyAttendance()
                : null,
          },
        ] as const;
      }),
    );

    const remaining =
      DASHBOARD_READ_BUDGET -
      (await ctx.meta.getTransactionMetrics()).bytesRead.used;
    // Reserve space for the last document: pagination stops after reading it.
    if (remaining <= 1024)
      throw new ConvexError("DASHBOARD_READ_BUDGET_EXCEEDED");
    if ([...weeks.values()].some((week) => week.counts !== null)) {
      const table = ctx.db.query("courseSessionWeeks");
      const rows = classId
        ? table.withIndex(
            "by_academicPeriodId_and_classId_and_weekStart",
            (q) =>
              q
                .eq("academicPeriodId", academicPeriodId)
                .eq("classId", classId)
                .gte("weekStart", weekStart)
                .lt("weekStart", end),
          )
        : campusId
          ? table.withIndex(
              "by_academicPeriodId_and_campusId_and_weekStart",
              (q) =>
                q
                  .eq("academicPeriodId", academicPeriodId)
                  .eq("campusId", campusId)
                  .gte("weekStart", weekStart)
                  .lt("weekStart", end),
            )
          : table.withIndex("by_academicPeriodId_and_weekStart", (q) =>
              q
                .eq("academicPeriodId", academicPeriodId)
                .gte("weekStart", weekStart)
                .lt("weekStart", end),
            );
      const result = await rows.paginate({
        cursor: null,
        numItems: 2048,
        maximumBytesRead: remaining - 1024,
      });
      if (
        !result.isDone ||
        result.pageStatus === "SplitRequired" ||
        (await ctx.meta.getTransactionMetrics()).bytesRead.used >
          DASHBOARD_READ_BUDGET
      )
        throw new ConvexError("DASHBOARD_READ_BUDGET_EXCEEDED");
      for (const row of result.page) {
        if (campusId && row.campusId !== campusId) continue;
        const week = weeks.get(row.weekStart);
        const counts = week?.counts;
        if (counts) for (const key of COUNT_KEYS) counts[key] += row[key];
        if (week?.attendance && row.attendance)
          for (const key of ATTENDANCE_KEYS)
            week.attendance[key] += row.attendance[key];
      }
    }
    return { timeZone, weeks: [...weeks.values()] };
  },
});

// Both manual and queued refreshes go through the same bounded transaction.
export const refreshWeek = internalMutation({
  args: scopeArgs,
  returns: v.null(),
  handler: async (ctx, args): Promise<null> =>
    ctx.runMutation(internal.adminSessionDashboard.rebuildWeek, args, {
      transactionLimits: { bytesRead: DASHBOARD_REFRESH_READ_BUDGET },
    }),
});

// Bootstrap one existing period without scanning its classes or attendance.
export const initializeWeeklyHistory = internalMutation({
  args: { academicPeriodId: scopeArgs.academicPeriodId },
  returns: v.null(),
  handler: async (ctx, { academicPeriodId }) => {
    const period = await ctx.db.get("academicPeriods", academicPeriodId);
    if (!period) throw new ConvexError("ACADEMIC_PERIOD_NOT_FOUND");
    const school = await ctx.db.get("schools", period.schoolId);
    await queuePeriodWeeks(ctx, period, institutionTimeZone(school));
    return null;
  },
});

export const refreshNextPendingWeek = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const now = Date.now();
    const pending = await ctx.db
      .query("courseSessionWeekPending")
      .withIndex("by_availableAt", (q) => q.lte("availableAt", now))
      .first();
    if (!pending) return null;
    const { academicPeriodId, weekStart } = pending;
    const period = await ctx.db.get("academicPeriods", academicPeriodId);
    const range = period && periodWeekRange(period);
    if (!range || weekStart < range.first || weekStart > range.last) {
      await ctx.db.delete("courseSessionWeekPending", pending._id);
      return null;
    }
    try {
      await ctx.runMutation(internal.adminSessionDashboard.refreshWeek, {
        academicPeriodId,
        weekStart,
      });
    } catch (error) {
      const reason = error instanceof ConvexError ? error.data : undefined;
      if (reason === "DASHBOARD_REFRESH_LIVE_ACTIVITY") return null;
      const deferred =
        reason === "DASHBOARD_WEEK_NOT_FINISHED" ||
        reason === "DASHBOARD_REFRESH_DURING_SCHOOL_HOURS";
      if (!deferred)
        console.error("Weekly dashboard refresh failed", {
          academicPeriodId,
          weekStart,
          error,
        });
      // Keep the previous snapshot and let other periods proceed.
      await ctx.db.patch("courseSessionWeekPending", pending._id, {
        availableAt: now + (deferred ? 60 : 24 * 60) * 60_000,
      });
    }
    return null;
  },
});

// Run through refreshWeek so the whole transaction has the lower byte limit.
export const rebuildWeek = internalMutation({
  args: scopeArgs,
  returns: v.null(),
  handler: async (ctx, { academicPeriodId, weekStart }) => {
    assertMonday(weekStart);
    const period = await ctx.db.get("academicPeriods", academicPeriodId);
    if (!period) throw new ConvexError("ACADEMIC_PERIOD_NOT_FOUND");
    const school = await ctx.db.get("schools", period.schoolId);
    if (!school) throw new ConvexError("INSTITUTION_NOT_FOUND");
    const timeZone = institutionTimeZone(school);
    const from = getUtcDayStart(weekStart, timeZone);
    const to = getUtcDayStart(addCivilDays(weekStart, 7), timeZone);
    const periodBounds = academicPeriodBounds(period, timeZone);
    const start = Math.max(from, periodBounds.from);
    const end = Math.min(to, periodBounds.to);
    const refreshedAt = Date.now();
    if (to > refreshedAt) throw new ConvexError("DASHBOARD_WEEK_NOT_FINISHED");
    if (start >= end) throw new ConvexError("DASHBOARD_WEEK_OUTSIDE_PERIOD");
    await assertQuietWindow(ctx, school, timeZone, refreshedAt);

    // shortcut: one atomic week for up to 750 courses; batch and publish a new snapshot if larger.
    const courses = await ctx.db
      .query("classes")
      .withIndex("by_academic_period", (q) =>
        q.eq("academicPeriodId", academicPeriodId),
      )
      .take(751);
    if (courses.length > 750)
      throw new ConvexError("DASHBOARD_REFRESH_LIMIT_EXCEEDED");
    const priorRows = await ctx.db
      .query("courseSessionWeeks")
      .withIndex("by_academicPeriodId_and_weekStart", (q) =>
        q.eq("academicPeriodId", academicPeriodId).eq("weekStart", weekStart),
      )
      .take(751);
    if (priorRows.length > 750)
      throw new ConvexError("DASHBOARD_REFRESH_LIMIT_EXCEEDED");
    const priorByCourse = new Map(priorRows.map((row) => [row.classId, row]));
    const campusMatches = new Map<Id<"campuses">, boolean>();
    let inspectedSessions = 0;
    for (const course of courses) {
      if (
        !(await courseBelongsToSchool(
          ctx,
          course,
          period.schoolId,
          campusMatches,
        ))
      )
        continue;
      const counts = emptyCounts();
      const attendanceCounts = emptyAttendance();
      for await (const row of ctx.db
        .query("classSchedule")
        .withIndex("by_class", (q) =>
          q
            .eq("classId", course._id)
            .gte("scheduledStart", start)
            .lt("scheduledStart", end),
        )) {
        if (++inspectedSessions > 8000)
          throw new ConvexError("DASHBOARD_REFRESH_LIMIT_EXCEEDED");
        countSession(counts, row);
        if (verifiedAttendanceCourse(row)) {
          for await (const record of ctx.db
            .query("studentAttendanceRecords")
            .withIndex("by_schedule", (q) => q.eq("scheduleId", row._id))) {
            attendanceCounts[record.status]++;
          }
        }
      }
      if (!counts.scheduled) continue;
      const attendance = ATTENDANCE_KEYS.some(
        (key) => attendanceCounts[key] > 0,
      )
        ? attendanceCounts
        : undefined;
      const prior = priorByCourse.get(course._id);
      priorByCourse.delete(course._id);
      if (!prior) {
        await ctx.db.insert("courseSessionWeeks", {
          academicPeriodId,
          classId: course._id,
          campusId: course.campusId,
          weekStart,
          ...counts,
          attendance,
        });
      } else if (
        prior.campusId !== course.campusId ||
        COUNT_KEYS.some((key) => prior[key] !== counts[key]) ||
        ATTENDANCE_KEYS.some(
          (key) => prior.attendance?.[key] !== attendance?.[key],
        )
      ) {
        await ctx.db.patch("courseSessionWeeks", prior._id, {
          campusId: course.campusId,
          ...counts,
          attendance,
        });
      }
    }
    for (const row of priorByCourse.values())
      await ctx.db.delete("courseSessionWeeks", row._id);
    const priorRefresh = await ctx.db
      .query("courseSessionWeekRefreshes")
      .withIndex("by_academicPeriodId_and_weekStart", (q) =>
        q.eq("academicPeriodId", academicPeriodId).eq("weekStart", weekStart),
      )
      .unique();
    const snapshot = { timeZone, refreshedAt, attendanceReady: true as const };
    if (priorRefresh) {
      await ctx.db.patch(
        "courseSessionWeekRefreshes",
        priorRefresh._id,
        snapshot,
      );
    } else {
      await ctx.db.insert("courseSessionWeekRefreshes", {
        academicPeriodId,
        weekStart,
        ...snapshot,
      });
    }
    const pending = await pendingWeek(ctx, academicPeriodId, weekStart);
    if (pending) await ctx.db.delete("courseSessionWeekPending", pending._id);
    return null;
  },
});
