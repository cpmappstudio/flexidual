import { ConvexError, v, type Infer } from "convex/values";
import { query } from "./_generated/server";
import { getCurrentUserOrThrow } from "./users";
import { requireTaskManager } from "./model/courseTaskAccess";
import { isStudentEnrolled } from "./model/enrollments";
import { getCoursePeriodGroups } from "./model/academicPeriodGroups";
import {
  getCourseGradingPolicy,
  projectGradeEditorState,
} from "./model/grading";
import { getCourseGradingWeights } from "./model/gradingWeights";
import { getClassTimeZone } from "./model/timeZone";
import { getGradebookEntries } from "./model/gradebookColumns";
import { getGradingCategories } from "../lib/grading-weights";
import { gradebookResponseValidator } from "./model/gradebook";
import {
  calculateGradebookTotal,
  GRADEBOOK_CELL_BUDGET,
  GRADEBOOK_PAGE_SIZE,
  MAX_GRADEBOOK_ACTIVITIES,
} from "../lib/gradebook";
import { academicPeriodGroupForDate } from "../lib/academic-period-groups";
import { dateInTimeZone } from "../lib/time-zone";

type Response = Infer<typeof gradebookResponseValidator>;

export const get = query({
  args: {
    classId: v.id("classes"),
    groupId: v.optional(v.union(v.string(), v.null())),
    studentIds: v.array(v.id("users")),
    pageIndex: v.number(),
    now: v.number(),
  },
  returns: gradebookResponseValidator,
  handler: async (ctx, args): Promise<Response> => {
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
      ...(columns.length ? { manualPreview: true as const } : {}),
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
    activities.sort(
      (a, b) => a.startAt - b.startAt || a.id.localeCompare(b.id),
    );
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
    const rows = await Promise.all(
      page.map(async (studentId) => {
        if (!(await isStudentEnrolled(ctx, course, studentId))) return null;
        const [cells, manualCells] = await Promise.all([
          Promise.all(
            tasks.map(async (task) => {
              const [recipient, record] = await Promise.all([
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
              const grade = recipient ? record : null;
              const view = projectGradeEditorState(
                task,
                grade,
                recipient?.submissionRevision ?? 0,
                true,
              );
              return {
                id: task._id,
                score: {
                  points: view.published?.points ?? null,
                  comment: view.published?.comment,
                  assigned: recipient !== null,
                  hasDraft: view.draft !== null,
                  needsReview: view.needsReview,
                  availableAt: view.availableAt,
                },
                contribution: {
                  category: task.gradingCategory,
                  points: grade?.published?.points ?? null,
                  maxPoints: grade?.published?.institutionalScale
                    ? task.grading!.scaleMax
                    : task.grading!.maxPoints,
                  assigned: recipient !== null,
                },
              };
            }),
          ),
          Promise.all(
            columns.map(async (column) => {
              const grade = await ctx.db
                .query("courseGradebookGrades")
                .withIndex("by_columnId_and_studentId", (q) =>
                  q.eq("columnId", column._id).eq("studentId", studentId),
                )
                .unique();
              return {
                id: column._id,
                score: {
                  points: grade?.points ?? null,
                  comment: grade?.comment,
                  assigned: true,
                  hasDraft: grade !== null,
                  needsReview: false,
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
          ),
        ]);
        const allCells = [...cells, ...manualCells];
        return {
          studentId,
          scores: Object.fromEntries(
            allCells.map((cell) => [cell.id, cell.score]),
          ),
          total: calculateGradebookTotal(
            allCells.map((cell) => cell.contribution),
            weighting.weights,
            policy,
          ),
        };
      }),
    );
    return {
      ...base,
      activities,
      rows: rows.flatMap((row) => (row ? [row] : [])),
      pageIndex,
      pageSize,
      hasNext: offset + pageSize < roster.length,
      tooManyActivities: false,
    };
  },
});
