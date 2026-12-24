import { useEffect, type ComponentProps } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import StudentHomePage from "@/components/dashboards/student-home/student-home-page";
import messages from "@/messages/en.json";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const now = new Date(2026, 9, 14, 9, 0).getTime();
const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

const state = vi.hoisted(() => ({
  requests: [] as { name: string; args: unknown }[],
  results: {} as Record<string, unknown>,
  events: {} as Record<string, unknown[]>,
}));
const push = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => ({
  useParams: () => ({ orgSlug: "campus" }),
}));
vi.mock("@/i18n/navigation", () => ({
  Link: (props: ComponentProps<"a">) => <a {...props} />,
  useRouter: () => ({ push }),
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("next/image", () => ({ default: () => null }));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("@/components/student/rocket-transition", () => ({
  RocketLaunchButtonContent: ({
    label,
    isLaunching,
    onComplete,
  }: {
    label: string;
    isLaunching: boolean;
    onComplete: () => void;
  }) => {
    useEffect(() => {
      if (isLaunching) onComplete();
    }, [isLaunching, onComplete]);
    return label;
  },
}));
vi.mock("@/components/ui/radial-chart", () => ({
  RadialChart: ({ ariaLabel }: { ariaLabel: string }) => (
    <button aria-label={ariaLabel} />
  ),
}));
vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: true }),
  useAction: () => vi.fn(),
  useMutation: () => vi.fn(),
  useQueries: () => ({}),
  useQuery: (query: Parameters<typeof getFunctionName>[0], args: unknown) => {
    const name = getFunctionName(query);
    state.requests.push({ name, args });
    return args === "skip" ? undefined : state.results[name];
  },
  usePaginatedQuery: (
    query: Parameters<typeof getFunctionName>[0],
    args: "skip" | { scope?: string; legacy?: boolean },
  ) => {
    const name = getFunctionName(query);
    state.requests.push({ name, args });
    const key = args === "skip" ? "" : `${name}:${args.scope ?? args.legacy}`;
    return {
      results: state.events[key] ?? [],
      status: "Exhausted",
      loadMore: vi.fn(),
    };
  },
}));

const course = (classId: string, className: string, extra = {}) => ({
  classId,
  className,
  timeZone,
  canViewPrerecordedProgress: true,
  abekaProgress: null,
  curriculumIconKey: "math",
  teacher: { fullName: `Teacher of ${className}` },
  stats: {
    attendanceCounts: { present: 0, partial: 0, absent: 0, excused: 0 },
  },
  ...extra,
});
const lesson = (classId: string, start: number, extra = {}) => ({
  scheduleId: `${classId}-${start}`,
  classId,
  className: classId === "math" ? "Math" : "Science",
  title: "",
  start,
  end: start + 50 * MINUTE,
  roomName: `room ${classId}`,
  status: "scheduled",
  isLive: false,
  sessionType: "live",
  ...extra,
});
const task = (title: string, extra = {}) => ({
  taskId: title,
  classId: "math",
  title,
  timeZone,
  quiz: false,
  individualAccess: false,
  ...extra,
});
const grade = (value: number) => ({
  grade: value,
  scaleMax: 100,
  decimalPlaces: 1,
});
const setCourses = (...classes: ReturnType<typeof course>[]) => {
  state.results["student:getStudentDashboardStats"] = {
    canEdit: false,
    student: { firstName: "Sofia", fullName: "Sofia Reyes" },
    classes,
    overall: {
      attendanceCounts: { present: 3, partial: 0, absent: 1, excused: 0 },
      verifiedSessions: 4,
      pendingVerification: 0,
    },
  };
};
const page = () => (
  <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
    <StudentHomePage />
  </NextIntlClientProvider>
);
const openTab = (name: RegExp) =>
  fireEvent.mouseDown(screen.getByRole("tab", { name }), { button: 0 });
