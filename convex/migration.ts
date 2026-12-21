// convex/migration.ts
import { ConvexError, v, type Infer } from "convex/values";
import { internalAction, type MutationCtx } from "./_generated/server";
import { internalMutation } from "./functions";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { toCivilDate } from "../lib/time-zone";
import { DEFAULT_INSTITUTION_GRADES } from "../lib/grades";
import { deriveClassTypeFromSchedules } from "./model/classType";
import { syncPeopleDirectory } from "./model/peopleDirectory";
import { MAX_GRADEBOOK_ACTIVITIES } from "../lib/gradebook";
import { getCoursePeriodGroups } from "./model/academicPeriodGroups";
import { requireOpenCourse } from "./model/courseTaskAccess";
import { getGradebookEntries } from "./model/gradebookColumns";
import { activePublication, latestPublished } from "./model/gradebookCutState";
import {
  gradingCategoryValidator,
  setTaskCategory,
} from "./model/gradingWeights";
import { hasTaskGrades } from "./model/grading";
import { isValidPoints } from "../lib/grading";

const ACADEMIC_CLEANUP_CONFIRMATION =
  "DELETE_LEGACY_ACADEMIC_TEST_DATA" as const;
const ACADEMIC_CLEANUP_BATCH_SIZE = 50;
const academicCleanupStageValidator = v.union(
  v.literal("whiteboardSessions"),
  v.literal("recordings"),
  v.literal("class_sessions"),
  v.literal("studentAttendanceRecords"),
  v.literal("studentClassPreferences"),
  v.literal("classEnrollments"),
  v.literal("classSchedule"),
  v.literal("classes"),
);
type AcademicCleanupStage =
  | "whiteboardSessions"
  | "recordings"
  | "class_sessions"
  | "studentAttendanceRecords"
  | "studentClassPreferences"
  | "classEnrollments"
  | "classSchedule"
  | "classes";
const ACADEMIC_CLEANUP_STAGES: readonly AcademicCleanupStage[] = [
  "whiteboardSessions",
  "recordings",
  "class_sessions",
  "studentAttendanceRecords",
  "studentClassPreferences",
  "classEnrollments",
  "classSchedule",
  "classes",
];

async function getMigrationAuthor(ctx: MutationCtx) {
  const [superadmin, admin] = await Promise.all([
    ctx.db
      .query("roleAssignments")
      .withIndex("by_role", (q) => q.eq("role", "superadmin"))
      .first(),
    ctx.db
      .query("roleAssignments")
      .withIndex("by_role", (q) => q.eq("role", "admin"))
      .first(),
  ]);
  const user = await ctx.db.query("users").first();
  const createdBy = superadmin?.userId ?? admin?.userId ?? user?._id;
  if (!createdBy) throw new Error("No migration author is available");
  return createdBy;
}

export const importCurriculum = internalMutation({
  args: {
    title: v.string(),
    description: v.optional(v.string()),
    code: v.optional(v.string()),
    isActive: v.boolean(),
    createdAt: v.number(),
    schoolId: v.optional(v.id("schools")),
    gradeCodes: v.optional(v.array(v.string())),
  },
  returns: v.id("curriculums"),
  handler: async (ctx, args) => {
    const createdBy = await getMigrationAuthor(ctx);

    return await ctx.db.insert("curriculums", {
      title: args.title,
      description: args.description,
      code: args.code,
      color: "#3b82f6",
      isActive: args.isActive,
      createdAt: args.createdAt,
      createdBy,
      schoolId: args.schoolId,
      gradeCodes: args.gradeCodes,
    });
  },
});

