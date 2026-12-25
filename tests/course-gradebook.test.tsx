import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  getFunctionName,
  type FunctionArgs,
  type FunctionReturnType,
} from "convex/server";
import { NextIntlClientProvider } from "next-intl";
import { ConvexError } from "convex/values";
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

const auth = vi.hoisted(() => ({ userId: "teacher-a" }));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => auth }));
const state = vi.hoisted(() => ({
  students: [] as Student[] | undefined,
  reports: {} as Record<string, Report | undefined>,
  queries: vi.fn(),
  readiness: null as
    | {
        studentId: Id<"users">;
        canPublish: boolean;
        issues: { activityId: string; issue?: string }[];
      }[]
    | Error
    | undefined
    | null,
  overview: undefined as
    | FunctionReturnType<typeof api.courseGradebookPublications.getOverview>
    | undefined,
  reviews: vi.fn(),
  columns: vi.fn(),
  saveGrade: vi.fn(),
  updateCourse: vi.fn(),
  setCategory: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), warning: state.warning, error: state.error },
}));
vi.mock("@/components/teaching/classes/course-gradebook-publication", () => ({
  CourseGradebookPublication: () => (
    <div role="dialog" aria-label="Publish confirmation" />
  ),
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
vi.mock("@/hooks/use-gradebook-readiness", () => ({
  useGradebookReadiness: (args: {
    studentIds: Id<"users">[];
    classId: Id<"classes">;
    groupId: string | null;
    activityCount: number;
    enabled: boolean;
  }) => {
    const size = Math.max(
      1,
      Math.min(25, Math.floor(200 / Math.max(1, args.activityCount))),
    );
    if (args.enabled)
      for (let offset = 0; offset < args.studentIds.length; offset += size)
        state.queries("courseGradebookPublications:getReadiness", {
          ...args,
          studentIds: [...args.studentIds].sort().slice(offset, offset + size),
        });
    const result =
      state.readiness === null
        ? args.studentIds.map((studentId) => ({
            studentId,
            canPublish: true,
            issues: [],
          }))
        : state.readiness;
    const rows = Array.isArray(result)
      ? result.map((row) => ({
          ...row,
          drafts:
            state.reports.first?.cells.filter(
              (cell) => cell.studentId === row.studentId && cell.score.hasDraft,
            ) ?? [],
        }))
      : [];
    return {
      rows,
      error: result instanceof Error ? result : undefined,
      loading: result === undefined,
      ready:
        args.enabled &&
        result !== undefined &&
        !(result instanceof Error) &&
        rows.length > 0 &&
        rows.every((r) => r.canPublish),
    };
  },
}));
vi.mock("convex/react", () => ({
  useQueries: () => ({}),
  usePaginatedQuery: () => ({ results: [], status: "Exhausted" }),
  useMutation: (reference: Parameters<typeof getFunctionName>[0]) => {
    const name = getFunctionName(reference);
    if (name === "classes:update") return state.updateCourse;
    if (name === "courseGradebookColumns:saveGrade") return state.saveGrade;
    if (name === "courseGradebook:setActivityCategory")
      return state.setCategory;
    return vi.fn();
  },
  useQuery: (
    reference: Parameters<typeof getFunctionName>[0],
    args: unknown,
  ) => {
    const name = getFunctionName(reference);
    state.queries(name, args);
    if (name === "courseGradebookColumns:get" && args === "skip")
      return undefined;
    if (name === "courseGradebookFinals:getState")
      return {
        latest: state.overview?.final,
        published: {
          ...state.overview?.finalPublished,
          wholePeriod: false,
          scaleMax: 100,
        },
      };
    if (name === "courseGradebookPublications:getOverview") {
      if (args === "skip" || !state.overview) return undefined;
      const current = state.overview.cuts.find(
        (cut) => cut.groupId === (args as { groupId: string | null }).groupId,
      );
      return {
        ...state.overview,
        publishedAt: current?.publishedAt ?? null,
        hasUnpublishedChanges: current?.hasUnpublishedChanges ?? false,
      };
    }
    if (name === "academicSettings:getGradingWeightsForCourse")
      return {
        weights: state.reports.first!.weights,
        institutionalWeights: null,
        overridden: true,
        version: 3,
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

import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { gradebookEditsSaved } from "@/components/teaching/classes/course-gradebook-edits";
import { useRef, useState } from "react";
import NextLink from "next/link";
import { RouterContext } from "next/dist/shared/lib/router-context.shared-runtime";
import type { NextRouter } from "next/router";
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

function gradebook(canManageClass = false) {
  return (
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <CourseGradebook classId={classId} canManageClass={canManageClass} />
    </NextIntlClientProvider>
  );
}

function studentRows() {
  return within(screen.getByRole("table")).getAllByRole("row").slice(1);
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
  sessionStorage.clear();
  auth.userId = "teacher-a";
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
    weights: [{ category: "assignment", weightBps: 10000 }],
    cells: [],
    cellBatches: [],
    activities: [
      {
        id: assignmentId,
        title: "Fractions",
        quiz: false,
        released: true,
        categoryVersion: 11,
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
        released: true,
        categoryVersion: 12,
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
            hasDraft: false,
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
  state.readiness = null;
  state.overview = {
    cuts: [
      { groupId: "first", publishedAt: null, hasUnpublishedChanges: false },
      { groupId: "second", publishedAt: null, hasUnpublishedChanges: false },
      { groupId: null, publishedAt: null, hasUnpublishedChanges: false },
    ],
    publishedCuts: 0,
    totalCuts: 2,
    publishedAt: null,
    hasUnpublishedChanges: false,
    final: null,
    finalPublished: null,
  };
  state.queries.mockClear();
  state.reviews.mockClear();
  state.columns.mockClear();
  state.saveGrade.mockReset();
  state.setCategory.mockReset();
  state.error.mockClear();
  state.warning.mockClear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("one header row shows the current average and each activity with its scale", () => {
  render(gradebook());
  const table = within(screen.getByRole("table"));
  expect(table.getAllByRole("row")).toHaveLength(3);
  expect(table.getByRole("columnheader", { name: "Student" })).toBeTruthy();
  expect(
    table.getByRole("columnheader", { name: /Current average/ }).textContent,
  ).toContain("/5");
  expect(
    table.getByRole("columnheader", { name: /^Fractions/ }).textContent,
  ).toContain("/100");
  expect(
    table.getByRole("columnheader", { name: /^Decimals quiz/ }).textContent,
  ).toContain("/10");
  expect(table.queryByRole("columnheader", { name: "Comment" })).toBeNull();
  expect(within(studentRows()[0]).getByText("Ana")).toBeTruthy();
  expect(within(studentRows()[1]).getByText("Zoe")).toBeTruthy();
  expect(within(studentRows()[0]).getAllByRole("cell")).toHaveLength(4);
  expect(within(studentRows()[0]).getByText("2")).toBeTruthy();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByRole("spinbutton")).toBeNull();
  expect(new Set(state.queries.mock.calls.map(([name]) => name))).toEqual(
    new Set([
      "classes:getStudents",
      "courseGradebook:get",
      "courseGradebookPublications:getOverview",
      "courseGradebookPublications:getReadiness",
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

test("the scale follows the activity title, separate from the category", () => {
  addManualColumn();
  render(gradebook());
  const header = screen.getByRole("columnheader", {
    name: /^Fractions\s+\/100/,
  });
  expect(
    screen.getByRole("button", { name: "Edit Participation /20" }),
  ).toBeTruthy();
  expect(within(header).getByText("Due 1/2/27")).toBeTruthy();
  const category = within(header).getByRole("button");
  expect(category.textContent).toBe("Assignments");
  expect(category.getAttribute("aria-haspopup")).toBe("menu");
  expect(category.classList.contains("cursor-pointer")).toBe(true);
  expect(category.querySelector("svg")).toBeTruthy();
  expect(header.textContent).not.toMatch(/AM|PM|–/);
  expect(header.querySelector("time")?.dateTime).toBe(
    "2027-01-03T02:00:00.000Z",
  );
});

test("each activity title links to that activity, and manual columns do not", () => {
  addManualColumn();
  render(gradebook());
  const header = screen.getByRole("columnheader", { name: /^Fractions/ });
  const link = within(header).getByRole("link", { name: /^Fractions/ });
  expect(link.getAttribute("href")).toBe(`?task=${assignmentId}`);
  expect(link.getAttribute("title")).toBe("View activity · Due 1/2/27");
  const manual = screen.getByRole("columnheader", { name: /Participation/ });
  expect(within(manual).queryByRole("link")).toBeNull();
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
  expect(screen.queryByText("Provisional")).toBeNull();
  const drafts = screen.getByRole("table").querySelectorAll("[data-draft]");
  expect(drafts).toHaveLength(1);
  expect(
    drafts[0].querySelector("button")?.getAttribute("aria-description"),
  ).toContain("Draft");
  expect(screen.queryByText("Private draft")).toBeNull();
  const scheduled = screen.getByRole("button", {
    name: "Review Decimals quiz for Ana",
  });
  expect(scheduled.textContent).toBe("0");
  expect(scheduled.querySelector("svg")).toBeNull();
  expect(scheduled.getAttribute("aria-description")).toBe(
    `0 · ${messages.gradebook.teacher.scheduled}`,
  );
});

test("a corrected quiz shows the draft next to its published score, including zero", () => {
  state.reports.first!.rows[0].scores[quizId] = {
    assigned: true,
    points: 9,
    publishedPoints: 0,
    hasDraft: true,
    needsReview: false,
  };
  render(gradebook());
  const quiz = screen.getByRole("button", {
    name: "Review Decimals quiz for Ana",
  });
  expect(quiz.getAttribute("aria-description")).toBe(
    "9 · Draft · Published · 0",
  );
  expect(within(quiz).getByText("Published · 0")).toBeTruthy();
});

test("a grade that needs review says so instead of looking ungraded", () => {
  state.reports.first!.rows[0].scores[quizId] = {
    assigned: true,
    points: null,
    hasDraft: true,
    needsReview: false,
    issue: "invalid",
  };
  render(gradebook());
  const cell = screen.getByRole("button", {
    name: "Review Decimals quiz for Ana",
  });
  expect(cell.textContent).toBe(messages.gradebook.reviewGrade);
  expect(cell.getAttribute("aria-description")).toBe(
    `${messages.gradebook.reviewGrade} · ${messages.gradebook.publication.issue.invalid}`,
  );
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

test("an empty roster shows guidance instead of a grid without students", () => {
  state.students = [];
  render(gradebook());
  expect(screen.getByText(messages.class.noStudents)).toBeTruthy();
  expect(screen.queryByRole("table")).toBeNull();
});

test("a group without activities offers manual grading without empty totals", () => {
  state.reports.first = { ...state.reports.second!, groupId: "first" };
  render(gradebook());
  expect(screen.getByText(messages.gradebook.noActivities)).toBeTruthy();
  expect(screen.queryByRole("table")).toBeNull();
  expect(
    screen.getByRole("button", { name: messages.gradebook.add }),
  ).toBeTruthy();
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

test("comments are absent from the table and remain accessible through the activity review", () => {
  render(gradebook());
  expect(screen.queryByText("Published feedback")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Comment for Ana · Fractions" }),
  ).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Review Fractions for Ana" }),
  );
  expect(screen.getByRole("dialog", { name: "Activity review" })).toBeTruthy();
});

test("unreleased activities explain availability instead of assignment or grading configuration", () => {
  const report = state.reports.first!;
  report.activities = report.activities.map((activity) => ({
    ...activity,
    released: false,
  }));
  for (const row of report.rows) {
    for (const score of Object.values(row.scores)) score.assigned = false;
    row.total = emptyTotal;
  }
  state.readiness = report.rows.map(({ studentId }) => ({
    studentId,
    canPublish: false,
    issues: [],
  }));
  render(gradebook());
  expect(screen.getAllByText(messages.gradebook.notYetAvailable)).toHaveLength(
    4,
  );
  expect(
    screen.getByText(messages.gradebook.publication.notYetAvailable),
  ).toBeTruthy();
  expect(screen.queryByText(messages.gradebook.notAssignedShort)).toBeNull();
  expect(
    screen.queryByText(messages.gradebook.publication.otherBlockers),
  ).toBeNull();
  expect(screen.queryByRole("button", { name: /^Review .+ for / })).toBeNull();
  expect(
    screen.queryByRole("button", { name: messages.gradebook.publication.open }),
  ).toBeNull();
});

test("a scheduled activity does not mask grading blockers in released activities", () => {
  const report = state.reports.first!;
  report.activities[1] = { ...report.activities[1], released: false };
  state.readiness = report.rows.map(({ studentId }) => ({
    studentId,
    canPublish: false,
    issues: [],
  }));
  render(gradebook());
  expect(
    screen.getByText(messages.gradebook.publication.otherBlockers),
  ).toBeTruthy();
  expect(
    screen.queryByText(messages.gradebook.publication.notYetAvailable),
  ).toBeNull();
});

test.each([false, true])(
  "pending %s activities have a visible review button",
  (quiz) => {
    state.reports.first!.activities[0].quiz = quiz;
    render(gradebook());
    const pending = screen.getByRole("button", {
      name: "Review Fractions for Zoe",
    });
    expect(pending.textContent).toBe("Pending");
    expect(pending.getAttribute("data-variant")).toBe("link");
    expect(pending.getAttribute("data-size")).toBe("default");
    expect(pending.classList.contains("w-full")).toBe(true);
    expect(pending.querySelector("svg")).toBeNull();
    expect(pending.classList.contains("cursor-pointer")).toBe(true);
    expect(screen.queryByText("Pending grade")).toBeNull();
    fireEvent.click(pending);
    expect(state.reviews.mock.lastCall?.[0]).toMatchObject({
      taskId: assignmentId,
      studentId: zoeId,
      quiz,
    });
  },
);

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
  expect(within(studentRows()[0]).queryByText("45%")).toBeNull();
  expect(within(studentRows()[0]).getByText("2.25")).toBeTruthy();
});

test("group selection requests its own matrix and resets student pagination", () => {
  render(gradebook());
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
  fireEvent.click(screen.getByRole("option", { name: /^Second term/ }));
  expect(state.queries).toHaveBeenCalledWith(
    "courseGradebook:get",
    expect.objectContaining({ groupId: "second", pageIndex: 0 }),
  );
  expect(
    within(screen.getByRole("combobox")).getByText("Second term"),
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
      "courseGradebookPublications:getReadiness",
    ]),
  );
});

test("plus opens the column form with the group currently displayed", () => {
  render(gradebook());
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
  fireEvent.click(screen.getByRole("option", { name: /^Second term/ }));
  fireEvent.click(screen.getByRole("button", { name: messages.gradebook.add }));
  expect(screen.getByRole("dialog", { name: "Manual column" })).toBeTruthy();
  expect(state.columns.mock.lastCall?.[0]).toMatchObject({
    classId,
    groupId: "second",
  });
});

test("a group that takes a final grade offers only that way to grade it", () => {
  state.reports.first = {
    ...state.reports.second!,
    groupId: "first",
    finalGradeOnly: true,
    finalGradeAvailable: true,
  };
  render(gradebook());
  expect(screen.getByLabelText(/Final grade · Ana/)).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: messages.gradebook.add }),
  ).toBeNull();
});

test("a group that only takes final grades never offers a column", () => {
  // Not available: it already has activities, or the course has no weights.
  state.reports.first = {
    ...state.reports.first!,
    finalGradeOnly: true,
    finalGradeAvailable: false,
  };
  render(gradebook());
  expect(
    screen.queryByRole("button", { name: messages.gradebook.add }),
  ).toBeNull();
});

function addManualColumn(points: number | null = null) {
  const id = "manual-note" as Id<"courseGradebookColumns">;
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
      points,
      version: 0,
      assigned: true,
      hasDraft: false,
      needsReview: false,
    };
  return id;
}

test("the manual draft marker labels the corresponding input", () => {
  const id = addManualColumn(9);
  state.reports.first!.rows[0].scores[id].hasDraft = true;
  render(gradebook());
  const input = screen.getByRole("spinbutton", { name: /Participation · Ana/ });
  expect(input.getAttribute("aria-description")).toBe(
    messages.gradebook.teacher.draft,
  );
  const marker = input.closest("label")!.querySelector("svg")!;
  expect(marker.getAttribute("aria-hidden")).toBe("true");
  expect(marker.closest("label")?.control).toBe(input);
  const published = screen.getByRole("spinbutton", {
    name: /Participation · Zoe/,
  });
  expect(published.closest("td")!.querySelector("svg")).toBeNull();
});

test("the category menu only changes the selected task, with the version shown", async () => {
  addManualColumn();
  render(gradebook());
  expect(
    screen.getAllByRole("button", { name: /Change category/ }),
  ).toHaveLength(2);
  const trigger = screen.getByRole("button", {
    name: "Change category for Fractions (Assignments)",
  });
  fireEvent.keyDown(trigger, { key: "Enter" });
  const selected = await screen.findByRole("menuitemradio", {
    name: "Assignments",
  });
  expect(selected.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(selected);
  expect(state.setCategory).not.toHaveBeenCalled();
  fireEvent.keyDown(trigger, { key: "Enter" });
  fireEvent.click(
    await screen.findByRole("menuitemradio", { name: "Quizzes" }),
  );
  expect(state.setCategory).toHaveBeenCalledExactlyOnceWith({
    taskId: assignmentId,
    category: "quiz",
    expectedUpdatedAt: 11,
  });
  expect(state.reviews).not.toHaveBeenCalled();
  expect(state.saveGrade).not.toHaveBeenCalled();
});

test("the category menu offers the course's own categories with their weights", async () => {
  state.reports.first!.weights = [
    { category: "assignment", weightBps: 5000 },
    { category: "custom:test", name: "Test", weightBps: 3000 },
    {
      category: "custom:participation",
      name: "Participation",
      weightBps: 2000,
    },
  ];
  const quiz = state.reports.first!.activities[1];
  Object.assign(quiz, { category: "custom:test", categoryName: "Test" });
  render(gradebook());
  const trigger = screen.getByRole("button", {
    name: "Change category for Decimals quiz (Test)",
  });
  expect(trigger.textContent).toBe("Test");
  fireEvent.keyDown(trigger, { key: "Enter" });
  expect(
    (await screen.findAllByRole("menuitemradio")).map(
      (item) => item.textContent,
    ),
  ).toEqual(["Quizzes0%", "Assignments50%", "Test30%", "Participation20%"]);
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Participation" }));
  expect(state.setCategory).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ category: "custom:participation" }),
  );
});

test("unclassified activities can be categorized, and conflicts never overwrite the visible grade", async () => {
  const [assignment, quiz] = state.reports.first!.activities;
  delete assignment.category;
  if (!("manual" in quiz)) delete quiz.categoryVersion;
  state.setCategory.mockRejectedValueOnce(
    new ConvexError("GRADING_CATEGORY_CHANGED"),
  );
  render(gradebook());
  expect(
    screen.getAllByRole("button", { name: /Change category/ }),
  ).toHaveLength(1);
  fireEvent.keyDown(
    screen.getByRole("button", { name: /Change category for Fractions/ }),
    { key: "Enter" },
  );
  fireEvent.click(
    await screen.findByRole("menuitemradio", { name: "Assignments" }),
  );
  await waitFor(() =>
    expect(state.error).toHaveBeenCalledWith(
      messages.grading.weights.categoryChanged,
    ),
  );
  expect(screen.getByText(messages.grading.weights.unclassified)).toBeTruthy();
});

test("a custom manual column renders an inline input for each student without comment columns", () => {
  const id = addManualColumn();
  state.readiness = [
    {
      studentId: anaId,
      canPublish: false,
      issues: [{ activityId: id, issue: "pending" }],
    },
    { studentId: zoeId, canPublish: true, issues: [] },
  ];
  render(gradebook());
  expect(screen.getByText("Participation category · 0 %")).toBeTruthy();
  const input = screen.getByRole("spinbutton", { name: /Participation · Ana/ });
  expect(input.closest("[data-draft]")).toBeNull();
  expect(input.getAttribute("max")).toBe("20");
  expect(input.getAttribute("step")).toBe("0.01");
  expect(screen.getAllByRole("spinbutton")).toHaveLength(2);
  expect(screen.queryByRole("columnheader", { name: "Comment" })).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(state.reviews).not.toHaveBeenCalled();
});

test("publication stays hidden while checking, on errors, or until its official state is known", () => {
  state.readiness = undefined;
  const view = render(gradebook());
  const publish = () =>
    screen.queryByRole("button", { name: messages.gradebook.publication.open });
  expect(publish()).toBeNull();
  expect(
    screen.getByText(messages.gradebook.publication.checking),
  ).toBeTruthy();
  state.readiness = new Error("offline");
  view.rerender(gradebook());
  expect(publish()).toBeNull();
  expect(
    screen.queryByText(messages.gradebook.publication.checking),
  ).toBeNull();
  const overview = state.overview;
  state.readiness = null;
  state.overview = undefined;
  view.rerender(gradebook());
  expect(publish()).toBeNull();
  state.overview = overview;
  view.rerender(gradebook());
  expect(publish()).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("missing grades show only their count and publication appears automatically when all are valid", () => {
  state.readiness = [
    { studentId: anaId, canPublish: true, issues: [] },
    {
      studentId: zoeId,
      canPublish: false,
      issues: [{ activityId: assignmentId, issue: "pending" }],
    },
  ];
  const view = render(gradebook());
  expect(screen.getByText("1 grade remaining.")).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: messages.gradebook.publication.open }),
  ).toBeNull();
  expect(screen.queryByRole("button", { name: "View pending" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Show all" })).toBeNull();
  expect(studentRows()).toHaveLength(2);
  const requests = state.queries.mock.calls.filter(
    ([name]) => name === "courseGradebook:get",
  );
  expect(
    requests.every(
      ([, args]) =>
        Array.isArray(args.studentIds) && args.studentIds.length === 2,
    ),
  ).toBe(true);
  state.readiness = null;
  view.rerender(gradebook());
  expect(screen.queryByText("1 grade remaining.")).toBeNull();
  expect(
    (
      screen.getByRole("button", {
        name: messages.gradebook.publication.open,
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(false);
  expect(screen.queryByRole("dialog")).toBeNull();
});

test.each(["quiz_incomplete", "submission_changed", "invalid"] as const)(
  "invalid or unreviewed grades still hide publication: %s",
  (issue) => {
    state.readiness = [
      {
        studentId: anaId,
        canPublish: false,
        issues: [{ activityId: quizId, issue }],
      },
      { studentId: zoeId, canPublish: true, issues: [] },
    ];
    render(gradebook());
    expect(
      screen.queryByRole("button", {
        name: messages.gradebook.publication.open,
      }),
    ).toBeNull();
    expect(
      screen.getByText(
        issue === "invalid"
          ? messages.gradebook.publication.otherBlockers
          : "1 grade remaining.",
      ),
    ).toBeTruthy();
  },
);

test("readiness includes students beyond the visible page without filtering the roster", () => {
  const roster = Array.from({ length: 31 }, (_, index) =>
    studentRecord(
      `id-${index}` as Id<"users">,
      `Student ${String(index).padStart(2, "0")}`,
    ),
  );
  state.students = roster;
  state.reports.first!.rows = roster.map((student) => ({
    studentId: student._id,
    total: emptyTotal,
    scores: {
      [assignmentId]: {
        points: null,
        assigned: true,
        hasDraft: false,
        needsReview: false,
      },
    },
  }));
  state.readiness = roster.map((student, index) => ({
    studentId: student._id,
    canPublish: index !== 30,
    issues:
      index === 30 ? [{ activityId: assignmentId, issue: "pending" }] : [],
  }));
  const view = render(gradebook());
  expect(screen.queryByText("Student 30")).toBeNull();
  expect(screen.getByText("1 grade remaining.")).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: messages.gradebook.publication.open }),
  ).toBeNull();
  expect(studentRows()).toHaveLength(25);
  state.readiness = null;
  view.rerender(gradebook());
  expect(
    screen.getByRole("button", { name: messages.gradebook.publication.open }),
  ).toBeTruthy();
});

test("whole-period corrections offer only an update to the final grade", () => {
  state.reports.first = {
    ...state.reports.first!,
    groups: [],
    groupId: null,
    ungroupedAvailable: false,
  };
  state.overview!.cuts = [
    { groupId: null, publishedAt: 1, hasUnpublishedChanges: true },
  ];
  render(gradebook());
  expect(
    screen.getByRole("button", { name: messages.gradebook.teacher.review }),
  ).toBeTruthy();
  expect(screen.queryByRole("combobox")).toBeNull();
});

test("a published cut has no action until saved corrections are complete and valid", () => {
  state.overview!.cuts[0] = {
    groupId: "first",
    publishedAt: 1,
    hasUnpublishedChanges: false,
  };
  const view = render(gradebook());
  expect(
    screen.queryByRole("button", { name: messages.gradebook.publication.open }),
  ).toBeNull();
  expect(
    screen.queryByRole("button", {
      name: messages.gradebook.teacher.review,
    }),
  ).toBeNull();
  state.overview!.cuts[0].hasUnpublishedChanges = true;
  state.readiness = [
    {
      studentId: anaId,
      canPublish: false,
      issues: [{ activityId: assignmentId, issue: "pending" }],
    },
    { studentId: zoeId, canPublish: true, issues: [] },
  ];
  view.rerender(gradebook());
  expect(
    screen.queryByRole("button", {
      name: messages.gradebook.teacher.review,
    }),
  ).toBeNull();
  state.readiness = null;
  view.rerender(gradebook());
  expect(
    screen.getByRole("button", { name: messages.gradebook.teacher.review }),
  ).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  state.overview!.cuts[0].hasUnpublishedChanges = false;
  view.rerender(gradebook());
  expect(
    screen.queryByRole("button", {
      name: messages.gradebook.teacher.review,
    }),
  ).toBeNull();
});

test("cut publication statuses live inside the selector and preserve the publication action hierarchy", () => {
  state.overview!.cuts[0] = {
    groupId: "first",
    publishedAt: 1,
    hasUnpublishedChanges: true,
  };
  state.overview!.cuts[1] = {
    groupId: "second",
    publishedAt: 2,
    hasUnpublishedChanges: false,
  };
  render(gradebook());
  expect(
    screen
      .getByRole("heading", { name: messages.gradebook.teacher.title })
      .classList.contains("sr-only"),
  ).toBe(true);
  expect(
    within(screen.getByRole("combobox")).getByText(
      messages.gradebook.workflow.changed,
    ),
  ).toBeTruthy();
  expect(screen.queryByText(/cuts published/)).toBeNull();
  expect(screen.queryByText(/Published Jan/)).toBeNull();
  expect(
    screen
      .getByRole("button", { name: messages.gradebook.add })
      .getAttribute("data-variant"),
  ).toBe("outline");
  expect(
    screen
      .getByRole("button", {
        name: messages.gradebook.teacher.review,
      })
      .getAttribute("data-variant"),
  ).toBe("default");
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
  expect(
    within(screen.getByRole("option", { name: /^First term/ })).getByText(
      messages.gradebook.workflow.changed,
    ),
  ).toBeTruthy();
  expect(
    screen.queryByRole("option", {
      name: messages.gradebook.workflow.courseFinal,
    }),
  ).toBeNull();
  const second = screen.getByRole("option", { name: /^Second term/ });
  expect(second.classList.contains("focus:bg-muted")).toBe(true);
  expect(second.classList.contains("focus:bg-accent")).toBe(false);
  expect(
    within(second).getByText(messages.gradebook.workflow.published),
  ).toBeTruthy();
  fireEvent.click(second);
  expect(
    within(screen.getByRole("combobox")).getByText(
      messages.gradebook.workflow.published,
    ),
  ).toBeTruthy();
});

test("invalid inline edits block publication, category changes, cut changes and sorting without losing the value", async () => {
  addManualColumn(10);
  render(gradebook());
  const input = screen.getAllByRole("spinbutton")[0] as HTMLInputElement;
  fireEvent.change(input, { target: { value: "999" } });
  const publish = screen.getByRole("button", {
    name: messages.gradebook.publication.open,
  });
  fireEvent.blur(input, { relatedTarget: publish });
  fireEvent.click(publish);
  expect(
    screen.queryByRole("dialog", { name: "Publish confirmation" }),
  ).toBeNull();
  expect(state.warning).toHaveBeenCalledWith(
    messages.gradebook.manual.pendingChanges,
  );
  expect(input.getAttribute("aria-invalid")).toBe("true");
  fireEvent.keyDown(
    screen.getByRole("button", { name: /Change category for Fractions/ }),
    { key: "Enter" },
  );
  fireEvent.click(
    await screen.findByRole("menuitemradio", { name: "Quizzes" }),
  );
  expect(state.setCategory).not.toHaveBeenCalled();
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
  fireEvent.click(screen.getByRole("option", { name: /^Second term/ }));
  expect(screen.getByRole("combobox").textContent).toContain("First term");
  fireEvent.click(screen.getByRole("button", { name: "Student" }));
  expect(studentRows()[0].textContent).toContain("Ana");
  expect(input.value).toBe("999");
  expect(state.saveGrade).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "10" } });
  fireEvent.click(publish);
  expect(
    screen.getByRole("dialog", { name: "Publish confirmation" }),
  ).toBeTruthy();
});

test("pagination cannot discard an invalid inline grade", () => {
  addManualColumn(10);
  state.reports.first!.pageSize = 1;
  render(gradebook());
  const input = screen.getByRole("spinbutton") as HTMLInputElement;
  fireEvent.change(input, { target: { value: "999" } });
  fireEvent.click(screen.getByRole("button", { name: "Go to next page" }));
  expect(input.value).toBe("999");
  expect(studentRows()[0].textContent).toContain("Ana");
});

test("a failed save keeps the edit and blocks publication until the saved value is restored", async () => {
  addManualColumn(10);
  state.saveGrade.mockRejectedValueOnce(new Error("network failure"));
  render(gradebook());
  const input = screen.getAllByRole("spinbutton")[0] as HTMLInputElement;
  fireEvent.change(input, { target: { value: "12" } });
  fireEvent.blur(input);
  await waitFor(() =>
    expect(screen.getByText(messages.gradebook.manual.saveError)).toBeTruthy(),
  );
  fireEvent.click(
    screen.getByRole("button", { name: messages.gradebook.publication.open }),
  );
  expect(
    screen.queryByRole("dialog", { name: "Publish confirmation" }),
  ).toBeNull();
  expect(input.value).toBe("12");
});

test("publication waits for the save and its subscription before using the corrected grade", async () => {
  const id = addManualColumn(10);
  let finish!: (version: number) => void;
  state.saveGrade.mockImplementationOnce(
    () =>
      new Promise<number>((resolve) => {
        finish = resolve;
      }),
  );
  const view = render(gradebook());
  const input = screen.getAllByRole("spinbutton")[0] as HTMLInputElement;
  fireEvent.change(input, { target: { value: "12" } });
  fireEvent.blur(input);
  const publish = screen.getByRole("button", {
    name: messages.gradebook.publication.open,
  });
  fireEvent.click(publish);
  expect(
    screen.queryByRole("dialog", { name: "Publish confirmation" }),
  ).toBeNull();
  finish(1);
  await waitFor(() => expect(input.readOnly).toBe(true));
  fireEvent.click(publish);
  expect(
    screen.queryByRole("dialog", { name: "Publish confirmation" }),
  ).toBeNull();
  for (const row of state.reports.first!.rows)
    row.scores[id] = { ...row.scores[id], points: 12, version: 1 };
  view.rerender(gradebook());
  await waitFor(() => expect(input.readOnly).toBe(false));
  fireEvent.click(publish);
  expect(
    screen.getByRole("dialog", { name: "Publish confirmation" }),
  ).toBeTruthy();
});

test("course tab changes preserve failed inline saves until the grade is resolved", async () => {
  addManualColumn(10);
  state.saveGrade.mockRejectedValue(new Error("offline"));
  function CourseTabs() {
    const [tab, setTab] = useState("gradebook");
    const root = useRef<HTMLDivElement>(null);
    return (
      <div ref={root}>
        <Tabs
          value={tab}
          onValueChange={(next) => {
            if (
              tab === "gradebook" &&
              !gradebookEditsSaved(
                root.current,
                messages.gradebook.manual.pendingChanges,
              )
            )
              return;
            setTab(next);
          }}
        >
          <TabsList>
            <TabsTrigger value="gradebook">Grades tab</TabsTrigger>
            <TabsTrigger value="other">Activities tab</TabsTrigger>
          </TabsList>
          <TabsContent value="gradebook">{gradebook()}</TabsContent>
          <TabsContent value="other">Activities</TabsContent>
        </Tabs>
      </div>
    );
  }
  render(<CourseTabs />);
  const input = screen.getAllByRole("spinbutton")[0] as HTMLInputElement;
  fireEvent.change(input, { target: { value: "12" } });
  fireEvent.blur(input);
  await waitFor(() =>
    expect(screen.getByText(messages.gradebook.manual.saveError)).toBeTruthy(),
  );
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Activities tab" }), {
    button: 0,
    ctrlKey: false,
  });
  expect(input.value).toBe("12");
  expect(
    screen.getByRole("tab", { name: "Grades tab" }).getAttribute("data-state"),
  ).toBe("active");
  fireEvent.change(input, { target: { value: "10" } });
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Activities tab" }), {
    button: 0,
    ctrlKey: false,
  });
  expect(screen.queryByRole("spinbutton")).toBeNull();
});

test.each([false, true])(
  "publication detects an off-page edit with blocked storage: %s",
  async (blockedStorage) => {
    if (blockedStorage)
      vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw new DOMException("Storage full", "QuotaExceededError");
      });
    addManualColumn(10);
    state.reports.first!.pageSize = 1;
    state.saveGrade.mockRejectedValue(new Error("offline"));
    const view = render(gradebook());
    fireEvent.click(screen.getByRole("button", { name: "Go to next page" }));
    fireEvent.change(screen.getByRole("spinbutton"), {
      target: { value: "12" },
    });
    fireEvent.blur(screen.getByRole("spinbutton"));
    await screen.findByText(messages.gradebook.manual.saveError);
    view.unmount();
    render(gradebook());
    expect((screen.getByRole("spinbutton") as HTMLInputElement).value).toBe(
      "10",
    );
    fireEvent.click(
      screen.getByRole("button", { name: messages.gradebook.publication.open }),
    );
    expect(
      screen.queryByRole("dialog", { name: "Publish confirmation" }),
    ).toBeNull();
    expect(state.warning).toHaveBeenCalledWith(
      messages.gradebook.manual.unsavedDrafts,
    );
    fireEvent.click(screen.getByRole("button", { name: "Go to next page" }));
    expect((screen.getByRole("spinbutton") as HTMLInputElement).value).toBe(
      "12",
    );
    fireEvent.change(screen.getByRole("spinbutton"), {
      target: { value: "10" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: messages.gradebook.publication.open }),
    );
    expect(
      screen.getByRole("dialog", { name: "Publish confirmation" }),
    ).toBeTruthy();
  },
);

test.each([false, true])(
  "an internal course link restores failed edits with blocked storage: %s",
  async (blockedStorage) => {
    if (blockedStorage)
      vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw new DOMException("Storage full", "QuotaExceededError");
      });
    addManualColumn(10);
    state.saveGrade.mockRejectedValue(new Error("offline"));
    function CourseRoute() {
      const [course, setCourse] = useState(true);
      const router = {
        pathname: "/course",
        route: "/course",
        query: {},
        asPath: "/course",
        basePath: "",
        isReady: true,
        isFallback: false,
        isPreview: false,
        isLocaleDomain: false,
        push: async () => {
          setCourse(false);
          return true;
        },
        replace: async () => true,
        prefetch: async () => {},
        back: () => {},
        forward: () => {},
        reload: () => {},
        beforePopState: () => {},
        events: { on: () => {}, off: () => {}, emit: () => {} },
      } as NextRouter;
      return (
        <RouterContext.Provider value={router}>
          {course ? (
            <>
              <NextLink href="/classes" prefetch={false}>
                Courses
              </NextLink>
              {gradebook()}
            </>
          ) : (
            <button onClick={() => setCourse(true)}>Return to course</button>
          )}
        </RouterContext.Provider>
      );
    }
    render(<CourseRoute />);
    const input = screen.getAllByRole("spinbutton")[0] as HTMLInputElement;
    fireEvent.change(input, { target: { value: "12" } });
    fireEvent.blur(input);
    await screen.findByText(messages.gradebook.manual.saveError);
    fireEvent.click(screen.getByRole("link", { name: "Courses" }));
    expect(screen.queryByRole("spinbutton")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Return to course" }));
    expect(
      (screen.getAllByRole("spinbutton")[0] as HTMLInputElement).value,
    ).toBe("12");
    fireEvent.click(
      screen.getByRole("button", { name: messages.gradebook.publication.open }),
    );
    expect(
      screen.queryByRole("dialog", { name: "Publish confirmation" }),
    ).toBeNull();
    fireEvent.change(screen.getAllByRole("spinbutton")[0], {
      target: { value: "10" },
    });
  },
);

test("switching staff accounts cannot carry another actor's in-flight cell value", async () => {
  addManualColumn(10);
  let finish!: (version: number) => void;
  state.saveGrade.mockImplementationOnce(
    () =>
      new Promise<number>((resolve) => {
        finish = resolve;
      }),
  );
  const view = render(gradebook());
  fireEvent.change(screen.getAllByRole("spinbutton")[0], {
    target: { value: "12" },
  });
  fireEvent.blur(screen.getAllByRole("spinbutton")[0]);
  auth.userId = "teacher-b";
  view.rerender(gradebook());
  const input = screen.getAllByRole("spinbutton")[0] as HTMLInputElement;
  expect(input.value).toBe("10");
  expect(input.readOnly).toBe(false);
  finish(1);
  await waitFor(() => expect(input.value).toBe("10"));
});

test("only assignment drafts for this teacher, cut and roster block publication across pages", () => {
  state.reports.first!.pageSize = 1;
  const key = `flexidual:task-grade:teacher-a:${assignmentId}:${zoeId}`;
  const draft = JSON.stringify({
    points: "90",
    comment: "",
    version: 1,
    submissionRevision: 1,
    operationId: "local",
  });
  for (const k of [
    key,
    key.replace("teacher-a", "other"),
    key.replace(assignmentId, "other"),
    key.replace(zoeId, "other"),
  ])
    sessionStorage.setItem(k, draft);
  render(gradebook());
  const publish = screen.getByRole("button", {
    name: messages.gradebook.publication.open,
  });
  fireEvent.click(publish);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(state.warning).toHaveBeenCalledWith(
    messages.gradebook.manual.unsavedDrafts,
  );
  sessionStorage.removeItem(key);
  fireEvent.click(publish);
  expect(
    screen.getByRole("dialog", { name: "Publish confirmation" }),
  ).toBeTruthy();
});

test("inactive accounts are excluded from the gradebook and publication checks", () => {
  state.students!.find((student) => student._id === zoeId)!.isActive = false;
  render(gradebook());
  expect(studentRows()).toHaveLength(1);
  expect(screen.queryByText("Zoe")).toBeNull();
  expect(state.queries).toHaveBeenCalledWith(
    "courseGradebookPublications:getReadiness",
    expect.objectContaining({ studentIds: [anaId] }),
  );
});

test.each([
  { admin: false, closed: false, editable: false },
  { admin: true, closed: false, editable: true },
  { admin: true, closed: true, editable: false },
])(
  "course weights respect course editing rights and closure ($admin, $closed)",
  async ({ admin, closed, editable }) => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    state.reports.first!.closed = closed;
    render(gradebook(admin));
    expect(
      !!screen.queryByRole("button", { name: messages.gradebook.add }),
    ).toBe(!closed);
    fireEvent.click(
      screen.getByRole("button", { name: messages.gradebook.teacher.weights }),
    );
    const dialog = within(
      screen.getByRole("dialog", {
        name: messages.gradebook.teacher.courseWeights,
      }),
    );
    expect(
      !!dialog.queryAllByRole("button", { name: messages.common.save }).length,
    ).toBe(editable);
    if (!editable) expect(dialog.getByText("100 %")).toBeTruthy();
    else {
      const save = dialog.getAllByRole("button", {
        name: messages.common.save,
      })[0];
      expect(save.hasAttribute("disabled")).toBe(true);
      fireEvent.click(dialog.getByRole("checkbox"));
      fireEvent.click(save);
      expect(state.updateCourse).toHaveBeenCalledExactlyOnceWith({
        classId,
        gradingWeights: null,
        expectedGradingWeightsVersion: 3,
        replaceCategories: true,
      });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    }
  },
);

