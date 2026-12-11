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
    const activitiesFor = async (groupId: string | undefined, limit: number) =>
      (
        await Promise.all(
          [undefined, false].map((isDraft) =>
            ctx.db
              .query("courseTasks")
              .withIndex("by_classId_and_group_and_grading", (q) =>
                q
                  .eq("classId", course._id)
                  .eq("academicPeriodGroup.groupId", groupId)
                  .eq("isDraft", isDraft)
                  .gt("grading.maxPoints", 0),
              )
              .take(limit),
          ),
        )
      ).flat();
    const ungroupedAvailable =
      configuration !== undefined &&
      (await activitiesFor(undefined, 1)).length > 0;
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
    const tasks = await activitiesFor(
      groupId ?? undefined,
      MAX_GRADEBOOK_ACTIVITIES + 1,
    );
    const base = {
      groups,
      groupId,
      periodName: course.academicYear ?? null,
      ungroupedAvailable,
      timeZone,
      policy,
    };
    if (tasks.length > MAX_GRADEBOOK_ACTIVITIES)
      return {
        ...base,
        activities: [],
        rows: [],
        pageIndex: 0,
        pageSize: GRADEBOOK_PAGE_SIZE,
        hasNext: false,
        tooManyActivities: true,
      };
    tasks.sort(
      (a, b) =>
        (a.availableAt ?? a.releasedAt ?? a._creationTime) -
          (b.availableAt ?? b.releasedAt ?? b._creationTime) ||
        a._id.localeCompare(b._id),
    );
    const activities = tasks.map((task) => ({
      id: task._id,
      title: task.title,
      quiz: task.kind === "quiz",
      category: task.gradingCategory,
      startAt: task.availableAt ?? task.releasedAt ?? task._creationTime,
      dueAt: task.dueAt,
      maxPoints: task.grading!.maxPoints,
      decimalPlaces: task.grading!.decimalPlaces,
    }));
    const pageSize = Math.max(
      1,
      Math.min(
        GRADEBOOK_PAGE_SIZE,
        Math.floor(GRADEBOOK_CELL_BUDGET / Math.max(tasks.length, 1)),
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
        const cells = await Promise.all(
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
        );
        return {
          studentId,
          scores: Object.fromEntries(
            cells.map((cell) => [cell.id, cell.score]),
          ),
          total: calculateGradebookTotal(
            cells.map((cell) => cell.contribution),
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
