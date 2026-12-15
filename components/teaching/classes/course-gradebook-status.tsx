"use client";

import { useState } from "react";
import { useMutation } from "convex/react";
import { useTranslations } from "next-intl";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { getErrorMessage, parseConvexError } from "@/lib/error-utils";

type Overview = FunctionReturnType<
  typeof api.courseGradebookPublications.getOverview
>;

export function publicationActionKey(
  groupId: string | null,
  updating: boolean,
) {
  if (groupId === null)
    return updating
      ? "gradebook.publication.updateFinalGrade"
      : "gradebook.publication.publishFinalGrade";
  return updating
    ? "gradebook.publication.update"
    : "gradebook.publication.open";
}

export function CourseGradebookStatus({
  classId,
  overview,
  groups,
  students,
  onFinal,
  onReviewGroup,
}: {
  classId: Id<"classes">;
  overview: Overview;
  groups: { id: string; name: string }[];
  students: { _id: Id<"users">; fullName: string }[];
  onFinal: () => void;
  onReviewGroup: (groupId: string | null) => void;
}) {
  const t = useTranslations();
  const retry = useMutation(api.courseGradebookFinals.retry);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const final = overview.final;
  const canViewFinal =
    !!overview.finalPublished ||
    (groups.length === 0 && overview.publishedAt !== null);
  const failure =
    final?.status === "failed" ||
    (final?.status === "blocked" &&
      final.failure === "GRADEBOOK_FINAL_MISSING_STUDENT");
  const retryable =
    final?.status === "failed" &&
    final.failure === "GRADEBOOK_PUBLICATION_FAILED";
  if (final?.status !== "preparing" && !failure && !canViewFinal && !error)
    return null;
  return (
    <div className="grid justify-items-end gap-1 text-sm">
      {final?.status === "preparing" && (
        <span role="status" aria-live="polite">
          {t(
            overview.finalPublished
              ? "gradebook.workflow.updatingFinal"
              : "gradebook.workflow.calculatingFinal",
          )}
        </span>
      )}
      {failure && (
        <div role="alert" className="text-destructive">
          <p>
            {t(
              final.failure === "GRADEBOOK_FINAL_MISSING_STUDENT"
                ? "gradebook.workflow.missingStudent"
                : retryable
                  ? "gradebook.workflow.finalError"
                  : "gradebook.workflow.finalChanged",
              {
                student:
                  students.find((s) => s._id === final.blockedStudentId)
                    ?.fullName ?? t("navigation.student"),
                group:
                  groups.find((g) => g.id === final.blockedGroupId)?.name ??
                  t("gradebook.wholePeriod"),
              },
            )}
          </p>
          {retryable ? (
            <Button
              type="button"
              variant="link"
              disabled={busy}
              onClick={async () => {
                if (busy) return;
                setBusy(true);
                setError(undefined);
                try {
                  await retry({ classId, expectedFinalId: final.id });
                } catch (failure) {
                  const parsed = parseConvexError(failure);
                  setError(
                    parsed
                      ? getErrorMessage(parsed, t)
                      : t("gradebook.publication.error"),
                  );
                } finally {
                  setBusy(false);
                }
              }}
            >
              {t("gradebook.workflow.retryFinal")}
            </Button>
          ) : groups.length > 0 ? (
            <Button
              type="button"
              variant="link"
              onClick={() =>
                onReviewGroup(final.blockedGroupId ?? groups.at(-1)?.id ?? null)
              }
            >
              {t("gradebook.workflow.resolveFinal")}
            </Button>
          ) : null}
        </div>
      )}
      {canViewFinal && (
        <Button
          type="button"
          variant="link"
          className="h-auto justify-end p-0"
          onClick={onFinal}
        >
          {t("gradebook.workflow.viewFinal")}
        </Button>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

export function CourseGradebookCutStatus({
  state,
}: {
  state:
    | Pick<Overview["cuts"][number], "publishedAt" | "hasUnpublishedChanges">
    | undefined;
}) {
  const t = useTranslations();
  if (!state) return null;
  return (
    <span
      className={`shrink-0 whitespace-nowrap text-xs font-normal ${state.hasUnpublishedChanges ? "text-primary" : state.publishedAt !== null ? "text-success" : "text-muted-foreground"}`}
    >
      {t(
        state.hasUnpublishedChanges
          ? "gradebook.workflow.changed"
          : state.publishedAt !== null
            ? "gradebook.workflow.published"
            : "gradebook.workflow.unpublished",
      )}
    </span>
  );
}