export const importLessonsBatch = internalMutation({
  args: {
    curriculumId: v.id("curriculums"),
    lessons: v.array(
      v.object({
        title: v.string(),
        description: v.optional(v.string()),
        content: v.optional(v.string()),
        isActive: v.boolean(),
        createdAt: v.number(),
      }),
    ),
  },
  returns: v.object({ count: v.number() }),
  handler: async (ctx, args) => {
    const createdBy = await getMigrationAuthor(ctx);

    const existingLessons = await ctx.db
      .query("lessons")
      .withIndex("by_curriculum", (q) =>
        q.eq("curriculumId", args.curriculumId),
      )
      .collect();

    let currentOrder = existingLessons.reduce(
      (max, l) => Math.max(max, l.order),
      0,
    );

    for (const item of args.lessons) {
      currentOrder++;
      await ctx.db.insert("lessons", {
        curriculumId: args.curriculumId,
        title: item.title,
        description: item.description,
        content: item.content,
        order: currentOrder,
        isActive: item.isActive,
        createdAt: item.createdAt,
        createdBy: createdBy,
      });
    }

    return { count: args.lessons.length };
  },
});

export const migrateLessonIdToArray = internalMutation({
  args: {},
  returns: v.object({
    success: v.boolean(),
    migratedCount: v.number(),
    skippedCount: v.number(),
    totalProcessed: v.number(),
  }),
  handler: async (ctx) => {
    const schedules = await ctx.db.query("classSchedule").collect();
    let migratedCount = 0;
    let skippedCount = 0;

    for (const schedule of schedules) {
      const doc = schedule as typeof schedule & {
        lessonId?: Id<"lessons">;
      };
      if (doc.lessonIds !== undefined) {
        skippedCount++;
        continue;
      }
      if (doc.lessonId !== undefined) {
        await ctx.db.patch(schedule._id, { lessonIds: [doc.lessonId] });
        migratedCount++;
      } else {
        await ctx.db.patch(schedule._id, { lessonIds: [] });
        migratedCount++;
      }
    }
    return {
      success: true,
      migratedCount,
      skippedCount,
      totalProcessed: schedules.length,
    };
  },
});

export const clearLessonsFromRecurring = internalMutation({
  args: {},
  returns: v.object({ success: v.boolean(), clearedCount: v.number() }),
  handler: async (ctx) => {
    const schedules = (await ctx.db.query("classSchedule").collect()).filter(
      (schedule) => schedule.isRecurring,
    );
    let clearedCount = 0;
    for (const schedule of schedules) {
      if (schedule.lessonIds && schedule.lessonIds.length > 0) {
        await ctx.db.patch(schedule._id, { lessonIds: undefined });
        clearedCount++;
      }
    }
    return { success: true, clearedCount };
  },
});

export const migrateAcademicPeriodDates = internalMutation({
  args: { cursor: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const result = await ctx.db
      .query("academicPeriods")
      .paginate({ numItems: 100, cursor: args.cursor ?? null });

    for (const period of result.page) {
      if (typeof period.startDate === "number") {
        await ctx.db.patch(period._id, {
          startDate: toCivilDate(period.startDate),
          endDate: toCivilDate(period.endDate),
        });
      }
    }

    if (!result.isDone) {
      await ctx.scheduler.runAfter(
        0,
        internal.migration.migrateAcademicPeriodDates,
        { cursor: result.continueCursor },
      );
    }
    return null;
  },
});

const categoryCandidate = v.object({
  taskId: v.id("courseTasks"),
  updatedAt: v.number(),
  category: gradingCategoryValidator,
  hasGrades: v.boolean(),
});

