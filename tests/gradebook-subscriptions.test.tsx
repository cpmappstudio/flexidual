import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ConvexProvider, ConvexReactClient } from "convex/react";
import { getFunctionName, type FunctionReturnType } from "convex/server";
import { NextIntlClientProvider } from "next-intl";
import type { Id } from "@/convex/_generated/dataModel";
import { api } from "@/convex/_generated/api";
import { CourseGradebook } from "@/components/teaching/classes/course-gradebook";
import { DEFAULT_GRADING_POLICY } from "@/lib/grading";
import messages from "@/messages/en.json";

vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ userId: "teacher" }) }));
vi.mock("@/components/teaching/classes/course-task-detail", () => ({
  CourseTaskTeacherReview: () => null,
}));
vi.mock("@/components/teaching/classes/course-gradebook-publication", () => ({
  CourseGradebookPublication: () => (
    <div role="dialog">Publish confirmation</div>
  ),
}));

type Report = FunctionReturnType<typeof api.courseGradebook.get>;
const classId = "course" as Id<"classes">;
const studentId = "student" as Id<"users">;
const activityId = "quiz" as Id<"courseTasks">;
const students = [{ _id: studentId, fullName: "Ana", isActive: true }];
const cell: FunctionReturnType<typeof api.courseGradebook.getCells>[number] = {
  activityId,
  studentId,
  score: {
    assigned: true,
    points: 8,
    hasDraft: false,
    needsReview: false,
    comment: undefined,
    issue: undefined,
  },
  contribution: { assigned: true, points: 8, maxPoints: 10, category: "quiz" },
};
const cells = [cell];
function report(): Report {
  return {
    activities: [
      {
        id: activityId,
        title: "Fractions",
        quiz: true,
        released: true,
        category: "quiz",
        maxPoints: 10,
        decimalPlaces: 2,
        startAt: 1,
      },
    ],
    weights: [{ category: "quiz", weightBps: 10000 }],
    policy: DEFAULT_GRADING_POLICY,
    groups: [],
    groupId: null,
    periodName: "2026",
    timeZone: "UTC",
    ungroupedAvailable: false,
    pageIndex: 0,
    pageSize: 25,
    hasNext: false,
    tooManyActivities: false,
    cells: [],
    cellBatches: [[{ studentId, activityId }]],
    rows: [
      {
        studentId,
        scores: {},
        total: {
          grade: null,
          percentage: null,
          provisional: true,
          reason: "empty",
        },
      },
    ],
  };
}
let client: ConvexReactClient;
let current: Report;
let loading = false;
const listeners = new Set<() => void>();
beforeEach(() => {
  current = report();
  loading = false;
  client = new ConvexReactClient("https://test.convex.cloud");
  vi.spyOn(client, "watchQuery").mockImplementation(
    (...[query]: Parameters<ConvexReactClient["watchQuery"]>) => ({
      localQueryResult: () => {
        switch (getFunctionName(query)) {
          case "classes:getStudents":
            return students;
          case "courseGradebook:get":
            return loading ? undefined : current;
          case "courseGradebookPublications:getReadiness":
            return loading ? undefined : current;
          case "courseGradebook:getCells":
            return loading ? undefined : cells;
          case "courseGradebookPublications:getOverview":
            return {
              cuts: [
                {
                  groupId: null,
                  publishedAt: null,
                  hasUnpublishedChanges: false,
                },
              ],
              publishedAt: null,
              hasUnpublishedChanges: false,
              publishedCuts: 0,
              totalCuts: 1,
              final: null,
              finalPublished: null,
            };
          default:
            throw new Error(`Unexpected query: ${getFunctionName(query)}`);
        }
      },
      onUpdate: (listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      localQueryLogs: () => undefined,
      journal: () => undefined,
    }),
  );
});
afterEach(async () => {
  cleanup();
  await client.close();
  listeners.clear();
  vi.restoreAllMocks();
});
function view() {
  return render(
    <ConvexProvider client={client}>
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <CourseGradebook classId={classId} />
      </NextIntlClientProvider>
    </ConvexProvider>,
  );
}
function update() {
  act(() => {
    for (const listener of [...listeners]) listener();
  });
}

test("the administrative gradebook mounts with real Convex subscriptions and batched quiz cells", () => {
  view();
  expect(screen.getByText("Ana")).toBeTruthy();
  expect(screen.getByText("8")).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", {
      name: messages.gradebook.publication.publishFinalGrade,
    }),
  );
  expect(screen.getByRole("dialog")).toBeTruthy();
});

test("loading, server updates and parent renders do not restart the render cycle", () => {
  loading = true;
  const page = view();
  expect(
    screen.getByRole("status", { name: messages.common.loading }),
  ).toBeTruthy();
  loading = false;
  update();
  expect(screen.getByText("Ana")).toBeTruthy();
  const updated = report();
  updated.activities[0].title = "Updated quiz";
  current = updated;
  update();
  expect(screen.getByText("Updated quiz")).toBeTruthy();
  page.rerender(
    <ConvexProvider client={client}>
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <CourseGradebook classId={classId} />
      </NextIntlClientProvider>
    </ConvexProvider>,
  );
  expect(screen.getByText("Ana")).toBeTruthy();
});
