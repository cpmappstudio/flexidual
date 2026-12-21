import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import type { CoursePeriodGroups } from "@/convex/model/academicPeriodGroups";
import type { GradingWeights } from "@/lib/grading-weights";
import {
  coursePeriodGroups,
  PERIOD_GROUP_NOW,
} from "./fixtures/academic-period-groups";

const mutations = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  publish: vi.fn(),
  discardUnpublished: vi.fn(),
  cancelStaged: vi.fn(),
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
const previewQuery = vi.hoisted(() => vi.fn());
const grouping = vi.hoisted(() => ({
  value: undefined as CoursePeriodGroups | undefined,
}));
const categories = vi.hoisted(() => ({
  value: undefined as GradingWeights | undefined,
}));
const weightedCategories = [
  { category: "quiz", weightBps: 2000 },
  { category: "assignment", weightBps: 5000 },
  { category: "custom:test", name: "Test", weightBps: 3000 },
];

vi.mock("@/i18n/navigation", () => ({
  Link: (props: React.ComponentProps<"a">) => <a {...props} />,
}));
vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({ getToken: async () => "test-token" }),
}));

vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) =>
      args === "skip"
        ? undefined
        : getFunctionName(ref).endsWith(":getGradingWeightsForCourse")
          ? { weights: categories.value ?? null }
          : {
              scaleMax: 100,
              decimalPlaces: 2,
              defaultMaxPoints: 100,
              periodGroups: grouping.value,
            },
    useConvex: () => ({ query: previewQuery }),
    useMutation: (ref: Parameters<typeof getFunctionName>[0]) => {
      const name = getFunctionName(ref).split(":")[1];
      const mutation = mutations[name as keyof typeof mutations];
      if (!mutation) throw new Error(`Unexpected mutation: ${name}`);
      return mutation;
    },
  };
});

vi.mock("next-intl", () => ({
  useFormatter: () => ({ dateTime: (value: number) => String(value) }),
  useTranslations: () => (key: string, values?: Record<string, string>) =>
    values ? `${key}: ${Object.values(values).join(" ")}` : key,
}));

vi.mock("sonner", () => ({ toast }));

import { CourseTaskEditor } from "@/components/teaching/classes/course-task-editor";

beforeEach(() => {
  grouping.value = undefined;
  categories.value = undefined;
  vi.stubEnv("NEXT_PUBLIC_CONVEX_SITE_URL", "https://example.convex.site");
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
  mutations.create.mockResolvedValue("task-id");
  mutations.update.mockResolvedValue(null);
  mutations.publish.mockResolvedValue(null);
  mutations.discardUnpublished.mockResolvedValue("discarded");
  mutations.cancelStaged.mockResolvedValue(null);
  previewQuery.mockResolvedValue({ hasSubmissions: true });
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function enableGrouping() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(PERIOD_GROUP_NOW);
  grouping.value = coursePeriodGroups();
}

function renderEditor(onSaved = vi.fn()) {
  const view = render(
    <CourseTaskEditor
      classId={"class-id" as Id<"classes">}
      materials={[]}
      timeZone="UTC"
      onClose={vi.fn()}
      onSaved={onSaved}
    />,
  );
  fireEvent.change(view.container.ownerDocument.querySelector("#task-title")!, {
    target: { value: "Essay" },
  });
  return { ...view, onSaved };
}

function renderPublishedEditor(overrides: Partial<Doc<"courseTasks">> = {}) {
  const task = {
    _id: "task-id",
    _creationTime: Date.UTC(2020, 0, 1),
    classId: "class-id",
    createdBy: "teacher-id",
    title: "Essay",
    releasedAt: Date.UTC(2020, 0, 1),
    dueAt: Date.UTC(2099, 0, 1),
    allowLateSubmissions: false,
    updatedAt: Date.UTC(2020, 0, 1),
    ...overrides,
  } as Doc<"courseTasks">;
  return render(
    <CourseTaskEditor
      classId={"class-id" as Id<"classes">}
      task={task}
      materials={[]}
      timeZone="UTC"
      onClose={vi.fn()}
      onSaved={vi.fn()}
    />,
  );
}

test("a course without weights does not ask for a category", async () => {
  const { onSaved } = renderEditor();
  expect(screen.queryByRole("combobox")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "publish" }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith("task-id"));
  expect(mutations.create.mock.calls[0][0].gradingCategory).toBeUndefined();
});

