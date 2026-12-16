import { ConvexError, v } from "convex/values";
import { paginationOptsValidator } from "convex/server";
import {
  query,
  internalQuery,
  MutationCtx,
  QueryCtx,
} from "./_generated/server";
import { mutation } from "./functions";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { getCurrentUserFromAuth, getCurrentUserOrThrow } from "./users";
import { assignOpenCourseTasksToStudent } from "./model/courseTaskPublication";
import { syncCoursePeopleDirectory } from "./model/teacherPeopleDirectory";
import {
  canAccessClass,
  canManageClasses,
  getCourseChatCapabilities,
  hasSystemRole,
} from "./permissions";
import {
  DEFAULT_SCHEDULE_END_MINUTES,
  DEFAULT_SCHEDULE_START_MINUTES,
} from "../lib/academic-settings";
import {
  addCivilDays,
  civilDayNumber,
  isValidTimeZone,
  localDateTimeToUtc,
  toCivilDate,
  todayInTimeZone,
  utcToLocalDateTime,
} from "../lib/time-zone";
import { getClassTimeZone } from "./model/timeZone";
import { syncPrerecordedRelease } from "./model/classSessionVideos";
import { initializeCourseNotebook } from "./courseNotebook";
import {
  gradingWeightsFields,
  gradingWeightsUpdate,
  gradingWeightsValidator,
  validateGradingWeights,
  assertCourseCategoriesRetained,
} from "./model/gradingWeights";
import { assertAbekaClassLinkNotMigrating } from "./model/abekaAccess";
import { getInstitutionGrades, validateGradeCodes } from "./model/grades";
import {
  getStudentMembership,
  listInstitutionStudentMemberships,
} from "./model/membership";
import {
  ensureClassEnrollmentsMigrated,
  isEligibleForCourse,
  listClassStudentIds,
} from "./model/enrollments";
import {
  canRoleBeAssignedToCourse,
  hasOnlyInstructorStaffRoles,
} from "./model/roles";
import { deleteSchedulesWithDependencies } from "./model/scheduleDeletion";
import { isCurriculumAvailableForGrade } from "../lib/curriculum";
import {
  liveAccessValidator,
  normalizeLiveAccess,
  type LiveAccess,
} from "./model/liveAccess";
import {
  catalogFilterOptionsValidator,
  catalogResultValidator,
  listCurrentCatalogCourses,
  getCatalogFilterOptions,
  listCatalogCourses,
} from "./model/catalog";
import { deriveClassType } from "./model/classType";
import {
  courseGradeAssignmentValidator,
  getCourseGradeCodes,
  getCourseTeacherIds,
  isCourseTeacher,
  listGradeClasses,
  listTeacherClasses,
  syncCourseGradeAssignments,
} from "./model/courseAssignments";
import { curriculumIconValidator } from "./model/curriculumIcons";
import { getUserImageUrl } from "./model/userImage";
import { DEFAULT_CURRICULUM_ICON } from "../lib/curriculum-icons";
import {
  areWeeklySchedulesEqual,
  courseSessionTypeValidator,
  courseWeeklySlotValidator,
  inferWeeklySchedule,
  isValidWeeklySchedule,
  planWeeklyCourseOccurrences,
  type CourseWeeklySlotConfig,
  type PlannedCourseOccurrence,
} from "./model/courseSchedule";
import {
  getRemovedWeeklyScheduleSlots,
  hasAcademicPeriodStarted,
  scheduleMatchesWeeklySlot,
  scheduleOccurrenceKey,
  weeklyScheduleSlotKey,
} from "../lib/course-schedule-change";
import { recordClassCancellationEvent } from "./model/classCancellationEvents";
import {
  CALENDAR_CLOSURE_BATCH_SIZE,
  findContainingCalendarClosure,
  listApplicableCalendarClosures,
} from "./model/calendarClosures";
import { buildScheduleCancellationFields } from "./model/scheduleCancellation";
import {
  listClassNotificationRecipients,
  publishCourseNotification,
} from "./model/systemNotificationEvents";
import {
  canCoursesShareSchedule,
  insertScheduleShares,
  listScheduleShareClassIds,
} from "./model/courseScheduleShares";

const classFields = {
  _id: v.id("classes"),
  _creationTime: v.number(),
  name: v.string(),
  description: v.optional(v.string()),
  curriculumId: v.id("curriculums"),
  teacherId: v.optional(v.id("users")),
  classType: v.optional(
    v.union(v.literal("standard"), v.literal("ignitia"), v.literal("abeka")),
  ),
  tutorId: v.optional(v.id("users")),
  students: v.array(v.id("users")),
  enrollmentsMigratedAt: v.optional(v.number()),
  academicPeriodId: v.optional(v.id("academicPeriods")),
  academicYear: v.optional(v.string()),
  gradeCode: v.optional(v.string()),
  gradeAssignments: v.optional(v.array(courseGradeAssignmentValidator)),
  startDate: v.optional(v.number()),
  endDate: v.optional(v.number()),
  timeZone: v.optional(v.string()),
  liveAccess: v.optional(liveAccessValidator),
  weeklySlots: v.optional(v.array(courseWeeklySlotValidator)),
  chatStudentsMuted: v.optional(v.boolean()),
  chatStudentAttachmentsEnabled: v.optional(v.boolean()),
  chatDisabled: v.optional(v.boolean()),
  chatArchivedAt: v.optional(v.number()),
  notebookArchivedAt: v.optional(v.number()),
  notebookInitializedAt: v.optional(v.number()),
  chatLastPinnedAt: v.optional(v.number()),
  chatNotificationsClearedThrough: v.optional(v.number()),
  ...gradingWeightsFields,
  isActive: v.boolean(),
  createdAt: v.number(),
  createdBy: v.id("users"),
  schoolId: v.optional(v.id("schools")),
  campusId: v.optional(v.id("campuses")),
};
const classTableRowValidator = v.object({
  ...classFields,
  studentCount: v.number(),
});
const teacherOptionValidator = v.object({
  _id: v.id("users"),
  fullName: v.string(),
  email: v.optional(v.string()),
  imageUrl: v.optional(v.string()),
});
const chatParticipantValidator = v.object({
  _id: v.id("users"),
  fullName: v.string(),
  imageUrl: v.optional(v.string()),
  role: v.union(v.literal("teacher"), v.literal("tutor"), v.literal("student")),
  isMuted: v.boolean(),
});

async function getInstitutionStudents(
  ctx: QueryCtx | MutationCtx,
  schoolId: Id<"schools">,
  campusId?: Id<"campuses">,
  includeInactive = false,
  gradeCodes?: readonly string[],
) {
  const assignments = (
    await listInstitutionStudentMemberships(ctx, schoolId, gradeCodes)
  ).filter(
    (assignment) =>
      !campusId ||
      (assignment.orgType === "campus" && assignment.orgId === campusId),
  );
  const selectedGradeCodes = gradeCodes?.length
    ? new Set(gradeCodes)
    : undefined;
  const selected = new Map<Id<"users">, (typeof assignments)[number]>();
  for (const assignment of assignments) {
    const current = selected.get(assignment.userId);
    const isCampusMatch =
      campusId !== undefined && assignment.orgId === campusId;
    if (!current || isCampusMatch) selected.set(assignment.userId, assignment);
  }

  return (
    await Promise.all(
      [...selected.values()].map(async (assignment) => {
        const user = await ctx.db.get(assignment.userId);
        if (!user || (!includeInactive && !user.isActive)) return null;
        const gradeCode = assignment.gradeCode ?? user.grade;
        if (selectedGradeCodes && !selectedGradeCodes.has(gradeCode ?? "")) {
          return null;
        }
        return {
          user,
          gradeCode,
        };
      }),
    )
  ).filter((item): item is NonNullable<typeof item> => item !== null);
}

async function getClassAcademicYear(
  ctx: QueryCtx | MutationCtx,
  classData: Doc<"classes">,
) {
  if (!classData.academicPeriodId) return classData.academicYear;
  return (
    (await ctx.db.get(classData.academicPeriodId))?.name ??
    classData.academicYear
  );
}

async function validateCourseLiveAccess(
  ctx: QueryCtx | MutationCtx,
  schoolId: Id<"schools">,
  liveAccess: LiveAccess,
) {
  const normalized = normalizeLiveAccess(liveAccess);
  if (
    normalized.mode === "school" &&
    (normalized.allowedGradeCodes.length === 0 ||
      (await validateGradeCodes(ctx, schoolId, normalized.allowedGradeCodes))
        .length > 0)
  ) {
    throw new ConvexError("INVALID_LIVE_ACCESS");
  }
  return normalized;
}

type ClassListFilters = {
  isActive?: boolean;
  schoolId?: Id<"schools">;
  campusId?: Id<"campuses">;
};

async function listAccessibleClasses(
  ctx: QueryCtx,
  userId: Id<"users">,
  args: ClassListFilters,
) {
  const assignments = await ctx.db
    .query("roleAssignments")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .collect();
  const instructorOnly = hasOnlyInstructorStaffRoles(
    assignments.map((assignment) => assignment.role),
  );

  let validCampusIds: Set<string> | null = null;
  if (args.campusId) {
    validCampusIds = new Set([args.campusId]);
  } else if (args.schoolId) {
    const campuses = await ctx.db
      .query("campuses")
      .withIndex("by_school", (q) => q.eq("schoolId", args.schoolId!))
      .collect();
    validCampusIds = new Set(campuses.map((campus) => campus._id));
  }

  if (instructorOnly) {
    const [teachingClasses, tutoringClasses] = await Promise.all([
      listTeacherClasses(ctx, userId, args.isActive ?? true),
      ctx.db
        .query("classes")
        .withIndex("by_tutor", (q) =>
          q.eq("tutorId", userId).eq("isActive", args.isActive ?? true),
        )
        .collect(),
    ]);
    return [
      ...new Map(
        [...teachingClasses, ...tutoringClasses].map((classData) => [
          classData._id,
          classData,
        ]),
      ).values(),
    ].filter(
      (classData) =>
        !validCampusIds ||
        (classData.campusId && validCampusIds.has(classData.campusId)),
    );
  }

  let classes: Doc<"classes">[];
  if (validCampusIds) {
    classes = (
      await Promise.all(
        [...validCampusIds].map((campusId) =>
          ctx.db
            .query("classes")
            .withIndex("by_campus", (q) =>
              q
                .eq("campusId", campusId as Id<"campuses">)
                .eq("isActive", args.isActive ?? true),
            )
            .collect(),
        ),
      )
    ).flat();
  } else {
    classes = await ctx.db
      .query("classes")
      .withIndex("by_active", (q) => q.eq("isActive", args.isActive ?? true))
      .collect();
  }

  if (validCampusIds) {
    classes = classes.filter(
      (classData) =>
        classData.campusId && validCampusIds!.has(classData.campusId),
    );
  }
  const access = await Promise.all(
    classes.map((classData) => canAccessClass(ctx, userId, classData)),
  );
  return classes.filter((_, index) => access[index]);
}

async function getTeacherOptions(ctx: QueryCtx, classes: Doc<"classes">[]) {
  const teacherIds = [...new Set(classes.flatMap(getCourseTeacherIds))];
  const teachers = (
    await Promise.all(teacherIds.map((teacherId) => ctx.db.get(teacherId)))
  ).filter((teacher): teacher is Doc<"users"> => Boolean(teacher?.isActive));

  return teachers
    .map((teacher) => ({
      _id: teacher._id,
      fullName: teacher.fullName,
      email: teacher.email,
      imageUrl: teacher.imageUrl,
    }))
    .sort((a, b) => a.fullName.localeCompare(b.fullName));
}

// ============================================================================
// QUERIES
// ============================================================================

export const listOverview = query({
  args: {
    schoolId: v.optional(v.id("schools")),
    campusId: v.optional(v.id("campuses")),
  },
  returns: v.object({
    classes: v.array(classTableRowValidator),
    teachers: v.array(teacherOptionValidator),
    uniqueStudentCount: v.number(),
  }),
  handler: async (ctx, args) => {
    const user = await getCurrentUserOrThrow(ctx);
    const classes = await listAccessibleClasses(ctx, user._id, {
      ...args,
      isActive: true,
    });
    const [studentIdsByClass, teachers] = await Promise.all([
      Promise.all(
        classes.map((classData) => listClassStudentIds(ctx, classData)),
      ),
      getTeacherOptions(ctx, classes),
    ]);
    const rows = classes.map((classData, index) => ({
      ...classData,
      students: [],
      studentCount: studentIdsByClass[index].length,
    }));
    const uniqueStudentCount = new Set(studentIdsByClass.flat()).size;

    return { classes: rows, teachers, uniqueStudentCount };
  },
});

