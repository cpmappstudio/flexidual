import { renderHook } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import { useGradebookReadiness } from "@/hooks/use-gradebook-readiness";
import { DEFAULT_GRADING_POLICY } from "@/lib/grading";

const mock = vi.hoisted(() => ({
  queries: vi.fn(),
  waiting: false,
  failure: false,
  heavy: false,
  cellsWaiting: false,
  cellsFailure: false,
}));
vi.mock("convex/react", () => ({
  useQueries: (
    requests: Record<
      string,
      {
        args: {
          studentIds?: Id<"users">[];
          cells?: {
            studentId: Id<"users">;
            activityId: Id<"courseGradebookColumns">;
          }[];
        };
      }
    >,
  ) => {
    if (Object.values(requests).some((r) => r.args.studentIds))
      mock.queries(requests);
    return Object.fromEntries(
      Object.entries(requests).map(([key, { args }]) => {
        const cell = (studentId: Id<"users">) => ({
          studentId,
          activityId: "column" as Id<"courseGradebookColumns">,
          score: {
            points: 10,
            assigned: true,
            hasDraft: true,
            needsReview: false,
          },
          contribution: {
            category: "assignment",
            points: 10,
            maxPoints: 10,
            assigned: true,
          },
        });
        if (args.cells)
          return [
            key,
            mock.cellsFailure
              ? new Error("cell validation failed")
              : mock.cellsWaiting
                ? undefined
                : args.cells.map(({ studentId }) => cell(studentId)),
          ];
        if (mock.failure) return [key, new Error("unavailable")];
        if (mock.waiting && key !== "0") return [key, undefined];
        const ids = args.studentIds!;
        return [
          key,
          {
            weights: [{ category: "assignment", weightBps: 10000 }],
            policy: DEFAULT_GRADING_POLICY,
            groups: [],
            groupId: null,
            periodName: "2027",
            timeZone: "UTC",
            ungroupedAvailable: false,
            activities: [],
            pageIndex: 0,
            pageSize: 25,
            hasNext: false,
            tooManyActivities: false,
            cells: mock.heavy ? [] : ids.map(cell),
            cellBatches: mock.heavy
              ? [
                  ids.map((studentId) => ({
                    studentId,
                    activityId: "column" as Id<"courseGradebookColumns">,
                  })),
                ]
              : [],
            rows: ids.map((studentId) => ({
              studentId,
              scores: {},
              total: {
                percentage: null,
                grade: null,
                provisional: true,
                reason: "empty",
              },
            })),
          },
        ];
      }),
    );
  },
}));
const args = {
  classId: "course" as Id<"classes">,
  groupId: "first",
  activityCount: 100,
  studentIds: Array.from(
    { length: 27 },
    (_, i) => `student-${i}` as Id<"users">,
  ),
  enabled: true,
};
beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(mock, {
    waiting: false,
    failure: false,
    heavy: false,
    cellsWaiting: false,
    cellsFailure: false,
  });
});

test("readiness covers all students in bounded batches and waits for every response", () => {
  mock.waiting = true;
  const hook = renderHook(() => useGradebookReadiness(args));
  const requests = Object.values(mock.queries.mock.lastCall![0]) as {
    args: { studentIds: string[] };
  }[];
  expect(requests).toHaveLength(14);
  expect(requests.every((r) => r.args.studentIds.length <= 2)).toBe(true);
  expect(new Set(requests.flatMap((r) => r.args.studentIds)).size).toBe(27);
  expect(hook.result.current.loading).toBe(true);
  expect(hook.result.current.ready).toBe(false);
  mock.waiting = false;
  hook.rerender();
  expect(hook.result.current.ready).toBe(true);
  mock.failure = true;
  hook.rerender();
  expect(hook.result.current.ready).toBe(false);
  expect(hook.result.current.error).toBeInstanceOf(Error);
});

test("heavy quiz cells must all finish before publication is ready", () => {
  mock.heavy = true;
  mock.cellsWaiting = true;
  const hook = renderHook(() => useGradebookReadiness(args));
  expect(hook.result.current.ready).toBe(false);
  expect(hook.result.current.loading).toBe(true);
  mock.cellsWaiting = false;
  hook.rerender();
  expect(hook.result.current.rows).toHaveLength(27);
  expect(hook.result.current.ready).toBe(true);
});

test("disabled checks and empty rosters cannot enable publication", () => {
  const hook = renderHook(
    ({ enabled, studentIds }) =>
      useGradebookReadiness({ ...args, enabled, studentIds }),
    { initialProps: { enabled: false, studentIds: args.studentIds } },
  );
  expect(hook.result.current.ready).toBe(false);
  hook.rerender({ enabled: true, studentIds: [] });
  expect(hook.result.current.ready).toBe(false);
});

test("failed quiz cell validation keeps publication blocked and can recover", () => {
  mock.heavy = true;
  mock.cellsFailure = true;
  const hook = renderHook(() => useGradebookReadiness(args));
  expect(hook.result.current.ready).toBe(false);
  expect(hook.result.current.error).toBeInstanceOf(Error);
  mock.cellsFailure = false;
  hook.rerender();
  expect(hook.result.current.ready).toBe(true);
});
