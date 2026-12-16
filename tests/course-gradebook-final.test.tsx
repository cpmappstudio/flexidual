import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { NextIntlClientProvider } from "next-intl";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import messages from "@/messages/en.json";
import { CourseGradebookFinal } from "@/components/teaching/classes/course-gradebook-final";
const mock = vi.hoisted(() => ({
  data: undefined as
    | FunctionReturnType<typeof api.courseGradebookFinals.getState>
    | undefined,
  results: [] as FunctionReturnType<
    typeof api.courseGradebookFinals.getResults
  >["page"],
  loadMore: vi.fn(),
}));
vi.mock("convex/react", () => ({
  useQuery: () => mock.data,
  usePaginatedQuery: () => ({
    results: mock.results,
    status: "CanLoadMore",
    loadMore: mock.loadMore,
  }),
}));
afterEach(cleanup);
function view() {
  render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <CourseGradebookFinal
        classId={"course" as Id<"classes">}
        onClose={vi.fn()}
      />
    </NextIntlClientProvider>,
  );
}
test("the teacher sees a pending final without a manual publish action", () => {
  mock.data = { latest: null, published: null };
  view();
  expect(screen.getByText(messages.gradebook.finalStatus.blocked)).toBeTruthy();
  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.queryByRole("button", { name: "Publish grades" })).toBeNull();
});
test("a published whole-period grade needs no consolidation warning", () => {
  mock.data = {
    latest: {
      id: "failed" as Id<"courseGradebookFinals">,
      status: "failed",
      publishedAt: undefined,
      processedStudents: 0,
    },
    published: {
      id: "publication" as Id<"courseGradebookPublications">,
      wholePeriod: true,
      status: "published",
      publishedAt: 1,
      processedStudents: 1,
      scaleMax: 5,
    },
  };
  mock.results = [
    {
      studentId: "ana" as Id<"users">,
      studentName: "Ana",
      total: { grade: 3, percentage: 60 },
    },
  ];
  view();
  expect(screen.getByText("3")).toBeTruthy();
  expect(screen.queryByRole("status")).toBeNull();
});
test("final totals stay visible while a correction is being consolidated and support the full cohort", () => {
  const summary = {
    id: "final" as Id<"courseGradebookFinals">,
    wholePeriod: false,
    status: "published" as const,
    publishedAt: 1,
    processedStudents: 31,
    scaleMax: 5,
  };
  mock.data = {
    latest: { ...summary, status: "preparing" },
    published: summary,
  };
  mock.results = [
    {
      studentId: "ana" as Id<"users">,
      studentName: "Ana",
      total: { grade: 3.38, percentage: 67.5 },
    },
  ];
  view();
  expect(screen.getByText("Ana")).toBeTruthy();
  expect(screen.getByText("3.38")).toBeTruthy();
  expect(
    screen.getByText(messages.gradebook.finalStatus.preparing),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Show more students" }));
  expect(mock.loadMore).toHaveBeenCalledWith(25);
});
