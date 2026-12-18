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
import { ExpandToggle, MetricCard } from "./dashboard-card";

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

export function AdminRecordedSessions({ scope }: { scope: Scope }) {
  const t = useTranslations("adminDashboard");
  const format = useFormatter();
  const [expanded, setExpanded] = useState(false);
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const [selected, setSelected] = useState<Row & { timeZone: string }>();
  const cursor = (expanded && cursors.at(-1)) || null;
  const request = useMemo(
    () => ({ recorded: { query: list, args: { ...scope, cursor } } }),
    [scope, cursor],
  );
  const { recorded } = useQueries(request) as { recorded?: Result | Error };
  const result = recorded instanceof Error ? undefined : recorded;
  const when = (row: Row) =>
    format.dateTimeRange(new Date(row.start), new Date(row.end), {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: result?.timeZone,
    });
  // The player keeps its own copy: paging must not close an open recording.
  const watch = (row: Row) =>
    result && setSelected({ ...row, timeZone: result.timeZone });
  // The same action reads the same wherever it is offered.
  const watchLabel = (row: Row) =>
    t("recordedWatchClass", { course: row.className, date: when(row) });
  const columns: ColumnDef<Row>[] = [
    {
      accessorKey: "className",
      header: t("course"),
      meta: { className: "font-medium" },
    },
    {
      id: "date",
      header: t("recordedDate"),
      cell: ({ row }) => when(row.original),
      meta: { className: "whitespace-nowrap tabular-nums" },
    },
    {
      id: "watch",
      header: () => <span className="sr-only">{t("recordedWatch")}</span>,
      cell: ({ row }) => (
        <Button
          variant="outline"
          size="sm"
          aria-label={watchLabel(row.original)}
          onClick={() => watch(row.original)}
        >
          <PlayCircle aria-hidden />
          {t("recordedWatch")}
        </Button>
      ),
      meta: { className: "w-0 text-right" },
    },
  ];
  const empty =
    result?.nextCursor || cursors.length > 1
      ? t("recordedEmptyPage")
      : t("recordedEmpty");

  return (
    <MetricCard
      title={t("recordedTitle")}
      expanded={expanded}
      action={
        <ExpandToggle
          label={t("recordedLibrary")}
          expanded={expanded}
          onExpandedChange={(open) => {
            setExpanded(open);
            setCursors([null]);
          }}
        />
      }
    >
      {recorded instanceof Error ? (
        <p role="alert" className="text-sm text-muted-foreground">
          {t("recordedLoadError")}
        </p>
      ) : expanded ? (
        <DataTable
          data={result?.rows ?? []}
          columns={columns}
          bordered={false}
          scrollLabel={t("recordedTitle")}
          emptyMessage={empty}
          server={{
            sorting: [],
            columnFilters: [],
            onSortingChange: noTableState,
            onColumnFiltersChange: noTableState,
            pageIndex: cursors.length - 1,
            hasNext: Boolean(result?.nextCursor),
            isLoading: !result,
            onPrevious: () => setCursors((current) => current.slice(0, -1)),
            onNext: () => {
              const next = result?.nextCursor;
              if (next) setCursors((current) => [...current, next]);
            },
          }}
        />
      ) : !result ? (
        <div aria-busy="true" aria-label={t("recordedLoading")}>
          <Skeleton className="h-28 w-full" />
        </div>
      ) : result.rows.length ? (
        <ul className="-mx-2">
          {result.rows.slice(0, PREVIEW_ROWS).map((row) => (
            <li key={row.scheduleId}>
              <Button
                variant="ghost"
                aria-label={watchLabel(row)}
                className="group h-auto w-full cursor-pointer justify-start gap-3 px-2 py-2 text-left font-normal has-[>svg]:px-2"
                onClick={() => watch(row)}
              >
                <PlayCircle aria-hidden className="text-primary" />
                <span className="min-w-0">
                  <span className="block truncate font-medium">
                    {row.className}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground tabular-nums group-hover:text-accent-foreground">
                    {when(row)}
                  </span>
                </span>
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p role="status" className="text-sm text-muted-foreground">
          {result.nextCursor ? t("recordedNoneRecent") : t("recordedEmpty")}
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
