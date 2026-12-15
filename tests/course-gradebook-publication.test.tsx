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
  group: vi.fn(),
}));
vi.mock("convex/react", () => ({
  useQuery: () => mock.state,
  useMutation: (ref: Parameters<typeof getFunctionName>[0]) =>
    getFunctionName(ref).endsWith(":prepare")
      ? mock.prepare
      : getFunctionName(ref).endsWith(":publish")
        ? mock.publish
        : mock.cancel,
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
function element(
  onClose = vi.fn(),
  canPublish = () => true,
  groupId: string | null = "first",
) {
  return (
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <CourseGradebookPublication
        classId={classId}
        groupId={groupId}
        groupName="First"
        onClose={onClose}
        canPublish={canPublish}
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
  mock.prepare.mockResolvedValue(publication._id);
  mock.publish.mockResolvedValue("published");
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
      /Publish First for all 30 students, including their activity grades/,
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
test.each([false, true])(
  "whole-period publication uses the final grade action (correction=%s)",
  async (correction) => {
    const current = {
      ...publication,
      groupId: null,
      context: { ...publication.context, groupName: null },
    };
    const final = correction
      ? {
          id: "final" as Id<"courseGradebookFinals">,
          status: "published" as const,
          processedStudents: 30,
          publishedAt: 1,
        }
      : null;
    mock.state = {
      latest: current,
      active: current,
      reviewValid: true,
      published: correction
        ? { ...current, status: "published", publishedAt: 1 }
        : null,
      final,
    };
    render(element(undefined, undefined, null));
    const name = correction ? "Update final grade" : "Publish final grade";
    expect(screen.getByRole("heading", { name })).toBeTruthy();
    expect(screen.queryByText(/cut|also be updated/i)).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name })[0]);
    await waitFor(() =>
      expect(mock.publish).toHaveBeenCalledWith({
        publicationId: publication._id,
        expectedFinalId: final?.id ?? null,
      }),
    );
  },
);

test("a cut that becomes blocked shows a concise status without the old matrix", async () => {
  mock.state = {
    latest: { ...publication, status: "blocked", blockedStudents: 1 },
    active: null,
    published: null,
    final: null,
    reviewValid: false,
  };
  render(element());
  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.queryByRole("button", { name: "Publish cut" })).toBeNull();
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toContain(
      "1 student requires attention",
    ),
  );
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

test("resuming a ready cut checks local edits before publishing", () => {
  ready();
  const close = vi.fn();
  render(element(close, () => false));
  fireEvent.click(screen.getAllByRole("button", { name: "Publish cut" })[0]);
  expect(mock.publish).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
});
