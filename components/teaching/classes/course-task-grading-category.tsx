"use client";

import { useId, useState } from "react";
import { useQuery } from "convex/react";
import { useTranslations } from "next-intl";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useGradingCategoryName } from "@/hooks/use-grading-category-name";
import { getGradingCategories } from "@/lib/grading-weights";

// The category is chosen when an activity starts being graded. A course without
// weights has nothing to choose from: the server keeps the format's category.
export function useTaskGradingCategory({
  classId,
  active,
}: {
  classId: Id<"classes">;
  active: boolean;
}) {
  const controlId = useId();
  const [chosen, setChosen] = useState("");
  const course = useQuery(
    api.academicSettings.getGradingWeightsForCourse,
    active ? { classId } : "skip",
  );
  const categories = course?.weights
    ? getGradingCategories(course.weights)
    : undefined;
  const value = categories?.some((row) => row.category === chosen)
    ? chosen
    : "";
  return {
    controlId,
    categories,
    value,
    selection: value || undefined,
    required: !!categories && !value,
    choose: setChosen,
  };
}

export function TaskGradingCategoryField({
  state,
  disabled,
  onChangeAction,
}: {
  state: ReturnType<typeof useTaskGradingCategory>;
  disabled: boolean;
  onChangeAction?: () => void;
}) {
  const t = useTranslations();
  const categoryName = useGradingCategoryName();
  if (!state.categories) return null;
  return (
    <div className="min-w-0 space-y-2 sm:col-span-2">
      <Label htmlFor={state.controlId}>
        {t("grading.weights.category")}{" "}
        <span className="text-destructive" aria-hidden="true">
          *
        </span>
      </Label>
      <Select
        required
        disabled={disabled}
        value={state.value}
        onValueChange={(category) => {
          state.choose(category);
          onChangeAction?.();
        }}
      >
        <SelectTrigger
          id={state.controlId}
          className="min-h-11 min-w-0"
          aria-required
        >
          <SelectValue placeholder={t("gradebook.manual.selectCategory")} />
        </SelectTrigger>
        <SelectContent>
          {state.categories.map((row) => (
            <SelectItem
              key={row.category}
              value={row.category}
              className="min-h-11"
            >
              {categoryName(row.category, row.name)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

export function taskGradingCategoryErrorKey(code: string) {
  if (code.includes("GRADING_CATEGORY_REQUIRED")) return "categoryRequired";
  if (code.includes("TASK_GRADING_CATEGORY_LOCKED")) return "categoryLocked";
  if (code.includes("GRADING_CATEGORY_CHANGED")) return "categoryChanged";
  return undefined;
}
