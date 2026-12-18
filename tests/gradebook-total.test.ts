import assert from "node:assert/strict";
import test from "node:test";
import { calculateGradebookTotal } from "../lib/gradebook";

const weights = [
  { category: "assignment", weightBps: 4000 },
  { category: "quiz", weightBps: 6000 },
];
const policy = { scaleMax: 100, decimalPlaces: 2 };
const score = (
  category: string | undefined,
  points: number | null,
  maxPoints = 100,
  assigned = true,
) => ({ category, points, maxPoints, assigned });

test("the category average gives activities equal weight after normalizing their individual maxima", () => {
  const total = calculateGradebookTotal(
    [
      score("assignment", 9, 10),
      score("assignment", 10, 100),
      score("quiz", 5, 10),
    ],
    weights,
    policy,
  );
  assert.deepEqual(total, { percentage: 50, grade: 50, provisional: false });
});

test("missing grades and categories are excluded rather than treated as zero", () => {
  assert.deepEqual(
    calculateGradebookTotal(
      [score("assignment", 80), score("assignment", null), score("quiz", null)],
      weights,
      policy,
    ),
    { percentage: 80, grade: 80, provisional: true },
  );
  assert.deepEqual(
    calculateGradebookTotal(
      [score("assignment", 0), score("quiz", null)],
      weights,
      policy,
    ),
    { percentage: 0, grade: 0, provisional: true },
  );
  assert.equal(
    calculateGradebookTotal([score("assignment", null)], weights, policy)
      .percentage,
    null,
  );
});

test("unassigned activities and zero-weight categories do not affect the result", () => {
  const total = calculateGradebookTotal(
    [
      score("assignment", 80),
      score("assignment", null, 100, false),
      score("quiz", null),
    ],
    [
      { category: "assignment", weightBps: 10000 },
      { category: "quiz", weightBps: 0 },
    ],
    policy,
  );
  assert.deepEqual(total, { percentage: 80, grade: 80, provisional: false });
});

test("rounding happens only after the exact category average and final weighting", () => {
  const result = calculateGradebookTotal(
    [score("assignment", 1, 3), score("assignment", 2, 3)],
    [{ category: "assignment", weightBps: 10000 }],
    { scaleMax: 7, decimalPlaces: 0 },
  );
  assert.deepEqual(result, { percentage: 50, grade: 4, provisional: false });
  assert.deepEqual(
    calculateGradebookTotal(
      [score("assignment", 1, 3), score("assignment", 1, 2)],
      [{ category: "assignment", weightBps: 10000 }],
      { scaleMax: 7, decimalPlaces: 2 },
    ),
    { percentage: 41.67, grade: 2.92, provisional: false },
  );
});

test("institutional scores and historical fractional maxima preserve their original ratios", () => {
  assert.equal(
    calculateGradebookTotal(
      [score("assignment", 3, 7)],
      [{ category: "assignment", weightBps: 10000 }],
      policy,
    ).percentage,
    42.86,
  );
  assert.equal(
    calculateGradebookTotal(
      [score("assignment", 0.67, 1.005)],
      [{ category: "assignment", weightBps: 10000 }],
      policy,
    ).percentage,
    66.67,
  );
});

test("incomplete configuration and invalid published data never produce a plausible total", () => {
  assert.equal(
    calculateGradebookTotal([score("assignment", 50)], null, policy).reason,
    "weights",
  );
  assert.equal(
    calculateGradebookTotal([score(undefined, 50)], weights, policy).reason,
    "uncategorized",
  );
  for (const points of [-1, 101, NaN, Infinity])
    assert.equal(
      calculateGradebookTotal([score("assignment", points)], weights, policy)
        .reason,
      "invalid",
    );
});

test("each activity counts by its own maximum and the average uses the institutional scale", () => {
  const cpca = [
    { category: "assignment", weightBps: 6000 },
    { category: "quiz", weightBps: 4000 },
  ];
  assert.deepEqual(
    calculateGradebookTotal(
      [score("assignment", 5, 5), score("quiz", 24, 30)],
      cpca,
      policy,
    ),
    { percentage: 92, grade: 92, provisional: false },
  );
  const quiz = score("quiz", 16, 30);
  const assignments = (maxPoints: number) =>
    [1, 2, 3].map(() => score("assignment", 5, maxPoints));
  assert.equal(
    calculateGradebookTotal([...assignments(5), quiz], cpca, policy).grade,
    81.33,
  );
  // An older score typed for the institutional scale still counts as stored.
  assert.equal(
    calculateGradebookTotal([...assignments(100), quiz], cpca, policy).grade,
    24.33,
  );
});
