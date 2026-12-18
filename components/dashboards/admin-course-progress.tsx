import { useEffect, useMemo, useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { useConvex, useQueries, type RequestForQueries } from "convex/react";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { createSortableHeader } from "@/components/table/column-helpers";
import { DataTable } from "@/components/table/data-table";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { COURSE_PROGRESS_PAGE_SIZE } from "@/lib/academic-settings";
import { DashboardCard, ExpandToggle } from "./dashboard-card";

const progressQuery = api.adminSessionDashboard.getCourseProgress;
// Few point-in-time reads in flight: each one reads a full course timetable.
const TABLE_CONCURRENCY = 3;
type CourseOptions = FunctionReturnType<
  typeof api.adminSessionDashboard.listCourses
>;
type CourseProgress = FunctionReturnType<typeof progressQuery>[number];
type ProgressProps = Omit<FunctionArgs<typeof progressQuery>, "classIds">;
type Scope = Omit<ProgressProps, "today">;
type ProgressRow = CourseOptions[number] & {
  progress?: CourseProgress;
  failed: boolean;
};

const lessonRatio = ({ lessons }: CourseProgress) =>
  lessons?.totalLessons
    ? lessons.taughtLessons / lessons.totalLessons
    : undefined;
const timeRatio = ({ timetable }: CourseProgress) =>
  timetable ? timetable.elapsedMs / timetable.totalMs : undefined;

export function AdminCourseProgress({
  scope,
  today,
  courses,
  classId,
}: {
  scope: Scope;
  today: string;
  courses: CourseOptions | Error | undefined;
  classId?: Id<"classes">;
}) {
  const t = useTranslations("adminDashboard");
  if (courses instanceof Error || !courses)
    return (
      <DashboardCard title={t("academicProgress")}>
        {courses ? (
          <p role="status" className="text-sm text-muted-foreground">
            {t("progressLoadError")}
          </p>
        ) : (
          <Skeleton className="h-24 w-full" />
        )}
      </DashboardCard>
    );
  return (
    <CourseProgressCard
      key={classId ?? "all"}
      scope={scope}
      today={today}
      courses={courses}
      classId={classId}
    />
  );
}

function CourseProgressCard({
  scope,
  today,
  courses,
  classId,
}: {
  scope: Scope;
  today: string;
  courses: CourseOptions;
  classId?: Id<"classes">;
}) {
  const t = useTranslations("adminDashboard");
  const [page, setPage] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const options = useMemo(
    () =>
      classId
        ? courses.filter((course) => course.classId === classId)
        : courses,
    [classId, courses],
  );
  const pageCount = Math.ceil(options.length / COURSE_PROGRESS_PAGE_SIZE);
  const visiblePage = Math.max(0, Math.min(page, pageCount - 1));
  const visibleCourses = useMemo(() => {
    const start = visiblePage * COURSE_PROGRESS_PAGE_SIZE;
    return options.slice(start, start + COURSE_PROGRESS_PAGE_SIZE);
  }, [options, visiblePage]);

  return (
    <DashboardCard
      title={t("academicProgress")}
      expanded={expanded}
      actions={
        pageCount > 0 && (
          <>
            {!expanded && pageCount > 1 && (
              <>
                <span
                  className="text-sm text-muted-foreground tabular-nums"
                  aria-live="polite"
                >
                  {t("progressPage", {
                    page: visiblePage + 1,
                    total: pageCount,
                  })}
                </span>
                <Button
                  size="icon"
                  variant="outline"
                  aria-label={t("reviewPrevious")}
                  disabled={visiblePage === 0}
                  onClick={() => setPage(visiblePage - 1)}
                >
                  <ChevronLeft aria-hidden />
                </Button>
                <Button
                  size="icon"
                  variant="outline"
                  aria-label={t("reviewNext")}
                  disabled={visiblePage + 1 >= pageCount}
                  onClick={() => setPage(visiblePage + 1)}
                >
                  <ChevronRight aria-hidden />
                </Button>
              </>
            )}
            <ExpandToggle
              label={t("progressTable")}
              expanded={expanded}
              onExpandedChange={setExpanded}
            />
          </>
        )
      }
    >
      {!pageCount ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t("progressNoCourses")}
        </p>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            {t("progressReference")}
          </p>
          {expanded ? (
            <CourseProgressTable
              scope={scope}
              today={today}
              courses={options}
            />
          ) : (
            <CourseProgressPage
              scope={scope}
              today={today}
              courses={visibleCourses}
            />
          )}
        </>
      )}
    </DashboardCard>
  );
}