test("a course with weights requires one of its categories, with none suggested", async () => {
  categories.value = weightedCategories;
  const { onSaved } = renderEditor();
  const select = screen.getByRole("combobox", {
    name: /grading\.weights\.category/,
  });
  expect(select.textContent).toBe("gradebook.manual.selectCategory");
  fireEvent.click(screen.getByRole("button", { name: "publish" }));
  expect(screen.getByRole("alert").textContent).toBe(
    "weights.categoryRequired",
  );
  expect(mutations.create).not.toHaveBeenCalled();

  fireEvent.keyDown(select, { key: "Enter" });
  expect(
    screen.getAllByRole("option").map((option) => option.textContent),
  ).toEqual([
    "grading.weights.categories.quiz",
    "grading.weights.categories.assignment",
    "Test",
  ]);
  fireEvent.click(screen.getByRole("option", { name: "Test" }));
  fireEvent.click(screen.getByRole("button", { name: "publish" }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith("task-id"));
  expect(mutations.create.mock.calls[0][0].gradingCategory).toBe("custom:test");
});

test("an ungraded activity does not ask for a category", async () => {
  categories.value = weightedCategories;
  const { onSaved } = renderEditor();
  fireEvent.click(screen.getByRole("checkbox", { name: "gradable" }));
  expect(screen.queryByRole("combobox")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "publish" }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith("task-id"));
});

test("new assignments preselect the deadline's group and save its versioned choice", async () => {
  enableGrouping();
  const { onSaved } = renderEditor();
  fireEvent.change(document.querySelector("#task-due")!, {
    target: { value: "2027-01-08T12:00" },
  });
  expect(screen.getByRole("combobox", { name: "label" }).textContent).toContain(
    "Second term",
  );
  fireEvent.click(screen.getByRole("button", { name: "publish" }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith("task-id"));
  expect(mutations.create).toHaveBeenCalledWith(
    expect.objectContaining({
      academicPeriodGroup: {
        periodId: "period",
        groupId: "second",
        version: 0,
      },
    }),
  );
});

test("an assignment's manual override is not replaced when its deadline changes", async () => {
  enableGrouping();
  const { onSaved } = renderEditor();
  fireEvent.keyDown(screen.getByRole("combobox", { name: "label" }), {
    key: "Enter",
  });
  fireEvent.click(screen.getByRole("option", { name: /Second term/ }));
  fireEvent.change(document.querySelector("#task-due")!, {
    target: { value: "2027-01-04T12:00" },
  });
  fireEvent.click(screen.getByRole("button", { name: "publish" }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith("task-id"));
  expect(mutations.create.mock.calls[0][0].academicPeriodGroup.groupId).toBe(
    "second",
  );
});

test("enabling grading on existing content asks for its group", async () => {
  enableGrouping();
  renderPublishedEditor({ dueAt: Date.parse("2027-01-08T12:00Z") });
  expect(screen.queryByRole("combobox")).toBeNull();
  fireEvent.click(screen.getByRole("checkbox", { name: "gradable" }));
  expect(screen.getByRole("combobox").textContent).toContain("Second term");
  fireEvent.click(screen.getByRole("button", { name: "save" }));
  await waitFor(() => expect(mutations.update).toHaveBeenCalledOnce());
  expect(mutations.update.mock.calls[0][0]).toMatchObject({
    academicPeriodGroup: { periodId: "period", groupId: "second", version: 0 },
    expectedUpdatedAt: Date.UTC(2020, 0, 1),
  });
});

test("already gradable assignments do not silently acquire or overwrite a group", async () => {
  enableGrouping();
  renderPublishedEditor({
    dueAt: Date.parse("2027-01-08T12:00Z"),
    grading: { maxPoints: 100, scaleMax: 100, decimalPlaces: 2 },
  });
  expect(screen.queryByRole("combobox")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "save" }));
  await waitFor(() => expect(mutations.update).toHaveBeenCalledOnce());
  expect(mutations.update.mock.calls[0][0]).not.toHaveProperty(
    "academicPeriodGroup",
  );
});

test.each([undefined, "assignment", "quiz"] as const)(
  "editing an assignment preserves its saved category: %s",
  async (gradingCategory) => {
    renderPublishedEditor({
      grading: { maxPoints: 100, scaleMax: 100, decimalPlaces: 2 },
      gradingCategory,
    });
    expect(screen.queryByRole("combobox", { name: "category" })).toBeNull();
    fireEvent.change(screen.getByLabelText("title", { exact: false }), {
      target: { value: "Updated essay" },
    });
    fireEvent.click(screen.getByRole("button", { name: "save" }));
    await waitFor(() => expect(mutations.update).toHaveBeenCalledOnce());
    expect(mutations.update.mock.calls[0][0]).toMatchObject({
      title: "Updated essay",
    });
    expect(mutations.update.mock.calls[0][0]).not.toHaveProperty(
      "gradingCategory",
    );
  },
);

