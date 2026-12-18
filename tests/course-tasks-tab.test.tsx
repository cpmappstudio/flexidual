import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Doc, Id } from "@/convex/_generated/dataModel";

const removeTask = vi.hoisted(() => vi.fn().mockResolvedValue(null));
const successToast = vi.hoisted(() => vi.fn());
const errorToast = vi.hoisted(() => vi.fn());

// listForClass returns activities in ascending availability order.
const tasks = vi.hoisted(
  () =>
    [
      {
        _id: "earlier",
        title: "Earlier published assignment",
        releasedAt: 100,
        dueAt: 500,
        isDraft: false,
      },
      {
        _id: "latest",
        title: "Newest published assignment",
        releasedAt: 300,
        isDraft: false,
      },
      {
        _id: "scheduled",
        title: "Scheduled assignment",
        availableAt: 400,
        isDraft: false,
      },
    ] as Array<Record<string, unknown>>,
);
const pagination = vi.hoisted(() => ({
  results: undefined as Array<Record<string, unknown>> | undefined,
  status: "Exhausted",
  loadMore: vi.fn(),
}));

vi.mock("convex/react", () => ({
  useMutation: () => removeTask,
  usePaginatedQuery: () => ({
    results: pagination.results ?? tasks,
    status: pagination.status,
    loadMore: pagination.loadMore,
  }),
}));

vi.mock("sonner", () => ({
  toast: { success: successToast, error: errorToast },
}));

