import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";

const state = vi.hoisted(() => ({
  history: {} as Record<
    string,
    {
      results: Array<{
        taskId: string;
        title: string;
        dueAt?: number;
        submittedAt?: number;
        status: "pending" | "submitted" | "closed" | "graded";
      }>;
      status: "LoadingFirstPage" | "CanLoadMore" | "LoadingMore" | "Exhausted";
    }
  >,
  loadMore: vi.fn(),
}));

vi.mock("convex/react", () => ({
  usePaginatedQuery: (
    _query: unknown,
    args: { classId: string; status: string; studentId?: string },
  ) => ({
    ...(state.history[
      `${args.studentId ?? "self"}:${args.classId}:${args.status}`
    ] ??
      state.history[`${args.classId}:${args.status}`] ?? {
        results: [
          {
            taskId: "submitted-task",
            title: "Read a chapter",
            submittedAt: 150,
            status: "submitted",
          },
          {
            taskId: "closed-task",
            title: "Write a poem",
            dueAt: 120,
            status: "closed",
          },
        ],
        status: "Exhausted",
      }),
    loadMore: state.loadMore,
  }),
}));
vi.mock("next-intl", () => ({
  useFormatter: () => ({ dateTime: (value: number) => String(value) }),
  useLocale: () => "en",
  useTranslations: () => (key: string, values?: { date?: string }) =>
    values?.date ? `${key} ${values.date}` : key,
}));
vi.mock("@/i18n/navigation", () => ({
  Link: ({ children, ...props }: { children: ReactNode }) => (
    <a {...props}>{children}</a>
  ),
}));

import { StudentTaskHistory } from "@/components/dashboards/student-task-history";