// Preview one whole-period course. Apply only the reviewed rows, in one transaction.
export const backfillGradebookCategories = internalMutation({
  args: {
    classId: v.id("classes"),
    approved: v.optional(v.array(categoryCandidate)),
  },
  returns: v.array(categoryCandidate),
  handler: async (ctx, { classId, approved }) => {
    const course = await ctx.db.get("classes", classId);
    if (!course) throw new ConvexError("CLASS_NOT_FOUND");
    await requireOpenCourse(ctx, course, Date.now());
    if (await getCoursePeriodGroups(ctx, course))
      throw new ConvexError("INVALID_GRADEBOOK_REQUEST");
    if (await latestPublished(ctx, classId, null))
      throw new ConvexError("GRADEBOOK_CUT_PUBLISHED");
    if (await activePublication(ctx, classId))
      throw new ConvexError("GRADEBOOK_PUBLICATION_IN_PROGRESS");

    const { tasks } = await getGradebookEntries(ctx, classId, undefined);
    if (tasks.length > MAX_GRADEBOOK_ACTIVITIES)
      throw new ConvexError("GRADEBOOK_COLUMN_LIMIT");
    const selected = new Map(approved?.map((row) => [row.taskId, row]));
    const result: Infer<typeof categoryCandidate>[] = [];
    for (const task of tasks) {
      if (task.gradingCategory !== undefined || task.releasedAt === undefined)
        continue;
      const previous = selected.get(task._id);
      if (approved && !previous) continue;
      const hasGrades = await hasTaskGrades(ctx, task._id);
      const category = task.kind === "quiz" ? "quiz" : "assignment";
      if (previous) {
        if (
          previous.updatedAt !== task.updatedAt ||
          previous.category !== category ||
          previous.hasGrades !== hasGrades
        )
          throw new ConvexError("GRADING_CATEGORY_CHANGED");
        await setTaskCategory(ctx, course, task, category);
      }
      result.push({
        taskId: task._id,
        updatedAt: task.updatedAt,
        category,
        hasGrades,
      });
    }
    return result;
  },
});

const confirmedResult = v.object({ points: v.number(), updatedAt: v.number() });
const confirmedGrades = v.array(
  v.object({
    gradeId: v.id("courseTaskGrades"),
    version: v.number(),
    draft: v.optional(confirmedResult),
    published: v.optional(confirmedResult),
    // Versions of its publications recorded with the mark.
    history: v.array(v.number()),
  }),
);

function isAsReviewed(
  grade: Doc<"courseTaskGrades"> | null,
  reviewed: Infer<typeof confirmedGrades>[number],
): grade is Doc<"courseTaskGrades"> {
  const unchanged = (kind: "draft" | "published") =>
    grade?.[kind]?.points === reviewed[kind]?.points &&
    grade?.[kind]?.updatedAt === reviewed[kind]?.updatedAt;
  return (
    grade?.version === reviewed.version &&
    unchanged("draft") &&
    unchanged("published")
  );
}

function requireConfirmedGrades(grades: { gradeId: Id<"courseTaskGrades"> }[]) {
  if (
    grades.length > 100 ||
    new Set(grades.map((grade) => grade.gradeId)).size !== grades.length
  )
    throw new ConvexError("INVALID_GRADE_REQUEST");
}

