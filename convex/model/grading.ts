import { compareValues, ConvexError, type Infer, v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import {
  DEFAULT_GRADING_POLICY,
  type GradingConfiguration,
  isValidPoints,
} from "../../lib/grading";
import { areQuizResultsAvailable } from "../../lib/course-quizzes";
import type { getTaskCutGrade } from "./gradebookCutState";
import { courseQuizScoreValidator } from "./courseQuizValidators";

export const gradingPolicyValidator = v.object({
  scaleMax: v.number(),
  decimalPlaces: v.number(),
  defaultMaxPoints: v.number(),
  passingPercentage: v.optional(v.number()),
});

export const gradingConfigurationValidator = gradingPolicyValidator
  .omit("defaultMaxPoints")
  .extend({ maxPoints: v.number() });

export const taskGradeWriteArgs = {
  taskId: v.id("courseTasks"),
  studentId: v.id("users"),
  expectedVersion: v.number(),
  expectedSubmissionRevision: v.number(),
  operationId: v.string(),
  expectedGrading: gradingConfigurationValidator,
};

export function validateTaskGradeWrite(args: {
  expectedVersion: number;
  expectedSubmissionRevision: number;
  operationId: string;
}) {
  if (
    !Number.isSafeInteger(args.expectedVersion) ||
    args.expectedVersion < 0 ||
    !Number.isSafeInteger(args.expectedSubmissionRevision) ||
    args.expectedSubmissionRevision < 0 ||
    !args.operationId.trim() ||
    args.operationId.length > 100
  )
    throw new ConvexError("INVALID_GRADE_REQUEST");
}

const gradeResultFields = {
  points: v.number(),
  // Older results store points on the activity's scale.
  institutionalScale: v.optional(v.literal(true)),
  comment: v.optional(v.string()),
  submissionRevision: v.number(),
  updatedAt: v.number(),
};

export const manualGradeResultValidator = v.object({
  ...gradeResultFields,
  authorId: v.id("users"),
  source: v.optional(v.union(v.literal("manual"), v.literal("no_attempt"))),
  quizScores: v.optional(v.array(courseQuizScoreValidator)),
});

const automaticGradeResultValidator = v.object({
  ...gradeResultFields,
  source: v.literal("automatic"),
  quizScores: v.array(courseQuizScoreValidator.extend({ points: v.number() })),
});

export const gradeResultValidator = v.union(
  manualGradeResultValidator,
  automaticGradeResultValidator,
);

const historyFields = {
  gradeId: v.id("courseTaskGrades"),
  version: v.number(),
};

export const gradeHistoryValidator = v.union(
  manualGradeResultValidator.extend(historyFields),
  automaticGradeResultValidator.extend(historyFields),
);

export const manualGradeViewValidator = manualGradeResultValidator
  .omit("institutionalScale", "quizScores")
  .extend({ institutionalPoints: v.optional(v.number()) });

const automaticGradeViewValidator = automaticGradeResultValidator
  .omit("institutionalScale", "quizScores")
  .extend({ institutionalPoints: v.optional(v.number()) });

export const gradeViewValidator = v.union(
  manualGradeViewValidator,
  automaticGradeViewValidator,
);

export const gradeHistoryViewValidator = v.union(
  manualGradeViewValidator.extend({ version: v.number() }),
  automaticGradeViewValidator.extend({ version: v.number() }),
);

export function isValidTaskGrade(
  grade: Pick<
    NonNullable<Doc<"courseTaskGrades">["draft"]>,
    "points" | "institutionalScale" | "comment"
  >,
  grading: GradingConfiguration,
) {
  return (
    isValidPoints(
      grade.points,
      grade.institutionalScale ? grading.scaleMax : grading.maxPoints,
      grading.decimalPlaces,
    ) &&
    (grade.comment === undefined || grade.comment.length <= 2_000)
  );
}

export async function publishTaskGrade(
  ctx: MutationCtx,
  grade: Doc<"courseTaskGrades">,
  result: Infer<typeof gradeResultValidator>,
  authorId: Id<"users"> | null,
  operationId: string,
) {
  const version = grade.version + 1;
  let published: Infer<typeof gradeResultValidator>;
  if (result.source === "automatic") {
    if (authorId !== null) throw new ConvexError("INVALID_GRADE_REQUEST");
    published = { ...result, updatedAt: Date.now() };
  } else {
    if (authorId === null) throw new ConvexError("INVALID_GRADE_REQUEST");
    published = { ...result, authorId, updatedAt: Date.now() };
  }
  await ctx.db.patch("courseTaskGrades", grade._id, {
    published,
    draft: undefined,
    version,
    lastOperationId: operationId,
    lastOperationBy: authorId,
    lastOperationKind: "publish",
  });
  await ctx.db.insert("courseTaskGradeHistory", {
    gradeId: grade._id,
    version,
    ...published,
  });
  return version;
}

export async function saveTaskGradeDraft(
  ctx: MutationCtx,
  {
    task,
    recipient,
    grade,
    draft,
    operationId,
  }: {
    task: Doc<"courseTasks">;
    recipient: Doc<"courseTaskRecipients">;
    grade: Doc<"courseTaskGrades"> | null;
    draft: Infer<typeof manualGradeResultValidator>;
    operationId: string;
  },
) {
  const version = (grade?.version ?? 0) + 1;
  const changes = {
    draft,
    version,
    lastOperationId: operationId,
    lastOperationBy: draft.authorId,
    lastOperationKind: "draft" as const,
  };
  if (grade) await ctx.db.patch("courseTaskGrades", grade._id, changes);
  else
    await ctx.db.insert("courseTaskGrades", {
      ...changes,
      taskId: task._id,
      classId: task.classId,
      studentId: recipient.studentId,
      recipientId: recipient._id,
    });
  return version;
}

export function projectGrade(
  result: Infer<typeof gradeResultValidator>,
  { scaleMax, maxPoints }: GradingConfiguration,
): Infer<typeof gradeViewValidator> {
  const { institutionalScale, points, comment, submissionRevision, updatedAt } =
    result;
  const view = {
    // Keep the old API in activity units without rounding away the new score.
    points: institutionalScale ? (points * maxPoints) / scaleMax : points,
    institutionalPoints: institutionalScale ? points : undefined,
    comment,
    submissionRevision,
    updatedAt,
  };
  if (result.source === "automatic") return { ...view, source: "automatic" };
  return {
    ...view,
    authorId: result.authorId,
    ...(result.source === undefined ? {} : { source: result.source }),
  };
}

export const gradeEditorStateValidator = v.object({
  grading: v.union(gradingConfigurationValidator, v.null()),
  version: v.number(),
  draft: v.union(gradeViewValidator, v.null()),
  published: v.union(gradeViewValidator, v.null()),
  needsReview: v.boolean(),
  cutPublished: v.optional(v.literal(true)),
  availableAt: v.optional(v.number()),
});

export async function hasTaskGrades(ctx: QueryCtx, taskId: Id<"courseTasks">) {
  const grade = await ctx.db
    .query("courseTaskGrades")
    .withIndex("by_taskId_and_studentId", (q) => q.eq("taskId", taskId))
    .first();
  return grade !== null;
}

export function findTaskGrade(
  ctx: QueryCtx,
  taskId: Id<"courseTasks">,
  studentId: Id<"users">,
) {
  return ctx.db
    .query("courseTaskGrades")
    .withIndex("by_taskId_and_studentId", (q) =>
      q.eq("taskId", taskId).eq("studentId", studentId),
    )
    .unique();
}

type PublishedCell = Doc<"courseGradebookPublicationResults">["cells"][number];

export function matchesPublishedGrade(
  row: Doc<"courseTaskGrades"> | Doc<"courseGradebookGrades">,
  cell: PublishedCell,
) {
  if ("columnId" in row)
    return row.points === cell.points && row.comment === cell.comment;
  if (row.version === cell.version) return true;
  const grade = row.draft ?? row.published;
  if (!grade) return false;
  return (
    grade.submissionRevision === cell.submissionRevision &&
    grade.comment === cell.comment &&
    !!grade.institutionalScale === (cell.institutionalPoints !== undefined) &&
    grade.points === (cell.institutionalPoints ?? cell.points) &&
    (grade.source === "automatic") === !!cell.automatic &&
    (grade.source === "no_attempt") === !!cell.noAttempt &&
    grade.quizScores?.length === cell.quizPoints?.length &&
    (!grade.quizScores ||
      grade.quizScores.every(
        (score, i) => score.points === cell.quizPoints?.[i],
      ))
  );
}

export function taskGradeContent(grade: Infer<typeof gradeResultValidator>) {
  return {
    points: grade.points,
    comment: grade.comment,
    institutionalScale: grade.institutionalScale,
    submissionRevision: grade.submissionRevision,
    quizScores: grade.quizScores,
    source: grade.source,
  };
}

export function individualDraft(grade: Doc<"courseTaskGrades">) {
  const { draft, published } = grade;
  if (
    draft &&
    published &&
    compareValues(taskGradeContent(draft), taskGradeContent(published)) === 0
  )
    return undefined;
  return draft;
}

function taskGradeDraft(
  grade: Doc<"courseTaskGrades"> | null,
  cutPublished: boolean,
  cell?: PublishedCell,
) {
  if (!grade) return undefined;
  if (!cutPublished) return individualDraft(grade);
  if (cell && matchesPublishedGrade(grade, cell)) return undefined;
  return grade.draft ?? grade.published;
}

export function projectGradeEditorState(
  task: Pick<Doc<"courseTasks">, "kind" | "quiz" | "dueAt" | "grading">,
  grade: Doc<"courseTaskGrades"> | null,
  submissionRevision: number,
  canManage: boolean,
  cut?: Awaited<ReturnType<typeof getTaskCutGrade>>,
) {
  const { grading } = task;
  const cell = cut?.cell;
  const draft = taskGradeDraft(grade, !!cut, cell);
  const scheduled =
    !cut && task.kind === "quiz" && !areQuizResultsAvailable(task);
  const published: Infer<typeof gradeViewValidator> | null =
    cut && cell && cell.points !== null && cell.submissionRevision !== undefined
      ? {
          points: cell.points,
          institutionalPoints: cell.institutionalPoints,
          comment: cell.comment,
          submissionRevision: cell.submissionRevision,
          updatedAt: cut.publishedAt,
          ...(cell.automatic
            ? { source: "automatic" as const }
            : {
                authorId: cut.publishedBy,
                ...(cell.noAttempt && { source: "no_attempt" as const }),
              }),
        }
      : !cut && (canManage || !scheduled) && grade?.published && grading
        ? projectGrade(grade.published, grading)
        : null;
  if (published && !cell && !canManage && task.kind === "quiz")
    published.updatedAt = Math.max(
      published.updatedAt,
      task.quiz?.closedAt ?? 0,
    );
  return {
    grading: grading ?? null,
    version: canManage ? (grade?.version ?? 0) : 0,
    draft: canManage && draft && grading ? projectGrade(draft, grading) : null,
    published,
    needsReview:
      !!published && published.submissionRevision !== submissionRevision,
    ...(canManage && cut ? { cutPublished: true as const } : {}),
    ...(scheduled ? { availableAt: task.dueAt } : {}),
  };
}

export async function getCourseGradingSchool(
  ctx: QueryCtx | MutationCtx,
  course: Doc<"classes">,
) {
  const [campus, curriculum] = await Promise.all([
    course.campusId ? ctx.db.get("campuses", course.campusId) : null,
    ctx.db.get("curriculums", course.curriculumId),
  ]);
  const schoolId = campus?.schoolId ?? curriculum?.schoolId;
  const school = schoolId ? await ctx.db.get("schools", schoolId) : null;
  if (!school) throw new ConvexError("INSTITUTION_NOT_FOUND");
  return school;
}

export async function getCourseGradingPolicy(
  ctx: QueryCtx | MutationCtx,
  course: Doc<"classes">,
) {
  const school = await getCourseGradingSchool(ctx, course);
  return school.gradingPolicy ?? DEFAULT_GRADING_POLICY;
}

export async function resolveTaskGrading(
  ctx: MutationCtx,
  course: Doc<"classes">,
  requested: { maxPoints: number } | null | undefined,
  task?: Doc<"courseTasks">,
) {
  if (requested === undefined) return task?.grading;
  // Keep the historical scale even when the institution's defaults change.
  if (requested && requested.maxPoints === task?.grading?.maxPoints)
    return task.grading;
  if (task && (await hasTaskGrades(ctx, task._id)))
    throw new ConvexError("TASK_GRADING_LOCKED");
  if (requested === null) return undefined;
  const policy = await getCourseGradingPolicy(ctx, course);
  if (
    requested.maxPoints <= 0 ||
    !isValidPoints(requested.maxPoints, 1_000_000, policy.decimalPlaces)
  )
    throw new ConvexError("INVALID_TASK_GRADING");
  const passingPercentage = task?.grading
    ? task.grading.passingPercentage
    : policy.passingPercentage;
  return {
    maxPoints: requested.maxPoints,
    scaleMax: policy.scaleMax,
    decimalPlaces: policy.decimalPlaces,
    ...(passingPercentage === undefined ? {} : { passingPercentage }),
  };
}
