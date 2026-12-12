import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  getFunctionName,
  type FunctionArgs,
  type FunctionReturnType,
} from "convex/server";
import { NextIntlClientProvider } from "next-intl";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { DEFAULT_GRADING_POLICY } from "@/lib/grading";
import messages from "@/messages/en.json";

type Student = FunctionReturnType<typeof api.classes.getStudents>[number];
type Report = FunctionReturnType<typeof api.courseGradebook.get>;
type ReviewProps = {
  taskId: Id<"courseTasks">;
  studentId: Id<"users">;
  quiz?: boolean;
  canGrade: boolean;
  timeZone: string;
  onClose: () => void;
};

const state = vi.hoisted(() => ({
  students: [] as Student[] | undefined,
  reports: {} as Record<string, Report | undefined>,
  queries: vi.fn(),
  reviews: vi.fn(),
  columns: vi.fn(),
  manualReviews: vi.fn(),
}));
vi.mock("@/components/teaching/classes/course-gradebook-column-dialog", () => ({
  CourseGradebookColumnDialog: (props: {
    classId: Id<"classes">;
    groupId: string | null;
  }) => {
    state.columns(props);
    return <div role="dialog" aria-label="Manual column" />;
  },
}));
vi.mock("@/components/teaching/classes/course-gradebook-grade-dialog", () => ({
  CourseGradebookGradeDialog: (props: {
    studentId: Id<"users">;
    column: { id: Id<"courseGradebookColumns"> };
  }) => {
    state.manualReviews(props);
    return <div role="dialog" aria-label="Manual grade" />;
  },
}));
vi.mock("@/components/teaching/classes/course-task-detail", () => ({
  CourseTaskTeacherReview: (props: ReviewProps) => {
    state.reviews(props);
    return (
      <div role="dialog" aria-label="Activity review">
        <span>{props.quiz ? "Quiz review" : "Assignment review"}</span>
        <button onClick={props.onClose}>Close review</button>
      </div>
    );
  },
}));
vi.mock("convex/react", () => ({
  useMutation: () => vi.fn(),
  useQuery: (
    reference: Parameters<typeof getFunctionName>[0],
    args: unknown,
  ) => {
    const name = getFunctionName(reference);
    state.queries(name, args);
    if (name === "courseGradebookPublications:getOverview")
      return args === "skip"
        ? undefined
        : {
            publishedCuts: 0,
            totalCuts: 2,
            publishedAt: null,
            hasUnpublishedChanges: false,
            final: null,
            finalPublished: null,
          };
    if (name === "classes:getStudents") return state.students;
    if (name === "courseGradebook:get") {
      if (args === "skip") return undefined;
      const request = args as FunctionArgs<typeof api.courseGradebook.get>;
      const report =
        state.reports[
          request.groupId === null ? "ungrouped" : (request.groupId ?? "first")
        ];
      if (!report) return undefined;
      const rows = request.studentIds.flatMap((studentId) =>
        report.rows.filter((row) => row.studentId === studentId),
      );
      const offset = request.pageIndex * report.pageSize;
      return {
        ...report,
        rows: rows.slice(offset, offset + report.pageSize),
        pageIndex: request.pageIndex,
        hasNext: offset + report.pageSize < rows.length,
      };
    }
    throw new Error(`Unexpected gradebook query: ${name}`);
  },
}));

import { CourseGradebook } from "@/components/teaching/classes/course-gradebook";

const classId = "course" as Id<"classes">;
const assignmentId = "assignment" as Id<"courseTasks">;
const quizId = "quiz" as Id<"courseTasks">;
const anaId = "student-a" as Id<"users">;
const zoeId = "student-z" as Id<"users">;
const emptyTotal: Report["rows"][number]["total"] = {
  percentage: null,
  grade: null,
  provisional: true,
  reason: "empty",
};

function gradebook() {
  return (
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <CourseGradebook classId={classId} />
    </NextIntlClientProvider>
  );
}

function studentRows() {
  return within(screen.getByRole("table")).getAllByRole("row").slice(2);
}

function studentRecord(_id: Id<"users">, fullName: string): Student {
  return {
    _id,
    fullName,
    isActive: true,
    email: undefined,
    avatarStorageId: undefined,
    imageUrl: undefined,
    gradeCode: undefined,
    gradeName: undefined,
    campusName: undefined,
  };
}

