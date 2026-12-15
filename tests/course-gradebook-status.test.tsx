import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { NextIntlClientProvider } from "next-intl";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import messages from "@/messages/en.json";
import {
  CourseGradebookStatus,
  CourseGradebookCutStatus,
} from "@/components/teaching/classes/course-gradebook-status";
const mock = vi.hoisted(() => ({
  retry: vi.fn(),
  view: vi.fn(),
  review: vi.fn(),
}));
vi.mock("convex/react", () => ({ useMutation: () => mock.retry }));
type Overview = FunctionReturnType<
  typeof api.courseGradebookPublications.getOverview
>;
const base: Overview = {
  cuts: [],
  publishedCuts: 1,
  totalCuts: 3,
  publishedAt: null,
  hasUnpublishedChanges: false,
  final: null,
  finalPublished: null,
};
const summary = {
  id: "final" as Id<"courseGradebookFinals">,
  status: "published" as const,
  publishedAt: 1,
  processedStudents: 31,
  failure: undefined,
  blockedGroupId: undefined,
  blockedStudentId: undefined,
};
function view(overview: Overview, groups = [{ id: "first", name: "First" }]) {
  return render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <CourseGradebookStatus
        classId={"course" as Id<"classes">}
        overview={overview}
        groups={groups}
        students={[{ _id: "ana" as Id<"users">, fullName: "Ana" }]}
        onFinal={mock.view}
        onReviewGroup={mock.review}
      />
    </NextIntlClientProvider>,
  );
}
beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);
test("an incomplete period adds no standalone status row or cut counter", () => {
  const rendered = view(base);
  expect(rendered.container.firstChild).toBeNull();
  expect(screen.queryByText("Period · 1 of 3 cuts published")).toBeNull();
  expect(screen.queryByRole("button", { name: "View final grade" })).toBeNull();
});
test("the first consolidation shows progress while the action stays hidden", () => {
  view({
    ...base,
    publishedCuts: 3,
    final: { ...summary, status: "preparing" },
  });
  expect(screen.getByRole("status").textContent).toBe(
    messages.gradebook.workflow.calculatingFinal,
  );
  expect(screen.queryByRole("button", { name: "View final grade" })).toBeNull();
});
test("a whole-period publication is available before the first consolidation finishes", () => {
  view(
    {
      ...base,
      totalCuts: 1,
      publishedAt: 1,
      final: { ...summary, status: "preparing" },
    },
    [],
  );
  fireEvent.click(screen.getByRole("button", { name: "View final grade" }));
  expect(mock.view).toHaveBeenCalledOnce();
});

test("the previous official final stays accessible while its correction is being calculated", () => {
  view({
    ...base,
    publishedCuts: 3,
    final: { ...summary, status: "preparing" },
    finalPublished: summary,
  });
  expect(screen.getByRole("status").textContent).toBe(
    messages.gradebook.workflow.updatingFinal,
  );
  fireEvent.click(screen.getByRole("button", { name: "View final grade" }));
  expect(mock.view).toHaveBeenCalledOnce();
});
test.each([
  [
    null,
    false,
    messages.gradebook.workflow.unpublished,
    "text-muted-foreground",
  ],
  [1, false, messages.gradebook.workflow.published, "text-success"],
  [1, true, messages.gradebook.workflow.changed, "text-primary"],
])(
  "cut statuses distinguish publication and unpublished changes (%s, %s)",
  (publishedAt, hasUnpublishedChanges, label, color) => {
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <CourseGradebookCutStatus
          state={{ publishedAt, hasUnpublishedChanges }}
        />
      </NextIntlClientProvider>,
    );
    const status = screen.getByText(label);
    expect(status.classList.contains(color)).toBe(true);
    expect(status.classList.contains("text-xs")).toBe(true);
    expect(status.classList.contains("border")).toBe(false);
    expect(screen.queryByText(/Published Jan/)).toBeNull();
  },
);
test("a failed consolidation offers an authorized retry rather than asking to republish a cut", async () => {
  view({
    ...base,
    final: {
      ...summary,
      status: "failed",
      failure: "GRADEBOOK_PUBLICATION_FAILED",
    },
    finalPublished: summary,
  });
  fireEvent.click(screen.getByRole("button", { name: "Retry calculation" }));
  await waitFor(() =>
    expect(mock.retry).toHaveBeenCalledWith({
      classId: "course",
      expectedFinalId: "final",
    }),
  );
  expect(screen.getByRole("button", { name: "View final grade" })).toBeTruthy();
});
test("a whole-period error has no redundant review action", () => {
  view(
    {
      ...base,
      final: {
        ...summary,
        status: "failed",
        failure: "GRADEBOOK_PUBLICATION_CHANGED",
      },
    },
    [],
  );
  expect(screen.getByRole("alert").textContent).toBe(
    messages.gradebook.workflow.finalChanged,
  );
  expect(screen.queryByRole("button")).toBeNull();
});
test("a missing historic student total leads to the affected cut instead of a blind retry", () => {
  view({
    ...base,
    final: {
      ...summary,
      status: "blocked",
      failure: "GRADEBOOK_FINAL_MISSING_STUDENT",
      blockedGroupId: "first",
      blockedStudentId: "ana" as Id<"users">,
    },
  });
  expect(screen.getByText("Ana has no official grade in First.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Review affected cut" }));
  expect(mock.review).toHaveBeenCalledWith("first");
  expect(
    screen.queryByRole("button", { name: "Retry calculation" }),
  ).toBeNull();
});
