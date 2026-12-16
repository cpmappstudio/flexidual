import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import { useTaskGradeDraft } from "@/hooks/use-task-grade-draft";

const rows = vi.hoisted(() =>
  Array.from({ length: 30 }, (_, index) => ({
    studentId: `student-${index}`,
    studentName: `Student ${index}`,
    submittedAt: index === 1 || index === 2 ? 1_000 + index : undefined,
    submittedLate: index === 2,
    submissionRevision: index === 1 || index === 2 ? 1 : 0,
    hasFeedback: false,
  })),
);
const detailState = vi.hoisted(() => ({
  task: {
    _id: "task-id",
    classId: "class-id",
    _creationTime: 500,
    updatedAt: 750,
    title: "Assignment",
    releasedAt: 800,
  } as Record<string, unknown>,
  status: {
    canManage: true,
    canSubmit: false,
    submissionsOpen: true,
    canReopen: false,
  },
  materials: [] as { name: string }[],
  reviewSubmission: {
    submittedAt: 1_001,
    submittedLate: false,
    submissionRevision: 1,
    files: [{ id: "file-1", name: "Trabajo_de_Grado.pdf" }],
    feedback: undefined,
  } as {
    submittedAt: number | undefined;
    submittedLate: boolean;
    submissionRevision: number;
    files: {
      id: string;
      name: string;
      contentType?: string;
      correctedAt?: number;
    }[];
    feedback?: { text: string; updatedAt: number };
    previousCorrection?: {
      revision: number;
      submittedAt: number;
      files: { id: string; name: string }[];
    };
  },
}));
const feedbackMutation = vi.hoisted(() => vi.fn().mockResolvedValue(null));
const gradeMutation = vi.hoisted(() => vi.fn().mockResolvedValue(1));
const publishAllMutation = vi.hoisted(() => vi.fn());
const uploadFiles = vi.hoisted(() => vi.fn());
const mobileState = vi.hoisted(() => ({ isMobile: false }));
const queryState = vi.hoisted(() => ({
  now: 1_000,
  statusNow: 0,
  statusLoading: false,
  submissionsLoading: false,
  hasPublishableDrafts: false,
  cutPublished: false,
  hasCorrection: false,
  prepared: false,
}));

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({ userId: "teacher-test" }),
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

vi.mock("next-intl", () => ({
  useFormatter: () => ({
    number: (value: number) => String(value),
    dateTime: (value: number) => String(value),
  }),
  useTranslations: () => (key: string) => key,
}));

vi.mock("@/hooks/use-current-time", () => ({
  useCurrentTime: () => queryState.now,
}));

vi.mock("@/hooks/use-mobile", () => ({
  useIsMobile: () => mobileState.isMobile,
}));

vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: (ref: unknown, args?: { now?: number; studentId?: string }) => {
      switch (getFunctionName(ref as Parameters<typeof getFunctionName>[0])) {
        case "courseTasks:get":
          return detailState.task;
        case "courseTasks:getStatus":
          queryState.statusNow = args?.now ?? 0;
          return queryState.statusLoading ? undefined : detailState.status;
        case "courseTaskFiles:listMaterials":
          return detailState.materials;
        case "courseTaskGrades:get":
          return {
            grading: detailState.task.grading,
            version: 0,
            draft: null,
            published: null,
            needsReview: false,
          };
        case "courseTaskGrades:hasPublishableDrafts":
          return queryState.hasPublishableDrafts;
        case "courseTaskSubmissions:get":
          return {
            ...detailState.reviewSubmission,
            studentName:
              rows.find((row) => row.studentId === args?.studentId)
                ?.studentName ?? "Linked student",
          };
        default:
          throw new Error("Unexpected query");
      }
    },
    useMutation: (ref: unknown) => {
      const name = getFunctionName(
        ref as Parameters<typeof getFunctionName>[0],
      );
      if (name === "courseTaskSubmissions:setFeedback") return feedbackMutation;
      if (name === "courseTaskGrades:saveDraft") return gradeMutation;
      if (name === "courseTaskGrades:publishAll") return publishAllMutation;
      return vi.fn();
    },
    usePaginatedQuery: () => ({
      results: detailState.task.grading
        ? rows.map((row) => ({
            ...row,
            grade: {
              grading: detailState.task.grading,
              cutPublished: queryState.cutPublished,
              version: 0,
              draft: queryState.hasCorrection
                ? { points: 12, submissionRevision: 0 }
                : null,
              published:
                queryState.prepared || queryState.cutPublished
                  ? { points: 10, submissionRevision: 0 }
                  : null,
              availableAt: queryState.prepared ? 5000 : undefined,
            },
          }))
        : rows,
      status: queryState.submissionsLoading ? "LoadingFirstPage" : "Exhausted",
      loadMore: vi.fn(),
    }),
  };
});

vi.mock("@/components/teaching/classes/course-task-attachments", () => ({
  TaskAttachmentList: ({
    files,
    plain,
    editPdfs,
    compact,
  }: {
    files: { name: string }[];
    plain?: boolean;
    editPdfs?: boolean;
    compact?: boolean;
  }) => (
    <div
      data-plain={plain}
      data-edit-pdfs={Boolean(editPdfs)}
      data-compact={Boolean(compact)}
    >
      <span>attachments:{files.length}</span>
      {files.map((file) => (
        <span key={file.name}>{file.name}</span>
      ))}
    </div>
  ),
  TaskFilePicker: ({ onChange }: { onChange: (files: File[]) => void }) => (
    <button
      type="button"
      onClick={() =>
        onChange([
          new File(["answer"], "answer.pdf", { type: "application/pdf" }),
        ])
      }
    >
      select file
    </button>
  ),
  TaskFileUploadError: class TaskFileUploadError extends Error {
    constructor(
      readonly fileName: string,
      readonly code: string,
    ) {
      super(code);
    }
  },
  TaskFileUploadStatus: () => null,
  uploadTaskFiles: uploadFiles,
  useTaskFileUploadErrorMessage:
    () => (error: { fileName: string; code: string }) =>
      `fileUploadFailed:${error.fileName}:${error.code}`,
}));
vi.mock("@/hooks/use-task-file-request", () => ({
  useTaskFileRequest: () => vi.fn(),
}));

