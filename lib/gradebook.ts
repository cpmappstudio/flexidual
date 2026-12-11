import type { Infer } from "convex/values";
import type { gradebookTotalValidator } from "../convex/model/gradebook";
import {
  gradeToRatio,
  gradingRatioToScale,
  isValidPoints,
  type GradingPolicy,
  type GradingRatio,
} from "./grading";
import {
  getGradingCategories,
  isValidGradingWeights,
  type GradingWeights,
} from "./grading-weights";

export const MAX_GRADEBOOK_ACTIVITIES = 100;
export const GRADEBOOK_CELL_BUDGET = 200;
export const GRADEBOOK_PAGE_SIZE = 25;

export type GradebookTotal = Infer<typeof gradebookTotalValidator>;
export type GradebookContribution = {
  category?: string;
  points: number | null;
  maxPoints: number;
  assigned: boolean;
};

function reduced(numerator: bigint, denominator: bigint): GradingRatio {
  let a = numerator;
  let b = denominator;
  while (b) [a, b] = [b, a % b];
  return { numerator: numerator / a, denominator: denominator / a };
}

function add(a: GradingRatio, b: GradingRatio): GradingRatio {
  return reduced(
    a.numerator * b.denominator + b.numerator * a.denominator,
    a.denominator * b.denominator,
  );
}

export function calculateGradebookTotal(
  contributions: readonly GradebookContribution[],
  weights: GradingWeights | null,
  policy: Pick<GradingPolicy, "scaleMax" | "decimalPlaces">,
): GradebookTotal {
  const unavailable = (reason: NonNullable<GradebookTotal["reason"]>) => ({
    percentage: null,
    grade: null,
    provisional: true,
    reason,
  });
  if (!weights) return unavailable("weights");
  const categories = getGradingCategories(weights);
  if (!isValidGradingWeights(categories)) return unavailable("weights");
  if (
    policy.scaleMax <= 0 ||
    !isValidPoints(policy.scaleMax, 1_000_000, policy.decimalPlaces)
  )
    return unavailable("invalid");
  const configured = new Map(
    categories.map((category) => [category.category, category.weightBps]),
  );
  const averages = new Map<string, { sum: GradingRatio; count: number }>();
  let provisional = false;
  for (const contribution of contributions) {
    if (!contribution.assigned) continue;
    const weight = contribution.category
      ? configured.get(contribution.category)
      : undefined;
    if (weight === undefined) {
      if (contribution.points !== null) return unavailable("uncategorized");
      provisional = true;
      continue;
    }
    if (weight === 0) continue;
    if (contribution.points === null) {
      provisional = true;
      continue;
    }
    if (
      !Number.isFinite(contribution.points) ||
      !Number.isFinite(contribution.maxPoints) ||
      contribution.maxPoints <= 0 ||
      contribution.points < 0 ||
      contribution.points > contribution.maxPoints
    )
      return unavailable("invalid");
    const ratio = gradeToRatio(contribution.points, contribution.maxPoints);
    const previous = averages.get(contribution.category!);
    averages.set(contribution.category!, {
      sum: previous ? add(previous.sum, ratio) : ratio,
      count: (previous?.count ?? 0) + 1,
    });
  }
  let total: GradingRatio = { numerator: 0n, denominator: 1n };
  let availableWeight = 0;
  for (const [category, average] of averages) {
    const weight = configured.get(category)!;
    availableWeight += weight;
    total = add(total, {
      numerator: average.sum.numerator * BigInt(weight),
      denominator: average.sum.denominator * BigInt(average.count),
    });
  }
  if (availableWeight === 0) return unavailable("empty");
  total.denominator *= BigInt(availableWeight);
  return {
    percentage: gradingRatioToScale(total, 100, 2),
    grade: gradingRatioToScale(total, policy.scaleMax, policy.decimalPlaces),
    provisional:
      provisional ||
      availableWeight < categories.reduce((sum, row) => sum + row.weightBps, 0),
  };
}
