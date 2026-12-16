import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateGradebookTotal,
  calculatePeriodGradebookTotal,
  getGradebookPublicationReadiness,
  type GradebookContribution,
  type PublishedGradebookGroup,
} from "../lib/gradebook";

const policy = { scaleMax: 100, decimalPlaces: 2 };
const weights = [
  { category: "assignment", weightBps: 6000 },
  { category: "quiz", weightBps: 4000 },
];
const score = (
  category: string | undefined,
  points: number | null,
  maxPoints = 10,
  assigned = true,
): GradebookContribution => ({ category, points, maxPoints, assigned });
const groups = [
  { id: "first", weightBps: 3000 },
  { id: "second", weightBps: 3000 },
  { id: "third", weightBps: 4000 },
];
const published: PublishedGradebookGroup[] = [
  { groupId: "first", grade: 84, scaleMax: 100 },
  { groupId: "second", grade: 76, scaleMax: 100 },
  { groupId: "third", grade: 90, scaleMax: 100 },
];

test("publication uses the supplied category weights, including custom categories", () => {
  const contributions = [
    score("assignment", 18, 20),
    score("quiz", 6),
    score("custom:participation", 10, 20),
  ];
  for (const [weightBps, expected] of [
    [[4000, 4000, 2000], 70],
    [[1500, 2500, 6000], 58.5],
  ] as const) {
    const configured = [
      { category: "assignment", weightBps: weightBps[0] },
      { category: "quiz", weightBps: weightBps[1] },
      {
        category: "custom:participation",
        name: "Participation",
        weightBps: weightBps[2],
      },
    ];
    const result = getGradebookPublicationReadiness(
      contributions,
      configured,
      policy,
    );
    assert.equal(result.canPublish, true);
    assert.equal(result.total.grade, expected);
    assert.deepEqual(result.pendingIndexes, []);
    assert.deepEqual(result.invalidIndexes, []);
  }
});

test("zero grades can be published and pending grades block publication without changing the preview", () => {
  const complete = [score("assignment", 0), score("quiz", 0)];
  assert.equal(
    getGradebookPublicationReadiness(complete, weights, policy).canPublish,
    true,
  );
  const pending = [score("assignment", 0), score("quiz", null)];
  const result = getGradebookPublicationReadiness(pending, weights, policy);
  assert.equal(result.canPublish, false);
  assert.deepEqual(result.pendingIndexes, [1]);
  assert.deepEqual(
    result.total,
    calculateGradebookTotal(pending, weights, policy),
  );
  assert.equal(result.total.grade, 0);
  assert.equal(result.total.provisional, true);
});

test("a pending zero-weight activity still blocks publication, while unassigned activities do not", () => {
  const contributions = [
    score("assignment", 8),
    score("quiz", null),
    score(undefined, NaN, 0, false),
  ];
  const configured = [{ category: "assignment", weightBps: 10000 }];
  const result = getGradebookPublicationReadiness(
    contributions,
    configured,
    policy,
  );
  assert.equal(result.total.provisional, false);
  assert.equal(result.canPublish, false);
  assert.deepEqual(result.pendingIndexes, [1]);
  assert.deepEqual(result.invalidIndexes, []);
  const completed = getGradebookPublicationReadiness(
    [contributions[0], score("quiz", 0), contributions[2]],
    configured,
    policy,
  );
  assert.equal(completed.canPublish, true);
  assert.equal(completed.total.grade, 80);
});

test("only categories outside this student's assignments are redistributed", () => {
  const unassigned = score("quiz", null, 10, false);
  const task = score("assignment", 8);
  const review = (...cells: GradebookContribution[]) =>
    getGradebookPublicationReadiness(cells, weights, policy);
  assert.equal(review(task, unassigned).canPublish, true);
  assert.equal(review(task, unassigned).total.grade, 80);
  assert.equal(review(task, score("quiz", 9)).total.grade, 84);
  assert.equal(review(task, unassigned, score("quiz", null)).canPublish, false);
  assert.equal(review(unassigned).canPublish, false);
  assert.equal(review(task).canPublish, false);
});

