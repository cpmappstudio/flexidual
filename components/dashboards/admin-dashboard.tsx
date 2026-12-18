"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { useQueries, useQuery, type RequestForQueries } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { CalendarDays, ChevronLeft, ChevronRight, Users } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import {
  Area,
  Bar,
  CartesianGrid,
  ComposedChart,
  XAxis,
  YAxis,
} from "recharts";
import { CalendarProviderMark } from "@/components/calendar/calendar-provider-mark";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { DataTable } from "@/components/table/data-table";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useStaffAccess } from "@/hooks/use-staff-access";
import { DASHBOARD_WINDOW_DAYS } from "@/lib/academic-settings";
import {
  addCivilDays,
  civilDayNumber,
  isValidTimeZone,
  mondayOfCivilWeek,
  todayInTimeZone,
} from "@/lib/time-zone";
import { cn } from "@/lib/utils";
import { AdminCourseProgress } from "./admin-course-progress";
import { AdminRecordedSessions } from "./admin-recorded-sessions";
import { AdminSessionReview } from "./admin-session-review";
import { DashboardCard, MetricCard } from "./dashboard-card";

const indicators = ["scheduled", "completed", "cancelled", "noStart"] as const;
const sessionColors = {
  scheduled: "var(--chart-2)",
  completed: "var(--chart-1)",
};
const attendanceColors = {
  present: "var(--chart-1)",
  partial: "var(--chart-2)",
  absent: "var(--chart-5)",
  excused: "var(--chart-3)",
};
const attendanceStatuses = Object.keys(
  attendanceColors,
) as (keyof typeof attendanceColors)[];
const fields = [...indicators, "other"] as const;
const periodQuery = api.academicSettings.get;
const summaryQuery = api.adminSessionDashboard.getWeeklySessions;
const peopleQuery = api.adminSessionDashboard.getPeopleSnapshot;
const coursesQuery = api.adminSessionDashboard.listCourses;

type Scope = {
  schoolId: Id<"schools">;
  campusId?: Id<"campuses">;
};
type CourseScope = {
  academicPeriodId: Id<"academicPeriods">;
  campusId?: Id<"campuses">;
};
type Period = NonNullable<
  FunctionReturnType<typeof periodQuery>
>["periods"][number];
type Week = FunctionReturnType<typeof summaryQuery>["weeks"][number];
type Courses = FunctionReturnType<typeof coursesQuery>;

function AbekaWeeklyMetric({
  schoolId,
  timeZone,
}: {
  schoolId: Id<"schools">;
  timeZone: string;
}) {
  const t = useTranslations("adminDashboard.abekaActivity");
  const format = useFormatter();
  const requests = useMemo(
    () => ({
      activity: { query: api.abeka.getWeeklyActivity, args: { schoolId } },
    }),
    [schoolId],
  );
  const { activity } = useQueries(requests) as {
    activity?: FunctionReturnType<typeof api.abeka.getWeeklyActivity> | Error;
  };
  if (!activity || activity instanceof Error) return null;
  const snapshot = activity.snapshot;
  const current = snapshot?.timeZone === timeZone ? snapshot : null;
  const syncedAt = current?.syncedAt ?? activity.lastSyncedAt;
  const share =
    current && current.students > 0 ? current.viewers / current.students : null;
  return (
    <MetricCard
      title={t("title")}
      icon={
        <CalendarProviderMark
          sessionType="abeka"
          className="size-6"
          sizes="24px"
        />
      }
    >
      <div className="flex items-center gap-3 sm:gap-5">
        {share !== null && (
          <div className="relative grid size-20 shrink-0 place-items-center">
            <svg
              aria-hidden="true"
              viewBox="0 0 80 80"
              className="absolute inset-0 size-full -rotate-90"
              fill="none"
              strokeWidth={7}
            >
              <circle
                cx={40}
                cy={40}
                r={35}
                className="stroke-muted-foreground/20"
              />
              <circle
                cx={40}
                cy={40}
                r={35}
                pathLength={100}
                strokeDasharray={`${share * 100} 100`}
                stroke="#92278f"
              />
            </svg>
            <span className="text-sm font-semibold tabular-nums">
              {format.number(share, {
                style: "percent",
                maximumFractionDigits: 1,
              })}
            </span>
          </div>
        )}
        <div className="min-w-0 space-y-1.5">
          <p className="text-xs text-muted-foreground">{t("scope")}</p>
          {current && (
            <p className="text-xs text-muted-foreground">
              {format.dateTimeRange(
                new Date(current.fromDate),
                new Date(current.throughDate),
                { timeZone: "UTC", dateStyle: "medium" },
              )}
            </p>
          )}
          {current && share !== null ? (
            <p className="text-sm font-semibold tabular-nums sm:text-base">
              {t("viewers", {
                viewers: current.viewers,
                students: current.students,
              })}
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">{t("pending")}</p>
          )}
          {syncedAt !== null && (
            <p className="text-xs text-muted-foreground">
              {t(current ? "summarySync" : "lastSync", {
                date: format.dateTime(syncedAt, {
                  dateStyle: "medium",
                  timeStyle: "short",
                  timeZone,
                }),
              })}
            </p>
          )}
          {!current && activity.nextSyncAt != null && (
            <p className="text-xs text-muted-foreground">
              {t("nextSync", {
                date: format.dateTime(activity.nextSyncAt, {
                  dateStyle: "medium",
                  timeStyle: "short",
                  timeZone,
                }),
              })}
            </p>
          )}
        </div>
      </div>
    </MetricCard>
  );
}

