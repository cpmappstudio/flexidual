import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { ConvexError } from "convex/values";
import { getFunctionName } from "convex/server";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import DashboardPage from "@/app/[locale]/[orgSlug]/dashboard/page";
import AdminDashboard, {
  WeeklyAttendance,
} from "@/components/dashboards/admin-dashboard";
import { AdminSessionReview } from "@/components/dashboards/admin-session-review";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import messages from "@/messages/en.json";

const state = vi.hoisted(() => ({
  auth: vi.fn(),
  fetchQuery: vi.fn(),
  useQuery: vi.fn(),
  useQueries: vi.fn(),
  convexQuery: vi.fn(),
  player: vi.fn(),
  chart: vi.fn(),
  area: vi.fn(),
  bar: vi.fn(),
  canViewPeople: true,
  canManageInstitution: false,
}));
vi.mock("@clerk/nextjs/server", () => ({ auth: state.auth }));
vi.mock("convex/nextjs", () => ({ fetchQuery: state.fetchQuery }));
// One stable client, like ConvexProvider's, so effects keyed on it run once.
const convexClient = vi.hoisted(() => ({
  query: (...args: unknown[]) => state.convexQuery(...args),
}));
vi.mock("convex/react", () => ({
  useQuery: state.useQuery,
  useQueries: state.useQueries,
  useConvex: () => convexClient,
}));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(path);
  },
}));
vi.mock("@/hooks/use-staff-access", () => ({
  useStaffAccess: () => ({
    access: {
      canViewPeople: state.canViewPeople,
      canManageInstitution: state.canManageInstitution,
    },
    isLoading: false,
  }),
}));
vi.mock("@/components/ui/chart", () => ({
  ChartContainer: ({ children }: { children: ReactNode }) => (
    <div data-testid="chart">{children}</div>
  ),
  ChartLegend: () => null,
  ChartLegendContent: () => null,
  ChartTooltip: () => null,
  ChartTooltipContent: () => null,
}));
vi.mock("recharts", () => ({
  ComposedChart: ({
    children,
    data,
  }: {
    children: ReactNode;
    data: unknown;
  }) => {
    state.chart(data);
    return children;
  },
  Area: (props: unknown) => {
    state.area(props);
    return null;
  },
  Bar: (props: unknown) => {
    state.bar(props);
    return null;
  },
  CartesianGrid: () => null,
  XAxis: () => null,
  YAxis: () => null,
}));
vi.mock("@/components/classroom/session-record", () => ({
  SessionRecordView: () => <p>Existing session record</p>,
  getSessionRecordings: () => [],
}));
vi.mock("@/components/recording-player-modal", () => ({
  RecordingPlayerModal: (props: { title: string }) => {
    state.player(props);
    return <p>Playing {props.title}</p>;
  },
}));
vi.mock("@/components/classroom/session-closeout-dialog", () => ({
  SessionCloseoutDialog: () => null,
}));
// Radix selects are tested upstream; native ones expose the wiring under test.
vi.mock("@/components/ui/responsive-filters", () => ({
  ResponsiveFilters: ({
    filters,
    menuLabel,
    clearLabel,
  }: {
    filters: {
      key: string;
      label: string;
      allLabel: string;
      value: string | null;
      options: { value: string; label: string }[];
      onChange: (value: string | null) => void;
    }[];
    menuLabel: string;
    clearLabel: string;
  }) => (
    <fieldset aria-label={menuLabel}>
      {/* Clears the way the real menu does: one filter at a time. */}
      <button
        type="button"
        onClick={() => filters.forEach((filter) => filter.onChange(null))}
      >
        {clearLabel}
      </button>
      {filters.map((filter) => (
        <select
          key={filter.key}
          aria-label={filter.label}
          value={filter.value ?? ""}
          onChange={(event) => filter.onChange(event.target.value || null)}
        >
          <option value="">{filter.allLabel}</option>
          {filter.options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      ))}
    </fieldset>
  ),
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
  state.canViewPeople = true;
  state.canManageInstitution = false;
});

const schoolId = "school-id" as Id<"schools">;
const campusId = "campus-id" as Id<"campuses">;
const params = Promise.resolve({ locale: "en", orgSlug: "campus" });

test("Abeka only subscribes for institutional admins and keeps the dated snapshot after the week changes", () => {
  const zone = "America/Tegucigalpa";
  const title = "Abeka activity · last 7 days";
  state.useQuery.mockReturnValue({ institutionTimeZone: zone, periods: [] });
  const snapshot = {
    syncedAt: Date.parse("2026-11-12T09:00:00Z"),
    fromDate: "2026-11-06",
    throughDate: "2026-11-12",
    timeZone: zone,
    viewers: 0,
    students: 5,
  };
  const dashboard = (today: string) => (
    <NextIntlClientProvider locale="en" timeZone={zone} messages={messages}>
      <AdminDashboard
        key={today}
        schoolId={schoolId}
        campusId={campusId}
        today={today}
        timeZone={zone}
      />
    </NextIntlClientProvider>
  );
  const view = render(dashboard("2026-11-13"));
  expect(state.useQueries).not.toHaveBeenCalled();
  state.canManageInstitution = true;
  state.useQueries.mockReturnValue({ activity: null });
  view.rerender(dashboard("2026-11-13"));
  expect(screen.queryByRole("heading", { name: title })).toBeNull();
  expect(state.useQueries).toHaveBeenCalledWith({
    activity: { query: api.abeka.getWeeklyActivity, args: { schoolId } },
  });
  state.useQueries.mockReturnValue({
    activity: {
      snapshot,
      lastSyncedAt: snapshot.syncedAt,
      nextSyncAt: Date.parse("2026-11-17T02:00:00Z"),
    },
  });
  view.rerender(dashboard("2026-11-13"));
  expect(
    screen.getByText("0 of 5 synced students viewed at least one lesson"),
  ).toBeTruthy();
  expect(screen.getByText("0%")).toBeTruthy();
  expect(screen.queryByText(/Next scheduled sync:/)).toBeNull();
  const range = "Nov 6 – 12, 2026";
  expect(screen.getByText(range)).toBeTruthy();
  state.useQueries.mockReturnValue({
    activity: {
      snapshot: { ...snapshot, viewers: 4 },
      lastSyncedAt: snapshot.syncedAt,
    },
  });
  view.rerender(dashboard("2026-11-13"));
  expect(screen.getByText("80%")).toBeTruthy();
  view.rerender(dashboard("2026-11-16"));
  expect(screen.getByText(range)).toBeTruthy();
  expect(screen.getByText("80%")).toBeTruthy();
  state.useQueries.mockReturnValue({
    activity: {
      snapshot: { ...snapshot, timeZone: "UTC" },
      lastSyncedAt: snapshot.syncedAt,
      nextSyncAt: Date.parse("2026-11-17T02:00:00Z"),
    },
  });
  view.rerender(dashboard("2026-11-16"));
  expect(
    screen.getByText(
      /The activity summary is generated when a full institution sync/,
    ),
  ).toBeTruthy();
  expect(
    screen.getByText(/Next scheduled sync: Nov 16, 2026.*8:00 PM/),
  ).toBeTruthy();
  expect(screen.queryByText(range)).toBeNull();
  expect(screen.queryByText("80%")).toBeNull();
});

test("checks the administrative role on the server before fetching campus or institution metadata", async () => {
  state.auth.mockResolvedValue({ userId: null });
  await expect(DashboardPage({ params })).rejects.toThrow("/en/sign-in");
  expect(state.fetchQuery).not.toHaveBeenCalled();

  state.auth.mockResolvedValue({
    userId: "user",
    getToken: async () => "token",
  });
  state.fetchQuery.mockResolvedValueOnce({
    role: "teacher",
    canViewPeople: false,
  });
  await expect(DashboardPage({ params })).rejects.toThrow("/en/campus");
  expect(state.fetchQuery).toHaveBeenCalledTimes(1);
  expect(state.fetchQuery).toHaveBeenCalledWith(
    api.organizations.getStaffContext,
    { orgSlug: "campus" },
    { token: "token" },
  );

  state.fetchQuery.mockImplementation((query) => {
    switch (getFunctionName(query)) {
      case "organizations:getStaffContext":
        return { role: "principal", canViewPeople: true };
      case "organizations:getSettingsContext":
        return {
          institution: { _id: schoolId, timeZone: "America/Tegucigalpa" },
        };
      case "organizations:resolveSlug":
        return { type: "campus", _id: campusId, name: "Campus" };
    }
  });
  expect((await DashboardPage({ params })).props).toMatchObject({
    schoolId,
    campusId,
    timeZone: "America/Tegucigalpa",
    today: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
  });
});

test("loads one four-week summary for the campus, preserves zero versus missing data, and hides data after revocation", () => {
  state.useQuery.mockReturnValue({
    institutionTimeZone: "America/Tegucigalpa",
    periods: [
      {
        _id: "period",
        name: "Term",
        startDate: "2026-08-01",
        endDate: "2027-05-31",
      },
    ],
  });
  const summary = {
    timeZone: "America/Tegucigalpa",
    weeks: [
      { weekStart: "2026-10-12", counts: null, refreshedAt: null },
      {
        weekStart: "2026-10-19",
        counts: {
          scheduled: 0,
          completed: 0,
          cancelled: 0,
          noStart: 0,
          other: 0,
        },
        refreshedAt: Date.parse("2026-11-11T09:00:00Z"),
      },
    ],
  };
  state.useQueries.mockReturnValue({ summary });
  const dashboard = () => (
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
      <AdminDashboard
        schoolId={schoolId}
        campusId={campusId}
        today="2026-11-12"
        timeZone="America/Tegucigalpa"
      />
    </NextIntlClientProvider>
  );
  const view = render(dashboard());
  expect(screen.getByRole("heading", { level: 1 }).classList).toContain(
    "sr-only",
  );
  const periodRequest = () => state.useQuery.mock.lastCall!;
  expect(getFunctionName(periodRequest()[0])).toBe("academicSettings:get");
  expect(periodRequest()[1]).toEqual({ schoolId, campusId });
  const expectSummaryRequest = (weekStart: string, weekEnd = "2026-11-09") => {
    const { summary } = state.useQueries.mock.calls.findLast(
      ([q]) => q.summary,
    )![0];
    expect(getFunctionName(summary.query)).toBe(
      "adminSessionDashboard:getWeeklySessions",
    );
    expect(summary.args).toEqual({
      academicPeriodId: "period",
      campusId,
      weekStart,
      weekEnd,
    });
  };
  expectSummaryRequest("2026-10-12");
  expect(screen.getByText("Summary not available")).toBeTruthy();
  expect(
    within(screen.getByRole("row", { name: /Oct 12/ })).getAllByText("—"),
  ).toHaveLength(5);
  expect(
    within(screen.getByRole("row", { name: /Oct 19/ })).getAllByText("0"),
  ).toHaveLength(5);
  const table = screen.getByRole("table");
  const scrollRegion = screen.getByRole("region", {
    name: "Weekly live class sessions",
  });
  expect(scrollRegion.contains(table)).toBe(true);
  expect(scrollRegion.tabIndex).toBe(0);
  const card = screen.getByTestId("chart").closest('[data-slot="card"]');
  expect(card?.contains(table)).toBe(true);
  expect(table.parentElement?.parentElement?.classList).not.toContain("border");
  const indicatorValues = () =>
    Array.from(
      screen
        .getByLabelText("Totals for the selected weeks")
        .querySelectorAll("dd"),
      (node) => node.textContent,
    );
  expect(indicatorValues()).toEqual(["—", "—", "—", "—"]);
  expect(state.chart.mock.lastCall?.[0][0]).toEqual({
    weekStart: "2026-10-12",
    scheduled: null,
    completed: null,
  });
  expect(state.chart.mock.lastCall?.[0][1]).toEqual({
    weekStart: "2026-10-19",
    scheduled: 0,
    completed: 0,
  });
  const refreshedAt = Date.parse("2026-11-11T09:00:00Z");
  const counts = {
    scheduled: 10,
    completed: 5,
    cancelled: 2,
    noStart: 2,
    other: 1,
  };
  state.area.mockClear();
  state.useQueries.mockReturnValue({
    summary: {
      ...summary,
      weeks: [
        { weekStart: "2026-10-12", counts, refreshedAt },
        { weekStart: "2026-10-19", counts, refreshedAt },
        { weekStart: "2026-11-09", counts, refreshedAt },
      ],
    },
  });
  view.rerender(dashboard());
  expectSummaryRequest("2026-10-12");
  expect(indicatorValues()).toEqual(["20", "10", "4", "4"]);
  expect(state.chart.mock.lastCall?.[0]).toEqual([
    { weekStart: "2026-10-12", scheduled: 10, completed: 5 },
    { weekStart: "2026-10-19", scheduled: 10, completed: 5 },
  ]);
  expect(
    state.area.mock.calls.map(([{ dataKey, stackId, connectNulls }]) => [
      dataKey,
      stackId,
      connectNulls,
    ]),
  ).toEqual([
    ["scheduled", undefined, false],
    ["completed", undefined, false],
  ]);
  expect(state.bar).not.toHaveBeenCalled();

  state.useQueries.mockReturnValue({
    summary: new ConvexError("DASHBOARD_READ_BUDGET_EXCEEDED"),
  });
  // The window moves from the card's own actions, not from a page-level bar.
  const weeklyNav = within(
    screen.getByRole("group", { name: "Weekly live class sessions" }),
  );
  expect(
    within(
      screen
        .getByRole("heading", { name: "Weekly live class sessions" })
        .closest<HTMLElement>('[data-slot="card"]')!,
    ).getByRole("group", { name: "Weekly live class sessions" }),
  ).toBeTruthy();
  expect(screen.queryByRole("combobox")).toBeNull();
  fireEvent.click(
    weeklyNav.getByRole("button", { name: "Previous four weeks" }),
  );
  expectSummaryRequest("2026-09-14", "2026-10-12");
  expect(screen.getByRole("alert").textContent).toContain("No partial counts");
  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.queryByLabelText("Totals for the selected weeks")).toBeNull();
  const viewOneWeek = screen.getByRole("button", { name: "View one week" });
  viewOneWeek.focus();
  fireEvent.click(viewOneWeek);
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { name: "Weekly live class sessions" }),
  );
  expectSummaryRequest("2026-10-05", "2026-10-12");
  expect(screen.getByRole("alert").textContent).toContain("No partial counts");
  expect(screen.queryByRole("button", { name: "View one week" })).toBeNull();
  state.useQueries.mockReturnValue({
    summary: { ...summary, weeks: [summary.weeks[1]] },
  });
  fireEvent.click(weeklyNav.getByRole("button", { name: "Next week" }));
  expectSummaryRequest("2026-10-12", "2026-10-19");
  fireEvent.click(weeklyNav.getByRole("button", { name: "Next week" }));
  expectSummaryRequest("2026-10-19", "2026-10-26");
  expect(screen.getByRole("table")).toBeTruthy();

  state.canViewPeople = false;
  state.useQueries.mockClear();
  view.rerender(dashboard());
  expect(periodRequest()[1]).toBe("skip");
  expect(state.useQueries).not.toHaveBeenCalled();
  expect(screen.queryByRole("table")).toBeNull();
});

