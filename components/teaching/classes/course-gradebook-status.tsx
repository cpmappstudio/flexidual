"use client";

import { useState } from "react";
import { useMutation } from "convex/react";
import { useFormatter, useTranslations } from "next-intl";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { getErrorMessage, parseConvexError } from "@/lib/error-utils";

type Overview = FunctionReturnType<
  typeof api.courseGradebookPublications.getOverview
>;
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
  const format = useFormatter();
  const retry = useMutation(api.courseGradebookFinals.retry);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const final = overview.final;
  const failure =
    final?.status === "failed" ||
    (final?.status === "blocked" &&
      final.failure === "GRADEBOOK_FINAL_MISSING_STUDENT");
  const retryable =
    final?.status === "failed" &&
    final.failure === "GRADEBOOK_PUBLICATION_FAILED";
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline">
          {t(
            overview.hasUnpublishedChanges
              ? "gradebook.workflow.changed"
              : overview.publishedAt !== null
                ? "gradebook.workflow.published"
                : "gradebook.workflow.unpublished",
          )}
        </Badge>
        {overview.publishedAt !== null && (
          <span className="text-muted-foreground">
            {t("gradebook.publication.publishedAt", {
              date: format.dateTime(overview.publishedAt, {
                dateStyle: "medium",
                timeStyle: "short",
              }),
            })}
          </span>
        )}
      </div>
      <div className="grid gap-1 sm:text-right">
        <span>
          {groups.length
            ? t("gradebook.workflow.periodProgress", {
                published: overview.publishedCuts,
                total: overview.totalCuts,
              })
            : t("gradebook.wholePeriod")}
        </span>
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
            ) : (
              <Button
                type="button"
                variant="link"
                onClick={() =>
                  onReviewGroup(
                    final.blockedGroupId ?? groups.at(-1)?.id ?? null,
                  )
                }
              >
                {t("gradebook.workflow.resolveFinal")}
              </Button>
            )}
          </div>
        )}
        {overview.finalPublished && (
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
    </div>
  );
}