const heading = () => screen.getByRole("heading", { level: 1 }).textContent;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  vi.stubGlobal("localStorage", { getItem: () => null });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private callback: () => void) {}
      observe() {
        this.callback();
      }
      disconnect() {}
    },
  );
  state.requests = [];
  state.events = {};
  state.results = {
    "schedule:getMySchedule": [],
    "schedule:listAccessibleLiveClasses": [],
    "student:listMyNextClasses": [],
    "courseGradebookPublications:listMyGrades": [],
    "courseTasks:listMyReviewed": [],
    "courseTasks:listMyHomeTasks": { pending: [], missed: [] },
  };
  setCourses(course("math", "Math"), course("science", "Science"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  push.mockReset();
});

test("shows the next class first and enters its classroom", () => {
  state.results["schedule:getMySchedule"] = [
    lesson("science", now + 10 * MINUTE),
    lesson("math", now - 2 * HOUR, { status: "completed" }),
    lesson("math", now + 2 * HOUR, { status: "cancelled" }),
  ];
  state.events["student:getStudentDashboardEvents:school"] = [
    {
      occurrenceId: "date-1",
      eventId: "event-1",
      title: "Assembly",
      start: now + 5 * HOUR,
      end: now + 6 * HOUR,
      status: "scheduled",
      isLive: false,
    },
  ];
  render(page());
  expect(heading()).toBe("Science");
  const steps = within(
    screen.getByRole("region", { name: "Your day" }),
  ).getAllByRole("listitem");
  expect(steps.map((step) => step.textContent)).toEqual([
    expect.stringMatching(/Finished.*Math$/),
    expect.stringMatching(/In 10 min.*Science$/),
    expect.stringMatching(/Cancelled.*Math$/),
    expect.stringMatching(/Event.*Assembly$/),
  ]);
  expect(
    screen.getByRole("link", { name: "Assembly" }).getAttribute("href"),
  ).toBe("/campus/calendar?eventId=event-1");
  fireEvent.click(screen.getByRole("button", { name: "Enter class" }));
  expect(push).toHaveBeenCalledWith("/campus/classroom/room%20science");
});

test("the day moves to the class in turn, and one class alone is not repeated", async () => {
  // Every step is 100 px wide.
  vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(
    function (this: HTMLElement) {
      return [...this.parentElement!.children].indexOf(this) * 100;
    },
  );
  state.results["schedule:getMySchedule"] = [
    lesson("math", now - 2 * HOUR),
    lesson("science", now - 48 * MINUTE),
    lesson("math", now + HOUR),
  ];
  const view = render(page());
  const route = () =>
    within(screen.getByRole("region", { name: "Your day" })).getByRole("list");
  expect(route().scrollLeft).toBe(100);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(3 * MINUTE);
  });
  expect(heading()).toBe("Math");
  expect(route().scrollLeft).toBe(200);

  state.results["schedule:getMySchedule"] = [lesson("math", now + HOUR)];
  view.rerender(page());
  expect(heading()).toBe("Math");
  expect(screen.queryByRole("region", { name: "Your day" })).toBeNull();
});

test("a quiz in progress takes the main button and the class keeps its link", () => {
  state.results["schedule:getMySchedule"] = [lesson("science", now + HOUR)];
  state.results["courseTasks:listMyHomeTasks"] = {
    pending: [
      task("Fractions", { quiz: true, quizEndsAt: now + 18.5 * MINUTE }),
    ],
    missed: [],
  };
  render(page());
  expect(heading()).toBe("Quiz: Fractions");
  expect(screen.getByText("Math · 18 minutes left")).toBeDefined();
  expect(
    screen.getByRole("link", { name: "Continue quiz" }).getAttribute("href"),
  ).toBe("/campus/classes/math?task=Fractions");
  expect(
    screen.getByRole("link", { name: "Enter class" }).getAttribute("href"),
  ).toBe("/campus/classroom/room%20science");
});