test("hides confirmed attendance from the dashboard and keeps its component distinguishing unprepared weeks from zero records", () => {
  state.useQuery.mockReturnValue({
    institutionTimeZone: "America/Tegucigalpa",
    periods: [
      {
        _id: "period",
        name: "Term",
        startDate: "2026-08-01",
        endDate: "2027-05-31",
      },
    ],
  });
  const zero = { present: 0, partial: 0, absent: 0, excused: 0 };
  const confirmed = { present: 10, partial: 2, absent: 1, excused: 3 };
  const weeks = (attendance: typeof zero) => [
    { weekStart: "2026-10-12", counts: null, attendance, refreshedAt: 1 },
    {
      weekStart: "2026-10-19",
      counts: null,
      attendance: null,
      refreshedAt: null,
    },
  ];
  state.useQueries.mockReturnValue({
    summary: { timeZone: "America/Bogota", weeks: weeks(confirmed) },
  });
  const intl = (children: ReactNode) => (
    <NextIntlClientProvider
      locale="en"
      timeZone="America/Tegucigalpa"
      messages={messages}
    >
      {children}
    </NextIntlClientProvider>
  );
  render(
    intl(
      <AdminDashboard
        schoolId={schoolId}
        campusId={campusId}
        today="2026-11-12"
        timeZone="America/Tegucigalpa"
      />,
    ),
  );
  expect(
    screen.queryByRole("heading", { name: "Confirmed attendance by week" }),
  ).toBeNull();
  expect(state.bar).not.toHaveBeenCalled();
  expect(
    new Set(state.useQueries.mock.calls.flatMap(([q]) => Object.keys(q))),
  ).toEqual(new Set(["courses", "summary", "review", "people", "recorded"]));
  cleanup();

  const formatWeek = (date: string) => date;
  const view = render(
    intl(<WeeklyAttendance weeks={weeks(zero)} formatWeek={formatWeek} />),
  );
  const card = screen
    .getByRole("heading", { name: "Confirmed attendance by week" })
    .closest<HTMLElement>('[data-slot="card"]')!;
  expect(
    within(card).getByText("Some weeks do not have an attendance summary yet."),
  ).toBeTruthy();
  expect(
    within(card).getByText(
      "Weeks with summaries have no confirmed attendance records.",
    ),
  ).toBeTruthy();
  expect(state.chart).not.toHaveBeenCalled();

  view.rerender(
    intl(<WeeklyAttendance weeks={weeks(confirmed)} formatWeek={formatWeek} />),
  );
  expect(
    within(card).getByText(
      "Weeks marked with * do not have an attendance summary yet.",
    ),
  ).toBeTruthy();
  expect(state.chart.mock.lastCall?.[0]).toEqual([
    { weekStart: "2026-10-12", ...confirmed },
    { weekStart: "2026-10-19" },
  ]);
  expect(state.bar.mock.calls.map(([bar]) => bar.dataKey)).toEqual(
    Object.keys(confirmed),
  );
});

