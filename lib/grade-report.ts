import type {
  Content,
  CustomTableLayout,
  TableCell,
  TDocumentDefinitions,
} from "pdfmake/interfaces";
import type { GradeReportContent } from "../convex/model/gradeReportFields";
import { GRADING_WEIGHT_TOTAL } from "./grading-weights";

type Course = GradeReportContent["courses"][number];
type Grade = Course["final"];

const NAVY = "#122a4c";
const WEAK = "#55626e";
const LINE = "#9fb0bf";
const HEADER = "#dbe6f1";
const NOT_PUBLISHED = "Not published";
// The report is always in English, whatever the language of the app.
const PLATFORM_CATEGORIES: Record<string, string> = {
  quiz: "Quizzes",
  assignment: "Assignments",
};

const number = (value: number, decimals: number) =>
  value.toLocaleString("en-US", { maximumFractionDigits: decimals });
const percentage = (share: number) => `${number(share * 100, 2)}%`;
const date = (
  value: number,
  timeZone: string,
  options: Intl.DateTimeFormatOptions,
) => new Intl.DateTimeFormat("en-US", { ...options, timeZone }).format(value);
const gradeText = (grade: NonNullable<Grade>) =>
  number(grade.grade, grade.decimalPlaces);

// The font has no emoji or arrows, which would print as empty boxes.
// shortcut: Greek letters like α still do, add a second font if schools use them.
const printable = (text: string) =>
  text
    .replace(
      /(?![©®™])\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|[\u200d\ufe0f\u20e3\u2190-\u21ff✓✗]/gu,
      "",
    )
    .replace(/\s+/g, " ")
    .trim();

/** "Quarter 3" is "Q3" where there is little room. */
export const shortCutName = (name: string) =>
  name.replace(/^quarter\s*(\d+)$/i, "Q$1");
const isFinalReport = ({ cuts, cutIndex }: GradeReportContent) =>
  cutIndex === cuts.length - 1;
export const gradeReportTitle = (report: GradeReportContent) =>
  `${isFinalReport(report) ? "Final grade report" : "Grade report"} · ${report.cuts[report.cutIndex].name}`;

const gradesLayout: CustomTableLayout = {
  hLineWidth: () => 0.75,
  vLineWidth: (index, node) =>
    index === 0 || index === node.table.widths!.length ? 0.75 : 0,
  hLineColor: (index, node) =>
    index < 2 || index === node.table.body.length ? LINE : "#cfd8df",
  vLineColor: () => LINE,
  paddingTop: () => 1.5,
  paddingBottom: () => 1.5,
  paddingLeft: (index) => (index ? 2 : 7.5),
  paddingRight: () => 2,
};
const courseLayout: CustomTableLayout = {
  hLineWidth: (index, node) =>
    index < 2 || index === node.table.body.length ? 0.75 : 0,
  vLineWidth: () => 0.75,
  hLineColor: () => LINE,
  vLineColor: () => LINE,
  paddingTop: () => 0,
  paddingBottom: () => 0,
  paddingLeft: () => 0,
  paddingRight: () => 0,
};
const rowLayout: CustomTableLayout = {
  hLineWidth: () => 0,
  vLineWidth: () => 0,
  paddingTop: () => 0.4,
  paddingBottom: () => 0.4,
  paddingLeft: (index) => (index ? 0 : 7.5),
  paddingRight: (index, node) =>
    index === node.table.widths!.length - 1 ? 7.5 : 4,
};

function gradesTable(report: GradeReportContent): Content {
  const final = isFinalReport(report);
  const columns = [
    ...report.cuts.map(({ name, weightBps }) => ({
      name: shortCutName(name),
      weight: percentage(weightBps / GRADING_WEIGHT_TOTAL),
    })),
    { name: "Final grade", weight: undefined },
  ];
  const current = (index: number) =>
    index === report.cutIndex || (final && index === report.cuts.length);
  const cell = (grade: Grade | undefined, index: number): TableCell => {
    const published = final || index <= report.cutIndex;
    return {
      ...(grade
        ? { text: gradeText(grade), bold: current(index) }
        : published
          ? { text: NOT_PUBLISHED, fontSize: 9, color: WEAK }
          : { text: "–", color: WEAK }),
      alignment: "center",
      ...(current(index) ? { fillColor: "#e9eff6" } : {}),
    };
  };
  return {
    table: {
      headerRows: 1,
      dontBreakRows: true,
      widths: ["*", ...columns.map(() => (columns.length > 5 ? 52 : 63))],
      body: [
        [
          { text: "Course", bold: true, color: NAVY, fillColor: HEADER },
          ...columns.map(
            ({ name, weight }, index): TableCell => ({
              text: [
                { text: name, bold: true, color: NAVY },
                ...(weight
                  ? [{ text: ` ${weight}`, fontSize: 8.25, color: "#465360" }]
                  : []),
              ],
              alignment: "center",
              fillColor: current(index) ? "#c3d5e7" : HEADER,
            }),
          ),
        ],
        ...report.courses.map((course): TableCell[] => [
          {
            text: [
              { text: printable(course.name), bold: true },
              { text: `  ${course.teacherName}`, fontSize: 9, color: WEAK },
            ],
          },
          ...columns.map((_, index) =>
            cell(
              index === report.cuts.length
                ? course.final
                : course.grades[index],
              index,
            ),
          ),
        ]),
      ],
    },
    layout: gradesLayout,
  };
}