import {
  CourseTaskDetail,
  CourseTaskTeacherReview,
} from "@/components/teaching/classes/course-task-detail";

vi.mock("@/components/teaching/classes/course-quiz-definition", () => ({
  CourseQuizDefinition: () => <p>quizDefinition</p>,
  CourseQuizInstructions: () => null,
}));
vi.mock("@/components/teaching/classes/course-quiz-student", () => ({
  CourseQuizStudent: () => <p>quizAttempt</p>,
}));
vi.mock("@/components/teaching/classes/course-quiz-teacher-review", () => ({
  CourseQuizTeacherReview: () => <p>quizReview</p>,
}));

test.each([true, false])(
  "quizzes never render legacy file submissions or scalar grade editors (manager: %s)",
  (canManage) => {
    detailState.task = {
      ...detailState.task,
      kind: "quiz",
      quiz: { durationMinutes: 10 },
      grading: { maxPoints: 2, scaleMax: 100, decimalPlaces: 2 },
    };
    detailState.status = { ...detailState.status, canManage };
    render(
      <CourseTaskDetail
        classId={"class-id" as Id<"classes">}
        taskId={"task-id" as Id<"courseTasks">}
        timeZone="UTC"
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />,
    );
    expect(
      screen.getByText(canManage ? "quizDefinition" : "quizAttempt"),
    ).toBeTruthy();
    expect(Boolean(screen.queryByRole("table"))).toBe(canManage);
    expect(screen.queryByRole("spinbutton")).toBeNull();
    if (canManage) {
      const review = screen.getAllByRole<HTMLButtonElement>("button", {
        name: "review",
      });
      expect(review[0].disabled).toBe(true);
      expect(review[1].disabled).toBe(false);
      fireEvent.click(review[1]);
      expect(screen.getByText("quizReview")).toBeTruthy();
    }
    expect(screen.queryByText("materials")).toBeNull();
    expect(screen.queryByText("filesToSubmit")).toBeNull();
  },
);

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
  detailState.task = {
    _id: "task-id",
    classId: "class-id",
    _creationTime: 500,
    updatedAt: 750,
    title: "Assignment",
    releasedAt: 800,
  };
  detailState.materials = [];
  detailState.reviewSubmission = {
    submittedAt: 1_001,
    submittedLate: false,
    submissionRevision: 1,
    files: [{ id: "file-1", name: "Trabajo_de_Grado.pdf" }],
    feedback: undefined,
  };
  feedbackMutation.mockClear();
  gradeMutation.mockClear();
  publishAllMutation.mockReset();
  uploadFiles.mockReset();
  mobileState.isMobile = false;
  queryState.now = 1_000;
  queryState.statusNow = 0;
  queryState.submissionsLoading = false;
  queryState.statusLoading = false;
  queryState.hasPublishableDrafts = false;
  queryState.cutPublished = false;
  queryState.hasCorrection = false;
  queryState.prepared = false;
  detailState.status = {
    canManage: true,
    canSubmit: false,
    submissionsOpen: true,
    canReopen: false,
  };
});

test("does not evaluate a newly released task with a time before its release", () => {
  queryState.now = 700;
  render(
    <CourseTaskDetail
      classId={"class-id" as Id<"classes">}
      taskId={"task-id" as Id<"courseTasks">}
      timeZone="UTC"
      onEdit={vi.fn()}
      onDelete={vi.fn()}
    />,
  );
  expect(queryState.statusNow).toBe(800);
});

test("shows the delete action only to a course manager", () => {
  const onDelete = vi.fn();
  const props = {
    classId: "class-id" as Id<"classes">,
    taskId: "task-id" as Id<"courseTasks">,
    timeZone: "UTC",
    onEdit: vi.fn(),
    onDelete,
  };
  const { rerender } = render(<CourseTaskDetail {...props} />);
  const editButton = screen.getByRole("button", { name: "editTask" });
  const deleteButton = screen.getByRole("button", { name: "deleteTask" });
  expect(editButton.getAttribute("data-size")).toBe("icon-lg");
  expect(deleteButton.getAttribute("data-size")).toBe("icon-lg");
  expect(editButton.querySelector("span")?.classList.contains("hidden")).toBe(
    true,
  );
  expect(deleteButton.parentElement?.classList.contains("row-start-2")).toBe(
    true,
  );
  expect(deleteButton.parentElement?.classList.contains("sm:row-start-1")).toBe(
    true,
  );
  fireEvent.click(deleteButton);
  expect(onDelete).toHaveBeenCalledWith(detailState.task);

  detailState.status = { ...detailState.status, canManage: false };
  rerender(<CourseTaskDetail {...props} />);
  expect(screen.queryByRole("button", { name: "deleteTask" })).toBeNull();
});