function CourseProgressPage({
  scope,
  today,
  courses,
}: {
  scope: Scope;
  today: string;
  courses: CourseOptions;
}) {
  const t = useTranslations("adminDashboard");
  const requests = useMemo((): RequestForQueries => {
    if (!courses.length) return {};
    return {
      progress: {
        query: progressQuery,
        args: {
          ...scope,
          today,
          classIds: courses.map((course) => course.classId),
        },
      },
    };
  }, [scope, today, courses]);
  const { progress } = useQueries(requests) as {
    progress?: FunctionReturnType<typeof progressQuery> | Error;
  };

  if (progress instanceof Error)
    return (
      <p role="alert" className="text-sm text-muted-foreground">
        {t("progressLoadError")}
      </p>
    );
  if (!progress) return <Skeleton className="h-24 w-full" />;
  return (
    <ul className="divide-y">
      {courses.map(({ classId, name }) => {
        const row = progress.find((item) => item.classId === classId);
        if (!row) return null;
        return (
          <li key={classId} className="space-y-2 py-3 first:pt-0 last:pb-0">
            <h3 className="break-words font-medium">{name}</h3>
            <LessonProgress progress={row} />
            <TimeProgress progress={row} />
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Sorting needs every course, so the expanded table reads them once instead of
 * holding one live subscription per pair of courses; it refreshes when reopened.
 */
function CourseProgressTable({
  scope,
  today,
  courses,
}: {
  scope: Scope;
  today: string;
  courses: CourseOptions;
}) {
  const t = useTranslations("adminDashboard");
  const convex = useConvex();
  const [loaded, setLoaded] = useState<
    ReadonlyMap<Id<"classes">, CourseProgress | Error>
  >(new Map());

  useEffect(() => {
    let cancelled = false;
    const chunks: Id<"classes">[][] = [];
    for (let i = 0; i < courses.length; i += COURSE_PROGRESS_PAGE_SIZE)
      chunks.push(
        courses
          .slice(i, i + COURSE_PROGRESS_PAGE_SIZE)
          .map(({ classId }) => classId),
      );
    const store = (entries: [Id<"classes">, CourseProgress | Error][]) =>
      !cancelled && setLoaded((current) => new Map([...current, ...entries]));
    const worker = async () => {
      for (let chunk = chunks.shift(); chunk; chunk = chunks.shift()) {
        if (cancelled) return;
        try {
          const rows = await convex.query(progressQuery, {
            ...scope,
            today,
            classIds: chunk,
          });
          store(rows.map((row) => [row.classId, row]));
        } catch (error) {
          const failure =
            error instanceof Error ? error : new Error(String(error));
          store(chunk.map((classId) => [classId, failure]));
        }
      }
    };
    void Promise.all(Array.from({ length: TABLE_CONCURRENCY }, () => worker()));
    return () => {
      cancelled = true;
    };
  }, [convex, scope, today, courses]);

  const rows = useMemo(
    () =>
      courses.map((course): ProgressRow => {
        const progress = loaded.get(course.classId);
        return progress instanceof Error
          ? { ...course, failed: true }
          : { ...course, progress, failed: false };
      }),
    [courses, loaded],
  );
  const done = rows.filter((row) => row.progress || row.failed).length;
  const failed = rows.some((row) => row.failed);
  const pending = ({ failed }: ProgressRow) =>
    failed ? "—" : <Skeleton className="h-4 w-28" />;
  const columns: ColumnDef<ProgressRow>[] = [
    {
      id: "name",
      accessorFn: (row) => row.name,
      header: createSortableHeader(t("course")),
      sortingFn: (a, b) => a.original.name.localeCompare(b.original.name),
      meta: { className: "min-w-40 font-medium" },
    },
    {
      id: "lessons",
      accessorFn: (row) =>
        row.progress ? lessonRatio(row.progress) : undefined,
      header: createSortableHeader(t("progressLessons")),
      sortUndefined: "last",
      cell: ({ row: { original } }) =>
        original.progress ? (
          <LessonProgress progress={original.progress} compact />
        ) : (
          pending(original)
        ),
      meta: { className: "min-w-48" },
    },
    {
      id: "time",
      accessorFn: (row) => (row.progress ? timeRatio(row.progress) : undefined),
      header: createSortableHeader(t("progressTime")),
      sortUndefined: "last",
      cell: ({ row: { original } }) =>
        original.progress ? (
          <TimeProgress progress={original.progress} compact />
        ) : (
          pending(original)
        ),
      meta: { className: "min-w-48" },
    },
  ];

  return (
    <div className="space-y-3">
      {done < rows.length && (
        <p role="status" className="text-sm text-muted-foreground">
          {t("progressTableLoading", { loaded: done, total: rows.length })}
        </p>
      )}
      {failed && (
        <p role="alert" className="text-sm text-muted-foreground">
          {t("progressLoadError")}
        </p>
      )}
      <DataTable
        data={rows}
        columns={columns}
        bordered={false}
        initialSorting={[{ id: "name", desc: false }]}
        scrollLabel={t("academicProgress")}
        emptyMessage={t("progressNoCourses")}
      />
    </div>
  );
}

function LessonProgress({
  progress,
  compact,
}: {
  progress: CourseProgress;
  compact?: boolean;
}) {
  const t = useTranslations("adminDashboard");
  const { lessons } = progress;
  return (
    <ProgressLine
      label={t("progressLessons")}
      compact={compact}
      ratio={lessonRatio(progress)}
      detail={
        lessons
          ? lessons.totalLessons
            ? t("progressLessonCount", {
                count: lessons.taughtLessons,
                total: lessons.totalLessons,
              })
            : t("progressNoLessons")
          : t("notReady")
      }
    />
  );
}

function TimeProgress({
  progress,
  compact,
}: {
  progress: CourseProgress;
  compact?: boolean;
}) {
  const t = useTranslations("adminDashboard");
  const format = useFormatter();
  const { timetable } = progress;
  const hours = (ms: number) =>
    format.number(ms / 3_600_000, { maximumFractionDigits: 1 });
  return (
    <ProgressLine
      label={t("progressTime")}
      compact={compact}
      ratio={timeRatio(progress)}
      detail={
        timetable
          ? t("progressHours", {
              elapsed: hours(timetable.elapsedMs),
              total: hours(timetable.totalMs),
            })
          : t("notReady")
      }
      indicatorClassName="bg-chart-2"
    />
  );
}

function ProgressLine({
  label,
  ratio,
  detail,
  compact,
  indicatorClassName,
}: {
  label: string;
  ratio?: number;
  detail: string;
  compact?: boolean;
  indicatorClassName?: string;
}) {
  const format = useFormatter();
  const percent =
    ratio === undefined
      ? undefined
      : format.number(ratio, { style: "percent", maximumFractionDigits: 1 });
  const text = (
    <span className="text-muted-foreground tabular-nums">
      {detail}
      {percent && ` · ${percent}`}
    </span>
  );
  return (
    <div className="space-y-1">
      {/* In the table the column header already names the measure. */}
      {compact ? (
        <div className="text-sm">{text}</div>
      ) : (
        <div className="flex flex-wrap items-baseline justify-between gap-x-2 text-sm">
          <span>{label}</span>
          {text}
        </div>
      )}
      {ratio !== undefined && (
        <Progress
          value={ratio * 100}
          aria-label={label}
          aria-valuetext={`${detail} · ${percent}`}
          aria-hidden={compact || undefined}
          indicatorClassName={indicatorClassName}
        />
      )}
    </div>
  );
}
