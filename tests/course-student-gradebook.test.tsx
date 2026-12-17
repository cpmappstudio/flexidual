import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { NextIntlClientProvider } from "next-intl";
import { getFunctionName, type FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import messages from "@/messages/en.json";
import { CourseStudentGradebook } from "@/components/teaching/classes/course-student-gradebook";
const mock = vi.hoisted(() => ({
  details: vi.fn(),
  review: vi.fn(),
  query: vi.fn(),
  data: undefined as
    | FunctionReturnType<typeof api.courseGradebookPublications.getMyGrades>
    | undefined,
}));
vi.mock("convex/react", () => ({
  useQueries: (
    requests: Record<
      string,
      { query: Parameters<typeof getFunctionName>[0]; args: unknown }
    >,
  ) =>
    Object.fromEntries(
      Object.entries(requests).map(([key, { query, args }]) => [
        key,
        mock.details(getFunctionName(query), args),
      ]),
    ),
  useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
    if (args === "skip") return undefined;
    const name = getFunctionName(ref);
    if (name === "courseQuizzes:getReview") return mock.review(args);
    if (name !== "courseGradebookPublications:getMyGrades")
      throw new Error(name);
    mock.query(name, args);
    return mock.data;
  },
}));
vi.mock("@/hooks/use-task-file-request", () => ({
  useTaskFileRequest: () => vi.fn(),
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
function activityDetails(task: object | null, submission: object) {
  mock.details.mockImplementation((name: string) => {
    if (name === "courseTasks:get")
      return task && { classId: "course", ...task };
    if (name === "courseTaskSubmissions:get") return submission;
    throw new Error(name);
  });
}
beforeEach(() => {
  mock.review.mockReset();
  activityDetails({ kind: "assignment" }, { files: [], submissionRevision: 0 });
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
});
const empty = {
  zeroWeightCategories: [],
  timeZone: "America/Bogota",
  activities: [],
  cells: [],
  tooManyActivities: false,
  groups: [],
  groupId: null,
  final: null,
  publication: null,
};
function view() {
  return render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <CourseStudentGradebook classId={"course" as Id<"classes">} />
    </NextIntlClientProvider>,
  );
}
test("unpublished grades have no fabricated total or editable fields", () => {
  mock.data = { ...empty };
  view();
  expect(screen.getByRole("status").textContent).toBe(
    messages.gradebook.student.noActivities,
  );
  expect(screen.queryByText(messages.gradebook.student.noGrades)).toBeNull();
  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.queryByRole("spinbutton")).toBeNull();
});
function officialGrades(): NonNullable<typeof mock.data> {
  const activityId = "activity" as Id<"courseGradebookColumns">;
  return {
    ...empty,
    groups: [],
    groupId: null,
    final: null,
    publication: {
      publishedAt: Date.parse("2026-12-13T02:00:00Z"),
      revision: 1,
      context: {
        className: "Math",
        groupName: null,
        periodName: "2030",
        policy: { scaleMax: 5, decimalPlaces: 2, defaultMaxPoints: 20 },
        weights: [{ category: "assignment", weightBps: 10000 }],
      },
      activities: [
        {
          id: activityId,
          source: "manual",
          title: "Attendance",
          category: "assignment",
          startAt: 1,
          grading: { maxPoints: 20, scaleMax: 5, decimalPlaces: 2 },
        },
      ],
      cells: [
        {
          activityId,
          assigned: true,
          points: 0,
          version: 1,
          comment: "Keep practicing",
        },
      ],
      total: { grade: 0, percentage: 0, provisional: false },
    },
  };
}
test("students read the official total, zero grades and comments", () => {
  mock.data = officialGrades();
  view();
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.getByText("Attendance")).toBeTruthy();
  expect(screen.getByText("0 / 20")).toBeTruthy();
  expect(screen.queryByText("Keep practicing")).toBeNull();
  expect(screen.queryByRole("columnheader", { name: "Comment" })).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "View details for Attendance" }),
  );
  expect(screen.getByText("Keep practicing")).toBeTruthy();
  expect(mock.details).not.toHaveBeenCalled();
  expect(screen.queryByRole("spinbutton")).toBeNull();
});

