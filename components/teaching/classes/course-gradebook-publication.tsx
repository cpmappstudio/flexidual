"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { useFormatter, useTranslations } from "next-intl";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { EntityDialog } from "@/components/ui/entity-dialog";
import { getErrorMessage, parseConvexError } from "@/lib/error-utils";
import type { gradebookReadiness } from "@/lib/gradebook-report";
import { isPlatformGradingCategory } from "@/lib/grading-weights";
import { CourseGradebookDrafts } from "./course-gradebook-drafts";
import { publicationActionKey } from "./course-gradebook-status";

export function CourseGradebookPublication({
  classId,
  groupId,
  groupName,
  rows,
  students,
  onClose,
  canPublish,
  onGroupChange,
}: {
  classId: Id<"classes">;
  groupId: string | null;
  groupName: string;
  rows: ReturnType<typeof gradebookReadiness>;
  students: { _id: Id<"users">; fullName: string }[];
  onClose: () => void;
  canPublish: () => boolean;
  onGroupChange: (groupId: string | null) => void;
}) {
  const t = useTranslations();
  const format = useFormatter();
  const state = useQuery(api.courseGradebookPublications.getState, {
    classId,
    groupId,
  });
  const prepare = useMutation(api.courseGradebookPublications.prepare);
  const publish = useMutation(api.courseGradebookPublications.publish);
  const cancel = useMutation(api.courseGradebookPublications.cancel);
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const initialized = useRef(false);
  const operation = useRef<string | undefined>(undefined);
  const [error, setError] = useState<string>();
  const publication = state?.latest;
  const ready = publication?.status === "ready" && state?.reviewValid;
  const preparing = publication?.status === "preparing" && state?.reviewValid;
  const otherActive =
    state?.active && state.active._id !== publication?._id
      ? state.active
      : null;
  const [reviewedFinal, setReviewedFinal] = useState<{
    id: Id<"courseGradebookFinals"> | null;
  }>();
  if (ready && state && reviewedFinal === undefined)
    setReviewedFinal({ id: state.final?.id ?? null });
  const finalChanged =
    reviewedFinal !== undefined &&
    reviewedFinal.id !== (state?.final?.id ?? null);
  const run = useCallback(
    async (action: () => Promise<unknown>) => {
      if (working.current) return;
      working.current = true;
      setBusy(true);
      setError(undefined);
      try {
        await action();
      } catch (failure) {
        const parsed = parseConvexError(failure);
        setError(
          parsed
            ? getErrorMessage(parsed, t)
            : t("gradebook.publication.error"),
        );
      } finally {
        working.current = false;
        setBusy(false);
      }
    },
    [t],
  );
  const review = useCallback(
    (replaceOther = false) =>
      run(async () => {
        if (!canPublish()) return onClose();
        if (state?.active && (!otherActive || replaceOther))
          await cancel({ publicationId: state.active._id });
        operation.current ??= crypto.randomUUID();
        await prepare({ classId, groupId, operationId: operation.current });
        operation.current = undefined;
        setReviewedFinal(undefined);
      }),
    [
      run,
      state,
      otherActive,
      cancel,
      prepare,
      classId,
      groupId,
      canPublish,
      onClose,
    ],
  );
  useEffect(() => {
    if (!state || initialized.current) return;
    initialized.current = true;
    if (
      (state.reviewValid &&
        (state.latest?.status === "ready" ||
          state.latest?.status === "preparing")) ||
      otherActive
    )
      return;
    void review();
  }, [state, otherActive, review]);
  const previous = state?.published;
  const draftCount = rows.reduce((count, r) => count + r.drafts.length, 0);
  const category = (key?: string, name?: string) =>
    key && isPlatformGradingCategory(key)
      ? t(`grading.weights.categories.${key}`)
      : (name ?? t("grading.weights.unclassified"));
  const updatingCutAndFinal = groupId !== null && !!reviewedFinal?.id;
  const actionLabel = t(
    updatingCutAndFinal
      ? "gradebook.publication.updateFinal"
      : publicationActionKey(
          groupId,
          !!state?.published || !!reviewedFinal?.id,
        ),
  );
  const failureKey =
    publication?.failure === "GRADEBOOK_PUBLICATION_CANCELLED"
      ? "cancelled"
      : publication?.failure === "GRADEBOOK_PUBLICATION_FAILED"
        ? "error"
        : "changed";
  return (
    <EntityDialog
      open
      title={
        previous
          ? t("gradebook.teacher.review")
          : groupId === null
            ? actionLabel
            : t("gradebook.publication.confirmTitle", { group: groupName })
      }
      maxWidth={previous ? "sm:max-w-xl" : "sm:max-w-lg"}
      cancelLabel={t(ready ? "common.cancel" : "common.close")}
      showSubmit={Boolean(ready)}
      isSubmitting={busy}
      submitDisabled={finalChanged}
      submitLabel={actionLabel}
      onOpenChange={(open) => {
        if (!open && !working.current) onClose();
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (!ready || !publication || finalChanged || !reviewedFinal) return;
        if (!canPublish()) return onClose();
        void run(async () => {
          const result = await publish({
            publicationId: publication._id,
            expectedFinalId: reviewedFinal.id,
          });
          if (result === "published") onClose();
          else setError(t("gradebook.publication.changed"));
        });
      }}
    >
      <div className="grid gap-4">
        {state?.published && (
          <p className="text-sm text-muted-foreground">
            {groupId !== null && <>{groupName} · </>}
            {t("gradebook.publication.publishedAt", {
              date: format.dateTime(state.published.publishedAt!, {
                dateStyle: "medium",
                timeStyle: "short",
              }),
            })}
          </p>
        )}
        <p role="status" aria-live="polite">
          {otherActive ? (
            t("gradebook.publication.otherActive")
          ) : busy || preparing || !state ? (
            t("gradebook.publication.checking")
          ) : ready && !previous && draftCount > 0 ? (
            <>
              {t(
                groupId === null
                  ? "gradebook.publication.status.finalWithDrafts"
                  : "gradebook.publication.status.gradesWithDrafts",
                { count: publication.processedStudents, draftCount },
              )}
              <span className="mt-2 block">
                {t("gradebook.publication.studentAccess")}
              </span>
            </>
          ) : ready ? (
            <>
              {t(
                previous
                  ? "gradebook.publication.status.updated"
                  : "gradebook.publication.status.ready",
                { count: publication.processedStudents },
              )}{" "}
              {t("gradebook.publication.notifyStudents", {
                count: publication.processedStudents,
              })}
            </>
          ) : publication?.status === "blocked" ? (
            t("gradebook.publication.status.blocked", {
              count: publication.blockedStudents,
            })
          ) : (
            t(`gradebook.publication.${failureKey}`)
          )}
        </p>
        {ready && publication && previous && (
          <div className="grid gap-2 text-sm [overflow-wrap:anywhere]">
            {[
              ...publication.context.weights,
              ...previous.context.weights
                .filter(
                  (old) =>
                    !publication.context.weights.some(
                      (w) => w.category === old.category,
                    ),
                )
                .map((w) => ({ ...w, weightBps: 0 })),
            ].map((weight) => {
              const old = previous.context.weights.find(
                (w) => w.category === weight.category,
              );
              if (
                old?.weightBps === weight.weightBps &&
                old.name === weight.name
              )
                return null;
              return (
                <p key={weight.category}>
                  {category(weight.category, weight.name)} ·{" "}
                  {format.number((old?.weightBps ?? 0) / 100)} % →{" "}
                  {format.number(weight.weightBps / 100)} %
                </p>
              );
            })}
            {publication.activities.map((a) => {
              const old = previous.activities.find((prev) => prev.id === a.id);
              if (!old || old.category === a.category) return null;
              return (
                <p key={a.id}>
                  {a.title} · {category(old.category, old.categoryName)} →{" "}
                  {category(a.category, a.categoryName)}
                </p>
              );
            })}
            <CourseGradebookDrafts
              rows={rows}
              students={students}
              activities={publication.activities.map((a) => ({
                id: a.id,
                title: a.title,
                maxPoints: a.grading.maxPoints,
              }))}
            />
          </div>
        )}
        {ready && updatingCutAndFinal && (
          <p>{t("gradebook.publication.updatesFinal")}</p>
        )}
        {finalChanged && (
          <div role="alert">
            <p>{t("gradebook.publication.finalChanged")}</p>
            <Button
              type="button"
              variant="outline"
              onClick={() => setReviewedFinal({ id: state?.final?.id ?? null })}
            >
              {t("gradebook.publication.reviewImpact")}
            </Button>
          </div>
        )}
        {otherActive && (
          <Button
            type="button"
            variant="outline"
            onClick={() => onGroupChange(otherActive.groupId)}
          >
            {t("gradebook.publication.continueOther", {
              group:
                otherActive.context.groupName ?? t("gradebook.wholePeriod"),
            })}
          </Button>
        )}
        {otherActive && (
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => void review(true)}
          >
            {t("gradebook.publication.reviewThisCut")}
          </Button>
        )}
        {!ready && !preparing && !busy && state && !otherActive && (
          <Button type="button" variant="outline" onClick={() => void review()}>
            {t("gradebook.publication.refresh")}
          </Button>
        )}
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
      </div>
    </EntityDialog>
  );
}