beforeEach(() => {
  state.students = [studentRecord(zoeId, "Zoe"), studentRecord(anaId, "Ana")];
  const pending = {
    points: null,
    assigned: true,
    hasDraft: true,
    needsReview: false,
  };
  const report: Report = {
    groups: [
      { id: "first", name: "First term" },
      { id: "second", name: "Second term" },
    ],
    groupId: "first",
    periodName: "2027",
    ungroupedAvailable: true,
    timeZone: "America/Bogota",
    policy: { ...DEFAULT_GRADING_POLICY, scaleMax: 5 },
    activities: [
      {
        id: assignmentId,
        title: "Fractions",
        quiz: false,
        category: "assignment",
        startAt: Date.UTC(2027, 0, 1, 12),
        dueAt: Date.UTC(2027, 0, 3, 2),
        maxPoints: 100,
        decimalPlaces: 2,
      },
      {
        id: quizId,
        title: "Decimals quiz",
        quiz: true,
        category: "quiz",
        startAt: Date.UTC(2027, 0, 2, 12),
        dueAt: Date.UTC(2027, 0, 4, 22),
        maxPoints: 10,
        decimalPlaces: 2,
      },
    ],
    rows: [
      {
        studentId: anaId,
        scores: {
          [assignmentId]: {
            ...pending,
            points: 80,
            comment: "Published feedback",
          },
          [quizId]: {
            ...pending,
            points: 0,
            availableAt: Date.UTC(2027, 0, 4, 22),
          },
        },
        total: { percentage: 40, grade: 2, provisional: true },
      },
      {
        studentId: zoeId,
        scores: {
          [assignmentId]: pending,
          [quizId]: { ...pending, assigned: false, hasDraft: false },
        },
        total: emptyTotal,
      },
    ],
    pageIndex: 0,
    pageSize: 25,
    hasNext: false,
    tooManyActivities: false,
  };
  const noActivities = {
    ...report,
    activities: [],
    rows: report.rows.map((row) => ({
      ...row,
      scores: {},
      total: emptyTotal,
    })),
  };
  state.reports = {
    first: report,
    second: { ...noActivities, groupId: "second" },
    ungrouped: { ...noActivities, groupId: null },
  };
  state.queries.mockClear();
  state.reviews.mockClear();
  state.columns.mockClear();
  state.manualReviews.mockClear();
});
afterEach(cleanup);

test("the shared table groups the total and activity columns beneath two native header rows", () => {
  render(gradebook());
  const table = within(screen.getByRole("table"));
  expect(
    table
      .getByRole("columnheader", { name: "Student" })
      .getAttribute("rowspan"),
  ).toBe("2");
  expect(
    table
      .getByRole("columnheader", { name: "First term total" })
      .getAttribute("colspan"),
  ).toBe("2");
  expect(
    table
      .getByRole("columnheader", { name: /^Fractions/ })
      .getAttribute("colspan"),
  ).toBe("2");
  expect(table.getByRole("columnheader", { name: "Score" })).toBeTruthy();
  expect(table.getByRole("columnheader", { name: "Grade (/5)" })).toBeTruthy();
  expect(table.getByRole("columnheader", { name: "/100" })).toBeTruthy();
  expect(table.getByRole("columnheader", { name: "/10" })).toBeTruthy();
  expect(table.getAllByRole("columnheader", { name: "Comment" })).toHaveLength(
    2,
  );
  expect(
    studentRows().map((row) => within(row).getAllByRole("cell")[0].textContent),
  ).toEqual(["Ana", "Zoe"]);
  expect(within(studentRows()[0]).getAllByRole("cell")).toHaveLength(7);
  expect(within(studentRows()[0]).getByText("40%")).toBeTruthy();
  expect(within(studentRows()[0]).getByText("2")).toBeTruthy();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByRole("spinbutton")).toBeNull();
  expect(new Set(state.queries.mock.calls.map(([name]) => name))).toEqual(
    new Set([
      "classes:getStudents",
      "courseGradebook:get",
      "courseGradebookPublications:getOverview",
    ]),
  );
  expect(state.reviews).not.toHaveBeenCalled();
  const scrollRegion = screen
    .getByRole("table")
    .closest("[data-slot=table-container]");
  expect(scrollRegion?.getAttribute("role")).toBe("region");
  expect(scrollRegion?.getAttribute("aria-label")).toBe("Course grades");
  expect(scrollRegion?.getAttribute("tabindex")).toBe("0");
});

