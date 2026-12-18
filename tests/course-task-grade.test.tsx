import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import type { GradingConfiguration } from "@/lib/grading";

const state = vi.hoisted(() => ({
  userId: "teacher-1",
  grade: {
    grading: {
      maxPoints: 20,
      scaleMax: 100,
      decimalPlaces: 2,
    } as GradingConfiguration,
    version: 0,
    draft: null as null | {
      points: number;
      institutionalPoints?: number;
      comment?: string;
      submissionRevision: number;
      authorId: string;
      updatedAt: number;
    },
    published: null as null | {
      points: number;
      institutionalPoints?: number;
      comment?: string;
      submissionRevision: number;
      authorId: string;
      updatedAt: number;
    },
    needsReview: false,
  },
}));
const saveDraft = vi.hoisted(() => vi.fn());
const publish = vi.hoisted(() => vi.fn());
const history = vi.hoisted(() => vi.fn());
const historyEntries = vi.hoisted(() => [
  {
    version: 4,
    points: 18,
    institutionalPoints: 90,
    updatedAt: 20,
    comment: "Latest publication",
  },
  { version: 2, points: 10, updatedAt: 10, comment: "First publication" },
]);
vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ userId: state.userId }) }));
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  useFormatter: () => ({
    number: (n: number) => String(n),
    dateTime: (n: number) => String(n),
  }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: () => state.grade,
    useMutation: (ref: Parameters<typeof getFunctionName>[0]) =>
      getFunctionName(ref).endsWith(":saveDraft") ? saveDraft : publish,
    usePaginatedQuery: (...args: unknown[]) => {
      history(...args);
      return {
        results: historyEntries,
        status: "Exhausted",
        loadMore: vi.fn(),
      };
    },
  };
});
import { CourseTaskGrade } from "@/components/teaching/classes/course-task-grade";

test("a student cannot see an unpublished grade or the teacher's draft", () => {
  render(
    <CourseTaskGrade taskId={"task-1" as Id<"courseTasks">} timeZone="UTC" />,
  );
  expect(screen.queryByRole("region")).toBeNull();
  expect(screen.queryByRole("button", { name: "publish" })).toBeNull();
});

const taskId = "task-1" as Id<"courseTasks">;
const studentId = "student-1" as Id<"users">;
const props = { taskId, studentId, submissionRevision: 0, timeZone: "UTC" };
beforeEach(() => {
  sessionStorage.clear();
  state.userId = "teacher-1";
  state.grade = {
    grading: { maxPoints: 20, scaleMax: 100, decimalPlaces: 2 },
    version: 0,
    draft: null,
    published: null,
    needsReview: false,
  };
  saveDraft.mockReset().mockResolvedValue(1);
  publish.mockReset().mockResolvedValue(2);
  history.mockClear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

test("teachers can save but cannot publish an assignment correction outside the cut", async () => {
  Object.assign(state.grade, { cutPublished: true });
  render(<CourseTaskGrade {...props} />);
  expect(screen.queryByText("cutUpdateHint")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "individualHistory" }),
  ).toBeNull();
  expect(screen.queryByRole("button", { name: "publish" })).toBeNull();
  fireEvent.change(screen.getByLabelText("points"), {
    target: { value: "16" },
  });
  expect(screen.getByText("cutUpdateHint")).toBeTruthy();
  fireEvent.blur(screen.getByLabelText("points"));
  await waitFor(() => expect(saveDraft).toHaveBeenCalledOnce());
  expect(publish).not.toHaveBeenCalled();
});

