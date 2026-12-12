import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { NextIntlClientProvider } from "next-intl";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import messages from "@/messages/en.json";
import { CourseStudentGradebook } from "@/components/teaching/classes/course-student-gradebook";
const mock = vi.hoisted(() => ({
  data: undefined as
    | FunctionReturnType<typeof api.courseGradebookPublications.getMyGrades>
    | undefined,
}));
vi.mock("convex/react", () => ({ useQuery: () => mock.data }));
afterEach(cleanup);
function view() {
  return render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <CourseStudentGradebook classId={"course" as Id<"classes">} />
    </NextIntlClientProvider>,
  );
}
test("unpublished grades have no fabricated total or editable fields", () => {
  mock.data = { groups: [], groupId: null, final: null, publication: null };
  view();
  expect(
    screen.getByText(messages.gradebook.student.notPublished),
  ).toBeTruthy();
  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.queryByRole("spinbutton")).toBeNull();
});
test("students read the official total, zero grades and comments", () => {
  const activityId = "activity" as Id<"courseGradebookColumns">;
  mock.data = {
    groups: [],
    groupId: null,
    final: null,
    publication: {
      publishedAt: 1,
      revision: 1,
      context: {
        className: "Math",
        groupName: null,
        periodName: "2030",
        policy: { scaleMax: 5, decimalPlaces: 2, defaultMaxPoints: 20 },
        weights: [{ category: "assignment", weightBps: 10000 }],
      },
      activities: [
        {
          id: activityId,
          source: "manual",
          title: "Attendance",
          startAt: 1,
          grading: { maxPoints: 20, scaleMax: 5, decimalPlaces: 2 },
        },
      ],
      cells: [
        {
          activityId,
          assigned: true,
          points: 0,
          version: 1,
          comment: "Keep practicing",
        },
      ],
      total: { grade: 0, percentage: 0, provisional: false },
    },
  };
  view();
  expect(screen.getByText("Attendance")).toBeTruthy();
  expect(screen.getByText("0 / 20")).toBeTruthy();
  expect(screen.getByText("Keep practicing")).toBeTruthy();
  expect(screen.queryByRole("spinbutton")).toBeNull();
});
