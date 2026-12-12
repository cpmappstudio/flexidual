import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { getFunctionName, type FunctionReturnType } from "convex/server";
import { NextIntlClientProvider } from "next-intl";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import messages from "@/messages/en.json";
import { CourseGradebookPublication } from "@/components/teaching/classes/course-gradebook-publication";
type State = FunctionReturnType<
  typeof api.courseGradebookPublications.getState
>;
const mock = vi.hoisted(() => ({
  state: undefined as State | undefined,
  prepare: vi.fn(),
  publish: vi.fn(),
  cancel: vi.fn(),
  review: vi.fn(() => true),
  group: vi.fn(),
  loadMore: vi.fn(),
  results: [] as FunctionReturnType<
    typeof api.courseGradebookPublications.getResults
  >["page"],
}));
vi.mock("convex/react", () => ({
  useQuery: () => mock.state,
  useMutation: (ref: Parameters<typeof getFunctionName>[0]) =>
    getFunctionName(ref).endsWith(":prepare")
      ? mock.prepare
      : getFunctionName(ref).endsWith(":publish")
        ? mock.publish
        : mock.cancel,
  usePaginatedQuery: () => ({
    results: mock.results,
    status: "CanLoadMore",
    loadMore: mock.loadMore,
  }),
}));
const classId = "course" as Id<"classes">;
const publication = {
  _id: "publication" as Id<"courseGradebookPublications">,
  _creationTime: 1,
  classId,
  schoolId: "school" as Id<"schools">,
  groupId: "first",
  operationId: "op",
  createdBy: "teacher" as Id<"users">,
  createdAt: 1,
  status: "ready" as const,
  batch: 1,
  legacyOffset: 0,
  processedStudents: 30,
  blockedStudents: 0,
  revision: 1,
  context: {
    className: "Math",
    periodName: "2030",
    groupName: "First",
    policy: { scaleMax: 5, decimalPlaces: 2, defaultMaxPoints: 20 },
    weights: [{ category: "assignment", weightBps: 10000 }],
  },
  activities: [
    {
      id: "activity" as Id<"courseGradebookColumns">,
      source: "manual" as const,
      title: "Attendance",
      startAt: 1,
      category: "assignment",
      grading: { scaleMax: 5, decimalPlaces: 2, maxPoints: 20 },
    },
  ],
};
function element(onClose = vi.fn()) {
  return (
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <CourseGradebookPublication
        classId={classId}
        groupId="first"
        groupName="First"
        onClose={onClose}
        onReview={mock.review}
        onGroupChange={mock.group}
      />
    </NextIntlClientProvider>
  );
}
function ready() {
  mock.state = {
    latest: publication,
    active: publication,
    published: null,
    final: null,
    reviewValid: true,
  };
}
beforeEach(() => {
  vi.clearAllMocks();
  mock.state = {
    latest: null,
    published: null,
    active: null,
    final: null,
    reviewValid: false,
  };
  mock.results = [];
  mock.prepare.mockResolvedValue(publication._id);
  mock.publish.mockResolvedValue("published");
  mock.review.mockReturnValue(true);
});
afterEach(cleanup);
test("opening automatically checks grades once and never publishes without the final action", async () => {
  const view = render(element());
  await waitFor(() => expect(mock.prepare).toHaveBeenCalledOnce());
  expect(mock.prepare).toHaveBeenCalledWith({
    classId,
    groupId: "first",
    operationId: expect.any(String),
  });
  view.rerender(element());
  expect(mock.prepare).toHaveBeenCalledOnce();
  expect(mock.publish).not.toHaveBeenCalled();
});
test("one explicit action publishes the reviewed cut without opening a second dialog", async () => {
  ready();
  const close = vi.fn();
  render(element(close));
  expect(mock.prepare).not.toHaveBeenCalled();
  expect(mock.publish).not.toHaveBeenCalled();
  expect(
    screen.getByText(
      "Publish First for all 30 students, including their activity grades.",
    ),
  ).toBeTruthy();
  fireEvent.click(screen.getAllByRole("button", { name: "Publish cut" })[0]);
  await waitFor(() =>
    expect(mock.publish).toHaveBeenCalledWith({
      publicationId: publication._id,
      expectedFinalId: null,
    }),
  );
  expect(close).toHaveBeenCalled();
  expect(screen.queryByRole("alertdialog")).toBeNull();
});
test("blocked reviews link directly to the pending student's activity and offer no publication action", async () => {
  mock.state = {
    latest: { ...publication, status: "blocked", blockedStudents: 1 },
    active: null,
    published: null,
    final: null,
    reviewValid: false,
  };
  const cell = {
    activityId: publication.activities[0].id,
    assigned: true,
    points: null,
    version: 0,
    issue: "pending" as const,
  };
  mock.results = [
    {
      _id: "row" as Id<"courseGradebookPublicationResults">,
      _creationTime: 1,
      publicationId: publication._id,
      studentId: "ana" as Id<"users">,
      studentName: "Ana",
      complete: true,
      canPublish: false,
      total: {
        percentage: null,
        grade: null,
        provisional: true,
        reason: "empty",
      },
      cells: [cell],
    },
  ];
  render(element());
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Attendance: Grade pending" }),
    ).toBeTruthy(),
  );
  expect(screen.queryByRole("button", { name: "Publish cut" })).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Attendance: Grade pending" }),
  );
  expect(mock.review).toHaveBeenCalledWith({
    activity: publication.activities[0],
    cell,
    studentId: "ana",
  });
  fireEvent.click(screen.getByRole("button", { name: "Show more students" }));
  expect(mock.loadMore).toHaveBeenCalledWith(25);
});
test("changed data keeps the review open with an actionable error", async () => {
  ready();
  mock.publish.mockResolvedValue("failed");
  const close = vi.fn();
  render(element(close));
  fireEvent.click(screen.getAllByRole("button", { name: "Publish cut" })[0]);
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toContain(
      messages.gradebook.publication.changed,
    ),
  );
  expect(close).not.toHaveBeenCalled();
});
test("a correction makes the final impact explicit and requires reviewing a changed final version", async () => {
  ready();
  const finalId = "final" as Id<"courseGradebookFinals">;
  mock.state = {
    ...mock.state!,
    published: publication,
    final: {
      id: finalId,
      status: "published",
      processedStudents: 30,
      publishedAt: 1,
    },
  };
  const view = render(element());
  expect(
    screen.getByText(/The period’s final grade will also be updated/),
  ).toBeTruthy();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  mock.state = {
    ...mock.state!,
    final: {
      ...mock.state!.final!,
      id: "newer" as Id<"courseGradebookFinals">,
    },
  };
  view.rerender(element());
  expect(
    (
      screen.getAllByRole("button", {
        name: "Update cut and final grade",
      })[0] as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  fireEvent.click(
    screen.getByRole("button", { name: "Review updated impact" }),
  );
  fireEvent.click(
    screen.getAllByRole("button", { name: "Update cut and final grade" })[0],
  );
  await waitFor(() =>
    expect(mock.publish).toHaveBeenCalledWith({
      publicationId: publication._id,
      expectedFinalId: "newer",
    }),
  );
});
test("an unfinished review in another cut offers a way to continue it", () => {
  mock.state = {
    ...mock.state!,
    active: {
      ...publication,
      groupId: "second",
      context: { ...publication.context, groupName: "Second" },
    },
  };
  render(element());
  fireEvent.click(
    screen.getByRole("button", { name: "Continue reviewing Second" }),
  );
  expect(mock.group).toHaveBeenCalledWith("second");
  expect(mock.prepare).not.toHaveBeenCalled();
});
test("an invalid review is refreshed automatically after configuration changes", async () => {
  mock.state = {
    latest: publication,
    active: publication,
    published: null,
    final: null,
    reviewValid: false,
  };
  render(element());
  await waitFor(() =>
    expect(mock.cancel).toHaveBeenCalledWith({
      publicationId: publication._id,
    }),
  );
  await waitFor(() => expect(mock.prepare).toHaveBeenCalledOnce());
  expect(mock.publish).not.toHaveBeenCalled();
});