test("manual grades without comments do not open an empty review", () => {
  mock.data = officialGrades();
  delete mock.data.publication!.cells[0].comment;
  view();
  expect(screen.getByText("Attendance")).toBeTruthy();
  expect(screen.getByText("0 / 20")).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
});

test("the whole-period grade and activities use the same publication while the final catches up", () => {
  const data = officialGrades();
  data.publication!.cells[0].points = 12;
  data.publication!.total = { grade: 3, percentage: 60, provisional: false };
  data.final = {
    publishedAt: 1,
    total: { grade: 5, percentage: 100 },
    scaleMax: 5,
    decimalPlaces: 2,
    cuts: [
      { groupId: null, name: "2030", grade: 5, scaleMax: 5, weightBps: 10000 },
    ],
  };
  mock.data = data;
  view();
  expect(
    screen.getByRole("heading", {
      name: messages.gradebook.student.finalGrade,
    }),
  ).toBeTruthy();
  expect(screen.getByText("12 / 20")).toBeTruthy();
  expect(screen.getByText("3")).toBeTruthy();
  expect(screen.getByText("Published Dec 12, 2026")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Final grade/ })).toBeNull();
  expect(screen.queryByText("100% of the final grade")).toBeNull();
  expect(screen.getByRole("rowheader").textContent).toBe("Assignments · 100%");
});

test("activities group by category with historical weights shown once", () => {
  const data = officialGrades();
  data.groupId = "first";
  data.groups = [
    { id: "first", name: "First", weightBps: 5000 },
    { id: "second", name: "Second", weightBps: 5000 },
  ];
  data.publication!.context.periodGroups = {
    periodId: "period" as Id<"academicPeriods">,
    startDate: "2030-01-01",
    endDate: "2030-06-30",
    version: 1,
    timeZone: "America/Bogota",
    groups: [
      { id: "first", name: "First", endDate: "2030-03-31", weightBps: 3500 },
      { id: "second", name: "Second", endDate: "2030-06-30", weightBps: 6500 },
    ],
  };
  data.publication!.context.weights = [
    { category: "assignment", weightBps: 6000 },
    { category: "custom:oral", name: "Oral presentation", weightBps: 4000 },
  ];
  const { activities, cells } = data.publication!;
  for (const [title, category] of [
    ["Speech", "custom:oral"],
    ["Essay", "assignment"],
  ]) {
    const id = title as Id<"courseGradebookColumns">;
    const activity = activities[0];
    if (activity.source !== "manual")
      throw new Error("Expected a manual grade fixture");
    activities.push({ ...activity, id, title, category });
    cells.push({ ...cells[0], activityId: id });
  }
  mock.data = data;
  view();
  expect(screen.getByRole("heading", { name: "First grade" })).toBeTruthy();
  expect(screen.getByText("35% of the final grade")).toBeTruthy();
  expect(screen.getByText("Published Dec 12, 2026")).toBeTruthy();
  const table = within(screen.getByRole("table"));
  expect(
    table.getAllByRole("columnheader").map((column) => column.textContent),
  ).toEqual(["Activity", "Grade"]);
  expect(
    table.getAllByRole("rowheader").map((header) => header.textContent),
  ).toEqual(["Assignments · 60%", "Oral presentation · 40%"]);
  expect(
    table.getAllByRole("button").map((button) => button.textContent),
  ).toEqual(["Attendance", "Essay", "Speech"]);
  expect(screen.getAllByText(/60%/)).toHaveLength(1);
  expect(screen.getAllByText(/40%/)).toHaveLength(1);
});

test("published category weights reflect the student's assigned activities", () => {
  const data = officialGrades();
  data.publication!.context.weights = [
    { category: "assignment", weightBps: 6000 },
    { category: "quiz", weightBps: 4000 },
  ];
  mock.data = data;
  view();
  expect(screen.getByRole("rowheader").textContent).toBe("Assignments · 100%");
});

test("only mixed categories need an other activities group", () => {
  const data = officialGrades();
  const { activities } = data.publication!;
  const activity = activities[0];
  if (activity.source !== "manual") throw new Error("Expected a manual grade");
  activities.push({
    ...activity,
    id: "observation" as Id<"courseGradebookColumns">,
    category: undefined,
    title: "Observation",
  });
  mock.data = data;
  view();
  expect(
    screen.getAllByRole("rowheader").map((header) => header.textContent),
  ).toEqual(["Assignments · 100%", "Other activities"]);
});