test("graded activities allow reviewing an assigned student before a file is submitted", async () => {
  detailState.task.grading = { maxPoints: 20, scaleMax: 100, decimalPlaces: 2 };
  detailState.reviewSubmission = {
    submittedAt: undefined,
    submittedLate: false,
    submissionRevision: 0,
    files: [],
    feedback: undefined,
  };
  render(
    <CourseTaskDetail
      classId={"class-id" as Id<"classes">}
      taskId={"task-id" as Id<"courseTasks">}
      timeZone="UTC"
      onEdit={vi.fn()}
      onDelete={vi.fn()}
    />,
  );
  const student = screen.getByText("Student 0").closest("tr")!;
  const grade = within(student).getByRole("spinbutton", {
    name: "studentGrade",
  });
  fireEvent.change(grade, { target: { value: "82.5" } });
  fireEvent.blur(grade);
  await waitFor(() =>
    expect(gradeMutation).toHaveBeenCalledWith(
      expect.objectContaining({
        studentId: "student-0",
        institutionalPoints: 82.5,
        expectedSubmissionRevision: 0,
      }),
    ),
  );
  const review = within(student).getByRole("button", {
    name: "review",
  }) as HTMLButtonElement;
  expect(review.disabled).toBe(false);
  fireEvent.click(review);
  expect(
    await screen.findByRole("spinbutton", { name: "points" }),
  ).toBeTruthy();
  expect(screen.queryByLabelText("task-feedback")).toBeNull();
});

test.each([false, true])(
  "the shared review entry point reuses the existing drawer for its activity kind (quiz: %s)",
  (quiz) => {
    detailState.task.grading = {
      maxPoints: 20,
      scaleMax: 100,
      decimalPlaces: 2,
    };
    render(
      <CourseTaskTeacherReview
        taskId={"task-id" as Id<"courseTasks">}
        studentId={"student-0" as Id<"users">}
        timeZone="UTC"
        canGrade
        quiz={quiz}
        onClose={vi.fn()}
      />,
    );
    if (quiz) {
      expect(screen.getByText("quizReview")).toBeTruthy();
      expect(screen.queryByRole("spinbutton")).toBeNull();
    } else {
      expect(screen.getByRole("dialog", { name: "Student 0" })).toBeTruthy();
      expect(screen.getByRole("spinbutton", { name: "points" })).toBeTruthy();
      expect(screen.getByText("Trabajo_de_Grado.pdf")).toBeTruthy();
    }
  },
);

test.each([false, true])(
  "bulk publication checks all drafts with blocked storage: %s",
  async (blockedStorage) => {
    detailState.task.grading = {
      maxPoints: 20,
      scaleMax: 100,
      decimalPlaces: 2,
    };
    const props = {
      classId: "class-id" as Id<"classes">,
      taskId: "task-id" as Id<"courseTasks">,
      timeZone: "UTC",
      onEdit: vi.fn(),
      onDelete: vi.fn(),
    };
    const view = render(<CourseTaskDetail {...props} />);
    const button = screen.getByRole<HTMLButtonElement>("button", {
      name: "publishAll",
    });
    expect(button.disabled).toBe(true);
    queryState.hasPublishableDrafts = true;
    queryState.submissionsLoading = true;
    view.rerender(<CourseTaskDetail {...props} />);
    expect(button.disabled).toBe(true);
    queryState.submissionsLoading = false;
    view.rerender(<CourseTaskDetail {...props} />);
    expect(button.disabled).toBe(false);

    const row = within(screen.getByText("Student 0").closest("tr")!);
    const input = row.getByRole("spinbutton", { name: "studentGrade" });
    fireEvent.change(input, { target: { value: "101" } });
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(row.queryByRole("alert")).toBeNull();
    expect(row.queryByRole("button", { name: "discardLocal" })).toBeNull();
    fireEvent.click(button);
    expect(publishAllMutation).not.toHaveBeenCalled();
    expect(gradeMutation).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: "" } });
    expect(input.getAttribute("aria-invalid")).toBe("false");
    const hiddenKey =
      "flexidual:task-grade:teacher-test:task-id:student-unloaded";
    const hidden = renderHook(() =>
      useTaskGradeDraft("task-id", "student-unloaded"),
    );
    if (blockedStorage)
      vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw new DOMException("Storage full", "QuotaExceededError");
      });
    act(() =>
      hidden.result.current.setDraft({
        points: "90",
        comment: "",
        version: 1,
        submissionRevision: 0,
        operationId: "unloaded",
      }),
    );
    if (blockedStorage) expect(sessionStorage.getItem(hiddenKey)).toBeNull();
    hidden.unmount();
    fireEvent.click(button);
    expect(publishAllMutation).not.toHaveBeenCalled();
    const recovered = renderHook(() =>
      useTaskGradeDraft("task-id", "student-unloaded"),
    );
    act(() => recovered.result.current.setDraft(undefined));
    recovered.unmount();
    const continuation = { cursor: "next", before: 1 };
    publishAllMutation
      .mockResolvedValueOnce({ published: 50, skipped: 0, continuation })
      .mockResolvedValueOnce({ published: 1, skipped: 0, continuation: null });
    fireEvent.click(button);
    await waitFor(() => expect(publishAllMutation).toHaveBeenCalledTimes(2));
    const { operationId } = publishAllMutation.mock.calls[0][0];
    expect(publishAllMutation).toHaveBeenLastCalledWith({
      taskId: "task-id",
      operationId,
      continuation,
    });
  },
);