test("draft marks stay on individual grades even when the whole column is in draft", () => {
  const report = state.reports.first!;
  report.rows[1].scores[assignmentId].points = 0;
  render(gradebook());
  const table = screen.getByRole("table");
  expect(table.querySelectorAll("tbody [data-draft]")).toHaveLength(2);
  expect(table.querySelector("thead [data-draft]")).toBeNull();
  expect(
    screen
      .getByRole("button", { name: "Review Fractions for Zoe" })
      .getAttribute("aria-description"),
  ).toBe("0 · Draft");
});

test("the published course final remains in the period selector during recalculation and preserves the selected period", () => {
  const published = {
    id: "final" as Id<"courseGradebookFinals">,
    status: "published" as const,
    publishedAt: 1,
    processedStudents: 2,
    failure: undefined,
    blockedGroupId: undefined,
    blockedStudentId: undefined,
  };
  state.overview!.finalPublished = published;
  state.overview!.final = { ...published, status: "preparing" };
  render(gradebook());
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
  fireEvent.click(
    screen.getByRole("option", {
      name: messages.gradebook.workflow.courseFinal,
    }),
  );
  expect(
    screen.getByRole("heading", {
      name: messages.gradebook.workflow.courseFinal,
    }),
  ).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", {
      name: messages.gradebook.workflow.backToGrades,
    }),
  );
  expect(screen.getByRole("combobox").textContent).toContain("First term");
});

