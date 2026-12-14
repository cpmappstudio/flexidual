import { compareValues } from "convex/values";
import type { Triggers } from "convex-helpers/server/triggers";
import type { DataModel, Id, Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { listActiveStudentClasses } from "./enrollments";
import { getCutState } from "./gradebookCutState";

async function invalidate(
  ctx: MutationCtx,
  classId: Id<"classes">,
  scope?: {
    activityId?: string;
    groupIds?: (string | null)[];
    trackChanges?: boolean;
  },
) {
  if (scope?.trackChanges !== false) {
    if (scope?.groupIds) {
      for (const groupId of new Set(scope.groupIds)) {
        const state = await getCutState(ctx, classId, groupId);
        if (state)
          await ctx.db.patch("courseGradebookCutStates", state._id, {
            sourceRevision: state.sourceRevision + 1,
          });
      }
    } else {
      const state = await getCutState(ctx, classId, null);
      if (state)
        await ctx.db.patch("courseGradebookCutStates", state._id, {
          rosterRevision: (state.rosterRevision ?? 0) + 1,
        });
    }
  }
  for (const status of ["preparing", "ready"] as const) {
    const publication = await ctx.db
      .query("courseGradebookPublications")
      .withIndex("by_classId_and_status", (q) =>
        q.eq("classId", classId).eq("status", status),
      )
      .unique();
    if (
      !publication ||
      (scope?.activityId &&
        !publication.activities.some((a) => a.id === scope.activityId)) ||
      (scope?.groupIds && !scope.groupIds.includes(publication.groupId))
    )
      continue;
    await ctx.db.patch("courseGradebookPublications", publication._id, {
      status: "failed",
      failure: "GRADEBOOK_PUBLICATION_CHANGED",
    });
  }
}

export function registerGradebookPublicationTriggers(
  triggers: Triggers<DataModel>,
) {
  for (const table of ["courseTaskGrades", "courseGradebookGrades"] as const) {
    triggers.register(table, async (ctx, { oldDoc, newDoc }) => {
      const values = (
        row: Doc<"courseTaskGrades"> | Doc<"courseGradebookGrades"> | null,
      ) => {
        if (!row) return null;
        if ("columnId" in row)
          return { points: row.points, comment: row.comment };
        const grade = row.draft ?? row.published;
        return grade
          ? {
              recipientId: row.recipientId,
              points: grade.points,
              comment: grade.comment,
              institutionalScale: grade.institutionalScale,
              submissionRevision: grade.submissionRevision,
              quizScores: grade.quizScores,
              source: grade.source,
            }
          : null;
      };
      const trackChanges = compareValues(values(oldDoc), values(newDoc)) !== 0;
      for (const row of [oldDoc, newDoc]) {
        if (!row || (row === newDoc && oldDoc?.classId === row.classId))
          continue;
        await invalidate(ctx, row.classId, {
          trackChanges,
          activityId: "taskId" in row ? row.taskId : row.columnId,
          groupIds: [
            ("taskId" in row
              ? await ctx.db.get("courseTasks", row.taskId)
              : await ctx.db.get("courseGradebookColumns", row.columnId)
            )?.academicPeriodGroup?.groupId ?? null,
          ],
        });
      }
    });
  }
  for (const table of ["courseTasks", "courseGradebookColumns"] as const) {
    triggers.register(table, async (ctx, { oldDoc, newDoc }) => {
      const fields = (row: NonNullable<typeof oldDoc>) => ({
        classId: row.classId,
        title: row.title,
        grading: row.grading,
        category: "category" in row ? row.category : row.gradingCategory,
        group: row.academicPeriodGroup,
        ...(!("category" in row)
          ? {
              kind: row.kind,
              isDraft: row.isDraft,
              releasedAt: row.releasedAt,
              dueAt: row.dueAt,
            }
          : {}),
      });
      if (
        oldDoc &&
        newDoc &&
        compareValues(fields(oldDoc), fields(newDoc)) === 0
      )
        return;
      for (const row of [oldDoc, newDoc]) {
        if (!row?.grading) continue;
        await invalidate(ctx, row.classId, {
          groupIds: [row.academicPeriodGroup?.groupId ?? null],
        });
      }
    });
  }
  triggers.register("courseTaskRecipients", async (ctx, { oldDoc, newDoc }) => {
    const fields = (row: NonNullable<typeof oldDoc>) => ({
      taskId: row.taskId,
      studentId: row.studentId,
      submissionRevision: row.submissionRevision,
      submittedAt: row.submittedAt,
      quizAttempt: row.quizAttempt,
    });
    if (oldDoc && newDoc && compareValues(fields(oldDoc), fields(newDoc)) === 0)
      return;
    for (const row of [oldDoc, newDoc]) {
      if (!row || (row === newDoc && oldDoc?.taskId === row.taskId)) continue;
      const classId =
        row.classId ?? (await ctx.db.get("courseTasks", row.taskId))?.classId;
      if (classId) {
        const task = await ctx.db.get("courseTasks", row.taskId);
        await invalidate(ctx, classId, {
          activityId: row.taskId,
          groupIds: [task?.academicPeriodGroup?.groupId ?? null],
        });
      }
    }
  });
  for (const table of ["courseQuizQuestions", "courseQuizAnswers"] as const) {
    triggers.register(table, async (ctx, { oldDoc, newDoc }) => {
      for (const row of [oldDoc, newDoc]) {
        if (!row || (row === newDoc && oldDoc?.taskId === row.taskId)) continue;
        const task = await ctx.db.get("courseTasks", row.taskId);
        if (task)
          await invalidate(ctx, task.classId, {
            activityId: task._id,
            groupIds: [task.academicPeriodGroup?.groupId ?? null],
          });
      }
    });
  }
  triggers.register("users", async (ctx, { id, oldDoc, newDoc }) => {
    if (!oldDoc || !newDoc || oldDoc.isActive === newDoc.isActive) return;
    for (const course of await listActiveStudentClasses(ctx, id)) {
      await invalidateRoster(ctx, course._id);
    }
  });
  triggers.register("classEnrollments", async (ctx, { oldDoc, newDoc }) => {
    for (const row of [oldDoc, newDoc]) {
      if (!row || (row === newDoc && oldDoc?.classId === row.classId)) continue;
      await invalidateRoster(ctx, row.classId);
    }
  });
  triggers.register("classes", async (ctx, { id, oldDoc, newDoc }) => {
    const fields = (row: NonNullable<typeof oldDoc>) => ({
      name: row.name,
      academicYear: row.academicYear,
      academicPeriodId: row.academicPeriodId,
      curriculumId: row.curriculumId,
      schoolId: row.schoolId,
      campusId: row.campusId,
      gradingWeights: row.gradingWeights,
      students: row.students,
      enrollmentsMigratedAt: row.enrollmentsMigratedAt,
    });
    if (oldDoc && newDoc && compareValues(fields(oldDoc), fields(newDoc)) === 0)
      return;
    await invalidateRoster(ctx, id);
  });
}

async function invalidateRoster(ctx: MutationCtx, classId: Id<"classes">) {
  await invalidate(ctx, classId);
  const final = await ctx.db
    .query("courseGradebookFinals")
    .withIndex("by_classId_and_status", (q) =>
      q.eq("classId", classId).eq("status", "preparing"),
    )
    .unique();
  if (final)
    await ctx.db.patch("courseGradebookFinals", final._id, {
      status: "failed",
      failure: "GRADEBOOK_PUBLICATION_CHANGED",
    });
}