test("queries no data during the first week and trims a short range to the academic period", () => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.setSystemTime(new Date("2026-11-05T12:00:00Z"));
  state.useQuery.mockReturnValue({
    institutionTimeZone: "America/Tegucigalpa",
    periods: [
      {
        _id: "period",
        name: "Term",
        startDate: "2026-11-04",
        endDate: "2027-05-31",
      },
    ],
  });
  state.useQueries.mockReturnValue({
    summary: {
      timeZone: "America/Tegucigalpa",
      weeks: ["2026-11-02", "2026-11-09", "2026-11-16", "2026-11-23"].map(
        (weekStart) => ({ weekStart, counts: null, refreshedAt: null }),
      ),
    },
  });
  const dashboard = (today: string) => (
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
      <AdminDashboard
        schoolId={schoolId}
        today={today}
        timeZone="America/Tegucigalpa"
      />
    </NextIntlClientProvider>
  );
  render(dashboard("2026-11-05"));
  expect(
    state.useQueries.mock.calls.every(([q]) => !q.summary && !q.review),
  ).toBe(true);
  expect(
    screen.getByText("This academic period has no completed weeks yet."),
  ).toBeTruthy();
  expect(screen.queryByRole("table")).toBeNull();

  vi.setSystemTime(new Date("2026-11-12T12:00:00Z"));
  fireEvent(window, new Event("focus"));
  expect(
    state.useQueries.mock.calls.findLast(([q]) => q.summary)?.[0].summary.args,
  ).toEqual({
    academicPeriodId: "period",
    weekStart: "2026-11-02",
    weekEnd: "2026-11-09",
  });
  expect(screen.getAllByRole("row")).toHaveLength(2);
  expect(screen.queryByRole("row", { name: /Nov 9/ })).toBeNull();
  for (const group of [
    "Weekly live class sessions",
    "Classes requiring review",
  ])
    expect(
      within(
        screen.getByRole("group", { name: group }),
      ).getByRole<HTMLButtonElement>("button", { name: "Previous four weeks" })
        .disabled,
    ).toBe(true);
});