test("shows relevant empty assignment fields without an empty instructions block", () => {
  render(
    <CourseTaskDetail
      classId={"class-id" as Id<"classes">}
      taskId={"task-id" as Id<"courseTasks">}
      timeZone="UTC"
      onEdit={vi.fn()}
      onDelete={vi.fn()}
    />,
  );

  expect(screen.queryByText("noDescription")).toBeNull();
  expect(screen.queryByRole("heading", { name: "instructions" })).toBeNull();
  expect(screen.getByText("availableFrom")).toBeTruthy();
  expect(screen.getByText("800")).toBeTruthy();
  expect(screen.queryByText("publishedOn")).toBeNull();
  expect(screen.queryByText("lastUpdated")).toBeNull();
  expect(screen.getByText("noDeadline")).toBeTruthy();
  expect(screen.getByText("noDeadlineHint")).toBeTruthy();
  expect(screen.getByText("noMaterials")).toBeTruthy();
  expect(screen.getByText("visibleStatus")).toBeTruthy();
  expect(screen.queryByText("lateSubmissionsLabel")).toBeNull();
  expect(screen.queryByRole("button", { name: "closeTask" })).toBeNull();
});

test("explains that students are assigned when a scheduled task becomes visible", () => {
  detailState.task = {
    ...detailState.task,
    releasedAt: undefined,
    availableAt: 2_000,
  };
  render(
    <CourseTaskDetail
      classId={"class-id" as Id<"classes">}
      taskId={"task-id" as Id<"courseTasks">}
      timeZone="UTC"
      onEdit={vi.fn()}
      onDelete={vi.fn()}
    />,
  );
  expect(screen.getByText("scheduledStatus")).toBeTruthy();
  expect(screen.getByText("studentsAssignedAtStart")).toBeTruthy();
  expect(screen.queryByText("noStudents")).toBeNull();
});

test("does not show a task from another course through a task link", () => {
  detailState.task = { ...detailState.task, classId: "another-class" };
  render(
    <CourseTaskDetail
      classId={"class-id" as Id<"classes">}
      taskId={"task-id" as Id<"courseTasks">}
      timeZone="UTC"
      onEdit={vi.fn()}
      onDelete={vi.fn()}
    />,
  );

  expect(screen.getByText("notFound")).toBeTruthy();
  expect(screen.queryByText("Assignment")).toBeNull();
  expect(screen.queryByRole("button", { name: "editTask" })).toBeNull();
});

test("shows dates, late policy, close time, and materials when present", () => {
  detailState.task = {
    ...detailState.task,
    description: "Write a poem",
    releasedAt: 1_000,
    availableAt: 2_000,
    dueAt: 3_000,
    manuallyClosedAt: 4_000,
    allowLateSubmissions: true,
  };
  detailState.materials = [{ name: "guide.pdf" }];
  detailState.status = {
    ...detailState.status,
    submissionsOpen: false,
    canReopen: true,
  };

  render(
    <CourseTaskDetail
      classId={"class-id" as Id<"classes">}
      taskId={"task-id" as Id<"courseTasks">}
      timeZone="UTC"
      onEdit={vi.fn()}
      onDelete={vi.fn()}
    />,
  );

  expect(screen.getByText("Write a poem")).toBeTruthy();
  expect(screen.getByText("availableFrom")).toBeTruthy();
  expect(screen.getByText("1000")).toBeTruthy();
  expect(screen.getByText("deadlineLabel")).toBeTruthy();
  expect(
    screen.getByText("lateSubmissionsLabel:", { exact: false }),
  ).toBeTruthy();
  expect(screen.getByText("lateSubmissionsAllowed")).toBeTruthy();
  expect(
    screen.getByText("attachments:1").parentElement?.getAttribute("data-plain"),
  ).toBe("true");
  expect(screen.getByText("closedAtLabel")).toBeTruthy();
  expect(screen.getByText("4000")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "reopenTask" })).toBeNull();
});

test("uses the shared table for all loaded submissions and keeps review available", () => {
  render(
    <CourseTaskDetail
      classId={"class-id" as Id<"classes">}
      taskId={"task-id" as Id<"courseTasks">}
      timeZone="UTC"
      onEdit={vi.fn()}
      onDelete={vi.fn()}
    />,
  );

  const headers = screen
    .getAllByRole("columnheader")
    .map((cell) => cell.textContent);
  expect(headers).toEqual(["student", "status", "submittedAt", "actions"]);
  expect(screen.getByText("Student 29")).toBeTruthy();
  expect(screen.getAllByText("pending")).toHaveLength(28);
  expect(screen.getByText("delivered")).toBeTruthy();
  expect(screen.getByText("late")).toBeTruthy();
  expect(screen.queryByText("table.pageInfo")).toBeNull();

  const reviewButtons = screen.getAllByRole("button", { name: "review" });
  expect(reviewButtons[0].hasAttribute("disabled")).toBe(true);
  expect(reviewButtons[1].hasAttribute("disabled")).toBe(false);
  fireEvent.click(reviewButtons[1]);
  const review = screen.getByRole("dialog");
  expect(review.className).toContain("slide-in-from-right");
  expect(within(review).getByText("submissionFiles")).toBeTruthy();
  expect(within(review).getByText("Trabajo_de_Grado.pdf")).toBeTruthy();
  expect(within(review).queryByText("feedbackNotSent")).toBeNull();
  expect(
    within(review)
      .getByText("attachments:1")
      .parentElement?.getAttribute("data-plain"),
  ).toBe("true");
  expect(
    within(review)
      .getByRole("button", { name: "sendFeedback" })
      .hasAttribute("disabled"),
  ).toBe(true);
});

