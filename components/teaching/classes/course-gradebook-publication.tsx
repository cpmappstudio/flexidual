"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { useFormatter, useTranslations } from "next-intl";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { EntityDialog } from "@/components/ui/entity-dialog";
import { getErrorMessage, parseConvexError } from "@/lib/error-utils";

type Publication = NonNullable<
  FunctionReturnType<typeof api.courseGradebookPublications.getState>["latest"]
>;
type Result = FunctionReturnType<
  typeof api.courseGradebookPublications.getResults
>["page"][number];
export type GradebookPendingReview = {
  activity: Publication["activities"][number];
  cell: Result["cells"][number];
  studentId: Id<"users">;
};

export function CourseGradebookPublication({
  classId,
  groupId,
  groupName,
  onClose,
  onReview,
  onGroupChange,
}: {
  classId: Id<"classes">;
  groupId: string | null;
  groupName: string;
  onClose: () => void;
  onReview: (review: GradebookPendingReview) => boolean;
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
  const { results, status, loadMore } = usePaginatedQuery(
    api.courseGradebookPublications.getResults,
    publication ? { publicationId: publication._id } : "skip",
    { initialNumItems: 25 },
  );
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
        if (state?.active && (!otherActive || replaceOther))
          await cancel({ publicationId: state.active._id });
        operation.current ??= crypto.randomUUID();
        await prepare({ classId, groupId, operationId: operation.current });
        operation.current = undefined;
        setReviewedFinal(undefined);
      }),
    [run, state, otherActive, cancel, prepare, classId, groupId],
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
  const failureKey =
    publication?.failure === "GRADEBOOK_PUBLICATION_CANCELLED"
      ? "cancelled"
      : publication?.failure === "GRADEBOOK_PUBLICATION_FAILED"
        ? "error"
        : "changed";
  return (
    <EntityDialog
      open
      title={t("gradebook.publication.reviewTitle", { group: groupName })}
      maxWidth="sm:max-w-3xl"
      cancelLabel={t("common.close")}
      showSubmit={Boolean(ready)}
      isSubmitting={busy}
      submitDisabled={finalChanged}
      submitLabel={t(
        reviewedFinal?.id
          ? "gradebook.publication.updateFinal"
          : state?.published
            ? "gradebook.publication.update"
            : "gradebook.publication.publish",
      )}
      onOpenChange={(open) => {
        if (!open && !working.current) onClose();
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (!ready || !publication || finalChanged || !reviewedFinal) return;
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
            {t("gradebook.publication.publishedAt", {
              date: format.dateTime(state.published.publishedAt!, {
                dateStyle: "medium",
                timeStyle: "short",
              }),
            })}
          </p>
        )}
        <p role="status" aria-live="polite">
          {otherActive
            ? t("gradebook.publication.otherActive")
            : busy || preparing || !state
              ? t("gradebook.publication.checking")
              : ready
                ? t("gradebook.publication.status.ready", {
                    processed: publication!.processedStudents,
                  })
                : publication?.status === "blocked"
                  ? t("gradebook.publication.status.blocked", {
                      count: publication.blockedStudents,
                    })
                  : t(`gradebook.publication.${failureKey}`)}
        </p>
        {ready && (
          <p>
            {t("gradebook.publication.confirmDescription", {
              group: groupName,
              count: publication!.processedStudents,
            })}
            {reviewedFinal?.id && ` ${t("gradebook.publication.updatesFinal")}`}
          </p>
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
        {publication && !busy && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b">
                  <th className="p-2 text-left">{t("navigation.student")}</th>
                  <th className="p-2 text-right">
                    {t("gradebook.scaleGrade", {
                      max: publication.context.policy.scaleMax,
                    })}
                  </th>
                </tr>
              </thead>
              <tbody>
                {results.map((row) => (
                  <tr key={row._id} className="border-b align-top">
                    <td className="p-2">
                      {row.studentName}
                      <ul className="mt-1 space-y-1">
                        {row.cells
                          .filter((cell) => cell.issue)
                          .map((cell) => {
                            const activity = publication.activities.find(
                              (a) => a.id === cell.activityId,
                            )!;
                            return (
                              <li key={cell.activityId}>
                                <Button
                                  type="button"
                                  variant="link"
                                  className="h-auto whitespace-normal p-0 text-left text-destructive"
                                  onClick={() => {
                                    if (
                                      !onReview({
                                        activity,
                                        cell,
                                        studentId: row.studentId,
                                      })
                                    )
                                      setError(
                                        t("gradebook.publication.changed"),
                                      );
                                  }}
                                >
                                  {activity.title}:{" "}
                                  {t(
                                    `gradebook.publication.issue.${cell.issue!}`,
                                  )}
                                </Button>
                              </li>
                            );
                          })}
                      </ul>
                      {row.total.reason &&
                        !row.cells.some((cell) => cell.issue) && (
                          <span className="text-destructive">
                            {t(
                              `gradebook.totalUnavailable.${row.total.reason}`,
                            )}
                          </span>
                        )}
                    </td>
                    <td className="p-2 text-right tabular-nums">
                      {row.complete &&
                      row.canPublish &&
                      row.total.grade !== null
                        ? format.number(row.total.grade)
                        : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {status === "CanLoadMore" && (
          <Button type="button" variant="outline" onClick={() => loadMore(25)}>
            {t("gradebook.publication.loadMore")}
          </Button>
        )}
        {(status === "LoadingFirstPage" || status === "LoadingMore") &&
          publication && <p role="status">{t("common.loading")}</p>}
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
