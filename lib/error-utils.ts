import { ConvexError } from "convex/values";

export interface TeacherScheduleConflictDetails {
  classId: string;
  className: string;
  gradeCode: string;
  conflictTime: string;
}

interface ConvexErrorData {
  code: string;
  className?: string;
  curriculumTitle?: string;
  conflictTime?: string;
  grades?: string;
  canShare?: boolean;
  conflicts?: TeacherScheduleConflictDetails[];
  invalidStudentIds?: string[];
}

export function parseConvexError(error: unknown): ConvexErrorData | null {
  // Check if it's a ConvexError
  if (error instanceof ConvexError) {
    const data = error.data;

    // If data is already an object with a code property, return it directly
    if (typeof data === "object" && data !== null && "code" in data) {
      return data as ConvexErrorData;
    }

    // If data is a string, check for known error codes
    if (typeof data === "string") {
      const knownCodes = [
        "GRADEBOOK_FINAL_CHANGED",
        "GRADEBOOK_PUBLICATION_NOT_FOUND",
        "GRADEBOOK_PUBLICATION_NOT_READY",
        "GRADEBOOK_PUBLICATION_IN_PROGRESS",
        "GRADEBOOK_PUBLICATION_CHANGED",
        "GRADEBOOK_PUBLICATION_EMPTY",
        "GRADEBOOK_COLUMN_NOT_FOUND",
        "GRADEBOOK_COLUMN_LOCKED",
        "GRADEBOOK_COLUMN_LIMIT",
        "GRADEBOOK_CATEGORY_CHANGED",
        "GRADING_CATEGORY_CHANGED",
        "GRADEBOOK_CHANGED",
        "INVALID_GRADEBOOK_TITLE",
        "INVALID_GRADEBOOK_REQUEST",
        "GRADING_CATEGORY_IN_USE",
        "INVALID_TASK_GRADE",
        "TASK_GRADING_CHANGED",
        "ACADEMIC_PERIOD_GROUPS_CHANGED",
        "TASK_PERIOD_GROUP_REQUIRED",
        "INVALID_TASK_PERIOD_GROUP",
        "CUT_HAS_FINAL_GRADE",
        "COURSE_CLOSED",
        "CLASS_NOT_FOUND",
        "TASK_HAS_GRADES",
        "COURSE_HAS_GRADES",
        "GRADING_WEIGHTS_CHANGED",
        "INVALID_GRADING_WEIGHTS_VERSION",
        "INVALID_GRADING_WEIGHTS",
        "PERMISSION_DENIED",
        "SESSION_VIDEO_STORAGE_NOT_CONFIGURED",
        "SESSION_VIDEO_UPLOAD_EXPIRED",
        "SESSION_VIDEO_UNAVAILABLE",
        "SESSION_VIDEO_CONFLICT",
        "INVALID_SESSION_VIDEO",
        "INVALID_TAUGHT_LESSON_SELECTION",
        "INVALID_STUDENT",
        "INVALID_STUDENTS",
        "INVALID_GRADE",
        "STUDENT_ALREADY_ENROLLED",
        "CURRICULUM_CODE_IN_USE",
        "CURRICULUM_LINKED_TO_ABEKA",
        "ABEKA_CURRICULUM_MIGRATION_IN_PROGRESS",
        "INVALID_CURRICULUM_TITLE",
        "COURSE_CLASS_OVERLAP",
        "INVALID_WEEKLY_SCHEDULE",
        "PRERECORDED_VIDEO_SCHEDULE_CONFLICT",
        "CANCELLATION_REASON_REQUIRED",
        "SCHEDULE_CANNOT_BE_CANCELLED",
        "SCHEDULE_IS_NOT_RECURRING",
        "CALENDAR_CLOSURE_TOO_LARGE",
        "INVALID_PARTIAL_SELECTION",
        "NO_CLASSES_TO_CANCEL",
        "INVALID_DATE_RANGE",
        "INVALID_QUIZ_ACCESS_DATES",
        "TIME_ZONE_REQUIRED",
        "CHAT_MUTED",
        "CHAT_ARCHIVED",
        "CHAT_ATTACHMENTS_DISABLED",
        "INVALID_CHAT_ATTACHMENTS",
        "INVALID_CHAT_FILE",
      ];
      const code = knownCodes.find((knownCode) => data.includes(knownCode));
      if (code) return { code };
      if (data.includes("same curriculum")) {
        return { code: "CURRICULUM_CONFLICT" };
      }
    }
  }

  return null;
}

/**
 * Format a timestamp to local time string
 * @param timestamp - Unix timestamp in milliseconds
 * @param locale - User's locale (e.g., 'en-US', 'es-CO', 'pt-BR')
 * @returns Formatted date-time string in user's local timezone
 */
export function formatLocalDateTime(
  timestamp: number,
  locale: string = "en-US",
): string {
  const date = new Date(timestamp);

  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
    // This will use the user's browser timezone automatically
  }).format(date);
}

