import { useEffect, type ComponentProps, type ReactNode } from "react";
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
import StudentProfilePage from "@/components/dashboards/student-home/student-profile-page";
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
// The only part loaded on demand is the dialog that edits the student.
vi.mock("next/dynamic", () => ({
  default: () => (props: { trigger: ReactNode }) => props.trigger,
}));
vi.mock("@/hooks/use-org-base-path", () => ({
  useOrgBasePath: () => "/campus",
}));
vi.mock("@/hooks/use-browser-time-zone", () => ({
  useBrowserTimeZone: () => "UTC",
}));
vi.mock("@/components/classroom/session-closeout-dialog", () => ({
  SessionCloseoutDialog: ({ roomName }: { roomName: string }) => (
    <p>Closeout of {roomName}</p>
  ),
}));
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
    pendingVerification: 0,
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
const setProfile = (role: "administration" | "teacher", extra = {}) => {
  setCourses(course("math", "Math"), course("science", "Science"));
  const dashboard = state.results["student:getStudentDashboardStats"] as Record<
    string,
    object
  >;
  state.results = {
    ...state.results,
    "student:getStudentDashboardStats": {
      ...dashboard,
      canEdit: role === "administration",
      student: { ...dashboard.student, orgId: "campus-id", gradeName: "7th" },
      overall: { ...dashboard.overall, pendingVerification: 4 },
    },
    "student:getStudentDashboardSchedule": [],
    "courseTasks:listStudentToGrade": [],
    "presence:studentProfile": { online: true, lastDisconnected: 0 },
    ...extra,
  };
};
const profile = () => (
  <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
    <StudentProfilePage studentId="learner" />
  </NextIntlClientProvider>
);
const tabNames = () => screen.getAllByRole("tab").map((tab) => tab.textContent);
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
    "gradeReports:list": [],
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