beforeEach(() => {
  Object.defineProperties(HTMLElement.prototype, {
    hasPointerCapture: { configurable: true, value: () => false },
    setPointerCapture: { configurable: true, value: () => {} },
    releasePointerCapture: { configurable: true, value: () => {} },
    scrollIntoView: { configurable: true, value: () => {} },
  });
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
  state.history = {};
  state.loadMore.mockReset();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("shows the course history with delivery states and task links", () => {
  render(
    <StudentTaskHistory
      open
      onOpenChange={vi.fn()}
      courses={[
        {
          classId: "class-1" as Id<"classes">,
          className: "Biology",
          timeZone: "UTC",
          curriculumIconKey: "dna",
        },
      ]}
      now={200}
      orgSlug="campus"
    />,
  );

  expect(screen.getByText("historyTitle")).toBeTruthy();
  expect(screen.getByText("Biology")).toBeTruthy();
  expect(
    screen
      .getByText("Biology")
      .closest("h3")
      ?.querySelector("img")
      ?.getAttribute("src"),
  ).toBe("/curriculum-icons/dna.png");
  expect(screen.getByText("submittedOnTime")).toBeTruthy();
  expect(screen.getByText("historyClosed")).toBeTruthy();
  expect(
    screen.getByRole("link", { name: /Read a chapter/ }).getAttribute("href"),
  ).toBe("/campus/classes/class-1?task=submitted-task");
});

test("work graded without a submission reads as graded", () => {
  state.history = {
    "class-1:all": {
      results: [{ taskId: "oral", title: "Oral exam", status: "graded" }],
      status: "Exhausted",
    },
  };
  render(
    <StudentTaskHistory
      open
      onOpenChange={vi.fn()}
      courses={[
        {
          classId: "class-1" as Id<"classes">,
          className: "Biology",
          timeZone: "UTC",
          curriculumIconKey: "dna",
        },
      ]}
      now={200}
      orgSlug="campus"
    />,
  );
  expect(
    screen.getByRole("link", { name: /Oral exam.*historyGraded/ }),
  ).toBeTruthy();
  expect(screen.queryByText("historyClosed")).toBeNull();
});

test("history hides empty courses and sorts courses with assignments by name", () => {
  state.history = {
    "class-a:all": { results: [], status: "Exhausted" },
    "class-z:all": {
      results: [{ taskId: "z-task", title: "Z task", status: "pending" }],
      status: "Exhausted",
    },
    "class-b:all": {
      results: [{ taskId: "b-task", title: "B task", status: "submitted" }],
      status: "Exhausted",
    },
  };
  render(
    <StudentTaskHistory
      open
      onOpenChange={vi.fn()}
      courses={[
        {
          classId: "class-a" as Id<"classes">,
          className: "Astronomy",
          timeZone: "UTC",
          curriculumIconKey: "moon",
        },
        {
          classId: "class-z" as Id<"classes">,
          className: "Zoology",
          timeZone: "UTC",
          curriculumIconKey: "books",
        },
        {
          classId: "class-b" as Id<"classes">,
          className: "Biology",
          timeZone: "UTC",
          curriculumIconKey: "dna",
        },
      ]}
      now={200}
      orgSlug="campus"
    />,
  );
  const dialog = screen.getByRole("dialog");
  expect(
    within(dialog)
      .getAllByRole("heading", { level: 3 })
      .map((heading) => heading.textContent),
  ).toEqual(["Biology", "Zoology"]);
  expect(within(dialog).queryByText("Astronomy")).toBeNull();
  expect(within(dialog).queryByText("historyEmptyCourse")).toBeNull();
});

test("history keeps scanning when the current filtered page has no matches", () => {
  state.history = {
    "class-1:all": { results: [], status: "CanLoadMore" },
  };
  const props = {
    courses: [
      {
        classId: "class-1" as Id<"classes">,
        className: "Biology",
        timeZone: "UTC",
        curriculumIconKey: "dna",
      },
    ],
    now: 200,
    orgSlug: "campus",
  };
  const view = render(
    <StudentTaskHistory open onOpenChange={vi.fn()} {...props} />,
  );
  expect(state.loadMore).toHaveBeenCalledWith(10);
  expect(screen.queryByText("historyEmpty")).toBeNull();

  state.history["class-1:all"] = {
    results: [{ taskId: "older-task", title: "Older task", status: "closed" }],
    status: "Exhausted",
  };
  view.rerender(<StudentTaskHistory open onOpenChange={vi.fn()} {...props} />);
  expect(screen.getByText("Older task")).toBeTruthy();
});

test("history keeps loaded tasks visible while a new minute is loading", () => {
  state.history = {
    "class-1:all": {
      results: [{ taskId: "task-1", title: "Current task", status: "pending" }],
      status: "Exhausted",
    },
  };
  const props = {
    courses: [
      {
        classId: "class-1" as Id<"classes">,
        className: "Biology",
        timeZone: "UTC",
        curriculumIconKey: "dna",
      },
    ],
    now: 200,
    orgSlug: "campus",
  };
  const view = render(
    <StudentTaskHistory open onOpenChange={vi.fn()} {...props} />,
  );
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).getByText("Current task")).toBeTruthy();

  state.history["class-1:all"] = {
    results: [],
    status: "LoadingFirstPage",
  };
  view.rerender(
    <StudentTaskHistory open onOpenChange={vi.fn()} {...props} now={201} />,
  );
  expect(within(dialog).getByText("Current task")).toBeTruthy();
  expect(dialog.querySelector('[data-slot="skeleton"]')).toBeNull();

  state.history["class-1:all"] = { results: [], status: "CanLoadMore" };
  view.rerender(
    <StudentTaskHistory open onOpenChange={vi.fn()} {...props} now={201} />,
  );
  expect(within(dialog).getByText("Current task")).toBeTruthy();
  expect(state.loadMore).toHaveBeenCalledWith(10);

  state.history["class-1:all"] = { results: [], status: "Exhausted" };
  view.rerender(
    <StudentTaskHistory open onOpenChange={vi.fn()} {...props} now={201} />,
  );
  expect(within(dialog).queryByText("Current task")).toBeNull();
  expect(within(dialog).getByText("historyEmpty")).toBeTruthy();
});