test("reactively shows scoped online accounts by role, and active courses with calendar progress in one period card", () => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.setSystemTime(new Date("2026-11-12T12:00:00Z"));
  state.useQuery.mockReturnValue({
    institutionTimeZone: "America/Tegucigalpa",
    periods: [
      {
        _id: "period",
        name: "Term",
        startDate: "2026-11-01",
        endDate: "2026-11-13",
      },
    ],
  });
  type Role = { role: string; online: number; total: number };
  let people:
    | { online: number; total: number; roles: Role[] }
    | Error
    | undefined;
  state.useQueries.mockImplementation((requests) =>
    requests.courses
      ? {
          courses: [
            { classId: "current", name: "Current course", isActive: true },
            { classId: "inactive", name: "Inactive course", isActive: false },
          ],
        }
      : requests.people
        ? { people }
        : {},
  );
  const dashboard = (today: string) => (
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
      <AdminDashboard
        schoolId={schoolId}
        campusId={campusId}
        today={today}
        timeZone="America/Tegucigalpa"
      />
    </NextIntlClientProvider>
  );
  const view = render(dashboard("2026-11-12"));
  const periodCard = within(
    screen
      .getByRole("heading", { name: "Current period" })
      .closest<HTMLElement>('[data-slot="card"]')!,
  );
  const term = (label: string) =>
    periodCard.getByText(label, { selector: "dt" }).nextElementSibling
      ?.textContent;
  expect(term("Active courses")).toBe("1");
  expect(term("Time left")).toBe("1 day");
  expect(periodCard.getByText("Term · End date: Nov 13, 2026")).toBeTruthy();
  const period = periodCard.getByRole("progressbar", {
    name: "Calendar progress for the period",
  });
  expect(period.getAttribute("aria-valuenow")).toBe("91");
  const request = state.useQueries.mock.calls.find(([q]) => q.people)?.[0]
    .people;
  expect(getFunctionName(request.query)).toBe(
    getFunctionName(api.adminSessionDashboard.getPeopleSnapshot),
  );
  expect(request.args).toEqual({ schoolId, campusId });
  expect(screen.getByText("Loading…")).toBeTruthy();
  people = {
    online: 2,
    total: 10,
    roles: [
      { role: "principal", online: 0, total: 1 },
      { role: "teacher", online: 1, total: 3 },
      { role: "student", online: 1, total: 6 },
    ],
  };
  view.rerender(dashboard("2026-11-12"));
  expect(screen.getByText("2 of 10").getAttribute("aria-live")).toBe("polite");
  const byRole = () =>
    Array.from(
      screen.getByLabelText("Online users by role").querySelectorAll("div"),
      (row) => row.textContent,
    );
  expect(byRole()).toEqual([
    "Principals0 of 1",
    "Teachers1 of 3",
    "Students1 of 6",
  ]);
  expect(screen.queryByText(/Checked at/)).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Refresh online users" }),
  ).toBeNull();
  people = {
    online: 3,
    total: 10,
    roles: [
      { role: "principal", online: 1, total: 1 },
      { role: "teacher", online: 1, total: 3 },
      { role: "student", online: 1, total: 6 },
    ],
  };
  vi.setSystemTime(new Date("2026-11-15T12:00:00Z"));
  fireEvent(window, new Event("focus"));
  view.rerender(dashboard("2026-11-15"));
  expect(screen.getByText("3 of 10")).toBeTruthy();
  expect(byRole()[0]).toBe("Principals1 of 1");
  expect(
    screen
      .getByRole("progressbar", { name: "Users online" })
      .getAttribute("aria-valuenow"),
  ).toBe("30");
  expect(term("Time left")).toBe("0 days");
  expect(period.getAttribute("aria-valuenow")).toBe("100");
  people = { online: 0, total: 0, roles: [] };
  view.rerender(dashboard("2026-11-15"));
  expect(screen.getByText("0 of 0")).toBeTruthy();
  expect(
    screen.queryByRole("progressbar", { name: "Users online" }),
  ).toBeNull();
  expect(screen.queryByLabelText("Online users by role")).toBeNull();
  people = new ConvexError("DASHBOARD_READ_BUDGET_EXCEEDED");
  view.rerender(dashboard("2026-11-15"));
  expect(screen.getByText("Count unavailable")).toBeTruthy();
  expect(screen.queryByText("0 of 0")).toBeNull();
});