test("without classes it says when they start again, and when the year is over", () => {
  state.results["student:listMyNextClasses"] = [
    { classId: "science", start: now + 6 * DAY, timeZone },
    { classId: "math", start: now + DAY, timeZone },
  ];
  const view = render(page());
  expect(heading()).toBe("You have no classes today");
  expect(
    screen.getByText(/^Tomorrow you start at 9:00.AM with Math$/),
  ).toBeDefined();

  state.results["student:listMyNextClasses"] = [];
  state.results["courseGradebookPublications:listMyGrades"] = [
    { classId: "math", cuts: [], final: grade(90) },
    { classId: "science", cuts: [], final: null },
  ];
  view.rerender(page());
  expect(heading()).toBe("You have no classes today");

  state.results["courseGradebookPublications:listMyGrades"] = [
    { classId: "math", cuts: [], final: grade(90) },
    { classId: "science", cuts: [], final: grade(80) },
  ];
  view.rerender(page());
  expect(heading()).toBe("You finished the year");
  expect(
    screen.getByRole("tab", { name: "Grades" }).getAttribute("aria-selected"),
  ).toBe("true");
});

test("activities are overdue or to do, each with its own date", () => {
  state.results["courseTasks:listMyHomeTasks"] = {
    pending: [
      task("Late", { dueAt: now - DAY }),
      task("Older", { dueAt: now - 20 * DAY }),
      task("Tonight", { dueAt: now + 5 * HOUR }),
      task("Friday", { dueAt: now + 2 * DAY }),
      task("Next month", { dueAt: now + 30 * DAY }),
      task("Undated"),
    ],
    missed: [{ ...task("Gone"), closedAt: now - 9 * DAY }],
  };
  render(page());
  const rows = (name: string) =>
    within(screen.getByRole("heading", { level: 2, name }).parentElement!)
      .getAllByRole("link")
      .map((link) => link.textContent);
  expect(rows("Overdue 2")).toEqual([
    expect.stringMatching(/^Late.*Was due yesterday$/),
    expect.stringMatching(/^Older.*Was due on September 24$/),
  ]);
  expect(rows("To do 4")).toEqual([
    expect.stringMatching(/^Tonight.*Today, until 2:00.PM$/),
    expect.stringMatching(/^Friday.*Friday 16$/),
    expect.stringMatching(/^Next month.*November 13$/),
    expect.stringMatching(/^Undated.*No deadline$/),
  ]);
  expect(rows("Not submitted")).toEqual([
    expect.stringMatching(/^Gone.*Closed on Oct 5$/),
  ]);
});

test("grades have a column per cut, or a single one without cuts", () => {
  state.results["courseGradebookPublications:listMyGrades"] = [
    {
      classId: "math",
      cuts: [
        { name: "Q1", result: grade(92.5) },
        { name: "Q2", result: null },
      ],
      final: null,
    },
    { classId: "science", cuts: [], final: grade(80) },
  ];
  const view = render(page());
  openTab(/Grades/);
  const cells = () =>
    screen
      .getAllByRole("row")
      .map((row) =>
        [...row.querySelectorAll("th, td")].map((cell) => cell.textContent),
      );
  const missing = "—No published grade";
  expect(cells()).toEqual([
    ["Course", "Q1", "Q2", "Final"],
    ["Math", "92.5", missing, missing],
    ["Science", missing, missing, "80"],
  ]);

  state.results["courseGradebookPublications:listMyGrades"] = [
    { classId: "math", cuts: [], final: grade(90) },
    { classId: "science", cuts: [], final: null },
  ];
  view.rerender(page());
  expect(cells()).toEqual([
    ["Course", "Grade"],
    ["Math", "90"],
    ["Science", missing],
  ]);
});

