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
import { CourseGradebookStatus } from "@/components/teaching/classes/course-gradebook-status";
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
function view(overview: Overview) {
  return render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <CourseGradebookStatus
        classId={"course" as Id<"classes">}
        overview={overview}
        groups={[{ id: "first", name: "First" }]}
        students={[{ _id: "ana" as Id<"users">, fullName: "Ana" }]}
        onFinal={mock.view}
        onReviewGroup={mock.review}
      />
    </NextIntlClientProvider>,
  );
}
beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);
test("an incomplete period explains progress without an inert final grade button", () => {
  view(base);
  expect(screen.getByText("Period · 1 of 3 cuts published")).toBeTruthy();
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
test("actual pending changes and the official publication date have distinct meanings", () => {
  view({ ...base, publishedAt: 1, hasUnpublishedChanges: true });
  expect(screen.getByText("Unpublished changes")).toBeTruthy();
  expect(screen.getByText(/Published Jan/)).toBeTruthy();
});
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
