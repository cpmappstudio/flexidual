import assert from "node:assert/strict";
import test from "node:test";
import { ConvexError } from "convex/values";
import { getErrorMessage, parseConvexError } from "../lib/error-utils";
import {
  MAX_GRADING_CATEGORIES,
  MAX_GRADING_CATEGORY_NAME_LENGTH,
  getGradingCategories,
  gradingWeightInputs,
  isValidGradingWeights,
  parseGradingWeightInputs,
  sameGradingWeights,
} from "../lib/grading-weights";

test("weights use exact integer hundredths and distinguish zero from missing configuration", () => {
  const weights = [
    { category: "quiz" as const, weightBps: 2_025 },
    { category: "assignment" as const, weightBps: 7_975 },
  ];
  const inputs = [
    { category: "quiz", percentage: "20.25" },
    { category: "assignment", percentage: "79.75" },
  ];
  assert.equal(isValidGradingWeights(weights), true);
  assert.deepEqual(parseGradingWeightInputs(inputs), weights);
  assert.deepEqual(gradingWeightInputs(weights), inputs);
  assert.deepEqual(gradingWeightInputs(null), [
    { category: "quiz", percentage: "" },
    { category: "assignment", percentage: "" },
  ]);
  assert.equal(parseGradingWeightInputs(gradingWeightInputs(null)), null);
  assert.equal(
    parseGradingWeightInputs([
      { category: "quiz", percentage: "0" },
      { category: "assignment", percentage: "100" },
    ])?.[0].weightBps,
    0,
  );
});

test("invalid totals, duplicate categories, unknown categories and non-integer units are rejected", () => {
  for (const weights of [
    [],
    [{ category: "quiz", weightBps: 9_999 }],
    [{ category: "quiz", weightBps: Infinity }],
    [{ category: "quiz", weightBps: NaN }],
    [{ category: "quiz", weightBps: 10_000.1 }],
    [
      { category: "quiz", weightBps: -1 },
      { category: "assignment", weightBps: 10_001 },
    ],
    [
      { category: "quiz", weightBps: 5_000 },
      { category: "quiz", weightBps: 5_000 },
    ],
    [{ category: "unknown", weightBps: 10_000 }],
  ])
    assert.equal(isValidGradingWeights(weights as never), false);
  for (const quiz of ["", "0.001", "NaN", "Infinity", "-1", "101"])
    assert.equal(
      parseGradingWeightInputs([
        { category: "quiz", percentage: quiz },
        { category: "assignment", percentage: "100" },
      ]),
      null,
    );
});

test("weight equality is independent of order and omitted categories have zero weight", () => {
  const weights = [
    { category: "quiz" as const, weightBps: 2_000 },
    { category: "assignment" as const, weightBps: 8_000 },
  ];
  assert.equal(sameGradingWeights(weights, [...weights].reverse()), true);
  assert.equal(sameGradingWeights(weights, null), false);
  assert.equal(sameGradingWeights(undefined, null), true);
  assert.equal(
    sameGradingWeights(
      [{ category: "quiz", weightBps: 10_000 }],
      [
        { category: "quiz", weightBps: 10_000 },
        { category: "assignment", weightBps: 0 },
      ],
    ),
    true,
  );
});

test("custom names and stable identifiers round-trip without changing platform identities", () => {
  const inputs = [
    { category: "quiz", percentage: "20" },
    { category: "assignment", percentage: "60" },
    {
      category: "custom:participation",
      name: "  Participation  ",
      percentage: "20",
    },
  ];
  const weights = parseGradingWeightInputs(inputs)!;
  assert.deepEqual(weights, [
    { category: "quiz", weightBps: 2_000 },
    { category: "assignment", weightBps: 6_000 },
    {
      category: "custom:participation",
      name: "Participation",
      weightBps: 2_000,
    },
  ]);
  assert.deepEqual(gradingWeightInputs(weights), [
    inputs[0],
    inputs[1],
    { ...inputs[2], name: "Participation" },
  ]);
  assert.equal(sameGradingWeights(weights, [...weights].reverse()), true);
  assert.equal(
    sameGradingWeights(
      weights,
      weights.map((row) =>
        row.category === "custom:participation"
          ? { ...row, name: "Oral work" }
          : row,
      ),
    ),
    false,
  );
  const zero = { category: "custom:extra", name: "Extra", weightBps: 0 };
  assert.equal(sameGradingWeights(weights, [...weights, zero]), false);
});

