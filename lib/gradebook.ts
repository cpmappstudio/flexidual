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
  GRADING_WEIGHT_TOTAL,
  getGradingCategories,
  isValidGradingWeights,
  type GradingWeights,
} from "./grading-weights";
import type { AcademicPeriodGroup } from "./academic-period-groups";

export const MAX_GRADEBOOK_ACTIVITIES = 100;
export const GRADEBOOK_CELL_BUDGET = 200;
export const GRADEBOOK_PAGE_SIZE = 25;
// Reserved: configured categories are platform ids or start with "custom:".
export const FINAL_GRADE_CATEGORY = "final";

// shortcut: cuts closed before 2027 take only a direct grade, no activities, for schools
// that adopted FlexiDual mid-year; make it a cut setting if another school needs it later.
export function acceptsFinalGrade({ endDate }: { endDate: string }) {
  return endDate < "2027-01-01";
}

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

function isValidContribution({ points, maxPoints }: GradebookContribution) {
  return (
    Number.isFinite(maxPoints) &&
    maxPoints > 0 &&
    (points === null ||
      (Number.isFinite(points) && points >= 0 && points <= maxPoints))
  );
}

export function availableCategoryWeight(
  weights: GradingWeights,
  categories: Iterable<string | undefined>,
) {
  const included = new Set(categories);
  return weights.reduce(
    (sum, { category, weightBps }) =>
      included.has(category) ? sum + weightBps : sum,
    0,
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
  const applied = contributions.some(
    ({ category }) => category === FINAL_GRADE_CATEGORY,
  )
    ? [{ category: FINAL_GRADE_CATEGORY, weightBps: GRADING_WEIGHT_TOTAL }]
    : categories;
  const configured = new Map(
    applied.map((category) => [category.category, category.weightBps]),
  );
  const averages = new Map<string, { sum: GradingRatio; count: number }>();
  const represented = new Set<string>();
  let provisional = false;
  for (const contribution of contributions) {
    // A released activity can belong to the class without being assigned to this student.
    if (contribution.category) represented.add(contribution.category);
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
    if (!isValidContribution(contribution)) return unavailable("invalid");
    const ratio = gradeToRatio(contribution.points, contribution.maxPoints);
    const previous = averages.get(contribution.category!);
    averages.set(contribution.category!, {
      sum: previous ? add(previous.sum, ratio) : ratio,
      count: (previous?.count ?? 0) + 1,
    });
  }
  let total: GradingRatio = { numerator: 0n, denominator: 1n };
  const availableWeight = availableCategoryWeight(applied, averages.keys());
  for (const [category, average] of averages) {
    const weight = configured.get(category)!;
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
      applied.some(
        ({ category, weightBps }) =>
          weightBps > 0 && !represented.has(category),
      ),
  };
}

export function getGradebookPublicationReadiness(
  contributions: readonly GradebookContribution[],
  weights: GradingWeights | null,
  policy: Pick<GradingPolicy, "scaleMax" | "decimalPlaces">,
) {
  const pendingIndexes: number[] = [];
  const invalidIndexes: number[] = [];
  contributions.forEach((contribution, index) => {
    const { assigned, points } = contribution;
    if (!assigned) return;
    if (points === null) pendingIndexes.push(index);
    if (!isValidContribution(contribution)) invalidIndexes.push(index);
  });
  const total = calculateGradebookTotal(contributions, weights, policy);
  return {
    total,
    pendingIndexes,
    invalidIndexes,
    canPublish:
      pendingIndexes.length === 0 &&
      invalidIndexes.length === 0 &&
      total.grade !== null &&
      !total.provisional,
  };
}

export type PublishedGradebookGroup = {
  groupId: string | null;
  grade: number;
  scaleMax: number;
};

export function calculatePeriodGradebookTotal(
  groups: readonly Pick<AcademicPeriodGroup, "id" | "weightBps">[] | undefined,
  published: readonly PublishedGradebookGroup[],
  policy: Pick<GradingPolicy, "scaleMax" | "decimalPlaces">,
): {
  total: { percentage: number; grade: number } | null;
  missingGroupIds: (string | null)[];
  reason?: "weights" | "invalid" | "pending";
} {
  const unavailable = (reason: "weights" | "invalid") => ({
    total: null,
    missingGroupIds: [],
    reason,
  });
  const configured = groups ?? [{ id: null, weightBps: GRADING_WEIGHT_TOTAL }];
  if (
    configured.length === 0 ||
    new Set(configured.map(({ id }) => id)).size !== configured.length ||
    groups?.some(({ id }) => typeof id !== "string" || !id) ||
    configured.some(
      ({ weightBps }) =>
        !Number.isSafeInteger(weightBps) ||
        weightBps < 0 ||
        weightBps > GRADING_WEIGHT_TOTAL,
    ) ||
    configured.reduce((sum, { weightBps }) => sum + weightBps, 0) !==
      GRADING_WEIGHT_TOTAL
  )
    return unavailable("weights");
  if (
    policy.scaleMax <= 0 ||
    !isValidPoints(policy.scaleMax, 1_000_000, policy.decimalPlaces)
  )
    return unavailable("invalid");
  const byGroup = new Map(published.map((group) => [group.groupId, group]));
  const expectedIds = new Set<string | null>(configured.map(({ id }) => id));
  if (
    byGroup.size !== published.length ||
    published.some(
      ({ groupId, grade, scaleMax }) =>
        !expectedIds.has(groupId) ||
        !isValidPoints(scaleMax, 1_000_000, 2) ||
        !isValidPoints(grade, scaleMax, 2),
    )
  )
    return unavailable("invalid");
  const missingGroupIds = configured
    .filter(({ id }) => !byGroup.has(id))
    .map(({ id }) => id);
  if (missingGroupIds.length)
    return { total: null, missingGroupIds, reason: "pending" };
  let ratio: GradingRatio = { numerator: 0n, denominator: 1n };
  for (const { id, weightBps } of configured) {
    const group = byGroup.get(id)!;
    const contribution = gradeToRatio(group.grade, group.scaleMax);
    ratio = add(ratio, {
      numerator: contribution.numerator * BigInt(weightBps),
      denominator: contribution.denominator,
    });
  }
  ratio.denominator *= BigInt(GRADING_WEIGHT_TOTAL);
  return {
    total: {
      percentage: gradingRatioToScale(ratio, 100, 2),
      grade: gradingRatioToScale(ratio, policy.scaleMax, policy.decimalPlaces),
    },
    missingGroupIds: [],
  };
}