test("switching cuts queries the selected cut", async () => {
  mock.data = {
    ...empty,
    groups: [
      { id: "first", name: "First", weightBps: 3500 },
      { id: "second", name: "Second", weightBps: 6500 },
    ],
    groupId: "first",
  };
  view();
  const select = screen.getByRole("combobox");
  fireEvent.keyDown(select, { key: "Enter" });
  fireEvent.click(await screen.findByRole("option", { name: "Second" }));
  expect(mock.query.mock.calls.at(-1)?.[1]).toEqual({
    classId: "course",
    groupId: "second",
  });
});

function quizGrades() {
  const taskId = "task" as Id<"courseTasks">;
  mock.data = {
    ...empty,
    activities: [
      {
        id: taskId,
        source: "task",
        quiz: true,
        title: "Fractions",
        category: "quiz",
        startAt: 1,
        grading: { maxPoints: 10, scaleMax: 5, decimalPlaces: 2 },
      },
    ],
    cells: [
      {
        activityId: taskId,
        assigned: true,
        points: 7.5,
        comment: "Published feedback",
        version: 0,
      },
    ],
  };
}
const quizTask = {
  _id: "task",
  kind: "quiz",
  dueAt: 5000,
  quiz: { closedAt: 5000 },
};
test("published activity grades remain available before the cut has an official total", () => {
  quizGrades();
  activityDetails(quizTask, { submittedAt: 1000, submissionRevision: 1 });
  mock.review.mockReturnValue({
    questions: [
      { _id: "q", kind: "text", prompt: "Explain fractions", maxPoints: 10 },
    ],
    answers: [
      { questionId: "q", answer: { kind: "text", text: "Parts of a whole" } },
    ],
    scores: [{ questionId: "q", points: 7.5 }],
    grading: { decimalPlaces: 2 },
  });
  view();
  expect(screen.getByRole("rowheader").textContent).toBe("Quizzes");
  expect(screen.getByRole("status").textContent).toBe(
    "1 grade published · Final grade not yet published",
  );
  expect(screen.getByText("7.5 / 10")).toBeTruthy();
  expect(
    screen.queryByRole("heading", {
      name: "First grade",
    }),
  ).toBeNull();
  expect(screen.queryByRole("button", { name: /Final grade/ })).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "View details for Fractions" }),
  );
  expect(
    within(screen.getByRole("dialog")).getByText("Published feedback"),
  ).toBeTruthy();
  const panel = within(screen.getByRole("dialog"));
  expect(panel.getByText("Explain fractions")).toBeTruthy();
  expect(panel.getByText("Parts of a whole")).toBeTruthy();
  expect(panel.queryByRole("button", { name: "Open activity" })).toBeNull();
  expect(mock.review).toHaveBeenCalledWith({ taskId: "task" });
});

test.each([
  {
    task: { ...quizTask, quiz: {} },
    submission: { submittedAt: 1000 },
    expected: /after the quiz closes/,
  },
  {
    task: quizTask,
    submission: {},
    expected: messages.courseTasks.datesAndAvailability,
  },
])(
  "a locked or unsubmitted quiz never requests answers ($expected)",
  ({ task, submission, expected }) => {
    quizGrades();
    mock.data!.cells[0].points = null;
    activityDetails(task, submission);
    view();
    fireEvent.click(screen.getByRole("button", { name: /Fractions/ }));
    const panel = within(screen.getByRole("dialog"));
    expect(panel.getByText(expected)).toBeTruthy();
    expect(
      panel.getByText(
        "submittedAt" in submission
          ? messages.gradebook.student.quizSubmitted
          : messages.gradebook.student.quizClosed,
      ),
    ).toBeTruthy();
    expect(mock.review).not.toHaveBeenCalled();
  },
);

test("an unclassified submission needs no group header or placeholder category", async () => {
  quizGrades();
  delete mock.data!.activities[0].category;
  mock.data!.cells[0].points = null;
  delete mock.data!.cells[0].comment;
  activityDetails({ kind: "files" }, { submittedAt: 1, files: [] });
  view();
  expect(screen.queryByRole("rowheader")).toBeNull();
  const trigger = screen.getByRole("button", { name: /Fractions/ });
  fireEvent.click(trigger);
  const panel = within(screen.getByRole("dialog"));
  expect(panel.getByText(messages.gradebook.student.submitted)).toBeTruthy();
  expect(panel.queryByText("—")).toBeNull();
  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(trigger));
});

