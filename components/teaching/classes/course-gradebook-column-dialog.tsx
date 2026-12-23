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
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { getGradingCategories } from "@/lib/grading-weights";
import { acceptsFinalGrade } from "@/lib/gradebook";
import { isValidPoints } from "@/lib/grading";
import { getErrorMessage, parseConvexError } from "@/lib/error-utils";
import { useGradingCategoryName } from "@/hooks/use-grading-category-name";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { CourseGradebookConfirmation } from "./course-gradebook-confirmation";

type Props = {
  classId: Id<"classes">;
  groupId: string | null;
  columnId?: Id<"courseGradebookColumns">;
  onClose: () => void;
  onSaved: (groupId: string | null) => void;
};

export function CourseGradebookColumnDialog(props: Props) {
  const t = useTranslations();
  const policy = useQuery(api.academicSettings.getGradingForCourse, {
    classId: props.classId,
  });
  const weights = useQuery(api.academicSettings.getGradingWeightsForCourse, {
    classId: props.classId,
  });
  const record = useQuery(
    api.courseGradebookColumns.get,
    props.columnId ? { columnId: props.columnId } : "skip",
  );
  if (record === null)
    return (
      <EntityDialog
        open
        title={t("gradebook.manual.edit")}
        onOpenChange={(open) => {
          if (!open) props.onClose();
        }}
        onSubmit={(event) => event.preventDefault()}
        submitDisabled
      >
        <p role="alert">{t("gradebook.manual.notFound")}</p>
      </EntityDialog>
    );
  if (!policy || !weights || (props.columnId && record === undefined))
    return (
      <EntityDialog
        open
        title={t("gradebook.manual.create")}
        onOpenChange={(open) => {
          if (!open) props.onClose();
        }}
        onSubmit={(event) => event.preventDefault()}
        submitDisabled
      >
        <Skeleton className="h-48" />
      </EntityDialog>
    );
  return (
    <ColumnForm {...props} policy={policy} weights={weights} record={record} />
  );
}

