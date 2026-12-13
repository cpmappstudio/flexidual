"use client";

import { useMemo } from "react";
import { useQueries } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { completeGradebookReport } from "@/lib/gradebook-report";

type Report = FunctionReturnType<typeof api.courseGradebook.get>;
type Cells = FunctionReturnType<typeof api.courseGradebook.getCells>;

export function useGradebookCells(
  classId: Id<"classes">,
  reports: Record<string, Report | undefined>,
) {
  const requests = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(reports).flatMap(([key, report]) =>
          (report?.cellBatches ?? []).map((cells, index) => [
            `${key}:${index}`,
            {
              query: api.courseGradebook.getCells,
              args: { classId, cells },
            },
          ]),
        ),
      ),
    [classId, reports],
  );
  const results = useQueries(requests) as Record<
    string,
    Cells | Error | undefined
  >;
  return Object.fromEntries(
    Object.entries(reports).map(([key, report]) => {
      if (!report) return [key, undefined];
      const batches = report.cellBatches.map(
        (_, index) => results[`${key}:${index}`],
      );
      const error = batches.find(
        (value): value is Error => value instanceof Error,
      );
      return [
        key,
        error ??
          (batches.some((value) => value === undefined)
            ? undefined
            : report.cellBatches.length
              ? completeGradebookReport(report, batches as Cells[])
              : report),
      ];
    }),
  ) as Record<string, Report | Error | undefined>;
}