test("zero is valid; blur saves it privately without a save button", async () => {
  render(<CourseTaskGrade {...props} />);
  fireEvent.change(screen.getByLabelText("points"), { target: { value: "0" } });
  expect(saveDraft).not.toHaveBeenCalled();
  expect(publish).not.toHaveBeenCalled();
  expect(screen.queryByRole("status")).toBeNull();
  const leaving = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(leaving);
  expect(leaving.defaultPrevented).toBe(true);
  expect(screen.queryByRole("button", { name: "saveDraft" })).toBeNull();
  fireEvent.blur(screen.getByLabelText("points"));
  await waitFor(() => expect(saveDraft).toHaveBeenCalledOnce());
  expect(saveDraft.mock.calls[0][0]).toMatchObject({
    points: 0,
    expectedVersion: 0,
    expectedSubmissionRevision: 0,
    expectedGrading: { maxPoints: 20, scaleMax: 100, decimalPlaces: 2 },
    taskId,
    studentId,
  });
  expect(publish).not.toHaveBeenCalled();
});

test("a burst of edits autosaves only the last value and never publishes", async () => {
  vi.useFakeTimers();
  try {
    render(<CourseTaskGrade {...props} />);
    const input = screen.getByLabelText("points");
    fireEvent.change(input, { target: { value: "8" } });
    await act(async () => vi.advanceTimersByTimeAsync(500));
    fireEvent.change(input, { target: { value: "17" } });
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(saveDraft).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(250));
    expect(saveDraft).toHaveBeenCalledOnce();
    expect(saveDraft).toHaveBeenCalledWith(
      expect.objectContaining({ points: 17 }),
    );
    expect(publish).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

test("students see the published value, never the private draft or editing actions", () => {
  state.grade.published = {
    points: 10,
    comment: "Published comment",
    submissionRevision: 0,
    authorId: "teacher-1",
    updatedAt: 1,
  };
  state.grade.draft = {
    points: 18,
    comment: "Private comment",
    submissionRevision: 0,
    authorId: "teacher-1",
    updatedAt: 2,
  };
  const view = render(<CourseTaskGrade taskId={taskId} timeZone="UTC" />);
  expect(screen.getByText("10 / 20", { exact: true })).toBeTruthy();
  expect(screen.queryByText(/50 \/ 100/)).toBeNull();
  expect(screen.getByText("Published comment")).toBeTruthy();
  expect(screen.queryByText("Private comment")).toBeNull();
  expect(screen.queryByText("passed")).toBeNull();
  expect(screen.queryByText("failed")).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
  expect(history).not.toHaveBeenCalled();
  state.grade.published = {
    ...state.grade.published,
    points: 17.034,
    institutionalPoints: 85.17,
  };
  view.rerender(<CourseTaskGrade taskId={taskId} timeZone="UTC" />);
  expect(screen.getByText("85.17 / 100", { exact: true })).toBeTruthy();
  expect(screen.queryByText(/17\.034/)).toBeNull();
});

test.each([0, 1e-10])(
  "students can read a historical sub-unit maximum with score %s",
  (points) => {
    state.grade.grading.maxPoints = 1e-10;
    state.grade.published = {
      points,
      submissionRevision: 0,
      authorId: "teacher-1",
      updatedAt: 1,
    };
    render(<CourseTaskGrade taskId={taskId} timeZone="UTC" />);
    expect(screen.getByText(`${points} / 1e-10`, { exact: true })).toBeTruthy();
    expect(saveDraft).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  },
);

test("only a published grade determines the outcome, including the exact threshold", () => {
  state.grade.grading.passingPercentage = 70;
  const draft = {
    points: 14,
    submissionRevision: 0,
    authorId: "teacher-1",
    updatedAt: 1,
  };
  state.grade.draft = draft;
  const view = render(<CourseTaskGrade {...props} />);
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.queryByText("privateDraft")).toBeNull();
  expect(screen.queryByText("notPublished")).toBeNull();
  expect(screen.queryByText("passed")).toBeNull();
  expect(screen.queryByText("failed")).toBeNull();

  view.rerender(<CourseTaskGrade taskId={taskId} timeZone="UTC" />);
  expect(screen.queryByRole("region", { name: "title" })).toBeNull();

  state.grade.published = { ...draft, points: 13.99 };
  view.rerender(<CourseTaskGrade {...props} />);
  expect(screen.getByText("failed")).toBeTruthy();
  expect(screen.queryByText("passed")).toBeNull();

  state.grade.published = draft;
  view.rerender(<CourseTaskGrade taskId={taskId} timeZone="UTC" />);
  expect(screen.getByText("passed")).toBeTruthy();
  expect(screen.queryByText("failed")).toBeNull();

  state.grade.published = {
    ...draft,
    points: 13.998,
    institutionalPoints: 69.99,
  };
  view.rerender(<CourseTaskGrade taskId={taskId} timeZone="UTC" />);
  expect(screen.getByText("failed")).toBeTruthy();
  expect(screen.queryByText("passed")).toBeNull();
});

test.each(["Feedback", ""])(
  "teachers can replace or clear the published comment in one field (%s)",
  async (comment) => {
    state.grade.published = {
      points: 16,
      comment: "Original feedback",
      submissionRevision: 0,
      authorId: state.userId,
      updatedAt: 1,
    };
    const view = render(<CourseTaskGrade {...props} />);
    const input = screen.getByLabelText<HTMLTextAreaElement>("comment");
    expect(input.value).toBe("Original feedback");
    expect(
      screen.queryByText("Original feedback", { selector: "p" }),
    ).toBeNull();
    fireEvent.change(input, { target: { value: comment } });
    fireEvent.blur(input);
    await waitFor(() => expect(saveDraft).toHaveBeenCalledOnce());
    expect(saveDraft.mock.calls[0][0].comment).toBe(comment || undefined);
    state.grade.version = 1;
    state.grade.draft = {
      ...state.grade.published,
      comment: comment || undefined,
    };
    view.rerender(<CourseTaskGrade {...props} />);
    expect(input.value).toBe(comment);
    expect(screen.queryByText("Original feedback")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "publish" }));
    await waitFor(() => expect(publish).toHaveBeenCalledOnce());
    expect(publish.mock.calls[0][0].expectedVersion).toBe(1);
  },
);

