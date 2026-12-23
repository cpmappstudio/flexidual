"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useFormatter, useTranslations } from "next-intl";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { EntityDialog } from "@/components/ui/entity-dialog";
import { Button } from "@/components/ui/button";
import { CourseGradingWeightsFields } from "@/components/settings/grading-weights-fields";
import {
  getGradingCategories,
  gradingWeightInputs,
  parseGradingWeightInputs,
  sameGradingWeights,
  type GradingWeightInputs,
} from "@/lib/grading-weights";
import { FINAL_GRADE_CATEGORY } from "@/lib/gradebook";
import { parseConvexError } from "@/lib/error-utils";
import { useGradingCategoryName } from "@/hooks/use-grading-category-name";

export function CourseGradebookWeights({
  classId,
  editable,
  activities,
  onClose,
}: {
  classId: Id<"classes">;
  editable: boolean;
  activities: FunctionReturnType<typeof api.courseGradebook.get>["activities"];
  onClose: () => void;
}) {
  const t = useTranslations();
  const format = useFormatter();
  const data = useQuery(api.academicSettings.getGradingWeightsForCourse, {
    classId,
  });
  const update = useMutation(api.classes.update);
  const [edit, setEdit] = useState<{
    value: GradingWeightInputs | null;
    version: number;
  }>();
  const [busy, setBusy] = useState(false);
  const value = edit
    ? edit.value
    : data?.overridden
      ? gradingWeightInputs(data.weights)
      : null;
  const weights = value === null ? null : parseGradingWeightInputs(value);
  const effective = value === null ? data?.institutionalWeights : weights;
  const stale = !!edit && edit.version !== data?.version;
  const canSave =
    editable &&
    !!data &&
    !!edit &&
    !busy &&
    !stale &&
    (value === null || !!weights) &&
    !sameGradingWeights(weights, data.overridden ? data.weights : null);
  const categories = getGradingCategories(effective);
  const unused = activities.some((a) => a.category === FINAL_GRADE_CATEGORY)
    ? []
    : categories.filter(
        (w) =>
          w.weightBps && !activities.some((a) => a.category === w.category),
      );
  const categoryName = useGradingCategoryName();
  return (
    <EntityDialog
      open
      title={t("gradebook.teacher.courseWeights")}
      showSubmit={editable}
      submitDisabled={!canSave}
      isSubmitting={busy}
      submitLabel={t("common.save")}
      cancelLabel={t(editable ? "common.cancel" : "common.close")}
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
      onSubmit={async (e) => {
        e.preventDefault();
        if (!canSave) return;
        setBusy(true);
        try {
          await update({
            classId,
            gradingWeights: weights,
            expectedGradingWeightsVersion: edit.version,
            replaceCategories: true,
          });
          toast.success(t("grading.weights.saved"));
          onClose();
        } catch (error) {
          toast.error(
            t(
              parseConvexError(error)?.code === "GRADING_CATEGORY_IN_USE"
                ? "gradebook.manual.categoryInUse"
                : "grading.weights.saveError",
            ),
          );
        } finally {
          setBusy(false);
        }
      }}
    >
      {!data ? (
        <p role="status">{t("common.loading")}</p>
      ) : (
        <div className="grid gap-4">
          {editable ? (
            <CourseGradingWeightsFields
              value={value}
              institutionalWeights={data.institutionalWeights}
              disabled={busy || stale}
              onChangeAction={(value) =>
                setEdit({ version: data.version, value })
              }
            />
          ) : effective ? (
            <dl className="divide-y">
              {categories.map((w) => (
                <div
                  key={w.category}
                  className="flex justify-between gap-4 py-2"
                >
                  <dt className="break-all">
                    {categoryName(w.category, w.name)}
                  </dt>
                  <dd className="font-bold">{w.weightBps / 100} %</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p>{t("grading.weights.notConfigured")}</p>
          )}
          {activities.length > 0 && unused.length > 0 && (
            <p role="status" className="text-sm text-muted-foreground">
              {t("gradebook.teacher.unused", {
                count: unused.length,
                categories: format.list(
                  unused.map((w) => categoryName(w.category, w.name)),
                  {
                    type: "conjunction",
                  },
                ),
              })}
            </p>
          )}
          {stale && (
            <div role="alert">
              {t("grading.weights.stale")}
              <Button
                type="button"
                variant="outline"
                onClick={() => setEdit(undefined)}
              >
                {t("grading.weights.reload")}
              </Button>
            </div>
          )}
        </div>
      )}
    </EntityDialog>
  );
}