test("review pagination can advance past an empty filtered page and return to it", () => {
  const row = {
    scheduleId: "pending-session",
    className: "Pending science class",
    start: Date.parse("2026-11-02T14:00Z"),
    end: Date.parse("2026-11-02T15:00Z"),
    roomName: "science-room",
    reason: "reportPending",
  };
  state.useQueries.mockImplementation(({ review }) => ({
    review: {
      timeZone: "America/Tegucigalpa",
      rows: review.args.cursor ? [row] : [],
      nextCursor: review.args.cursor ? null : "after-filtered-rows",
    },
  }));
  render(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
      <AdminSessionReview
        scope={{
          academicPeriodId: "period" as Id<"academicPeriods">,
          weekStart: "2026-10-19",
          weekEnd: "2026-11-16",
        }}
        focusFallback={{ current: null }}
      />
    </NextIntlClientProvider>,
  );
  expect(
    screen.getByText(messages.adminDashboard.reviewEmptyPage),
  ).toBeTruthy();
  expect(screen.queryByText(messages.adminDashboard.reviewEmpty)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  expect(state.useQueries.mock.lastCall?.[0].review.args.cursor).toBe(
    "after-filtered-rows",
  );
  expect(screen.getByText(row.className)).toBeTruthy();
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Next" }).disabled,
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Previous" }));
  expect(state.useQueries.mock.lastCall?.[0].review.args.cursor).toBeNull();
  expect(
    screen.getByText(messages.adminDashboard.reviewEmptyPage),
  ).toBeTruthy();
});

test("moves the weekly summary and review windows independently and only reads session detail when opened", () => {
  state.useQuery.mockReturnValue({
    institutionTimeZone: "America/Tegucigalpa",
    periods: [
      {
        _id: "period",
        name: "Term",
        startDate: "2026-08-01",
        endDate: "2027-05-31",
      },
    ],
  });
  let overBudget = false;
  state.useQueries.mockImplementation((requests) => ({
    ...(requests.courses
      ? { courses: [{ classId: "science", name: "Science", isActive: true }] }
      : {}),
    ...(requests.summary
      ? {
          summary: overBudget
            ? new ConvexError("DASHBOARD_READ_BUDGET_EXCEEDED")
            : {
                timeZone: "America/Tegucigalpa",
                weeks: [
                  {
                    weekStart: requests.summary.args.weekStart,
                    refreshedAt: 1,
                    counts: null,
                  },
                ],
              },
        }
      : {}),
    ...(requests.review
      ? {
          review: {
            timeZone: "America/Tegucigalpa",
            rows: [
              {
                scheduleId: "class-session",
                className: "Science",
                start: Date.parse("2026-11-02T14:00:00Z"),
                end: Date.parse("2026-11-02T15:00:00Z"),
                roomName: "science-room",
                reason: "reportPending",
              },
            ],
            nextCursor: "second-page",
          },
        }
      : {}),
  }));
  const dashboard = () => (
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
      <AdminDashboard
        schoolId={schoolId}
        campusId={campusId}
        today="2026-11-12"
        timeZone="America/Tegucigalpa"
      />
    </NextIntlClientProvider>
  );
  const view = render(dashboard());
  const lastRequest = (name: string) =>
    state.useQueries.mock.calls.findLast(([query]) => query[name])?.[0];
  const window = (weekStart: string, weekEnd: string) => ({
    academicPeriodId: "period",
    campusId,
    weekStart,
    weekEnd,
  });
  const reviewCard = within(
    screen
      .getByRole("heading", { name: "Classes requiring review" })
      .closest<HTMLElement>('[data-slot="card"]')!,
  );
  const weeklyNav = within(
    screen.getByRole("group", { name: "Weekly live class sessions" }),
  );
  const reviewNav = within(
    screen.getByRole("group", { name: "Classes requiring review" }),
  );
  expect(lastRequest("review")?.review.args).toEqual({
    ...window("2026-10-12", "2026-11-09"),
    cursor: null,
  });
  expect(
    reviewCard.getByText("Class report pending", { exact: false }),
  ).toBeTruthy();
  expect(state.useQueries.mock.calls.every(([q]) => !q.record)).toBe(true);
  fireEvent.click(reviewCard.getByRole("button", { name: "Review" }));
  expect(screen.getByRole("dialog", { name: "Science" })).toBeTruthy();
  expect(lastRequest("record")?.record.args).toEqual({
    academicPeriodId: "period",
    campusId,
    scheduleId: "class-session",
  });
  const stableRequests = ["summary", "review", "record"].map(lastRequest);
  view.rerender(dashboard());
  ["summary", "review", "record"].forEach((name, index) => {
    expect(lastRequest(name)).toBe(stableRequests[index]);
  });
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(reviewCard.getByRole("button", { name: "Next" }));
  expect(lastRequest("review")?.review.args.cursor).toBe("second-page");

  // Reviewing older classes leaves the weekly chart where it was, and back.
  fireEvent.click(
    reviewNav.getByRole("button", { name: "Previous four weeks" }),
  );
  expect(lastRequest("review")?.review.args).toEqual({
    ...window("2026-09-14", "2026-10-12"),
    cursor: null,
  });
  expect(lastRequest("summary")?.summary.args).toEqual(
    window("2026-10-12", "2026-11-09"),
  );
  expect(reviewNav.getByText("Sep 14 – Oct 11, 2026")).toBeTruthy();
  expect(weeklyNav.getByText("Oct 12 – Nov 8, 2026")).toBeTruthy();
  fireEvent.click(
    weeklyNav.getByRole("button", { name: "Previous four weeks" }),
  );
  fireEvent.click(
    weeklyNav.getByRole("button", { name: "Previous four weeks" }),
  );
  expect(lastRequest("summary")?.summary.args).toEqual(
    window("2026-08-17", "2026-09-14"),
  );
  expect(lastRequest("review")?.review.args).toEqual({
    ...window("2026-09-14", "2026-10-12"),
    cursor: null,
  });

  overBudget = true;
  view.rerender(dashboard());
  overBudget = false;
  fireEvent.click(screen.getByRole("button", { name: "View one week" }));
  expect(lastRequest("summary")?.summary.args).toEqual(
    window("2026-09-07", "2026-09-14"),
  );
  expect(weeklyNav.getByRole("button", { name: "Next week" })).toBeTruthy();
  expect(
    reviewNav.getByRole("button", { name: "Next four weeks" }),
  ).toBeTruthy();
  expect(lastRequest("review")?.review.args).toMatchObject(
    window("2026-09-14", "2026-10-12"),
  );
});

test("pages academic progress from the card actions and opens every course in a sortable dialog", async () => {
  state.canManageInstitution = true;
  state.useQuery.mockReturnValue({
    institutionTimeZone: "America/Tegucigalpa",
    periods: [
      {
        _id: "period",
        name: "Term",
        startDate: "2026-08-01",
        endDate: "2027-05-31",
      },
    ],
  });
  const courses = [
    { classId: "science", name: "Science" },
    { classId: "math", name: "Math" },
    { classId: "history", name: "History" },
  ];
  const progress = (classId: string) => ({
    classId,
    lessons:
      classId === "math"
        ? null
        : { taughtLessons: classId === "science" ? 4 : 2, totalLessons: 5 },
    timetable:
      classId === "history"
        ? null
        : {
            elapsedMs: classId === "science" ? 9_000_000 : 18_000_000,
            totalMs: 36_000_000,
          },
  });
  state.useQueries.mockImplementation(
    ({ courses: picker, progress: page, activity }) =>
      picker
        ? { courses }
        : activity
          ? {
              activity: {
                snapshot: null,
                lastSyncedAt: null,
                nextSyncAt: null,
              },
            }
          : { progress: page?.args.classIds.map(progress) },
  );
  const dashboard = () => (
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
      <AdminDashboard
        schoolId={schoolId}
        campusId={campusId}
        today="2026-11-12"
        timeZone="America/Tegucigalpa"
      />
    </NextIntlClientProvider>
  );
  const view = render(dashboard());
  const request = () =>
    state.useQueries.mock.calls.findLast(([q]) => q.progress)?.[0];
  const card = screen
    .getByRole("heading", { name: "Academic progress by course" })
    .closest<HTMLElement>('[data-slot="card"]')!;
  const actions = within(
    card.querySelector<HTMLElement>('[data-slot="card-action"]')!,
  );
  // Abeka takes the place confirmed attendance had, beside academic progress.
  const abeka = screen
    .getByRole("heading", { name: "Abeka activity · last 7 days" })
    .closest('[data-slot="card"]')!;
  expect(abeka.parentElement).toBe(card.parentElement);
  expect(abeka.nextElementSibling).toBe(card);

  expect(request()?.progress.args).toEqual({
    academicPeriodId: "period",
    campusId,
    today: "2026-11-12",
    classIds: ["history", "math"],
  });
  const initial = request();
  view.rerender(dashboard());
  expect(request()).toBe(initial);
  expect(
    within(card)
      .getByRole("progressbar", { name: "Confirmed lessons" })
      .getAttribute("aria-valuetext"),
  ).toBe("2 of 5 · 40%");
  expect(
    within(card)
      .getByRole("progressbar", { name: "Scheduled time elapsed" })
      .getAttribute("aria-valuetext"),
  ).toBe("5 of 10 h · 50%");
  expect(within(card).getAllByText("Summary not available")).toHaveLength(2);
  expect(actions.getByText("Page 1 of 2")).toBeTruthy();
  fireEvent.click(actions.getByRole("button", { name: "Next" }));
  expect(request()?.progress.args.classIds).toEqual(["science"]);
  expect(actions.getByText("Page 2 of 2")).toBeTruthy();

  let fail = false;
  state.convexQuery.mockImplementation(async (_query, args) => {
    if (fail && args.classIds.includes("science"))
      throw new ConvexError("DASHBOARD_READ_BUDGET_EXCEEDED");
    return args.classIds.map(progress);
  });
  const open = actions.getByRole("button", { name: "View all courses" });
  expect(open.classList).toContain("cursor-pointer");
  const reactiveCalls = state.useQueries.mock.calls.length;
  fireEvent.click(open);
  // Checked before the reads settle, so the loading status is still there.
  const dialog = within(
    screen.getByRole("dialog", { name: "Academic progress by course" }),
  );
  // The card stays as it was, on the page the admin left it.
  expect(within(card).getByText("Page 2 of 2")).toBeTruthy();
  expect(card.parentElement?.contains(dialog.getByRole("table"))).toBe(false);
  expect(dialog.getByRole("status").textContent).toBe("Loaded 0 of 3 courses");
  await act(async () => {});
  // Point-in-time reads in pairs: no subscription per pair of courses.
  expect(state.convexQuery.mock.calls.map(([, args]) => args)).toEqual([
    {
      academicPeriodId: "period",
      campusId,
      today: "2026-11-12",
      classIds: ["history", "math"],
    },
    {
      academicPeriodId: "period",
      campusId,
      today: "2026-11-12",
      classIds: ["science"],
    },
  ]);
  expect(
    state.useQueries.mock.calls
      .slice(reactiveCalls)
      .every(([q]) => !q.progress),
  ).toBe(true);
  expect(dialog.queryByRole("status")).toBeNull();
  const table = within(dialog.getByRole("table"));
  const order = () =>
    table
      .getAllByRole("row")
      .slice(1)
      .map((row) => row.firstElementChild?.textContent);
  expect(order()).toEqual(["History", "Math", "Science"]);
  fireEvent.click(table.getByRole("button", { name: "Confirmed lessons" }));
  expect(order()).toEqual(["History", "Science", "Math"]);
  fireEvent.click(table.getByRole("button", { name: "Confirmed lessons" }));
  expect(order()).toEqual(["Science", "History", "Math"]);
  fireEvent.click(
    table.getByRole("button", { name: "Scheduled time elapsed" }),
  );
  expect(order()).toEqual(["Science", "Math", "History"]);
  fireEvent.click(table.getByRole("button", { name: "Course" }));
  expect(order()).toEqual(["History", "Math", "Science"]);

  fireEvent.click(dialog.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(actions.getByText("Page 2 of 2")).toBeTruthy();
  fail = true;
  state.convexQuery.mockClear();
  // Reopening reads again instead of keeping a stale table.
  fireEvent.click(open);
  await act(async () => {});
  expect(state.convexQuery).toHaveBeenCalledTimes(2);
  const reopened = within(screen.getByRole("dialog"));
  expect(reopened.getByRole("alert").textContent).toBe(
    "Course progress could not be loaded.",
  );
  expect(
    within(reopened.getByRole("table"))
      .getAllByRole("row")
      .find((row) => row.textContent?.startsWith("Science"))?.textContent,
  ).toBe("Science——");
});

test("previews the newest recorded classes and opens a cursor-paged library dialog that plays a class", async () => {
  state.useQuery.mockReturnValue({
    institutionTimeZone: "America/Tegucigalpa",
    periods: [
      {
        _id: "period",
        name: "Term",
        startDate: "2026-08-01",
        endDate: "2027-05-31",
      },
    ],
  });
  // Recorded lengths: minutes, hours and minutes, unreported, seconds, hours.
  const lengths = [50 * 60_000, 75 * 60_000, null, 45_000, 3_600_000];
  const recording = (index: number) => ({
    scheduleId: `recorded-${index}`,
    className: `Course ${index}`,
    start: Date.parse("2026-11-11T14:00:00Z") - index * 86_400_000,
    end: Date.parse("2026-11-11T15:00:00Z") - index * 86_400_000,
    durationMs: lengths[index],
  });
  let pages: Record<string, unknown> = {
    first: {
      timeZone: "America/Tegucigalpa",
      rows: [0, 1, 2, 3].map(recording),
      nextCursor: "page-2",
    },
    "page-2": {
      timeZone: "America/Tegucigalpa",
      rows: [recording(4)],
      nextCursor: null,
    },
  };
  state.useQueries.mockImplementation(({ recorded }) =>
    recorded ? { recorded: pages[recorded.args.cursor ?? "first"] } : {},
  );
  const view = render(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
      <AdminDashboard
        schoolId={schoolId}
        campusId={campusId}
        today="2026-11-12"
        timeZone="America/Tegucigalpa"
      />
    </NextIntlClientProvider>,
  );
  const lastArgs = () =>
    state.useQueries.mock.calls.findLast(([q]) => q.recorded)?.[0].recorded
      .args;
  expect(
    getFunctionName(
      state.useQueries.mock.calls.findLast(([q]) => q.recorded)?.[0].recorded
        .query,
    ),
  ).toBe("adminSessionDashboard:listRecordedSessions");
  expect(lastArgs()).toEqual({
    academicPeriodId: "period",
    campusId,
    cursor: null,
  });
  const card = screen
    .getByRole("heading", { name: "Recorded classes" })
    .closest<HTMLElement>('[data-slot="card"]')!;
  const metrics = card.parentElement!;
  const preview = within(card).getAllByRole("button", { name: /^Watch / });
  // Institution time; ICU picks the (thin, no-break) spaces around the range.
  const at = (day: string) =>
    new RegExp(`^Watch Course \\d, ${day}, 2026, 8:00\\s–\\s9:00\\sAM$`);
  expect(preview.map((button) => button.getAttribute("aria-label"))).toEqual([
    expect.stringMatching(at("Nov 11")),
    expect.stringMatching(at("Nov 10")),
    expect.stringMatching(at("Nov 9")),
  ]);
  expect(preview[0].getAttribute("aria-label")).toContain("Course 0");
  fireEvent.click(preview[1]);
  expect(await screen.findByText("Playing Course 1")).toBeTruthy();
  expect(state.player.mock.lastCall?.[0]).toMatchObject({
    scheduleId: "recorded-1",
    title: "Course 1",
    scheduledStart: recording(1).start,
    scheduledEnd: recording(1).end,
    timeZone: "America/Tegucigalpa",
    open: true,
  });
  expect(state.player.mock.lastCall?.[0].recordings).toBeUndefined();
  act(() => state.player.mock.lastCall?.[0].onOpenChange(false));
  expect(screen.queryByText("Playing Course 1")).toBeNull();

  const open = within(card).getByRole("button", {
    name: "View all recorded classes",
  });
  expect(open.classList).toContain("cursor-pointer");
  fireEvent.click(open);
  const dialog = within(
    screen.getByRole("dialog", { name: "Recorded classes" }),
  );
  // The card keeps its place and its preview while the library is open.
  expect(card.parentElement).toBe(metrics);
  expect(within(card).getAllByText(/^Course \d$/)).toHaveLength(3);
  expect(lastArgs()?.cursor).toBeNull();
  const rows = () =>
    within(dialog.getByRole("table"))
      .getAllByRole("row")
      .slice(1)
      .map((row) => row.firstElementChild?.textContent);
  expect(rows()).toEqual(["Course 0", "Course 1", "Course 2", "Course 3"]);
  const durations = () =>
    within(dialog.getByRole("table"))
      .getAllByRole("row")
      .slice(1)
      .map((row) => row.children[2]?.textContent);
  expect(dialog.getByRole("columnheader", { name: "Duration" })).toBeTruthy();
  expect(durations()).toEqual([
    "50 min",
    "1 hr 15 min",
    "—Length not reported",
    "45 sec",
  ]);
  expect(dialog.getByText("Page 1")).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Go to next page" }));
  expect(lastArgs()?.cursor).toBe("page-2");
  expect(rows()).toEqual(["Course 4"]);
  expect(durations()).toEqual(["1 hr"]);
  fireEvent.click(dialog.getByRole("button", { name: at("Nov 7") }));
  expect(await screen.findByText("Playing Course 4")).toBeTruthy();
  // Paging away must not close the class being watched.
  fireEvent.click(dialog.getByRole("button", { name: "Go to previous page" }));
  expect(lastArgs()?.cursor).toBeNull();
  expect(screen.getByText("Playing Course 4")).toBeTruthy();
  act(() => state.player.mock.lastCall?.[0].onOpenChange(false));
  fireEvent.click(dialog.getByRole("button", { name: "Go to next page" }));
  fireEvent.click(dialog.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  // Reopening starts again from the newest classes.
  fireEvent.click(open);
  expect(lastArgs()?.cursor).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));

  const rerender = () =>
    view.rerender(
      <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
        <AdminDashboard
          schoolId={schoolId}
          campusId={campusId}
          today="2026-11-12"
          timeZone="America/Tegucigalpa"
        />
      </NextIntlClientProvider>,
    );
  pages = {
    first: { timeZone: "America/Tegucigalpa", rows: [], nextCursor: "older" },
  };
  rerender();
  expect(within(card).getByRole("status").textContent).toBe(
    "None of the latest recordings belongs to these courses. Open “View all recorded classes” to look further back.",
  );
  pages = {
    first: { timeZone: "America/Tegucigalpa", rows: [], nextCursor: null },
  };
  rerender();
  expect(within(card).getByRole("status").textContent).toBe(
    "No classes have been recorded in this period yet.",
  );
  pages = { first: new ConvexError("DASHBOARD_READ_BUDGET_EXCEEDED") };
  rerender();
  expect(within(card).getByRole("alert").textContent).toBe(
    "Recorded classes could not be loaded.",
  );
});

test("filters the recorded library like the classes list and reads past pages the filters emptied", () => {
  state.useQuery.mockReturnValue({
    institutionTimeZone: "America/Tegucigalpa",
    periods: [
      {
        _id: "period",
        name: "Term",
        startDate: "2026-08-01",
        endDate: "2027-05-31",
      },
    ],
  });
  const row = (index: number, className: string) => ({
    scheduleId: `recorded-${index}`,
    className,
    start: Date.parse("2026-10-14T14:00:00Z") - index * 86_400_000,
    end: Date.parse("2026-10-14T15:00:00Z") - index * 86_400_000,
  });
  const page = (rows: ReturnType<typeof row>[], nextCursor: string | null) => ({
    timeZone: "America/Tegucigalpa",
    rows,
    nextCursor,
  });
  // Keyed by the filters sent and the cursor.
  const pages: Record<string, unknown> = {
    "{}@null": page([row(0, "Math"), row(1, "Science")], null),
    '{"gradeCode":"7"}@null': page([], "grade-7-more"),
    '{"gradeCode":"7"}@grade-7-more': page([row(0, "Math")], null),
    '{"gradeCode":"7","month":"2026-09"}@null': page([], null),
  };
  state.useQueries.mockImplementation(({ recorded, options }) => {
    if (options)
      return {
        options: {
          courses: [
            { value: "math", label: "Math" },
            { value: "science", label: "Science" },
          ],
          grades: [{ value: "7", label: "Grade 7" }],
          teachers: [],
        },
      };
    if (!recorded) return {};
    const { cursor, ...args } = recorded.args;
    const filters = Object.fromEntries(
      Object.entries(args).filter(
        ([key]) => key !== "academicPeriodId" && key !== "campusId",
      ),
    );
    return { recorded: pages[`${JSON.stringify(filters)}@${cursor}`] };
  });
  render(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
      <AdminDashboard
        schoolId={schoolId}
        campusId={campusId}
        today="2026-11-12"
        timeZone="America/Tegucigalpa"
      />
    </NextIntlClientProvider>,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "View all recorded classes" }),
  );
  const dialog = within(
    screen.getByRole("dialog", { name: "Recorded classes" }),
  );
  const optionsRequest = state.useQueries.mock.calls.findLast(
    ([q]) => q.options,
  )?.[0].options;
  expect(getFunctionName(optionsRequest.query)).toBe(
    "adminSessionDashboard:listRecordedFilters",
  );
  expect(optionsRequest.args).toEqual({ academicPeriodId: "period", campusId });
  const choices = (name: string) =>
    within(dialog.getByRole("combobox", { name }))
      .getAllByRole("option")
      .map((option) => option.textContent);
  expect(
    within(dialog.getByRole("group", { name: "Filters" }))
      .getAllByRole("combobox")
      .map((select) => select.getAttribute("aria-label")),
  ).toEqual(["Course", "Grade", "Month"]); // No teacher to choose: no filter.
  expect(choices("Course")).toEqual(["All courses", "Math", "Science"]);
  expect(choices("Grade")).toEqual(["All grades", "Grade 7"]);
  // Months of the period so far, newest first.
  expect(choices("Month")).toEqual([
    "All months",
    "November 2026",
    "October 2026",
    "September 2026",
    "August 2026",
  ]);
  const lastArgs = () =>
    state.useQueries.mock.calls.findLast(([q]) => q.recorded)?.[0].recorded
      .args;
  const rows = () =>
    within(dialog.getByRole("table"))
      .getAllByRole("row")
      .slice(1)
      .map((row) => row.firstElementChild?.textContent);
  expect(rows()).toEqual(["Math", "Science"]);

  fireEvent.change(dialog.getByRole("combobox", { name: "Grade" }), {
    target: { value: "7" },
  });
  // The first page held no grade 7 class: the table reads on to the match.
  expect(lastArgs()).toEqual({
    academicPeriodId: "period",
    campusId,
    gradeCode: "7",
    cursor: "grade-7-more",
  });
  expect(rows()).toEqual(["Math"]);
  expect(dialog.getByText("Page 1")).toBeTruthy();
  expect(
    dialog.getByRole("button", { name: "Go to previous page" }),
  ).toHaveProperty("disabled", true);

  fireEvent.change(dialog.getByRole("combobox", { name: "Month" }), {
    target: { value: "2026-09" },
  });
  expect(lastArgs()).toMatchObject({ month: "2026-09", cursor: null });
  expect(
    dialog.getByText("No recorded classes match these filters."),
  ).toBeTruthy();

  fireEvent.click(dialog.getByRole("button", { name: "Clear filters" }));
  expect(lastArgs()).toEqual({
    academicPeriodId: "period",
    campusId,
    cursor: null,
  });
  expect(rows()).toEqual(["Math", "Science"]);
});