test("teacher edits in activity points without rewriting the old score when only the comment changes", async () => {
  state.grade.grading.scaleMax = 10;
  state.grade.grading.decimalPlaces = 1;
  state.grade.grading.passingPercentage = 70;
  state.grade.published = {
    points: 13.9,
    submissionRevision: 0,
    authorId: "teacher-1",
    updatedAt: 1,
  };
  render(<CourseTaskGrade {...props} />);
  const input = screen.getByLabelText<HTMLInputElement>("points");
  expect(input.max).toBe("20");
  expect(input.value).toBe("13.9");
  expect(screen.queryByText("7 / 10")).toBeNull();
  expect(screen.getByText("failed")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("comment"), {
    target: { value: "Feedback" },
  });
  await act(async () =>
    fireEvent.submit(screen.getByLabelText("points").closest("form")!),
  );
  expect(saveDraft).toHaveBeenCalledWith(
    expect.objectContaining({
      points: 13.9,
      comment: "Feedback",
    }),
  );
  expect(publish).not.toHaveBeenCalled();
});

test("failed saves preserve the operation id for retries and prevent parallel saves", async () => {
  saveDraft.mockRejectedValueOnce(new Error("offline"));
  render(<CourseTaskGrade {...props} />);
  fireEvent.change(screen.getByLabelText("points"), {
    target: { value: "12" },
  });
  fireEvent.submit(screen.getByLabelText("points").closest("form")!);
  await waitFor(() =>
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "retryDraft" })
        .disabled,
    ).toBe(false),
  );
  const first = saveDraft.mock.calls[0][0];
  let complete: (value: number) => void = () => {};
  saveDraft.mockImplementationOnce(
    () =>
      new Promise<number>((resolve) => {
        complete = resolve;
      }),
  );
  fireEvent.submit(screen.getByLabelText("points").closest("form")!);
  fireEvent.submit(screen.getByLabelText("points").closest("form")!);
  expect(saveDraft).toHaveBeenCalledTimes(2);
  expect(saveDraft.mock.calls[1][0]).toEqual(first);
  complete(1);
  await waitFor(() =>
    expect(screen.getByLabelText<HTMLInputElement>("points").readOnly).toBe(
      true,
    ),
  );
  expect(
    sessionStorage.getItem(
      `flexidual:task-grade:teacher-1:${taskId}:${studentId}`,
    ),
  ).toBeNull();
});