test("enabling grading on existing content asks for its category", async () => {
  categories.value = weightedCategories;
  renderPublishedEditor();
  expect(screen.queryByRole("combobox")).toBeNull();
  fireEvent.click(screen.getByRole("checkbox", { name: "gradable" }));
  fireEvent.click(screen.getByRole("button", { name: "save" }));
  expect(screen.getByRole("alert").textContent).toBe(
    "weights.categoryRequired",
  );
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
  fireEvent.click(screen.getByRole("option", { name: "Test" }));
  fireEvent.click(screen.getByRole("button", { name: "save" }));
  await waitFor(() => expect(mutations.update).toHaveBeenCalledOnce());
  expect(mutations.update).toHaveBeenCalledWith(
    expect.objectContaining({
      grading: { maxPoints: 100 },
      gradingCategory: "custom:test",
      expectedUpdatedAt: Date.UTC(2020, 0, 1),
    }),
  );
});

test("already gradable assignments keep their category out of the form", () => {
  categories.value = weightedCategories;
  renderPublishedEditor({
    grading: { maxPoints: 100, scaleMax: 100, decimalPlaces: 2 },
    gradingCategory: "assignment",
  });
  expect(screen.queryByRole("combobox")).toBeNull();
});

test("keeps the form and names a rejected file without publishing a task", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValue(
        Response.json({ error: "INVALID_TASK_FILE" }, { status: 400 }),
      ),
  );
  const { onSaved } = renderEditor();
  fireEvent.change(document.querySelector('input[type="file"]')!, {
    target: { files: [new File(["pdf"], "essay.pdf")] },
  });
  await waitFor(() => expect(screen.getByText("essay.pdf")).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: "publish" }));

  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toContain("essay.pdf"),
  );
  expect(screen.getByRole("alert").textContent).toContain("fileRejected");
  expect(mutations.discardUnpublished).toHaveBeenCalledWith({
    taskId: "task-id",
  });
  expect(mutations.publish).not.toHaveBeenCalled();
  expect(onSaved).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "publish" })).not.toHaveProperty(
    "disabled",
    true,
  );
});

test("a later upload failure cancels earlier staged files and never publishes", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json({ id: "uploaded-file-id" }))
      .mockResolvedValueOnce(
        Response.json({ error: "INVALID_TASK_FILE" }, { status: 400 }),
      ),
  );
  const { onSaved } = renderEditor();
  fireEvent.change(document.querySelector('input[type="file"]')!, {
    target: {
      files: [
        new File(["first"], "first.pdf"),
        new File(["second"], "second.pdf"),
      ],
    },
  });
  await waitFor(() => expect(screen.getByText("second.pdf")).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: "publish" }));

  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toContain("second.pdf"),
  );
  expect(mutations.cancelStaged).toHaveBeenCalledWith({
    id: "uploaded-file-id",
  });
  expect(mutations.discardUnpublished).toHaveBeenCalledWith({
    taskId: "task-id",
  });
  expect(mutations.publish).not.toHaveBeenCalled();
  expect(onSaved).not.toHaveBeenCalled();
});

test("a lost publish response checks the server result before offering a retry", async () => {
  mutations.publish.mockRejectedValueOnce(new TypeError("Network error"));
  mutations.discardUnpublished.mockResolvedValueOnce("published");
  const { onSaved } = renderEditor();
  fireEvent.click(screen.getByRole("button", { name: "publish" }));

  await waitFor(() => expect(onSaved).toHaveBeenCalledWith("task-id"));
  expect(toast.success).toHaveBeenCalledWith("created");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(mutations.create).toHaveBeenCalledTimes(1);
});

test("labels a future start as scheduling and confirms it only after publication", async () => {
  const { onSaved } = renderEditor();
  fireEvent.change(document.querySelector("#task-start")!, {
    target: { value: "2099-01-01T10:00" },
  });
  fireEvent.click(screen.getByRole("button", { name: "scheduleTask" }));

  await waitFor(() => expect(onSaved).toHaveBeenCalledWith("task-id"));
  expect(mutations.publish).toHaveBeenCalledWith({
    taskId: "task-id",
    materialFileIds: [],
  });
  expect(toast.success).toHaveBeenCalledWith("scheduled");
  expect(mutations.discardUnpublished).not.toHaveBeenCalled();
});

