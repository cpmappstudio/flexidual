"use client";

import type { Ref } from "react";
import { DataTable } from "@/components/table/data-table";
import type { DataTableProps } from "@/lib/table/types";
import { cn } from "@/lib/utils";

export const scoreColumnClassName =
  "text-center [thead_&]:px-1.5 whitespace-normal [overflow-wrap:anywhere] [tbody_&]:p-0";

export function EmptyGradeValue({ label }: { label: string }) {
  return (
    <span className="text-muted-foreground" title={label}>
      <span aria-hidden="true">—</span>
      <span className="sr-only">{label}</span>
    </span>
  );
}

export function CourseGradebookTable<TData>({
  ref,
  className,
  ...props
}: DataTableProps<TData> & {
  ref?: Ref<HTMLDivElement>;
  className?: string;
}) {
  return (
    <div
      ref={ref}
      className={cn(
        "min-w-0 [&_table]:border-separate [&_table]:border-spacing-0 [&_:is(th,td)]:border-r [&_:is(th,td)]:border-b [&_thead_th]:border-[color-mix(in_oklab,var(--primary)_85%,black)] [&_tr>:last-child]:border-r-0 [&_tbody:last-child>tr:last-child>td]:border-b-0 [&_thead>tr:nth-child(2)>th]:text-muted/80",
        className,
      )}
    >
      <DataTable {...props} />
    </div>
  );
}
