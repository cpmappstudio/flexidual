"use client";

import { useMemo, useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { useQueries } from "convex/react";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { PlayCircle } from "lucide-react";
import dynamic from "next/dynamic";
import { useFormatter, useTranslations } from "next-intl";
import { DataTable } from "@/components/table/data-table";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/convex/_generated/api";
import { ExpandDialog, MetricCard } from "./dashboard-card";

const list = api.adminSessionDashboard.listRecordedSessions;
const RecordingPlayerModal = dynamic(() =>
  import("@/components/recording-player-modal").then(
    (m) => m.RecordingPlayerModal,
  ),
);
// The card previews the newest classes of the first page it already loaded.
const PREVIEW_ROWS = 3;
const noTableState = () => {};
type Result = FunctionReturnType<typeof list>;
type Row = Result["rows"][number];
type Scope = Omit<FunctionArgs<typeof list>, "cursor">;
type Watch = (row: Row, timeZone: string) => void;

function useRecordingText() {
  const t = useTranslations("adminDashboard");
  const format = useFormatter();
  const when = (row: Row, timeZone: string) =>
    format.dateTimeRange(new Date(row.start), new Date(row.end), {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone,
    });
  return {
    when,
    // The same action reads the same wherever it is offered.
    watchLabel: (row: Row, timeZone: string) =>
      t("recordedWatchClass", {
        course: row.className,
        date: when(row, timeZone),
      }),
  };
}

function useRecordedPage(scope: Scope, cursor: string | null) {
  const request = useMemo(
    () => ({ recorded: { query: list, args: { ...scope, cursor } } }),
    [scope, cursor],
  );
  return (useQueries(request) as { recorded?: Result | Error }).recorded;
}

export function AdminRecordedSessions({ scope }: { scope: Scope }) {
  const t = useTranslations("adminDashboard");
  const { when, watchLabel } = useRecordingText();
  // The player keeps its own copy: paging the library must not close it.
  const [selected, setSelected] = useState<Row & { timeZone: string }>();
  const watch: Watch = (row, timeZone) => setSelected({ ...row, timeZone });
  const recorded = useRecordedPage(scope, null);

  return (
    <MetricCard
      title={t("recordedTitle")}
      action={
        <ExpandDialog label={t("recordedLibrary")} title={t("recordedTitle")}>
          <RecordedLibrary scope={scope} onWatch={watch} />
        </ExpandDialog>
      }
    >
      {recorded instanceof Error ? (
        <p role="alert" className="text-sm text-muted-foreground">
          {t("recordedLoadError")}
        </p>
      ) : !recorded ? (
        <div aria-busy="true" aria-label={t("recordedLoading")}>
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
          {recorded.nextCursor ? t("recordedNoneRecent") : t("recordedEmpty")}
        </p>
      )}
      {selected && (
        <RecordingPlayerModal
          scheduleId={selected.scheduleId}
          title={selected.className}
          scheduledStart={selected.start}
          scheduledEnd={selected.end}
          timeZone={selected.timeZone}
          open
          onOpenChange={(open) => !open && setSelected(undefined)}
        />
      )}
    </MetricCard>
  );
}

function RecordedLibrary({ scope, onWatch }: { scope: Scope; onWatch: Watch }) {
  const t = useTranslations("adminDashboard");
  const { when, watchLabel } = useRecordingText();
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const recorded = useRecordedPage(scope, cursors.at(-1) ?? null);
  if (recorded instanceof Error)
    return (
      <p role="alert" className="text-sm text-muted-foreground">
        {t("recordedLoadError")}
      </p>
    );
  const timeZone = recorded?.timeZone;
  const columns: ColumnDef<Row>[] = [
    {
      accessorKey: "className",
      header: t("course"),
      meta: { className: "font-medium" },
    },
    {
      id: "date",
      header: t("recordedDate"),
      cell: ({ row }) => timeZone && when(row.original, timeZone),
      meta: { className: "whitespace-nowrap tabular-nums" },
    },
    {
      id: "watch",
      header: () => <span className="sr-only">{t("recordedWatch")}</span>,
      cell: ({ row }) =>
        timeZone && (
          <Button
            variant="outline"
            size="sm"
            aria-label={watchLabel(row.original, timeZone)}
            onClick={() => onWatch(row.original, timeZone)}
          >
            <PlayCircle aria-hidden />
            {t("recordedWatch")}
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
      scrollLabel={t("recordedTitle")}
      emptyMessage={
        recorded?.nextCursor || cursors.length > 1
          ? t("recordedEmptyPage")
          : t("recordedEmpty")
      }
      server={{
        sorting: [],
        columnFilters: [],
        onSortingChange: noTableState,
        onColumnFiltersChange: noTableState,
        pageIndex: cursors.length - 1,
        hasNext: Boolean(recorded?.nextCursor),
        isLoading: !recorded,
        onPrevious: () => setCursors((current) => current.slice(0, -1)),
        onNext: () => {
          const next = recorded?.nextCursor;
          if (next) setCursors((current) => [...current, next]);
        },
      }}
    />
  );
}