test("activities are not submitted or to do, each with its own date", () => {
  state.results["courseTasks:listMyHomeTasks"] = {
    pending: [
      task("Older", { dueAt: now - 20 * DAY }),
      task("Late", { dueAt: now - DAY }),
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
  // What can still be handed in goes first, then what closed.
  expect(rows("Not submitted 3")).toEqual([
    expect.stringMatching(/^Late.*Still openWas due yesterday$/),
    expect.stringMatching(/^Older.*Still openWas due on Sep 24$/),
    expect.stringMatching(/^Gone.*Closed on Oct 5$/),
  ]);
  expect(rows("To do 4")).toEqual([
    expect.stringMatching(/^Tonight.*Today, until 2:00.PM$/),
    expect.stringMatching(/^Friday.*Friday 16$/),
    expect.stringMatching(/^Next month.*November 13$/),
    expect.stringMatching(/^Undated.*No deadline$/),
  ]);
});

test("a long list shows five activities and opens the rest in place", () => {
  state.results["courseTasks:listMyHomeTasks"] = {
    pending: Array.from({ length: 6 }, (_, index) => task(`Guide ${index}`)),
    missed: Array.from({ length: 5 }, (_, index) => ({
      ...task(`Gone ${index}`),
      closedAt: now - DAY,
    })),
  };
  render(page());
  const count = (name: RegExp) => screen.getAllByRole("link", { name }).length;
  expect([count(/^Guide/), count(/^Gone/)]).toEqual([5, 5]);
  // Only the list that has more offers them.
  fireEvent.click(screen.getByRole("button", { name: /^Show all/ }));
  expect(count(/^Guide/)).toBe(6);
  fireEvent.click(screen.getByRole("button", { name: "Show less" }));
  expect(count(/^Guide/)).toBe(5);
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

test("the courses follow the alphabet, whatever the enrollment order", () => {
  setCourses(
    course("science", "Science"),
    course("art-10", "Art 10"),
    course("art-7", "Art 7"),
  );
  render(page());
  openTab(/My courses/);
  expect(
    screen
      .getAllByRole("heading", { level: 3 })
      .map((title) => title.textContent),
  ).toEqual(["Art 7", "Art 10", "Science"]);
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

test("administration opens on the grades, edits the student and sees the whole day", () => {
  setProfile("administration", {
    "student:getStudentDashboardSchedule": [
      lesson("math", now - 2 * HOUR, { status: "completed" }),
      lesson("science", now + HOUR, { status: "cancelled" }),
    ],
    "courseGradebookPublications:listMyGrades": [
      {
        classId: "math",
        cuts: [
          { name: "Q1", result: grade(90) },
          { name: "Q2", result: grade(95) },
          { name: "Q3", result: null },
        ],
        final: null,
      },
      {
        classId: "science",
        cuts: [
          { name: "Q1", result: grade(80) },
          { name: "Q2", result: null },
          { name: "Q3", result: null },
        ],
        final: null,
      },
    ],
  });
  render(profile());
  expect(heading()).toBe("Sofia Reyes");
  expect(screen.getByText("7th")).toBeDefined();
  expect(screen.getByText("Online")).toBeDefined();
  expect(screen.getByRole("button", { name: "Edit Student" })).toBeDefined();
  expect(tabNames()).toEqual([
    "Grades",
    "Activities",
    "AttendanceThere are classes to verify",
    "Courses",
  ]);
  const route = within(screen.getByRole("region", { name: "Today's classes" }));
  expect(route.getByText("Wednesday, October 14")).toBeDefined();
  expect(
    route.getAllByRole("listitem").map((step) => step.textContent),
  ).toEqual([
    expect.stringMatching(/Finished.*Math$/),
    expect.stringMatching(/Cancelled.*Science$/),
  ]);
  // Only a grade missing from a column that already has grades is pointed out.
  const missing = screen.getAllByRole("link", { name: /is missing/ });
  expect(missing.map((link) => link.getAttribute("aria-label"))).toEqual([
    "The Q2 grade of Science is missing. Open gradebook",
  ]);
  expect(missing[0].getAttribute("href")).toBe(
    "/campus/classes/science?tab=gradebook",
  );
});

test("a teacher starts with the work to grade and cannot edit the student", () => {
  setProfile("teacher", {
    "courseTasks:listStudentToGrade": [
      { ...task("Reading log"), submittedAt: now - DAY, draft: false },
      { ...task("Lab report"), submittedAt: now - DAY, draft: true },
    ],
    "courseTasks:listMyHomeTasks": {
      pending: [
        task("Late", { dueAt: now - DAY }),
        task("Verbs", { quiz: true, individualAccess: true }),
      ],
      missed: [{ ...task("Gone"), closedAt: now - 9 * DAY }],
    },
    "courseTasks:listMyReviewed": [
      { ...task("Essay"), reviewedAt: now - DAY, correctedFile: false },
    ],
  });
  render(profile());
  expect(screen.queryByRole("button", { name: "Edit Student" })).toBeNull();
  expect(screen.getByText(/No classes with you today/)).toBeDefined();
  expect(tabNames().slice(0, 2)).toEqual([
    "ActivitiesThere are submissions to grade",
    "Grades",
  ]);
  expect(
    screen
      .getAllByRole("heading", { level: 2 })
      .map((title) => title.textContent),
  ).toEqual(["To grade 2", "Not submitted 2", "To do 1", "Reviewed"]);
  const href = (name: RegExp) =>
    screen.getByRole("link", { name }).getAttribute("href");
  // What was handed in opens on this student; the rest, on the activity.
  expect(href(/Reading log.*Submitted yesterday.*Grade$/)).toBe(
    "/campus/classes/math?task=Reading log&student=learner",
  );
  expect(href(/Lab report.*Submitted yesterday.*Draft$/)).toBe(
    "/campus/classes/math?task=Lab report&student=learner",
  );
  expect(href(/^Essay/)).toBe(
    "/campus/classes/math?task=Essay&student=learner",
  );
  expect(href(/^Late/)).toBe("/campus/classes/math?task=Late");
  expect(href(/Quiz opened for Sofia/)).toBe("/campus/classes/math?task=Verbs");
});

test("a saved draft alone does not light the dot of the teacher", () => {
  setProfile("teacher", {
    "courseTasks:listStudentToGrade": [
      { ...task("Lab report"), submittedAt: now - DAY, draft: true },
    ],
  });
  render(profile());
  expect(tabNames()[0]).toBe("Activities");
});

test("administration does not see, nor ask for, the work to grade", () => {
  setProfile("administration", {
    "courseTasks:listStudentToGrade": [
      { ...task("Density lab"), submittedAt: now - 5 * DAY },
    ],
    "courseTasks:listMyHomeTasks": { pending: [task("Late")], missed: [] },
  });
  render(profile());
  openTab(/Activities/);
  expect(
    screen
      .getAllByRole("heading", { level: 2 })
      .map((title) => title.textContent),
  ).toEqual(["To do 1"]);
  expect(
    state.requests
      .filter(({ name }) => name === "courseTasks:listStudentToGrade")
      .every(({ args }) => args === "skip"),
  ).toBe(true);
});

test("the staff opens the classes to verify from each course of the table", () => {
  const stats = (pendingVerification: number) => ({
    stats: {
      attendanceCounts: { present: 1, partial: 0, absent: 0, excused: 0 },
      pendingVerification,
    },
  });
  setProfile("teacher");
  const dashboard = state.results["student:getStudentDashboardStats"] as object;
  Object.assign(dashboard, {
    classes: [
      course("math", "Math", stats(3)),
      course("science", "Science", stats(0)),
      course("bible", "Bible", { ...stats(1), externalType: "abeka" }),
      course("history", "History", { ...stats(0), externalType: "abeka" }),
    ],
  });
  render(profile());
  openTab(/Attendance/);
  expect(
    screen.getAllByRole("row").map((row) => row.lastChild!.textContent),
  ).toEqual(["To verify", "4", "1", "3", "0"]);
  const opened = () =>
    state.requests.findLast(
      ({ name }) => name === "student:listStudentPendingAttendance",
    )?.args;
  fireEvent.click(screen.getByRole("button", { name: /^3, To verify, Math/ }));
  expect(screen.getByRole("dialog").textContent).toContain(
    "Class reports to complete",
  );
  const target = { studentId: "learner", orgSlug: "campus" };
  expect(opened()).toEqual({ ...target, classId: "math" });
  // On a phone the same count is a line under the course.
  fireEvent.click(
    screen.getByRole("button", { name: "4 to verify", hidden: true }),
  );
  expect(opened()).toEqual(target);
});

test("without classes to verify the table has no column for them", () => {
  setProfile("administration");
  const { overall } = state.results["student:getStudentDashboardStats"] as {
    overall: object;
  };
  Object.assign(overall, { pendingVerification: 0 });
  render(profile());
  openTab(/Attendance/);
  expect(screen.getAllByRole("columnheader")).toHaveLength(5);
});

test("the staff opens each course's gradebook and what the student watched", () => {
  setProfile("teacher");
  const dashboard = state.results["student:getStudentDashboardStats"] as object;
  const show = (canViewPrerecordedProgress: boolean) => {
    state.results["student:getStudentDashboardStats"] = {
      ...dashboard,
      classes: [
        course("math", "Math", { canViewPrerecordedProgress }),
        course("history", "History", {
          externalType: "abeka",
          abekaProgress: {
            completed: 62,
            total: 170,
            percentage: 36,
            syncedAt: now,
          },
        }),
      ],
    };
  };
  show(true);
  const view = render(profile());
  openTab(/Courses/);
  expect(
    screen
      .getAllByRole("link", { name: /^Gradebook/ })
      .map((link) => link.getAttribute("href")),
  ).toEqual([
    "/campus/classes/history?tab=gradebook",
    "/campus/classes/math?tab=gradebook",
  ]);
  expect(screen.queryByText("Teacher of Math")).toBeNull();
  expect(screen.queryByRole("link", { name: /^Chat/ })).toBeNull();
  expect(screen.getByRole("button", { name: /Abeka/ })).toBeDefined();
  const watched = () =>
    screen.queryAllByRole("button", { name: /^Recordings watched/ });
  expect(watched()).toHaveLength(1);
  fireEvent.click(watched()[0]);
  expect(
    state.requests.findLast(
      ({ name }) => name === "videoViewingProgress:courseReport",
    )?.args,
  ).toEqual({ classId: "math", studentId: "learner", orgSlug: "campus" });

  show(false);
  view.rerender(profile());
  expect(watched()).toHaveLength(0);
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("the profile asks only for that student, and says when there is no access", () => {
  setProfile("teacher");
  const view = render(profile());
  const own = state.requests.filter(
    ({ name, args }) =>
      args !== "skip" &&
      name !== "users:getAvatarUrl" &&
      !("studentId" in (args as object)),
  );
  expect(own).toEqual([]);
  state.results["student:getStudentDashboardStats"] = null;
  view.rerender(profile());
  expect(screen.queryByRole("tab")).toBeNull();
  expect(screen.getByText(messages.errors.permissionDenied)).toBeDefined();
});

const report = (number: number, extra = {}) => ({
  periodId: "period",
  periodName: "2026-2027",
  groupId: `q${number}`,
  name: `Quarter ${number}`,
  isFinal: number === 4,
  endDate: number === 1 ? "2026-10-09" : "2027-05-28",
  timeZone,
  report: null,
  grades: null,
  ...extra,
});
const generated = { report: { id: "report-4", generatedAt: now } };

test("the reports live beside the grades, only when the school has quarters", () => {
  const view = render(page());
  expect(tabNames()).toContain("Grades");
  state.results["gradeReports:list"] = [report(1)];
  view.rerender(page());
  openTab(/Grades and reports/);
  expect(screen.getByText("When the school generates it")).toBeDefined();
});

test("at the end of the year the student opens the final report from the top", () => {
  state.results["courseGradebookPublications:listMyGrades"] = [
    { classId: "math", cuts: [], final: grade(90) },
    { classId: "science", cuts: [], final: grade(80) },
  ];
  state.results["gradeReports:list"] = [report(4)];
  const view = render(page());
  expect(heading()).toBe("You finished the year");
  expect(
    screen.queryByRole("button", { name: "View final report" }),
  ).toBeNull();

  state.results["gradeReports:list"] = [report(4, generated)];
  view.rerender(page());
  fireEvent.click(screen.getByRole("button", { name: "View final report" }));
  expect(
    screen.getByRole("dialog", { name: "Quarter 4 and final report" }),
  ).toBeDefined();
  expect(state.requests).toContainEqual({
    name: "gradeReports:get",
    args: { reportId: "report-4" },
  });
});

test("administration is told that a report is waiting; a teacher has none", () => {
  const ready = report(1, {
    grades: { published: 2, missing: [], changed: [] },
  });
  setProfile("administration", { "gradeReports:list": [ready] });
  const view = render(profile());
  const tab = () => screen.getByRole("tab", { name: /^Grades/ });
  expect(tab().textContent).toBe(
    `Grades and reports${messages.studentHome.staff.reportDot}`,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Generate Quarter 1 report" }),
  );
  expect(
    screen.getByRole("dialog", { name: "Generate Quarter 1 report" }),
  ).toBeDefined();
  view.unmount();

  setProfile("teacher", { "gradeReports:list": [] });
  render(profile());
  expect(tab().textContent).toBe("Grades");
});

test("the reports of earlier years stay available without active courses", () => {
  state.results["gradeReports:list"] = [report(4, generated)];
  setCourses();
  const view = render(page());
  openTab(/Grades and reports/);
  expect(screen.getByText(messages.student.noClassesEnrolled)).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: /^View Quarter 4/ }));
  expect(screen.getByRole("dialog")).toBeDefined();
  view.unmount();

  setProfile("administration", {
    "gradeReports:list": [report(4, generated)],
  });
  Object.assign(state.results["student:getStudentDashboardStats"] as object, {
    classes: [],
  });
  render(profile());
  expect(screen.getByRole("button", { name: /^View Quarter 4/ })).toBeDefined();
});

test("the final report of an earlier year is not this year's", () => {
  state.results["courseGradebookPublications:listMyGrades"] = [
    { classId: "math", cuts: [], final: grade(90) },
    { classId: "science", cuts: [], final: grade(80) },
  ];
  state.results["gradeReports:list"] = [
    report(4, { ...generated, periodId: "earlier" }),
    report(4, { groupId: "next", endDate: "2028-05-28" }),
  ];
  render(page());
  expect(heading()).toBe("You finished the year");
  expect(
    screen.queryByRole("button", { name: "View final report" }),
  ).toBeNull();
});

test("classes waiting to be verified are not classes that never took place", () => {
  const { overall } = state.results["student:getStudentDashboardStats"] as {
    overall: object;
  };
  const none = { present: 0, partial: 0, absent: 0, excused: 0 };
  Object.assign(overall, { attendanceCounts: none, verifiedSessions: 0 });
  const empty = messages.student.profile.noCompletedClassesYet;
  const view = render(page());
  openTab(/Attendance/);
  expect(screen.getByText(empty)).toBeDefined();
  view.unmount();

  Object.assign(overall, { pendingVerification: 3 });
  render(page());
  openTab(/Attendance/);
  expect(screen.queryByText(empty)).toBeNull();
  expect(screen.getByText(/^3 classes pending verification/)).toBeDefined();
});

test("the focus survives each minute and comes back after a dialog", async () => {
  const counts = { present: 2, partial: 0, absent: 1, excused: 0 };
  setCourses(course("math", "Math", { stats: { attendanceCounts: counts } }));
  state.results["gradeReports:list"] = [report(1, generated)];
  render(page());
  const keepsFocus = (find: () => HTMLElement) => {
    find().focus();
    act(() => void vi.advanceTimersByTime(MINUTE));
    expect(document.activeElement).toBe(find());
  };
  const close = async () => {
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await act(() => vi.advanceTimersByTimeAsync(50));
    expect(screen.queryByRole("dialog")).toBeNull();
  };
  openTab(/Grades/);
  keepsFocus(() => screen.getByRole("link", { name: "Math" }));
  const view = screen.getByRole("button", { name: /^View Quarter 1/ });
  view.focus();
  fireEvent.click(view);
  await close();
  expect(document.activeElement).toBe(view);

  // Without the button that opened it, the focus stays in its tab.
  fireEvent.click(view);
  view.remove();
  await close();
  expect(document.activeElement).toBe(screen.getByRole("tabpanel"));
  state.results["gradeReports:list"] = [];

  openTab(/Attendance/);
  keepsFocus(() => screen.getAllByRole("button", { name: /View classes/ })[0]);
});
