/**
 * FlexiDual - Schema
 * Focus: Core scheduling system with LiveKit classroom integration
 *
 * Core Flow:
 * 1. Admin creates Curriculums (templates)
 * 2. Admin creates Lessons (content units)
 * 3. Admin creates Classes (groups of students + teacher + curriculum)
 * 4. Admin schedules Lessons for specific Classes on specific dates
 * 5. Students/Teachers join via LiveKit when session is active
 */

import { defineSchema, defineTable } from "convex/server";
import { gradebookColumnFields } from "./model/gradebookColumns";
import {
  gradebookFinalFields,
  gradebookFinalResultFields,
} from "./model/gradebookFinalFields";
import { gradeReportFields } from "./model/gradeReportFields";
import {
  gradebookPublicationFields,
  gradebookPublicationResultFields,
} from "./model/gradebookPublicationFields";
import { liveRoomActivationFields } from "./model/liveActivation";
import {
  abekaConnectionFields,
  abekaCourseFields,
  abekaProgressFields,
  abekaProgressPoint,
  abekaRunFields,
  abekaStudentFields,
  encryptedSession,
} from "./model/abekaValidators";
import { v } from "convex/values";
import { curriculumIconValidator } from "./model/curriculumIcons";
import { liveAccessValidator } from "./model/liveAccess";
import { courseGradeAssignmentValidator } from "./model/courseAssignments";
import { courseWeeklySlotValidator } from "./model/courseSchedule";
import {
  sessionClosureStatusValidator,
  sessionLeaderRoleValidator,
  sessionLeadershipEventTypeValidator,
} from "./model/sessionLeadership";
import { studentAttendanceStatusValidator } from "./model/studentAttendance";
import { peopleDirectoryValidator } from "./model/peopleDirectoryFields";
import { classSessionVideoFields } from "./model/classSessionVideoFields";
import { chatTargetFields } from "./model/chatTarget";
import { abekaProgressSummaryFields } from "./model/abekaProgressSummary";
import {
  gradeResultValidator,
  gradeHistoryValidator,
  manualGradeResultValidator,
  gradingConfigurationValidator,
  gradingPolicyValidator,
} from "./model/grading";
import {
  courseTaskKindValidator,
  courseQuizConfigurationValidator,
  courseQuizAttemptValidator,
  courseQuizAccessValidator,
  courseQuizQuestionValidator,
  courseQuizAnswerValidator,
} from "./model/courseQuizValidators";
import {
  gradingCategoryValidator,
  gradingWeightsFields,
} from "./model/gradingWeights";
import {
  academicPeriodGroupsFields,
  taskAcademicPeriodGroupFields,
} from "./model/academicPeriodGroups";

export const surveyCampaignValidator = v.object({
  surveyId: v.string(),
  projectToken: v.string(),
  enabled: v.boolean(),
  remoteActive: v.boolean(),
  origin: v.string(),
});

export const courseSessionWeekCounts = {
  scheduled: v.number(),
  completed: v.number(),
  cancelled: v.number(),
  noStart: v.number(),
  other: v.number(),
};
export const courseSessionWeekAttendance = {
  present: v.number(),
  partial: v.number(),
  absent: v.number(),
  excused: v.number(),
};

