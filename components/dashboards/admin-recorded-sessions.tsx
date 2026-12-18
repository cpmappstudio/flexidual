"use client";

import { useMemo, useState } from "react";
import { useQueries } from "convex/react";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { PlayCircle } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import {
  RecordedClassesTable,
  useRecordedPage,
  useRecordingPlayer,
  useRecordingText,
  type WatchRecording,
} from "@/components/recorded-classes-table";
import { Button } from "@/components/ui/button";
import {
  ResponsiveFilters,
  type ResponsiveFilter,
} from "@/components/ui/responsive-filters";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/convex/_generated/api";
import { ExpandDialog, MetricCard } from "./dashboard-card";

const list = api.adminSessionDashboard.listRecordedSessions;
const filterOptions = api.adminSessionDashboard.listRecordedFilters;
// The card previews the newest classes of the first page it already loaded.
const PREVIEW_ROWS = 3;
type Args = FunctionArgs<typeof list>;
type Scope = Pick<Args, "academicPeriodId" | "campusId" | "classId">;
type Filters = Partial<
  Pick<Args, "classId" | "gradeCode" | "teacherId" | "month">
>;
type FilterOptions = FunctionReturnType<typeof filterOptions>;
type PeriodDates = { startDate: string; endDate: string };

/** Months of the period that have begun, newest first, as YYYY-MM. */
function periodMonths({ startDate, endDate }: PeriodDates, today: string) {
  const last = (today < endDate ? today : endDate).slice(0, 7);
  const months: string[] = [];
  let [year, month] = startDate.split("-").map(Number);
  for (let key = startDate.slice(0, 7); key <= last; ) {
    months.unshift(key);
    [year, month] = month === 12 ? [year + 1, 1] : [year, month + 1];
    key = `${year}-${String(month).padStart(2, "0")}`;
  }
  return months;
}

export function AdminRecordedSessions({
  scope,
  period,
  today,
}: {
  scope: Scope;
  period: PeriodDates;
  today: string;
}) {
  const t = useTranslations();
  const { when, watchLabel } = useRecordingText();
  const { watch, player } = useRecordingPlayer();
  const firstPage = useMemo(() => ({ ...scope, cursor: null }), [scope]);
  const recorded = useRecordedPage(list, firstPage);

  return (
    <MetricCard
      title={t("recordedClasses.title")}
      action={
        <ExpandDialog
          label={t("adminDashboard.recordedLibrary")}
          title={t("recordedClasses.title")}
        >
          <RecordedLibrary
            scope={scope}
            months={periodMonths(period, today)}
            onWatch={watch}
          />
        </ExpandDialog>
      }
    >
      {recorded instanceof Error ? (
        <p role="alert" className="text-sm text-muted-foreground">
          {t("recordedClasses.loadError")}
        </p>
      ) : !recorded ? (
        <div aria-busy="true" aria-label={t("adminDashboard.recordedLoading")}>
          <Skeleton className="h-28 w-full" />
        </div>
      ) : recorded.rows.length ? (
        <ul className="-mx-2">
          {recorded.rows.slice(0, PREVIEW_ROWS).map((row) => (
            <li key={row.scheduleId}>
              <Button
                variant="ghost"
                aria-label={watchLabel(row, recorded.timeZone)}
                className="group h-auto w-full cursor-pointer justify-start gap-3 px-2 py-2 text-left font-normal has-[>svg]:px-2"
                onClick={() => watch(row, recorded.timeZone)}
              >
                <PlayCircle aria-hidden className="text-primary" />
                <span className="min-w-0">
                  <span className="block truncate font-medium">
                    {row.className}
                  </span>
                  {/* Muted ink on the warm hover fill is 4.36:1; the hover ink keeps 5.34:1. */}
                  <span className="block truncate text-xs text-muted-foreground tabular-nums group-hover:text-accent-foreground">
                    {when(row, recorded.timeZone)}
                  </span>
                </span>
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p role="status" className="text-sm text-muted-foreground">
          {recorded.nextCursor
            ? t("adminDashboard.recordedNoneRecent")
            : t("recordedClasses.empty")}
        </p>
      )}
      {player}
    </MetricCard>
  );
}

const NO_FILTERS: Filters = {};

function RecordedLibrary({
  scope,
  months,
  onWatch,
}: {
  scope: Scope;
  months: string[];
  onWatch: WatchRecording;
}) {
  const t = useTranslations("recordedClasses");
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const args = useMemo(
    () => ({
      ...scope,
      ...Object.fromEntries(
        Object.entries(filters).filter(([, value]) => value !== undefined),
      ),
    }),
    [scope, filters],
  );
  return (
    <RecordedClassesTable
      query={list}
      args={args}
      emptyMessage={t("empty")}
      filtered={Object.values(filters).some(Boolean)}
      onWatch={onWatch}
      toolbar={
        <RecordedFilters
          scope={scope}
          months={months}
          filters={filters}
          onChange={setFilters}
        />
      }
    />
  );
}

/** The same filters and names as the classes list, plus the month of the class. */
function RecordedFilters({
  scope,
  months,
  filters,
  onChange,
}: {
  scope: Scope;
  months: string[];
  filters: Filters;
  onChange: (update: (current: Filters) => Filters) => void;
}) {
  const t = useTranslations();
  const format = useFormatter();
  const request = useMemo(
    () => ({
      options: {
        query: filterOptions,
        args: {
          academicPeriodId: scope.academicPeriodId,
          ...(scope.campusId ? { campusId: scope.campusId } : {}),
        },
      },
    }),
    [scope.academicPeriodId, scope.campusId],
  );
  const { options } = useQueries(request) as {
    options?: FilterOptions | Error;
  };
  if (options === undefined)
    return <Skeleton aria-hidden className="h-9 w-44" />;
  // Without options the list still filters by month, which needs no server.
  const choices =
    options instanceof Error
      ? { courses: [], grades: [], teachers: [] }
      : options;
  // Clearing calls every filter in turn: each change builds on the last.
  const set = (key: keyof Filters) => (value: string | null) =>
    onChange((current) => ({ ...current, [key]: value ?? undefined }));
  const controls: ResponsiveFilter[] = [
    {
      key: "classId",
      label: t("adminDashboard.course"),
      allLabel: t("adminDashboard.allCourses"),
      value: filters.classId ?? null,
      options: scope.classId ? [] : choices.courses,
      onChange: set("classId"),
    },
    {
      key: "gradeCode",
      label: t("class.grade"),
      allLabel: t("calendar.allGrades"),
      value: filters.gradeCode ?? null,
      options: choices.grades,
      onChange: set("gradeCode"),
    },
    {
      key: "teacherId",
      label: t("navigation.teacher"),
      allLabel: t("calendar.allTeachers"),
      value: filters.teacherId ?? null,
      options: choices.teachers,
      onChange: set("teacherId"),
    },
    {
      key: "month",
      label: t("adminDashboard.recordedMonth"),
      allLabel: t("adminDashboard.recordedAllMonths"),
      value: filters.month ?? null,
      options: months.map((month) => ({
        value: month,
        label: format.dateTime(new Date(`${month}-15T12:00:00Z`), {
          month: "long",
          year: "numeric",
          timeZone: "UTC",
        }),
      })),
      onChange: set("month"),
    },
  ].filter((control) => control.options.length > 0);
  return (
    <ResponsiveFilters
      filters={controls}
      menuLabel={t("table.filters")}
      clearLabel={t("table.clearFilters")}
      desktopClassName="hidden lg:flex"
      mobileClassName="lg:hidden"
    />
  );
}