// Assignment grades saved before grades were entered in activity points carry
// `institutionalScale`. For the grades listed, the institution confirmed that
// the number already is activity points: only that mark is removed. The
// number, its author and its dates stay as they are, and nothing is written
// unless every listed grade is still exactly as it was reviewed.
export const confirmActivityPointGrades = internalMutation({
  args: {
    dryRun: v.boolean(),
    grades: confirmedGrades,
  },
  returns: v.object({
    grades: v.number(),
    results: v.number(),
    history: v.number(),
    alreadyConfirmed: v.number(),
  }),
  handler: async (ctx, { dryRun, grades }) => {
    requireConfirmedGrades(grades);
    const done = { grades: 0, results: 0, history: 0, alreadyConfirmed: 0 };
    for (const reviewed of grades) {
      const grade = await ctx.db.get("courseTaskGrades", reviewed.gradeId);
      if (!isAsReviewed(grade, reviewed))
        throw new ConvexError("GRADE_CHANGED");
      const publications = await ctx.db
        .query("courseTaskGradeHistory")
        .withIndex("by_gradeId_and_version", (q) => q.eq("gradeId", grade._id))
        .take(200);
      const history = publications.filter((row) => row.institutionalScale);
      const results = [grade.draft, grade.published].filter(
        (result) => result?.institutionalScale,
      );
      if (!results.length && !history.length) {
        done.alreadyConfirmed++;
        continue;
      }
      if (
        publications.length === 200 ||
        history.map((row) => row.version).join() !==
          [...reviewed.history].sort((a, b) => a - b).join()
      )
        throw new ConvexError("GRADE_CHANGED");
      const task = await ctx.db.get("courseTasks", grade.taskId);
      if (
        !task?.grading ||
        task.kind === "quiz" ||
        // A number above the activity's maximum cannot be activity points.
        [...results, ...history].some(
          (result) =>
            !isValidPoints(
              result!.points,
              task.grading!.maxPoints,
              task.grading!.decimalPlaces,
            ),
        )
      )
        throw new ConvexError("INVALID_TASK_GRADE");
      // A published cut keeps its own copy of these grades.
      if (
        await latestPublished(
          ctx,
          task.classId,
          task.academicPeriodGroup?.groupId ?? null,
        )
      )
        throw new ConvexError("GRADEBOOK_CUT_PUBLISHED");
      if (await activePublication(ctx, task.classId))
        throw new ConvexError("GRADEBOOK_PUBLICATION_IN_PROGRESS");
      done.grades++;
      done.results += results.length;
      done.history += history.length;
      if (dryRun) continue;
      await ctx.db.patch("courseTaskGrades", grade._id, {
        draft: grade.draft && { ...grade.draft, institutionalScale: undefined },
        published: grade.published && {
          ...grade.published,
          institutionalScale: undefined,
        },
      });
      for (const row of history)
        await ctx.db.patch("courseTaskGradeHistory", row._id, {
          institutionalScale: undefined,
        });
    }
    return done;
  },
});

// Undoes confirmActivityPointGrades for the same list: the mark goes back on
// every grade that is still as it was confirmed. A grade its teacher edited
// since then is left alone and reported.
export const undoConfirmActivityPointGrades = internalMutation({
  args: { dryRun: v.boolean(), grades: confirmedGrades },
  returns: v.object({
    grades: v.number(),
    results: v.number(),
    history: v.number(),
    alreadyUndone: v.number(),
    editedSince: v.array(v.id("courseTaskGrades")),
  }),
  handler: async (ctx, { dryRun, grades }) => {
    requireConfirmedGrades(grades);
    const done = {
      grades: 0,
      results: 0,
      history: 0,
      alreadyUndone: 0,
      editedSince: [] as Id<"courseTaskGrades">[],
    };
    for (const reviewed of grades) {
      const grade = await ctx.db.get("courseTaskGrades", reviewed.gradeId);
      if (!isAsReviewed(grade, reviewed)) {
        done.editedSince.push(reviewed.gradeId);
        continue;
      }
      const history = (
        await ctx.db
          .query("courseTaskGradeHistory")
          .withIndex("by_gradeId_and_version", (q) =>
            q.eq("gradeId", grade._id),
          )
          .take(200)
      ).filter(
        (row) =>
          !row.institutionalScale && reviewed.history.includes(row.version),
      );
      const results = [grade.draft, grade.published].filter(
        (result) => result && !result.institutionalScale,
      );
      if (!results.length && !history.length) {
        done.alreadyUndone++;
        continue;
      }
      done.grades++;
      done.results += results.length;
      done.history += history.length;
      if (dryRun) continue;
      await ctx.db.patch("courseTaskGrades", grade._id, {
        draft: grade.draft && { ...grade.draft, institutionalScale: true },
        published: grade.published && {
          ...grade.published,
          institutionalScale: true,
        },
      });
      for (const row of history)
        await ctx.db.patch("courseTaskGradeHistory", row._id, {
          institutionalScale: true,
        });
    }
    return done;
  },
});