/** The activities behind a course's grade, by category. */
function courseDetail(
  course: Course,
  { cutIndex, timeZone }: GradeReportContent,
): Content {
  const grade = course.grades[cutIndex];
  const rows = (body: TableCell[][], fillColor?: string): TableCell => ({
    table: { widths: [43, "*", 47], body, dontBreakRows: true },
    layout: fillColor ? { ...rowLayout, fillColor } : rowLayout,
  });
  const title: TableCell = {
    fillColor: HEADER,
    table: {
      widths: ["*", "auto"],
      body: [
        [
          {
            text: [
              { text: printable(course.name), bold: true, color: NAVY },
              {
                text: `  ${course.teacherName}`,
                fontSize: 8.25,
                color: "#465360",
              },
            ],
            fontSize: 9.75,
            margin: [0, 1.5, 0, 0],
          },
          {
            text: grade ? gradeText(grade) : "",
            bold: true,
            color: NAVY,
            fontSize: 11.25,
          },
        ],
      ],
    },
    layout: rowLayout,
  };
  const label = (text: string, alignment: "left" | "right" = "left") => ({
    text,
    alignment,
    bold: true,
    color: WEAK,
    fontSize: 8.25,
  });
  return {
    table: {
      widths: ["*"],
      headerRows: 1,
      keepWithHeaderRows: 1,
      dontBreakRows: true,
      body: [
        [title],
        ...course.categories.flatMap((category, index) => {
          const heading: TableCell[] = [
            {
              text: [
                {
                  text:
                    (category.name && printable(category.name)) ??
                    PLATFORM_CATEGORIES[category.category] ??
                    category.category,
                  bold: true,
                },
                { text: ` ${percentage(category.share)}`, color: WEAK },
              ],
              colSpan: 2,
              fillColor: "#f0f4f8",
            },
            {},
            {
              text: category.average ? gradeText(category.average) : "–",
              bold: true,
              alignment: "right",
              fillColor: "#f0f4f8",
            },
          ];
          return category.activities.map((activity, position) => [
            rows([
              // The heading shares a row with its first activity: a page never
              // ends on a heading alone.
              ...(position === 0 && index === 0
                ? [
                    [
                      label("Date"),
                      label("Assessment"),
                      label("Marks", "right"),
                    ],
                  ]
                : []),
              ...(position === 0 ? [heading] : []),
              [
                date(activity.date, timeZone, {
                  month: "short",
                  day: "numeric",
                }),
                printable(activity.title),
                {
                  text: `${number(activity.points, activity.decimalPlaces)}/${number(activity.maxPoints, activity.decimalPlaces)}`,
                  alignment: "right",
                },
              ],
            ]),
          ]);
        }),
      ],
    },
    layout: courseLayout,
    margin: [0, 0, 0, 7.5],
  };
}

/** Fills two columns, each course in the shorter one. */
function detailColumns(report: GradeReportContent): Content[] {
  if (!report.courses.some((course) => course.categories.length)) return [];
  const columns = [0, 1].map(() => ({ length: 0, stack: [] as Content[] }));
  for (const course of report.courses) {
    const column =
      columns[0].length <= columns[1].length ? columns[0] : columns[1];
    column.length +=
      3 +
      course.categories.reduce(
        (sum, { activities }) => sum + activities.length + 1,
        0,
      );
    column.stack.push(courseDetail(course, report));
  }
  return [
    {
      columns: columns.map(({ stack }) => ({ stack, width: "*" })),
      columnGap: 10.5,
      margin: [0, 9, 0, 0],
      fontSize: 9,
    },
  ];
}

function schoolYear({ startDate, endDate }: GradeReportContent) {
  return [...new Set([startDate.slice(0, 4), endDate.slice(0, 4)])].join("-");
}

export function buildGradeReport(
  report: GradeReportContent,
  generatedAt: number,
  logo?: string,
): TDocumentDefinitions {
  const title = gradeReportTitle(report);
  return {
    pageSize: "LETTER",
    pageMargins: [28, 20, 28, 40],
    ...(logo ? { images: { logo } } : {}),
    info: {
      title: `${title} - ${report.studentName}`,
      author: report.schoolName,
      creationDate: new Date(generatedAt),
    },
    defaultStyle: { font: "Nunito", fontSize: 9.75, color: "#1d2733" },
    footer: (page, pages) => ({
      columns: [
        { text: page > 1 ? `${report.studentName} · ${title}` : "" },
        { text: `Page ${page} of ${pages}`, alignment: "right", width: "auto" },
      ],
      color: WEAK,
      fontSize: 8.25,
      margin: [28, 14, 28, 0],
    }),
    content: [
      {
        columns: [
          ...(logo
            ? [
                {
                  image: "logo",
                  fit: [48, 48] as [number, number],
                  width: 48,
                },
              ]
            : []),
          {
            stack: [
              { text: report.schoolName, bold: true, color: NAVY },
              { text: report.studentName, bold: true, fontSize: 15 },
              {
                text: [report.gradeName, report.campusName]
                  .filter(Boolean)
                  .join(" · "),
                color: WEAK,
              },
            ],
            width: "*",
          },
          {
            stack: [
              {
                text: title,
                bold: true,
                fontSize: 12.75,
                color: NAVY,
                noWrap: true,
              },
              { text: `School year ${schoolYear(report)}`, color: WEAK },
              {
                text: date(generatedAt, report.timeZone, {
                  dateStyle: "medium",
                }),
                color: WEAK,
              },
            ],
            alignment: "right",
            width: "auto",
          },
        ],
        columnGap: 10.5,
        margin: [0, 0, 0, 9],
      },
      gradesTable(report),
      ...detailColumns(report),
    ],
  };
}
