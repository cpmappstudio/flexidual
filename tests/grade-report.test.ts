import { test } from "node:test";
import assert from "node:assert/strict";
import type { GradeReportContent } from "../convex/model/gradeReportFields";
import { buildGradeReport } from "../lib/grade-report";

const grade = (value: number) => ({ grade: value, decimalPlaces: 1 });
function report(
  cutIndex: number,
  extra: Partial<GradeReportContent["courses"][number]> = {},
): GradeReportContent {
  return {
    schoolName: "Central School",
    campusName: "North",
    studentName: "Sofía Reyes",
    startDate: "2026-08-17",
    endDate: "2027-05-28",
    timeZone: "America/Tegucigalpa",
    cutIndex,
    cuts: [1, 2, 3, 4].map((number) => ({
      id: `q${number}`,
      name: `Quarter ${number}`,
      weightBps: 2500,
    })),
    courses: [
      {
        classId: "math",
        name: "Math 7",
        teacherName: "Ana Mejía",
        grades: [92.5, 90, 91, 94].slice(0, cutIndex + 1).map(grade),
        final: cutIndex === 3 ? grade(91.9) : null,
        categories: [],
        ...extra,
      },
    ],
  } as GradeReportContent;
}
/** Every text of the sheet, in order. */
function texts(node: unknown): string[] {
  if (typeof node === "string") return [node];
  if (Array.isArray(node)) return node.flatMap(texts);
  if (!node || typeof node !== "object") return [];
  const { text, stack, columns, table } = node as Record<string, unknown>;
  return [
    ...texts(text),
    ...texts(stack),
    ...texts(columns),
    ...texts((table as { body?: unknown } | undefined)?.body),
  ];
}
const sheet = (content: GradeReportContent) =>
  texts(buildGradeReport(content, Date.UTC(2027, 2, 15, 3)).content);

test("the first quarters show only the final grade and nothing of the next ones", () => {
  const lines = sheet(report(1));
  assert.ok(lines.includes("Grade report · Quarter 2"));
  assert.ok(lines.includes("School year 2026-2027"));
  // The date is the school's, not the one of whoever opens it.
  assert.ok(lines.includes("Mar 14, 2027"));
  assert.deepEqual(lines.slice(lines.indexOf("Math 7")), [
    "Math 7",
    "  Ana Mejía",
    "92.5",
    "90",
    "–",
    "–",
    "–",
  ]);
});

test("the last quarter is the final report, and what is missing says so", () => {
  const lines = sheet(
    report(3, {
      grades: [grade(92.5), grade(90), grade(91), null],
      final: null,
    }),
  );
  assert.ok(lines.includes("Final grade report · Quarter 4"));
  assert.equal(lines.filter((line) => line === "Not published").length, 2);
});

test("each course lists its activities by category, always in English", () => {
  const activity = {
    title: "Ratios",
    date: Date.UTC(2027, 0, 13, 3),
    points: 40.5,
    maxPoints: 50,
    decimalPlaces: 1,
  };
  const lines = sheet(
    report(2, {
      categories: [
        {
          category: "custom:tests",
          name: "Unit tests",
          share: 0.4,
          average: grade(92),
          activities: [activity],
        },
        {
          category: "quiz",
          share: 0.6,
          average: grade(81),
          activities: [{ ...activity, title: "Fractions" }],
        },
      ],
    }),
  );
  assert.deepEqual(lines.slice(lines.indexOf("Date")), [
    "Date",
    "Assessment",
    "Marks",
    "Unit tests",
    " 40%",
    "92",
    "Jan 12",
    "Ratios",
    "40.5/50",
    "Quizzes",
    " 60%",
    "81",
    "Jan 12",
    "Fractions",
    "40.5/50",
  ]);
});

test("symbols the font does not have are left out, not printed as boxes", () => {
  const activity = {
    date: Date.UTC(2027, 0, 12, 18),
    points: 9,
    maxPoints: 10,
    decimalPlaces: 0,
  };
  const all = texts(
    buildGradeReport(
      report(2, {
        name: "Math 7 🧮",
        categories: [
          {
            category: "custom:tests",
            name: "⭐ Tests",
            share: 1,
            average: grade(90),
            activities: [
              { ...activity, title: "🚀 Área → √x ≤ π ✔️ 5 × 3 👩‍🔬 #2" },
            ],
          },
        ],
      }),
      Date.UTC(2027, 2, 12, 18),
    ).content,
  );
  assert.ok(all.includes("Math 7"));
  assert.ok(all.includes("Tests"));
  assert.ok(all.includes("Área √x ≤ π 5 × 3 #2"));
});