test("invalid scores and maxima block publication even in categories that weigh zero", () => {
  for (const [points, maxPoints] of [
    [-1, 10],
    [11, 10],
    [NaN, 10],
    [Infinity, 10],
    [0, 0],
    [0, NaN],
    [0, Infinity],
  ]) {
    const result = getGradebookPublicationReadiness(
      [score("assignment", 8), score("quiz", points, maxPoints)],
      [{ category: "assignment", weightBps: 10000 }],
      policy,
    );
    assert.equal(result.canPublish, false);
    assert.deepEqual(result.invalidIndexes, [1]);
    assert.equal(result.total.grade, 80);
  }
});

test("missing configuration, unknown categories and provisional category totals cannot be published", () => {
  const complete = [score("assignment", 8), score("quiz", 6)];
  for (const configured of [
    null,
    [],
    [{ category: "assignment", weightBps: 9000 }],
  ])
    assert.equal(
      getGradebookPublicationReadiness(complete, configured, policy).canPublish,
      false,
    );
  assert.equal(
    getGradebookPublicationReadiness([score(undefined, 8)], weights, policy)
      .total.reason,
    "uncategorized",
  );
  const missingCategory = getGradebookPublicationReadiness(
    [score("assignment", 8)],
    weights,
    policy,
  );
  assert.deepEqual(missingCategory.pendingIndexes, []);
  assert.equal(missingCategory.total.provisional, true);
  assert.equal(missingCategory.canPublish, false);
  assert.equal(
    getGradebookPublicationReadiness([], weights, policy).canPublish,
    false,
  );
  assert.equal(
    getGradebookPublicationReadiness(complete, weights, {
      ...policy,
      scaleMax: NaN,
    }).canPublish,
    false,
  );
});

test("publication keeps the existing normalization of historical fractional activity maxima", () => {
  const result = getGradebookPublicationReadiness(
    [score("assignment", 0.67, 1.005)],
    [{ category: "assignment", weightBps: 10000 }],
    { scaleMax: 5, decimalPlaces: 2 },
  );
  assert.equal(result.canPublish, true);
  assert.deepEqual(result.total, {
    percentage: 66.67,
    grade: 3.33,
    provisional: false,
  });
});

test("the period total uses the configured cut weights and matches groups by identifier", () => {
  assert.deepEqual(
    calculatePeriodGradebookTotal(groups, [...published].reverse(), policy),
    {
      total: { percentage: 84, grade: 84 },
      missingGroupIds: [],
    },
  );
  assert.equal(
    calculatePeriodGradebookTotal(
      [
        { id: "first", weightBps: 2000 },
        { id: "second", weightBps: 3000 },
        { id: "third", weightBps: 5000 },
      ],
      published,
      policy,
    ).total?.grade,
    84.6,
  );
  assert.equal(
    calculatePeriodGradebookTotal(
      [
        { id: "first", weightBps: 3333 },
        { id: "second", weightBps: 3333 },
        { id: "third", weightBps: 3334 },
      ],
      published.map((item, index) => ({
        ...item,
        grade: index === 2 ? 100 : 0,
      })),
      policy,
    ).total?.grade,
    33.34,
  );
});

test("missing published cuts block the final total without redistributing their weights", () => {
  assert.deepEqual(
    calculatePeriodGradebookTotal(groups, published.slice(0, 1), policy),
    {
      total: null,
      missingGroupIds: ["second", "third"],
      reason: "pending",
    },
  );
  assert.deepEqual(
    calculatePeriodGradebookTotal(groups, [], policy).missingGroupIds,
    ["first", "second", "third"],
  );
  assert.deepEqual(
    calculatePeriodGradebookTotal(
      [
        { id: "first", weightBps: 10000 },
        { id: "second", weightBps: 0 },
      ],
      published.slice(0, 1),
      policy,
    ).missingGroupIds,
    ["second"],
  );
});

test("invalid period weights cannot produce an official final total", () => {
  for (const configured of [
    [],
    [{ id: "first", weightBps: 9999 }],
    [
      { id: "first", weightBps: -1 },
      { id: "second", weightBps: 10001 },
    ],
    [
      { id: "first", weightBps: 5000 },
      { id: "first", weightBps: 5000 },
    ],
    [
      { id: "first", weightBps: 5000.5 },
      { id: "second", weightBps: 4999.5 },
    ],
    [{ id: "first", weightBps: NaN }],
    [{ id: "", weightBps: 10000 }],
  ]) {
    const result = calculatePeriodGradebookTotal(configured, published, policy);
    assert.equal(result.total, null);
    assert.equal(result.reason, "weights");
  }
});

