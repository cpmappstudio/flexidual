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

const tasks = vi.hoisted(() => [
  {
    _id: "scheduled",
    title: "Scheduled assignment",
    availableAt: 400,
    isDraft: false,
  },
  {
    _id: "latest",
    title: "Newest published assignment",
    releasedAt: 300,
    isDraft: false,
  },
  {
    _id: "earlier",
    title: "Earlier published assignment",
    releasedAt: 100,
    dueAt: 500,
    isDraft: false,
  },
]);

vi.mock("convex/react", () => ({
  useMutation: () => removeTask,
  usePaginatedQuery: () => ({
    results: tasks,
    status: "Exhausted",
    loadMore: vi.fn(),
  }),
}));

vi.mock("sonner", () => ({
  toast: { success: successToast, error: errorToast },
}));

vi.mock("next-intl", () => ({
  useFormatter: () => ({ dateTime: (value: number) => String(value) }),
  useTranslations: () => (key: string, values?: { date: string }) =>
    values ? `${key} ${values.date}` : key,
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

test("routes file creation and quiz creation or editing to their corresponding editors", async () => {
  render(
    <CourseTasksTab
      classId={"class-id" as Id<"classes">}
      canManage
      timeZone="UTC"
    />,
  );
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
  fireEvent.click(screen.getByText("requestQuizEdit"));
  expect(screen.getByText("quizEditor")).toBeTruthy();
  expect(screen.queryByText("filesEditor")).toBeNull();
});

beforeEach(() => {
  removeTask.mockClear();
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

test.each([true, false])(
  "places the course heading outside the card and preserves management visibility (canManage: %s)",
  (canManage) => {
    render(
      <CourseTasksTab
        classId={"class-id" as Id<"classes">}
        canManage={canManage}
        timeZone="UTC"
      />,
    );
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
    expect(screen.getByRole("region", { name: "heading" })).toBeTruthy();
  },
);

test("shows earlier availability on the left and selects the latest on the right", () => {
  render(
    <CourseTasksTab
      classId={"class-id" as Id<"classes">}
      canManage
      timeZone="UTC"
    />,
  );

  const cards = screen
    .getAllByRole("button")
    .filter((button) => button.hasAttribute("aria-pressed"));
  expect(cards.map((card) => card.textContent)).toEqual([
    "Earlier published assignmentavailableOn 100deadline 500",
    "Newest published assignmentavailableOn 300noDeadline",
    "Scheduled assignmentavailableOn 400noDeadline",
  ]);
  expect(cards[2].getAttribute("aria-pressed")).toBe("true");
  expect(cards[0].classList.contains("border-border")).toBe(true);
  expect(cards[0].classList.contains("hover:bg-muted")).toBe(true);
  expect(cards[2].classList.contains("border-secondary/60")).toBe(true);
  expect(cards[2].classList.contains("hover:bg-muted/40")).toBe(true);
  expect(screen.getByText("selected:scheduled")).toBeTruthy();
  expect(screen.getByRole("button", { name: "olderTasks" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "newerTasks" })).toBeTruthy();
  expect(screen.getByText("olderTasks")).toBeTruthy();
  expect(screen.getByText("newerTasks")).toBeTruthy();

  fireEvent.click(cards[1]);
  expect(screen.getByText("selected:latest")).toBeTruthy();
  expect(cards[1].getAttribute("aria-pressed")).toBe("true");
});

test("resets a deep-linked selection when entering assignments manually", () => {
  const props = {
    classId: "class-id" as Id<"classes">,
    canManage: true,
    timeZone: "UTC",
  };
  const { rerender } = render(
    <CourseTasksTab
      {...props}
      initialTaskId={"earlier" as Id<"courseTasks">}
    />,
  );
  expect(screen.getByText("selected:earlier")).toBeTruthy();

  rerender(<CourseTasksTab {...props} />);
  expect(screen.getByText("selected:scheduled")).toBeTruthy();
});

test("requires confirmation before deleting and selects another assignment afterward", async () => {
  window.history.replaceState(null, "", "/?task=scheduled&student=student-one");
  render(
    <CourseTasksTab
      classId={"class-id" as Id<"classes">}
      canManage
      timeZone="UTC"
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
  await waitFor(() => expect(screen.getByText("selected:latest")).toBeTruthy());
  expect(window.location.search).toBe("");
  expect(successToast).toHaveBeenCalledWith("deleteSuccess");
  expect(screen.queryByText("Scheduled assignment")).toBeNull();
});

test("keeps the confirmation open when deletion fails", async () => {
  removeTask.mockRejectedValueOnce(new Error("network"));
  render(
    <CourseTasksTab
      classId={"class-id" as Id<"classes">}
      canManage
      timeZone="UTC"
    />,
  );

  fireEvent.click(screen.getByRole("button", { name: "requestDelete" }));
  fireEvent.click(screen.getByRole("button", { name: "deleteTask" }));
  await waitFor(() => expect(errorToast).toHaveBeenCalledWith("deleteFailed"));
  expect(screen.getByRole("alertdialog")).toBeTruthy();
  expect(screen.getByText("selected:scheduled")).toBeTruthy();
});

test("switching assignments clears the previously reviewed student", () => {
  window.history.replaceState(null, "", "/?task=scheduled&student=student-one");
  render(
    <CourseTasksTab
      classId={"class-id" as Id<"classes">}
      canManage
      timeZone="UTC"
      initialTaskId={"scheduled" as Id<"courseTasks">}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: /Earlier published assignment/ }),
  );
  const params = new URLSearchParams(window.location.search);
  expect(params.get("task")).toBe("earlier");
  expect(params.has("student")).toBe(false);
});

test("quiz and assignment cards share height, colors, typography and metadata layout", () => {
  const quiz = {
    ...tasks[0],
    _id: "quiz-card",
    title: "Quiz title",
    kind: "quiz",
    quiz: { durationMinutes: 10 },
  };
  tasks.push(quiz);
  try {
    render(
      <CourseTasksTab
        classId={"class-id" as Id<"classes">}
        canManage
        timeZone="UTC"
      />,
    );
    const quizCard = screen.getByRole("button", { name: /Quiz title/ });
    const fileCard = screen.getByRole("button", {
      name: /Earlier published assignment/,
    });
    expect(quizCard.className).toBe(fileCard.className);
    expect(quizCard.classList.contains("h-32")).toBe(true);
    expect(quizCard.querySelector("img")?.getAttribute("src")).toContain(
      "quizzes-icon.svg",
    );
    expect(fileCard.querySelector("img")?.className).toBe(
      quizCard.querySelector("img")?.className,
    );
    expect(quizCard.querySelector(".text-primary")).toBeNull();
  } finally {
    tasks.pop();
  }
});

test("quiz deletion keeps its own label and cancellation never deletes the activity", () => {
  const quiz = {
    ...tasks[0],
    _id: "quiz-delete",
    title: "Quiz to delete",
    kind: "quiz",
    quiz: { durationMinutes: 10 },
  };
  tasks.push(quiz);
  try {
    render(
      <CourseTasksTab
        classId={"class-id" as Id<"classes">}
        canManage
        timeZone="UTC"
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