test("closed quizzes without an attempt distinguish zero weight from a zero grade", () => {
  quizGrades();
  mock.data!.zeroWeightCategories = ["quiz"];
  mock.data!.cells[0].points = null;
  delete mock.data!.cells[0].comment;
  activityDetails(quizTask, {});
  view();
  expect(screen.getByRole("rowheader").textContent).toBe("Quizzes · 0%");
  expect(screen.queryByText("0 / 10")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Fractions/ }));
  const panel = within(screen.getByRole("dialog"));
  expect(panel.getByText(messages.gradebook.student.quizClosed)).toBeTruthy();
  expect(panel.getByText(/Doesn’t count/)).toBeTruthy();
  expect(mock.review).not.toHaveBeenCalled();
});

function assignmentGrades() {
  const data = officialGrades();
  const taskId = "essay" as Id<"courseTasks">;
  const { activities, cells } = data.publication!;
  activities[0] = {
    ...activities[0],
    id: taskId,
    source: "task",
    quiz: false,
    title: "Essay",
  };
  cells[0] = { ...cells[0], activityId: taskId, submissionRevision: 1 };
  mock.data = data;
}
test("official grade and comment appear with the read-only submission, file and teacher feedback", () => {
  assignmentGrades();
  activityDetails(
    { kind: "assignment" },
    {
      submittedAt: 123,
      submissionRevision: 1,
      files: [
        {
          id: "file",
          name: "Essay.pdf",
          contentType: "application/pdf",
          size: 1024,
        },
      ],
      feedback: { text: "Revise the conclusion" },
    },
  );
  view();
  expect(mock.details).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /Essay/ }));
  const panel = within(screen.getByRole("dialog"));
  expect(mock.details).toHaveBeenCalledWith("courseTaskSubmissions:get", {
    taskId: "essay",
  });
  expect(panel.getByText("0 / 20")).toBeTruthy();
  expect(panel.getByText("Keep practicing")).toBeTruthy();
  expect(panel.getByText("Essay.pdf")).toBeTruthy();
  expect(panel.getByText("Revise the conclusion")).toBeTruthy();
  expect(panel.queryByText(messages.courseTasks.editSubmission)).toBeNull();
  expect(panel.queryByText(messages.courseTasks.submissionClosed)).toBeNull();
  expect(mock.review).not.toHaveBeenCalled();
});

test.each([
  {
    submission: new Error("PERMISSION_DENIED"),
    expected: messages.courseTasks.notFound,
  },
  {
    submission: {
      submissionRevision: 2,
      submittedAt: 123,
      files: [],
      feedback: { text: "New feedback" },
    },
    expected: messages.gradebook.student.earlierSubmission,
  },
])(
  "preserves the official grade when the original submission is unavailable ($expected)",
  ({ submission, expected }) => {
    assignmentGrades();
    activityDetails({ kind: "assignment" }, submission);
    view();
    fireEvent.click(screen.getByRole("button", { name: /Essay/ }));
    const panel = within(screen.getByRole("dialog"));
    expect(panel.getByText("0 / 20")).toBeTruthy();
    expect(panel.getByText(expected)).toBeTruthy();
    expect(panel.queryByText("New feedback")).toBeNull();
  },
);

test("unpublished individual grades show no fabricated zero or comments", () => {
  const taskId = "pending" as Id<"courseTasks">;
  mock.data = {
    ...empty,
    activities: [
      {
        id: taskId,
        source: "task",
        quiz: false,
        title: "Pending work",
        category: "assignment",
        startAt: 1,
        grading: { maxPoints: 20, scaleMax: 100, decimalPlaces: 2 },
      },
    ],
    cells: [{ activityId: taskId, assigned: true, points: null, version: 0 }],
  };
  view();
  expect(screen.getByRole("status").textContent).toBe(
    messages.gradebook.student.noGrades,
  );
  expect(
    screen.getByRole("cell", { name: messages.gradebook.student.missingGrade }),
  ).toBeTruthy();
  expect(screen.queryByText("0 / 20")).toBeNull();
  expect(screen.queryByRole("spinbutton")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Pending work/ }));
  expect(
    within(screen.getByRole("dialog")).getByText(
      messages.courseTasks.notSubmitted,
    ),
  ).toBeTruthy();
});