function draftCell(studentId: Id<"users">): Report["cells"][number] {
  return {
    studentId,
    activityId: assignmentId,
    score: state.reports.first!.rows[0].scores[assignmentId],
    previous: { points: 75 },
    contribution: {
      assigned: true,
      points: 80,
      maxPoints: 100,
      category: "assignment",
    },
  };
}

test("a published whole period has one counted review action and an inline publication date", () => {
  state.reports.first = {
    ...state.reports.first!,
    groups: [],
    groupId: null,
    ungroupedAvailable: false,
    cells: [draftCell(anaId), draftCell(zoeId)],
  };
  state.overview!.cuts = [
    { groupId: null, publishedAt: 1, hasUnpublishedChanges: true },
  ];
  render(gradebook());
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(screen.queryByText("View final grade")).toBeNull();
  expect(screen.queryByText("2 drafts")).toBeNull();
  expect(
    screen.queryByRole("button", { name: messages.gradebook.teacher.review }),
  ).toBeNull();
  expect(
    screen.getByText(/^Final grade published/).getAttribute("datetime"),
  ).toBe(new Date(1).toISOString());
  fireEvent.click(screen.getByRole("button", { name: "Review 2 drafts" }));
  expect(
    screen.getByRole("dialog", { name: "Publish confirmation" }),
  ).toBeTruthy();
});