test("headers show only the localized due date and category, using the course time zone", () => {
  render(gradebook());
  const header = screen.getByRole("columnheader", { name: /^Fractions/ });
  expect(within(header).getByText("Due 1/2/27")).toBeTruthy();
  const category = header.querySelector("[data-slot=badge]");
  expect(category?.textContent).toBe("Assignments");
  expect(category?.parentElement).toBe(
    header.querySelector("time")?.parentElement,
  );
  expect(header.textContent).not.toMatch(/AM|PM|–/);
  expect(header.querySelector("time")?.dateTime).toBe(
    "2027-01-03T02:00:00.000Z",
  );
});

test("activities without a deadline retain the category without a fake date", () => {
  state.reports.first!.activities[0].dueAt = undefined;
  render(gradebook());
  const header = screen.getByRole("columnheader", { name: /^Fractions/ });
  expect(header.querySelector("time")).toBeNull();
  expect(within(header).getByText("Assignments")).toBeTruthy();
});

test("the selector and add button use standard sizes and body cells have no status badges", () => {
  render(gradebook());
  expect(screen.getByRole("combobox").getAttribute("data-size")).toBe(
    "default",
  );
  const add = screen.getByRole("button", { name: messages.gradebook.add });
  expect(add.getAttribute("data-size")).toBe("default");
  expect(add.hasAttribute("disabled")).toBe(false);
  expect(add.classList.contains("size-11")).toBe(false);
  expect(
    screen.getByRole("table").querySelector("tbody [data-slot=badge]"),
  ).toBeNull();
  expect(screen.getAllByText("Provisional").length).toBeGreaterThan(0);
  expect(screen.queryByText("Private draft")).toBeNull();
  expect(screen.queryByText("Scheduled for closing")).toBeNull();
});

test.each(["students", "report"])(
  "the table waits for %s instead of showing an empty result",
  (source) => {
    if (source === "students") state.students = undefined;
    else state.reports.first = undefined;
    render(gradebook());
    expect(
      screen.getByRole("status", { name: messages.common.loading }),
    ).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    if (source === "students")
      expect(state.queries).toHaveBeenCalledWith("courseGradebook:get", "skip");
  },
);

test("an empty roster retains activity headers and the shared empty state", () => {
  state.students = [];
  render(gradebook());
  const empty = screen.getByRole("cell", { name: messages.class.noStudents });
  expect(empty.getAttribute("colspan")).toBe("7");
  expect(screen.getByRole("columnheader", { name: /^Fractions/ })).toBeTruthy();
});

test("a group without activities keeps the roster and empty totals", () => {
  state.reports.first = { ...state.reports.second!, groupId: "first" };
  render(gradebook());
  expect(screen.getByText(messages.gradebook.noActivities)).toBeTruthy();
  expect(studentRows()).toHaveLength(2);
  expect(within(studentRows()[0]).getAllByRole("cell")).toHaveLength(3);
});

test("an oversized matrix shows the explicit limit instead of a truncated table", () => {
  state.reports.first!.tooManyActivities = true;
  render(gradebook());
  expect(screen.getByRole("alert").textContent).toContain("100");
  expect(screen.queryByRole("table")).toBeNull();
});