function ColumnForm({
  policy: currentPolicy,
  weights,
  record,
  ...props
}: Props & {
  policy: FunctionReturnType<typeof api.academicSettings.getGradingForCourse>;
  weights: FunctionReturnType<
    typeof api.academicSettings.getGradingWeightsForCourse
  >;
  record?: NonNullable<
    FunctionReturnType<typeof api.courseGradebookColumns.get>
  >;
}) {
  const t = useTranslations();
  const id = useId();
  const create = useMutation(api.courseGradebookColumns.create);
  const update = useMutation(api.courseGradebookColumns.update);
  const remove = useMutation(api.courseGradebookColumns.remove);
  const [policy, setPolicy] = useState(currentPolicy);
  const [initial, setInitial] = useState(record);
  const column = initial?.column;
  const locked = record?.locked ?? false;
  const [title, setTitle] = useState(column?.title ?? "");
  const [category, setCategory] = useState(column?.category ?? "");
  const [maxPoints, setMaxPoints] = useState(
    String(column?.grading.maxPoints ?? policy.defaultMaxPoints),
  );
  const [groupId, setGroupId] = useState(
    column?.academicPeriodGroup?.groupId ?? props.groupId ?? "",
  );
  const [operationId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const [error, setError] = useState<string>();
  const categories = weights.weights
    ? getGradingCategories(weights.weights)
    : [];
  const groups = policy.periodGroups;
  const options = groups?.groups.filter(
    (group) =>
      !acceptsFinalGrade(group) ||
      group.id === column?.academicPeriodGroup?.groupId,
  );
  const decimals =
    column?.grading.maxPoints === Number(maxPoints)
      ? column.grading.decimalPlaces
      : policy.decimalPlaces;
  const dirty =
    title !== (column?.title ?? "") ||
    category !== (column?.category ?? "") ||
    maxPoints !==
      String(column?.grading.maxPoints ?? policy.defaultMaxPoints) ||
    groupId !== (column?.academicPeriodGroup?.groupId ?? props.groupId ?? "");
  const { requestDiscard, pendingAction, cancelDiscard } =
    useUnsavedChanges(dirty);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const valid =
    title.trim().length > 0 &&
    title.trim().length <= 160 &&
    categories.some((row) => row.category === category) &&
    maxPoints.trim() !== "" &&
    Number(maxPoints) > 0 &&
    isValidPoints(Number(maxPoints), 1_000_000, decimals) &&
    (!groups ||
      (locked && column && !column.academicPeriodGroup) ||
      options?.some((group) => group.id === groupId));
  const grading =
    column && column.grading.maxPoints === Number(maxPoints)
      ? column.grading
      : {
          maxPoints: Number(maxPoints),
          scaleMax: policy.scaleMax,
          decimalPlaces: policy.decimalPlaces,
          ...(policy.passingPercentage === undefined
            ? {}
            : { passingPercentage: policy.passingPercentage }),
        };
  const selection =
    groups && groupId
      ? { periodId: groups.periodId, groupId, version: groups.version }
      : undefined;
  const categoryName = useGradingCategoryName();

  async function submit(removeColumn = false) {
    if (saving.current || (!removeColumn && !valid)) return;
    saving.current = true;
    setBusy(true);
    setError(undefined);
    try {
      if (removeColumn && column) {
        await remove({ columnId: column._id, expectedVersion: column.version });
        props.onClose();
        return;
      }
      const values = {
        title,
        category,
        maxPoints: Number(maxPoints),
        academicPeriodGroup: selection,
        expectedGrading: grading,
      };
      if (column)
        await update({
          ...values,
          columnId: column._id,
          expectedVersion: column.version,
        });
      else await create({ ...values, classId: props.classId, operationId });
      props.onSaved(groupId || null);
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

  return (
    <>
      <EntityDialog
        open
        title={t(column ? "gradebook.manual.edit" : "gradebook.manual.create")}
        isSubmitting={busy}
        submitDisabled={!valid || (Boolean(column) && !dirty)}
        submitLabel={t("common.save")}
        onOpenChange={(open) => {
          if (!open && !saving.current) requestDiscard(props.onClose);
        }}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
        leftActions={
          column ? (
            <Button
              type="button"
              variant="destructive"
              disabled={busy || locked}
              onClick={() => setConfirmingDelete(true)}
            >
              {t("common.delete")}
            </Button>
          ) : undefined
        }
      >
        <div className="grid gap-4">
          <div className="grid gap-2">
            <Label htmlFor={`${id}-name`}>
              {t("gradebook.manual.name")}{" "}
              <span className="text-destructive" aria-hidden="true">
                *
              </span>
            </Label>
            <Input
              id={`${id}-name`}
              value={title}
              maxLength={160}
              required
              disabled={busy}
              onChange={(event) => setTitle(event.target.value)}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor={`${id}-group`}>
              {t("gradebook.manual.group")}{" "}
              {groups && !(locked && column && !column.academicPeriodGroup) && (
                <span className="text-destructive" aria-hidden="true">
                  *
                </span>
              )}
            </Label>
            {groups && !(locked && column && !column.academicPeriodGroup) ? (
              <Select
                value={groupId}
                onValueChange={setGroupId}
                disabled={busy || locked}
                required
              >
                <SelectTrigger id={`${id}-group`} aria-required>
                  <SelectValue
                    placeholder={t("grading.periodGroup.placeholder")}
                  />
                </SelectTrigger>
                <SelectContent>
                  {options?.map((group) => (
                    <SelectItem key={group.id} value={group.id}>
                      {group.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <Input
                id={`${id}-group`}
                value={t(
                  groups ? "gradebook.ungrouped" : "gradebook.wholePeriod",
                )}
                disabled
              />
            )}
          </div>
          <div className="grid gap-2">
            <Label htmlFor={`${id}-category`}>
              {t("gradebook.manual.category")}{" "}
              <span className="text-destructive" aria-hidden="true">
                *
              </span>
            </Label>
            <Select
              value={category}
              onValueChange={setCategory}
              disabled={busy || locked}
              required
            >
              <SelectTrigger id={`${id}-category`} aria-required>
                <SelectValue
                  placeholder={t("gradebook.manual.selectCategory")}
                />
              </SelectTrigger>
              <SelectContent>
                {categories.map((row) => (
                  <SelectItem key={row.category} value={row.category}>
                    {categoryName(row.category, row.name)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {!weights.weights && (
              <p role="alert">{t("gradebook.manual.noCategories")}</p>
            )}
          </div>
          <div className="grid gap-2">
            <Label htmlFor={`${id}-maximum`}>
              {t("grading.maxPoints")}{" "}
              <span className="text-destructive" aria-hidden="true">
                *
              </span>
            </Label>
            <Input
              id={`${id}-maximum`}
              type="number"
              min={10 ** -decimals}
              max={1_000_000}
              step={10 ** -decimals}
              value={maxPoints}
              required
              disabled={busy || locked}
              onChange={(event) => setMaxPoints(event.target.value)}
            />
          </div>
          {error && (
            <div role="alert" className="space-y-2 text-sm text-destructive">
              <p>{error}</p>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  const refresh = () => {
                    if (record) {
                      setInitial(record);
                      setTitle(record.column.title);
                      setCategory(record.column.category);
                      setMaxPoints(String(record.column.grading.maxPoints));
                      setGroupId(
                        record.column.academicPeriodGroup?.groupId ?? "",
                      );
                    }
                    setPolicy(currentPolicy);
                    setError(undefined);
                  };
                  if (record) requestDiscard(refresh);
                  else refresh();
                }}
              >
                {t("gradebook.manual.refreshConfiguration")}
              </Button>
            </div>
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
      <CourseGradebookConfirmation
        deleting
        open={confirmingDelete}
        onOpenChange={setConfirmingDelete}
        onConfirm={() => {
          setConfirmingDelete(false);
          void submit(true);
        }}
      />
    </>
  );
}