function PeopleMetric({ schoolId, campusId }: Scope) {
  const t = useTranslations("adminDashboard");
  const requests = useMemo(
    () => ({
      people: {
        query: peopleQuery,
        args: { schoolId, ...(campusId ? { campusId } : {}) },
      },
    }),
    [schoolId, campusId],
  );
  const { people } = useQueries(requests) as {
    people?: FunctionReturnType<typeof peopleQuery> | Error;
  };
  const counts = people instanceof Error ? undefined : people;
  const total = counts && { online: counts.online, total: counts.total };
  return (
    <MetricCard title={t("peopleOnline")} icon={<Users className="size-4" />}>
      <div aria-busy={people === undefined} className="space-y-3">
        {/* Only the total is announced: presence changes too often to read every role. */}
        <p
          aria-live="polite"
          className={
            counts
              ? "text-2xl font-semibold tabular-nums"
              : "text-sm text-muted-foreground"
          }
        >
          {total
            ? t("onlineOutOfTotal", total)
            : t(people === undefined ? "peopleLoading" : "peopleUnavailable")}
        </p>
        {total && total.total > 0 && (
          <Progress
            value={(total.online / total.total) * 100}
            aria-label={t("peopleOnline")}
            aria-valuetext={t("onlineOutOfTotal", total)}
            className="bg-muted-foreground/20"
            indicatorClassName="bg-success"
          />
        )}
        {counts && counts.roles.length > 0 && (
          <dl aria-label={t("peopleByRole")} className="space-y-1 text-sm">
            {counts.roles.map(({ role, online, total }) => (
              <div
                key={role}
                className="flex items-center justify-between gap-3"
              >
                <dt className="flex min-w-0 items-center gap-2 text-muted-foreground">
                  <span
                    aria-hidden="true"
                    className={cn(
                      "size-2 shrink-0 rounded-full",
                      online ? "bg-success" : "bg-muted-foreground/40",
                    )}
                  />
                  {t(`roles.${role}`)}
                </dt>
                <dd className="font-medium tabular-nums">
                  {t("onlineOutOfTotal", { online, total })}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </MetricCard>
  );
}

function PeriodMetric({
  period,
  today,
  activeCourses,
}: {
  period: Period;
  today: string;
  activeCourses?: number;
}) {
  const t = useTranslations("adminDashboard");
  const format = useFormatter();
  // Civil days in the institution zone: the count changes at its midnight.
  const endDay = civilDayNumber(period.endDate);
  const daysRemaining = Math.max(0, endDay - civilDayNumber(today));
  const periodDays = endDay - civilDayNumber(period.startDate);
  const periodElapsed =
    daysRemaining === 0
      ? 100
      : Math.floor(
          (100 * Math.max(0, periodDays - daysRemaining)) / periodDays,
        );
  return (
    <MetricCard
      title={t("currentPeriod")}
      icon={<CalendarDays className="size-4" />}
    >
      <dl className="space-y-1">
        <div className="flex items-baseline justify-between gap-3">
          <dt className="text-sm text-muted-foreground">
            {t("activeCourses")}
          </dt>
          <dd className="text-lg font-semibold tabular-nums">
            {activeCourses === undefined ? "—" : format.number(activeCourses)}
          </dd>
        </div>
        <div className="flex items-baseline justify-between gap-3">
          <dt className="text-sm text-muted-foreground">
            {t("periodRemaining")}
          </dt>
          <dd className="text-lg font-semibold tabular-nums">
            {t("daysRemaining", { count: daysRemaining })}
          </dd>
        </div>
      </dl>
      <Progress
        value={periodElapsed}
        aria-label={t("periodCalendarProgress")}
        indicatorClassName="bg-chart-2"
        className="bg-chart-2/20"
      />
      <p className="text-xs text-muted-foreground">
        {period.name}
        {" · "}
        {t("periodEnds", {
          date: format.dateTime(new Date(period.endDate), {
            dateStyle: "medium",
            timeZone: "UTC",
          }),
        })}
      </p>
    </MetricCard>
  );
}

function WeeklyChart({
  config,
  data,
  formatWeek,
  kind,
}: {
  config: ChartConfig;
  data: ({ weekStart: string } & Record<string, string | number | null>)[];
  formatWeek: (date: string) => string;
  kind: "areas" | "stackedBars";
}) {
  return (
    <ChartContainer config={config} className="aspect-auto h-56 w-full sm:h-64">
      <ComposedChart
        accessibilityLayer
        data={data}
        maxBarSize={64}
        margin={{ left: 0, right: 12 }}
      >
        <CartesianGrid vertical={false} />
        <XAxis
          dataKey="weekStart"
          tickFormatter={formatWeek}
          tickLine={false}
          axisLine={false}
        />
        <YAxis
          allowDecimals={false}
          width={36}
          tickLine={false}
          axisLine={false}
        />
        <ChartTooltip
          content={<ChartTooltipContent labelFormatter={formatWeek} />}
        />
        <ChartLegend
          content={<ChartLegendContent className="flex-wrap gap-x-4 gap-y-1" />}
        />
        {Object.keys(config).map((key) => {
          const color = `var(--color-${key})`;
          return kind === "areas" ? (
            <Area
              key={key}
              dataKey={key}
              type="linear"
              stroke={color}
              strokeWidth={2}
              fill={color}
              fillOpacity={0.14}
              dot={{ r: 3, fill: color }}
              connectNulls={false}
              isAnimationActive={false}
            />
          ) : (
            <Bar
              key={key}
              dataKey={key}
              stackId="total"
              fill={color}
              isAnimationActive={false}
            />
          );
        })}
      </ComposedChart>
    </ChartContainer>
  );
}

/** Hidden for now; the weekly summary still returns attendance to restore it. */
export function WeeklyAttendance({
  weeks,
  formatWeek,
}: {
  weeks: Week[];
  formatWeek: (date: string) => string;
}) {
  const t = useTranslations("adminDashboard");
  const missingWeeks = new Set(
    weeks
      .filter(({ attendance }) => attendance == null)
      .map(({ weekStart }) => weekStart),
  );
  const hasRecords = weeks.some(({ attendance }) =>
    attendanceStatuses.some((status) => (attendance?.[status] ?? 0) > 0),
  );
  const hasSummary = missingWeeks.size < weeks.length;
  const config = Object.fromEntries(
    attendanceStatuses.map((status) => [
      status,
      { label: t(`attendance.${status}`), color: attendanceColors[status] },
    ]),
  );
  return (
    <Card>
      <CardHeader className="px-3 sm:px-6">
        <h2 className="text-lg font-semibold">{t("attendance.title")}</h2>
      </CardHeader>
      <CardContent className="space-y-3 px-3 sm:px-6">
        <p className="text-sm text-muted-foreground">{t("attendance.scope")}</p>
        {!hasSummary ? (
          <p role="status" className="text-sm text-muted-foreground">
            {t("noSummaries")}
          </p>
        ) : (
          <>
            {missingWeeks.size > 0 && (
              <p role="status" className="text-sm text-muted-foreground">
                {t(
                  hasRecords
                    ? "attendance.missingInChart"
                    : "attendance.incomplete",
                )}
              </p>
            )}
            {hasRecords ? (
              <WeeklyChart
                kind="stackedBars"
                config={config}
                formatWeek={(date) =>
                  `${formatWeek(date)}${missingWeeks.has(date) ? " *" : ""}`
                }
                data={weeks.map(({ weekStart, attendance }) => ({
                  weekStart,
                  ...attendance,
                }))}
              />
            ) : (
              <p role="status" className="text-sm text-muted-foreground">
                {t("attendance.empty")}
              </p>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * Hidden while the dashboard follows the current period for every course.
 * Kept so an administrator can again look back at a past period or one course.
 */
export function DashboardFilters({
  period,
  periods,
  onPeriodChange,
  classId,
  onClassChange,
  courses,
}: {
  period: Period;
  periods: Period[];
  onPeriodChange: (periodId: string) => void;
  classId?: Id<"classes">;
  onClassChange: (classId?: Id<"classes">) => void;
  courses: Courses | Error | undefined;
}) {
  const t = useTranslations("adminDashboard");
  const courseOptions = Array.isArray(courses) ? courses : [];
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Select value={period._id} onValueChange={onPeriodChange}>
        <SelectTrigger aria-label={t("period")} className="w-full sm:w-64">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {periods.map((item) => (
            <SelectItem key={item._id} value={item._id}>
              {item.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Select
        value={classId ?? "all"}
        disabled={!courseOptions.length && !classId}
        onValueChange={(value) =>
          onClassChange(
            courseOptions.find(({ classId }) => classId === value)?.classId,
          )
        }
      >
        <SelectTrigger
          aria-label={t("course")}
          className="w-full min-w-0 sm:w-64"
        >
          <SelectValue placeholder={t("course")} />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">{t("allCourses")}</SelectItem>
          {courseOptions.map(({ classId, name }) => (
            <SelectItem key={classId} value={classId}>
              {name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {courses instanceof Error && (
        <p role="status" className="text-sm text-muted-foreground">
          {t("courseLoadError")}
        </p>
      )}
    </div>
  );
}

export default function AdminDashboard({
  schoolId,
  campusId,
  today: initialToday,
  timeZone: initialTimeZone,
}: Scope & { today: string | null; timeZone: string | null }) {
  const t = useTranslations("adminDashboard");
  const { access, isLoading } = useStaffAccess();
  const canViewPeople = access?.canViewPeople;
  const settings = useQuery(
    periodQuery,
    canViewPeople ? { schoolId, campusId } : "skip",
  );
  const configuredZone = settings?.institutionTimeZone ?? null;
  const timeZone =
    configuredZone && isValidTimeZone(configuredZone) ? configuredZone : null;
  const [clock, setClock] = useState({
    timeZone: initialTimeZone,
    today: initialToday,
  });
  const today = clock.timeZone === timeZone ? clock.today : null;
  useEffect(() => {
    if (!canViewPeople || !timeZone) return;
    const update = () => {
      const today = todayInTimeZone(timeZone);
      setClock((previous) =>
        previous.timeZone === timeZone && previous.today === today
          ? previous
          : { timeZone, today },
      );
    };
    const zoneUpdate =
      clock.timeZone !== timeZone ? window.setTimeout(update, 0) : undefined;
    const interval = window.setInterval(update, 60_000);
    window.addEventListener("focus", update);
    return () => {
      window.clearInterval(interval);
      window.clearTimeout(zoneUpdate);
      window.removeEventListener("focus", update);
    };
  }, [canViewPeople, clock.timeZone, timeZone]);
  const periods = settings?.periods.filter(
    (period) => today && period.startDate <= today,
  );
  // The current period, or the latest one that started once all have ended.
  const period =
    periods?.find((item) => today && item.endDate >= today) ?? periods?.[0];

  if (isLoading) return <Skeleton className="h-64 w-full" />;
  if (!access?.canViewPeople) return <p role="status">{t("noAccess")}</p>;

  const abeka = access.canManageInstitution && today && timeZone && (
    <AbekaWeeklyMetric schoolId={schoolId} timeZone={timeZone} />
  );
  return (
    <section className="@container grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
      <h1 className="sr-only">{t("title")}</h1>
      {settings === undefined ? (
        <Skeleton className="h-64 w-full" />
      ) : !timeZone ? (
        <p role="status">{t("missingTimeZone")}</p>
      ) : !today ? (
        <Skeleton className="h-64 w-full" />
      ) : !period ? (
        <>
          <p role="status">{t("noPeriods")}</p>
          {abeka}
        </>
      ) : (
        <PeriodDashboard
          key={`${period._id}:${campusId ?? "all"}:${timeZone}`}
          period={period}
          today={today}
          campusId={campusId}
          schoolId={schoolId}
          abeka={abeka}
        />
      )}
    </section>
  );
}

function PeriodDashboard({
  schoolId,
  campusId,
  period,
  today,
  abeka,
}: Scope & { period: Period; today: string; abeka: ReactNode }) {
  const scope = useMemo(
    () => ({ academicPeriodId: period._id, ...(campusId ? { campusId } : {}) }),
    [period._id, campusId],
  );
  // One reactive course list feeds the active count and academic progress.
  const coursesRequest = useMemo(
    () => ({ courses: { query: coursesQuery, args: scope } }),
    [scope],
  );
  const { courses } = useQueries(coursesRequest) as {
    courses?: Courses | Error;
  };
  const options = useMemo(
    () =>
      Array.isArray(courses)
        ? [...courses].sort((a, b) => a.name.localeCompare(b.name))
        : courses,
    [courses],
  );
  const activeCourses = Array.isArray(courses)
    ? courses.filter((course) => course.isActive).length
    : undefined;

  return (
    <>
      <div className="grid grid-cols-1 gap-4 @2xl:grid-cols-3 @2xl:has-data-[expanded=true]:grid-cols-2">
        <PeopleMetric schoolId={schoolId} campusId={campusId} />
        <PeriodMetric
          period={period}
          today={today}
          activeCourses={activeCourses}
        />
        <AdminRecordedSessions scope={scope} />
      </div>
      <WeeklySessions scope={scope} period={period} today={today} />
      <div className="grid grid-cols-1 gap-4 @5xl:grid-cols-2 @5xl:has-data-[expanded=true]:grid-cols-1 @5xl:has-[>:only-child]:grid-cols-1">
        {abeka}
        <AdminCourseProgress scope={scope} today={today} courses={options} />
      </div>
      <ReviewSessions scope={scope} period={period} today={today} />
    </>
  );
}

/** A window of closed institutional weeks; each card that uses it moves alone. */
function useWeekWindow(period: Period, today: string) {
  const [offsetDays, setOffsetDays] = useState(0);
  const [singleWeek, setSingleWeek] = useState(false);
  const currentWeek = mondayOfCivilWeek(today);
  const afterPeriod = addCivilDays(mondayOfCivilWeek(period.endDate), 7);
  const end = currentWeek < afterPeriod ? currentWeek : afterPeriod;
  const first = mondayOfCivilWeek(period.startDate);
  const windowDays = singleWeek ? 7 : DASHBOARD_WINDOW_DAYS;
  const windowEnd = addCivilDays(end, offsetDays);
  const windowStart = addCivilDays(windowEnd, -windowDays);
  const weekStart = windowStart > first ? windowStart : first;
  return {
    period,
    singleWeek,
    weekStart,
    windowEnd,
    hasClosedWeeks: first < end,
    canViewOneWeek: weekStart < addCivilDays(windowEnd, -7),
    viewOneWeek: () => setSingleWeek(true),
    older:
      weekStart > first
        ? () => setOffsetDays((value) => value - windowDays)
        : undefined,
    newer:
      offsetDays !== 0
        ? () => setOffsetDays((value) => value + windowDays)
        : undefined,
  };
}
type WeekWindow = ReturnType<typeof useWeekWindow>;

function WeekWindowNav({
  label,
  window: { period, singleWeek, weekStart, windowEnd, older, newer },
}: {
  label: string;
  window: WeekWindow;
}) {
  const t = useTranslations("adminDashboard");
  const format = useFormatter();
  const lastDay = addCivilDays(windowEnd, -1);
  return (
    <div role="group" aria-label={label} className="flex items-center gap-3">
      <p className="text-sm font-medium" aria-live="polite">
        {format.dateTimeRange(
          new Date(weekStart > period.startDate ? weekStart : period.startDate),
          new Date(lastDay < period.endDate ? lastDay : period.endDate),
          { timeZone: "UTC", dateStyle: "medium" },
        )}
      </p>
      <div className="flex shrink-0 gap-2">
        <Button
          variant="outline"
          size="icon"
          aria-label={t(singleWeek ? "olderWeek" : "older")}
          disabled={!older}
          onClick={older}
        >
          <ChevronLeft aria-hidden />
        </Button>
        <Button
          variant="outline"
          size="icon"
          aria-label={t(singleWeek ? "newerWeek" : "newer")}
          disabled={!newer}
          onClick={newer}
        >
          <ChevronRight aria-hidden />
        </Button>
      </div>
    </div>
  );
}

function WeeklySessions({
  scope,
  period,
  today,
}: {
  scope: CourseScope;
  period: Period;
  today: string;
}) {
  const t = useTranslations("adminDashboard");
  const format = useFormatter();
  const weekWindow = useWeekWindow(period, today);
  const { weekStart, windowEnd, hasClosedWeeks } = weekWindow;
  const heading = useRef<HTMLHeadingElement>(null);
  const requests = useMemo(
    (): RequestForQueries =>
      hasClosedWeeks
        ? {
            summary: {
              query: summaryQuery,
              args: { ...scope, weekStart, weekEnd: windowEnd },
            },
          }
        : {},
    [scope, hasClosedWeeks, weekStart, windowEnd],
  );
  const { summary } = useQueries(requests) as {
    summary?: FunctionReturnType<typeof summaryQuery> | Error;
  };
  const overBudget =
    summary instanceof ConvexError &&
    summary.data === "DASHBOARD_READ_BUDGET_EXCEEDED";
  const civil = (value: string) =>
    format.dateTime(new Date(value), {
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    });
  const chartConfig = {
    scheduled: { label: t("scheduled"), color: sessionColors.scheduled },
    completed: { label: t("completed"), color: sessionColors.completed },
  };
  const data = summary instanceof Error ? undefined : summary;
  const weeks = data?.weeks.filter((week) => week.weekStart < windowEnd);
  const readyWeeks = weeks?.flatMap(({ counts }) => (counts ? [counts] : []));
  const hasData = !!readyWeeks?.length;
  const hasMissingWeeks = readyWeeks?.length !== weeks?.length;
  const totals =
    hasData && !hasMissingWeeks
      ? indicators.map((key) =>
          readyWeeks.reduce((total, counts) => total + counts[key], 0),
        )
      : undefined;
  const columns: ColumnDef<Week>[] = [
    {
      accessorKey: "weekStart",
      header: t("week"),
      cell: ({ row }) => civil(row.original.weekStart),
      meta: { className: "whitespace-nowrap font-medium" },
    },
    ...fields.map<ColumnDef<Week>>((field) => ({
      id: field,
      header: t(field),
      cell: ({ row }) =>
        row.original.counts ? format.number(row.original.counts[field]) : "—",
      meta: { className: "text-right tabular-nums" },
    })),
    {
      accessorKey: "refreshedAt",
      header: t("refreshedAt"),
      cell: ({ row }) =>
        row.original.refreshedAt === null
          ? t("notReady")
          : format.dateTime(new Date(row.original.refreshedAt), {
              timeZone: data?.timeZone,
              dateStyle: "medium",
              timeStyle: "short",
            }),
      meta: { className: "whitespace-nowrap" },
    },
  ];

  return (
    <DashboardCard
      title={t("weeklySessions")}
      headingRef={heading}
      actions={
        hasClosedWeeks && (
          <WeekWindowNav label={t("weeklySessions")} window={weekWindow} />
        )
      }
    >
      {!hasClosedWeeks ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t("noClosedWeeks")}
        </p>
      ) : (
        <>
          {summary instanceof Error ? (
            <div className="flex flex-wrap items-center gap-3">
              <p role="alert" className="text-sm text-muted-foreground">
                {t(overBudget ? "overBudget" : "loadError")}
              </p>
              {overBudget && weekWindow.canViewOneWeek && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    weekWindow.viewOneWeek();
                    heading.current?.focus();
                  }}
                >
                  {t("viewOneWeek")}
                </Button>
              )}
            </div>
          ) : !weeks ? (
            <Skeleton className="h-64 w-full" />
          ) : hasData ? (
            <>
              <dl
                aria-label={t("periodTotals")}
                className="grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3"
              >
                {indicators.map((key, index) => (
                  <div key={key} className="min-w-0 rounded-lg bg-muted/50 p-3">
                    <dt className="text-sm text-muted-foreground">{t(key)}</dt>
                    <dd className="mt-1 text-xl font-semibold tabular-nums">
                      {totals ? format.number(totals[index]) : "—"}
                    </dd>
                  </div>
                ))}
              </dl>
              {hasMissingWeeks && (
                <p role="status" className="text-sm text-muted-foreground">
                  {t("incompleteTotals")}
                </p>
              )}
              <WeeklyChart
                kind="areas"
                config={chartConfig}
                data={weeks.map(({ weekStart, counts }) => ({
                  weekStart,
                  scheduled: counts?.scheduled ?? null,
                  completed: counts?.completed ?? null,
                }))}
                formatWeek={civil}
              />
            </>
          ) : (
            <p role="status" className="text-sm text-muted-foreground">
              {t("noSummaries")}
            </p>
          )}
          {weeks && (
            <DataTable
              data={weeks}
              columns={columns}
              paginate={false}
              bordered={false}
              scrollLabel={t("weeklySessions")}
            />
          )}
        </>
      )}
    </DashboardCard>
  );
}

function ReviewSessions({
  scope,
  period,
  today,
}: {
  scope: CourseScope;
  period: Period;
  today: string;
}) {
  const t = useTranslations("adminDashboard");
  // Independent of the weekly summary: reviewing older classes keeps that chart in place.
  const weekWindow = useWeekWindow(period, today);
  const { weekStart, windowEnd, hasClosedWeeks } = weekWindow;
  const heading = useRef<HTMLHeadingElement>(null);
  const reviewScope = useMemo(
    () => ({ ...scope, weekStart, weekEnd: windowEnd }),
    [scope, weekStart, windowEnd],
  );
  if (!hasClosedWeeks) return null;
  return (
    <DashboardCard
      title={t("reviewSessions")}
      headingRef={heading}
      actions={
        <WeekWindowNav label={t("reviewSessions")} window={weekWindow} />
      }
    >
      <AdminSessionReview
        key={`${weekStart}:${windowEnd}`}
        scope={reviewScope}
        focusFallback={heading}
      />
    </DashboardCard>
  );
}
