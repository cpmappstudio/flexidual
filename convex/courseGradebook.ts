import { ConvexError, v, type Infer } from "convex/values";
import { query, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { getCurrentUserOrThrow } from "./users";
import { requireTaskManager } from "./model/courseTaskAccess";
import { isActiveStudentEnrolled } from "./model/enrollments";
import { getCoursePeriodGroups } from "./model/academicPeriodGroups";
import { getCourseGradingPolicy } from "./model/grading";
import { projectTaskGradebookCell } from "./model/gradebookPublication";
import { areQuizResultsAvailable } from "../lib/course-quizzes";
import { getCourseGradingWeights } from "./model/gradingWeights";
import { getClassTimeZone } from "./model/timeZone";
import { getGradebookEntries } from "./model/gradebookColumns";
import { isValidPoints } from "../lib/grading";
import { getGradingCategories } from "../lib/grading-weights";
import {
  gradebookResponseValidator,
  gradebookCellRequest,
  gradebookCellValidator,
} from "./model/gradebook";
import { completeGradebookReport } from "../lib/gradebook-report";
import {
  GRADEBOOK_CELL_BUDGET,
  GRADEBOOK_PAGE_SIZE,
  MAX_GRADEBOOK_ACTIVITIES,
} from "../lib/gradebook";
import { academicPeriodGroupForDate } from "../lib/academic-period-groups";
import { dateInTimeZone } from "../lib/time-zone";

type Response = Infer<typeof gradebookResponseValidator>;

// Reserve about 4 MiB for validation; one maximum-size quiz still fits on its own.
const QUIZ_QUESTION_READ_BUDGET = 32;
const LIGHT_CELL_READ_COST = 0.1;

const reportArgsValidator = v.object({
  classId: v.id("classes"),
  groupId: v.optional(v.union(v.string(), v.null())),
  studentIds: v.array(v.id("users")),
  pageIndex: v.number(),
  now: v.number(),
});

export async function getCourseGradebookReport(
  ctx: QueryCtx,
  args: Infer<typeof reportArgsValidator>,
): Promise<Response> {
  const user = await getCurrentUserOrThrow(ctx);
  const course = await requireTaskManager(ctx, args.classId, user._id);
  if (
    !Number.isSafeInteger(args.pageIndex) ||
    args.pageIndex < 0 ||
    !Number.isFinite(args.now) ||
    Math.abs(args.now) > 8.64e15
  )
    throw new ConvexError("INVALID_GRADEBOOK_PAGE");
  const [configuration, policy, weighting] = await Promise.all([
    getCoursePeriodGroups(ctx, course),
    getCourseGradingPolicy(ctx, course),
    getCourseGradingWeights(ctx, course),
  ]);
  const timeZone =
    configuration?.timeZone ?? (await getClassTimeZone(ctx, course)) ?? "UTC";
  const groups =
    configuration?.groups.map(({ id, name }) => ({ id, name })) ?? [];
  const ungrouped = configuration
    ? await getGradebookEntries(ctx, course._id, undefined, 1)
    : undefined;
  const ungroupedAvailable = Boolean(
    ungrouped && (ungrouped.tasks.length || ungrouped.columns.length),
  );
  const defaultGroupId = configuration
    ? (academicPeriodGroupForDate(
        configuration,
        dateInTimeZone(args.now, timeZone),
      ) ??
      groups[0]?.id ??
      null)
    : null;
  const groupId =
    args.groupId === null && ungroupedAvailable
      ? null
      : groups.some((group) => group.id === args.groupId)
        ? args.groupId!
        : defaultGroupId;
  const { tasks, columns } = await getGradebookEntries(
    ctx,
    course._id,
    groupId ?? undefined,
  );
  const base = {
    groups,
    groupId,
    periodName: course.academicYear ?? null,
    ungroupedAvailable,
    timeZone,
    policy,
    weights: weighting.weights,
    cellBatches: [],
    cells: [],
  };
  if (tasks.length + columns.length > MAX_GRADEBOOK_ACTIVITIES)
    return {
      ...base,
      activities: [],
      rows: [],
      pageIndex: 0,
      pageSize: GRADEBOOK_PAGE_SIZE,
      hasNext: false,
      tooManyActivities: true,
    };
  const categories = new Map(
    getGradingCategories(weighting.weights).map((row) => [
      row.category,
      row.name,
    ]),
  );
  const activities: Response["activities"] = [
    ...tasks.map((task) => ({
      id: task._id,
      title: task.title,
      quiz: task.kind === "quiz",
      released: task.releasedAt !== undefined,
      category: task.gradingCategory,
      startAt: task.availableAt ?? task.releasedAt ?? task._creationTime,
      dueAt: task.dueAt,
      maxPoints: task.grading!.maxPoints,
      decimalPlaces: task.grading!.decimalPlaces,
    })),
    ...columns.map((column) => ({
      id: column._id,
      title: column.title,
      quiz: false as const,
      manual: true as const,
      category: column.category,
      categoryName: categories.get(column.category),
      startAt: column.createdAt,
      maxPoints: column.grading.maxPoints,
      decimalPlaces: column.grading.decimalPlaces,
      grading: column.grading,
      version: column.version,
    })),
  ];
  activities.sort((a, b) => a.startAt - b.startAt || a.id.localeCompare(b.id));
  const pageSize = Math.max(
    1,
    Math.min(
      GRADEBOOK_PAGE_SIZE,
      Math.floor(GRADEBOOK_CELL_BUDGET / Math.max(activities.length, 1)),
    ),
  );
  const roster = [...new Set(args.studentIds)];
  const pageIndex = Math.min(
    args.pageIndex,
    Math.max(0, Math.ceil(roster.length / pageSize) - 1),
  );
  const offset = pageIndex * pageSize;
  const page = roster.slice(offset, offset + pageSize);
  const enrolled = [];
  for (const studentId of page)
    if (await isActiveStudentEnrolled(ctx, course, studentId))
      enrolled.push(studentId);
  const costs = await quizReadCosts(ctx, tasks);
  const batches: Infer<typeof gradebookCellRequest>[][] = [];
  let cost = 0;
  for (const studentId of enrolled)
    for (const activity of activities) {
      const next = costs.get(activity.id) ?? LIGHT_CELL_READ_COST;
      if (
        !batches.length ||
        (cost + next > QUIZ_QUESTION_READ_BUDGET && batches.at(-1)!.length)
      ) {
        batches.push([]);
        cost = 0;
      }
      batches.at(-1)!.push({ studentId, activityId: activity.id });
      cost += next;
    }
  const first = batches.shift() ?? [];
  const cells = await readCells(ctx, course, first, costs);
  const rows = enrolled.map((studentId) => ({
    studentId,
    scores: {},
    total: {
      percentage: null,
      grade: null,
      provisional: true,
      reason: "empty" as const,
    },
  }));
  return completeGradebookReport(
    {
      ...base,
      activities,
      cells,
      cellBatches: batches,
      rows,
      pageIndex,
      pageSize,
      hasNext: offset + pageSize < roster.length,
      tooManyActivities: false,
    },
    [],
  );
}

export const get = query({
  args: reportArgsValidator.fields,
  returns: gradebookResponseValidator,
  handler: getCourseGradebookReport,
});

// A question and its answer can together use about 128 KiB at the allowed text limits.
async function quizReadCosts(ctx: QueryCtx, tasks: Doc<"courseTasks">[]) {
  const costs = new Map<string, number>();
  for (const task of tasks)
    if (task.kind === "quiz") {
      const last = await ctx.db
        .query("courseQuizQuestions")
        .withIndex("by_taskId_and_order", (q) => q.eq("taskId", task._id))
        .order("desc")
        .first();
      costs.set(task._id, Math.max(1, (last?.order ?? 0) + 1));
    }
  return costs;
}

async function readCells(
  ctx: QueryCtx,
  course: Doc<"classes">,
  cells: Infer<typeof gradebookCellRequest>[],
  knownCosts?: Map<string, number>,
) {
  if (cells.length > GRADEBOOK_CELL_BUDGET)
    throw new ConvexError("INVALID_GRADEBOOK_PAGE");
  const records = new Map<
    string,
    Doc<"courseTasks"> | Doc<"courseGradebookColumns">
  >();
  for (const { activityId } of cells)
    if (!records.has(activityId)) {
      const record = await ctx.db.get(activityId);
      if (!record || record.classId !== course._id)
        throw new ConvexError("INVALID_GRADEBOOK_PAGE");
      records.set(activityId, record);
    }
  const tasks = [...records.values()].filter(
    (r): r is Doc<"courseTasks"> => !("category" in r),
  );
  const costs = knownCosts ?? (await quizReadCosts(ctx, tasks));
  const cost = cells.reduce(
    (n, cell) => n + (costs.get(cell.activityId) ?? LIGHT_CELL_READ_COST),
    0,
  );
  if (
    cells.length > GRADEBOOK_CELL_BUDGET ||
    (cost > QUIZ_QUESTION_READ_BUDGET && cells.length > 1)
  )
    throw new ConvexError("INVALID_GRADEBOOK_PAGE");
  for (const studentId of new Set(cells.map((c) => c.studentId)))
    if (!(await isActiveStudentEnrolled(ctx, course, studentId)))
      throw new ConvexError("INVALID_STUDENT");
  const questions = new Map<
    Id<"courseTasks">,
    Promise<Doc<"courseQuizQuestions">[]>
  >();
  return Promise.all(
    cells.map(async ({ studentId, activityId }) => {
      const record = records.get(activityId)!;
      if (!("category" in record)) {
        const task = record;
        if (!task.grading || task.isDraft)
          throw new ConvexError("INVALID_GRADEBOOK_PAGE");
        const [recipient, gradeRecord] = await Promise.all([
          ctx.db
            .query("courseTaskRecipients")
            .withIndex("by_taskId_and_studentId", (q) =>
              q.eq("taskId", task._id).eq("studentId", studentId),
            )
            .unique(),
          ctx.db
            .query("courseTaskGrades")
            .withIndex("by_taskId_and_studentId", (q) =>
              q.eq("taskId", task._id).eq("studentId", studentId),
            )
            .unique(),
        ]);
        const cell = await projectTaskGradebookCell(ctx, {
          activity: {
            id: task._id,
            quiz: task.kind === "quiz",
            grading: task.grading!,
          },
          task,
          recipient,
          grade: gradeRecord,
          questions,
        });
        return {
          studentId,
          activityId: task._id,
          score: {
            points: cell.points,
            comment: cell.comment,
            assigned: cell.assigned,
            hasDraft: !!recipient && gradeRecord?.draft !== undefined,
            needsReview: cell.issue === "submission_changed",
            issue: cell.issue,
            ...(task.kind === "quiz" && !areQuizResultsAvailable(task)
              ? { availableAt: task.dueAt }
              : {}),
          },
          contribution: {
            category: task.gradingCategory,
            points: cell.institutionalPoints ?? cell.points,
            maxPoints:
              cell.institutionalPoints === undefined
                ? task.grading!.maxPoints
                : task.grading!.scaleMax,
            assigned: cell.assigned,
          },
        };
      }
      const column = record;
      const grade = await ctx.db
        .query("courseGradebookGrades")
        .withIndex("by_columnId_and_studentId", (q) =>
          q.eq("columnId", column._id).eq("studentId", studentId),
        )
        .unique();
      return {
        studentId,
        activityId: column._id,
        score: {
          points: grade?.points ?? null,
          comment: grade?.comment,
          assigned: true,
          hasDraft: grade !== null,
          needsReview: false,
          issue:
            grade?.points === undefined
              ? "pending"
              : !isValidPoints(
                    grade.points,
                    column.grading.maxPoints,
                    column.grading.decimalPlaces,
                  )
                ? "invalid"
                : undefined,
          version: grade?.version ?? 0,
        },
        contribution: {
          category: column.category,
          points: grade?.points ?? null,
          maxPoints: column.grading.maxPoints,
          assigned: true,
        },
      };
    }),
  );
}

export const getCells = query({
  args: { classId: v.id("classes"), cells: v.array(gradebookCellRequest) },
  returns: v.array(gradebookCellValidator),
  handler: async (ctx, { classId, cells }) => {
    const user = await getCurrentUserOrThrow(ctx);
    const course = await requireTaskManager(ctx, classId, user._id);
    return readCells(ctx, course, cells);
  },
});
