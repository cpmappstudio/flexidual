import { ConvexError, v } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import {
  GRADING_CATEGORIES,
  isPlatformGradingCategory,
  isValidGradingWeights,
  sameGradingWeights,
  getGradingCategories,
  type GradingCategory,
  type GradingWeights,
} from "../../lib/grading-weights";
import { getCourseGradingSchool, hasTaskGrades } from "./grading";

export const gradingCategoryValidator = v.union(
  ...GRADING_CATEGORIES.map((category) => v.literal(category)),
);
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

export async function resolveTaskGradingCategory(
  ctx: MutationCtx,
  requested: GradingCategory | null | undefined,
  gradable: boolean,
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
  return category;
}

// A category change affects totals, never the submission format or the saved scores.
export async function setTaskCategory(
  ctx: MutationCtx,
  task: Doc<"courseTasks">,
  category: GradingCategory,
) {
  if (task.isDraft || !task.grading)
    throw new ConvexError("INVALID_GRADEBOOK_REQUEST");
  if (task.gradingCategory === category) return;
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
      await ctx.db
        .query("courseGradebookColumns")
        .withIndex("by_classId_and_category", (q) =>
          q.eq("classId", course._id).eq("category", row.category),
        )
        .first()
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
    let after: Doc<"classes">["_id"] | undefined;
    for (;;) {
      // Skip all columns of each overriding course with one indexed read.
      const reference = await ctx.db
        .query("courseGradebookColumns")
        .withIndex("by_schoolId_and_category_and_classId", (q) => {
          const category = q
            .eq("schoolId", school._id)
            .eq("category", row.category);
          return after ? category.gt("classId", after) : category;
        })
        .first();
      if (!reference) break;
      const course = await ctx.db.get("classes", reference.classId);
      if (course && course.gradingWeights === undefined)
        throw new ConvexError("GRADING_CATEGORY_IN_USE");
      after = reference.classId;
    }
  }
}