const catalogArgs = {
  orgSlug: v.string(),
  now: v.number(),
  search: v.optional(v.string()),
  campusId: v.optional(v.id("campuses")),
  curriculumId: v.optional(v.id("curriculums")),
  teacherId: v.optional(v.id("users")),
  visibility: v.optional(
    v.union(v.literal("public"), v.literal("private"), v.literal("all")),
  ),
  paginationOpts: paginationOptsValidator,
};

export const listCurrentCatalog = query({
  args: catalogArgs,
  returns: catalogResultValidator,
  handler: async (ctx, { orgSlug, now, paginationOpts, ...filters }) => {
    const user = await getCurrentUserOrThrow(ctx);
    return await listCurrentCatalogCourses(
      ctx,
      user,
      orgSlug,
      now,
      filters,
      paginationOpts,
    );
  },
});

export const listCatalog = query({
  args: catalogArgs,
  returns: catalogResultValidator,
  handler: async (ctx, args) => {
    const user = await getCurrentUserOrThrow(ctx);
    return await listCatalogCourses(
      ctx,
      user,
      args.orgSlug,
      args.now,
      {
        search: args.search,
        campusId: args.campusId,
        curriculumId: args.curriculumId,
        teacherId: args.teacherId,
        visibility: args.visibility,
      },
      args.paginationOpts,
    );
  },
});

export const getCatalogFilters = query({
  args: {
    orgSlug: v.string(),
    campusId: v.optional(v.id("campuses")),
  },
  returns: catalogFilterOptionsValidator,
  handler: async (ctx, args) => {
    const user = await getCurrentUserOrThrow(ctx);
    return await getCatalogFilterOptions(
      ctx,
      user,
      args.orgSlug,
      args.campusId,
    );
  },
});