test("platform labels cannot be saved and old aliases do not change canonical rows", () => {
  for (const category of ["quiz", "assignment"]) {
    assert.equal(
      isValidGradingWeights([
        { category, name: "Renamed category", weightBps: 10_000 },
      ]),
      false,
    );
  }
  const legacy = [
    { category: "quiz", name: "Old alias", weightBps: 2_000 },
    { category: "assignment", weightBps: 8_000 },
  ];
  const canonical = [
    { category: "quiz", weightBps: 2_000 },
    { category: "assignment", weightBps: 8_000 },
  ];
  assert.deepEqual(
    parseGradingWeightInputs(gradingWeightInputs(legacy)),
    canonical,
  );
  assert.equal(sameGradingWeights(legacy, canonical), true);
});

test("platform rows remain visible at zero when older or custom-only configurations omit them", () => {
  assert.deepEqual(
    gradingWeightInputs([
      { category: "custom:oral", name: "Oral", weightBps: 10_000 },
    ]),
    [
      { category: "quiz", percentage: "0" },
      { category: "assignment", percentage: "0" },
      { category: "custom:oral", name: "Oral", percentage: "100" },
    ],
  );
});

test("category readers share canonical identities without converting values into form inputs", () => {
  const weights = [
    { category: "quiz", name: "Old alias", weightBps: 2_000 },
    { category: "custom:oral", name: "Oral work", weightBps: 8_000 },
  ];
  const before = structuredClone(weights);
  assert.deepEqual(getGradingCategories(weights), [
    { category: "quiz", weightBps: 2_000 },
    { category: "assignment", weightBps: 0 },
    { category: "custom:oral", name: "Oral work", weightBps: 8_000 },
  ]);
  assert.deepEqual(weights, before);
});

test("custom categories require bounded names, valid identifiers and unique entries", () => {
  for (const row of [
    { category: "custom:oral", weightBps: 10_000 },
    { category: "custom:oral", name: " ", weightBps: 10_000 },
    { category: "custom:", name: "Oral", weightBps: 10_000 },
    { category: "unknown", name: "Oral", weightBps: 10_000 },
    { category: "quiz", name: "", weightBps: 10_000 },
    {
      category: "custom:oral",
      name: "a".repeat(MAX_GRADING_CATEGORY_NAME_LENGTH + 1),
      weightBps: 10_000,
    },
  ])
    assert.equal(isValidGradingWeights([row]), false);
  const repeated = { category: "custom:oral", name: "Oral", weightBps: 5_000 };
  assert.equal(isValidGradingWeights([repeated, repeated]), false);
  const customOnly = Array.from(
    { length: MAX_GRADING_CATEGORIES - 2 },
    (_, index) => ({
      category: `custom:item-${index}`,
      name: "Item",
      weightBps: index === 0 ? 10_000 : 0,
    }),
  );
  assert.equal(isValidGradingWeights(customOnly), true);
  assert.equal(gradingWeightInputs(customOnly).length, MAX_GRADING_CATEGORIES);
  assert.equal(
    isValidGradingWeights([
      ...customOnly,
      { category: "custom:extra", name: "Extra", weightBps: 0 },
    ]),
    false,
  );
  assert.equal(
    isValidGradingWeights(
      Array.from({ length: MAX_GRADING_CATEGORIES + 1 }, (_, index) => ({
        category: `custom:item-${index}`,
        name: "Item",
        weightBps: index === 0 ? 10_000 : 0,
      })),
    ),
    false,
  );
});

test("course weight failures use the shared translated error handling", () => {
  for (const [code, key] of [
    ["GRADING_WEIGHTS_CHANGED", "grading.weights.stale"],
    ["INVALID_GRADING_WEIGHTS_VERSION", "grading.weights.stale"],
    ["INVALID_GRADING_WEIGHTS", "grading.weights.validation"],
  ]) {
    const error = parseConvexError(new ConvexError(code));
    assert.deepEqual(error, { code });
    assert.equal(
      getErrorMessage(error!, (key) => key),
      key,
    );
  }
});