test("previewing drafts before first publication leaves the publish action separate", () => {
  state.reports.first!.cells = [draftCell(anaId)];
  render(gradebook());
  expect(
    screen.getByRole("button", { name: messages.gradebook.publication.open }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Review 1 draft" }));
  const preview = within(
    screen.getByRole("dialog", { name: messages.gradebook.teacher.review }),
  );
  expect(preview.getByText(/75 → 80/)).toBeTruthy();
  expect(preview.queryByText("Zoe")).toBeNull();
  expect(
    screen.queryByRole("dialog", { name: "Publish confirmation" }),
  ).toBeNull();
});

test("drafts can be compared without starting a publication while grades are missing", () => {
  state.overview!.cuts[0] = {
    groupId: "first",
    publishedAt: 1,
    hasUnpublishedChanges: true,
  };
  state.readiness = [
    {
      studentId: anaId,
      canPublish: false,
      issues: [{ activityId: quizId, issue: "pending" }],
    },
  ];
  state.reports.first!.cells = [draftCell(anaId)];
  render(gradebook());
  fireEvent.click(screen.getByRole("button", { name: "Review 1 draft" }));
  const preview = within(
    screen.getByRole("dialog", { name: messages.gradebook.teacher.review }),
  );
  expect(preview.getByText(/75 → 80/)).toBeTruthy();
  expect(
    screen.queryByRole("dialog", { name: "Publish confirmation" }),
  ).toBeNull();
  expect(
    preview.queryByRole("button", {
      name: messages.gradebook.publication.update,
    }),
  ).toBeNull();
});