test("keeps the assignment and open review visible while minute status refreshes", () => {
  const props = {
    classId: "class-id" as Id<"classes">,
    taskId: "task-id" as Id<"courseTasks">,
    timeZone: "UTC",
    onEdit: vi.fn(),
    onDelete: vi.fn(),
  };
  const { rerender } = render(<CourseTaskDetail {...props} />);

  fireEvent.click(screen.getAllByRole("button", { name: "review" })[1]);
  expect(screen.getByRole("dialog")).toBeTruthy();

  queryState.now = 2_000;
  queryState.statusLoading = true;
  rerender(<CourseTaskDetail {...props} />);

  expect(screen.getByText("Assignment")).toBeTruthy();
  expect(screen.getByText("visibleStatus")).toBeTruthy();
  expect(screen.getByRole("dialog")).toBeTruthy();

  queryState.statusLoading = false;
  detailState.status = { ...detailState.status, submissionsOpen: false };
  rerender(<CourseTaskDetail {...props} />);

  expect(screen.getByText("closedStatus")).toBeTruthy();
  expect(screen.getByRole("dialog")).toBeTruthy();
});

test("opens the review from the bottom on mobile", () => {
  mobileState.isMobile = true;
  render(
    <CourseTaskDetail
      classId={"class-id" as Id<"classes">}
      taskId={"task-id" as Id<"courseTasks">}
      timeZone="UTC"
      onEdit={vi.fn()}
      onDelete={vi.fn()}
    />,
  );

  fireEvent.click(screen.getAllByRole("button", { name: "review" })[1]);
  const review = screen.getByRole("dialog");
  expect(review.className).toContain("slide-in-from-bottom");
  expect(review.className).toContain("h-[90dvh]");
});

test("shows a sent comment and enables updating it only after a change", () => {
  detailState.reviewSubmission.feedback = {
    text: "Bien hecho",
    updatedAt: 1_500,
  };
  render(
    <CourseTaskDetail
      classId={"class-id" as Id<"classes">}
      taskId={"task-id" as Id<"courseTasks">}
      timeZone="UTC"
      onEdit={vi.fn()}
      onDelete={vi.fn()}
    />,
  );

  fireEvent.click(screen.getAllByRole("button", { name: "review" })[1]);
  const review = screen.getByRole("dialog");
  expect(within(review).getByText("feedbackSentAt")).toBeTruthy();
  const update = within(review).getByRole("button", { name: "updateFeedback" });
  expect(update.hasAttribute("disabled")).toBe(true);

  fireEvent.change(within(review).getByLabelText("feedback"), {
    target: { value: "Excelente trabajo" },
  });
  expect(within(review).getByText("feedbackUnsaved")).toBeTruthy();
  expect(update.hasAttribute("disabled")).toBe(false);
  fireEvent.click(update);
  expect(feedbackMutation).toHaveBeenCalledWith({
    taskId: "task-id",
    studentId: "student-1",
    text: "Excelente trabajo",
    expectedRevision: 1,
  });
});

test("labels clearing an existing comment as removal", () => {
  detailState.reviewSubmission.feedback = {
    text: "Bien hecho",
    updatedAt: 1_500,
  };
  render(
    <CourseTaskDetail
      classId={"class-id" as Id<"classes">}
      taskId={"task-id" as Id<"courseTasks">}
      timeZone="UTC"
      onEdit={vi.fn()}
      onDelete={vi.fn()}
    />,
  );

  fireEvent.click(screen.getAllByRole("button", { name: "review" })[1]);
  const review = screen.getByRole("dialog");
  fireEvent.change(within(review).getByLabelText("feedback"), {
    target: { value: "" },
  });
  fireEvent.click(
    within(review).getByRole("button", { name: "removeFeedback" }),
  );
  expect(feedbackMutation).toHaveBeenCalledWith({
    taskId: "task-id",
    studentId: "student-1",
    text: null,
    expectedRevision: 1,
  });
});

