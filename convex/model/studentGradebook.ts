import type { Infer } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { MAX_GRADEBOOK_ACTIVITIES } from "../../lib/gradebook";
import { quizTaskForRecipient } from "../../lib/course-quizzes";
import {
  getGradingCategories,
  isValidGradingWeights,
} from "../../lib/grading-weights";
import { getCourseGradingWeights } from "./gradingWeights";
import { getGradebookEntries } from "./gradebookColumns";
import { findTaskGrade, projectGradeEditorState } from "./grading";
import type {
  publicationActivity,
  publicationCell,
} from "./gradebookPublicationFields";

export async function getStudentGradebookActivities(
  ctx: QueryCtx,
  course: Doc<"classes">,
  groupId: string | null,
  studentId: Id<"users">,
  includeIndividualGrades: boolean,
) {
  const { tasks } = await getGradebookEntries(
    ctx,
    course._id,
    groupId ?? undefined,
  );
  if (tasks.length > MAX_GRADEBOOK_ACTIVITIES)
    return {
      activities: [],
      cells: [],
      zeroWeightCategories: [],
      tooManyActivities: true,
    };
  const activities: Infer<typeof publicationActivity>[] = [];
  const cells: Infer<typeof publicationCell>[] = [];
  for (const task of tasks.sort(
    (a, b) => (a.dueAt ?? a._creationTime) - (b.dueAt ?? b._creationTime),
  )) {
    if (
      task.isDraft ||
      task.releasedAt === undefined ||
      task.releasedAt > Date.now() ||
      !task.grading
    )
      continue;
    const recipient = await ctx.db
      .query("courseTaskRecipients")
      .withIndex("by_taskId_and_studentId", (q) =>
        q.eq("taskId", task._id).eq("studentId", studentId),
      )
      .unique();
    if (!recipient) continue;
    // Students added after a cut was published can see their activities while awaiting its update.
    const grade = includeIndividualGrades
      ? await findTaskGrade(ctx, task._id, studentId)
      : null;
    const visible = projectGradeEditorState(
      quizTaskForRecipient(task, recipient),
      grade?.recipientId === recipient._id ? grade : null,
      recipient.submissionRevision,
      false,
    ).published;
    activities.push({
      id: task._id,
      source: "task",
      quiz: task.kind === "quiz",
      title: task.title,
      startAt: task.releasedAt,
      dueAt: task.dueAt,
      category: task.gradingCategory,
      grading: task.grading,
    });
    cells.push({
      activityId: task._id,
      assigned: true,
      points: visible?.points ?? null,
      institutionalPoints: visible?.institutionalPoints,
      comment: visible?.comment,
      submissionRevision: visible?.submissionRevision,
      version: 0,
    });
  }
  const categories = new Set(activities.map((activity) => activity.category));
  const weights = activities.length
    ? (await getCourseGradingWeights(ctx, course)).weights
    : null;
  const zeroWeightCategories =
    weights && isValidGradingWeights(weights)
      ? getGradingCategories(weights)
          .filter(
            ({ category, weightBps }) =>
              weightBps === 0 && categories.has(category),
          )
          .map(({ category }) => category)
      : [];
  return { activities, cells, zeroWeightCategories, tooManyActivities: false };
}