test("explains a deadline rejected during finalization and keeps the form", async () => {
  mutations.publish.mockRejectedValueOnce({ data: "INVALID_TASK_DATES" });
  const { onSaved } = renderEditor();
  fireEvent.click(screen.getByRole("button", { name: "publish" }));

  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toBe("invalidDates"),
  );
  expect(mutations.discardUnpublished).toHaveBeenCalledWith({
    taskId: "task-id",
  });
  expect(onSaved).not.toHaveBeenCalled();
  expect(document.querySelector<HTMLInputElement>("#task-title")?.value).toBe(
    "Essay",
  );
});

test("confirms an earlier published deadline before saving and preserves existing statuses", async () => {
  renderPublishedEditor();
  fireEvent.change(document.querySelector("#task-due")!, {
    target: { value: "2026-01-01T12:00" },
  });
  fireEvent.click(screen.getByRole("button", { name: "save" }));

  expect(await screen.findByText("deadlineChangeTitle")).toBeTruthy();
  expect(screen.getByText("deadlineChangeStatusesStay")).toBeTruthy();
  expect(screen.getByText("deadlineChangeClosesNow")).toBeTruthy();
  expect(screen.queryByText("deadlineChangeCounts: 2 3")).toBeNull();
  expect(mutations.update).not.toHaveBeenCalled();

  fireEvent.click(
    screen.getByRole("button", { name: "deadlineChangeConfirm" }),
  );
  await waitFor(() =>
    expect(mutations.update).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: "task-id",
        dueAt: Date.UTC(2026, 0, 1, 12),
      }),
    ),
  );
});

test("rejects a past deadline when creating an assignment", () => {
  renderEditor();
  fireEvent.change(document.querySelector("#task-due")!, {
    target: { value: "2020-01-01T12:00" },
  });
  fireEvent.click(screen.getByRole("button", { name: "publish" }));
  expect(screen.getByRole("alert").textContent).toBe("invalidDates");
  expect(mutations.create).not.toHaveBeenCalled();
});

test("explains immediate publication and disables late submissions by default", async () => {
  renderEditor();
  expect(screen.getByText("immediateStartHint")).toBeTruthy();
  expect(screen.getByText("noDeadlineHint")).toBeTruthy();
  fireEvent.change(document.querySelector("#task-due")!, {
    target: { value: "2099-01-01T12:00" },
  });
  expect(screen.getByText("deadlineHint")).toBeTruthy();
  expect(
    screen
      .getByRole("checkbox", { name: "allowLate" })
      .getAttribute("aria-checked"),
  ).toBe("false");
  fireEvent.click(screen.getByRole("button", { name: "publish" }));
  await waitFor(() => expect(mutations.create).toHaveBeenCalled());
  expect(mutations.create).toHaveBeenCalledWith(
    expect.objectContaining({ allowLateSubmissions: false }),
  );
});

test("new assignments default to grading with the course's maximum points", async () => {
  const { onSaved } = renderEditor();
  expect(
    screen
      .getByRole("checkbox", { name: "gradable" })
      .getAttribute("aria-checked"),
  ).toBe("true");
  expect(screen.getByLabelText("maxPoints")).toHaveProperty("value", "100");
  fireEvent.click(screen.getByRole("button", { name: "publish" }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith("task-id"));
  expect(mutations.create).toHaveBeenCalledWith(
    expect.objectContaining({ grading: { maxPoints: 100 }, draft: true }),
  );
});

test("grading can be disabled for a new assignment and resets on reopening", async () => {
  const { onSaved, unmount } = renderEditor();
  fireEvent.click(screen.getByRole("checkbox", { name: "gradable" }));
  expect(screen.queryByLabelText("maxPoints")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "publish" }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith("task-id"));
  expect(mutations.create.mock.calls[0][0]).not.toHaveProperty("grading");
  expect(mutations.create.mock.calls[0][0]).not.toHaveProperty(
    "gradingCategory",
  );
  unmount();
  renderEditor();
  expect(
    screen
      .getByRole("checkbox", { name: "gradable" })
      .getAttribute("aria-checked"),
  ).toBe("true");
});

test.each([undefined, { maxPoints: 20, scaleMax: 100, decimalPlaces: 2 }])(
  "editing preserves the saved grading configuration: %j",
  async (grading) => {
    renderPublishedEditor({ grading });
    expect(
      screen
        .getByRole("checkbox", { name: "gradable" })
        .getAttribute("aria-checked"),
    ).toBe(String(!!grading));
    if (grading)
      expect(screen.getByLabelText("maxPoints")).toHaveProperty("value", "20");
    else expect(screen.queryByLabelText("maxPoints")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "save" }));
    await waitFor(() => expect(mutations.update).toHaveBeenCalledTimes(1));
    expect(mutations.update.mock.calls[0][0]).not.toHaveProperty("grading");
  },
);