export const listFilterOptions = query({
  args: {
    schoolId: v.optional(v.id("schools")),
    campusId: v.optional(v.id("campuses")),
  },
  returns: v.object({
    courses: v.array(
      v.object({
        _id: v.id("classes"),
        name: v.string(),
        teacherId: v.optional(v.id("users")),
        gradeCode: v.optional(v.string()),
        gradeCodes: v.optional(v.array(v.string())),
      }),
    ),
    teachers: v.array(teacherOptionValidator),
  }),
  handler: async (ctx, args) => {
    const user = await getCurrentUserOrThrow(ctx);
    const classes = await listAccessibleClasses(ctx, user._id, {
      ...args,
      isActive: true,
    });
    return {
      courses: classes
        .map((classData) => ({
          _id: classData._id,
          name: classData.name,
          teacherId: classData.teacherId,
          gradeCode: classData.gradeCode,
          ...(classData.gradeAssignments
            ? { gradeCodes: getCourseGradeCodes(classData) }
            : {}),
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      teachers: await getTeacherOptions(ctx, classes),
    };
  },
});

export const listChatOptions = query({
  args: {
    schoolId: v.optional(v.id("schools")),
    campusId: v.optional(v.id("campuses")),
  },
  returns: v.array(
    v.object({
      _id: v.id("classes"),
      name: v.string(),
      curriculumIconKey: curriculumIconValidator,
      archived: v.boolean(),
    }),
  ),
  handler: async (ctx, args) => {
    const user = await getCurrentUserOrThrow(ctx);
    const [activeClasses, inactiveClasses] = await Promise.all([
      listAccessibleClasses(ctx, user._id, { ...args, isActive: true }),
      listAccessibleClasses(ctx, user._id, { ...args, isActive: false }),
    ]);
    const classes = [
      ...activeClasses,
      ...inactiveClasses.filter(
        (classData) => classData.chatArchivedAt !== undefined,
      ),
    ];
    const curriculumIds = [
      ...new Set(classes.map((classData) => classData.curriculumId)),
    ];
    const curriculums = await Promise.all(
      curriculumIds.map((curriculumId) =>
        ctx.db.get("curriculums", curriculumId),
      ),
    );
    const curriculumIcons = new Map(
      curriculums
        .filter((curriculum): curriculum is Doc<"curriculums"> =>
          Boolean(curriculum),
        )
        .map((curriculum) => [curriculum._id, curriculum.iconKey]),
    );

    const chatOptions = await Promise.all(
      classes.map(async (classData) => {
        // One indexed message per chat; never scan history or use unread counts.
        const latestMessage = await ctx.db
          .query("courseChatMessages")
          .withIndex("by_class", (q) =>
            q
              .eq("classId", classData._id)
              .gt(
                "_creationTime",
                classData.chatNotificationsClearedThrough ?? 0,
              ),
          )
          .order("desc")
          .first();
        return {
          lastMessageAt: latestMessage?._creationTime ?? 0,
          option: {
            _id: classData._id,
            name: classData.name,
            curriculumIconKey:
              curriculumIcons.get(classData.curriculumId) ??
              DEFAULT_CURRICULUM_ICON,
            archived: classData.chatArchivedAt !== undefined,
          },
        };
      }),
    );
    return chatOptions
      .sort(
        (a, b) =>
          b.lastMessageAt - a.lastMessageAt ||
          a.option.name.localeCompare(b.option.name) ||
          a.option._id.localeCompare(b.option._id),
      )
      .map(({ option }) => option);
  },
});

export const getChatContext = query({
  args: { classId: v.id("classes") },
  returns: v.union(
    v.object({
      course: v.object({
        _id: v.id("classes"),
        name: v.string(),
        curriculumTitle: v.string(),
        curriculumIconKey: curriculumIconValidator,
      }),
      participants: v.array(chatParticipantValidator),
      canModerate: v.boolean(),
      canDisableChat: v.boolean(),
      chatSettings: v.object({
        studentsMuted: v.boolean(),
        disabled: v.boolean(),
        studentAttachmentsEnabled: v.boolean(),
      }),
    }),
    v.null(),
  ),
  handler: async (ctx, args) => {
    const currentUser = await getCurrentUserOrThrow(ctx);
    const classData = await ctx.db.get("classes", args.classId);
    if (!classData) return null;
    if (!(await canAccessClass(ctx, currentUser._id, classData))) {
      throw new ConvexError("PERMISSION_DENIED");
    }
    if (classData.chatArchivedAt !== undefined) return null;

    const [curriculum, studentIds, mutes, chatCapabilities] = await Promise.all(
      [
        ctx.db.get("curriculums", classData.curriculumId),
        listClassStudentIds(ctx, classData),
        ctx.db
          .query("courseChatMutes")
          .withIndex("by_class_and_user", (q) => q.eq("classId", classData._id))
          .collect(),
        getCourseChatCapabilities(ctx, currentUser._id, classData),
      ],
    );
    const mutedUserIds = new Set(mutes.map((mute) => mute.userId));
    const participantRoles = new Map<
      Id<"users">,
      "teacher" | "tutor" | "student"
    >();
    for (const teacherId of getCourseTeacherIds(classData))
      participantRoles.set(teacherId, "teacher");
    if (classData.tutorId && !participantRoles.has(classData.tutorId)) {
      participantRoles.set(classData.tutorId, "tutor");
    }
    for (const studentId of studentIds) {
      if (!participantRoles.has(studentId)) {
        participantRoles.set(studentId, "student");
      }
    }

    const participants = (
      await Promise.all(
        [...participantRoles].map(async ([userId, role]) => {
          const user = await ctx.db.get("users", userId);
          if (!user?.isActive) return null;
          return {
            _id: user._id,
            fullName: user.fullName,
            imageUrl: await getUserImageUrl(ctx, user),
            role,
            isMuted: mutedUserIds.has(user._id),
          };
        }),
      )
    ).filter(
      (participant): participant is NonNullable<typeof participant> =>
        participant !== null,
    );

    return {
      course: {
        _id: classData._id,
        name: classData.name,
        curriculumTitle: curriculum?.title ?? "Unknown Curriculum",
        curriculumIconKey: curriculum?.iconKey ?? DEFAULT_CURRICULUM_ICON,
      },
      participants,
      canModerate: chatCapabilities.canModerate,
      canDisableChat: chatCapabilities.canDisable,
      chatSettings: {
        studentsMuted: classData.chatStudentsMuted ?? false,
        disabled: classData.chatDisabled ?? false,
        studentAttachmentsEnabled:
          classData.chatStudentAttachmentsEnabled ?? false,
      },
    };
  },
});

export const listWeeklyScheduleGuides = query({
  args: {
    campusId: v.id("campuses"),
    academicPeriodId: v.id("academicPeriods"),
    gradeCode: v.string(),
    gradeCodes: v.optional(v.array(v.string())),
    teacherIds: v.optional(v.array(v.id("users"))),
    teacherId: v.optional(v.id("users")),
    excludeClassId: v.optional(v.id("classes")),
  },
  returns: v.array(
    v.object({
      scheduleId: v.id("classSchedule"),
      classId: v.id("classes"),
      className: v.string(),
      dayOfWeek: v.number(),
      startMinutes: v.number(),
      endMinutes: v.number(),
      gradeCode: v.string(),
      sessionType: courseSessionTypeValidator,
      isTeacherCourse: v.boolean(),
      canShare: v.boolean(),
      isScheduleShared: v.boolean(),
    }),
  ),
  handler: async (ctx, args) => {
    const user = await getCurrentUserOrThrow(ctx);
    const [campus, academicPeriod] = await Promise.all([
      ctx.db.get(args.campusId),
      ctx.db.get(args.academicPeriodId),
    ]);
    if (
      !campus ||
      !academicPeriod ||
      academicPeriod.schoolId !== campus.schoolId
    ) {
      throw new ConvexError("INVALID_SCHEDULE_GUIDE_FILTERS");
    }
    if (!(await canManageClasses(ctx, user._id, campus._id, campus.schoolId))) {
      throw new ConvexError("PERMISSION_DENIED");
    }

    const gradeCodes = args.gradeCodes ?? [args.gradeCode];
    const teacherIds = [
      ...new Set([
        ...(args.teacherId ? [args.teacherId] : []),
        ...(args.teacherIds ?? []),
      ]),
    ];
    if (
      !gradeCodes.length ||
      gradeCodes.length > 64 ||
      teacherIds.length > 65 ||
      !gradeCodes.includes(args.gradeCode) ||
      (args.gradeCodes &&
        (await validateGradeCodes(ctx, campus.schoolId, gradeCodes)).length > 0)
    )
      throw new ConvexError("INVALID_SCHEDULE_GUIDE_FILTERS");
    const [school, gradeGroups, teacherGroups, sharedClassIds] =
      await Promise.all([
        ctx.db.get(campus.schoolId),
        Promise.all(
          gradeCodes.map((code) =>
            listGradeClasses(ctx, campus._id, academicPeriod._id, code),
          ),
        ),
        Promise.all(
          teacherIds.map((teacherId) =>
            listTeacherClasses(ctx, teacherId, true, {
              campusId: campus._id,
              academicPeriodId: academicPeriod._id,
            }),
          ),
        ),
        args.excludeClassId
          ? listScheduleShareClassIds(ctx, args.excludeClassId)
          : Promise.resolve(new Set<Id<"classes">>()),
      ]);
    const classes = [
      ...new Map(
        [...gradeGroups.flat(), ...teacherGroups.flat()].map((classData) => [
          classData._id,
          classData,
        ]),
      ).values(),
    ];
    const rows = await Promise.all(
      classes
        .filter((classData) => classData._id !== args.excludeClassId)
        .map(async (classData) => {
          const timeZone =
            classData.timeZone ?? campus.timeZone ?? school?.timeZone;
          if (!timeZone) return [];

          const schedules = await ctx.db
            .query("classSchedule")
            .withIndex("by_class_recurrence_parent", (q) =>
              q
                .eq("classId", classData._id)
                .eq("recurrenceParentId", undefined),
            )
            .collect();

          return schedules.flatMap((schedule) => {
            if (
              schedule.status === "cancelled" ||
              !schedule.isRecurring ||
              schedule.recurrenceParentId
            ) {
              return [];
            }
            const sessionType = schedule.sessionType ?? "live";
            const localStart = utcToLocalDateTime(
              schedule.scheduledStart,
              timeZone,
            );
            const localEnd = utcToLocalDateTime(
              schedule.scheduledEnd,
              timeZone,
            );
            if (localStart.slice(0, 10) !== localEnd.slice(0, 10)) return [];

            const startMinutes =
              Number(localStart.slice(11, 13)) * 60 +
              Number(localStart.slice(14, 16));
            const endMinutes =
              Number(localEnd.slice(11, 13)) * 60 +
              Number(localEnd.slice(14, 16));

            return [
              {
                scheduleId: schedule._id,
                classId: classData._id,
                className: classData.name,
                dayOfWeek: new Date(
                  civilDayNumber(localStart.slice(0, 10)) * 86_400_000,
                ).getUTCDay(),
                startMinutes,
                endMinutes,
                gradeCode:
                  getCourseGradeCodes(classData).find((code) =>
                    gradeCodes.includes(code),
                  ) ??
                  classData.gradeCode ??
                  "",
                sessionType,
                isTeacherCourse: teacherIds.some((id) =>
                  isCourseTeacher(classData, id),
                ),
                canShare:
                  teacherIds.some((id) => isCourseTeacher(classData, id)) &&
                  teacherIds
                    .filter((id) => isCourseTeacher(classData, id))
                    .every((id) =>
                      canCoursesShareSchedule(
                        {
                          campusId: campus._id,
                          academicPeriodId: academicPeriod._id,
                          teacherId: id,
                          gradeCode: args.gradeCode,
                          gradeAssignments: gradeCodes.map((gradeCode) => ({
                            gradeCode,
                          })),
                        },
                        classData,
                      ),
                    ),
                isScheduleShared: sharedClassIds.has(classData._id),
              },
            ];
          });
        }),
    );

    const uniqueRows = [
      ...new Map(
        rows
          .flat()
          .map((row) => [
            `${row.classId}:${row.sessionType}:${row.dayOfWeek}:${row.startMinutes}:${row.endMinutes}`,
            row,
          ]),
      ).values(),
    ];

    return uniqueRows.sort(
      (a, b) =>
        a.dayOfWeek - b.dayOfWeek ||
        a.startMinutes - b.startMinutes ||
        a.className.localeCompare(b.className),
    );
  },
});

/**
 * Get single class by ID
 */
export const get = query({
  args: { id: v.id("classes") },
  returns: v.union(
    v.object({
      ...classFields,
      timeZone: v.optional(v.string()),
      curriculumTitle: v.string(),
      curriculumIconKey: curriculumIconValidator,
      teacherName: v.optional(v.string()),
      gradeName: v.optional(v.string()),
    }),
    v.null(),
  ),
  handler: async (ctx, args) => {
    const user = await getCurrentUserOrThrow(ctx);
    const classData = await ctx.db.get(args.id);
    if (!classData) return null;
    if (!(await canAccessClass(ctx, user._id, classData))) {
      throw new ConvexError("PERMISSION_DENIED");
    }

    const curriculum = await ctx.db.get(classData.curriculumId);
    const schoolId = classData.schoolId ?? curriculum?.schoolId;
    const gradeCodes = getCourseGradeCodes(classData);
    const [timeZone, teacher, grades] = await Promise.all([
      getClassTimeZone(ctx, classData),
      classData.teacherId ? ctx.db.get(classData.teacherId) : null,
      schoolId
        ? Promise.all(
            gradeCodes.map((gradeCode) =>
              ctx.db
                .query("institutionGrades")
                .withIndex("by_school_and_code", (q) =>
                  q.eq("schoolId", schoolId).eq("code", gradeCode),
                )
                .unique(),
            ),
          )
        : [],
    ]);

    return {
      ...classData,
      students: await listClassStudentIds(ctx, classData),
      academicYear: await getClassAcademicYear(ctx, classData),
      timeZone,
      weeklySlots: await getCourseWeeklySlots(ctx, classData, timeZone),
      curriculumTitle: curriculum?.title || "Unknown Curriculum",
      curriculumIconKey: curriculum?.iconKey ?? DEFAULT_CURRICULUM_ICON,
      teacherName: teacher?.fullName,
      gradeName:
        grades.flatMap((grade) => (grade ? [grade.name] : [])).join(", ") ||
        undefined,
    };
  },
});

/**
 * Get students in a class
 */
export const getStudents = query({
  args: { classId: v.id("classes") },
  returns: v.array(
    v.object({
      _id: v.id("users"),
      fullName: v.string(),
      email: v.optional(v.string()),
      avatarStorageId: v.optional(v.id("_storage")),
      isActive: v.boolean(),
      imageUrl: v.optional(v.string()),
      gradeCode: v.optional(v.string()),
      gradeName: v.optional(v.string()),
      campusName: v.optional(v.string()),
    }),
  ),
  handler: async (ctx, args) => {
    const user = await getCurrentUserOrThrow(ctx);
    const classData = await ctx.db.get(args.classId);
    if (!classData) return [];
    if (!(await canAccessClass(ctx, user._id, classData))) {
      throw new ConvexError("PERMISSION_DENIED");
    }

    const studentIds = await listClassStudentIds(ctx, classData);
    const curriculum = classData.schoolId
      ? null
      : await ctx.db.get(classData.curriculumId);
    const schoolId = classData.schoolId ?? curriculum?.schoolId;
    const [students, memberships, grades] = await Promise.all([
      Promise.all(studentIds.map((id) => ctx.db.get(id))),
      schoolId
        ? Promise.all(
            studentIds.map((id) =>
              getStudentMembership(ctx, id, schoolId, classData.campusId),
            ),
          )
        : [],
      schoolId ? getInstitutionGrades(ctx, schoolId) : [],
    ]);
    const campuses = await Promise.all(
      memberships.map((membership) => {
        const campusId =
          membership?.orgType === "campus" && membership.orgId
            ? ctx.db.normalizeId("campuses", membership.orgId)
            : null;
        return campusId ? ctx.db.get("campuses", campusId) : null;
      }),
    );
    const gradeNames = new Map(grades.map((grade) => [grade.code, grade.name]));

    return students.flatMap((student, index) => {
      if (!student) return [];
      const gradeCode = memberships[index]?.gradeCode ?? student.grade;
      return [
        {
          _id: student._id,
          fullName: student.fullName,
          email: student.email,
          avatarStorageId: student.avatarStorageId,
          isActive: student.isActive,
          imageUrl: student.imageUrl,
          gradeCode,
          gradeName: gradeCode ? gradeNames.get(gradeCode) : undefined,
          campusName: campuses[index]?.name,
        },
      ];
    });
  },
});

/**
 * Search for students to enroll
 */
export const searchStudents = query({
  args: {
    searchQuery: v.optional(v.string()),
    classId: v.id("classes"),
  },
  returns: v.array(
    v.object({
      _id: v.id("users"),
      fullName: v.string(),
      email: v.optional(v.string()),
      username: v.optional(v.string()),
      avatarStorageId: v.optional(v.id("_storage")),
      imageUrl: v.optional(v.string()),
      grade: v.optional(v.string()),
    }),
  ),
  handler: async (ctx, args) => {
    const user = await getCurrentUserOrThrow(ctx);
    const classData = await ctx.db.get(args.classId);
    if (!classData) throw new ConvexError("CLASS_NOT_FOUND");
    const curriculum = await ctx.db.get(classData.curriculumId);
    if (!curriculum?.schoolId) throw new ConvexError("INVALID_CURRICULUM");
    if (
      !(await canManageClasses(
        ctx,
        user._id,
        classData.campusId,
        curriculum.schoolId,
      ))
    ) {
      throw new ConvexError("PERMISSION_DENIED");
    }

    const courseGrades = getCourseGradeCodes(classData);
    const gradeCodes = courseGrades.length
      ? courseGrades
      : curriculum.gradeCodes;
    let results = await getInstitutionStudents(
      ctx,
      curriculum.schoolId,
      classData.campusId,
      false,
      gradeCodes,
    );
    const enrolledIds = new Set(await listClassStudentIds(ctx, classData));
    results = results.filter((student) => !enrolledIds.has(student.user._id));

    if (args.searchQuery) {
      const q = args.searchQuery.toLowerCase().trim();
      if (q.length > 0) {
        results = results.filter(
          ({ user: student }) =>
            student.fullName.toLowerCase().includes(q) ||
            (student.email || "").toLowerCase().includes(q) ||
            (student.username || "").toLowerCase().includes(q),
        );
      }
    }

    return await Promise.all(
      results.slice(0, 50).map(async ({ user: student, gradeCode }) => ({
        _id: student._id,
        fullName: student.fullName,
        email: student.email,
        username: student.username,
        avatarStorageId: student.avatarStorageId,
        imageUrl: await getUserImageUrl(ctx, student),
        grade: gradeCode,
      })),
    );
  },
});

const courseCreationStudentValidator = v.object({
  _id: v.id("users"),
  fullName: v.string(),
  email: v.optional(v.string()),
  imageUrl: v.optional(v.string()),
  gradeCode: v.optional(v.string()),
  isActive: v.boolean(),
});

async function assertCourseCreationStudentAccess(
  ctx: QueryCtx,
  userId: Id<"users">,
  curriculumId: Id<"curriculums">,
  campusId: Id<"campuses">,
) {
  const curriculum = await ctx.db.get(curriculumId);
  if (!curriculum?.schoolId) throw new ConvexError("INVALID_CURRICULUM");
  const campus = await ctx.db.get(campusId);
  if (!campus || campus.schoolId !== curriculum.schoolId) {
    throw new ConvexError("INVALID_CAMPUS");
  }
  if (!(await canManageClasses(ctx, userId, campusId, curriculum.schoolId))) {
    throw new ConvexError("PERMISSION_DENIED");
  }
  return curriculum;
}

function mapCourseCreationStudent(
  student: Awaited<ReturnType<typeof getInstitutionStudents>>[number],
) {
  return {
    _id: student.user._id,
    fullName: student.user.fullName,
    email: student.user.email,
    imageUrl: student.user.imageUrl,
    gradeCode: student.gradeCode,
    isActive: student.user.isActive,
  };
}

export const listCourseCreationGradeStudents = query({
  args: {
    curriculumId: v.id("curriculums"),
    campusId: v.id("campuses"),
    gradeCode: v.string(),
    gradeCodes: v.optional(v.array(v.string())),
  },
  returns: v.array(courseCreationStudentValidator),
  handler: async (ctx, args) => {
    const user = await getCurrentUserOrThrow(ctx);
    const curriculum = await assertCourseCreationStudentAccess(
      ctx,
      user._id,
      args.curriculumId,
      args.campusId,
    );
    const gradeCodes = args.gradeCodes ?? [args.gradeCode];
    if (
      !gradeCodes.length ||
      gradeCodes.length > 64 ||
      !gradeCodes.includes(args.gradeCode) ||
      (await validateGradeCodes(ctx, curriculum.schoolId!, gradeCodes)).length >
        0 ||
      gradeCodes.some(
        (code) => !isCurriculumAvailableForGrade(curriculum.gradeCodes, code),
      )
    ) {
      throw new ConvexError("INVALID_GRADE");
    }

    const students = await getInstitutionStudents(
      ctx,
      curriculum.schoolId!,
      args.campusId,
      true,
      gradeCodes,
    );
    return students
      .sort((a, b) => a.user.fullName.localeCompare(b.user.fullName))
      .map(mapCourseCreationStudent);
  },
});

export const searchCourseCreationStudents = query({
  args: {
    curriculumId: v.id("curriculums"),
    campusId: v.id("campuses"),
    searchQuery: v.string(),
    gradeCode: v.optional(v.string()),
    gradeCodes: v.optional(v.array(v.string())),
  },
  returns: v.array(courseCreationStudentValidator),
  handler: async (ctx, args) => {
    const user = await getCurrentUserOrThrow(ctx);
    const curriculum = await assertCourseCreationStudentAccess(
      ctx,
      user._id,
      args.curriculumId,
      args.campusId,
    );
    const gradeCodes =
      args.gradeCodes ??
      (args.gradeCode ? [args.gradeCode] : curriculum.gradeCodes);
    if (
      args.gradeCodes &&
      (!gradeCodes?.length ||
        gradeCodes.length > 64 ||
        (await validateGradeCodes(ctx, curriculum.schoolId!, gradeCodes))
          .length > 0 ||
        gradeCodes.some(
          (code) => !isCurriculumAvailableForGrade(curriculum.gradeCodes, code),
        ))
    )
      throw new ConvexError("INVALID_GRADE");
    const searchQuery = args.searchQuery.trim().toLowerCase();
    if (searchQuery.length < 2) return [];

    const students = await getInstitutionStudents(
      ctx,
      curriculum.schoolId!,
      args.campusId,
      true,
      gradeCodes,
    );
    return students
      .filter(
        ({ user: student }) =>
          student.fullName.toLowerCase().includes(searchQuery) ||
          (student.email ?? "").toLowerCase().includes(searchQuery) ||
          (student.username ?? "").toLowerCase().includes(searchQuery),
      )
      .sort((a, b) => a.user.fullName.localeCompare(b.user.fullName))
      .slice(0, 50)
      .map(mapCourseCreationStudent);
  },
});

/**
 * Internal query to check if student is enrolled in a class with the same curriculum
 */
async function findCurriculumEnrollmentConflict(
  ctx: QueryCtx | MutationCtx,
  studentIds: Id<"users">[],
  curriculumId: Id<"curriculums">,
  excludeClassId?: Id<"classes">,
) {
  const targetStudentIds = new Set(studentIds);
  const curriculumClasses = await ctx.db
    .query("classes")
    .withIndex("by_curriculum", (q) =>
      q.eq("curriculumId", curriculumId).eq("isActive", true),
    )
    .collect();

  for (const classData of curriculumClasses) {
    if (classData._id === excludeClassId) continue;
    const enrolledStudentIds = await listClassStudentIds(ctx, classData);
    const studentId = enrolledStudentIds.find((id) => targetStudentIds.has(id));
    if (studentId) return { studentId, className: classData.name };
  }
  return null;
}

export const checkStudentCurriculumEnrollment = internalQuery({
  args: {
    studentId: v.id("users"),
    curriculumId: v.id("curriculums"),
    excludeClassId: v.optional(v.id("classes")),
  },
  returns: v.union(
    v.object({ hasConflict: v.literal(false) }),
    v.object({
      hasConflict: v.literal(true),
      className: v.string(),
      curriculumTitle: v.string(),
    }),
  ),
  handler: async (ctx, args) => {
    const conflict = await findCurriculumEnrollmentConflict(
      ctx,
      [args.studentId],
      args.curriculumId,
      args.excludeClassId,
    );
    if (conflict) {
      const curriculum = await ctx.db.get(args.curriculumId);
      return {
        hasConflict: true as const,
        className: conflict.className,
        curriculumTitle: curriculum?.title || "Unknown",
      };
    }

    return { hasConflict: false as const };
  },
});

// ============================================================================
// MUTATIONS
// ============================================================================

const DAY_MS = 24 * 60 * 60 * 1000;

async function isCourseInstructorInInstitution(
  ctx: MutationCtx,
  instructor: Doc<"users">,
  schoolId: Id<"schools">,
  campusId?: Id<"campuses">,
) {
  if (!instructor.isActive) return false;

  const assignments = await ctx.db
    .query("roleAssignments")
    .withIndex("by_user", (q) => q.eq("userId", instructor._id))
    .collect();
  const instructorAssignments = assignments.filter((assignment) =>
    canRoleBeAssignedToCourse(assignment.role),
  );

  if (campusId) {
    return instructorAssignments.some(
      (assignment) =>
        assignment.orgType === "campus" && assignment.orgId === campusId,
    );
  }

  if (
    instructorAssignments.some(
      (assignment) =>
        assignment.orgType === "school" && assignment.orgId === schoolId,
    )
  ) {
    return true;
  }

  const campusAssignments = instructorAssignments.filter(
    (assignment) => assignment.orgType === "campus" && assignment.orgId,
  );
  const campuses = await Promise.all(
    campusAssignments.map((assignment) =>
      ctx.db.get(assignment.orgId as Id<"campuses">),
    ),
  );
  return campuses.some((campus) => campus?.schoolId === schoolId);
}

async function validateCourseGradeAssignments(
  ctx: MutationCtx,
  curriculum: Doc<"curriculums">,
  campusId: Id<"campuses"> | undefined,
  teacherId: Id<"users"> | undefined,
  gradeCode: string | undefined,
  assignments: Doc<"classes">["gradeAssignments"],
) {
  if (assignments === undefined) return;
  const grades = assignments.map((assignment) => assignment.gradeCode);
  if (
    !curriculum.schoolId ||
    !gradeCode ||
    grades.length === 0 ||
    grades.length > 64 ||
    !grades.includes(gradeCode) ||
    new Set(grades).size !== grades.length ||
    (await validateGradeCodes(ctx, curriculum.schoolId, grades)).length > 0 ||
    grades.some(
      (code) => !isCurriculumAvailableForGrade(curriculum.gradeCodes, code),
    )
  ) {
    throw new ConvexError("INVALID_GRADE");
  }
  if (!teacherId || !campusId) throw new ConvexError("INVALID_TEACHER");
  for (const id of getCourseTeacherIds({
    teacherId,
    gradeAssignments: assignments,
  })) {
    const teacher = await ctx.db.get("users", id);
    if (
      !teacher ||
      !(await isCourseInstructorInInstitution(
        ctx,
        teacher,
        curriculum.schoolId,
        campusId,
      ))
    ) {
      throw new ConvexError("INVALID_TEACHER");
    }
  }
}

async function getCourseWeeklySlots(
  ctx: QueryCtx | MutationCtx,
  classData: Doc<"classes">,
  timeZone?: string,
) {
  if (classData.weeklySlots) return classData.weeklySlots;
  if (!timeZone) return [];

  const scheduleParents = await ctx.db
    .query("classSchedule")
    .withIndex("by_class_recurrence_parent", (q) =>
      q.eq("classId", classData._id).eq("recurrenceParentId", undefined),
    )
    .take(100);
  return inferWeeklySchedule(scheduleParents, timeZone);
}

async function validateExistingScheduleForTeacher(
  ctx: MutationCtx,
  classData: Doc<"classes">,
  teacherId: Id<"users">,
  className: string,
  gradeCode?: string,
  approvedScheduleShareIds: Id<"classes">[] = [],
) {
  const now = Date.now();
  const schedules = await ctx.db
    .query("classSchedule")
    .withIndex("by_class", (q) =>
      q.eq("classId", classData._id).gte("scheduledStart", now),
    )
    .collect();
  const plannedClasses: PlannedCourseOccurrence[] = schedules
    .filter(
      (schedule) =>
        schedule.status !== "cancelled" &&
        schedule.sessionType !== "ignitia" &&
        schedule.sessionType !== "abeka",
    )
    .map((schedule, index) => ({
      slotIndex: index,
      occurrenceIndex: 0,
      dayOfWeek: 0,
      start: schedule.scheduledStart,
      end: schedule.scheduledEnd,
      sessionType: "live" as const,
    }));
  const studentIds = await listClassStudentIds(ctx, classData);

  return await validateTeacherScheduleConflicts(ctx, {
    teacherId,
    teacherIds: getCourseTeacherIds({ ...classData, teacherId }),
    plannedClasses,
    className,
    excludeClassId: classData._id,
    campusId: classData.campusId,
    academicPeriodId: classData.academicPeriodId,
    gradeCode: gradeCode ?? classData.gradeCode,
    studentIds,
    gradeAssignments: classData.gradeAssignments,
    approvedScheduleShareIds,
  });
}

function assertNoCourseScheduleOverlap(
  plannedClasses: PlannedCourseOccurrence[],
  preservedSchedules: Doc<"classSchedule">[] = [],
) {
  const sorted = [...plannedClasses].sort((a, b) => a.start - b.start);
  for (let index = 1; index < sorted.length; index++) {
    if (sorted[index].start < sorted[index - 1].end) {
      throw new ConvexError("COURSE_CLASS_OVERLAP");
    }
  }

  if (
    sorted.some((planned) =>
      preservedSchedules.some(
        (schedule) =>
          schedule.status !== "cancelled" &&
          schedule.scheduledStart < planned.end &&
          schedule.scheduledEnd > planned.start,
      ),
    )
  ) {
    throw new ConvexError("COURSE_CLASS_OVERLAP");
  }
}

type TeacherScheduleConflict = {
  classId: Id<"classes">;
  className: string;
  gradeCode?: string;
  conflictTime: number;
  canShare: boolean;
};

async function validateTeacherScheduleConflicts(
  ctx: MutationCtx,
  {
    teacherId,
    teacherIds,
    gradeAssignments,
    plannedClasses,
    className,
    excludeClassId,
    campusId,
    academicPeriodId,
    gradeCode,
    studentIds = [],
    approvedScheduleShareIds = [],
  }: {
    teacherId: Id<"users">;
    teacherIds?: Id<"users">[];
    gradeAssignments?: Doc<"classes">["gradeAssignments"];
    plannedClasses: PlannedCourseOccurrence[];
    className: string;
    excludeClassId?: Id<"classes">;
    campusId?: Id<"campuses">;
    academicPeriodId?: Id<"academicPeriods">;
    gradeCode?: string;
    studentIds?: Id<"users">[];
    approvedScheduleShareIds?: Id<"classes">[];
  },
) {
  const liveClasses = plannedClasses.filter(
    (plannedClass) => plannedClass.sessionType === "live",
  );
  if (liveClasses.length === 0) return [];
  if (teacherIds?.some((id) => id !== teacherId)) {
    const shares: Id<"classes">[][] = await Promise.all(
      [...new Set([teacherId, ...teacherIds])].map((id) =>
        validateTeacherScheduleConflicts(ctx, {
          teacherId: id,
          plannedClasses,
          className,
          excludeClassId,
          campusId,
          academicPeriodId,
          gradeCode,
          gradeAssignments,
          studentIds,
          approvedScheduleShareIds,
        }),
      ),
    );
    return [...new Set(shares.flat())];
  }
  const teacherClasses = (await listTeacherClasses(ctx, teacherId)).filter(
    (classData) => classData._id !== excludeClassId,
  );
  if (teacherClasses.length === 0) return [];

  const rangeStart = Math.min(...liveClasses.map(({ start }) => start));
  const rangeEnd = Math.max(...liveClasses.map(({ end }) => end));
  const teacherSchedules = (
    await Promise.all(
      teacherClasses.map((classData) =>
        ctx.db
          .query("classSchedule")
          .withIndex("by_class", (q) =>
            q
              .eq("classId", classData._id)
              .gte("scheduledStart", rangeStart - DAY_MS)
              .lte("scheduledStart", rangeEnd),
          )
          .collect(),
      ),
    )
  )
    .flat()
    .filter(
      (schedule) =>
        schedule.status !== "cancelled" &&
        (schedule.sessionType ?? "live") === "live",
    );

  const teacherClassesById = new Map(
    teacherClasses.map((classData) => [classData._id, classData]),
  );
  const conflictsByClass = new Map<Id<"classes">, TeacherScheduleConflict>();
  for (const plannedClass of liveClasses) {
    const conflicts = teacherSchedules.filter(
      (schedule) =>
        schedule.scheduledStart < plannedClass.end &&
        schedule.scheduledEnd > plannedClass.start,
    );
    for (const conflict of conflicts) {
      const conflictClass = teacherClassesById.get(conflict.classId);
      if (!conflictClass || conflictsByClass.has(conflict.classId)) continue;
      conflictsByClass.set(conflict.classId, {
        classId: conflictClass._id,
        className: conflictClass.name,
        gradeCode: conflictClass.gradeCode,
        conflictTime: conflict.scheduledStart,
        canShare: canCoursesShareSchedule(
          {
            campusId,
            academicPeriodId,
            teacherId,
            gradeCode,
            gradeAssignments,
          },
          conflictClass,
        ),
      });
    }
  }

  const conflicts = [...conflictsByClass.values()];
  if (conflicts.length === 0) return [];

  const proposedStudentIds = new Set(studentIds);
  for (const conflict of conflicts) {
    if (!conflict.canShare || proposedStudentIds.size === 0) continue;
    const conflictClass = teacherClassesById.get(conflict.classId);
    if (!conflictClass) continue;
    const conflictStudentIds = await listClassStudentIds(ctx, conflictClass);
    conflict.canShare = !conflictStudentIds.some((studentId) =>
      proposedStudentIds.has(studentId),
    );
  }

  const existingScheduleShareIds = excludeClassId
    ? await listScheduleShareClassIds(ctx, excludeClassId)
    : new Set<Id<"classes">>();
  const approvedIds = new Set(approvedScheduleShareIds);
  const unapprovedConflicts = conflicts.filter(
    (conflict) =>
      !conflict.canShare ||
      (!approvedIds.has(conflict.classId) &&
        !existingScheduleShareIds.has(conflict.classId)),
  );
  if (unapprovedConflicts.length > 0) {
    const firstConflict = unapprovedConflicts[0];
    throw new ConvexError({
      code: "TEACHER_SCHEDULE_CONFLICT",
      className: firstConflict.className || className,
      conflictTime: firstConflict.conflictTime.toString(),
      canShare: unapprovedConflicts.every((conflict) => conflict.canShare),
      conflicts: unapprovedConflicts.map((conflict) => ({
        classId: conflict.classId,
        className: conflict.className,
        gradeCode: conflict.gradeCode ?? "",
        conflictTime: conflict.conflictTime.toString(),
      })),
    });
  }

  return conflicts
    .filter((conflict) => approvedIds.has(conflict.classId))
    .map((conflict) => conflict.classId);
}

type FutureScheduleMetadata = Pick<
  Doc<"classSchedule">,
  "title" | "description"
>;

async function insertCourseSchedule(
  ctx: MutationCtx,
  {
    classId,
    schoolId,
    campusId,
    gradeCode,
    createdBy,
    createdAt,
    periodEnd,
    gradeCodes,
    occurrencesBySlot,
    metadataByOccurrence = new Map(),
    preservedByOccurrence = new Map(),
  }: {
    classId: Id<"classes">;
    schoolId: Id<"schools">;
    campusId?: Id<"campuses">;
    gradeCode?: string;
    createdBy: Id<"users">;
    createdAt: number;
    periodEnd: number;
    gradeCodes?: string[];
    occurrencesBySlot: PlannedCourseOccurrence[][];
    metadataByOccurrence?: Map<string, FutureScheduleMetadata>;
    preservedByOccurrence?: Map<string, Doc<"classSchedule">>;
  },
) {
  const plannedOccurrences = occurrencesBySlot.flat();
  const closures =
    plannedOccurrences.length > 0
      ? await listApplicableCalendarClosures(ctx, {
          schoolId,
          campusId,
          gradeCode,
          gradeCodes,
          from: Math.min(...plannedOccurrences.map((item) => item.start)),
          to: Math.max(...plannedOccurrences.map((item) => item.end)),
        })
      : [];
  const notificationClosureIds = new Set<Id<"calendarClosures">>();

  const recordClosureCancellation = async (
    scheduleId: Id<"classSchedule">,
    occurrence: PlannedCourseOccurrence,
    closure: Doc<"calendarClosures">,
  ) => {
    await ctx.db.insert("calendarClosureOccurrences", {
      closureId: closure._id,
      scheduleId,
      overlapKind: "contained",
      status: "cancelled",
      createdAt,
      processedAt: createdAt,
    });
    await recordClassCancellationEvent(
      ctx,
      {
        classId,
        schoolId,
        scheduleId,
        affectedScheduleIds: [scheduleId],
        actorId: closure.createdBy,
        scope: "occurrence",
        source: "calendar_closure",
        reason: closure.reason,
        effectiveAt: occurrence.start,
        occurredAt: createdAt,
        calendarClosureId: closure._id,
      },
      { publishNotification: false },
    );
    if (closure.status === "completed") {
      notificationClosureIds.add(closure._id);
    }
  };

  let created = 0;
  for (let slotIndex = 0; slotIndex < occurrencesBySlot.length; slotIndex++) {
    const occurrences = occurrencesBySlot[slotIndex];
    if (occurrences.length === 0) continue;

    const parentRoomName = `class-${classId}-series-${createdAt}-${slotIndex}`;
    const first = occurrences[0];
    const firstMetadata = metadataByOccurrence.get(
      `${first.slotIndex}:${first.occurrenceIndex}`,
    );
    const firstClosure = findContainingCalendarClosure(
      { scheduledStart: first.start, scheduledEnd: first.end },
      closures,
    );
    const firstStatus = firstClosure
      ? buildScheduleCancellationFields({
          actorId: firstClosure.createdBy,
          reason: firstClosure.reason,
          scope: "occurrence",
          effectiveAt: first.start,
          occurredAt: createdAt,
          calendarClosureId: firstClosure._id,
        })
      : { status: "scheduled" as const };
    const preservedParent = preservedByOccurrence.get(
      `${first.slotIndex}:${first.occurrenceIndex}`,
    );
    const recurrenceRule = JSON.stringify({
      type: "weekly",
      daysOfWeek: [first.dayOfWeek],
      endDate: periodEnd,
    });
    const parentId =
      preservedParent?._id ??
      (await ctx.db.insert("classSchedule", {
        classId,
        schoolId,
        title: firstMetadata?.title,
        description: firstMetadata?.description,
        sessionType: first.sessionType,
        scheduledStart: first.start,
        scheduledEnd: first.end,
        roomName: parentRoomName,
        isLive: false,
        isRecurring: true,
        recurrenceRule,
        ...firstStatus,
        createdAt,
        createdBy,
      }));
    if (preservedParent) {
      await ctx.db.patch(preservedParent._id, {
        isRecurring: true,
        recurrenceParentId: undefined,
        recurrenceRule,
        ...firstStatus,
      });
      if (firstClosure)
        await syncPrerecordedRelease(ctx, {
          ...preservedParent,
          ...firstStatus,
        });
    }
    if (firstClosure) {
      await recordClosureCancellation(parentId, first, firstClosure);
    }
    created++;

    for (let index = 1; index < occurrences.length; index++) {
      const occurrence = occurrences[index];
      const metadata = metadataByOccurrence.get(
        `${occurrence.slotIndex}:${occurrence.occurrenceIndex}`,
      );
      const closure = findContainingCalendarClosure(
        { scheduledStart: occurrence.start, scheduledEnd: occurrence.end },
        closures,
      );
      const statusUpdates = closure
        ? buildScheduleCancellationFields({
            actorId: closure.createdBy,
            reason: closure.reason,
            scope: "occurrence",
            effectiveAt: occurrence.start,
            occurredAt: createdAt,
            calendarClosureId: closure._id,
          })
        : { status: "scheduled" as const };
      const preserved = preservedByOccurrence.get(
        `${occurrence.slotIndex}:${occurrence.occurrenceIndex}`,
      );
      const scheduleId =
        preserved?._id ??
        (await ctx.db.insert("classSchedule", {
          classId,
          schoolId,
          title: metadata?.title,
          description: metadata?.description,
          sessionType: occurrence.sessionType,
          scheduledStart: occurrence.start,
          scheduledEnd: occurrence.end,
          roomName: `${parentRoomName}-${index}`,
          isLive: false,
          isRecurring: true,
          recurrenceParentId: parentId,
          ...statusUpdates,
          createdAt,
          createdBy,
        }));
      if (preserved) {
        await ctx.db.patch(preserved._id, {
          isRecurring: true,
          recurrenceParentId: parentId,
          recurrenceRule: undefined,
          ...statusUpdates,
        });
        if (closure)
          await syncPrerecordedRelease(ctx, { ...preserved, ...statusUpdates });
      }
      if (closure) {
        await recordClosureCancellation(scheduleId, occurrence, closure);
      }
      created++;
    }
  }
  for (const closureId of notificationClosureIds) {
    await ctx.scheduler.runAfter(
      0,
      internal.systemNotifications.publishCalendarClosureBatch,
      {
        closureId,
        paginationOpts: {
          numItems: CALENDAR_CLOSURE_BATCH_SIZE,
          cursor: null,
        },
      },
    );
  }
  return created;
}

async function replaceFutureCourseSchedule(
  ctx: MutationCtx,
  {
    classData,
    curriculum,
    teacherId,
    className,
    gradeCode,
    weeklySlots,
    previousWeeklySlots,
    cancellationReason,
    updatedBy,
    approvedScheduleShareIds,
  }: {
    classData: Doc<"classes">;
    curriculum: Doc<"curriculums">;
    teacherId?: Id<"users">;
    className: string;
    gradeCode?: string;
    weeklySlots: CourseWeeklySlotConfig[];
    previousWeeklySlots: CourseWeeklySlotConfig[];
    cancellationReason?: string;
    updatedBy: Id<"users">;
    approvedScheduleShareIds?: Id<"classes">[];
  },
) {
  if (
    !curriculum.schoolId ||
    !classData.academicPeriodId ||
    !classData.campusId
  ) {
    throw new ConvexError("INVALID_ACADEMIC_PERIOD");
  }

  const [academicPeriod, school, campus, schedules] = await Promise.all([
    ctx.db.get(classData.academicPeriodId),
    ctx.db.get(curriculum.schoolId),
    ctx.db.get(classData.campusId),
    ctx.db
      .query("classSchedule")
      .withIndex("by_class", (q) => q.eq("classId", classData._id))
      .collect(),
  ]);
  if (!academicPeriod || academicPeriod.schoolId !== curriculum.schoolId) {
    throw new ConvexError("INVALID_ACADEMIC_PERIOD");
  }
  if (!school) throw new ConvexError("INSTITUTION_NOT_FOUND");
  if (!campus || campus.schoolId !== curriculum.schoolId) {
    throw new ConvexError("INVALID_CAMPUS");
  }

  const timeZone = classData.timeZone ?? campus.timeZone ?? school.timeZone;
  if (!timeZone || !isValidTimeZone(timeZone)) {
    throw new ConvexError("TIME_ZONE_REQUIRED");
  }
  if (
    weeklySlots.length > 0 &&
    !isValidWeeklySchedule(
      weeklySlots,
      school.scheduleStartMinutes ?? DEFAULT_SCHEDULE_START_MINUTES,
      school.scheduleEndMinutes ?? DEFAULT_SCHEDULE_END_MINUTES,
      previousWeeklySlots,
    )
  ) {
    throw new ConvexError("INVALID_WEEKLY_SCHEDULE");
  }

  const now = Date.now();
  const removedSlots = getRemovedWeeklyScheduleSlots(
    previousWeeklySlots,
    weeklySlots,
  );
  const periodStarted = hasAcademicPeriodStarted(
    academicPeriod.startDate,
    timeZone,
    now,
  );
  const reason = cancellationReason?.trim();
  if (periodStarted && removedSlots.length > 0 && !reason) {
    throw new ConvexError("CANCELLATION_REASON_REQUIRED");
  }

  const cancellableSchedules =
    periodStarted && removedSlots.length > 0
      ? schedules.filter(
          (schedule) =>
            schedule.scheduledStart >= now &&
            schedule.status === "scheduled" &&
            schedule.isLive !== true &&
            (schedule.isRecurring === true ||
              schedule.recurrenceParentId !== undefined) &&
            removedSlots.some((slot) =>
              scheduleMatchesWeeklySlot(schedule, slot, timeZone),
            ),
        )
      : [];
  const effectiveAtBySlot = new Map<string, number>();
  for (const schedule of cancellableSchedules) {
    const slot = removedSlots.find((candidate) =>
      scheduleMatchesWeeklySlot(schedule, candidate, timeZone),
    );
    if (!slot) continue;
    const key = weeklyScheduleSlotKey(slot);
    effectiveAtBySlot.set(
      key,
      Math.min(
        effectiveAtBySlot.get(key) ?? schedule.scheduledStart,
        schedule.scheduledStart,
      ),
    );
  }
  const cancelledIds = new Set(cancellableSchedules.map(({ _id }) => _id));
  for (const schedule of cancellableSchedules) {
    const slot = removedSlots.find((candidate) =>
      scheduleMatchesWeeklySlot(schedule, candidate, timeZone),
    );
    await ctx.db.patch(schedule._id, {
      status: "cancelled",
      cancellationReason: reason!,
      cancelledAt: now,
      cancelledBy: updatedBy,
      cancellationScope: "series",
      cancellationEffectiveAt: slot
        ? effectiveAtBySlot.get(weeklyScheduleSlotKey(slot))
        : schedule.scheduledStart,
    });
  }
  for (const slot of removedSlots) {
    const affectedSchedules = cancellableSchedules.filter((schedule) =>
      scheduleMatchesWeeklySlot(schedule, slot, timeZone),
    );
    const effectiveAt = effectiveAtBySlot.get(weeklyScheduleSlotKey(slot));
    if (affectedSchedules.length === 0 || effectiveAt === undefined) continue;
    await recordClassCancellationEvent(ctx, {
      classId: classData._id,
      schoolId: curriculum.schoolId,
      scheduleId: affectedSchedules[0]._id,
      affectedScheduleIds: affectedSchedules.map(({ _id }) => _id),
      actorId: updatedBy,
      scope: "series",
      source: "course_schedule",
      reason: reason!,
      effectiveAt,
      occurredAt: now,
    });
  }
  const effectiveSchedules = schedules.map((schedule) =>
    cancelledIds.has(schedule._id)
      ? ({
          ...schedule,
          status: "cancelled" as const,
        } satisfies Doc<"classSchedule">)
      : schedule,
  );
  const periodEndDate = toCivilDate(academicPeriod.endDate);
  const periodEnd =
    localDateTimeToUtc(`${addCivilDays(periodEndDate, 1)}T00:00`, timeZone) - 1;
  const cancelledOccurrenceKeys = new Set(
    effectiveSchedules
      .filter(
        (schedule) =>
          schedule.status === "cancelled" && schedule.scheduledStart >= now,
      )
      .map(scheduleOccurrenceKey),
  );
  const occurrencesBySlot = planWeeklyCourseOccurrences({
    slots: weeklySlots,
    periodStartDate: toCivilDate(academicPeriod.startDate),
    periodEndDate,
    timeZone,
    from: now,
  }).map((occurrences) =>
    occurrences.filter(
      (occurrence) =>
        !cancelledOccurrenceKeys.has(
          scheduleOccurrenceKey({
            scheduledStart: occurrence.start,
            scheduledEnd: occurrence.end,
            sessionType: occurrence.sessionType,
          }),
        ),
    ),
  );
  const plannedClasses = occurrencesBySlot
    .flat()
    .sort((a, b) => a.start - b.start);
  const videoSchedules = schedules.filter(
    (schedule) =>
      schedule.prerecordedVideoId !== undefined &&
      schedule.scheduledStart >= now &&
      schedule.status === "scheduled" &&
      (schedule.isRecurring === true ||
        schedule.recurrenceParentId !== undefined),
  );
  const plannedByKey = new Map(
    plannedClasses.map((occurrence) => [
      scheduleOccurrenceKey({
        scheduledStart: occurrence.start,
        scheduledEnd: occurrence.end,
        sessionType: occurrence.sessionType,
      }),
      occurrence,
    ]),
  );
  const preservedByOccurrence = new Map<string, Doc<"classSchedule">>();
  for (const schedule of videoSchedules) {
    const occurrence = plannedByKey.get(scheduleOccurrenceKey(schedule));
    if (!occurrence || curriculum._id !== classData.curriculumId)
      throw new ConvexError("PRERECORDED_VIDEO_SCHEDULE_CONFLICT");
    preservedByOccurrence.set(
      `${occurrence.slotIndex}:${occurrence.occurrenceIndex}`,
      schedule,
    );
  }
  const preservedIds = new Set(videoSchedules.map(({ _id }) => _id));
  const schedulesToReplace = effectiveSchedules.filter(
    (schedule) =>
      !preservedIds.has(schedule._id) &&
      schedule.scheduledStart >= now &&
      (schedule.isRecurring === true ||
        schedule.recurrenceParentId !== undefined) &&
      schedule.status !== "active" &&
      schedule.status !== "completed" &&
      schedule.status !== "cancelled" &&
      schedule.isLive !== true,
  );
  const replacedIds = new Set(
    schedulesToReplace.map((schedule) => schedule._id),
  );
  assertNoCourseScheduleOverlap(
    plannedClasses,
    effectiveSchedules.filter(
      (schedule) =>
        !replacedIds.has(schedule._id) && !preservedIds.has(schedule._id),
    ),
  );
  const newScheduleShareIds = teacherId
    ? await validateTeacherScheduleConflicts(ctx, {
        teacherId,
        teacherIds: getCourseTeacherIds({ ...classData, teacherId }),
        plannedClasses,
        className,
        excludeClassId: classData._id,
        campusId: classData.campusId,
        academicPeriodId: classData.academicPeriodId,
        gradeCode: gradeCode ?? classData.gradeCode,
        gradeAssignments: classData.gradeAssignments,
        studentIds: await listClassStudentIds(ctx, classData),
        approvedScheduleShareIds,
      })
    : [];

  const metadataByOccurrence = mapFutureScheduleMetadata(
    plannedClasses,
    schedules.filter(
      (schedule) =>
        schedule.scheduledStart >= now &&
        (schedule.isRecurring === true ||
          schedule.recurrenceParentId !== undefined) &&
        schedule.status === "scheduled" &&
        schedule.isLive !== true,
    ),
    curriculum._id === classData.curriculumId,
  );
  await deleteSchedulesWithDependencies(ctx, schedulesToReplace);
  await insertCourseSchedule(ctx, {
    classId: classData._id,
    schoolId: curriculum.schoolId,
    campusId: classData.campusId,
    gradeCode: gradeCode ?? classData.gradeCode,
    createdBy: updatedBy,
    createdAt: now,
    periodEnd,
    gradeCodes: getCourseGradeCodes({
      ...classData,
      gradeCode: gradeCode ?? classData.gradeCode,
    }),
    occurrencesBySlot,
    metadataByOccurrence,
    preservedByOccurrence,
  });
  return newScheduleShareIds;
}

function mapFutureScheduleMetadata(
  plannedClasses: PlannedCourseOccurrence[],
  schedulesToReplace: Doc<"classSchedule">[],
  shouldPreserve: boolean,
) {
  const metadataByOccurrence = new Map<string, FutureScheduleMetadata>();
  if (!shouldPreserve) return metadataByOccurrence;

  const existingMetadata = schedulesToReplace
    .filter((schedule) => schedule.status !== "cancelled")
    .sort((a, b) => a.scheduledStart - b.scheduledStart);
  plannedClasses.forEach((occurrence, index) => {
    const metadata = existingMetadata[index];
    if (!metadata) return;
    metadataByOccurrence.set(
      `${occurrence.slotIndex}:${occurrence.occurrenceIndex}`,
      {
        title: metadata.title,
        description: metadata.description,
      },
    );
  });
  return metadataByOccurrence;
}

/**
 * Create a course and its recurring classes in one transaction.
 */
export const createWithSchedule = mutation({
  args: {
    name: v.string(),
    description: v.optional(v.string()),
    curriculumId: v.id("curriculums"),
    campusId: v.id("campuses"),
    teacherId: v.id("users"),
    academicPeriodId: v.id("academicPeriods"),
    gradeCode: v.string(),
    gradeAssignments: v.optional(v.array(courseGradeAssignmentValidator)),
    studentIds: v.array(v.id("users")),
    liveAccess: liveAccessValidator,
    weeklySlots: v.array(courseWeeklySlotValidator),
    approvedScheduleShareIds: v.optional(v.array(v.id("classes"))),
    gradingWeights: v.optional(gradingWeightsValidator),
  },
  returns: v.object({
    classId: v.id("classes"),
    classesCreated: v.number(),
  }),
  handler: async (ctx, args) => {
    const user = await getCurrentUserOrThrow(ctx);
    const name = args.name.trim();

    if (!name) throw new ConvexError("COURSE_NAME_REQUIRED");
    const curriculum = await ctx.db.get(args.curriculumId);
    if (!curriculum) throw new ConvexError("CURRICULUM_NOT_FOUND");
    if (!curriculum.schoolId) throw new ConvexError("INVALID_CURRICULUM");

    const academicPeriod = await ctx.db.get(args.academicPeriodId);
    if (!academicPeriod || academicPeriod.schoolId !== curriculum.schoolId) {
      throw new ConvexError("INVALID_ACADEMIC_PERIOD");
    }
    const periodStartDate = toCivilDate(academicPeriod.startDate);
    const periodEndDate = toCivilDate(academicPeriod.endDate);
    if (
      (await validateGradeCodes(ctx, curriculum.schoolId, [args.gradeCode]))
        .length > 0 ||
      !isCurriculumAvailableForGrade(curriculum.gradeCodes, args.gradeCode)
    ) {
      throw new ConvexError("INVALID_GRADE");
    }
    const school = await ctx.db.get(curriculum.schoolId);
    if (!school) throw new ConvexError("INSTITUTION_NOT_FOUND");
    const liveAccess = await validateCourseLiveAccess(
      ctx,
      curriculum.schoolId,
      args.liveAccess,
    );
    const scheduleStartMinutes =
      school.scheduleStartMinutes ?? DEFAULT_SCHEDULE_START_MINUTES;
    const scheduleEndMinutes =
      school.scheduleEndMinutes ?? DEFAULT_SCHEDULE_END_MINUTES;

    const campus = await ctx.db.get(args.campusId);
    if (!campus || campus.schoolId !== curriculum.schoolId) {
      throw new ConvexError("INVALID_CAMPUS");
    }
    const timeZone = campus.timeZone ?? school.timeZone;
    if (!timeZone || !isValidTimeZone(timeZone)) {
      throw new ConvexError("TIME_ZONE_REQUIRED");
    }
    if (periodEndDate < todayInTimeZone(timeZone)) {
      throw new ConvexError("INVALID_ACADEMIC_PERIOD");
    }
    const startDate = localDateTimeToUtc(`${periodStartDate}T00:00`, timeZone);
    const endDate =
      localDateTimeToUtc(`${addCivilDays(periodEndDate, 1)}T00:00`, timeZone) -
      1;

    const isAuthorized = await canManageClasses(
      ctx,
      user._id,
      args.campusId,
      curriculum.schoolId,
    );
    if (!isAuthorized) throw new ConvexError("PERMISSION_DENIED");
    if (args.gradingWeights !== undefined)
      validateGradingWeights(args.gradingWeights);

    const teacher = await ctx.db.get(args.teacherId);
    if (
      !teacher ||
      !(await isCourseInstructorInInstitution(
        ctx,
        teacher,
        curriculum.schoolId,
        args.campusId,
      ))
    ) {
      throw new ConvexError("INVALID_TEACHER");
    }

    await validateCourseGradeAssignments(
      ctx,
      curriculum,
      args.campusId,
      args.teacherId,
      args.gradeCode,
      args.gradeAssignments,
    );
    const studentIds = [...new Set(args.studentIds)];
    if (studentIds.length !== args.studentIds.length) {
      throw new ConvexError("INVALID_STUDENTS");
    }
    const students = await Promise.all(
      studentIds.map(async (studentId) => {
        const [student, membership] = await Promise.all([
          ctx.db.get(studentId),
          getStudentMembership(
            ctx,
            studentId,
            curriculum.schoolId!,
            args.campusId,
          ),
        ]);
        return isEligibleForCourse(student, membership, args, curriculum)
          ? student
          : null;
      }),
    );
    if (students.some((student) => student === null)) {
      throw new ConvexError("INVALID_STUDENTS");
    }
    const enrollmentConflict = await findCurriculumEnrollmentConflict(
      ctx,
      studentIds,
      args.curriculumId,
    );
    if (enrollmentConflict) {
      throw new ConvexError({
        code: "CURRICULUM_CONFLICT",
        className: enrollmentConflict.className,
        curriculumTitle: curriculum.title,
      });
    }

    if (
      !isValidWeeklySchedule(
        args.weeklySlots,
        scheduleStartMinutes,
        scheduleEndMinutes,
      )
    ) {
      throw new ConvexError("INVALID_WEEKLY_SCHEDULE");
    }

    const occurrencesBySlot = planWeeklyCourseOccurrences({
      slots: args.weeklySlots,
      periodStartDate,
      periodEndDate,
      timeZone,
    });
    if (occurrencesBySlot.some((occurrences) => occurrences.length === 0)) {
      throw new ConvexError("INVALID_WEEKLY_SCHEDULE");
    }

    const plannedClasses = occurrencesBySlot
      .flat()
      .sort((a, b) => a.start - b.start);
    assertNoCourseScheduleOverlap(plannedClasses);
    const scheduleShareIds = await validateTeacherScheduleConflicts(ctx, {
      teacherId: args.teacherId,
      teacherIds: getCourseTeacherIds(args),
      gradeAssignments: args.gradeAssignments,
      plannedClasses,
      className: name,
      campusId: args.campusId,
      academicPeriodId: args.academicPeriodId,
      gradeCode: args.gradeCode,
      studentIds,
      approvedScheduleShareIds: args.approvedScheduleShareIds,
    });

    const now = Date.now();
    const classId = await ctx.db.insert("classes", {
      name,
      description: args.description?.trim() || undefined,
      curriculumId: args.curriculumId,
      campusId: args.campusId,
      teacherId: args.teacherId,
      classType: deriveClassType(
        args.weeklySlots.map((slot) => slot.sessionType),
      ),
      enrollmentsMigratedAt: now,
      academicPeriodId: academicPeriod._id,
      academicYear: academicPeriod.name,
      gradeCode: args.gradeCode,
      startDate,
      gradeAssignments: args.gradeAssignments,
      endDate,
      timeZone,
      liveAccess,
      weeklySlots: args.weeklySlots,
      isActive: true,
      createdAt: now,
      createdBy: user._id,
      schoolId: curriculum.schoolId,
      gradingWeights: args.gradingWeights,
    });

    const classesCreated = await insertCourseSchedule(ctx, {
      classId,
      schoolId: curriculum.schoolId,
      campusId: args.campusId,
      gradeCode: args.gradeCode,
      createdBy: user._id,
      createdAt: now,
      periodEnd: endDate,
      gradeCodes: getCourseGradeCodes(args),
      occurrencesBySlot,
    });
    await insertScheduleShares(ctx, {
      classId,
      sharedClassIds: scheduleShareIds,
      schoolId: curriculum.schoolId,
      campusId: args.campusId,
      academicPeriodId: args.academicPeriodId,
      teacherId: args.teacherId,
      createdBy: user._id,
    });

    await ctx.scheduler.runAt(
      endDate + 1,
      internal.courseChatMessages.archiveAtCourseEnd,
      { classId, expectedEndDate: endDate },
    );

    const createdClass = await ctx.db.get("classes", classId);
    if (createdClass) {
      await initializeCourseNotebook(ctx, createdClass);
      await syncCourseGradeAssignments(ctx, createdClass);
      for (const teacherId of getCourseTeacherIds(createdClass))
        await publishCourseNotification(ctx, {
          recipientId: teacherId,
          actorId: user._id,
          classData: createdClass,
          kind: "course_assignment",
          action: "added",
          eventKey: `class_created:${classId}`,
          role: "teacher",
        });

      for (const studentId of studentIds) {
        const enrollmentId = await ctx.db.insert("classEnrollments", {
          classId,
          studentId,
          enrolledAt: now,
          enrolledBy: user._id,
        });
        await publishCourseNotification(ctx, {
          recipientId: studentId,
          actorId: user._id,
          classData: createdClass,
          kind: "course_enrollment",
          action: "added",
          eventKey: `enrollment:${enrollmentId}`,
          role: "student",
        });
      }
      await syncCoursePeopleDirectory(ctx, createdClass, undefined, studentIds);
    }

    return { classId, classesCreated };
  },
});

/**
 * Update class
 */
export const update = mutation({
  args: {
    classId: v.id("classes"),
    name: v.optional(v.string()),
    description: v.optional(v.union(v.string(), v.null())),
    teacherId: v.optional(v.id("users")),
    curriculumId: v.optional(v.id("curriculums")),
    gradeCode: v.optional(v.string()),
    gradeAssignments: v.optional(v.array(courseGradeAssignmentValidator)),
    liveAccess: v.optional(liveAccessValidator),
    weeklySlots: v.optional(v.array(courseWeeklySlotValidator)),
    scheduleCancellationReason: v.optional(v.string()),
    approvedScheduleShareIds: v.optional(v.array(v.id("classes"))),
    gradingWeights: v.optional(v.union(gradingWeightsValidator, v.null())),
    expectedGradingWeightsVersion: v.optional(v.number()),
    replaceCategories: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await getCurrentUserOrThrow(ctx);

    const classData = await ctx.db.get(args.classId);
    if (!classData) throw new ConvexError("CLASS_NOT_FOUND");

    const curriculum = await ctx.db.get(classData.curriculumId);

    const isAuthorizedAdmin = await canManageClasses(
      ctx,
      user._id,
      classData.campusId,
      curriculum?.schoolId,
    );

    if (!isAuthorizedAdmin) {
      throw new ConvexError(
        "PERMISSION_DENIED: Only administrators or campus principals can modify this class.",
      );
    }
    const weightsChanges = gradingWeightsUpdate(
      classData,
      args.gradingWeights,
      args.expectedGradingWeightsVersion,
      args.replaceCategories,
    );
    await assertCourseCategoriesRetained(ctx, classData, args.gradingWeights);

    if (
      args.curriculumId !== undefined &&
      args.curriculumId !== classData.curriculumId
    ) {
      await assertAbekaClassLinkNotMigrating(
        ctx,
        classData._id,
        curriculum?.schoolId,
      );
    }

    const targetCurriculum = args.curriculumId
      ? await ctx.db.get(args.curriculumId)
      : curriculum;
    if (!targetCurriculum?.schoolId) {
      throw new ConvexError("INVALID_CURRICULUM");
    }
    if (
      curriculum?.schoolId &&
      targetCurriculum.schoolId !== curriculum.schoolId
    ) {
      throw new ConvexError("INVALID_CURRICULUM");
    }
    const effectiveGradeCode = args.gradeCode ?? classData.gradeCode;
    if (
      effectiveGradeCode &&
      ((
        await validateGradeCodes(ctx, targetCurriculum.schoolId, [
          effectiveGradeCode,
        ])
      ).length > 0 ||
        !isCurriculumAvailableForGrade(
          targetCurriculum.gradeCodes,
          effectiveGradeCode,
        ))
    ) {
      throw new ConvexError("INVALID_GRADE");
    }
    const liveAccess =
      args.liveAccess === undefined
        ? undefined
        : await validateCourseLiveAccess(
            ctx,
            targetCurriculum.schoolId,
            args.liveAccess,
          );

    const gradeAssignments =
      args.gradeAssignments?.length === 0
        ? undefined
        : (args.gradeAssignments ?? classData.gradeAssignments);
    const effectiveCourse = {
      ...classData,
      gradeCode: effectiveGradeCode,
      teacherId: args.teacherId ?? classData.teacherId,
      gradeAssignments,
      liveAccess: liveAccess ?? classData.liveAccess,
    };
    await validateCourseGradeAssignments(
      ctx,
      targetCurriculum,
      classData.campusId,
      effectiveCourse.teacherId,
      effectiveGradeCode,
      gradeAssignments,
    );

    if (
      args.gradeAssignments !== undefined ||
      effectiveGradeCode !== classData.gradeCode ||
      targetCurriculum._id !== classData.curriculumId
    ) {
      const studentIds = await listClassStudentIds(ctx, classData);
      for (const studentId of studentIds) {
        const student = await ctx.db.get(studentId);
        const membership = await getStudentMembership(
          ctx,
          studentId,
          targetCurriculum.schoolId,
          classData.campusId,
        );
        if (
          !isEligibleForCourse(
            student,
            membership,
            effectiveCourse,
            targetCurriculum,
          )
        ) {
          throw new ConvexError("INVALID_STUDENTS");
        }
      }
    }

    if (args.teacherId) {
      const teacher = await ctx.db.get(args.teacherId);
      if (!teacher) throw new ConvexError("INVALID_TEACHER");
      const isInstructor = await isCourseInstructorInInstitution(
        ctx,
        teacher,
        targetCurriculum.schoolId,
        classData.campusId,
      );
      if (!isInstructor) throw new ConvexError("INVALID_TEACHER");
    }

    const name = args.name?.trim();
    if (args.name !== undefined && !name) {
      throw new ConvexError("COURSE_NAME_REQUIRED");
    }

    const curriculumChanged = targetCurriculum._id !== classData.curriculumId;
    const currentWeeklySlots =
      args.weeklySlots === undefined && !curriculumChanged
        ? undefined
        : await getCourseWeeklySlots(
            ctx,
            classData,
            await getClassTimeZone(ctx, classData),
          );
    const effectiveWeeklySlots = args.weeklySlots ?? currentWeeklySlots ?? [];
    const scheduleChanged =
      args.weeklySlots !== undefined &&
      !areWeeklySchedulesEqual(currentWeeklySlots ?? [], args.weeklySlots);
    const shouldPersistWeeklySlots =
      args.weeklySlots !== undefined &&
      (scheduleChanged || classData.weeklySlots === undefined);

    let scheduleShareIds: Id<"classes">[] = [];
    if (scheduleChanged || curriculumChanged) {
      scheduleShareIds = await replaceFutureCourseSchedule(ctx, {
        classData: { ...classData, gradeAssignments },
        curriculum: targetCurriculum,
        teacherId: args.teacherId ?? classData.teacherId,
        className: name ?? classData.name,
        gradeCode: effectiveGradeCode,
        weeklySlots: effectiveWeeklySlots,
        previousWeeklySlots: currentWeeklySlots ?? [],
        cancellationReason: args.scheduleCancellationReason,
        updatedBy: user._id,
        approvedScheduleShareIds: args.approvedScheduleShareIds,
      });
    } else if (
      effectiveCourse.teacherId &&
      (args.gradeAssignments !== undefined ||
        (args.teacherId !== undefined &&
          args.teacherId !== classData.teacherId))
    ) {
      scheduleShareIds = await validateExistingScheduleForTeacher(
        ctx,
        effectiveCourse,
        effectiveCourse.teacherId,
        name ?? classData.name,
        effectiveGradeCode,
        args.approvedScheduleShareIds,
      );
    }

    const effectiveTeacherId = args.teacherId ?? classData.teacherId;
    if (
      scheduleShareIds.length > 0 &&
      effectiveTeacherId &&
      classData.campusId &&
      classData.academicPeriodId
    ) {
      await insertScheduleShares(ctx, {
        classId: classData._id,
        sharedClassIds: scheduleShareIds,
        schoolId: targetCurriculum.schoolId,
        campusId: classData.campusId,
        academicPeriodId: classData.academicPeriodId,
        teacherId: effectiveTeacherId,
        createdBy: user._id,
      });
    }

    const cleanUpdates: Partial<Doc<"classes">> = { ...weightsChanges };
    if (args.name !== undefined) cleanUpdates.name = name!;
    if (args.description !== undefined) {
      cleanUpdates.description = args.description?.trim() || undefined;
    }
    if (args.teacherId !== undefined) cleanUpdates.teacherId = args.teacherId;
    if (args.curriculumId !== undefined) {
      cleanUpdates.curriculumId = args.curriculumId;
    }
    if (args.gradeCode !== undefined) cleanUpdates.gradeCode = args.gradeCode;
    if (args.gradeAssignments !== undefined)
      cleanUpdates.gradeAssignments = gradeAssignments;
    if (liveAccess !== undefined) cleanUpdates.liveAccess = liveAccess;
    if (shouldPersistWeeklySlots && args.weeklySlots) {
      cleanUpdates.weeklySlots = args.weeklySlots;
      cleanUpdates.classType = deriveClassType(
        args.weeklySlots.map((slot) => slot.sessionType),
      );
    }

    await ctx.db.patch(args.classId, cleanUpdates);
    await syncCourseGradeAssignments(ctx, effectiveCourse);
    if (args.teacherId !== undefined || args.gradeAssignments !== undefined)
      await syncCoursePeopleDirectory(ctx, effectiveCourse, classData);
    const previousTeachers = new Set(getCourseTeacherIds(classData));
    const nextTeachers = new Set(getCourseTeacherIds(effectiveCourse));
    for (const teacherId of new Set([...previousTeachers, ...nextTeachers])) {
      if (previousTeachers.has(teacherId) === nextTeachers.has(teacherId))
        continue;
      await publishCourseNotification(ctx, {
        recipientId: teacherId,
        actorId: user._id,
        classData,
        kind: "course_assignment",
        action: nextTeachers.has(teacherId) ? "added" : "removed",
        eventKey: `teachers_changed:${args.classId}:${Date.now()}`,
        role: "teacher",
        className: name ?? classData.name,
      });
    }
    return null;
  },
});

/**
 * Add student to class
 */
export const addStudent = mutation({
  args: {
    classId: v.id("classes"),
    studentId: v.id("users"),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await getCurrentUserOrThrow(ctx);

    const classData = await ctx.db.get(args.classId);
    if (!classData) throw new ConvexError("CLASS_NOT_FOUND");

    const curriculum = await ctx.db.get(classData.curriculumId);

    const isAuthorizedAdmin = await canManageClasses(
      ctx,
      user._id,
      classData.campusId,
      curriculum?.schoolId,
    );

    if (!isAuthorizedAdmin) {
      throw new ConvexError(
        "PERMISSION_DENIED: Only administrators can add students to this class.",
      );
    }

    // Verify student exists
    const student = await ctx.db.get(args.studentId);
    if (!student) throw new ConvexError("INVALID_STUDENT");
    if (!curriculum?.schoolId) throw new ConvexError("INVALID_CURRICULUM");
    const membership = await getStudentMembership(
      ctx,
      student._id,
      curriculum.schoolId,
      classData.campusId,
    );
    if (!isEligibleForCourse(student, membership, classData, curriculum)) {
      throw new ConvexError("INVALID_STUDENT");
    }

    // Check if already enrolled
    await ensureClassEnrollmentsMigrated(ctx, classData, user._id);
    const existingEnrollment = await ctx.db
      .query("classEnrollments")
      .withIndex("by_class", (q) =>
        q.eq("classId", args.classId).eq("studentId", args.studentId),
      )
      .unique();
    if (existingEnrollment) {
      throw new ConvexError("STUDENT_ALREADY_ENROLLED");
    }

    // Check for curriculum conflict
    const conflictCheck = await ctx.runQuery(
      internal.classes.checkStudentCurriculumEnrollment,
      {
        studentId: args.studentId,
        curriculumId: classData.curriculumId,
        excludeClassId: args.classId,
      },
    );

    if (conflictCheck.hasConflict) {
      throw new ConvexError({
        code: "CURRICULUM_CONFLICT",
        className: conflictCheck.className,
        curriculumTitle: conflictCheck.curriculumTitle,
      });
    }

    const enrollmentId = await ctx.db.insert("classEnrollments", {
      classId: args.classId,
      studentId: args.studentId,
      enrolledAt: Date.now(),
      enrolledBy: user._id,
    });
    await syncCoursePeopleDirectory(ctx, classData, undefined, [
      args.studentId,
    ]);
    await publishCourseNotification(ctx, {
      recipientId: args.studentId,
      actorId: user._id,
      classData,
      kind: "course_enrollment",
      action: "added",
      eventKey: `enrollment:${enrollmentId}`,
      role: "student",
    });
    await assignOpenCourseTasksToStudent(ctx, classData, args.studentId);
    return null;
  },
});

/**
 * Remove student from class
 */
export const removeStudent = mutation({
  args: {
    classId: v.id("classes"),
    studentId: v.id("users"),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await getCurrentUserOrThrow(ctx);

    const classData = await ctx.db.get(args.classId);
    if (!classData) throw new ConvexError("CLASS_NOT_FOUND");

    const curriculum = await ctx.db.get(classData.curriculumId);

    const isAuthorizedAdmin = await canManageClasses(
      ctx,
      user._id,
      classData.campusId,
      curriculum?.schoolId,
    );

    if (!isAuthorizedAdmin) {
      throw new ConvexError(
        "PERMISSION_DENIED: Only administrators can remove students from this class.",
      );
    }

    await ensureClassEnrollmentsMigrated(ctx, classData, user._id);
    const enrollment = await ctx.db
      .query("classEnrollments")
      .withIndex("by_class", (q) =>
        q.eq("classId", args.classId).eq("studentId", args.studentId),
      )
      .unique();
    if (enrollment) {
      await ctx.db.delete(enrollment._id);
      await syncCoursePeopleDirectory(ctx, classData, undefined, [
        args.studentId,
      ]);
      await publishCourseNotification(ctx, {
        recipientId: args.studentId,
        actorId: user._id,
        classData,
        kind: "course_enrollment",
        action: "removed",
        eventKey: `enrollment:${enrollment._id}`,
        role: "student",
      });
    }
  },
});

/**
 * Delete class
 */
export const remove = mutation({
  args: { id: v.id("classes") },
  returns: v.object({ deleted: v.literal(true) }),
  handler: async (ctx, args) => {
    const user = await getCurrentUserOrThrow(ctx);
    const classData = await ctx.db.get(args.id);
    if (!classData) return { deleted: true } as const;
    const curriculum = await ctx.db.get(classData.curriculumId);

    if (
      !(await canManageClasses(
        ctx,
        user._id,
        classData.campusId,
        curriculum?.schoolId,
      ))
    ) {
      throw new ConvexError("PERMISSION_DENIED");
    }

    await assertAbekaClassLinkNotMigrating(
      ctx,
      classData._id,
      curriculum?.schoolId,
    );

    if (
      (await ctx.db
        .query("courseTaskGrades")
        .withIndex("by_classId", (q) => q.eq("classId", args.id))
        .first()) ||
      (await ctx.db
        .query("courseGradebookGrades")
        .withIndex("by_classId", (q) => q.eq("classId", args.id))
        .first()) ||
      (await ctx.db
        .query("courseGradebookPublications")
        .withIndex("by_classId_and_status", (q) =>
          q.eq("classId", args.id).eq("status", "published"),
        )
        .first())
    )
      throw new ConvexError("COURSE_HAS_GRADES");

    const [
      schedules,
      enrollments,
      preferences,
      scheduleShares,
      reverseScheduleShares,
      notificationRecipients,
    ] = await Promise.all([
      ctx.db
        .query("classSchedule")
        .withIndex("by_class", (q) => q.eq("classId", args.id))
        .collect(),
      ctx.db
        .query("classEnrollments")
        .withIndex("by_class", (q) => q.eq("classId", args.id))
        .collect(),
      ctx.db
        .query("studentClassPreferences")
        .withIndex("by_class", (q) => q.eq("classId", args.id))
        .collect(),
      ctx.db
        .query("courseScheduleShares")
        .withIndex("by_class_and_shared_class", (q) => q.eq("classId", args.id))
        .collect(),
      ctx.db
        .query("courseScheduleShares")
        .withIndex("by_shared_class_and_class", (q) =>
          q.eq("sharedClassId", args.id),
        )
        .collect(),
      listClassNotificationRecipients(ctx, classData),
    ]);
    for (const [recipientId, role] of notificationRecipients) {
      await publishCourseNotification(ctx, {
        recipientId,
        actorId: user._id,
        classData,
        kind: role === "student" ? "course_enrollment" : "course_assignment",
        action: "removed",
        eventKey: `class_removed:${classData._id}`,
        role,
      });
    }
    await deleteSchedulesWithDependencies(ctx, schedules);
    await syncCourseGradeAssignments(ctx, {
      ...classData,
      gradeAssignments: undefined,
    });
    await Promise.all(
      [
        ...enrollments.map((enrollment) => enrollment._id),
        ...preferences.map((preference) => preference._id),
        ...scheduleShares.map((share) => share._id),
        ...reverseScheduleShares.map((share) => share._id),
      ].map((id) => ctx.db.delete(id)),
    );

    await ctx.db.delete(args.id);
    await syncCoursePeopleDirectory(
      ctx,
      classData,
      undefined,
      classData.enrollmentsMigratedAt
        ? enrollments.map((row) => row.studentId)
        : (classData.students ?? []),
    );
    await ctx.scheduler.runAfter(
      0,
      internal.courseGradebookPublications.removeCutStatesByClass,
      { classId: args.id },
    );
    await ctx.scheduler.runAfter(0, internal.courseChatMessages.removeByClass, {
      classId: args.id,
    });
    await ctx.scheduler.runAfter(0, internal.courseNotebook.removeByClass, {
      classId: args.id,
    });
    await ctx.scheduler.runAfter(0, internal.courseTasks.removeByClass, {
      classId: args.id,
    });
    await ctx.scheduler.runAfter(
      0,
      internal.courseGradebookColumns.removeByClass,
      { classId: args.id },
    );
    await ctx.scheduler.runAfter(
      0,
      internal.courseChatNotifications.removeByClass,
      {
        classId: args.id,
      },
    );
    return { deleted: true } as const;
  },
});

/**
 * Get classes I can schedule for (with curriculum details for lesson selection)
 */
export const getSchedulableClasses = query({
  args: {},
  returns: v.array(
    v.object({
      _id: v.id("classes"),
      name: v.string(),
      curriculumId: v.id("curriculums"),
      curriculumTitle: v.string(),
      curriculumColor: v.optional(v.string()),
      teacherId: v.optional(v.id("users")),
      timeZone: v.optional(v.string()),
      lessons: v.array(
        v.object({
          _id: v.id("lessons"),
          title: v.string(),
          order: v.number(),
        }),
      ),
    }),
  ),
  handler: async (ctx) => {
    const user = await getCurrentUserFromAuth(ctx);
    if (!user) return [];

    const isSuperAdmin = await hasSystemRole(ctx, user._id, ["superadmin"]);

    let classes;
    if (isSuperAdmin) {
      classes = await ctx.db
        .query("classes")
        .withIndex("by_active", (q) => q.eq("isActive", true))
        .collect();
    } else {
      const assignments = await ctx.db
        .query("roleAssignments")
        .withIndex("by_user", (q) => q.eq("userId", user._id))
        .collect();
      const managedSchoolIds = assignments
        .flatMap((assignment) =>
          assignment.role === "admin" &&
          assignment.orgType === "school" &&
          assignment.orgId
            ? [ctx.db.normalizeId("schools", assignment.orgId)]
            : [],
        )
        .filter((id): id is Id<"schools"> => id !== null);
      const principalCampusIds = assignments
        .flatMap((assignment) =>
          assignment.role === "principal" &&
          assignment.orgType === "campus" &&
          assignment.orgId
            ? [ctx.db.normalizeId("campuses", assignment.orgId)]
            : [],
        )
        .filter((id): id is Id<"campuses"> => id !== null);
      const schoolCampuses = (
        await Promise.all(
          managedSchoolIds.map((schoolId) =>
            ctx.db
              .query("campuses")
              .withIndex("by_school", (q) => q.eq("schoolId", schoolId))
              .collect(),
          ),
        )
      ).flat();
      const campusIds = new Set([
        ...principalCampusIds,
        ...schoolCampuses.map((campus) => campus._id),
      ]);
      classes = (
        await Promise.all(
          [...campusIds].map((campusId) =>
            ctx.db
              .query("classes")
              .withIndex("by_campus", (q) =>
                q.eq("campusId", campusId).eq("isActive", true),
              )
              .collect(),
          ),
        )
      ).flat();
    }

    // Hydrate with curriculum and lessons
    const enriched = await Promise.all(
      classes.map(async (cls) => {
        const curriculum = await ctx.db.get(cls.curriculumId);
        const timeZone = await getClassTimeZone(ctx, cls);
        const lessons = await ctx.db
          .query("lessons")
          .withIndex("by_curriculum_active", (q) =>
            q.eq("curriculumId", cls.curriculumId).eq("isActive", true),
          )
          .collect();

        return {
          _id: cls._id,
          name: cls.name,
          curriculumId: cls.curriculumId,
          curriculumTitle: curriculum?.title || "Unknown",
          curriculumColor: curriculum?.color,
          teacherId: cls.teacherId,
          timeZone,
          lessons: lessons
            .sort((a, b) => a.order - b.order)
            .map((l) => ({
              _id: l._id,
              title: l.title,
              order: l.order,
            })),
        };
      }),
    );

    return enriched;
  },
});
