import { compareValues } from "convex/values";
import type { Triggers } from "convex-helpers/server/triggers";
import type { DataModel, Id, Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { listActiveStudentClasses } from "./enrollments";
import { getCutState, getStudentCutResult } from "./gradebookCutState";
import { projectPublicationActivity } from "./gradebookPublication";
import { matchesPublishedGrade, taskGradeContent } from "./grading";

type Grade = Doc<"courseTaskGrades"> | Doc<"courseGradebookGrades">;
type Activity = ReturnType<typeof projectPublicationActivity>;

// Category labels come from the weights. Stored records omit undefined fields.
function activityContent(activity?: Activity) {
  return (
    activity && {
      ...activity,
      categoryName: undefined,
      category: activity.category,
      dueAt: activity.dueAt,
    }
  );
}

async function invalidate(
  ctx: MutationCtx,
  classId: Id<"classes">,
  scope?: {
    activityId?: string;
    groupIds?: (string | null)[];
    trackChanges?: boolean;
    gradeEdit?: { before: Grade; after: Grade };
    activityEdit?: { id: string; before?: Activity; after?: Activity };
  },
) {
  if (scope?.trackChanges !== false) {
    if (scope?.groupIds) {
      for (const groupId of new Set(scope.groupIds)) {
        const state = await getCutState(ctx, classId, groupId);
        if (!state) continue;
        let delta = 1;
        if (state.publicationId && scope.gradeEdit) {
          const { before, after } = scope.gradeEdit;
          const result = await getStudentCutResult(
            ctx,
            { _id: state.publicationId },
            after.studentId,
          );
          const cell = result?.cells.find(
            (c) => c.activityId === scope.activityId && c.assigned,
          );
          // Count each differing grade once, even across edits and reversions.
          if (cell)
            delta =
              Number(matchesPublishedGrade(before, cell)) -
              Number(matchesPublishedGrade(after, cell));
        } else if (state.publicationId && scope.activityEdit) {
          const { id, before, after } = scope.activityEdit;
          const publication = await ctx.db.get(
            "courseGradebookPublications",
            state.publicationId,
          );
          if (publication) {
            const published = activityContent(
              publication.activities.find((a) => a.id === id),
            );
            delta =
              Number(compareValues(activityContent(before), published) === 0) -
              Number(compareValues(activityContent(after), published) === 0);
          }
        }
        if (delta)
          await ctx.db.patch("courseGradebookCutStates", state._id, {
            sourceRevision: state.sourceRevision + delta,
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
      const values = (row: Grade | null) => {
        if (!row) return null;
        if ("columnId" in row)
          return { points: row.points, comment: row.comment };
        const grade = row.draft ?? row.published;
        return grade
          ? {
              recipientId: row.recipientId,
              ...taskGradeContent(grade),
            }
          : null;
      };
      const trackChanges = compareValues(values(oldDoc), values(newDoc)) !== 0;
      for (const row of [oldDoc, newDoc]) {
        if (!row || (row === newDoc && oldDoc?.classId === row.classId))
          continue;
        await invalidate(ctx, row.classId, {
          trackChanges,
          gradeEdit:
            oldDoc && newDoc ? { before: oldDoc, after: newDoc } : undefined,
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
    triggers.register(table, async (ctx, { id, oldDoc, newDoc }) => {
      const entry = (row: typeof oldDoc) =>
        row?.grading && ("category" in row || !row.isDraft)
          ? {
              classId: row.classId,
              groupId: row.academicPeriodGroup?.groupId ?? null,
              releasedAt: "category" in row ? undefined : row.releasedAt,
              activity: projectPublicationActivity(row),
            }
          : null;
      const previous = entry(oldDoc);
      const current = entry(newDoc);
      if (compareValues(previous, current) === 0) return;
      const sameCut =
        previous?.classId === current?.classId &&
        previous?.groupId === current?.groupId;
      // Moving an activity removes it from one cut and adds it to the other.
      if (previous && !sameCut)
        await invalidate(ctx, previous.classId, {
          groupIds: [previous.groupId],
          activityEdit: { id, before: previous.activity },
        });
      if (current)
        await invalidate(ctx, current.classId, {
          groupIds: [current.groupId],
          activityEdit: {
            id,
            before: sameCut ? previous?.activity : undefined,
            after: current.activity,
          },
        });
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
      const task = await ctx.db.get("courseTasks", row.taskId);
      if (!task?.grading) continue;
      await invalidate(ctx, task.classId, {
        activityId: row.taskId,
        groupIds: [task.academicPeriodGroup?.groupId ?? null],
      });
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
