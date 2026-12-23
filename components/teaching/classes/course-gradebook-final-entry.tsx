"use client";

import { useId, useState, type FormEvent, type KeyboardEvent } from "react";
import type { CellContext } from "@tanstack/react-table";
import { useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useFormatter, useTranslations } from "next-intl";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { isValidPoints } from "@/lib/grading";
import { getErrorMessage, parseConvexError } from "@/lib/error-utils";
import type { DataTableProps } from "@/lib/table/types";
import {
  CourseGradebookTable,
  scoreColumnClassName,
} from "./course-gradebook-table";
import {
  emptyGradeInputClassName,
  gradeInputClassName,
} from "./course-gradebook-grade-editor";
import { cn } from "@/lib/utils";

type Student = { _id: Id<"users">; fullName: string };
type EntryMeta = {
  className: string;
  values: Record<string, string>;
  invalid: Set<string>;
  busy: boolean;
  hintId: string;
  range: string;
  onChange: (studentId: string, value: string) => void;
};

function moveDown(event: KeyboardEvent<HTMLInputElement>, index: number) {
  if (event.key !== "Enter") return;
  // Enter goes to the next student, as in a spreadsheet, instead of saving.
  event.preventDefault();
  event.currentTarget.form?.querySelectorAll("input")[index + 1]?.focus();
}

// Defined once: a new cell component per render would drop the focus.
function EntryCell<TStudent extends Student>({
  row,
  column,
}: CellContext<TStudent, unknown>) {
  const t = useTranslations();
  const id = useId();
  const meta = column.columnDef.meta as EntryMeta;
  const { _id: studentId, fullName } = row.original;
  const invalid = meta.invalid.has(studentId);
  return (
    <div className="grid gap-2 px-1">
      <Label htmlFor={id} className="min-h-11 cursor-text justify-center">
        <span className="sr-only">
          {t("gradebook.manual.gradeFor", {
            name: t("gradebook.finalEntry.column"),
            student: fullName,
          })}
        </span>
        <Input
          id={id}
          aria-describedby={invalid ? `${id}-error` : meta.hintId}
          aria-invalid={invalid || undefined}
          inputMode="decimal"
          autoComplete="off"
          className={cn(gradeInputClassName, emptyGradeInputClassName)}
          value={meta.values[studentId] ?? ""}
          readOnly={meta.busy}
          onChange={(event) => meta.onChange(studentId, event.target.value)}
          onKeyDown={(event) => moveDown(event, row.index)}
        />
      </Label>
      {invalid && (
        <p
          id={`${id}-error`}
          role="alert"
          className="pb-2 text-sm text-destructive"
        >
          {meta.range}
        </p>
      )}
    </div>
  );
}

export function CourseGradebookFinalEntry<TStudent extends Student>({
  classId,
  groupId,
  groupName,
  students,
  policy,
  table,
}: {
  classId: Id<"classes">;
  groupId: string;
  groupName: string;
  students: TStudent[];
  policy: FunctionReturnType<typeof api.courseGradebook.get>["policy"];
  table: Omit<DataTableProps<TStudent>, "data" | "paginate"> & {
    className?: string;
  };
}) {
  const t = useTranslations();
  const format = useFormatter();
  const id = useId();
  const save = useMutation(api.courseGradebookColumns.saveFinalGrades);
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const { scaleMax: max, decimalPlaces } = policy;
  const grades = students.flatMap(({ _id: studentId }) => {
    const value = values[studentId]?.trim();
    // Decimals may be typed with a comma.
    return value
      ? [{ studentId, points: Number(value.replace(",", ".")) }]
      : [];
  });
  const invalid = new Set(
    grades
      .filter(({ points }) => !isValidPoints(points, max, decimalPlaces))
      .map(({ studentId }) => studentId),
  );
  useUnsavedChanges(grades.length > 0);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !grades.length || invalid.size) return;
    setBusy(true);
    setError(undefined);
    try {
      await save({
        classId,
        groupId,
        title: t("gradebook.finalEntry.column"),
        grades,
      });
    } catch (failure) {
      const parsed = parseConvexError(failure);
      setError(
        parsed ? getErrorMessage(parsed, t) : t("gradebook.manual.saveError"),
      );
    } finally {
      setBusy(false);
    }
  }

  const meta: EntryMeta = {
    className: scoreColumnClassName,
    values,
    invalid,
    busy,
    hintId: `${id}-hint`,
    range: t("gradebook.manual.gradeRange", { max, decimalPlaces }),
    onChange: (studentId, value) => {
      setValues((current) => ({ ...current, [studentId]: value }));
      setError(undefined);
    },
  };

  return (
    <form
      onSubmit={submit}
      data-pending-grade={grades.length > 0 || undefined}
      className="grid min-w-0 gap-3"
    >
      <p
        id={`${id}-hint`}
        className="max-w-prose text-sm text-muted-foreground"
      >
        {t("gradebook.finalEntry.hint", { group: groupName })}
      </p>
      <CourseGradebookTable
        {...table}
        paginate={false}
        data={students}
        columns={[
          ...table.columns,
          {
            id: "final-grade",
            header: () => (
              <>
                {t("gradebook.finalEntry.column")}&nbsp;
                <span className="text-xs font-medium whitespace-nowrap tabular-nums">
                  /{format.number(max)}
                </span>
              </>
            ),
            cell: EntryCell,
            enableSorting: false,
            meta,
          },
        ]}
      />
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <Button
        type="submit"
        className="justify-self-end pointer-coarse:min-h-11"
        disabled={busy || !grades.length || invalid.size > 0}
        aria-busy={busy || undefined}
      >
        {t("gradebook.finalEntry.save", {
          count: grades.length,
          total: students.length,
        })}
      </Button>
    </form>
  );
}
