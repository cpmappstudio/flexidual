"use client";

import { useCallback, useMemo, useState, type ReactNode } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { useQueries } from "convex/react";
import type {
  FunctionArgs,
  FunctionReference,
  FunctionReturnType,
} from "convex/server";
import { PlayCircle } from "lucide-react";
import dynamic from "next/dynamic";
import { useFormatter, useTranslations } from "next-intl";
import { DataTable } from "@/components/table/data-table";
import { Button } from "@/components/ui/button";
import type { api } from "@/convex/_generated/api";

const RecordingPlayerModal = dynamic(() =>
  import("@/components/recording-player-modal").then(
    (m) => m.RecordingPlayerModal,
  ),
);
const noTableState = () => {};

export type RecordedPage = FunctionReturnType<typeof api.courseRecordings.list>;
export type RecordedRow = RecordedPage["rows"][number];
export type WatchRecording = (row: RecordedRow, timeZone: string) => void;
/** A query paging recorded classes: the dashboard library, or one course's. */
type RecordedQuery = FunctionReference<
  "query",
  "public",
  { cursor: string | null },
  RecordedPage
>;

export function useRecordedPage<Query extends RecordedQuery>(
  query: Query,
  args: FunctionArgs<Query>,
) {
  const request = useMemo(() => ({ recorded: { query, args } }), [query, args]);
  return (useQueries(request) as { recorded?: RecordedPage | Error }).recorded;
}

export function useRecordingText() {
  const t = useTranslations("recordedClasses");
  const format = useFormatter();
  const when = (row: RecordedRow, timeZone: string) =>
    format.dateTimeRange(new Date(row.start), new Date(row.end), {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone,
    });
  const unit = (value: number, unit: "hour" | "minute" | "second") =>
    format.number(value, { style: "unit", unit, unitDisplay: "short" });
  return {
    when,
    // The same action reads the same wherever it is offered.
    watchLabel: (row: RecordedRow, timeZone: string) =>
      t("watchClass", { course: row.className, date: when(row, timeZone) }),
    duration: (durationMs: number) => {
      if (durationMs < 60_000)
        return unit(Math.round(durationMs / 1000), "second");
      const minutes = Math.round(durationMs / 60_000);
      const hours = Math.floor(minutes / 60);
      if (!hours) return unit(minutes, "minute");
      return minutes % 60
        ? `${unit(hours, "hour")} ${unit(minutes % 60, "minute")}`
        : unit(hours, "hour");
    },
  };
}

/** The player keeps its own copy of the class: paging must not close it. */
export function useRecordingPlayer() {
  const [selected, setSelected] = useState<
    Pick<RecordedRow, "scheduleId" | "className" | "start"> & {
      end?: number;
      timeZone: string;
    }
  >();
  const watch = useCallback(
    (row: Omit<NonNullable<typeof selected>, "timeZone">, timeZone: string) =>
      setSelected({ ...row, timeZone }),
    [],
  );
  const player = selected && (
    <RecordingPlayerModal
      scheduleId={selected.scheduleId}
      title={selected.className}
      scheduledStart={selected.start}
      scheduledEnd={selected.end}
      timeZone={selected.timeZone}
      open
      onOpenChange={(open) => !open && setSelected(undefined)}
    />
  );
  return { watch, player };
}

/**
 * Recorded classes, newest first, a server page at a time. New `args` start
 * again from the newest class, so callers keep them stable with `useMemo`.
 */
export function RecordedClassesTable<Query extends RecordedQuery>({
  query,
  args,
  emptyMessage,
  onWatch,
  showCourse = true,
  filtered = false,
  toolbar,
}: {
  query: Query;
  args: Omit<FunctionArgs<Query>, "cursor">;
  /** Shown when nothing in scope was recorded at all. */
  emptyMessage: string;
  onWatch: WatchRecording;
  /** Off when every row is the same course. */
  showCourse?: boolean;
  filtered?: boolean;
  toolbar?: ReactNode;
}) {
  const t = useTranslations("recordedClasses");
  const { when, watchLabel, duration } = useRecordingText();
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const [pagedArgs, setPagedArgs] = useState(args);
  const argsChanged = pagedArgs !== args;
  if (argsChanged) {
    setPagedArgs(args);
    setCursors([null]);
  }
  // React re-renders at once with the reset; until then nothing reads old pages.
  const cursor = argsChanged ? null : (cursors.at(-1) ?? null);
  const pageArgs = useMemo(
    () => ({ ...args, cursor }) as FunctionArgs<Query>,
    [args, cursor],
  );
  const recorded = useRecordedPage(query, pageArgs);
  // A page the filters emptied is not a result: read on to the next match.
  const skipTo =
    recorded && !(recorded instanceof Error) && !recorded.rows.length
      ? recorded.nextCursor
      : null;
  if (!argsChanged && skipTo && cursor !== skipTo)
    setCursors([...cursors.slice(0, -1), skipTo]);
  if (recorded instanceof Error)
    return (
      <p role="alert" className="text-sm text-muted-foreground">
        {t("loadError")}
      </p>
    );
  const timeZone = recorded?.timeZone;
  const columns: ColumnDef<RecordedRow>[] = [
    ...(showCourse
      ? [
          {
            accessorKey: "className",
            header: t("course"),
            meta: { className: "font-medium" },
          } satisfies ColumnDef<RecordedRow>,
        ]
      : []),
    {
      id: "date",
      header: t("date"),
      cell: ({ row }) => timeZone && when(row.original, timeZone),
      meta: { className: "whitespace-nowrap tabular-nums" },
    },
    {
      id: "duration",
      header: t("duration"),
      cell: ({ row }) =>
        row.original.durationMs === null ? (
          <>
            <span aria-hidden>—</span>
            <span className="sr-only">{t("durationUnknown")}</span>
          </>
        ) : (
          duration(row.original.durationMs)
        ),
      meta: { className: "whitespace-nowrap tabular-nums" },
    },
    {
      id: "watch",
      header: () => <span className="sr-only">{t("watch")}</span>,
      cell: ({ row }) =>
        timeZone && (
          <Button
            variant="outline"
            size="sm"
            aria-label={watchLabel(row.original, timeZone)}
            onClick={() => onWatch(row.original, timeZone)}
          >
            <PlayCircle aria-hidden />
            {t("watch")}
          </Button>
        ),
      meta: { className: "w-0 text-right" },
    },
  ];
  return (
    <DataTable
      data={recorded?.rows ?? []}
      columns={columns}
      bordered={false}
      scrollLabel={t("title")}
      customFilter={toolbar}
      emptyMessage={
        cursors.length > 1
          ? t("noMore")
          : filtered
            ? t("noMatches")
            : emptyMessage
      }
      server={{
        sorting: [],
        columnFilters: [],
        onSortingChange: noTableState,
        onColumnFiltersChange: noTableState,
        pageIndex: cursors.length - 1,
        hasNext: Boolean(recorded?.nextCursor),
        isLoading: !recorded || Boolean(skipTo),
        onPrevious: () => setCursors((current) => current.slice(0, -1)),
        onNext: () => {
          const next = recorded?.nextCursor;
          if (next) setCursors((current) => [...current, next]);
        },
      }}
    />
  );
}
