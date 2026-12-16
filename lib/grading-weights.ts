import type { Infer } from "convex/values";
import type { gradingWeightsValidator } from "../convex/model/gradingWeights";
import { isValidPoints } from "./grading";

export const GRADING_CATEGORIES = ["quiz", "assignment"] as const;
export const GRADING_WEIGHT_TOTAL = 10_000;
export const MAX_GRADING_CATEGORIES = 50;
export const MAX_GRADING_CATEGORY_NAME_LENGTH = 80;
export type GradingCategory = (typeof GRADING_CATEGORIES)[number];
export type GradingWeights = Infer<typeof gradingWeightsValidator>;
export type GradingWeightInputs = {
  category: string;
  name?: string;
  percentage: string;
}[];

export function isPlatformGradingCategory(
  category: string,
): category is GradingCategory {
  return GRADING_CATEGORIES.some((platform) => platform === category);
}

export function isValidGradingWeights(weights: GradingWeights) {
  const customCount = weights.filter(
    ({ category }) => !isPlatformGradingCategory(category),
  ).length;
  return (
    weights.length > 0 &&
    weights.length <= MAX_GRADING_CATEGORIES &&
    customCount + GRADING_CATEGORIES.length <= MAX_GRADING_CATEGORIES &&
    new Set(weights.map(({ category }) => category)).size === weights.length &&
    weights.every(
      ({ category, name, weightBps }) =>
        typeof category === "string" &&
        (isPlatformGradingCategory(category)
          ? name === undefined
          : /^custom:[a-zA-Z0-9-]{1,64}$/.test(category) &&
            typeof name === "string" &&
            name.trim().length > 0 &&
            name.length <= MAX_GRADING_CATEGORY_NAME_LENGTH) &&
        Number.isSafeInteger(weightBps) &&
        weightBps >= 0 &&
        weightBps <= GRADING_WEIGHT_TOTAL,
    ) &&
    weights.reduce((sum, { weightBps }) => sum + weightBps, 0) ===
      GRADING_WEIGHT_TOTAL
  );
}

export function sameGradingWeights(
  a: GradingWeights | null | undefined,
  b: GradingWeights | null | undefined,
) {
  if (a == null || b == null) return a == null && b == null;
  const left = new Map(a.map((entry) => [entry.category, entry]));
  const right = new Map(b.map((entry) => [entry.category, entry]));
  const categories = new Set([
    ...GRADING_CATEGORIES,
    ...left.keys(),
    ...right.keys(),
  ]);
  return [...categories].every((category) => {
    const first = left.get(category);
    const second = right.get(category);
    if (!isPlatformGradingCategory(category) && (!first || !second))
      return false;
    return (
      (first?.weightBps ?? 0) === (second?.weightBps ?? 0) &&
      (isPlatformGradingCategory(category) || first?.name === second?.name)
    );
  });
}

export function getGradingCategories(
  weights?: GradingWeights | null,
): GradingWeights {
  return [
    ...GRADING_CATEGORIES.map((category) => ({
      category,
      weightBps:
        weights?.find((entry) => entry.category === category)?.weightBps ?? 0,
    })),
    ...(weights ?? []).filter(
      ({ category }) => !isPlatformGradingCategory(category),
    ),
  ];
}

export function gradingWeightInputs(
  weights?: GradingWeights | null,
): GradingWeightInputs {
  return getGradingCategories(weights).map(({ weightBps, ...row }) => ({
    ...row,
    percentage: weights == null ? "" : String(weightBps / 100),
  }));
}

export function parseGradingWeightInputs(
  inputs: GradingWeightInputs,
): GradingWeights | null {
  const weights = inputs.map(({ category, name, percentage }) => ({
    category,
    ...(name === undefined ? {} : { name: name.trim() }),
    weightBps: percentageToWeightBps(percentage) ?? -1,
  }));
  return isValidGradingWeights(weights) ? weights : null;
}

export function percentageToWeightBps(percentage: string): number | null {
  return percentage.trim() !== "" && isValidPoints(Number(percentage), 100, 2)
    ? Math.round(Number(percentage) * 100)
    : null;
}
