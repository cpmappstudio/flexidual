"use client";

import { useId, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useTranslations } from "next-intl";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { EntityDialog } from "@/components/ui/entity-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { isValidPoints } from "@/lib/grading";
import { parseConvexError, getErrorMessage } from "@/lib/error-utils";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { CourseGradebookConfirmation } from "./course-gradebook-confirmation";

type Report = FunctionReturnType<typeof api.courseGradebook.get>;
export type ManualGradebookColumn = Extract<
  Report["activities"][number],
  { manual: true }
>;
export type GradebookScore = Report["rows"][number]["scores"][string];

export function CourseGradebookGradeDialog({
  column,
  score,
  studentId,
  studentName,
  onClose,
}: {
  column: ManualGradebookColumn;
  score: GradebookScore;
  studentId: Id<"users">;
  studentName: string;
  onClose: () => void;
}) {
  const t = useTranslations();
  const id = useId();
  const save = useMutation(api.courseGradebookColumns.saveGrade);
  const record = useQuery(api.courseGradebookColumns.get, {
    columnId: column.id,
    studentId,
  });
  const currentScore = record?.grade ?? score;
  const currentColumn = record
    ? {
        ...column,
        title: record.column.title,
        version: record.column.version,
        grading: record.column.grading,
        maxPoints: record.column.grading.maxPoints,
        decimalPlaces: record.column.grading.decimalPlaces,
      }
    : column;
  const [base, setBase] = useState({ score, column });
  const [points, setPoints] = useState(
    score.points === null ? "" : String(score.points),
  );
  const [comment, setComment] = useState(score.comment ?? "");
  const [operationId, setOperationId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const [error, setError] = useState<string>();
  const dirty =
    points !== (base.score.points === null ? "" : String(base.score.points)) ||
    comment !== (base.score.comment ?? "");
  const stale =
    currentScore.version !== base.score.version ||
    currentColumn.version !== base.column.version;
  const { requestDiscard, pendingAction, cancelDiscard } =
    useUnsavedChanges(dirty);
  const valid =
    comment.length <= 2000 &&
    (points.trim() === "" ||
      isValidPoints(
        Number(points),
        base.column.maxPoints,
        base.column.decimalPlaces,
      ));
  return (
    <>
      <EntityDialog
        open
        title={t("gradebook.manual.gradeFor", {
          student: studentName,
          name: column.title,
        })}
        isSubmitting={busy}
        submitDisabled={!dirty || !valid || stale || record === null}
        submitLabel={t("common.save")}
        onOpenChange={(open) => {
          if (!open && !saving.current) requestDiscard(onClose);
        }}
        onSubmit={async (event) => {
          event.preventDefault();
          if (saving.current || !dirty || !valid || stale || record === null)
            return;
          saving.current = true;
          setBusy(true);
          setError(undefined);
          try {
            await save({
              columnId: column.id,
              studentId,
              points: points.trim() === "" ? null : Number(points),
              comment,
              expectedVersion: base.score.version ?? 0,
              expectedColumnVersion: base.column.version,
              operationId,
            });
            onClose();
          } catch (failure) {
            const parsed = parseConvexError(failure);
            setError(
              parsed
                ? getErrorMessage(parsed, t)
                : t("gradebook.manual.saveError"),
            );
          } finally {
            saving.current = false;
            setBusy(false);
          }
        }}
      >
        <div className="grid gap-4">
          <div className="grid gap-2">
            <Label htmlFor={`${id}-points`}>
              {t("gradebook.scaleGrade", { max: base.column.maxPoints })}
            </Label>
            <Input
              id={`${id}-points`}
              type="number"
              min={0}
              max={base.column.maxPoints}
              step={10 ** -base.column.decimalPlaces}
              value={points}
              disabled={busy}
              aria-invalid={!valid || undefined}
              onChange={(event) => {
                setPoints(event.target.value);
                setOperationId(crypto.randomUUID());
              }}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor={`${id}-comment`}>{t("gradebook.comment")}</Label>
            <Textarea
              id={`${id}-comment`}
              value={comment}
              maxLength={2000}
              disabled={busy}
              onChange={(event) => {
                setComment(event.target.value);
                setOperationId(crypto.randomUUID());
              }}
            />
          </div>
          {stale && (
            <div role="alert" className="space-y-2">
              <p>{t("gradebook.manual.changed")}</p>
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  requestDiscard(() => {
                    setBase({
                      score: { ...score, ...currentScore },
                      column: currentColumn,
                    });
                    setPoints(
                      currentScore.points === null
                        ? ""
                        : String(currentScore.points),
                    );
                    setComment(currentScore.comment ?? "");
                    setOperationId(crypto.randomUUID());
                    setError(undefined);
                  })
                }
              >
                {t("grading.loadCurrent")}
              </Button>
            </div>
          )}
          {record === null && (
            <p role="alert">{t("gradebook.manual.notFound")}</p>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </div>
      </EntityDialog>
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
