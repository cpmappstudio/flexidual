import { ConvexError, v } from "convex/values";
import { query } from "./_generated/server";
import { mutation, internalMutation } from "./functions";
import { internal } from "./_generated/api";
import schema from "./schema";
import type { QueryCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { getCurrentUserOrThrow } from "./users";
import {
  requireOpenCourse,
  requireTaskManager,
} from "./model/courseTaskAccess";
import { isActiveStudentEnrolled } from "./model/enrollments";
import {
  getCourseGradingPolicy,
  getCourseGradingSchool,
  gradingConfigurationValidator,
  resolveTaskGrading,
} from "./model/grading";
import { getCourseGradingWeights } from "./model/gradingWeights";
import {
  getCoursePeriodGroups,
  resolveTaskAcademicPeriodGroup,
  taskAcademicPeriodGroupSelectionValidator,
} from "./model/academicPeriodGroups";
import { getGradebookEntries } from "./model/gradebookColumns";
import { getGradingCategories } from "../lib/grading-weights";
import { isValidPoints, sameGradingConfiguration } from "../lib/grading";
import {
  acceptsFinalGrade,
  FINAL_GRADE_CATEGORY,
  GRADEBOOK_CELL_BUDGET,
  MAX_GRADEBOOK_ACTIVITIES,
} from "../lib/gradebook";

const definition = {
  title: v.string(),
  category: v.string(),
  maxPoints: v.number(),
  academicPeriodGroup: v.optional(taskAcademicPeriodGroupSelectionValidator),
  expectedGrading: gradingConfigurationValidator,
};

function validateOperation(operationId: string, version = 0) {
  if (
    !operationId.trim() ||
    operationId.length > 100 ||
    !Number.isSafeInteger(version) ||
    version < 0 ||
    version >= Number.MAX_SAFE_INTEGER
  )
    throw new ConvexError("INVALID_GRADEBOOK_REQUEST");
}

async function target(ctx: QueryCtx, columnId: Id<"courseGradebookColumns">) {
  const user = await getCurrentUserOrThrow(ctx);
  const column = await ctx.db.get("courseGradebookColumns", columnId);
  if (!column) throw new ConvexError("GRADEBOOK_COLUMN_NOT_FOUND");
  const course = await requireTaskManager(ctx, column.classId, user._id);
  return { user, column, course };
}

async function validateCategory(
  ctx: QueryCtx,
  course: Parameters<typeof getCourseGradingWeights>[1],
  category: string,
) {
  const { weights } = await getCourseGradingWeights(ctx, course);
  if (
    !weights ||
    !getGradingCategories(weights).some((row) => row.category === category)
  )
    throw new ConvexError("GRADEBOOK_CATEGORY_CHANGED");
}

async function hasGrades(
  ctx: QueryCtx,
  columnId: Id<"courseGradebookColumns">,
) {
  return !!(await ctx.db
    .query("courseGradebookGrades")
    .withIndex("by_columnId_and_studentId", (q) => q.eq("columnId", columnId))
    .first());
}

export const get = query({
  args: {
    columnId: v.id("courseGradebookColumns"),
    studentId: v.optional(v.id("users")),
  },
  returns: v.union(
    v.null(),
    v.object({
      column: schema.tables.courseGradebookColumns.validator.extend({
        _id: v.id("courseGradebookColumns"),
        _creationTime: v.number(),
      }),
      locked: v.boolean(),
      grade: v.optional(
        v.object({
          points: v.union(v.number(), v.null()),
          comment: v.optional(v.string()),
          version: v.number(),
        }),
      ),
    }),
  ),
  handler: async (ctx, { columnId, studentId }) => {
    const user = await getCurrentUserOrThrow(ctx);
    const column = await ctx.db.get("courseGradebookColumns", columnId);
    if (!column) return null;
    await requireTaskManager(ctx, column.classId, user._id);
    const grade = studentId
      ? await ctx.db
          .query("courseGradebookGrades")
          .withIndex("by_columnId_and_studentId", (q) =>
            q.eq("columnId", columnId).eq("studentId", studentId),
          )
          .unique()
      : undefined;
    return {
      column,
      locked: await hasGrades(ctx, columnId),
      ...(studentId
        ? {
            grade: {
              points: grade?.points ?? null,
              comment: grade?.comment,
              version: grade?.version ?? 0,
            },
          }
        : {}),
    };
  },
});

export const create = mutation({
  args: { ...definition, classId: v.id("classes"), operationId: v.string() },
  returns: v.id("courseGradebookColumns"),
  handler: async (ctx, args) => {
    const user = await getCurrentUserOrThrow(ctx);
    const course = await requireTaskManager(ctx, args.classId, user._id);
    validateOperation(args.operationId);
    const title = args.title.trim();
    if (!title || title.length > 160)
      throw new ConvexError("INVALID_GRADEBOOK_TITLE");
    const existing = await ctx.db
      .query("courseGradebookColumns")
      .withIndex("by_classId_and_operationId", (q) =>
        q.eq("classId", course._id).eq("operationId", args.operationId),
      )
      .unique();
    if (existing) {
      if (
        existing.createdBy !== user._id ||
        existing.title !== title ||
        existing.category !== args.category ||
        !sameGradingConfiguration(existing.grading, args.expectedGrading) ||
        existing.grading.maxPoints !== args.maxPoints ||
        existing.academicPeriodGroup?.groupId !==
          args.academicPeriodGroup?.groupId ||
        existing.academicPeriodGroup?.periodId !==
          args.academicPeriodGroup?.periodId
      )
        throw new ConvexError("INVALID_GRADEBOOK_REQUEST");
      return existing._id;
    }
    await requireOpenCourse(ctx, course, Date.now());
    await validateCategory(ctx, course, args.category);
    const grading = await resolveTaskGrading(ctx, course, {
      maxPoints: args.maxPoints,
    });
    if (!sameGradingConfiguration(grading, args.expectedGrading))
      throw new ConvexError("TASK_GRADING_CHANGED");
    const academicPeriodGroup = await resolveTaskAcademicPeriodGroup(
      ctx,
      course,
      true,
      args.academicPeriodGroup,
    );
    const { tasks, columns } = await getGradebookEntries(
      ctx,
      course._id,
      academicPeriodGroup?.groupId,
    );
    if (tasks.length + columns.length >= MAX_GRADEBOOK_ACTIVITIES)
      throw new ConvexError("GRADEBOOK_COLUMN_LIMIT");
    const school = await getCourseGradingSchool(ctx, course);
    return await ctx.db.insert("courseGradebookColumns", {
      classId: course._id,
      schoolId: school._id,
      title,
      category: args.category,
      grading: grading!,
      academicPeriodGroup,
      version: 0,
      operationId: args.operationId,
      createdBy: user._id,
      createdAt: Date.now(),
    });
  },
});

// Records the grade of a whole cut in one step, without activities or categories.
export const saveFinalGrades = mutation({
  args: {
    classId: v.id("classes"),
    groupId: v.string(),
    title: v.string(),
    grades: v.array(v.object({ studentId: v.id("users"), points: v.number() })),
  },
  returns: v.null(),
  handler: async (ctx, { classId, groupId, title: name, grades }) => {
    const user = await getCurrentUserOrThrow(ctx);
    const course = await requireTaskManager(ctx, classId, user._id);
    await requireOpenCourse(ctx, course, Date.now());
    const title = name.trim();
    if (!title || title.length > 160)
      throw new ConvexError("INVALID_GRADEBOOK_TITLE");
    const configuration = await getCoursePeriodGroups(ctx, course);
    if (
      !configuration?.groups.some(
        (group) => group.id === groupId && acceptsFinalGrade(group),
      )
    )
      throw new ConvexError("INVALID_TASK_PERIOD_GROUP");
    const { tasks, columns } = await getGradebookEntries(
      ctx,
      classId,
      groupId,
      1,
    );
    if (tasks.length || columns.length)
      throw new ConvexError("GRADEBOOK_CHANGED");
    if (
      !grades.length ||
      grades.length > GRADEBOOK_CELL_BUDGET ||
      new Set(grades.map(({ studentId }) => studentId)).size !== grades.length
    )
      throw new ConvexError("INVALID_GRADEBOOK_REQUEST");
    const [policy, school] = await Promise.all([
      getCourseGradingPolicy(ctx, course),
      getCourseGradingSchool(ctx, course),
    ]);
    const grading = (await resolveTaskGrading(ctx, course, {
      maxPoints: policy.scaleMax,
    }))!;
    const operationId = `final:${groupId}`;
    const now = Date.now();
    const columnId = await ctx.db.insert("courseGradebookColumns", {
      classId,
      schoolId: school._id,
      title,
      category: FINAL_GRADE_CATEGORY,
      grading,
      academicPeriodGroup: { periodId: configuration.periodId, groupId },
      version: 0,
      operationId,
      createdBy: user._id,
      createdAt: now,
    });
    for (const { studentId, points } of grades) {
      if (!(await isActiveStudentEnrolled(ctx, course, studentId)))
        throw new ConvexError("INVALID_STUDENT");
      if (!isValidPoints(points, grading.maxPoints, grading.decimalPlaces))
        throw new ConvexError("INVALID_TASK_GRADE");
      await ctx.db.insert("courseGradebookGrades", {
        columnId,
        classId,
        studentId,
        points,
        version: 1,
        operationId,
        updatedBy: user._id,
        updatedAt: now,
      });
    }
    return null;
  },
});

export const update = mutation({
  args: {
    ...definition,
    columnId: v.id("courseGradebookColumns"),
    expectedVersion: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { column, course } = await target(ctx, args.columnId);
    if (
      !Number.isSafeInteger(args.expectedVersion) ||
      args.expectedVersion !== column.version
    )
      throw new ConvexError("GRADEBOOK_CHANGED");
    const title = args.title.trim();
    if (!title || title.length > 160)
      throw new ConvexError("INVALID_GRADEBOOK_TITLE");
    const sameGroup =
      column.academicPeriodGroup?.periodId ===
        args.academicPeriodGroup?.periodId &&
      column.academicPeriodGroup?.groupId === args.academicPeriodGroup?.groupId;
    const changed =
      !sameGroup ||
      column.category !== args.category ||
      column.grading.maxPoints !== args.maxPoints;
    if (changed && (await hasGrades(ctx, column._id)))
      throw new ConvexError("GRADEBOOK_COLUMN_LOCKED");
    await validateCategory(ctx, course, args.category);
    const grading =
      column.grading.maxPoints === args.maxPoints
        ? column.grading
        : await resolveTaskGrading(ctx, course, { maxPoints: args.maxPoints });
    if (!sameGradingConfiguration(grading, args.expectedGrading))
      throw new ConvexError("TASK_GRADING_CHANGED");
    const academicPeriodGroup = sameGroup
      ? column.academicPeriodGroup
      : await resolveTaskAcademicPeriodGroup(
          ctx,
          course,
          true,
          args.academicPeriodGroup,
        );
    if (!sameGroup) {
      const { tasks, columns } = await getGradebookEntries(
        ctx,
        course._id,
        academicPeriodGroup?.groupId,
      );
      if (tasks.length + columns.length >= MAX_GRADEBOOK_ACTIVITIES)
        throw new ConvexError("GRADEBOOK_COLUMN_LIMIT");
    }
    await ctx.db.patch("courseGradebookColumns", column._id, {
      title,
      category: args.category,
      grading,
      academicPeriodGroup,
      version: column.version + 1,
    });
    return null;
  },
});

export const remove = mutation({
  args: {
    columnId: v.id("courseGradebookColumns"),
    expectedVersion: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { column } = await target(ctx, args.columnId);
    if (column.version !== args.expectedVersion)
      throw new ConvexError("GRADEBOOK_CHANGED");
    if (await hasGrades(ctx, column._id))
      throw new ConvexError("GRADEBOOK_COLUMN_LOCKED");
    await ctx.db.delete("courseGradebookColumns", column._id);
    return null;
  },
});

export const saveGrade = mutation({
  args: {
    columnId: v.id("courseGradebookColumns"),
    studentId: v.id("users"),
    points: v.union(v.number(), v.null()),
    comment: v.string(),
    expectedVersion: v.number(),
    expectedColumnVersion: v.number(),
    operationId: v.string(),
  },
  returns: v.number(),
  handler: async (ctx, args) => {
    const { column, course, user } = await target(ctx, args.columnId);
    validateOperation(args.operationId, args.expectedVersion);
    if (column.version !== args.expectedColumnVersion)
      throw new ConvexError("GRADEBOOK_CHANGED");
    if (!(await isActiveStudentEnrolled(ctx, course, args.studentId)))
      throw new ConvexError("INVALID_STUDENT");
    if (
      (args.points !== null &&
        !isValidPoints(
          args.points,
          column.grading.maxPoints,
          column.grading.decimalPlaces,
        )) ||
      args.comment.length > 2000
    )
      throw new ConvexError("INVALID_TASK_GRADE");
    const comment = args.comment.trim() || undefined;
    const points = args.points ?? undefined;
    const previous = await ctx.db
      .query("courseGradebookGrades")
      .withIndex("by_columnId_and_studentId", (q) =>
        q.eq("columnId", column._id).eq("studentId", args.studentId),
      )
      .unique();
    if (
      previous?.operationId === args.operationId &&
      previous.updatedBy === user._id
    ) {
      if (previous.points !== points || previous.comment !== comment)
        throw new ConvexError("INVALID_GRADEBOOK_REQUEST");
      return previous.version;
    }
    if ((previous?.version ?? 0) !== args.expectedVersion)
      throw new ConvexError("GRADEBOOK_CHANGED");
    if (!previous && points === undefined && comment === undefined) return 0;
    const version = (previous?.version ?? 0) + 1;
    const changes = {
      points,
      comment,
      version,
      operationId: args.operationId,
      updatedBy: user._id,
      updatedAt: Date.now(),
    };
    if (previous)
      await ctx.db.patch("courseGradebookGrades", previous._id, changes);
    else
      await ctx.db.insert("courseGradebookGrades", {
        ...changes,
        columnId: column._id,
        classId: course._id,
        studentId: args.studentId,
      });
    return version;
  },
});

export const removeByClass = internalMutation({
  args: { classId: v.id("classes") },
  returns: v.null(),
  handler: async (ctx, { classId }) => {
    if (await ctx.db.get("classes", classId)) return null;
    if (
      await ctx.db
        .query("courseGradebookGrades")
        .withIndex("by_classId", (q) => q.eq("classId", classId))
        .first()
    )
      throw new ConvexError("COURSE_HAS_GRADES");
    const columns = await ctx.db
      .query("courseGradebookColumns")
      .withIndex("by_classId_and_groupId", (q) => q.eq("classId", classId))
      .take(64);
    for (const column of columns)
      await ctx.db.delete("courseGradebookColumns", column._id);
    if (columns.length === 64)
      await ctx.scheduler.runAfter(
        0,
        internal.courseGradebookColumns.removeByClass,
        { classId },
      );
    return null;
  },
});
