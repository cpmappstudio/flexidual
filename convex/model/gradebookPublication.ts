import { getGradebookEntries } from "./gradebookColumns";
import {
  getGradingCategories,
  isValidGradingWeights,
} from "../../lib/grading-weights";
import {
  getGradebookPublicationReadiness,
  MAX_GRADEBOOK_ACTIVITIES,
} from "../../lib/gradebook";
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
import { isValidGradingPolicy, isValidPoints } from "../../lib/grading";
import { isValidAcademicPeriodGroups } from "../../lib/academic-period-groups";
import { validatedQuizPoints, listQuizQuestions } from "./courseQuizzes";
import type {
  publicationActivity,
  publicationCell,
  storedPublicationCell,
  publicationContext,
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
): Promise<Infer<typeof storedPublicationCell>> {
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
  return projectTaskGradebookCell(ctx, { activity, task, recipient, grade });
}

export async function projectTaskGradebookCell(
  ctx: QueryCtx,
  {
    activity,
    task,
    recipient,
    grade,
    questions,
  }: {
    questions?: Map<Id<"courseTasks">, Promise<Doc<"courseQuizQuestions">[]>>;
    activity: Pick<
      Extract<Infer<typeof publicationActivity>, { source: "task" }>,
      "id" | "grading" | "quiz"
    >;
    task: Doc<"courseTasks"> | null;
    recipient: Doc<"courseTaskRecipients"> | null;
    grade: Doc<"courseTaskGrades"> | null;
  },
): Promise<Infer<typeof storedPublicationCell>> {
  const base = {
    activityId: activity.id,
    assigned: true,
    points: null,
    version: 0,
  };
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
  // An older grade is not counted until the teacher confirms its number.
  if (!isValidTaskGrade(result, activity.grading) || result.institutionalScale)
    return { ...cell, issue: "invalid" };
  let quizPoints: number[] | undefined;
  if (activity.quiz) {
    let quizQuestions = questions?.get(task._id);
    if (!quizQuestions) {
      quizQuestions = listQuizQuestions(ctx, task._id);
      questions?.set(task._id, quizQuestions);
    }
    const points = await validatedQuizPoints(
      ctx,
      task,
      recipient,
      result,
      await quizQuestions,
    );
    if (!points) return { ...cell, issue: "quiz_incomplete" };
    if (result.source !== "no_attempt") quizPoints = points;
  }
  const view = projectGrade(result, activity.grading);
  return {
    ...cell,
    points: view.points,
    institutionalPoints: view.institutionalPoints,
    comment: view.comment,
    quizPoints,
    noAttempt: result.source === "no_attempt" ? true : undefined,
    automatic: result.source === "automatic" ? true : undefined,
  };
}

export async function nextStudent(
  ctx: QueryCtx,
  course: Doc<"classes">,
  publication: Pick<
    Doc<"courseGradebookPublications">,
    "lastStudentId" | "legacyOffset"
  >,
) {
  let studentId: Id<"users"> | undefined;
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
    studentId = enrollment?.studentId;
  } else {
    studentId = [...new Set(course.students ?? [])][publication.legacyOffset];
  }
  if (!studentId) return null;
  const student = await ctx.db.get("users", studentId);
  if (!student) throw new ConvexError("INVALID_STUDENT");
  return {
    student: student.isActive ? student : null,
    cursor: {
      lastStudentId: course.enrollmentsMigratedAt ? studentId : undefined,
      legacyOffset: course.enrollmentsMigratedAt
        ? 0
        : publication.legacyOffset + 1,
    },
  };
}

export function projectPublicationActivity(
  row: Doc<"courseTasks"> | Doc<"courseGradebookColumns">,
): Infer<typeof publicationActivity> {
  if ("category" in row)
    return {
      id: row._id,
      source: "manual",
      title: row.title,
      startAt: row.createdAt,
      category: row.category,
      grading: row.grading,
    };
  return {
    id: row._id,
    source: "task",
    quiz: row.kind === "quiz",
    title: row.title,
    startAt: row.availableAt ?? row.releasedAt ?? row._creationTime,
    dueAt: row.dueAt,
    category: row.releasedAt === undefined ? undefined : row.gradingCategory,
    grading: row.grading!,
  };
}

export async function getPublicationActivities(
  ctx: QueryCtx,
  course: Doc<"classes">,
  groupId: string | null,
  weights: Infer<typeof publicationContext>["weights"],
) {
  const { tasks, columns } = await getGradebookEntries(
    ctx,
    course._id,
    groupId ?? undefined,
  );
  if (tasks.length + columns.length > MAX_GRADEBOOK_ACTIVITIES)
    throw new ConvexError("GRADEBOOK_COLUMN_LIMIT");
  if (tasks.length + columns.length === 0)
    throw new ConvexError("GRADEBOOK_PUBLICATION_EMPTY");
  const names = new Map(
    getGradingCategories(weights).map((row) => [row.category, row.name]),
  );
  const activities = [...tasks, ...columns].map(projectPublicationActivity);
  for (const activity of activities)
    if (activity.category) activity.categoryName = names.get(activity.category);
  activities.sort((a, b) => a.startAt - b.startAt || a.id.localeCompare(b.id));
  return activities;
}

export function publicationReadiness(
  activities: Infer<typeof publicationActivity>[],
  cells: Infer<typeof publicationCell>[],
  context: Infer<typeof publicationContext>,
) {
  return getGradebookPublicationReadiness(
    cells.map((cell, index) => ({
      assigned: cell.assigned,
      points: cell.issue ? null : (cell.institutionalPoints ?? cell.points),
      maxPoints:
        cell.institutionalPoints === undefined
          ? activities[index].grading.maxPoints
          : activities[index].grading.scaleMax,
      category: activities[index].category,
    })),
    context.weights,
    context.policy,
  );
}
