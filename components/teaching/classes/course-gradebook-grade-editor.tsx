"use client";

import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useTranslations } from "next-intl";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { isValidPoints } from "@/lib/grading";
import { parseConvexError, getErrorMessage } from "@/lib/error-utils";
import { useGradebookGradeDraft } from "@/hooks/use-gradebook-grade-draft";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { CourseGradebookConfirmation } from "./course-gradebook-confirmation";

type Report = FunctionReturnType<typeof api.courseGradebook.get>;
export type ManualGradebookColumn = Extract<
  Report["activities"][number],
  { manual: true }
>;
export type GradebookScore = Report["rows"][number]["scores"][string];

export function CourseGradebookGradeEditor({
  column,
  score,
  studentId,
  studentName,
}: {
  column: ManualGradebookColumn;
  score: GradebookScore;
  studentId: Id<"users">;
  studentName: string;
}) {
  const t = useTranslations();
  const id = useId();
  const save = useMutation(api.courseGradebookColumns.saveGrade);
  const currentScore = score;
  const currentColumn = column;
  const {
    draft: edit,
    setDraft: setEdit,
    clearDraftIf,
  } = useGradebookGradeDraft(column.id, studentId);
  const [pending, setPending] = useState<{ version: number; points: string }>();
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const [error, setError] = useState<string>();
  const waiting = !!pending && (currentScore.version ?? 0) < pending.version;
  const points =
    edit?.points ??
    (waiting ? pending.points : String(currentScore.points ?? ""));
  const base = edit?.column ?? currentColumn;
  const value = points.trim() === "" ? null : Number(points);
  const dirty =
    !!edit &&
    (edit.badInput ||
      value !== edit.score.points ||
      value !== currentScore.points);
  const recoveredSave =
    !!edit &&
    !edit.badInput &&
    (currentScore.version ?? 0) > edit.score.version &&
    currentScore.points === value &&
    (currentScore.comment ?? "") === (edit.score.comment ?? "") &&
    currentColumn.version === edit.column.version;
  const clearConfirmed = useEffectEvent((operationId: string) => {
    clearDraftIf((draft) => draft.operationId === operationId);
  });
  useEffect(() => {
    if (edit && (recoveredSave || !dirty)) clearConfirmed(edit.operationId);
  }, [recoveredSave, dirty, edit]);
  const stale =
    dirty &&
    !busy &&
    !recoveredSave &&
    ((currentScore.version ?? 0) !== edit.score.version ||
      currentColumn.version !== edit.column.version);
  const valid =
    !edit?.badInput &&
    (value === null ||
      isValidPoints(value, base.maxPoints, base.decimalPlaces));
  const { requestDiscard, pendingAction, cancelDiscard } = useUnsavedChanges(
    dirty || busy || waiting,
  );

  async function submit() {
    if (
      saving.current ||
      waiting ||
      !edit ||
      !dirty ||
      !valid ||
      stale ||
      recoveredSave
    )
      return;
    saving.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const version = await save({
        columnId: column.id,
        studentId,
        points: value,
        comment: edit.score.comment ?? "",
        expectedVersion: edit.score.version ?? 0,
        expectedColumnVersion: edit.column.version,
        operationId: edit.operationId,
      });
      setPending({ version, points });
      clearDraftIf((draft) => draft.operationId === edit.operationId);
    } catch (failure) {
      const parsed = parseConvexError(failure);
      setError(
        parsed ? getErrorMessage(parsed, t) : t("gradebook.manual.saveError"),
      );
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  const fields = (
    <div className="grid gap-2">
      <Label htmlFor={id} className="sr-only">
        {t("gradebook.manual.gradeFor", {
          student: studentName,
          name: column.title,
        })}{" "}
        · {t("gradebook.scaleGrade", { max: base.maxPoints })}
      </Label>
      <Input
        id={id}
        className="mx-auto w-[calc(6ch+2rem)] max-w-full px-2 tabular-nums pointer-coarse:min-h-11"
        type="number"
        min={0}
        max={base.maxPoints}
        step={10 ** -base.decimalPlaces}
        value={points}
        readOnly={busy || waiting}
        aria-busy={busy || waiting || undefined}
        aria-invalid={!valid || undefined}
        aria-describedby={!valid || error || stale ? `${id}-error` : undefined}
        onChange={(event) => {
          const next = event.target.value;
          const badInput = event.target.validity.badInput;
          setEdit(
            !badInput &&
              (next.trim() === "" ? null : Number(next)) === currentScore.points
              ? undefined
              : {
                  ...(edit ?? {
                    score: {
                      points: currentScore.points,
                      comment: currentScore.comment,
                      version: currentScore.version ?? 0,
                    },
                    column: {
                      version: currentColumn.version,
                      maxPoints: currentColumn.maxPoints,
                      decimalPlaces: currentColumn.decimalPlaces,
                    },
                  }),
                  points: next,
                  badInput,
                  operationId: crypto.randomUUID(),
                },
          );
          setError(undefined);
        }}
      />
      {(!valid || error || stale) && (
        <div
          id={`${id}-error`}
          role="alert"
          className="space-y-2 text-sm text-destructive"
        >
          <p>
            {stale
              ? t("gradebook.manual.changed")
              : !valid
                ? t("gradebook.manual.invalidGrade")
                : error}
          </p>
          {stale ? (
            <Button
              type="button"
              variant="outline"
              onClick={() =>
                requestDiscard(() => {
                  setEdit(undefined);
                  setError(undefined);
                })
              }
            >
              {t("grading.loadCurrent")}
            </Button>
          ) : error ? (
            <Button type="submit" variant="outline">
              {t("common.save")}
            </Button>
          ) : null}
        </div>
      )}
    </div>
  );

  return (
    <>
      <form
        className="p-2"
        data-pending-grade={dirty || busy || waiting || undefined}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) void submit();
        }}
      >
        {fields}
      </form>
      <CourseGradebookConfirmation
        open={pendingAction !== null}
        onOpenChange={(open) => {
          if (!open) cancelDiscard();
        }}
        onConfirm={() => {
          cancelDiscard();
          pendingAction?.();
        }}
      />
    </>
  );
}