// Removes grade drafts saved by accident (a number nobody typed) that were
// never published. Nothing is removed unless every listed draft is still
// exactly as it was reviewed.
export const deleteAccidentalGradeDrafts = internalMutation({
  args: {
    dryRun: v.boolean(),
    grades: v.array(
      v.object({
        gradeId: v.id("courseTaskGrades"),
        version: v.number(),
        draft: confirmedResult,
      }),
    ),
  },
  returns: v.object({ deleted: v.number(), alreadyDeleted: v.number() }),
  handler: async (ctx, { dryRun, grades }) => {
    requireConfirmedGrades(grades);
    const done = { deleted: 0, alreadyDeleted: 0 };
    for (const reviewed of grades) {
      const grade = await ctx.db.get("courseTaskGrades", reviewed.gradeId);
      if (!grade) {
        done.alreadyDeleted++;
        continue;
      }
      const publication = await ctx.db
        .query("courseTaskGradeHistory")
        .withIndex("by_gradeId_and_version", (q) => q.eq("gradeId", grade._id))
        .first();
      // The list names no published result, so a published grade has changed.
      if (publication || !isAsReviewed(grade, { ...reviewed, history: [] }))
        throw new ConvexError("GRADE_CHANGED");
      const task = await ctx.db.get("courseTasks", grade.taskId);
      // A published cut keeps its own copy of these grades.
      if (
        task &&
        (await latestPublished(
          ctx,
          task.classId,
          task.academicPeriodGroup?.groupId ?? null,
        ))
      )
        throw new ConvexError("GRADEBOOK_CUT_PUBLISHED");
      if (await activePublication(ctx, grade.classId))
        throw new ConvexError("GRADEBOOK_PUBLICATION_IN_PROGRESS");
      done.deleted++;
      if (!dryRun) await ctx.db.delete("courseTaskGrades", grade._id);
    }
    return done;
  },
});

export const backfillCourseTaskAvailabilitySortAt = internalMutation({
  args: { cursor: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const result = await ctx.db
      .query("courseTasks")
      .paginate({ numItems: 100, cursor: args.cursor ?? null });

    for (const task of result.page) {
      if (task.isDraft || task.availabilitySortAt !== undefined) continue;
      await ctx.db.patch("courseTasks", task._id, {
        availabilitySortAt:
          task.releasedAt ?? task.availableAt ?? task._creationTime,
      });
    }

    if (!result.isDone) {
      await ctx.scheduler.runAfter(
        0,
        internal.migration.backfillCourseTaskAvailabilitySortAt,
        { cursor: result.continueCursor },
      );
    }
    return null;
  },
});

export const backfillCourseTaskRecipientOrdering = internalMutation({
  args: { cursor: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const result = await ctx.db
      .query("courseTaskRecipients")
      .paginate({ numItems: 100, cursor: args.cursor ?? null });

    for (const recipient of result.page) {
      if (recipient.classId !== undefined && recipient.releasedAt !== undefined)
        continue;
      const task = await ctx.db.get("courseTasks", recipient.taskId);
      if (!task || task.releasedAt === undefined) continue;
      await ctx.db.patch("courseTaskRecipients", recipient._id, {
        classId: task.classId,
        releasedAt: task.releasedAt,
      });
    }

    if (!result.isDone) {
      await ctx.scheduler.runAfter(
        0,
        internal.migration.backfillCourseTaskRecipientOrdering,
        { cursor: result.continueCursor },
      );
    }
    return null;
  },
});

export const initializeInstitutionGrades = internalMutation({
  args: { cursor: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const result = await ctx.db
      .query("schools")
      .paginate({ numItems: 25, cursor: args.cursor ?? null });

    for (const school of result.page) {
      const existing = await ctx.db
        .query("institutionGrades")
        .withIndex("by_school_and_order", (q) => q.eq("schoolId", school._id))
        .first();
      if (existing) continue;
      await Promise.all(
        DEFAULT_INSTITUTION_GRADES.map((grade, order) =>
          ctx.db.insert("institutionGrades", {
            schoolId: school._id,
            ...grade,
            order,
            createdAt: Date.now(),
            createdBy: school.createdBy,
          }),
        ),
      );
    }

    if (!result.isDone) {
      await ctx.scheduler.runAfter(
        0,
        internal.migration.initializeInstitutionGrades,
        { cursor: result.continueCursor },
      );
    }
    return null;
  },
});