test("a late save preserves a newer draft that can be kept and saved privately", async () => {
  const response = Promise.withResolvers<number>();
  saveDraft.mockReturnValueOnce(response.promise);
  const first = render(<CourseTaskGrade {...props} />);
  fireEvent.change(screen.getByLabelText("points"), {
    target: { value: "14" },
  });
  fireEvent.submit(screen.getByLabelText("points").closest("form")!);
  expect(saveDraft).toHaveBeenCalledOnce();
  first.unmount();

  const reopened = render(<CourseTaskGrade {...props} />);
  fireEvent.change(screen.getByLabelText("points"), {
    target: { value: "16" },
  });
  await act(async () => response.resolve(1));
  fireEvent.change(screen.getByLabelText("comment"), {
    target: { value: "New private comment" },
  });
  reopened.unmount();

  state.grade.version = 1;
  state.grade.draft = {
    points: 14,
    submissionRevision: 0,
    authorId: "teacher-1",
    updatedAt: 1,
  };
  const recovered = render(<CourseTaskGrade {...props} />);
  expect(screen.getByLabelText<HTMLInputElement>("points").value).toBe("16");
  expect(screen.getByRole("alert").textContent).toBe("staleVersion");
  expect(screen.getByLabelText<HTMLInputElement>("points").readOnly).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "keepLocalDraft" }));
  expect(saveDraft).toHaveBeenCalledOnce();
  expect(publish).not.toHaveBeenCalled();

  recovered.unmount();
  render(<CourseTaskGrade {...props} />);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByLabelText<HTMLInputElement>("points").value).toBe("16");
  expect(screen.getByLabelText<HTMLTextAreaElement>("comment").value).toBe(
    "New private comment",
  );
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "publish" }).disabled,
  ).toBe(true);
  await act(async () =>
    fireEvent.submit(screen.getByLabelText("points").closest("form")!),
  );
  expect(saveDraft).toHaveBeenLastCalledWith(
    expect.objectContaining({
      points: 16,
      comment: "New private comment",
      expectedVersion: 1,
      expectedSubmissionRevision: 0,
    }),
  );
  expect(publish).not.toHaveBeenCalled();
});

test("opening another grading view during a save accepts the matching server confirmation", async () => {
  const response = Promise.withResolvers<number>();
  saveDraft.mockReturnValueOnce(response.promise);
  const first = render(<CourseTaskGrade {...props} />);
  const input = screen.getByLabelText("points");
  fireEvent.change(input, { target: { value: "17" } });
  fireEvent.blur(input);
  first.unmount();
  const next = render(<CourseTaskGrade {...props} />);
  state.grade.version = 1;
  state.grade.draft = {
    points: 17,
    submissionRevision: 0,
    authorId: "teacher-1",
    updatedAt: 1,
  };
  await act(async () => response.resolve(1));
  next.rerender(<CourseTaskGrade {...props} />);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByLabelText<HTMLInputElement>("points").value).toBe("17");
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "publish" }).disabled,
  ).toBe(false);
  expect(saveDraft).toHaveBeenCalledOnce();
});

test("remote edits and new submissions cannot silently reuse an unsaved local grade", () => {
  const view = render(<CourseTaskGrade {...props} />);
  fireEvent.change(screen.getByLabelText("points"), {
    target: { value: "12" },
  });
  state.grade.version = 1;
  state.grade.draft = {
    points: 15,
    submissionRevision: 1,
    authorId: "teacher-2",
    updatedAt: 5,
  };
  view.rerender(<CourseTaskGrade {...props} submissionRevision={1} />);
  expect(screen.getByRole("alert").textContent).toBe("stale");
  expect(screen.queryByRole("button", { name: "keepLocalDraft" })).toBeNull();
  expect((screen.getByLabelText("points") as HTMLInputElement).value).toBe(
    "12",
  );
  expect(screen.getByLabelText<HTMLInputElement>("points").readOnly).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "loadCurrent" }));
  expect((screen.getByLabelText("points") as HTMLInputElement).value).toBe(
    "15",
  );
  expect(saveDraft).not.toHaveBeenCalled();
});