test("opens replacement in a dialog and leaves the current submission visible", () => {
  detailState.status = {
    canManage: false,
    canSubmit: true,
    submissionsOpen: true,
    canReopen: false,
  };
  detailState.reviewSubmission.feedback = {
    text: "Te faltó el punto 1",
    updatedAt: 1_500,
  };

  render(
    <CourseTaskDetail
      classId={"class-id" as Id<"classes">}
      taskId={"task-id" as Id<"courseTasks">}
      timeZone="UTC"
      onEdit={vi.fn()}
      onDelete={vi.fn()}
    />,
  );

  const submission = screen
    .getByRole("heading", { name: "yourSubmission" })
    .closest("section")!;
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(within(submission).queryByText("replacementFiles")).toBeNull();
  expect(within(submission).getByText("Trabajo_de_Grado.pdf")).toBeTruthy();
  expect(
    within(submission)
      .getByText("attachments:1")
      .parentElement?.getAttribute("data-compact"),
  ).toBe("true");
  expect(
    within(submission)
      .getByText("attachments:1")
      .parentElement?.getAttribute("data-plain"),
  ).toBe("true");
  expect(within(submission).getByText("teacherFeedback")).toBeTruthy();
  expect(within(submission).getByText("Te faltó el punto 1")).toBeTruthy();

  fireEvent.click(
    within(submission).getByRole("button", { name: "editSubmission" }),
  );
  const dialog = screen.getByRole("dialog");
  const picker = within(dialog).getByRole("button", {
    name: "select file",
  });
  const warning = within(dialog).getByText("replacementWarning");
  const replace = within(dialog).getByRole("button", { name: "resubmit" });

  expect(within(dialog).getByText("replacementFiles")).toBeTruthy();
  expect(warning.closest('[class*="bg-warning/10"]')).not.toBeNull();
  expect(
    picker.compareDocumentPosition(warning) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(
    warning.compareDocumentPosition(replace) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(replace.hasAttribute("disabled")).toBe(true);
  fireEvent.click(picker);
  expect(replace.hasAttribute("disabled")).toBe(false);
  fireEvent.click(within(dialog).getByRole("button", { name: "cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(within(submission).getByText("Trabajo_de_Grado.pdf")).toBeTruthy();

  fireEvent.click(
    within(submission).getByRole("button", { name: "editSubmission" }),
  );
  expect(
    within(screen.getByRole("dialog"))
      .getByRole("button", { name: "resubmit" })
      .hasAttribute("disabled"),
  ).toBe(true);
});

test("keeps the replacement dialog open during upload and closes after saving", async () => {
  detailState.status = {
    canManage: false,
    canSubmit: true,
    submissionsOpen: true,
    canReopen: false,
  };
  let finishUpload: ((ids: string[]) => void) | undefined;
  uploadFiles.mockImplementationOnce(
    () =>
      new Promise<string[]>((resolve) => {
        finishUpload = resolve;
      }),
  );

  render(
    <CourseTaskDetail
      classId={"class-id" as Id<"classes">}
      taskId={"task-id" as Id<"courseTasks">}
      timeZone="UTC"
      onEdit={vi.fn()}
      onDelete={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "editSubmission" }));
  const dialog = screen.getByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "select file" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "resubmit" }));

  expect(
    within(dialog)
      .getByRole("button", { name: "cancel" })
      .hasAttribute("disabled"),
  ).toBe(true);
  expect(within(dialog).queryByRole("button", { name: "Close" })).toBeNull();
  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(screen.getByRole("dialog")).toBeTruthy();

  expect(finishUpload).toBeDefined();
  finishUpload!(["file-2"]);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("shows only the saved submission when replacements are closed", () => {
  detailState.status = {
    canManage: false,
    canSubmit: false,
    submissionsOpen: false,
    canReopen: false,
  };

  render(
    <CourseTaskDetail
      classId={"class-id" as Id<"classes">}
      taskId={"task-id" as Id<"courseTasks">}
      timeZone="UTC"
      onEdit={vi.fn()}
      onDelete={vi.fn()}
    />,
  );

  expect(screen.getByText("Trabajo_de_Grado.pdf")).toBeTruthy();
  expect(screen.getByText("submissionClosed")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "editSubmission" })).toBeNull();
  expect(screen.queryByRole("button", { name: "select file" })).toBeNull();
});

test("shows the failed student file by name and keeps it available to retry", async () => {
  detailState.status = {
    canManage: false,
    canSubmit: true,
    submissionsOpen: true,
    canReopen: false,
  };
  detailState.reviewSubmission = {
    submittedAt: undefined,
    submittedLate: false,
    submissionRevision: 1,
    files: [],
    feedback: undefined,
  };
  const { TaskFileUploadError } = await import(
    "@/components/teaching/classes/course-task-attachments"
  );
  uploadFiles.mockRejectedValueOnce(
    new TaskFileUploadError("answer.pdf", "NETWORK_ERROR"),
  );

  render(
    <CourseTaskDetail
      classId={"class-id" as Id<"classes">}
      taskId={"task-id" as Id<"courseTasks">}
      timeZone="UTC"
      onEdit={vi.fn()}
      onDelete={vi.fn()}
    />,
  );
  expect(screen.getByText("filesToSubmit")).toBeTruthy();
  expect(screen.queryByText("replacementWarning")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "select file" }));
  fireEvent.click(screen.getByRole("button", { name: "submit" }));

  expect(await screen.findByRole("alert")).toHaveProperty(
    "textContent",
    "fileUploadFailed:answer.pdf:NETWORK_ERROR",
  );
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "submit" }).hasAttribute("disabled"),
    ).toBe(false),
  );
  expect(uploadFiles).toHaveBeenCalledWith(
    [expect.objectContaining({ name: "answer.pdf" })],
    "task-id",
    "submission",
    expect.any(Function),
    expect.any(Function),
    expect.any(Function),
  );
});

test("a feedback draft keeps its starting revision and cannot be applied after student resubmission", () => {
  const props = {
    classId: "class-id" as Id<"classes">,
    taskId: "task-id" as Id<"courseTasks">,
    timeZone: "UTC",
    onEdit: vi.fn(),
    onDelete: vi.fn(),
  };
  const view = render(<CourseTaskDetail {...props} />);
  fireEvent.click(screen.getAllByRole("button", { name: "review" })[1]);
  fireEvent.change(screen.getByLabelText("feedback"), {
    target: { value: "Draft for old submission" },
  });
  detailState.reviewSubmission = {
    ...detailState.reviewSubmission,
    submissionRevision: 2,
  };
  view.rerender(<CourseTaskDetail {...props} />);
  expect(screen.getByText("pdfCorrection.submissionChanged")).toBeTruthy();
  expect((screen.getByLabelText("feedback") as HTMLTextAreaElement).value).toBe(
    "Draft for old submission",
  );
  expect(
    screen
      .getByRole("button", { name: "sendFeedback" })
      .hasAttribute("disabled"),
  ).toBe(true);
});

