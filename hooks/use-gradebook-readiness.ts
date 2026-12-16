"use client";

import { useMemo } from "react";
import { useQueries } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useGradebookCells } from "./use-gradebook-cells";
import { gradebookReadiness } from "@/lib/gradebook-report";
import { GRADEBOOK_CELL_BUDGET, GRADEBOOK_PAGE_SIZE } from "@/lib/gradebook";

type Result = FunctionReturnType<
  typeof api.courseGradebookPublications.getReadiness
>;

export function useGradebookReadiness({
  classId,
  groupId,
  studentIds,
  activityCount,
  enabled,
}: {
  classId: Id<"classes">;
  groupId: string | null;
  studentIds: Id<"users">[];
  activityCount: number;
  enabled: boolean;
}) {
  const requests = useMemo(() => {
    const size = Math.max(
      1,
      Math.min(
        GRADEBOOK_PAGE_SIZE,
        Math.floor(GRADEBOOK_CELL_BUDGET / Math.max(1, activityCount)),
      ),
    );
    const ids = [...studentIds].sort();
    const batches = [];
    if (enabled)
      for (let offset = 0; offset < ids.length; offset += size)
        batches.push([
          String(offset),
          {
            query: api.courseGradebookPublications.getReadiness,
            args: {
              classId,
              groupId,
              studentIds: ids.slice(offset, offset + size),
            },
          },
        ]);
    return Object.fromEntries(batches);
  }, [classId, groupId, studentIds, activityCount, enabled]);
  const results = useQueries(requests) as Record<
    string,
    Result | Error | undefined
  >;
  const reports = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(results).map(([key, result]) => [
          key,
          result instanceof Error ? undefined : result,
        ]),
      ),
    [results],
  );
  const completed = useGradebookCells(classId, reports);
  const batches = Object.keys(requests).map((key) =>
    results[key] instanceof Error ? results[key] : completed[key],
  );
  const error = batches.find(
    (result): result is Error => result instanceof Error,
  );
  const loading = enabled && batches.some((result) => result === undefined);
  const rows = batches.flatMap((result) =>
    result && !(result instanceof Error) ? gradebookReadiness(result) : [],
  );
  return {
    error,
    loading,
    rows,
    ready:
      enabled &&
      !loading &&
      !error &&
      rows.length === studentIds.length &&
      rows.length > 0 &&
      rows.every((row) => row.canPublish),
  };
}