export const backfillInstitutionMemberships = internalMutation({
  args: { cursor: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const result = await ctx.db
      .query("roleAssignments")
      .paginate({ numItems: 100, cursor: args.cursor ?? null });

    for (const assignment of result.page) {
      let schoolId: Id<"schools"> | undefined;
      let orgId = assignment.orgId;
      let orgType = assignment.orgType;
      if (assignment.orgType === "school" && assignment.orgId) {
        schoolId = ctx.db.normalizeId("schools", assignment.orgId) ?? undefined;
      } else if (assignment.orgType === "campus" && assignment.orgId) {
        const campusId = ctx.db.normalizeId("campuses", assignment.orgId);
        schoolId = campusId
          ? (await ctx.db.get(campusId))?.schoolId
          : undefined;
      }

      const requiresCampusScope =
        assignment.orgType === "school" &&
        (assignment.role === "principal" ||
          assignment.role === "teacher" ||
          assignment.role === "tutor" ||
          assignment.role === "student");
      if (requiresCampusScope && schoolId) {
        const campuses = await ctx.db
          .query("campuses")
          .withIndex("by_school", (q) =>
            q.eq("schoolId", schoolId).eq("isActive", true),
          )
          .take(2);
        if (campuses.length === 1) {
          orgId = campuses[0]._id;
          orgType = "campus";
        } else {
          console.warn(
            `Membership ${assignment._id} needs a campus selection before it can be migrated`,
          );
        }
      }

      const legacyUser =
        assignment.role === "student" && !assignment.gradeCode
          ? await ctx.db.get(assignment.userId)
          : null;
      await ctx.db.patch(assignment._id, {
        orgId,
        orgType,
        schoolId,
        gradeCode:
          assignment.role === "student"
            ? (assignment.gradeCode ?? legacyUser?.grade)
            : undefined,
      });
      await syncPeopleDirectory(ctx, assignment.userId, {
        refreshRelationships: true,
      });
    }

    if (!result.isDone) {
      await ctx.scheduler.runAfter(
        0,
        internal.migration.backfillInstitutionMemberships,
        { cursor: result.continueCursor },
      );
    }
    return null;
  },
});

export const clearLegacyExternalPasswords = internalMutation({
  args: { cursor: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const result = await ctx.db
      .query("users")
      .paginate({ numItems: 100, cursor: args.cursor ?? null });

    for (const user of result.page) {
      if (user.externalPassword !== undefined) {
        await ctx.db.patch(user._id, { externalPassword: undefined });
      }
    }

    if (!result.isDone) {
      await ctx.scheduler.runAfter(
        0,
        internal.migration.clearLegacyExternalPasswords,
        { cursor: result.continueCursor },
      );
    }
    return null;
  },
});