test("attendance opens the classes of one course and status, without recordings", () => {
  setCourses(
    course("math", "Math", {
      stats: {
        attendanceCounts: { present: 3, partial: 0, absent: 1, excused: 0 },
      },
    }),
    course("history", "History", { externalType: "abeka" }),
  );
  render(page());
  openTab(/Attendance/);
  // One course: its own row is already the total. External courses have none.
  expect(
    screen.getAllByRole("row").map((row) => row.firstChild!.textContent),
  ).toEqual(["Course", "Math"]);
  expect(
    screen.getByRole("img", { name: "Present 75%, Absent 25%" }),
  ).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: /^1, Absent, Math/ }));
  expect(screen.getByRole("dialog")).toBeDefined();
  expect(
    state.requests.findLast(
      ({ name }) => name === "student:listStudentAttendanceHistory",
    )?.args,
  ).toEqual({ status: "absent", classId: "math" });
});

test("attendance adds the total of all courses when there are several", () => {
  render(page());
  openTab(/Attendance/);
  expect(
    screen.getAllByRole("row").map((row) => row.firstChild!.textContent),
  ).toEqual(["Course", "All courses", "Math", "Science"]);
  fireEvent.click(screen.getByRole("button", { name: /^3, Present, All/ }));
  expect(
    state.requests.findLast(
      ({ name }) => name === "student:listStudentAttendanceHistory",
    )?.args,
  ).toEqual({ status: "present" });
});

test("a course shows its next class, its shortcuts and its Abeka progress", () => {
  const abekaProgress = {
    completed: 62,
    total: 170,
    percentage: 36,
    syncedAt: now,
  };
  setCourses(
    course("math", "Math"),
    course("history", "History", { externalType: "abeka", abekaProgress }),
    course("science", "Science", { abekaProgress }),
  );
  state.results["schedule:getMySchedule"] = [lesson("math", now + HOUR)];
  state.results["student:listMyNextClasses"] = [
    { classId: "math", start: now + DAY, timeZone },
  ];
  state.events["courseChatNotifications:listUnreadForBadges:false"] = [
    { notificationId: "n1", classId: "math", count: 3 },
  ];
  render(page());
  openTab(/My courses.*unread/);
  const row = (name: string) =>
    within(screen.getByRole("heading", { level: 3, name }).closest("li")!);
  expect(row("Math").getByText(/Today, 10:00.AM/)).toBeDefined();
  expect(
    row("Math").getByRole("link", { name: /^Chat · Math, 3/ }),
  ).toBeDefined();
  expect(
    row("Math")
      .getByRole("link", { name: /^Board/ })
      .getAttribute("href"),
  ).toBe("/campus/classes/math?tab=notebook");
  expect(
    row("Math").getByRole("button", { name: "Recordings · Math" }),
  ).toBeDefined();
  expect(row("History").getByText(/Not scheduled/)).toBeDefined();
  expect(row("History").getByText(/62 of 170 lessons/)).toBeDefined();
  expect(row("History").getByRole("button", { name: /Abeka/ })).toBeDefined();
  expect(
    row("History").queryByRole("button", { name: /Recordings/ }),
  ).toBeNull();
  // Taught here and also reported by Abeka: it has both.
  expect(row("Science").getByRole("button", { name: /Abeka/ })).toBeDefined();
  expect(
    row("Science").getByRole("button", { name: "Recordings · Science" }),
  ).toBeDefined();
});

test("only what depends on the time asks again each minute", async () => {
  render(page());
  const keys = (name: string) =>
    new Set(
      state.requests
        .filter((request) => request.name === name)
        .map(({ args }) => JSON.stringify(args)),
    ).size;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2 * MINUTE);
  });
  expect(keys("courseTasks:listMyHomeTasks")).toBeGreaterThan(1);
  for (const name of [
    "student:getStudentDashboardStats",
    "schedule:getMySchedule",
    "student:listMyNextClasses",
    "student:getStudentDashboardEvents",
  ])
    expect(keys(name)).toBe(name.endsWith("Events") ? 2 : 1);
  await act(async () => {
    vi.setSystemTime(new Date(2026, 9, 15, 0, 0));
    await vi.advanceTimersByTimeAsync(MINUTE);
  });
  expect(keys("schedule:getMySchedule")).toBe(2);
});