test("custom maximum points use the existing creation flow", async () => {
  renderEditor();
  fireEvent.change(screen.getByLabelText("maxPoints"), {
    target: { value: "20" },
  });
  fireEvent.click(screen.getByRole("button", { name: "publish" }));
  await waitFor(() => expect(mutations.create).toHaveBeenCalled());
  expect(mutations.create).toHaveBeenCalledWith(
    expect.objectContaining({ grading: { maxPoints: 20 }, draft: true }),
  );
  expect(mutations.publish).toHaveBeenCalledWith(
    expect.objectContaining({ taskId: "task-id" }),
  );
});

test("rejects an explicit past start before creating an assignment", () => {
  renderEditor();
  fireEvent.change(document.querySelector("#task-start")!, {
    target: { value: "2020-01-01T12:00" },
  });
  fireEvent.click(screen.getByRole("button", { name: "publish" }));
  expect(screen.getByRole("alert").textContent).toBe("invalidDates");
  expect(mutations.create).not.toHaveBeenCalled();
});

test("shows the actual locked start when editing a visible assignment", () => {
  renderPublishedEditor({ availableAt: undefined });
  expect(document.querySelector("#task-start")).toBeNull();
  expect(screen.getByText("releasedStartHint")).toBeTruthy();
  expect(screen.getByText(String(Date.UTC(2020, 0, 1)))).toBeTruthy();
});

test("labels clearing a scheduled start as publishing now", async () => {
  renderPublishedEditor({
    releasedAt: undefined,
    availableAt: Date.UTC(2099, 0, 1, 10),
  });
  expect(screen.getByText("scheduledStartHint")).toBeTruthy();
  fireEvent.change(document.querySelector("#task-start")!, {
    target: { value: "" },
  });
  expect(screen.getByText("immediateStartHint")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "publish" }));
  await waitFor(() =>
    expect(mutations.update).toHaveBeenCalledWith(
      expect.objectContaining({ availableAt: null }),
    ),
  );
});

test("canceling an earlier deadline leaves the assignment unchanged", async () => {
  renderPublishedEditor();
  fireEvent.change(document.querySelector("#task-due")!, {
    target: { value: "2098-01-01T12:00" },
  });
  fireEvent.click(screen.getByRole("button", { name: "save" }));
  await screen.findByText("deadlineChangeTitle");
  fireEvent.click(screen.getByRole("button", { name: "cancel" }));
  expect(screen.queryByText("deadlineChangeTitle")).toBeNull();
  expect(mutations.update).not.toHaveBeenCalled();
});

test("adding a deadline to a visible undated assignment requires confirmation when students have submitted", async () => {
  renderPublishedEditor({ dueAt: undefined });
  fireEvent.change(document.querySelector("#task-due")!, {
    target: { value: "2098-01-01T12:00" },
  });
  fireEvent.click(screen.getByRole("button", { name: "save" }));
  expect(await screen.findByText("deadlineChangeTitle")).toBeTruthy();
  expect(screen.getByText("noDeadline")).toBeTruthy();
  expect(mutations.update).not.toHaveBeenCalled();
});

test("saves a new deadline directly when nobody has submitted", async () => {
  previewQuery.mockResolvedValue({ hasSubmissions: false });
  renderPublishedEditor({ dueAt: undefined });
  fireEvent.change(document.querySelector("#task-due")!, {
    target: { value: "2098-01-01T12:00" },
  });
  fireEvent.click(screen.getByRole("button", { name: "save" }));

  await waitFor(() => expect(mutations.update).toHaveBeenCalledTimes(1));
  expect(previewQuery).toHaveBeenCalledWith(expect.anything(), {
    taskId: "task-id",
  });
  expect(screen.queryByText("deadlineChangeTitle")).toBeNull();
});

test("does not save if the submission check fails", async () => {
  previewQuery.mockRejectedValue(new Error("Network error"));
  renderPublishedEditor({ dueAt: undefined });
  fireEvent.change(document.querySelector("#task-due")!, {
    target: { value: "2098-01-01T12:00" },
  });
  fireEvent.click(screen.getByRole("button", { name: "save" }));

  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toBe("saveError"),
  );
  expect(mutations.update).not.toHaveBeenCalled();
  expect(screen.queryByText("deadlineChangeTitle")).toBeNull();
});