async function deleteAcademicCleanupBatch(
  ctx: MutationCtx,
  stage: AcademicCleanupStage,
) {
  switch (stage) {
    case "whiteboardSessions": {
      const documents = await ctx.db
        .query("whiteboardSessions")
        .take(ACADEMIC_CLEANUP_BATCH_SIZE);
      for (const document of documents) {
        await Promise.all(
          Object.values(document.fileRefs ?? {}).map((file) =>
            ctx.storage.delete(file.storageId),
          ),
        );
        await ctx.db.delete(document._id);
      }
      return documents.length;
    }
    case "recordings": {
      const documents = await ctx.db
        .query("recordings")
        .take(ACADEMIC_CLEANUP_BATCH_SIZE);
      await Promise.all(
        documents.map((document) => ctx.db.delete(document._id)),
      );
      return documents.length;
    }
    case "class_sessions": {
      const documents = await ctx.db
        .query("class_sessions")
        .take(ACADEMIC_CLEANUP_BATCH_SIZE);
      await Promise.all(
        documents.map((document) => ctx.db.delete(document._id)),
      );
      return documents.length;
    }
    case "studentAttendanceRecords": {
      const documents = await ctx.db
        .query("studentAttendanceRecords")
        .take(ACADEMIC_CLEANUP_BATCH_SIZE);
      await Promise.all(
        documents.map((document) => ctx.db.delete(document._id)),
      );
      return documents.length;
    }
    case "studentClassPreferences": {
      const documents = await ctx.db
        .query("studentClassPreferences")
        .take(ACADEMIC_CLEANUP_BATCH_SIZE);
      await Promise.all(
        documents.map((document) => ctx.db.delete(document._id)),
      );
      return documents.length;
    }
    case "classEnrollments": {
      const documents = await ctx.db
        .query("classEnrollments")
        .take(ACADEMIC_CLEANUP_BATCH_SIZE);
      await Promise.all(
        documents.map((document) => ctx.db.delete(document._id)),
      );
      return documents.length;
    }
    case "classSchedule": {
      const documents = await ctx.db
        .query("classSchedule")
        .take(ACADEMIC_CLEANUP_BATCH_SIZE);
      await Promise.all(
        documents.map((document) => ctx.db.delete(document._id)),
      );
      return documents.length;
    }
    case "classes": {
      const documents = await ctx.db
        .query("classes")
        .take(ACADEMIC_CLEANUP_BATCH_SIZE);
      await Promise.all(
        documents.map((document) => ctx.db.delete(document._id)),
      );
      return documents.length;
    }
  }
}

function getNextAcademicCleanupStage(stage: AcademicCleanupStage) {
  const nextIndex = ACADEMIC_CLEANUP_STAGES.indexOf(stage) + 1;
  return ACADEMIC_CLEANUP_STAGES[nextIndex] ?? null;
}

/**
 * Removes legacy test courses and their dependent session data.
 *
 * Run only after a verified production snapshot. This intentionally does not
 * touch people, memberships, institutions, campuses, curriculums, or lessons.
 * External S3/R2 objects are outside Convex's transactional storage and must be
 * reviewed separately using the backed-up recording metadata.
 */
