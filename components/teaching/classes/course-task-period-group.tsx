"use client";

import { useId, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import type {
  CoursePeriodGroups,
  TaskAcademicPeriodGroupSelection,
} from "@/convex/model/academicPeriodGroups";
import {
  academicPeriodGroupForDate,
  academicPeriodGroupRanges,
} from "@/lib/academic-period-groups";
import { acceptsFinalGrade } from "@/lib/gradebook";
import { dateInTimeZone, localDateTimeToUtc } from "@/lib/time-zone";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export function useTaskPeriodGroup({
  configuration,
  active,
  dueAt,
  availableAt,
  timeZone,
  now,
}: {
  configuration?: CoursePeriodGroups;
  active: boolean;
  dueAt: string;
  availableAt: string;
  timeZone: string;
  now: number;
}) {
  const controlId = useId();
  const [manual, setManual] = useState<TaskAcademicPeriodGroupSelection>();
  const stale =
    manual !== undefined &&
    (manual.periodId !== configuration?.periodId ||
      manual.version !== configuration.version ||
      !configuration.groups.some((group) => group.id === manual.groupId));
  let automatic: string | undefined;
  if (active && configuration) {
    try {
      const localDate = dueAt || availableAt;
      const timestamp = localDate
        ? localDateTimeToUtc(localDate, timeZone)
        : now;
      automatic = academicPeriodGroupForDate(
        configuration,
        dateInTimeZone(timestamp, configuration.timeZone),
      );
    } catch {
      // Date fields validate incomplete or invalid input before saving.
    }
  }
  const options = configuration
    ? academicPeriodGroupRanges(
        configuration.startDate,
        configuration.groups,
      ).filter((group) => !acceptsFinalGrade(group))
    : [];
  const suggested = options.find((group) => group.id === automatic)?.id;
  const value = stale ? "" : (manual?.groupId ?? suggested ?? "");
  const selection: TaskAcademicPeriodGroupSelection | undefined =
    active && configuration && value
      ? {
          periodId: configuration.periodId,
          groupId: value,
          version: configuration.version,
        }
      : undefined;
  const error = !active
    ? undefined
    : stale
      ? ("changed" as const)
      : configuration && !selection
        ? ("required" as const)
        : undefined;
  return {
    active,
    configuration,
    controlId,
    value,
    selection,
    error,
    options,
    choose(groupId: string) {
      if (configuration)
        setManual({
          periodId: configuration.periodId,
          groupId,
          version: configuration.version,
        });
    },
  };
}

export function TaskPeriodGroupField({
  state,
  disabled,
  onChangeAction,
}: {
  state: ReturnType<typeof useTaskPeriodGroup>;
  disabled: boolean;
  onChangeAction?: () => void;
}) {
  const t = useTranslations("grading.periodGroup");
  const format = useFormatter();
  if (!state.active || (!state.configuration && !state.error)) return null;
  const selected = state.configuration?.groups.find(
    (group) => group.id === state.value,
  );
  const dateLabel = (date: string) =>
    format.dateTime(new Date(`${date}T00:00:00Z`), {
      dateStyle: "medium",
      timeZone: "UTC",
    });
  return (
    <div className="min-w-0 space-y-2 sm:col-span-2">
      <Label htmlFor={state.controlId}>{t("label")}</Label>
      {state.configuration && (
        <Select
          required
          disabled={disabled}
          value={state.value}
          onValueChange={(groupId) => {
            state.choose(groupId);
            onChangeAction?.();
          }}
        >
          <SelectTrigger
            id={state.controlId}
            className="min-h-11 min-w-0"
            aria-invalid={!!state.error || undefined}
            aria-describedby={
              state.error === "changed" ? `${state.controlId}-error` : undefined
            }
          >
            <SelectValue placeholder={t("placeholder")} className="min-w-0">
              {selected ? (
                <span className="truncate">{selected.name}</span>
              ) : undefined}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {state.options.map((group) => (
              <SelectItem key={group.id} value={group.id} className="min-h-11">
                {t("option", {
                  name: group.name,
                  start: dateLabel(group.startDate),
                  end: dateLabel(group.endDate),
                })}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {state.error === "changed" && (
        <p
          id={`${state.controlId}-error`}
          role="alert"
          className="text-sm text-destructive"
        >
          {t("changed")}
        </p>
      )}
    </div>
  );
}

export function taskPeriodGroupErrorKey(code: string) {
  if (code.includes("TASK_PERIOD_GROUP_REQUIRED")) return "required";
  if (code.includes("INVALID_TASK_PERIOD_GROUP")) return "invalid";
  if (code.includes("CUT_HAS_FINAL_GRADE")) return "finalGrade";
  if (
    code.includes("ACADEMIC_PERIOD_GROUPS_CHANGED") ||
    code.includes("TASK_PERIOD_GROUP_CHANGED")
  )
    return "changed";
  if (code.includes("TASK_PERIOD_GROUP_LOCKED")) return "locked";
  return undefined;
}