test("partial results count published zeros and distinguish missing scores", () => {
  const activities = ["Essay", "Project"].map((title) => ({
    id: title as Id<"courseTasks">,
    source: "task" as const,
    quiz: false,
    category: "assignment",
    title,
    startAt: 1,
    grading: { maxPoints: 10, scaleMax: 100, decimalPlaces: 2 },
  }));
  mock.data = {
    ...empty,
    activities,
    cells: activities.map(({ id }, index) => ({
      activityId: id,
      assigned: true,
      points: index === 0 ? 0 : null,
      version: 0,
    })),
  };
  view();
  expect(screen.getByRole("status").textContent).toBe(
    "1 of 2 grades published · Final grade not yet published",
  );
  expect(screen.getByText("0 / 10")).toBeTruthy();
  expect(
    screen.getByTitle(messages.gradebook.student.missingGrade).textContent,
  ).toContain("—");
  expect(screen.queryByText("First grade")).toBeNull();
});

test("the activity limit is not presented as an empty cut", () => {
  mock.data = { ...empty, tooManyActivities: true };
  view();
  expect(screen.getByRole("alert")).toBeTruthy();
  expect(screen.queryByRole("status")).toBeNull();
});

test("historical institutional grades display their activity-point equivalent", () => {
  const data = officialGrades();
  data.publication!.cells[0] = {
    ...data.publication!.cells[0],
    points: 1.48,
    institutionalPoints: 0.37,
  };
  mock.data = data;
  view();
  expect(screen.getByText("1.48 / 20")).toBeTruthy();
  expect(screen.queryByText("0.37 / 5")).toBeNull();
});

test("the student table shows every activity without staff actions or pagination", () => {
  const data = officialGrades();
  const activity = data.publication!.activities[0];
  if (activity.source !== "manual")
    throw new Error("Expected a manual grade fixture");
  const cell = data.publication!.cells[0];
  data.publication!.activities = Array.from({ length: 30 }, (_, index) => ({
    ...activity,
    id: `activity-${index}` as Id<"courseGradebookColumns">,
    title: `Activity ${index + 1}`,
  }));
  data.publication!.cells = data.publication!.activities.map((entry) => ({
    ...cell,
    activityId: entry.id,
  }));
  mock.data = data;
  view();
  const table = within(
    screen.getByRole("table", { name: messages.class.academicPeriod }),
  );
  expect(table.getAllByRole("button")).toHaveLength(30);
  expect(
    table.getByRole("button", { name: "View details for Activity 30" }),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Go to next page" })).toBeNull();
  expect(
    screen.queryByRole("button", { name: messages.gradebook.add }),
  ).toBeNull();
  expect(
    screen.queryByRole("button", { name: messages.gradebook.publication.open }),
  ).toBeNull();
  expect(screen.queryByRole("spinbutton")).toBeNull();
});

test("the published final exposes its historical cut weights on demand", () => {
  mock.data = {
    ...empty,
    final: {
      publishedAt: 1,
      total: { grade: 3.38, percentage: 67.5 },
      scaleMax: 5,
      decimalPlaces: 2,
      cuts: [
        {
          groupId: "first",
          name: "First cut",
          grade: 5,
          scaleMax: 5,
          weightBps: 3500,
        },
        {
          groupId: "second",
          name: "Second cut",
          grade: 2.5,
          scaleMax: 5,
          weightBps: 6500,
        },
      ],
    },
  };
  view();
  expect(screen.queryByText("35%")).toBeNull();
  expect(
    screen.getByRole("heading", {
      name: messages.gradebook.workflow.courseFinal,
    }),
  ).toBeTruthy();
  expect(screen.getByText("3.38")).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", {
      name: messages.gradebook.student.calculation,
    }),
  );
  const panel = within(screen.getByRole("dialog"));
  expect(panel.getByText("35%")).toBeTruthy();
  expect(panel.getByText("65%")).toBeTruthy();
  expect(panel.getByText("2.5 / 5")).toBeTruthy();
});