test("refreshes progress at institutional midnight without changing query args during the same day", () => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.setSystemTime(new Date("2026-11-13T05:58:00Z"));
  state.useQuery.mockReturnValue({
    institutionTimeZone: "America/Tegucigalpa",
    periods: [
      {
        _id: "period",
        name: "Term",
        startDate: "2026-08-01",
        endDate: "2027-05-31",
      },
    ],
  });
  const courses = [{ classId: "science", name: "Science" }];
  state.useQueries.mockImplementation((requests) =>
    requests.courses ? { courses } : {},
  );
  render(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
      <AdminDashboard
        schoolId={schoolId}
        today="2026-11-12"
        timeZone="America/Tegucigalpa"
      />
    </NextIntlClientProvider>,
  );
  const request = () =>
    state.useQueries.mock.calls.findLast(([q]) => q.progress)?.[0];
  const initial = request();
  expect(initial?.progress.args.today).toBe("2026-11-12");
  act(() => vi.advanceTimersByTime(60_000));
  expect(request()).toBe(initial);
  act(() => vi.advanceTimersByTime(60_000));
  expect(request()?.progress.args.today).toBe("2026-11-13");
  vi.setSystemTime(new Date("2026-11-14T06:01:00Z"));
  fireEvent(window, new Event("focus"));
  expect(request()?.progress.args.today).toBe("2026-11-14");
});