vi.mock("next-intl", () => ({
  useFormatter: () => ({ dateTime: (value: number) => String(value) }),
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${Object.values(values).join(" ")}` : key,
}));

vi.mock("@/components/teaching/classes/course-task-detail", () => ({
  CourseTaskDetail: ({
    taskId,
    onDelete,
    onEdit,
  }: {
    taskId: string;
    onDelete: (task: Doc<"courseTasks">) => void;
    onEdit: (task: Doc<"courseTasks">, materials: []) => void;
  }) => (
    <div>
      selected:{taskId}
      <button
        type="button"
        onClick={() =>
          onEdit(
            {
              ...tasks.find((task) => task._id === taskId),
              kind: "quiz",
              quiz: { durationMinutes: 10 },
            } as Doc<"courseTasks">,
            [],
          )
        }
      >
        requestQuizEdit
      </button>
      <button
        type="button"
        onClick={() =>
          onDelete(
            tasks.find((task) => task._id === taskId) as Doc<"courseTasks">,
          )
        }
      >
        requestDelete
      </button>
    </div>
  ),
}));

vi.mock("@/components/teaching/classes/course-task-editor", () => ({
  CourseTaskEditor: ({ onClose }: { onClose: () => void }) => (
    <button onClick={onClose}>filesEditor</button>
  ),
}));
vi.mock("@/components/teaching/classes/course-quiz-editor", () => ({
  CourseQuizEditor: ({ onClose }: { onClose: () => void }) => (
    <button onClick={onClose}>quizEditor</button>
  ),
}));

import { CourseTasksTab } from "@/components/teaching/classes/course-tasks-tab";

const props = {
  classId: "class-id" as Id<"classes">,
  canManage: true,
  timeZone: "UTC",
};

function bodyRows() {
  return screen.getAllByRole("row").slice(1);
}

function openActivity(title: string | RegExp) {
  fireEvent.click(screen.getByRole("button", { name: title }));
}

beforeEach(() => {
  removeTask.mockClear();
  pagination.results = undefined;
  pagination.status = "Exhausted";
  pagination.loadMore.mockClear();
  successToast.mockClear();
  errorToast.mockClear();
  window.history.replaceState(null, "", "/");
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("routes file creation and quiz creation or editing to their corresponding editors", async () => {
  render(<CourseTasksTab {...props} />);
  fireEvent.keyDown(screen.getByRole("button", { name: "newActivity" }), {
    key: "ArrowDown",
  });
  fireEvent.click(await screen.findByRole("menuitem", { name: "newTask" }));
  expect(screen.queryByText("quizEditor")).toBeNull();
  fireEvent.click(screen.getByText("filesEditor"));
  fireEvent.keyDown(screen.getByRole("button", { name: "newActivity" }), {
    key: "ArrowDown",
  });
  fireEvent.click(await screen.findByRole("menuitem", { name: "newQuiz" }));
  expect(screen.queryByText("filesEditor")).toBeNull();
  fireEvent.click(screen.getByText("quizEditor"));
  openActivity(/Earlier published assignment/);
  fireEvent.click(screen.getByText("requestQuizEdit"));
  expect(screen.getByText("quizEditor")).toBeTruthy();
  expect(screen.queryByText("filesEditor")).toBeNull();
});

test.each([true, false])(
  "places the course heading outside the card and preserves management visibility (canManage: %s)",
  (canManage) => {
    render(<CourseTasksTab {...props} canManage={canManage} />);
    const heading = screen.getByRole("heading", { level: 2, name: "heading" });
    expect(heading.closest('[data-slot="card"]')).toBeNull();
    expect(screen.getAllByText("heading")).toHaveLength(1);
    expect(heading.className).toBe("text-lg font-semibold");
    expect(heading.parentElement?.classList.contains("sm:min-h-11")).toBe(true);
    expect(heading.parentElement?.hasAttribute("data-quiz-overview")).toBe(
      true,
    );
    const newTask = screen.queryByRole("button", { name: "newActivity" });
    expect(Boolean(newTask)).toBe(canManage);
    if (newTask) expect(heading.parentElement?.contains(newTask)).toBe(true);
    expect(screen.queryByRole("button", { name: "newQuiz" })).toBeNull();
    expect(screen.queryByRole("button", { name: "newTask" })).toBeNull();
    const card = screen.getByRole("region", { name: "heading" });
    expect(card.getAttribute("data-slot")).toBe("card");
  },
);

test("lists activities in a numbered table from earliest to latest availability", () => {
  render(<CourseTasksTab {...props} />);
  expect(
    screen.getAllByRole("columnheader").map((header) => header.textContent),
  ).toEqual(["#", "title", "availableFrom", "deadlineLabel"]);
  // Muted text would vanish on the primary header background.
  expect(screen.getAllByRole("columnheader")[0].className).not.toContain(
    "text-muted-foreground",
  );
  expect(
    bodyRows().map((row) =>
      Array.from(row.querySelectorAll("td"), (cell) => cell.textContent),
    ),
  ).toEqual([
    ["1", "Earlier published assignmentdeadline 500", "100", "500"],
    ["2", "Newest published assignmentnoDeadline", "300", "noDeadline"],
    ["3", "Scheduled assignmentnoDeadline", "400", "noDeadline"],
  ]);
  expect(screen.queryByText(/^selected:/)).toBeNull();
  expect(screen.queryByRole("button", { name: "olderTasks" })).toBeNull();
  // The card is already the container; a bordered table would nest a second one.
  expect(
    screen
      .getByRole("table")
      .closest(".rounded-md")
      ?.classList.contains("border"),
  ).toBe(false);
});

test("an activity without availability date says so", () => {
  pagination.results = [{ _id: "undated", title: "Undated", isDraft: false }];
  render(<CourseTasksTab {...props} />);
  expect(bodyRows()[0].textContent).toBe(
    "1UndatednoDeadlinenoStartDatenoDeadline",
  );
});

test("quiz and assignment rows identify their activity type", () => {
  pagination.results = [
    tasks[0],
    { ...tasks[1], _id: "quiz-row", title: "Quiz title", kind: "quiz" },
  ];
  render(<CourseTasksTab {...props} />);
  const [assignment, quiz] = bodyRows();
  expect(assignment.querySelector("img")?.getAttribute("alt")).toBe(
    "assignmentType",
  );
  expect(quiz.querySelector("img")?.getAttribute("alt")).toBe("quizType");
  expect(quiz.querySelector("img")?.getAttribute("src")).toContain(
    "quizzes-icon.svg",
  );
});

test("clicking a row shows that activity in the same card and back returns to the table", () => {
  window.history.replaceState(null, "", "/?student=student-one");
  render(<CourseTasksTab {...props} />);
  const card = screen.getByRole("region", { name: "heading" });

  fireEvent.click(bodyRows()[1].querySelectorAll("td")[3]);
  expect(screen.getByText("selected:latest")).toBeTruthy();
  expect(card.contains(screen.getByText("selected:latest"))).toBe(true);
  expect(screen.queryByRole("table")).toBeNull();
  const params = new URLSearchParams(window.location.search);
  expect(params.get("task")).toBe("latest");
  expect(params.has("student")).toBe(false);

  const back = screen.getByRole("button", { name: "backToActivities" });
  expect(document.activeElement).toBe(back);
  expect(back.getAttribute("data-variant")).toBe("ghost");
  expect(back.classList.contains("size-12")).toBe(true);
  expect(back.hasAttribute("data-quiz-overview")).toBe(true);
  expect(card.firstElementChild?.firstElementChild?.firstElementChild).toBe(
    back,
  );

  fireEvent.click(back);
  expect(screen.queryByText(/^selected:/)).toBeNull();
  expect(window.location.search).toBe("");
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: /Newest published assignment/ }),
  );
});

test("small screens keep only the number and title columns, with the deadline under the title", () => {
  render(<CourseTasksTab {...props} />);
  const [, , availableFrom, deadline] = bodyRows()[0].querySelectorAll("td");
  expect(availableFrom.className).toContain("hidden md:table-cell");
  expect(deadline.className).toContain("hidden md:table-cell");
  const foldedDeadline = screen.getByText("deadline 500");
  expect(foldedDeadline.className).toContain("md:hidden");
});

test("activity titles open their detail from the keyboard", () => {
  render(<CourseTasksTab {...props} />);
  const title = screen.getByRole("button", { name: /Scheduled assignment/ });
  expect(title.tagName).toBe("BUTTON");
  fireEvent.click(title);
  expect(screen.getByText("selected:scheduled")).toBeTruthy();
});

test("a deep link opens its activity and entering the tab manually shows the table", () => {
  const { rerender } = render(
    <CourseTasksTab
      {...props}
      initialTaskId={"earlier" as Id<"courseTasks">}
    />,
  );
  expect(screen.getByText("selected:earlier")).toBeTruthy();
  expect(document.activeElement?.getAttribute("aria-label")).not.toBe(
    "backToActivities",
  );

  rerender(<CourseTasksTab {...props} />);
  expect(screen.queryByText(/^selected:/)).toBeNull();
  expect(screen.getByRole("table")).toBeTruthy();
});

test("requires confirmation before deleting and returns to the table afterward", async () => {
  window.history.replaceState(null, "", "/?task=scheduled&student=student-one");
  render(
    <CourseTasksTab
      {...props}
      initialTaskId={"scheduled" as Id<"courseTasks">}
    />,
  );

  fireEvent.click(screen.getByRole("button", { name: "requestDelete" }));
  const dialog = screen.getByRole("alertdialog");
  expect(dialog).toBeTruthy();
  const footer = dialog.querySelector('[data-slot="alert-dialog-footer"]');
  expect(footer?.classList.contains("flex-col")).toBe(true);
  expect(footer?.classList.contains("sm:flex-row")).toBe(true);
  expect(
    screen.getByText("Scheduled assignment", { selector: "p" }),
  ).toBeTruthy();
  expect(screen.getByText("deleteConfirmConsequences")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "cancel" }));
  expect(removeTask).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "requestDelete" }));
  fireEvent.click(screen.getByRole("button", { name: "deleteTask" }));
  await waitFor(() =>
    expect(removeTask).toHaveBeenCalledWith({ taskId: "scheduled" }),
  );
  await waitFor(() => expect(screen.getByRole("table")).toBeTruthy());
  expect(screen.queryByText(/^selected:/)).toBeNull();
  expect(window.location.search).toBe("");
  expect(successToast).toHaveBeenCalledWith("deleteSuccess");
  expect(screen.queryByText("Scheduled assignment")).toBeNull();
  expect(bodyRows()).toHaveLength(2);
});

test("keeps the confirmation open when deletion fails", async () => {
  removeTask.mockRejectedValueOnce(new Error("network"));
  render(
    <CourseTasksTab
      {...props}
      initialTaskId={"scheduled" as Id<"courseTasks">}
    />,
  );

  fireEvent.click(screen.getByRole("button", { name: "requestDelete" }));
  fireEvent.click(screen.getByRole("button", { name: "deleteTask" }));
  await waitFor(() => expect(errorToast).toHaveBeenCalledWith("deleteFailed"));
  expect(screen.getByRole("alertdialog")).toBeTruthy();
  expect(screen.getByText("selected:scheduled")).toBeTruthy();
});

test("quiz deletion keeps its own label and cancellation never deletes the activity", () => {
  pagination.results = [
    ...tasks,
    {
      ...tasks[0],
      _id: "quiz-delete",
      title: "Quiz to delete",
      kind: "quiz",
      quiz: { durationMinutes: 10 },
    },
  ];
  tasks.push(pagination.results.at(-1)!);
  try {
    render(
      <CourseTasksTab
        {...props}
        initialTaskId={"quiz-delete" as Id<"courseTasks">}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "requestDelete" }));
    expect(screen.getByRole("button", { name: "deleteQuiz" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "deleteTask" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "cancel" }));
    expect(removeTask).not.toHaveBeenCalled();
  } finally {
    tasks.pop();
  }
});

test("pages continue the numbering and fetch the next Convex page on demand", () => {
  pagination.results = Array.from({ length: 25 }, (_, index) => ({
    _id: `task-${index + 1}`,
    title: `Task ${index + 1}`,
    isDraft: false,
  }));
  pagination.status = "CanLoadMore";
  const view = render(<CourseTasksTab {...props} />);
  expect(bodyRows()).toHaveLength(25);
  expect(bodyRows()[24].querySelector("td")?.textContent).toBe("25");

  fireEvent.click(screen.getByRole("button", { name: "Go to next page" }));
  expect(pagination.loadMore).toHaveBeenCalledWith(25);

  pagination.results = [
    ...pagination.results,
    { _id: "task-26", title: "Task 26", isDraft: false },
  ];
  pagination.status = "Exhausted";
  view.rerender(<CourseTasksTab {...props} />);
  expect(bodyRows().map((row) => row.textContent)).toEqual([
    "26Task 26noDeadlinenoStartDatenoDeadline",
  ]);
  expect(
    (
      screen.getByRole("button", {
        name: "Go to next page",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
});

test("a course without activities shows its empty message in the table", () => {
  pagination.results = [];
  render(<CourseTasksTab {...props} />);
  expect(screen.getByRole("cell", { name: "empty" })).toBeTruthy();
});