test("temporary browser storage failure does not prevent cloud saving", async () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("full", "QuotaExceededError");
  });
  render(<CourseTaskGrade {...props} />);
  fireEvent.change(screen.getByLabelText("points"), {
    target: { value: "14" },
  });
  expect((screen.getByLabelText("points") as HTMLInputElement).value).toBe(
    "14",
  );
  fireEvent.submit(screen.getByLabelText("points").closest("form")!);
  await waitFor(() => expect(saveDraft).toHaveBeenCalledOnce());
});

test.each([
  { maxPoints: 100 },
  { scaleMax: 20 },
  { decimalPlaces: 0 },
  { passingPercentage: 70 },
])(
  "a grading configuration change cannot reinterpret a local draft: %j",
  (change) => {
    const first = render(<CourseTaskGrade {...props} />);
    fireEvent.change(screen.getByLabelText("points"), {
      target: { value: "10" },
    });
    first.unmount();
    state.grade.grading = { ...state.grade.grading, ...change };
    render(<CourseTaskGrade {...props} />);
    expect((screen.getByLabelText("points") as HTMLInputElement).value).toBe(
      "10",
    );
    expect(screen.getByRole("alert").textContent).toBe("stale");
    expect(screen.queryByRole("button", { name: "keepLocalDraft" })).toBeNull();
    expect(screen.getByLabelText<HTMLInputElement>("points").readOnly).toBe(
      true,
    );
    expect(
      (screen.getByRole("button", { name: "publish" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(saveDraft).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "loadCurrent" }));
    expect((screen.getByLabelText("points") as HTMLInputElement).value).toBe(
      "",
    );
  },
);

test("legacy drafts without a grading snapshot remain recoverable but require review", () => {
  sessionStorage.setItem(
    `flexidual:task-grade:teacher-1:${taskId}:${studentId}`,
    JSON.stringify({
      points: "10",
      comment: "Unsaved feedback",
      version: 0,
      submissionRevision: 0,
      operationId: "legacy-draft",
    }),
  );
  render(<CourseTaskGrade {...props} />);
  expect((screen.getByLabelText("points") as HTMLInputElement).value).toBe(
    "10",
  );
  expect((screen.getByLabelText("comment") as HTMLTextAreaElement).value).toBe(
    "Unsaved feedback",
  );
  expect(screen.getByRole("alert").textContent).toBe("stale");
  expect(screen.queryByRole("button", { name: "keepLocalDraft" })).toBeNull();
  expect(screen.getByLabelText<HTMLInputElement>("points").readOnly).toBe(true);
});

test.each([
  { storedPoints: "17", institutionalScale: undefined },
  { storedPoints: "85", institutionalScale: true },
])(
  "reopens a local draft and never saves one typed for the institutional scale ($storedPoints)",
  async ({ storedPoints, institutionalScale }) => {
    sessionStorage.setItem(
      `flexidual:task-grade:teacher-1:${taskId}:${studentId}`,
      JSON.stringify({
        points: storedPoints,
        institutionalScale,
        comment: "Earlier draft",
        version: 0,
        submissionRevision: 0,
        operationId: "earlier-draft",
        grading: state.grade.grading,
      }),
    );
    render(<CourseTaskGrade {...props} />);
    expect(screen.getByLabelText<HTMLInputElement>("points").value).toBe(
      storedPoints,
    );
    await act(async () =>
      fireEvent.submit(screen.getByLabelText("points").closest("form")!),
    );
    if (institutionalScale) {
      expect(screen.getByRole("alert").textContent).toBe("stale");
      expect(
        screen.queryByRole("button", { name: "keepLocalDraft" }),
      ).toBeNull();
      expect(screen.getByRole("button", { name: "loadCurrent" })).toBeTruthy();
      expect(saveDraft).not.toHaveBeenCalled();
    } else
      expect(saveDraft).toHaveBeenCalledWith(
        expect.objectContaining({ points: 17, operationId: "earlier-draft" }),
      );
  },
);

test("reopening restores unsaved input but does not mix students or accounts", () => {
  state.grade.grading.passingPercentage = 70;
  const first = render(<CourseTaskGrade {...props} />);
  fireEvent.change(screen.getByLabelText("points"), {
    target: { value: "11" },
  });
  first.unmount();
  const second = render(<CourseTaskGrade {...props} />);
  expect((screen.getByLabelText("points") as HTMLInputElement).value).toBe(
    "11",
  );
  expect(screen.queryByRole("alert")).toBeNull();
  second.rerender(
    <CourseTaskGrade {...props} studentId={"student-2" as Id<"users">} />,
  );
  expect((screen.getByLabelText("points") as HTMLInputElement).value).toBe("");
  state.userId = "teacher-2";
  second.rerender(<CourseTaskGrade {...props} />);
  expect((screen.getByLabelText("points") as HTMLInputElement).value).toBe("");
});

test("history is fetched only when expanded and publishing requires a saved, current draft", async () => {
  const consoleError = vi.spyOn(console, "error");
  state.grade.version = 1;
  state.grade.draft = {
    points: 16,
    submissionRevision: 0,
    authorId: "teacher-1",
    updatedAt: 1,
  };
  const view = render(<CourseTaskGrade {...props} />);
  expect(screen.queryByRole("button", { name: "history" })).toBeNull();
  Object.assign(state.grade, { hasIndividualHistory: true });
  view.rerender(<CourseTaskGrade {...props} />);
  expect(history).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "history" }));
  expect(history).toHaveBeenCalled();
  expect(screen.getByText("90 / 100", { exact: true })).toBeTruthy();
  expect(screen.getByText("10 / 20", { exact: true })).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>("points").max).toBe("20");
  expect(screen.getByText("Latest publication")).toBeTruthy();
  expect(screen.getByText("First publication")).toBeTruthy();
  expect(consoleError).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "publish" }));
  await waitFor(() => expect(publish).toHaveBeenCalledOnce());
  expect(publish.mock.calls[0][0]).toMatchObject({
    expectedVersion: 1,
    expectedSubmissionRevision: 0,
    expectedGrading: { maxPoints: 20, scaleMax: 100, decimalPlaces: 2 },
  });
  expect(saveDraft).not.toHaveBeenCalled();
});