test("history does not retain another student's tasks", () => {
  state.history = {
    "student-1:class-1:all": {
      results: [
        { taskId: "task-1", title: "First student task", status: "pending" },
      ],
      status: "Exhausted",
    },
    "student-2:class-1:all": {
      results: [],
      status: "LoadingFirstPage",
    },
  };
  const props = {
    courses: [
      {
        classId: "class-1" as Id<"classes">,
        className: "Biology",
        timeZone: "UTC",
        curriculumIconKey: "dna",
      },
    ],
    now: 200,
    orgSlug: "campus",
  };
  const view = render(
    <StudentTaskHistory
      open
      onOpenChange={vi.fn()}
      {...props}
      studentId="student-1"
    />,
  );
  expect(screen.getByText("First student task")).toBeTruthy();

  view.rerender(
    <StudentTaskHistory
      open
      onOpenChange={vi.fn()}
      {...props}
      studentId="student-2"
    />,
  );
  expect(screen.queryByText("First student task")).toBeNull();
});

test("history does not retain tasks from the previous status filter", () => {
  state.history = {
    "class-1:all": {
      results: [{ taskId: "task-1", title: "Open task", status: "pending" }],
      status: "Exhausted",
    },
    "class-1:submitted": { results: [], status: "LoadingFirstPage" },
  };
  render(
    <StudentTaskHistory
      open
      onOpenChange={vi.fn()}
      courses={[
        {
          classId: "class-1" as Id<"classes">,
          className: "Biology",
          timeZone: "UTC",
          curriculumIconKey: "dna",
        },
      ]}
      now={200}
      orgSlug="campus"
    />,
  );
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).getByText("Open task")).toBeTruthy();

  fireEvent.pointerDown(
    within(dialog).getByRole("combobox", { name: "historyStatusFilter" }),
    { button: 0, ctrlKey: false, pointerType: "mouse" },
  );
  fireEvent.click(screen.getByRole("option", { name: "historySubmitted" }));
  expect(within(dialog).queryByText("Open task")).toBeNull();
  expect(dialog.querySelector('[data-slot="skeleton"]')).not.toBeNull();
});

test("history filters all pages by status and shows a selected empty course", () => {
  state.history = {
    "class-a:all": {
      results: [{ taskId: "a-task", title: "Open task", status: "pending" }],
      status: "Exhausted",
    },
    "class-b:all": {
      results: [
        { taskId: "b-task", title: "Delivered task", status: "submitted" },
      ],
      status: "Exhausted",
    },
    "class-a:submitted": { results: [], status: "Exhausted" },
    "class-b:submitted": {
      results: [
        { taskId: "b-task", title: "Delivered task", status: "submitted" },
      ],
      status: "Exhausted",
    },
  };
  render(
    <StudentTaskHistory
      open
      onOpenChange={vi.fn()}
      courses={[
        {
          classId: "class-a" as Id<"classes">,
          className: "Astronomy",
          timeZone: "UTC",
          curriculumIconKey: "moon",
        },
        {
          classId: "class-b" as Id<"classes">,
          className: "Biology",
          timeZone: "UTC",
          curriculumIconKey: "dna",
        },
      ]}
      now={200}
      orgSlug="campus"
    />,
  );
  const dialog = screen.getByRole("dialog");
  fireEvent.pointerDown(
    within(dialog).getByRole("combobox", { name: "historyStatusFilter" }),
    { button: 0, ctrlKey: false, pointerType: "mouse" },
  );
  fireEvent.click(screen.getByRole("option", { name: "historySubmitted" }));
  expect(within(dialog).queryByText("Astronomy")).toBeNull();
  expect(within(dialog).getByText("Delivered task")).toBeTruthy();

  fireEvent.click(
    within(dialog).getByRole("combobox", { name: "historyCourseFilter" }),
  );
  fireEvent.click(screen.getByRole("option", { name: "Astronomy" }));
  expect(
    within(dialog).getByRole("heading", { name: "Astronomy" }),
  ).toBeTruthy();
  expect(within(dialog).getByText("historyNoMatches")).toBeTruthy();
});