test.each([
  [anaId, "Ana", assignmentId, "Fractions", false],
  [anaId, "Ana", quizId, "Decimals quiz", true],
  [zoeId, "Zoe", assignmentId, "Fractions", false],
] as const)(
  "a score cell opens the existing review target (%s, %s, %s)",
  (studentId, student, taskId, activity, quiz) => {
    render(gradebook());
    fireEvent.click(
      screen.getByRole("button", { name: `Review ${activity} for ${student}` }),
    );
    expect(
      screen.getByRole("dialog", { name: "Activity review" }),
    ).toBeTruthy();
    expect(state.reviews).toHaveBeenLastCalledWith(
      expect.objectContaining({
        taskId,
        studentId,
        quiz,
        canGrade: true,
        timeZone: "America/Bogota",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Close review" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("combobox").textContent).toContain("First term");
  },
);

test("a real zero remains clickable, while an unassigned activity has no review action", () => {
  render(gradebook());
  expect(
    screen.getByRole("button", { name: "Review Decimals quiz for Ana" })
      .textContent,
  ).toBe("0");
  expect(
    screen.queryByRole("button", { name: "Review Decimals quiz for Zoe" }),
  ).toBeNull();
  expect(
    within(studentRows()[1]).getByText(messages.gradebook.notAssignedShort),
  ).toBeTruthy();
});

test("published comments open separately from the score review", async () => {
  render(gradebook());
  fireEvent.click(
    screen.getByRole("button", { name: "Comment for Ana · Fractions" }),
  );
  expect(await screen.findByText("Published feedback")).toBeTruthy();
  expect(state.reviews).not.toHaveBeenCalled();
});

test("server updates refresh visible scores and totals without remounting the gradebook", () => {
  const view = render(gradebook());
  state.reports.first = {
    ...state.reports.first!,
    rows: state.reports.first!.rows.map((row) =>
      row.studentId === anaId
        ? {
            ...row,
            scores: {
              ...row.scores,
              [assignmentId]: { ...row.scores[assignmentId], points: 90 },
            },
            total: { percentage: 45, grade: 2.25, provisional: true },
          }
        : row,
    ),
  };
  view.rerender(gradebook());
  expect(
    screen.getByRole("button", { name: "Review Fractions for Ana" })
      .textContent,
  ).toBe("90");
  expect(within(studentRows()[0]).getByText("45%")).toBeTruthy();
  expect(within(studentRows()[0]).getByText("2.25")).toBeTruthy();
});

test("group selection requests its own matrix and resets student pagination", () => {
  render(gradebook());
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
  fireEvent.click(screen.getByRole("option", { name: "Second term" }));
  expect(state.queries).toHaveBeenCalledWith(
    "courseGradebook:get",
    expect.objectContaining({ groupId: "second", pageIndex: 0 }),
  );
  expect(
    screen.getByRole("columnheader", { name: "Second term total" }),
  ).toBeTruthy();
  expect(screen.queryByRole("columnheader", { name: /^Fractions/ })).toBeNull();
});

test("the existing server pagination requests only the visible student matrix", () => {
  const students = Array.from({ length: 30 }, (_, index) =>
    studentRecord(
      `student-${index}` as Id<"users">,
      `Student ${String(index).padStart(2, "0")}`,
    ),
  );
  state.students = students;
  state.reports.first!.rows = students.map((student) => ({
    studentId: student._id,
    scores: {},
    total: emptyTotal,
  }));
  render(gradebook());
  expect(studentRows()).toHaveLength(25);
  expect(screen.queryByText("Student 29")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Go to next page" }));
  expect(screen.getByText("Student 29")).toBeTruthy();
  expect(screen.queryByText("Student 00")).toBeNull();
  expect(studentRows()).toHaveLength(5);
  expect(state.queries).toHaveBeenCalledWith(
    "courseGradebook:get",
    expect.objectContaining({ pageIndex: 1 }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Student" }));
  expect(state.queries).toHaveBeenCalledWith(
    "courseGradebook:get",
    expect.objectContaining({
      pageIndex: 0,
      studentIds: [...students].reverse().map((student) => student._id),
    }),
  );
  expect(new Set(state.queries.mock.calls.map(([name]) => name))).toEqual(
    new Set([
      "classes:getStudents",
      "courseGradebook:get",
      "courseGradebookPublications:getOverview",
    ]),
  );
});

test("plus opens the column form with the group currently displayed", () => {
  render(gradebook());
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
  fireEvent.click(screen.getByRole("option", { name: "Second term" }));
  fireEvent.click(screen.getByRole("button", { name: messages.gradebook.add }));
  expect(screen.getByRole("dialog", { name: "Manual column" })).toBeTruthy();
  expect(state.columns.mock.lastCall?.[0]).toMatchObject({
    classId,
    groupId: "second",
  });
});

test("a custom manual column renders its name and opens the grade editor instead of a task review", () => {
  const id = "manual-note" as Id<"courseGradebookColumns">;
  state.reports.first!.manualPreview = true;
  state.reports.first!.activities.push({
    id,
    manual: true,
    quiz: false,
    title: "Participation",
    category: "custom:participation",
    categoryName: "Participation category",
    startAt: 1,
    maxPoints: 20,
    decimalPlaces: 2,
    grading: { maxPoints: 20, scaleMax: 100, decimalPlaces: 2 },
    version: 0,
  });
  for (const row of state.reports.first!.rows)
    row.scores[id] = {
      points: null,
      version: 0,
      assigned: true,
      hasDraft: false,
      needsReview: false,
    };
  render(gradebook());
  expect(screen.getByText("Participation category")).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: /Review Participation.*Ana/ }),
  );
  expect(screen.getByRole("dialog", { name: "Manual grade" })).toBeTruthy();
  expect(state.manualReviews.mock.lastCall?.[0]).toMatchObject({
    studentId: anaId,
    column: { id, maxPoints: 20 },
  });
  expect(state.reviews).not.toHaveBeenCalled();
});