test("the mouse wheel and the arrow keys cannot change a grade", () => {
  render(<CourseTaskGrade {...props} />);
  const input = screen.getByLabelText("points");
  input.focus();
  // A number field only steps on the wheel while it has focus.
  fireEvent.wheel(input, { deltaY: -100 });
  expect(document.activeElement).not.toBe(input);
  for (const key of ["ArrowUp", "ArrowDown"])
    expect(fireEvent.keyDown(input, { key })).toBe(false);
  expect(fireEvent.keyDown(input, { key: "5" })).toBe(true);
  expect(saveDraft).not.toHaveBeenCalled();
});

test("out-of-range and excessive-precision grades cannot be saved", () => {
  render(<CourseTaskGrade {...props} />);
  for (const value of ["-1", "20.01", "1.234", ""]) {
    fireEvent.change(screen.getByLabelText("points"), { target: { value } });
    fireEvent.blur(screen.getByLabelText("points"));
    fireEvent.submit(screen.getByLabelText("points").closest("form")!);
  }
  expect(saveDraft).not.toHaveBeenCalled();
});

test("reverting an assignment before autosave leaves no local publication blocker", () => {
  state.grade.published = {
    points: 16,
    institutionalPoints: 80,
    submissionRevision: 0,
    authorId: state.userId,
    updatedAt: 1,
  };
  const view = render(<CourseTaskGrade {...props} />);
  const input = screen.getByLabelText("points");
  fireEvent.change(input, { target: { value: "90" } });
  fireEvent.change(input, { target: { value: "80" } });
  fireEvent.blur(input);
  view.unmount();
  expect(saveDraft).not.toHaveBeenCalled();
  expect(
    sessionStorage.getItem(
      `flexidual:task-grade:teacher-1:${taskId}:${studentId}`,
    ),
  ).toBeNull();
});