test("duplicate, unexpected or invalid published cut results are rejected", () => {
  for (const invalid of [
    [...published, published[0]],
    [...published, { groupId: "other", grade: 100, scaleMax: 100 }],
    ...[-1, 101, NaN, Infinity, 1.001].map((grade) => [
      { ...published[0], grade },
      ...published.slice(1),
    ]),
    ...[0, NaN, Infinity, 1_000_001].map((scaleMax) => [
      { ...published[0], scaleMax },
      ...published.slice(1),
    ]),
  ]) {
    const result = calculatePeriodGradebookTotal(groups, invalid, policy);
    assert.equal(result.total, null);
    assert.equal(result.reason, "invalid");
  }
  for (const invalidPolicy of [
    { scaleMax: 0, decimalPlaces: 2 },
    { scaleMax: Infinity, decimalPlaces: 2 },
    { scaleMax: 100, decimalPlaces: 3 },
  ])
    assert.equal(
      calculatePeriodGradebookTotal(groups, published, invalidPolicy).reason,
      "invalid",
    );
});

test("real zeros are complete results and zero-weight cuts do not affect the final grade", () => {
  assert.equal(
    calculatePeriodGradebookTotal(
      groups,
      published.map((item) => ({ ...item, grade: 0 })),
      policy,
    ).total?.grade,
    0,
  );
  assert.equal(
    calculatePeriodGradebookTotal(
      [
        { id: "first", weightBps: 0 },
        { id: "second", weightBps: 10000 },
      ],
      published.slice(0, 2),
      policy,
    ).total?.grade,
    76,
  );
});

test("official grades retain their own historical scales and rounding occurs after weighting", () => {
  assert.deepEqual(
    calculatePeriodGradebookTotal(
      [
        { id: "first", weightBps: 2500 },
        { id: "second", weightBps: 7500 },
      ],
      [
        { groupId: "first", grade: 2.92, scaleMax: 7 },
        { groupId: "second", grade: 4.21, scaleMax: 5 },
      ],
      { scaleMax: 5, decimalPlaces: 2 },
    ).total,
    { percentage: 73.58, grade: 3.68 },
  );
  assert.deepEqual(
    calculatePeriodGradebookTotal(
      [
        { id: "first", weightBps: 5000 },
        { id: "second", weightBps: 5000 },
      ],
      [
        { groupId: "first", grade: 1, scaleMax: 3 },
        { groupId: "second", grade: 2, scaleMax: 3 },
      ],
      { scaleMax: 7, decimalPlaces: 0 },
    ).total,
    { percentage: 50, grade: 4 },
  );
});

test("a period without cuts has one implicit group weighing 100 percent", () => {
  assert.deepEqual(
    calculatePeriodGradebookTotal(
      undefined,
      [{ groupId: null, grade: 0.29, scaleMax: 8 }],
      policy,
    ),
    {
      total: { percentage: 3.63, grade: 3.63 },
      missingGroupIds: [],
    },
  );
  assert.deepEqual(calculatePeriodGradebookTotal(undefined, [], policy), {
    total: null,
    missingGroupIds: [null],
    reason: "pending",
  });
  assert.equal(
    calculatePeriodGradebookTotal(undefined, published, policy).reason,
    "invalid",
  );
});

test("complete published cuts can produce a final total before the period ends without mutating settings", () => {
  const configured = Object.freeze(
    groups.map((item, index) =>
      Object.freeze({ ...item, endDate: `2100-0${index + 1}-28` }),
    ),
  );
  const results = Object.freeze(
    published.map((item) => Object.freeze({ ...item })),
  );
  assert.equal(
    calculatePeriodGradebookTotal(configured, results, policy).total?.grade,
    84,
  );
  assert.deepEqual(
    configured.map(({ weightBps }) => weightBps),
    [3000, 3000, 4000],
  );
  assert.deepEqual(results, published);
});
