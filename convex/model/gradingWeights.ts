import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import {
  isPlatformGradingCategory,
  isValidGradingWeights,
  sameGradingWeights,
  getGradingCategories,
  type GradingCategory,
  type GradingWeights,
} from "../../lib/grading-weights";
import { getCourseGradingSchool, hasTaskGrades } from "./grading";

// An activity stores the id of one of its course's categories. The list belongs
// to the course, so membership is checked when the activity is written.
export const gradingCategoryValidator = v.string();
export const gradingWeightsValidator = v.array(
  v.object({
    category: v.string(),
    name: v.optional(v.string()),
    weightBps: v.number(),
  }),
);
export const gradingWeightsFields = {
  gradingWeights: v.optional(gradingWeightsValidator),
  gradingWeightsVersion: v.optional(v.number()),
};

export function validateGradingWeights(weights: GradingWeights) {
  if (!isValidGradingWeights(weights))
    throw new ConvexError("INVALID_GRADING_WEIGHTS");
}

export function gradingWeightsUpdate(
  current: {
    gradingWeights?: GradingWeights;
    gradingWeightsVersion?: number;
  },
  requested: GradingWeights | null | undefined,
  expectedVersion?: number,
  replaceCategories = false,
): { gradingWeights?: GradingWeights; gradingWeightsVersion?: number } {
  if (requested === undefined) return {};
  if (requested !== null) validateGradingWeights(requested);
  if (
    typeof expectedVersion !== "number" ||
    !Number.isSafeInteger(expectedVersion) ||
    expectedVersion < 0 ||
    expectedVersion >= Number.MAX_SAFE_INTEGER
  )
    throw new ConvexError("INVALID_GRADING_WEIGHTS_VERSION");
  if (sameGradingWeights(current.gradingWeights, requested)) return {};
  if ((current.gradingWeightsVersion ?? 0) !== expectedVersion)
    throw new ConvexError("GRADING_WEIGHTS_CHANGED");
  if (requested && !replaceCategories) {
    const next = new Set(requested.map((row) => row.category));
    // Older editors serialize only platform percentages, losing custom rows.
    if (
      current.gradingWeights?.some(
        (row) =>
          !isPlatformGradingCategory(row.category) && !next.has(row.category),
      )
    )
      throw new ConvexError("GRADING_WEIGHTS_CHANGED");
  }
  return {
    gradingWeights: requested ?? undefined,
    gradingWeightsVersion: expectedVersion + 1,
  };
}

export async function getCourseGradingWeights(
  ctx: QueryCtx,
  course: Doc<"classes">,
) {
  const school = await getCourseGradingSchool(ctx, course);
  return {
    weights: course.gradingWeights ?? school.gradingWeights ?? null,
    institutionalWeights: school.gradingWeights ?? null,
    overridden: course.gradingWeights !== undefined,
    version: course.gradingWeightsVersion ?? 0,
  };
}

async function assertCourseGradingCategory(
  ctx: QueryCtx,
  course: Doc<"classes">,
  category: string,
) {
  const { weights } = await getCourseGradingWeights(ctx, course);
  if (!getGradingCategories(weights).some((row) => row.category === category))
    throw new ConvexError("GRADING_CATEGORY_CHANGED");
}

// An activity that starts being graded takes a category of its course. Without
// configured weights there is nothing to choose from, so its format decides.
export async function resolveTaskGradingCategory(
  ctx: MutationCtx,
  course: Doc<"classes">,
  requested: string | null | undefined,
  gradable: boolean,
  fallback: GradingCategory,
  task?: Doc<"courseTasks">,
) {
  if (requested && !gradable) throw new ConvexError("TASK_NOT_GRADABLE");
  const category = gradable
    ? requested === undefined
      ? task?.gradingCategory
      : (requested ?? undefined)
    : undefined;
  if (
    task?.gradingCategory !== undefined &&
    category !== task.gradingCategory &&
    (await hasTaskGrades(ctx, task._id))
  )
    throw new ConvexError("TASK_GRADING_CATEGORY_LOCKED");
  if (category === undefined || category === task?.gradingCategory) {
    if (!gradable || task?.grading) return category;
    const { weights } = await getCourseGradingWeights(ctx, course);
    if (weights) throw new ConvexError("GRADING_CATEGORY_REQUIRED");
    return fallback;
  }
  await assertCourseGradingCategory(ctx, course, category);
  return category;
}

// A category change affects totals, never the submission format or the saved scores.
export async function setTaskCategory(
  ctx: MutationCtx,
  course: Doc<"classes">,
  task: Doc<"courseTasks">,
  category: string,
) {
  if (task.isDraft || !task.grading)
    throw new ConvexError("INVALID_GRADEBOOK_REQUEST");
  if (task.gradingCategory === category) return;
  await assertCourseGradingCategory(ctx, course, category);
  await ctx.db.patch("courseTasks", task._id, {
    gradingCategory: category,
    updatedAt: Math.max(Date.now(), task.updatedAt + 1),
  });
}

export async function assertCourseCategoriesRetained(
  ctx: MutationCtx,
  course: Doc<"classes">,
  requested: GradingWeights | null | undefined,
) {
  if (requested === undefined) return;
  const current = await getCourseGradingWeights(ctx, course);
  const next = new Set(
    getGradingCategories(requested ?? current.institutionalWeights).map(
      (row) => row.category,
    ),
  );
  for (const row of current.weights ?? []) {
    if (next.has(row.category)) continue;
    if (
      (await ctx.db
        .query("courseGradebookColumns")
        .withIndex("by_classId_and_category", (q) =>
          q.eq("classId", course._id).eq("category", row.category),
        )
        .first()) ||
      (await ctx.db
        .query("courseTasks")
        .withIndex("by_gradingCategory_and_classId", (q) =>
          q.eq("gradingCategory", row.category).eq("classId", course._id),
        )
        .first())
    )
      throw new ConvexError("GRADING_CATEGORY_IN_USE");
  }
}

export async function assertInstitutionCategoriesRetained(
  ctx: MutationCtx,
  school: Doc<"schools">,
  requested: GradingWeights,
) {
  const next = new Set(
    getGradingCategories(requested).map((row) => row.category),
  );
  for (const row of school.gradingWeights ?? []) {
    if (next.has(row.category)) continue;
    const finders = [
      (after?: Id<"classes">) =>
        ctx.db
          .query("courseGradebookColumns")
          .withIndex("by_schoolId_and_category_and_classId", (q) => {
            const category = q
              .eq("schoolId", school._id)
              .eq("category", row.category);
            return after ? category.gt("classId", after) : category;
          })
          .first(),
      (after?: Id<"classes">) =>
        ctx.db
          .query("courseTasks")
          .withIndex("by_gradingCategory_and_classId", (q) => {
            const category = q.eq("gradingCategory", row.category);
            return after ? category.gt("classId", after) : category;
          })
          .first(),
    ];
    for (const find of finders) {
      let after: Id<"classes"> | undefined;
      for (;;) {
        // Skip every reference of an overriding course with one indexed read.
        const reference = await find(after);
        if (!reference) break;
        const course = await ctx.db.get("classes", reference.classId);
        // Category ids come from the client, so another institution may repeat one.
        if (
          course &&
          course.gradingWeights === undefined &&
          (await getCourseGradingSchool(ctx, course))._id === school._id
        )
          throw new ConvexError("GRADING_CATEGORY_IN_USE");
        after = reference.classId;
      }
    }
  }
}