test.each([
  { maxPoints: 5, over: "6" },
  { maxPoints: 30, over: "30.01" },
])(
  "an activity worth $maxPoints is graded out of $maxPoints",
  async ({ maxPoints, over }) => {
    state.grade.grading.maxPoints = maxPoints;
    render(<CourseTaskGrade {...props} />);
    const input = screen.getByLabelText<HTMLInputElement>("points");
    expect(input.max).toBe(String(maxPoints));
    expect(screen.queryByText("reviewOlderGrade")).toBeNull();
    fireEvent.change(input, { target: { value: over } });
    fireEvent.blur(input);
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(saveDraft).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: String(maxPoints) } });
    fireEvent.blur(input);
    await waitFor(() => expect(saveDraft).toHaveBeenCalledOnce());
    expect(saveDraft.mock.calls[0][0]).toMatchObject({ points: maxPoints });
    expect(saveDraft.mock.calls[0][0]).not.toHaveProperty(
      "institutionalPoints",
    );
  },
);

test("an older institutional grade shows the number its teacher typed until that number changes", async () => {
  state.grade.grading.maxPoints = 5;
  state.grade.version = 1;
  state.grade.draft = {
    points: 0.275,
    institutionalPoints: 5.5,
    submissionRevision: 0,
    authorId: "teacher-1",
    updatedAt: 1,
  };
  const view = render(<CourseTaskGrade {...props} />);
  const input = screen.getByLabelText<HTMLInputElement>("points");
  expect(input.value).toBe("5.5");
  expect(input.max).toBe("100");
  expect(input.getAttribute("aria-invalid")).toBe("false");
  expect(screen.queryByDisplayValue("0.275")).toBeNull();
  // The teacher is asked to review it for as long as it stays an older grade,
  // and it cannot be published as it is.
  expect(screen.getByText("reviewOlderGrade")).toBeTruthy();
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "publish" }).disabled,
  ).toBe(true);

  fireEvent.change(screen.getByLabelText("comment"), {
    target: { value: "Comment only" },
  });
  fireEvent.blur(screen.getByLabelText("comment"));
  await waitFor(() => expect(saveDraft).toHaveBeenCalledOnce());
  expect(saveDraft.mock.calls[0][0]).toMatchObject({
    points: 5.5,
    comment: "Comment only",
  });

  state.grade.version = 2;
  state.grade.draft = { ...state.grade.draft, comment: "Comment only" };
  view.rerender(<CourseTaskGrade {...props} />);
  fireEvent.change(input, { target: { value: "5.6" } });
  expect(input.max).toBe("5");
  expect(input.getAttribute("aria-invalid")).toBe("true");
  fireEvent.change(input, { target: { value: "4.5" } });
  expect(input.getAttribute("aria-invalid")).toBe("false");
  fireEvent.blur(input);
  await waitFor(() => expect(saveDraft).toHaveBeenCalledTimes(2));
  expect(saveDraft.mock.calls[1][0]).toMatchObject({ points: 4.5 });
  expect(saveDraft.mock.calls[1][0]).not.toHaveProperty("institutionalPoints");

  state.grade.version = 3;
  state.grade.draft = {
    points: 4.5,
    submissionRevision: 0,
    authorId: "teacher-1",
    updatedAt: 2,
  };
  view.rerender(<CourseTaskGrade {...props} />);
  await waitFor(() =>
    expect(screen.queryByText("reviewOlderGrade")).toBeNull(),
  );
});