export default defineSchema({
  courseSessionWeeks: defineTable({
    academicPeriodId: v.id("academicPeriods"),
    classId: v.id("classes"),
    campusId: v.optional(v.id("campuses")),
    weekStart: v.string(),
    ...courseSessionWeekCounts,
    attendance: v.optional(v.object(courseSessionWeekAttendance)),
  })
    .index("by_academicPeriodId_and_weekStart", [
      "academicPeriodId",
      "weekStart",
    ])
    .index("by_academicPeriodId_and_campusId_and_weekStart", [
      "academicPeriodId",
      "campusId",
      "weekStart",
    ])
    .index("by_academicPeriodId_and_classId_and_weekStart", [
      "academicPeriodId",
      "classId",
      "weekStart",
    ]),
  courseSessionWeekRefreshes: defineTable({
    academicPeriodId: v.id("academicPeriods"),
    weekStart: v.string(),
    timeZone: v.string(),
    refreshedAt: v.number(),
    // Older session-only snapshots do not attest to a zero attendance count.
    attendanceReady: v.optional(v.literal(true)),
  }).index("by_academicPeriodId_and_weekStart", [
    "academicPeriodId",
    "weekStart",
  ]),
  courseSessionWeekPending: defineTable({
    academicPeriodId: v.id("academicPeriods"),
    weekStart: v.string(),
    availableAt: v.number(),
  })
    .index("by_academicPeriodId_and_weekStart", [
      "academicPeriodId",
      "weekStart",
    ])
    .index("by_availableAt", ["availableAt"]),
  // Readers use canonical data until the explicit, resumable backfill completes.
  dashboardSummaryState: defineTable({
    key: v.literal("v1"),
    ready: v.boolean(),
    phase: v.number(),
    cursor: v.union(v.string(), v.null()),
  }).index("by_key", ["key"]),
  // Operational cursor changes must not invalidate readers of the ready flag.
  dashboardSummaryBackfill: defineTable({
    key: v.literal("v1"),
    phase: v.number(),
    cursor: v.union(v.string(), v.null()),
  }).index("by_key", ["key"]),
  // Only provider backoff metadata. Existing connections and reports are unchanged.
  abekaProviderBackoff: defineTable({ until: v.number() }),
  abekaCourses: defineTable(abekaCourseFields).index(
    "by_connectionId_and_subjectId",
    ["connectionId", "subjectId"],
  ),
  abekaCourseLinks: defineTable({
    connectionId: v.id("abekaConnections"),
    courseId: v.id("abekaCourses"),
    classId: v.id("classes"),
  })
    .index("by_connectionId_and_classId", ["connectionId", "classId"])
    .index("by_courseId_and_classId", ["courseId", "classId"]),
  abekaCurriculumLinks: defineTable({
    connectionId: v.id("abekaConnections"),
    courseId: v.id("abekaCourses"),
    curriculumId: v.id("curriculums"),
  })
    .index("by_connectionId_and_curriculumId", ["connectionId", "curriculumId"])
    .index("by_courseId_and_curriculumId", ["courseId", "curriculumId"])
    .index("by_curriculumId", ["curriculumId"]),
  abekaConnections: defineTable(abekaConnectionFields)
    .index("by_school", ["schoolId"])
    .index("by_next_sync", ["nextSyncAt"]),
  abekaSecrets: defineTable({
    connectionId: v.id("abekaConnections"),
    encrypted: v.optional(encryptedSession),
    credentials: v.optional(encryptedSession),
  }).index("by_connection", ["connectionId"]),
  abekaStudents: defineTable(abekaStudentFields)
    .index("by_connection_login", ["connectionId", "loginId"])
    .index("by_connection_user", ["connectionId", "userId"]),
  abekaSyncRuns: defineTable(abekaRunFields).index("by_connection", [
    "connectionId",
  ]),
  abekaProgress: defineTable(abekaProgressFields).index("by_student_subject", [
    "studentId",
    "subjectId",
  ]),
  // Dashboard-sized snapshots; full lessons remain in abekaProgress for details.
  abekaProgressSummaries: defineTable(abekaProgressSummaryFields).index(
    "by_studentId_and_subjectId",
    ["studentId", "subjectId"],
  ),
  abekaProgressHistory: defineTable({
    reportId: v.id("abekaProgress"),
    ...abekaProgressPoint.fields,
  }).index("by_reportId_and_date", ["reportId", "date"]),
  /**
   * USERS
   * All system users (students, teachers, tutors, admins)
   */
  users: defineTable({
    // Auth
    clerkId: v.string(),
    email: v.optional(v.string()),
    username: v.optional(v.string()),
    // Legacy only. Remove after clearLegacyExternalPasswords has run in every deployment.
    externalPassword: v.optional(v.string()),

    // Profile
    firstName: v.string(),
    lastName: v.string(),
    fullName: v.string(),
    imageUrl: v.optional(v.string()),
    avatarStorageId: v.optional(v.id("_storage")),

    // Status
    isActive: v.boolean(),

    // Timestamps
    createdAt: v.number(),
    lastLoginAt: v.optional(v.number()),

    grade: v.optional(v.string()),
    school: v.optional(v.string()),
  })
    .index("by_clerk_id", ["clerkId"])
    .index("by_email", ["email"])
    .index("by_grade", ["grade"]),

  /**
   * CURRICULUMS
   * The template/blueprint (e.g., "5th Grade Math", "Biology 101")
   */
  curriculums: defineTable({
    title: v.string(),
    description: v.optional(v.string()),
    code: v.optional(v.string()), // e.g., "MATH-05"

    // Visual identity
    color: v.optional(v.string()), // For UI color coding
    iconKey: v.optional(curriculumIconValidator),

    // Status
    isActive: v.boolean(),

    // Timestamps
    createdAt: v.number(),
    createdBy: v.id("users"),

    gradeCodes: v.optional(v.array(v.string())), // e.g. ["04", "05"]

    schoolId: v.optional(v.id("schools")),
  })
    .index("by_active", ["isActive"])
    .index("by_code", ["code"])
    .index("by_school_code", ["schoolId", "code"])
    .index("by_school", ["schoolId", "isActive"]),

  /**
   * LESSONS
   * Content units that belong to a curriculum (the "what to teach")
   */
  lessons: defineTable({
    curriculumId: v.id("curriculums"),

    // Content
    title: v.string(),
    description: v.optional(v.string()),
    content: v.optional(v.string()), // Full lesson content/materials

    // Organization
    order: v.number(), // 1, 2, 3... for sequential ordering

    // Resources
    resourceStorageIds: v.optional(v.array(v.id("_storage"))),

    // Status
    isActive: v.boolean(),

    // Timestamps
    createdAt: v.number(),
    createdBy: v.id("users"),
  })
    .index("by_curriculum", ["curriculumId", "order"])
    .index("by_curriculum_active", ["curriculumId", "isActive"]),

  // One small fact per taught class/lesson, regardless of repeat sessions or source.
  dashboardTaughtLessons: defineTable({
    classId: v.id("classes"),
    lessonId: v.id("lessons"),
    curriculumId: v.id("curriculums"),
    isActive: v.boolean(),
  })
    .index("by_classId_and_lessonId", ["classId", "lessonId"])
    .index("by_lessonId", ["lessonId"]),

  /**
   * CLASSES
   * An active group (Teacher + Students + Curriculum)
   * This is where scheduling happens
   */
  classes: defineTable({
    name: v.string(), // e.g., "Math 5th Grade - Fall 2024"
    description: v.optional(v.string()),
    curriculumId: v.id("curriculums"), // What curriculum are we following?

    // People
    teacherId: v.optional(v.id("users")), // Optional teacher as we are supporting ignitia and abeka virtual asynchronous classes
    // Cached from the course schedule; legacy rows are derived on read.
    classType: v.optional(
      v.union(v.literal("standard"), v.literal("ignitia"), v.literal("abeka")),
    ),
    tutorId: v.optional(v.id("users")), // Optional live tutor
    // Legacy during the classEnrollments backfill. Remove in the next schema cleanup.
    students: v.optional(v.array(v.id("users"))),
    enrollmentsMigratedAt: v.optional(v.number()),

    // Academic period
    academicPeriodId: v.optional(v.id("academicPeriods")),
    academicYear: v.optional(v.string()), // "2024-2025"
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

    // Status
    isActive: v.boolean(),

    // Timestamps
    createdAt: v.number(),
    createdBy: v.id("users"),

    // Denormalized tenant scope for indexed institution catalog queries.
    schoolId: v.optional(v.id("schools")),
    campusId: v.optional(v.id("campuses")),
  })
    .index("by_teacher", ["teacherId", "isActive"])
    .index("by_tutor", ["tutorId", "isActive"])
    .index("by_curriculum", ["curriculumId", "isActive"])
    .index("by_academic_period", ["academicPeriodId"])
    .index("by_grade", ["gradeCode"])
    .index("by_active", ["isActive"])
    .index("by_active_and_class_type", ["isActive", "classType"])
    .index("by_isActive_and_enrollmentsMigratedAt", [
      "isActive",
      "enrollmentsMigratedAt",
    ])
    .index("by_campusId_and_isActive_and_enrollmentsMigratedAt", [
      "campusId",
      "isActive",
      "enrollmentsMigratedAt",
    ])
    .index("by_school_and_active_and_class_type", [
      "schoolId",
      "isActive",
      "classType",
    ])
    .index("by_campus", ["campusId", "isActive"])
    .index("by_campus_period_grade", [
      "campusId",
      "academicPeriodId",
      "gradeCode",
      "isActive",
    ])
    .index("by_teacher_campus_active_period", [
      "teacherId",
      "campusId",
      "isActive",
      "academicPeriodId",
    ])
    .searchIndex("search_catalog_name", {
      searchField: "name",
      filterFields: ["schoolId", "isActive", "classType"],
    }),

  classGradeAssignments: defineTable({
    classId: v.id("classes"),
    campusId: v.id("campuses"),
    academicPeriodId: v.id("academicPeriods"),
    gradeCode: v.string(),
    teacherId: v.id("users"),
  })
    .index("by_classId_and_gradeCode", ["classId", "gradeCode"])
    .index("by_teacherId_and_classId", ["teacherId", "classId"])
    .index("by_teacherId_and_campusId_and_academicPeriodId", [
      "teacherId",
      "campusId",
      "academicPeriodId",
    ])
    .index("by_campusId_and_academicPeriodId_and_gradeCode", [
      "campusId",
      "academicPeriodId",
      "gradeCode",
    ]),

  courseScheduleShares: defineTable({
    classId: v.id("classes"),
    sharedClassId: v.id("classes"),
    schoolId: v.id("schools"),
    campusId: v.id("campuses"),
    academicPeriodId: v.id("academicPeriods"),
    teacherId: v.id("users"),
    createdAt: v.number(),
    createdBy: v.id("users"),
  })
    .index("by_class_and_shared_class", ["classId", "sharedClassId"])
    .index("by_shared_class_and_class", ["sharedClassId", "classId"]),

  classEnrollments: defineTable({
    classId: v.id("classes"),
    studentId: v.id("users"),
    enrolledAt: v.number(),
    enrolledBy: v.id("users"),
  })
    .index("by_class", ["classId", "studentId"])
    .index("by_student", ["studentId", "classId"]),

  courseTasks: defineTable({
    classId: v.id("classes"),
    createdBy: v.id("users"),
    kind: v.optional(courseTaskKindValidator),
    quiz: v.optional(courseQuizConfigurationValidator),
    isDraft: v.optional(v.boolean()),
    title: v.string(),
    description: v.optional(v.string()),
    grading: v.optional(gradingConfigurationValidator),
    gradingCategory: v.optional(gradingCategoryValidator),
    ...taskAcademicPeriodGroupFields,
    availableAt: v.optional(v.number()),
    availabilitySortAt: v.optional(v.number()),
    releasedAt: v.optional(v.number()),
    announcementMessageId: v.optional(
      v.union(v.id("courseChatMessages"), v.null()),
    ),
    dueAt: v.optional(v.number()),
    maxPublishedDueAt: v.optional(v.number()),
    allowLateSubmissions: v.boolean(),
    manuallyClosedAt: v.optional(v.number()),
    manuallyClosedBy: v.optional(v.id("users")),
    reminderScheduledId: v.optional(v.id("_scheduled_functions")),
    reminderGeneration: v.optional(v.number()),
    reminderPublishedGeneration: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_classId_and_group_and_grading", [
      "classId",
      "academicPeriodGroup.groupId",
      "isDraft",
      "grading.maxPoints",
    ])
    .index("by_academic_period_group", [
      "academicPeriodGroup.periodId",
      "academicPeriodGroup.groupId",
    ])
    .index("by_classId_and_releasedAt", ["classId", "releasedAt"])
    .index("by_gradingCategory_and_classId", ["gradingCategory", "classId"])
    .index("by_classId_and_isDraft_and_releasedAt", [
      "classId",
      "isDraft",
      "releasedAt",
    ])
    .index("by_classId_and_isDraft_and_availabilitySortAt", [
      "classId",
      "isDraft",
      "availabilitySortAt",
    ]),

  courseTaskRecipients: defineTable({
    taskId: v.id("courseTasks"),
    studentId: v.id("users"),
    classId: v.optional(v.id("classes")),
    releasedAt: v.optional(v.number()),
    assignedAt: v.number(),
    submittedAt: v.optional(v.number()),
    submittedLate: v.optional(v.boolean()),
    submissionRevision: v.number(),
    quizAttempt: v.optional(courseQuizAttemptValidator),
    quizAccess: v.optional(courseQuizAccessValidator),
    previousCorrection: v.optional(
      v.object({ revision: v.number(), submittedAt: v.number() }),
    ),
    feedback: v.optional(
      v.object({
        text: v.string(),
        authorId: v.id("users"),
        createdAt: v.number(),
        updatedAt: v.number(),
        forRevision: v.number(),
      }),
    ),
  })
    .index("by_taskId_and_studentId", ["taskId", "studentId"])
    .index("by_studentId_and_classId_and_quizAccess_state_and_submittedAt", [
      "studentId",
      "classId",
      "quizAccess.state",
      "submittedAt",
    ])
    .index("by_taskId_and_submittedAt", ["taskId", "submittedAt"])
    .index("by_studentId_and_taskId", ["studentId", "taskId"])
    .index("by_studentId_and_classId_and_releasedAt", [
      "studentId",
      "classId",
      "releasedAt",
    ])
    .index("by_studentId_and_classId_and_submittedAt_and_releasedAt", [
      "studentId",
      "classId",
      "submittedAt",
      "releasedAt",
    ]),

  courseQuizQuestions: defineTable(courseQuizQuestionValidator).index(
    "by_taskId_and_order",
    ["taskId", "order"],
  ),

  courseQuizImages: defineTable({
    classId: v.id("classes"),
    uploadedBy: v.id("users"),
    taskId: v.optional(v.id("courseTasks")),
    questionId: v.optional(v.id("courseQuizQuestions")),
    contentType: v.string(),
    size: v.number(),
    storageId: v.optional(v.id("_storage")),
    expiresAt: v.optional(v.number()),
  }),

  courseQuizAnswers: defineTable(courseQuizAnswerValidator).index(
    "by_taskId_and_recipientId_and_questionId",
    ["taskId", "recipientId", "questionId"],
  ),

  courseTaskFiles: defineTable({
    taskId: v.id("courseTasks"),
    recipientId: v.optional(v.id("courseTaskRecipients")),
    kind: v.union(v.literal("material"), v.literal("submission")),
    uploadedBy: v.id("users"),
    name: v.string(),
    contentType: v.string(),
    size: v.number(),
    storageId: v.optional(v.id("_storage")),
    state: v.union(
      v.literal("staged"),
      v.literal("active"),
      v.literal("archived"),
    ),
    expiresAt: v.optional(v.number()),
    correction: v.optional(
      v.object({
        fileId: v.id("courseTaskFiles"),
        version: v.id("_storage"),
        revision: v.number(),
        saveId: v.string(),
      }),
    ),
    lastCorrection: v.optional(
      v.object({
        authorId: v.id("users"),
        updatedAt: v.number(),
        saveId: v.string(),
      }),
    ),
  })
    .index("by_taskId_and_kind_and_state", ["taskId", "kind", "state"])
    .index("by_recipientId_and_state", ["recipientId", "state"]),

  courseGradebookColumns: defineTable(gradebookColumnFields)
    .index("by_classId_and_groupId", ["classId", "academicPeriodGroup.groupId"])
    .index("by_classId_and_category", ["classId", "category"])
    .index("by_schoolId_and_category_and_classId", [
      "schoolId",
      "category",
      "classId",
    ])
    .index("by_periodId_and_groupId", [
      "academicPeriodGroup.periodId",
      "academicPeriodGroup.groupId",
    ])
    .index("by_classId_and_operationId", ["classId", "operationId"]),

  courseGradebookGrades: defineTable({
    columnId: v.id("courseGradebookColumns"),
    classId: v.id("classes"),
    studentId: v.id("users"),
    points: v.optional(v.number()),
    comment: v.optional(v.string()),
    version: v.number(),
    operationId: v.string(),
    updatedBy: v.id("users"),
    updatedAt: v.number(),
  })
    .index("by_columnId_and_studentId", ["columnId", "studentId"])
    .index("by_classId", ["classId"]),

  courseGradebookCutStates: defineTable({
    classId: v.id("classes"),
    groupId: v.union(v.string(), v.null()),
    sourceRevision: v.number(),
    rosterRevision: v.optional(v.number()),
    publicationId: v.optional(v.id("courseGradebookPublications")),
    periodId: v.optional(v.id("academicPeriods")),
    publishedCreatedAt: v.optional(v.number()),
  }).index("by_classId_and_groupId", ["classId", "groupId"]),

  courseGradebookPublications: defineTable(gradebookPublicationFields)
    .index("by_classId_and_groupId", ["classId", "groupId"])
    .index("by_classId_and_groupId_and_status", [
      "classId",
      "groupId",
      "status",
    ])
    .index("by_classId_and_status", ["classId", "status"])
    .index("by_classId_and_operationId", ["classId", "operationId"])
    .index("by_periodId_and_status_and_groupId", [
      "periodId",
      "status",
      "groupId",
    ]),

  courseGradebookFinals: defineTable(gradebookFinalFields)
    .index("by_classId_and_status", ["classId", "status"])
    .index("by_classId", ["classId"]),
  courseGradebookFinalResults: defineTable(gradebookFinalResultFields).index(
    "by_finalId_and_studentId",
    ["finalId", "studentId"],
  ),

  studentGradeReports: defineTable(gradeReportFields).index(
    "by_studentId_and_periodId_and_groupId",
    ["studentId", "periodId", "groupId"],
  ),

  courseGradebookPublicationResults: defineTable(
    gradebookPublicationResultFields,
  ).index("by_publicationId_and_studentId", ["publicationId", "studentId"]),

  courseTaskGrades: defineTable({
    taskId: v.id("courseTasks"),
    classId: v.id("classes"),
    studentId: v.id("users"),
    recipientId: v.id("courseTaskRecipients"),
    version: v.number(),
    draft: v.optional(manualGradeResultValidator),
    published: v.optional(gradeResultValidator),
    lastOperationId: v.string(),
    lastOperationBy: v.union(v.id("users"), v.null()),
    lastOperationKind: v.union(v.literal("draft"), v.literal("publish")),
  })
    .index("by_taskId_and_studentId", ["taskId", "studentId"])
    .index("by_taskId_and_draft_updatedAt", ["taskId", "draft.updatedAt"])
    .index("by_classId", ["classId"]),

  courseTaskGradeHistory: defineTable(gradeHistoryValidator).index(
    "by_gradeId_and_version",
    ["gradeId", "version"],
  ),

  broadcasts: defineTable({
    name: v.string(),
    schoolId: v.id("schools"),
    campusId: v.optional(v.id("campuses")),
    mode: v.union(v.literal("private"), v.literal("school")),
    gradeCodes: v.array(v.string()),
    createdBy: v.id("users"),
    createdAt: v.number(),
    professorsMuted: v.boolean(),
    professorAttachmentsEnabled: v.boolean(),
    deletingAt: v.optional(v.number()),
    chatDisabled: v.optional(v.boolean()),
    chatArchivedAt: v.optional(v.number()),
    chatNotificationsClearedThrough: v.optional(v.number()),
    chatLastPinnedAt: v.optional(v.number()),
  })
    .index("by_schoolId", ["schoolId"])
    .index("by_campusId", ["campusId"])
    .searchIndex("search_name", {
      searchField: "name",
      filterFields: ["schoolId"],
    }),
  broadcastWriters: defineTable({
    broadcastId: v.id("broadcasts"),
    userId: v.id("users"),
    enabled: v.boolean(),
  }).index("by_broadcastId_and_userId", ["broadcastId", "userId"]),
  // Delivery identity must survive changes to a recipient's memberships.
  broadcastMessageDeliveries: defineTable({
    messageId: v.id("courseChatMessages"),
    userId: v.id("users"),
  }).index("by_messageId_and_userId", ["messageId", "userId"]),

  courseChatMessages: defineTable({
    ...chatTargetFields,
    scheduleId: v.optional(v.id("classSchedule")),
    authorId: v.optional(v.id("users")),
    body: v.string(),
    event: v.optional(
      v.object({
        kind: v.union(
          v.literal("course_task"),
          v.literal("course_task_reminder"),
        ),
        taskId: v.id("courseTasks"),
        title: v.string(),
        reminderDueAt: v.optional(v.number()),
        reminderGeneration: v.optional(v.number()),
      }),
    ),
    eventKey: v.optional(v.string()),
    linksEnabled: v.optional(v.boolean()),
    attachmentIds: v.optional(v.array(v.id("courseChatAttachments"))),
    pinnedAt: v.optional(v.number()),
  })
    .index("by_class", ["classId"])
    .index("by_broadcastId", ["broadcastId"])
    .index("by_broadcastId_and_pinnedAt", ["broadcastId", "pinnedAt"])
    .index("by_eventKey", ["eventKey"])
    .index("by_classId_and_scheduleId", ["classId", "scheduleId"])
    .index("by_classId_and_pinnedAt", ["classId", "pinnedAt"]),

  courseChatPinReads: defineTable({
    ...chatTargetFields,
    userId: v.id("users"),
    seenThrough: v.number(),
  })
    .index("by_classId_and_userId", ["classId", "userId"])
    .index("by_broadcastId_and_userId", ["broadcastId", "userId"]),

  courseChatAttachments: defineTable({
    ...chatTargetFields,
    uploadedBy: v.id("users"),
    name: v.string(),
    contentType: v.string(),
    size: v.number(),
    storageId: v.optional(v.id("_storage")),
    messageId: v.optional(v.id("courseChatMessages")),
    expiresAt: v.optional(v.number()),
  })
    .index("by_classId", ["classId"])
    .index("by_broadcastId", ["broadcastId"]),

  courseChatMutes: defineTable({
    ...chatTargetFields,
    userId: v.id("users"),
    mutedAt: v.number(),
    mutedBy: v.id("users"),
  })
    .index("by_class_and_user", ["classId", "userId"])
    .index("by_broadcastId_and_userId", ["broadcastId", "userId"]),

  events: defineTable({
    schoolId: v.id("schools"),
    campusId: v.optional(v.id("campuses")),
    gradeCodes: v.optional(v.array(v.string())),
    title: v.string(),
    description: v.optional(v.string()),
    responsibleId: v.id("users"),
    teacherIds: v.array(v.id("users")),
    timeZone: v.string(),
    weeklySlots: v.optional(
      v.array(
        v.object({
          dayOfWeek: v.number(),
          startMinutes: v.number(),
          durationMinutes: v.number(),
        }),
      ),
    ),
    recurrenceStartDate: v.optional(v.string()),
    recurrenceEndDate: v.optional(v.string()),
    createdAt: v.number(),
    createdBy: v.id("users"),
    chatStudentsMuted: v.optional(v.boolean()),
    chatStudentAttachmentsEnabled: v.optional(v.boolean()),
    chatDisabled: v.optional(v.boolean()),
    chatArchivedAt: v.optional(v.number()),
    chatLastPinnedAt: v.optional(v.number()),
    chatNotificationsClearedThrough: v.optional(v.number()),
    chatClearedThrough: v.optional(v.number()),
  })
    .index("by_schoolId_and_createdAt", ["schoolId", "createdAt"])
    .index("by_campusId_and_createdAt", ["campusId", "createdAt"])
    .searchIndex("search_title", {
      searchField: "title",
      filterFields: ["schoolId"],
    }),

  eventChatMessages: defineTable({
    eventId: v.id("events"),
    authorId: v.id("users"),
    body: v.string(),
    linksEnabled: v.optional(v.boolean()),
    attachmentIds: v.optional(v.array(v.id("eventChatAttachments"))),
    pinnedAt: v.optional(v.number()),
  })
    .index("by_eventId", ["eventId"])
    .index("by_eventId_and_pinnedAt", ["eventId", "pinnedAt"]),

  eventChatThreads: defineTable({
    eventId: v.id("events"),
    schoolId: v.id("schools"),
    campusId: v.optional(v.id("campuses")),
    lastMessageAt: v.number(),
  })
    .index("by_eventId", ["eventId"])
    .index("by_schoolId_and_lastMessageAt", ["schoolId", "lastMessageAt"]),

  eventChatAttachments: defineTable({
    eventId: v.id("events"),
    uploadedBy: v.id("users"),
    name: v.string(),
    contentType: v.string(),
    size: v.number(),
    storageId: v.optional(v.id("_storage")),
    messageId: v.optional(v.id("eventChatMessages")),
    expiresAt: v.optional(v.number()),
  }).index("by_eventId", ["eventId"]),

  eventChatMutes: defineTable({
    eventId: v.id("events"),
    userId: v.id("users"),
    mutedAt: v.number(),
    mutedBy: v.id("users"),
  }).index("by_eventId_and_userId", ["eventId", "userId"]),

  eventChatPinReads: defineTable({
    eventId: v.id("events"),
    userId: v.id("users"),
    seenThrough: v.number(),
  }).index("by_eventId_and_userId", ["eventId", "userId"]),

  eventOccurrences: defineTable({
    eventId: v.id("events"),
    schoolId: v.id("schools"),
    campusId: v.optional(v.id("campuses")),
    scheduledStart: v.number(),
    scheduledEnd: v.number(),
    status: v.union(
      v.literal("scheduled"),
      v.literal("active"),
      v.literal("completed"),
      v.literal("cancelled"),
    ),
    cancellationReason: v.optional(v.string()),
    roomName: v.string(),
    isLive: v.optional(v.boolean()),
    liveActivationId: v.optional(v.string()),
    liveActivationGeneration: v.optional(v.number()),
    liveRoomName: v.optional(v.string()),
    liveEndClaimId: v.optional(v.string()),
    liveCleanupRetrying: v.optional(v.boolean()),
    sessionLeaderId: v.optional(v.id("users")),
    sessionLeaderRole: v.optional(sessionLeaderRoleValidator),
    sessionLeaderSince: v.optional(v.number()),
    sessionStartedAt: v.optional(v.number()),
    sessionReopenedAt: v.optional(v.number()),
    sessionReopenUntil: v.optional(v.number()),
    sessionEndedBy: v.optional(v.id("users")),
    completedAt: v.optional(v.number()),
    sessionTransferToId: v.optional(v.id("users")),
    sessionTransferRequestedBy: v.optional(v.id("users")),
    sessionTransferRequestedAt: v.optional(v.number()),
    sessionTransferOutcomeSequence: v.optional(v.number()),
    sessionTransferOutcome: v.optional(
      v.object({
        requesterId: v.id("users"),
        responderId: v.id("users"),
        status: v.union(v.literal("accepted"), v.literal("rejected")),
        at: v.number(),
      }),
    ),
    liveLeaderAbsentSince: v.optional(v.number()),
    liveExtensionEndsAt: v.optional(v.number()),
    liveDecisionEndsAt: v.optional(v.number()),
    liveLastReconciledAt: v.optional(v.number()),
    recordingsCleanupStartedAt: v.optional(v.number()),
    recordingsCleanupFinishedAt: v.optional(v.number()),
    createdAt: v.number(),
    createdBy: v.id("users"),
  })
    .index("by_eventId_and_scheduledStart", ["eventId", "scheduledStart"])
    .index("by_room", ["roomName"])
    .index("by_live_room_name", ["liveRoomName"])
    .index("by_status_and_is_live", ["status", "isLive"])
    .index("by_eventId_and_status_and_scheduledStart", [
      "eventId",
      "status",
      "scheduledStart",
    ])
    .index("by_schoolId_and_scheduledStart", ["schoolId", "scheduledStart"])
    .index("by_schoolId_and_campusId_and_scheduledStart", [
      "schoolId",
      "campusId",
      "scheduledStart",
    ]),

  /**
   * CLASS_SCHEDULE
   * The bridge: "When does Class Y meet?" (lesson is now optional)
   * Supports recurring schedules
   */
  classSchedule: defineTable({
    classId: v.id("classes"),
    // Denormalized tenant scope for institution-bounded live discovery.
    // Optional while legacy schedules age out or are started and backfilled.
    schoolId: v.optional(v.id("schools")),
    // lessonId: v.optional(v.id("lessons")),
    lessonIds: v.optional(v.array(v.id("lessons"))),
    sessionType: v.optional(
      v.union(v.literal("live"), v.literal("ignitia"), v.literal("abeka")),
    ),

    // Basic info (for schedules without lessons)
    title: v.optional(v.string()), // Custom title if no lesson
    description: v.optional(v.string()), // Custom description

    // When?
    scheduledStart: v.number(),
    scheduledEnd: v.number(),

    // Recurrence support
    isRecurring: v.optional(v.boolean()),
    recurrenceRule: v.optional(v.string()), // RRULE format or simple pattern
    recurrenceParentId: v.optional(v.id("classSchedule")), // Links to parent if part of series

    // LiveKit Integration
    roomName: v.string(),
    isLive: v.optional(v.boolean()),
    liveAccess: v.optional(liveAccessValidator),

    // Status tracking
    status: v.union(
      v.literal("scheduled"),
      v.literal("active"),
      v.literal("completed"),
      v.literal("cancelled"),
    ),

    // Completion tracking
    completedAt: v.optional(v.number()),
    prerecordedVideoId: v.optional(v.id("classSessionVideos")),
    prerecordedVideoReleased: v.optional(v.boolean()),

    // Temporary responsibility for this occurrence only.
    sessionLeaderId: v.optional(v.id("users")),
    sessionLeaderRole: v.optional(sessionLeaderRoleValidator),
    sessionLeaderSince: v.optional(v.number()),
    sessionStartedBy: v.optional(v.id("users")),
    sessionStartedAt: v.optional(v.number()),
    sessionReopenedBy: v.optional(v.id("users")),
    sessionReopenedAt: v.optional(v.number()),
    sessionReopenUntil: v.optional(v.number()),
    sessionEndedBy: v.optional(v.id("users")),
    liveActivationId: v.optional(v.string()),
    liveRoomName: v.optional(v.string()),
    liveEndClaimId: v.optional(v.string()),
    liveCleanupRetrying: v.optional(v.boolean()),
    sessionClosureStatus: v.optional(sessionClosureStatusValidator),
    sessionClosedBy: v.optional(v.id("users")),
    sessionClosedAt: v.optional(v.number()),
    sessionTransferToId: v.optional(v.id("users")),
    sessionTransferRequestedBy: v.optional(v.id("users")),
    sessionTransferRequestedAt: v.optional(v.number()),

    // Cancellation tracking
    cancellationReason: v.optional(v.string()),
    cancelledAt: v.optional(v.number()),
    cancelledBy: v.optional(v.id("users")),
    cancellationScope: v.optional(
      v.union(v.literal("occurrence"), v.literal("series")),
    ),
    cancellationEffectiveAt: v.optional(v.number()),
    calendarClosureId: v.optional(v.id("calendarClosures")),

    // Live lifecycle state. These fields are managed by the room reconciler.
    liveLeaderAbsentSince: v.optional(v.number()),
    liveExtensionEndsAt: v.optional(v.number()),
    liveDecisionEndsAt: v.optional(v.number()),
    liveLastReconciledAt: v.optional(v.number()),

    // Timestamps
    createdAt: v.number(),
    createdBy: v.id("users"),
  })
    .index("by_class", ["classId", "scheduledStart"])
    .index("by_classId_and_prerecordedVideoReleased_and_scheduledStart", [
      "classId",
      "prerecordedVideoReleased",
      "scheduledStart",
    ])
    .index("by_scheduled_start", ["scheduledStart"])
    .index("by_class_and_session_type", ["classId", "sessionType"])
    .index("by_class_and_status_and_session_type_and_scheduled_start", [
      "classId",
      "status",
      "sessionType",
      "scheduledStart",
    ])
    .index("by_class_recurrence_parent", ["classId", "recurrenceParentId"])
    .index("by_room", ["roomName"])
    .index("by_live_room_name", ["liveRoomName"])
    .index("by_live_room_name_and_live_end_claim_id", [
      "liveRoomName",
      "liveEndClaimId",
    ])
    .index("by_status", ["status", "scheduledStart"])
    .index("by_school_and_status_and_scheduled_start", [
      "schoolId",
      "status",
      "scheduledStart",
    ])
    .index("by_status_and_is_live", ["status", "isLive"])
    .index("by_recurrence_parent", ["recurrenceParentId"]),

  // Transport lifecycles for class and event occurrences.
  liveRoomActivations: defineTable(liveRoomActivationFields)
    .index("by_activation_id", ["activationId"])
    .index("by_event_occurrence", ["eventOccurrenceId"])
    .index("by_status_and_next_cleanup_at", ["status", "nextCleanupAt"]),

  classSessionLeadershipEvents: defineTable({
    scheduleId: v.id("classSchedule"),
    eventType: sessionLeadershipEventTypeValidator,
    actorId: v.id("users"),
    leaderId: v.id("users"),
    leaderRole: sessionLeaderRoleValidator,
    previousLeaderId: v.optional(v.id("users")),
    transferRequestedBy: v.optional(v.id("users")),
    transferTargetId: v.optional(v.id("users")),
    createdAt: v.number(),
  }).index("by_schedule", ["scheduleId", "createdAt"]),

  classSessionReports: defineTable({
    scheduleId: v.id("classSchedule"),
    classId: v.optional(v.id("classes")),
    closedBy: v.id("users"),
    closedAt: v.number(),
    notes: v.optional(v.string()),
  })
    .index("by_schedule", ["scheduleId"])
    .index("by_class_and_closed_at", ["classId", "closedAt"]),

  classSessionReportLessons: defineTable({
    reportId: v.id("classSessionReports"),
    scheduleId: v.id("classSchedule"),
    classId: v.optional(v.id("classes")),
    lessonId: v.id("lessons"),
  })
    .index("by_report", ["reportId", "lessonId"])
    .index("by_schedule", ["scheduleId", "lessonId"])
    .index("by_class_and_lesson", ["classId", "lessonId"])
    .index("by_lesson", ["lessonId"]),

  // Domain events retained independently from per-recipient delivery state.
  classCancellationEvents: defineTable({
    classId: v.id("classes"),
    schoolId: v.optional(v.id("schools")),
    scheduleId: v.id("classSchedule"),
    affectedScheduleIds: v.array(v.id("classSchedule")),
    actorId: v.id("users"),
    scope: v.union(v.literal("occurrence"), v.literal("series")),
    source: v.union(
      v.literal("calendar"),
      v.literal("course_schedule"),
      v.literal("calendar_closure"),
    ),
    reason: v.string(),
    effectiveAt: v.number(),
    occurredAt: v.number(),
    calendarClosureId: v.optional(v.id("calendarClosures")),
  })
    .index("by_class_and_occurred_at", ["classId", "occurredAt"])
    .index("by_school_and_occurred_at", ["schoolId", "occurredAt"]),

  // Answers remain in PostHog. These tables only coordinate invitations/completion.
  surveyCampaigns: defineTable(surveyCampaignValidator).index("by_survey_id", [
    "surveyId",
  ]),

  surveyParticipation: defineTable({
    campaignId: v.id("surveyCampaigns"),
    userId: v.id("users"),
    organizationSlug: v.string(),
    notificationId: v.optional(v.id("systemNotifications")),
    remindersSent: v.number(),
    deliveryAllowed: v.optional(v.boolean()),
    nextReminderAt: v.optional(v.number()),
    completedAt: v.optional(v.number()),
  })
    .index("by_campaign_and_user", ["campaignId", "userId"])
    .index("by_campaign_and_next_reminder_at", [
      "campaignId",
      "nextReminderAt",
    ]),

  systemNotifications: defineTable({
    recipientId: v.id("users"),
    kind: v.union(
      v.literal("course_enrollment"),
      v.literal("course_assignment"),
      v.literal("class_starting_soon"),
      v.literal("class_cancelled"),
      v.literal("calendar_closure"),
      v.literal("recording_available"),
      v.literal("role_changed"),
      v.literal("organization_membership_changed"),
      v.literal("announcement"),
      v.literal("course_chat"),
      v.literal("event_chat"),
      v.literal("event_schedule"),
      v.literal("event_deleted"),
      v.literal("broadcast_chat"),
      v.literal("course_task"),
      v.literal("course_task_reminder"),
      v.literal("course_quiz_access"),
      v.literal("course_task_reviewed"),
      v.literal("survey_invitation"),
      v.literal("gradebook_published"),
      v.literal("gradebook_final_published"),
    ),
    action: v.optional(
      v.union(v.literal("added"), v.literal("removed"), v.literal("changed")),
    ),
    actorId: v.optional(v.id("users")),
    schoolId: v.optional(v.id("schools")),
    campusId: v.optional(v.id("campuses")),
    classId: v.optional(v.id("classes")),
    eventId: v.optional(v.id("events")),
    eventTitle: v.optional(v.string()),
    eventChatMessageId: v.optional(v.id("eventChatMessages")),
    broadcastId: v.optional(v.id("broadcasts")),
    taskId: v.optional(v.id("courseTasks")),
    messageId: v.optional(v.id("courseChatMessages")),
    taskTitle: v.optional(v.string()),
    taskReminderGeneration: v.optional(v.number()),
    scheduleId: v.optional(v.id("classSchedule")),
    recordingId: v.optional(v.id("recordings")),
    cancellationEventId: v.optional(v.id("classCancellationEvents")),
    calendarClosureId: v.optional(v.id("calendarClosures")),
    organizationSlug: v.optional(v.string()),
    roomName: v.optional(v.string()),
    className: v.optional(v.string()),
    schoolName: v.optional(v.string()),
    campusName: v.optional(v.string()),
    previousOrganizationName: v.optional(v.string()),
    role: v.optional(v.string()),
    previousRole: v.optional(v.string()),
    reason: v.optional(v.string()),
    scheduledStart: v.optional(v.number()),
    scheduledEnd: v.optional(v.number()),
    announcementTitle: v.optional(v.string()),
    announcementBody: v.optional(v.string()),
    announcementUrl: v.optional(v.string()),
    dedupeKey: v.string(),
    surveyId: v.optional(v.string()),
    gradebookPublicationId: v.optional(v.id("courseGradebookPublications")),
    gradebookFinalId: v.optional(v.id("courseGradebookFinals")),
    gradebookGroupName: v.optional(v.string()),
    gradebookGroupId: v.optional(v.string()),
    chatMessageCount: v.optional(v.number()),
    chatReadThrough: v.optional(v.number()),
    // Undefined denotes a pre-indexing row; badge readers retain a legacy lane.
    chatBadgeRelevant: v.optional(v.boolean()),
    createdAt: v.number(),
    readAt: v.optional(v.number()),
  })
    .index("by_recipient_and_created_at", ["recipientId", "createdAt"])
    .index("by_recipient_and_read_at_and_created_at", [
      "recipientId",
      "readAt",
      "createdAt",
    ])
    .index("by_recipientId_and_chatBadgeRelevant_and_readAt_and_createdAt", [
      "recipientId",
      "chatBadgeRelevant",
      "readAt",
      "createdAt",
    ])
    .index("by_dedupe_key", ["dedupeKey"])
    .index("by_taskId", ["taskId"])
    .index("by_broadcastId", ["broadcastId"])
    .index("by_recipientId_and_classId_and_readAt_and_createdAt", [
      "recipientId",
      "classId",
      "readAt",
      "createdAt",
    ])
    .index("by_recipient_and_kind_and_read_at", [
      "recipientId",
      "kind",
      "readAt",
    ])
    .index("by_class_and_kind", ["classId", "kind"])
    .index("by_event_and_kind", ["eventId", "kind"])
    .index("by_schedule_and_kind", ["scheduleId", "kind"]),

  calendarClosures: defineTable({
    schoolId: v.id("schools"),
    campusId: v.optional(v.id("campuses")),
    gradeCode: v.optional(v.string()),
    localDate: v.string(),
    timeZone: v.string(),
    startsAt: v.number(),
    endsAt: v.number(),
    isAllDay: v.boolean(),
    reason: v.string(),
    status: v.union(v.literal("processing"), v.literal("completed")),
    selectedCount: v.number(),
    cancelledCount: v.number(),
    skippedCount: v.number(),
    createdBy: v.id("users"),
    createdAt: v.number(),
    completedAt: v.optional(v.number()),
  })
    .index("by_school_and_starts_at", ["schoolId", "startsAt"])
    .index("by_campus_and_starts_at", ["campusId", "startsAt"]),

  calendarClosureOccurrences: defineTable({
    closureId: v.id("calendarClosures"),
    scheduleId: v.id("classSchedule"),
    overlapKind: v.union(v.literal("contained"), v.literal("partial")),
    status: v.union(
      v.literal("pending"),
      v.literal("cancelled"),
      v.literal("skipped"),
    ),
    createdAt: v.number(),
    processedAt: v.optional(v.number()),
  })
    .index("by_closure", ["closureId", "status"])
    .index("by_closure_and_schedule", ["closureId", "scheduleId"]),

  /**
   * CLASS_SESSIONS
   * Attendance tracking: Who joined when?
   * Used for the "Student Assistance" timer/percentage
   */
  class_sessions: defineTable({
    scheduleId: v.id("classSchedule"),
    studentId: v.id("users"),
    activationId: v.optional(v.string()),
    connectionId: v.optional(v.string()),

    // Timing
    joinedAt: v.number(),
    leftAt: v.optional(v.number()),
    durationSeconds: v.optional(v.number()),

    // LiveKit room context
    roomName: v.string(),

    // Date for easy querying
    sessionDate: v.string(), // YYYY-MM-DD
  })
    .index("by_schedule", ["scheduleId", "leftAt"])
    .index("by_student_date", ["studentId", "sessionDate"])
    .index("by_student_schedule", ["studentId", "scheduleId", "leftAt"]),

  studentAttendanceRecords: defineTable({
    scheduleId: v.id("classSchedule"),
    studentId: v.id("users"),
    status: studentAttendanceStatusValidator,
    excuseReason: v.optional(v.string()),
    confirmedBy: v.id("users"),
    confirmedAt: v.number(),
    lastUpdatedBy: v.id("users"),
    lastUpdatedAt: v.number(),
  })
    .index("by_schedule", ["scheduleId"])
    .index("by_schedule_and_student", ["scheduleId", "studentId"])
    .index("by_student", ["studentId"])
    .index("by_student_and_confirmed_at", ["studentId", "confirmedAt"])
    .index("by_student_and_status_and_confirmed_at", [
      "studentId",
      "status",
      "confirmedAt",
    ]),

  /**
   * STUDENT CLASS PREFERENCES
   * Personalized UI settings (like custom icons) for a student's enrolled classes.
   */
  studentClassPreferences: defineTable({
    studentId: v.id("users"),
    classId: v.id("classes"),
    icon: v.string(), // e.g., "calculator", "beaker", "book"
    updatedAt: v.number(),
  })
    .index("by_class", ["classId"])
    .index("by_student_class", ["studentId", "classId"]),

  /**
   * SCHOOLS (Top-Level Tenant)
   * The overarching educational institution or district.
   * Managed by: Admins (and Superadmins)
   */
  schools: defineTable({
    name: v.string(),
    slug: v.string(), // URL-safe identifier (e.g., "boston-public")
    logoStorageId: v.optional(v.id("_storage")),
    scheduleStartMinutes: v.optional(v.number()),
    scheduleEndMinutes: v.optional(v.number()),
    timeZone: v.optional(v.string()),
    gradingPolicy: v.optional(gradingPolicyValidator),
    ...gradingWeightsFields,

    isActive: v.boolean(),
    createdAt: v.number(),
    createdBy: v.id("users"),
  })
    .index("by_slug", ["slug"])
    .index("by_active", ["isActive"]),

  academicPeriods: defineTable({
    schoolId: v.id("schools"),
    name: v.string(),
    // Numbers are legacy values; new periods use civil YYYY-MM-DD strings.
    startDate: v.union(v.string(), v.number()),
    endDate: v.union(v.string(), v.number()),
    ...academicPeriodGroupsFields,
    createdAt: v.number(),
    createdBy: v.id("users"),
  }).index("by_school_and_start", ["schoolId", "startDate"]),

  institutionGrades: defineTable({
    schoolId: v.id("schools"),
    code: v.string(),
    name: v.string(),
    order: v.number(),
    createdAt: v.number(),
    createdBy: v.id("users"),
  })
    .index("by_school_and_order", ["schoolId", "order"])
    .index("by_school_and_code", ["schoolId", "code"]),

  /**
   * CAMPUSES (Second-Level Tenant)
   * Physical or logical branches of a school.
   * Managed by institution administrators; principals have read-only settings access.
   */
  campuses: defineTable({
    schoolId: v.id("schools"),
    name: v.string(),
    slug: v.string(), // e.g., "north-campus"
    code: v.optional(v.string()), // Internal reference code
    timeZone: v.optional(v.string()),

    address: v.optional(
      v.object({
        street: v.optional(v.string()),
        city: v.optional(v.string()),
        state: v.optional(v.string()),
        zipCode: v.optional(v.string()),
        country: v.optional(v.string()),
      }),
    ),

    isActive: v.boolean(),
    createdAt: v.number(),
    createdBy: v.id("users"),
  })
    .index("by_school", ["schoolId", "isActive"])
    .index("by_slug", ["slug"])
    .index("by_active", ["isActive"]),

  /**
   * ROLE ASSIGNMENTS (The Security Junction)
   * Decouples identity from access. Determines who can do what, and where.
   */
  peopleDirectoryState: defineTable({
    campusId: v.id("campuses"),
    teacherId: v.optional(v.id("users")),
    ready: v.boolean(),
    jobId: v.optional(v.id("_scheduled_functions")),
  }).index("by_campusId_and_teacherId", ["campusId", "teacherId"]),

  teacherStudentDirectory: defineTable({
    campusId: v.id("campuses"),
    teacherId: v.id("users"),
    studentId: v.id("users"),
    directory: peopleDirectoryValidator,
  })
    .index("by_studentId", ["studentId"])
    .index("by_campusId_and_teacherId_and_studentId", [
      "campusId",
      "teacherId",
      "studentId",
    ])
    .index("by_scope_name", ["campusId", "teacherId", "directory.name"])
    .index("by_scope_email", ["campusId", "teacherId", "directory.email"])
    .index("by_scope_grade", ["campusId", "teacherId", "directory.grade"])
    .index("by_scope_active", ["campusId", "teacherId", "directory.isActive"])
    .index("by_scope_grade_name", [
      "campusId",
      "teacherId",
      "directory.grade",
      "directory.name",
    ])
    .index("by_scope_active_name", [
      "campusId",
      "teacherId",
      "directory.isActive",
      "directory.name",
    ])
    .index("by_scope_grade_email", [
      "campusId",
      "teacherId",
      "directory.grade",
      "directory.email",
    ])
    .index("by_scope_grade_active", [
      "campusId",
      "teacherId",
      "directory.grade",
      "directory.isActive",
    ])
    .index("by_scope_active_email", [
      "campusId",
      "teacherId",
      "directory.isActive",
      "directory.email",
    ])
    .index("by_scope_active_grade", [
      "campusId",
      "teacherId",
      "directory.isActive",
      "directory.grade",
    ])
    .index("by_scope_grade_active_name", [
      "campusId",
      "teacherId",
      "directory.grade",
      "directory.isActive",
      "directory.name",
    ])
    .index("by_scope_grade_active_email", [
      "campusId",
      "teacherId",
      "directory.grade",
      "directory.isActive",
      "directory.email",
    ])
    .searchIndex("search_people", {
      searchField: "directory.search",
      filterFields: [
        "campusId",
        "teacherId",
        "directory.grade",
        "directory.isActive",
      ],
    }),

  roleAssignments: defineTable({
    userId: v.id("users"),

    // The Context
    orgId: v.optional(v.string()), // ID of the School or Campus (null if system-wide)
    orgType: v.union(
      v.literal("system"),
      v.literal("school"),
      v.literal("campus"),
    ),

    // The Permission
    role: v.union(
      v.literal("superadmin"), // System level
      v.literal("admin"), // School level
      v.literal("principal"), // Campus level
      v.literal("teacher"), // Campus level
      v.literal("tutor"), // Campus level
      v.literal("student"), // Campus level
    ),

    // Denormalized tenant scope. Optional until the membership backfill completes.
    schoolId: v.optional(v.id("schools")),
    // A student's grade belongs to this membership, not to their global identity.
    gradeCode: v.optional(v.string()),

    directory: v.optional(peopleDirectoryValidator),

    // Audit Trail
    assignedAt: v.number(),
    assignedBy: v.optional(v.id("users")), // Who granted this access
  })
    .index("by_user", ["userId"])
    .index("by_role", ["role", "schoolId"])
    .index("by_org", ["orgId", "orgType"])
    .index("by_org_role", ["orgId", "orgType", "role"])
    .index("by_orgId_and_orgType_and_role_and_gradeCode", [
      "orgId",
      "orgType",
      "role",
      "gradeCode",
    ])
    .index("by_user_org", ["userId", "orgId", "orgType"])
    .index("by_user_org_role", ["userId", "orgId", "orgType", "role"])
    .index("by_school_role_grade", ["schoolId", "role", "gradeCode"])
    .index("by_org_role_name", ["orgId", "orgType", "role", "directory.name"])
    .index("by_org_role_email", ["orgId", "orgType", "role", "directory.email"])
    .index("by_org_role_grade", ["orgId", "orgType", "role", "directory.grade"])
    .index("by_org_role_active", [
      "orgId",
      "orgType",
      "role",
      "directory.isActive",
    ])
    .index("by_org_role_grade_name", [
      "orgId",
      "orgType",
      "role",
      "directory.grade",
      "directory.name",
    ])
    .index("by_org_role_active_name", [
      "orgId",
      "orgType",
      "role",
      "directory.isActive",
      "directory.name",
    ])
    .searchIndex("search_people", {
      searchField: "directory.search",
      filterFields: [
        "orgId",
        "orgType",
        "role",
        "directory.grade",
        "directory.isActive",
      ],
    }),

  // Uploaded videos and their published lesson confirmations are independent of LiveKit.
  classSessionVideos: defineTable(classSessionVideoFields).index(
    "by_scheduleId_and_state",
    ["scheduleId", "state"],
  ),

  videoViewingProgress: defineTable({
    videoId: v.id("classSessionVideos"),
    studentId: v.id("users"),
    durationMs: v.number(),
    coverage: v.bytes(),
    watchedMs: v.number(),
    updatedAt: v.number(),
  }).index("by_videoId_and_studentId", ["videoId", "studentId"]),

  classPrerecordedLessonRecords: defineTable({
    classId: v.id("classes"),
    scheduleId: v.id("classSchedule"),
    lessonId: v.id("lessons"),
    taughtAt: v.number(),
  })
    .index("by_classId_and_lessonId", ["classId", "lessonId"])
    .index("by_scheduleId_and_lessonId", ["scheduleId", "lessonId"])
    .index("by_lessonId", ["lessonId"]),

  /** LiveKit egress recordings for class and event sessions, updated by its completion webhook. */
  recordings: defineTable({
    scheduleId: v.optional(v.id("classSchedule")),
    eventOccurrenceId: v.optional(v.id("eventOccurrences")),
    roomName: v.string(),
    activationId: v.optional(v.string()),
    recordingToken: v.optional(v.string()),
    egressId: v.string(),
    status: v.union(
      v.literal("starting"),
      v.literal("active"),
      v.literal("complete"),
      v.literal("failed"),
      v.literal("aborted"),
    ),
    fileKey: v.optional(v.string()), // S3/R2 object key (path)
    url: v.optional(v.string()), // Public playback URL
    durationMs: v.optional(v.number()),
    fileSize: v.optional(v.number()),
    error: v.optional(v.string()),
    errorCode: v.optional(v.number()),
    details: v.optional(v.string()),
    startedAt: v.number(),
    completedAt: v.optional(v.number()),
  })
    .index("by_schedule", ["scheduleId", "status"])
    .index("by_event_occurrence", ["eventOccurrenceId", "status"])
    .index("by_egress_id", ["egressId"])
    .index("by_room", ["roomName"])
    // The dashboard library walks recordings, not the far more numerous classes.
    .index("by_status_and_started_at", ["status", "startedAt"]),

  /**
   * WHITEBOARD SESSIONS
   * Live scene state for an active classroom whiteboard session.
   * Stable manifests and ID-hashed buckets deliver changed scene data only.
   * JSON fragments bound each document and support long freehand strokes.
   * whiteboardSessions retains legacy snapshots, image refs and recording tokens;
   * upgraded writers cannot overwrite buckets with a stale legacy snapshot.
   */
  whiteboardSceneManifests: defineTable({
    roomName: v.optional(v.string()),
    presentedPageId: v.optional(v.id("courseNotebookPages")),
    pageId: v.optional(v.id("courseNotebookPages")),
    // Adopted live pages keep the original device draft identity after session cleanup.
    sessionDraftKey: v.optional(v.string()),
    fromLegacy: v.boolean(),
    generation: v.number(),
    bucketIds: v.array(v.number()),
    legacyOrder: v.array(v.string()),
    recordingToken: v.optional(v.string()),
  })
    .index("by_roomName", ["roomName"])
    .index("by_pageId", ["pageId"]),

  courseNotebookPages: defineTable({
    classId: v.id("classes"),
    title: v.string(),
    createdBy: v.id("users"),
    // Hidden, not destroyed: pending drafts and undo in another editor can revive it.
    retiredAt: v.optional(v.number()),
    // Legacy previews remain readable until their first write to courseNotebookPreviews.
    previewStorageId: v.optional(v.id("_storage")),
    previewVersion: v.optional(v.number()),
    previewRevision: v.optional(v.string()),
    previewRequestedRevision: v.optional(v.string()),
  })
    .index("by_classId", ["classId"])
    .index("by_classId_and_retiredAt", ["classId", "retiredAt"])
    .searchIndex("search_title", {
      searchField: "title",
      filterFields: ["classId", "retiredAt"],
    }),

  courseNotebookPreviews: defineTable({
    pageId: v.id("courseNotebookPages"),
    previewStorageId: v.optional(v.id("_storage")),
    previewVersion: v.optional(v.number()),
    previewRevision: v.optional(v.string()),
    previewRequestedRevision: v.optional(v.string()),
  }).index("by_pageId", ["pageId"]),

  courseNotebookFiles: defineTable({
    pageId: v.id("courseNotebookPages"),
    fileId: v.string(),
    storageId: v.id("_storage"),
    mimeType: v.string(),
    created: v.number(),
  }).index("by_pageId_and_fileId", ["pageId", "fileId"]),

  whiteboardSceneBuckets: defineTable({
    manifestId: v.id("whiteboardSceneManifests"),
    bucketId: v.number(),
    partIndex: v.number(),
    // JSON avoids Convex's nested-array limit for long freehand strokes.
    // Endpoints bound the UTF-8 payload independently of the database limit.
    jsonPart: v.string(),
    // Only part zero carries the logical bucket's monotonic revision.
    revision: v.optional(v.number()),
    updatedAt: v.optional(v.number()),
  }).index("by_manifestId_and_bucketId_and_partIndex", [
    "manifestId",
    "bucketId",
    "partIndex",
  ]),

  // Bounded recent deltas. Canonical buckets remain authoritative for recovery.
  whiteboardSceneUpdates: defineTable({
    manifestId: v.id("whiteboardSceneManifests"),
    bucketId: v.number(),
    generation: v.number(),
    revision: v.number(),
    entries: v.array(
      v.object({ revision: v.number(), parts: v.array(v.string()) }),
    ),
  }).index("by_manifestId_and_bucketId", ["manifestId", "bucketId"]),

  // Small preview consistency metadata, independent of drawing-sized history.
  whiteboardScenePreviewSignatures: defineTable({
    manifestId: v.id("whiteboardSceneManifests"),
    bucketId: v.number(),
    generation: v.number(),
    signature: v.string(),
    hasContent: v.optional(v.boolean()),
  }).index("by_manifestId_and_bucketId", ["manifestId", "bucketId"]),

  whiteboardSessions: defineTable({
    roomName: v.string(),
    elements: v.array(v.any()), // ExcalidrawElements array
    recordingToken: v.optional(v.string()),
    fileRefs: v.optional(
      v.record(
        v.string(),
        v.object({
          url: v.string(),
          mimeType: v.string(),
          storageId: v.id("_storage"),
          created: v.number(),
        }),
      ),
    ),
    updatedAt: v.number(),
  }).index("by_roomName", ["roomName"]),
});