export function getErrorMessage(
  error: ConvexErrorData,
  t: (key: string, values?: Record<string, string>) => string,
  locale?: string,
): string {
  switch (error.code) {
    case "GRADEBOOK_FINAL_CHANGED":
      return t("gradebook.publication.finalChanged");
    case "GRADEBOOK_PUBLICATION_IN_PROGRESS":
      return t("gradebook.publication.otherActive");
    case "GRADEBOOK_PUBLICATION_EMPTY":
      return t("gradebook.noActivities");
    case "GRADEBOOK_PUBLICATION_NOT_FOUND":
    case "GRADEBOOK_PUBLICATION_NOT_READY":
    case "GRADEBOOK_PUBLICATION_CHANGED":
      return t("gradebook.publication.changed");
    case "GRADING_CATEGORY_IN_USE":
      return t("gradebook.manual.categoryInUse");
    case "GRADEBOOK_COLUMN_LOCKED":
      return t("gradebook.manual.locked");
    case "GRADEBOOK_COLUMN_LIMIT":
      return t("gradebook.tooManyActivities", { max: "100" });
    case "GRADING_CATEGORY_CHANGED":
      return t("grading.weights.categoryChanged");
    case "GRADEBOOK_CATEGORY_CHANGED":
    case "TASK_GRADING_CHANGED":
    case "ACADEMIC_PERIOD_GROUPS_CHANGED":
    case "TASK_PERIOD_GROUP_REQUIRED":
    case "INVALID_TASK_PERIOD_GROUP":
      return t("gradebook.manual.configurationChanged");
    case "CUT_HAS_FINAL_GRADE":
      return t("grading.periodGroup.finalGrade");
    case "GRADEBOOK_CHANGED":
      return t("gradebook.manual.changed");
    case "GRADEBOOK_COLUMN_NOT_FOUND":
      return t("gradebook.manual.notFound");
    case "INVALID_TASK_GRADE":
      return t("gradebook.manual.invalidGrade");
    case "INVALID_GRADEBOOK_TITLE":
      return t("gradebook.manual.invalidName");
    case "INVALID_GRADEBOOK_REQUEST":
    case "COURSE_CLOSED":
      return t("gradebook.manual.saveError");
    case "GRADING_WEIGHTS_CHANGED":
    case "INVALID_GRADING_WEIGHTS_VERSION":
      return t("grading.weights.stale");
    case "INVALID_GRADING_WEIGHTS":
      return t("grading.weights.validation");
    case "TASK_HAS_GRADES":
    case "COURSE_HAS_GRADES":
      return t("errors.hasGrades");
    case "SESSION_VIDEO_STORAGE_NOT_CONFIGURED":
      return t("sessionVideo.storageNotConfigured");
    case "SESSION_VIDEO_UPLOAD_EXPIRED":
      return t("sessionVideo.expired");
    case "SESSION_VIDEO_UNAVAILABLE":
      return t("sessionVideo.unavailable");
    case "SESSION_VIDEO_CONFLICT":
      return t("sessionVideo.conflict");
    case "INVALID_SESSION_VIDEO":
      return t("sessionVideo.invalidFile");
    case "INVALID_TAUGHT_LESSON_SELECTION":
      return t("sessionVideo.invalidLessons");
    case "CURRICULUM_CONFLICT":
      return t("errors.curriculumConflict", {
        className: error.className || "",
        curriculumTitle: error.curriculumTitle || "",
      });
    case "CLASS_SCHEDULE_CONFLICT":
      return t("errors.classScheduleConflict", {
        className: error.className || "",
        conflictTime: error.conflictTime
          ? formatLocalDateTime(Number(error.conflictTime), locale)
          : "",
      });
    case "TEACHER_SCHEDULE_CONFLICT":
      return t("errors.teacherScheduleConflict", {
        className: error.className || "",
        conflictTime: error.conflictTime
          ? formatLocalDateTime(Number(error.conflictTime), locale)
          : "",
      });
    case "COURSE_CLASS_OVERLAP":
      return t("class.classTimeOverlap");
    case "INVALID_WEEKLY_SCHEDULE":
      return t("class.invalidScheduleTime");
    case "PRERECORDED_VIDEO_SCHEDULE_CONFLICT":
      return t("class.prerecordedVideoScheduleConflict");
    case "CLASS_NOT_FOUND":
      return t("errors.classNotFound");
    case "PERMISSION_DENIED":
      return t("errors.permissionDenied");
    case "INVALID_STUDENT":
      return t("errors.invalidStudent");
    case "INVALID_STUDENTS":
      return t("errors.invalidStudents");
    case "STUDENT_ALREADY_ENROLLED":
      return t("errors.studentAlreadyEnrolled");
    case "INVALID_GRADE":
      return t("errors.invalidGrade", {
        grades: error.grades || "Unknown",
      });
    case "CURRICULUM_CODE_IN_USE":
      return t("errors.curriculumCodeInUse");
    case "CURRICULUM_LINKED_TO_ABEKA":
      return t("errors.curriculumLinkedToAbeka");
    case "ABEKA_CURRICULUM_MIGRATION_IN_PROGRESS":
      return t("errors.abekaCurriculumMigrationInProgress");
    case "INVALID_CURRICULUM_TITLE":
      return t("errors.invalidCurriculumTitle");
    case "CANCELLATION_REASON_REQUIRED":
      return t("schedule.cancellationReasonRequired");
    case "SCHEDULE_CANNOT_BE_CANCELLED":
      return t("schedule.cannotCancelClass");
    case "SCHEDULE_IS_NOT_RECURRING":
      return t("schedule.cannotCancelSeries");
    case "CALENDAR_CLOSURE_TOO_LARGE":
      return t("errors.calendarClosureTooLarge");
    case "INVALID_PARTIAL_SELECTION":
      return t("errors.invalidPartialSelection");
    case "NO_CLASSES_TO_CANCEL":
      return t("errors.noClassesToCancel");
    case "INVALID_DATE_RANGE":
      return t("errors.invalidDateRange");
    case "TIME_ZONE_REQUIRED":
      return t("errors.timeZoneRequired");
    default:
      return t("errors.operationFailed");
  }
}