test("a submission link opens the requested student even outside the loaded table page", () => {
  window.history.replaceState(
    null,
    "",
    "/campus/classes/class-id?task=task-id&student=outside-page",
  );
  render(
    <CourseTaskDetail
      classId={"class-id" as Id<"classes">}
      taskId={"task-id" as Id<"courseTasks">}
      timeZone="UTC"
      onEdit={vi.fn()}
      onDelete={vi.fn()}
    />,
  );
  const review = screen.getByRole("dialog");
  expect(
    within(review).getByRole("heading", { name: "Linked student" }),
  ).toBeTruthy();
  expect(within(review).getByText("Trabajo_de_Grado.pdf")).toBeTruthy();
  fireEvent.click(within(review).getByRole("button", { name: "Close" }));
  expect(new URL(window.location.href).searchParams.has("student")).toBe(false);
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a student link for another assignment does not open a review", () => {
  window.history.replaceState(
    null,
    "",
    "/campus/classes/class-id?task=another-task&student=outside-page",
  );
  render(
    <CourseTaskDetail
      classId={"class-id" as Id<"classes">}
      taskId={"task-id" as Id<"courseTasks">}
      timeZone="UTC"
      onEdit={vi.fn()}
      onDelete={vi.fn()}
    />,
  );
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("changing the linked student resets the review on the same mounted task", () => {
  const props = {
    classId: "class-id" as Id<"classes">,
    taskId: "task-id" as Id<"courseTasks">,
    timeZone: "UTC",
    onEdit: vi.fn(),
    onDelete: vi.fn(),
  };
  window.history.replaceState(
    null,
    "",
    "/campus/classes/class-id?task=task-id&student=student-1",
  );
  const view = render(<CourseTaskDetail {...props} />);
  expect(
    within(screen.getByRole("dialog")).getByRole("heading", {
      name: "Student 1",
    }),
  ).toBeTruthy();
  window.history.replaceState(
    null,
    "",
    "/campus/classes/class-id?task=task-id&student=student-2",
  );
  view.rerender(<CourseTaskDetail {...props} />);
  expect(
    within(screen.getByRole("dialog")).getByRole("heading", {
      name: "Student 2",
    }),
  ).toBeTruthy();
  window.history.replaceState(
    null,
    "",
    "/campus/classes/class-id?task=task-id",
  );
  view.rerender(<CourseTaskDetail {...props} />);
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("an unsent comment survives opening the PDF and returning to the same submission", async () => {
  const props = {
    classId: "class-id" as Id<"classes">,
    taskId: "task-id" as Id<"courseTasks">,
    timeZone: "UTC",
    onEdit: vi.fn(),
    onDelete: vi.fn(),
  };
  const first = render(<CourseTaskDetail {...props} />);
  fireEvent.click(screen.getAllByRole("button", { name: "review" })[1]);
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "Comentario todavía sin enviar" },
  });
  first.unmount();
  const second = render(<CourseTaskDetail {...props} />);
  await waitFor(() =>
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe(
      "Comentario todavía sin enviar",
    ),
  );
  expect(feedbackMutation).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "sendFeedback" }));
  await waitFor(() =>
    expect(feedbackMutation).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "Comentario todavía sin enviar",
        expectedRevision: 1,
      }),
    ),
  );
  await waitFor(() =>
    expect(
      window.sessionStorage.getItem(
        "flexidual:task-feedback:teacher-test:task-id:student-1",
      ),
    ).toBeNull(),
  );
  second.unmount();
});

test("a restored comment remains tied to the submission it was drafted for", async () => {
  window.history.replaceState(
    null,
    "",
    "/campus/classes/class-id?task=task-id&student=student-1",
  );
  window.sessionStorage.setItem(
    "flexidual:task-feedback:teacher-test:task-id:student-1",
    JSON.stringify({ text: "Borrador de la primera entrega", revision: 1 }),
  );
  detailState.reviewSubmission.submissionRevision = 2;
  render(
    <CourseTaskDetail
      classId={"class-id" as Id<"classes">}
      taskId={"task-id" as Id<"courseTasks">}
      timeZone="UTC"
      onEdit={vi.fn()}
      onDelete={vi.fn()}
    />,
  );
  await waitFor(() =>
    expect(screen.getByText("pdfCorrection.submissionChanged")).toBeTruthy(),
  );
  expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe(
    "Borrador de la primera entrega",
  );
  expect(
    screen
      .getByRole("button", { name: "sendFeedback" })
      .hasAttribute("disabled"),
  ).toBe(true);
});

test.each([true, false])(
  "shows previous corrected files separately, read only, with manager=%s",
  (canManage) => {
    detailState.status.canManage = canManage;
    detailState.reviewSubmission.previousCorrection = {
      revision: 1,
      submittedAt: 1_000,
      files: [{ id: "previous-file", name: "Anterior_corregido.pdf" }],
    };
    render(
      <CourseTaskDetail
        classId={"class-id" as Id<"classes">}
        taskId={"task-id" as Id<"courseTasks">}
        timeZone="UTC"
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />,
    );
    if (canManage)
      fireEvent.click(screen.getAllByRole("button", { name: "review" })[1]);
    const toggle = screen.getByRole("button", { name: /^title/ });
    const section = toggle.closest("section")!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(within(section).queryByText("source")).toBeNull();
    expect(within(section).queryByText("files")).toBeNull();
    expect(within(section).queryByText("Anterior_corregido.pdf")).toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(within(section).queryByText("source")).toBeNull();
    expect(within(section).queryByText("readOnly")).toBeNull();
    expect(within(section).queryByText("description")).toBeNull();
    expect(within(section).getByText("submittedAt")).toBeTruthy();
    expect(within(section).getByText("Anterior_corregido.pdf")).toBeTruthy();
    expect(section.querySelector('[data-edit-pdfs="false"]')).toBeTruthy();
    expect(
      section.querySelector(`[data-compact="${!canManage}"]`),
    ).toBeTruthy();
    expect(within(section).queryByText("Trabajo_de_Grado.pdf")).toBeNull();
    expect(screen.getByText("Trabajo_de_Grado.pdf")).toBeTruthy();
  },
);

