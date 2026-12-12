import { compareValues, ConvexError, type Infer } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { getCoursePeriodGroups } from "./academicPeriodGroups";
import {
  getCourseGradingPolicy,
  getCourseGradingSchool,
  isValidTaskGrade,
  projectGrade,
} from "./grading";
import { getCourseGradingWeights } from "./gradingWeights";
import { isValidGradingWeights } from "../../lib/grading-weights";
import { isValidGradingPolicy, isValidPoints } from "../../lib/grading";
import { isValidAcademicPeriodGroups } from "../../lib/academic-period-groups";
import {
  areQuizResultsAvailable,
  quizTaskForRecipient,
} from "../../lib/course-quizzes";
import { isValidQuizGrade, listQuizQuestions } from "./courseQuizzes";
import type {
  publicationActivity,
  publicationCell,
} from "./gradebookPublicationFields";

export async function getPublicationContext(
  ctx: QueryCtx,
  course: Doc<"classes">,
  groupId: string | null,
) {
  const [periodGroups, policy, weighting, school] = await Promise.all([
    getCoursePeriodGroups(ctx, course),
    getCourseGradingPolicy(ctx, course),
    getCourseGradingWeights(ctx, course),
    getCourseGradingSchool(ctx, course),
  ]);
  const group = periodGroups?.groups.find(({ id }) => id === groupId);
  if ((periodGroups && !group) || (!periodGroups && groupId !== null))
    throw new ConvexError("INVALID_TASK_PERIOD_GROUP");
  if (!weighting.weights || !isValidGradingWeights(weighting.weights))
    throw new ConvexError("INVALID_GRADING_WEIGHTS");
  if (!isValidGradingPolicy(policy))
    throw new ConvexError("INVALID_GRADING_POLICY");
  if (
    periodGroups &&
    !isValidAcademicPeriodGroups(
      periodGroups.startDate,
      periodGroups.endDate,
      periodGroups.groups,
    )
  )
    throw new ConvexError("INVALID_ACADEMIC_PERIOD_GROUPS");
  return {
    schoolId: school._id,
    periodId: course.academicPeriodId,
    context: {
      className: course.name,
      periodName: course.academicYear ?? null,
      groupName: group?.name ?? null,
      ...(periodGroups ? { periodGroups } : {}),
      policy,
      weights: weighting.weights,
    },
  };
}

export async function publicationContextMatches(
  ctx: QueryCtx,
  course: Doc<"classes">,
  publication: Doc<"courseGradebookPublications">,
) {
  try {
    const current = await getPublicationContext(
      ctx,
      course,
      publication.groupId,
    );
    return (
      current.schoolId === publication.schoolId &&
      current.periodId === publication.periodId &&
      compareValues(current.context, publication.context) === 0
    );
  } catch (error) {
    if (error instanceof ConvexError) return false;
    throw error;
  }
}

export async function readPublicationCell(
  ctx: QueryCtx,
  activity: Infer<typeof publicationActivity>,
  studentId: Id<"users">,
): Promise<Infer<typeof publicationCell>> {
  const base = {
    activityId: activity.id,
    assigned: true,
    points: null,
    version: 0,
  };
  if (activity.source === "manual") {
    const grade = await ctx.db
      .query("courseGradebookGrades")
      .withIndex("by_columnId_and_studentId", (q) =>
        q.eq("columnId", activity.id).eq("studentId", studentId),
      )
      .unique();
    const points = grade?.points ?? null;
    return {
      ...base,
      points,
      comment: grade?.comment,
      version: grade?.version ?? 0,
      ...(points === null
        ? { issue: "pending" as const }
        : !isValidPoints(
              points,
              activity.grading.maxPoints,
              activity.grading.decimalPlaces,
            )
          ? { issue: "invalid" as const }
          : {}),
    };
  }
  const [task, recipient, grade] = await Promise.all([
    ctx.db.get("courseTasks", activity.id),
    ctx.db
      .query("courseTaskRecipients")
      .withIndex("by_taskId_and_studentId", (q) =>
        q.eq("taskId", activity.id).eq("studentId", studentId),
      )
      .unique(),
    ctx.db
      .query("courseTaskGrades")
      .withIndex("by_taskId_and_studentId", (q) =>
        q.eq("taskId", activity.id).eq("studentId", studentId),
      )
      .unique(),
  ]);
  if (!recipient) return { ...base, assigned: false };
  const result = grade?.draft ?? grade?.published;
  const cell = {
    ...base,
    version: grade?.version ?? 0,
    submissionRevision: recipient.submissionRevision,
  };
  if (!task?.grading || task.isDraft || task.releasedAt === undefined)
    return { ...cell, issue: "activity_unavailable" };
  if (!result) return { ...cell, issue: "pending" };
  if (
    !grade ||
    grade.recipientId !== recipient._id ||
    result.submissionRevision !== recipient.submissionRevision
  )
    return { ...cell, issue: "submission_changed" };
  if (!isValidTaskGrade(result, activity.grading))
    return { ...cell, issue: "invalid" };
  if (activity.quiz) {
    if (!areQuizResultsAvailable(quizTaskForRecipient(task, recipient)))
      return { ...cell, issue: "quiz_unavailable" };
    if (
      !(await isValidQuizGrade(
        ctx,
        task,
        recipient,
        result,
        await listQuizQuestions(ctx, task._id),
      ))
    )
      return { ...cell, issue: "quiz_incomplete" };
  }
  const view = projectGrade(result, activity.grading);
  return {
    ...cell,
    points: view.points,
    institutionalPoints: view.institutionalPoints,
    comment: view.comment,
  };
}

export async function latestPublished(
  ctx: QueryCtx,
  classId: Id<"classes">,
  groupId: string | null,
) {
  return ctx.db
    .query("courseGradebookPublications")
    .withIndex("by_classId_and_groupId_and_status", (q) =>
      q.eq("classId", classId).eq("groupId", groupId).eq("status", "published"),
    )
    .order("desc")
    .first();
}

export async function nextStudent(
  ctx: QueryCtx,
  course: Doc<"classes">,
  publication: Pick<
    Doc<"courseGradebookPublications">,
    "lastStudentId" | "legacyOffset"
  >,
) {
  if (course.enrollmentsMigratedAt) {
    // A batch can visit several students; Convex allows only one .paginate() per execution.
    const enrollment = await ctx.db
      .query("classEnrollments")
      .withIndex("by_class", (q) => {
        const scope = q.eq("classId", course._id);
        return publication.lastStudentId
          ? scope.gt("studentId", publication.lastStudentId)
          : scope;
      })
      .first();
    return {
      studentId: enrollment?.studentId,
      lastStudentId: enrollment?.studentId,
      legacyOffset: 0,
      isDone: !enrollment,
    };
  }
  const roster = [...new Set(course.students ?? [])];
  const offset = publication.legacyOffset;
  return {
    studentId: roster[offset],
    lastStudentId: undefined,
    legacyOffset: offset + 1,
    isDone: offset + 1 >= roster.length,
  };
}
