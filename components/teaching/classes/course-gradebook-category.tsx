"use client";

import { useState } from "react";
import type { FunctionReturnType } from "convex/server";
import { useMutation } from "convex/react";
import { ChevronDown } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  GRADING_CATEGORIES,
  GRADING_WEIGHT_TOTAL,
  type GradingWeights,
  isPlatformGradingCategory,
} from "@/lib/grading-weights";
import { getErrorMessage, parseConvexError } from "@/lib/error-utils";

type Activity = FunctionReturnType<
  typeof api.courseGradebook.get
>["activities"][number];

export function CourseGradebookCategory({
  activity,
  gradesSaved,
  weights,
}: {
  activity: Activity;
  gradesSaved: () => boolean;
  weights: GradingWeights | null;
}) {
  const t = useTranslations();
  const format = useFormatter();
  const update = useMutation(api.courseGradebook.setActivityCategory);
  const [saving, setSaving] = useState(false);
  const label =
    activity.category && isPlatformGradingCategory(activity.category)
      ? t(`grading.weights.categories.${activity.category}`)
      : (activity.categoryName ?? t("grading.weights.unclassified"));

  const weight = (key: string | undefined) =>
    weights?.find((w) => w.category === key)?.weightBps;
  const name =
    weights && activity.category && !weight(activity.category)
      ? label + " · 0 %"
      : label;
  if ("manual" in activity || activity.categoryVersion === undefined)
    return <span className="text-xs font-semibold">{name}</span>;

  const { id: taskId, categoryVersion: expectedUpdatedAt } = activity;
  async function select(category: string) {
    if (
      saving ||
      category === activity.category ||
      !isPlatformGradingCategory(category) ||
      !gradesSaved()
    )
      return;
    setSaving(true);
    try {
      await update({ taskId, category, expectedUpdatedAt });
    } catch (error) {
      const parsed = parseConvexError(error);
      toast.error(
        parsed ? getErrorMessage(parsed, t) : t("courseTasks.saveError"),
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className="inline-flex min-h-7 max-w-full cursor-pointer items-center justify-center gap-1 rounded-md border border-white/60 bg-black/10 px-1.5 py-0.5 text-xs font-medium text-white transition-colors hover:bg-black/30 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:cursor-wait disabled:opacity-70 data-[state=open]:bg-black/30 pointer-coarse:min-h-11"
        type="button"
        disabled={saving}
        aria-busy={saving}
        aria-label={t("gradebook.categoryFor", {
          name: activity.title,
          category: label,
        })}
      >
        {name}
        <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuRadioGroup
          value={activity.category}
          onValueChange={select}
        >
          {GRADING_CATEGORIES.map((category) => (
            <DropdownMenuRadioItem key={category} value={category}>
              {t(`grading.weights.categories.${category}`)}
              {weights && (
                <span aria-hidden="true" className="ml-auto pl-4 tabular-nums">
                  {format.number(
                    (weight(category) ?? 0) / GRADING_WEIGHT_TOTAL,
                    { style: "percent", maximumFractionDigits: 2 },
                  )}
                </span>
              )}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