test.each([
  [false, false, undefined],
  [false, true, undefined],
  [true, false, "replacementCorrectionWarning"],
  [true, true, "replacementCorrectionWarningWithPrevious"],
])(
  "replacement notice matches corrected PDFs=%s and previous correction=%s",
  (corrected, archived, expected) => {
    detailState.status.canManage = false;
    detailState.status.canSubmit = true;
    detailState.reviewSubmission.files[0].contentType = "application/pdf";
    if (corrected) detailState.reviewSubmission.files[0].correctedAt = 1_000;
    if (archived)
      detailState.reviewSubmission.previousCorrection = {
        revision: 1,
        submittedAt: 500,
        files: [{ id: "old", name: "old.pdf" }],
      };
    render(
      <CourseTaskDetail
        classId={"class-id" as Id<"classes">}
        taskId={"task-id" as Id<"courseTasks">}
        timeZone="UTC"
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "editSubmission" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("replacementWarning")).toBeTruthy();
    for (const key of [
      "replacementCorrectionWarning",
      "replacementCorrectionWarningWithPrevious",
    ]) {
      expect(Boolean(within(dialog).queryByText(key))).toBe(key === expected);
    }
  },
);

test.each([true, false])(
  "supporting files remain visible with manager=%s after material updates",
  (canManage) => {
    detailState.status.canManage = canManage;
    detailState.materials = Array.from({ length: 20 }, (_, at) => ({
      name: `guide-${at}.pdf`,
    }));
    const props = {
      classId: "class-id" as Id<"classes">,
      taskId: "task-id" as Id<"courseTasks">,
      timeZone: "UTC",
      onEdit: vi.fn(),
      onDelete: vi.fn(),
    };
    const view = render(<CourseTaskDetail {...props} />);
    expect(screen.getByText("guide-19.pdf")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^materials/ })).toBeNull();
    if (!canManage)
      expect(screen.getByText("Trabajo_de_Grado.pdf")).toBeTruthy();
    detailState.materials = [
      ...detailState.materials,
      { name: "new-guide.pdf" },
    ];
    view.rerender(<CourseTaskDetail {...props} />);
    expect(screen.getByText("new-guide.pdf")).toBeTruthy();
  },
);

test("a published cut shows one hint only when submissions have corrections", () => {
  queryState.cutPublished = true;
  detailState.task.grading = { maxPoints: 20, scaleMax: 100, decimalPlaces: 2 };
  const detail = () => (
    <CourseTaskDetail
      classId={"class-id" as Id<"classes">}
      taskId={"task-id" as Id<"courseTasks">}
      timeZone="UTC"
      onEdit={vi.fn()}
      onDelete={vi.fn()}
    />
  );
  const view = render(detail());
  expect(screen.queryByRole("button", { name: "publishAll" })).toBeNull();
  expect(screen.queryByText("cutUpdateHint")).toBeNull();
  queryState.hasCorrection = true;
  view.rerender(detail());
  expect(screen.getByText("cutUpdateHint")).toBeTruthy();
});

test("quiz rows show the latest correction and distinguish scheduled from published grades", () => {
  detailState.task = {
    ...detailState.task,
    kind: "quiz",
    quiz: { durationMinutes: 10 },
    grading: { maxPoints: 20, scaleMax: 100, decimalPlaces: 2 },
  };
  const detail = () => (
    <CourseTaskDetail
      classId={"class-id" as Id<"classes">}
      taskId={"task-id" as Id<"courseTasks">}
      timeZone="UTC"
      onEdit={vi.fn()}
      onDelete={vi.fn()}
    />
  );
  queryState.prepared = true;
  const view = render(detail());
  const row = () => within(screen.getByText("Student 1").closest("tr")!);
  expect(row().getByText("50 / 100")).toBeTruthy();
  expect(row().getByText("gradeScheduled")).toBeTruthy();
  queryState.prepared = false;
  queryState.cutPublished = true;
  queryState.hasCorrection = true;
  view.rerender(detail());
  expect(row().getByText("60 / 100")).toBeTruthy();
  expect(row().getByText("privateDraft")).toBeTruthy();
  expect(row().getByText("gradePublished · 50")).toBeTruthy();
  expect(row().queryByText("gradeScheduled")).toBeNull();
});

test("quiz bulk publication guards pending reviews in portals", async () => {
  detailState.task = {
    ...detailState.task,
    kind: "quiz",
    quiz: { durationMinutes: 10 },
    grading: { maxPoints: 2, scaleMax: 100, decimalPlaces: 2 },
  };
  queryState.hasPublishableDrafts = true;
  render(
    <CourseTaskDetail
      classId={"class-id" as Id<"classes">}
      taskId={"task-id" as Id<"courseTasks">}
      timeZone="UTC"
      onEdit={vi.fn()}
      onDelete={vi.fn()}
    />,
  );
  const button = screen.getByRole("button", { name: "publishAll" });
  const portal = document.createElement("form");
  portal.setAttribute("data-pending-quiz-review", "task-id");
  document.body.appendChild(portal);
  try {
    fireEvent.click(button);
    expect(publishAllMutation).not.toHaveBeenCalled();
    portal.setAttribute("data-pending-quiz-review", "another-task");
    publishAllMutation.mockResolvedValueOnce({
      published: 1,
      skipped: 0,
      continuation: null,
    });
    fireEvent.click(button);
    await waitFor(() => expect(publishAllMutation).toHaveBeenCalledTimes(1));
  } finally {
    portal.remove();
  }
});