export const resetLegacyAcademicTestData = internalMutation({
  args: {
    confirmation: v.literal(ACADEMIC_CLEANUP_CONFIRMATION),
    stage: v.optional(academicCleanupStageValidator),
  },
  returns: v.object({
    stage: academicCleanupStageValidator,
    deleted: v.number(),
    done: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const stage = args.stage ?? ACADEMIC_CLEANUP_STAGES[0];
    const deleted = await deleteAcademicCleanupBatch(ctx, stage);
    const nextStage =
      deleted === ACADEMIC_CLEANUP_BATCH_SIZE
        ? stage
        : getNextAcademicCleanupStage(stage);

    if (nextStage) {
      await ctx.scheduler.runAfter(
        0,
        internal.migration.resetLegacyAcademicTestData,
        {
          confirmation: ACADEMIC_CLEANUP_CONFIRMATION,
          stage: nextStage,
        },
      );
    }

    return {
      stage,
      deleted,
      done: nextStage === null,
    };
  },
});

export const backfillClassEnrollments = internalMutation({
  args: { cursor: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const result = await ctx.db
      .query("classes")
      .paginate({ numItems: 50, cursor: args.cursor ?? null });

    for (const classData of result.page) {
      if (classData.enrollmentsMigratedAt) continue;
      const existing = await ctx.db
        .query("classEnrollments")
        .withIndex("by_class", (q) => q.eq("classId", classData._id))
        .collect();
      const enrolledIds = new Set(existing.map((item) => item.studentId));
      const now = Date.now();
      for (const studentId of new Set(classData.students ?? [])) {
        if (enrolledIds.has(studentId)) continue;
        await ctx.db.insert("classEnrollments", {
          classId: classData._id,
          studentId,
          enrolledAt: now,
          enrolledBy: classData.createdBy,
        });
      }
      await ctx.db.patch(classData._id, { enrollmentsMigratedAt: now });
    }

    if (!result.isDone) {
      await ctx.scheduler.runAfter(
        0,
        internal.migration.backfillClassEnrollments,
        { cursor: result.continueCursor },
      );
    }
    return null;
  },
});

export const backfillClassCatalogFields = internalMutation({
  args: { cursor: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const result = await ctx.db
      .query("classes")
      .paginate({ numItems: 50, cursor: args.cursor ?? null });

    for (const classData of result.page) {
      const [campus, curriculum, classType] = await Promise.all([
        classData.campusId ? ctx.db.get(classData.campusId) : null,
        ctx.db.get(classData.curriculumId),
        classData.classType === undefined
          ? deriveClassTypeFromSchedules(ctx, classData._id)
          : classData.classType,
      ]);
      const schoolId =
        classData.schoolId ?? campus?.schoolId ?? curriculum?.schoolId;
      if (
        classData.schoolId !== schoolId ||
        classData.classType !== classType
      ) {
        await ctx.db.patch(classData._id, { schoolId, classType });
      }
    }

    if (!result.isDone) {
      await ctx.scheduler.runAfter(
        0,
        internal.migration.backfillClassCatalogFields,
        { cursor: result.continueCursor },
      );
    }
    return null;
  },
});

export const scheduleCourseChatArchiving = internalMutation({
  args: { cursor: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const result = await ctx.db
      .query("classes")
      .paginate({ numItems: 50, cursor: args.cursor ?? null });
    const now = Date.now();

    for (const classData of result.page) {
      if (
        classData.endDate === undefined ||
        classData.chatArchivedAt !== undefined
      ) {
        continue;
      }
      if (classData.endDate < now) {
        await ctx.db.patch("classes", classData._id, {
          chatArchivedAt: now,
        });
      } else {
        await ctx.scheduler.runAt(
          classData.endDate + 1,
          internal.courseChatMessages.archiveAtCourseEnd,
          { classId: classData._id, expectedEndDate: classData.endDate },
        );
      }
    }

    if (!result.isDone) {
      await ctx.scheduler.runAfter(
        0,
        internal.migration.scheduleCourseChatArchiving,
        { cursor: result.continueCursor },
      );
    }
    return null;
  },
});

export const syncAllUsersToClerk = internalAction({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    // Requires an internal query in users.ts:
    // export const getAllUsersInternal = internalQuery({ handler: async (ctx) => await ctx.db.query("users").collect() });
    const users = await ctx.runQuery(internal.users.getAllUsersInternal, {});

    for (const user of users) {
      if (!user.clerkId.startsWith("temp_")) {
        await ctx.runAction(internal.roleAssignments.syncRolesToClerk, {
          userId: user._id,
          clerkId: user.clerkId,
        });
      }
    }
    return null;
  },
});

export const elevateToSuperadmin = internalMutation({
  args: { email: v.string() },
  returns: v.string(),
  handler: async (ctx, args) => {
    // 1. Find your user record
    const user = await ctx.db
      .query("users")
      .withIndex("by_email", (q) => q.eq("email", args.email))
      .first();

    if (!user)
      throw new Error(
        `User with email ${args.email} not found. Please log in first.`,
      );

    // 2. Check if already superadmin
    const existing = await ctx.db
      .query("roleAssignments")
      .withIndex("by_user_org", (q) =>
        q.eq("userId", user._id).eq("orgId", undefined).eq("orgType", "system"),
      )
      .first();

    if (existing && existing.role === "superadmin") {
      return "User is already a Superadmin!";
    }

    // 3. Remove all existing role assignments — superadmin supersedes everything
    const allAssignments = await ctx.db
      .query("roleAssignments")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .collect();
    for (const a of allAssignments) {
      await ctx.db.delete(a._id);
    }

    // 4. Grant system-wide Superadmin access
    await ctx.db.insert("roleAssignments", {
      userId: user._id,
      orgType: "system",
      role: "superadmin",
      assignedAt: Date.now(),
    });
    await syncPeopleDirectory(ctx, user._id);

    return `Success! ${args.email} is now a Superadmin. Next: Run healAllUserRoles to sync Clerk metadata.`;
  },
});