test("recomputes the day and closed weeks when the institution changes its timezone", () => {
  vi.useFakeTimers({
    toFake: [
      "Date",
      "setInterval",
      "clearInterval",
      "setTimeout",
      "clearTimeout",
    ],
  });
  vi.setSystemTime(new Date("2026-11-16T05:30:00Z"));
  const periods = [
    {
      _id: "period",
      name: "Term",
      startDate: "2026-08-01",
      endDate: "2027-05-31",
    },
  ];
  const mockSettings = (institutionTimeZone: string | null) =>
    state.useQuery.mockReturnValue({
      periods,
      institutionTimeZone,
      timeZone: "America/Bogota",
    });
  state.useQueries.mockImplementation((requests) =>
    requests.courses
      ? { courses: [{ classId: "science", name: "Science" }] }
      : {},
  );
  const dashboard = () => (
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
      <AdminDashboard
        schoolId={schoolId}
        campusId={campusId}
        today="2026-11-16"
        timeZone="America/Bogota"
      />
    </NextIntlClientProvider>
  );
  mockSettings("America/Bogota");
  const view = render(dashboard());
  const lastArgs = (key: string) =>
    state.useQueries.mock.calls.findLast(([q]) => q[key])?.[0][key].args;
  expect(lastArgs("summary").weekEnd).toBe("2026-11-16");
  expect(lastArgs("progress").today).toBe("2026-11-16");

  mockSettings("America/Tegucigalpa");
  state.useQueries.mockClear();
  view.rerender(dashboard());
  act(() => vi.advanceTimersByTime(0));
  expect(lastArgs("summary").weekEnd).toBe("2026-11-09");
  expect(lastArgs("progress").today).toBe("2026-11-15");
  expect(
    state.useQueries.mock.calls.every(
      ([q]) => !q.summary || q.summary.args.weekEnd === "2026-11-09",
    ),
  ).toBe(true);

  mockSettings(null);
  state.useQueries.mockClear();
  view.rerender(dashboard());
  expect(state.useQueries).not.toHaveBeenCalled();
  expect(state.useQuery.mock.lastCall?.[1]).toEqual({ schoolId, campusId });
});
