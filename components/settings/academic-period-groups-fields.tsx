"use client";

import { useId, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Slider } from "@/components/ui/slider";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  MAX_PERIOD_GROUP_NAME_LENGTH,
  academicPeriodDayCount,
  academicPeriodGroupRanges,
  distributeAcademicPeriodGroups,
  isValidAcademicPeriodGroupDates,
  parseAcademicPeriodGroupInputs,
  type AcademicPeriodGroupInput,
} from "@/lib/academic-period-groups";
import { addCivilDays, civilDayNumber } from "@/lib/time-zone";

export function AcademicPeriodGroupsFields({
  value,
  startDate,
  endDate,
  onChangeAction,
  disabled = false,
}: {
  value: AcademicPeriodGroupInput[] | null;
  startDate: string;
  endDate: string;
  onChangeAction: (value: AcademicPeriodGroupInput[] | null) => void;
  disabled?: boolean;
}) {
  const t = useTranslations("settings.academic.groups");
  const format = useFormatter();
  const id = useId();
  const count = value?.length ?? 0;
  const [previousCount, setPreviousCount] = useState(count);
  const [countInput, setCountInput] = useState(String(count || 2));
  if (previousCount !== count) {
    setPreviousCount(count);
    setCountInput(String(count || 2));
  }
  const days = academicPeriodDayCount(startDate, endDate);
  const ranges =
    days && value ? academicPeriodGroupRanges(startDate, value) : [];
  const valid =
    value === null ||
    parseAcademicPeriodGroupInputs(startDate, endDate, value) !== null;
  const total =
    value?.reduce((sum, row) => sum + (Number(row.percentage) || 0), 0) ?? 100;
  const groupName = (index: number) =>
    value?.[index].name || t("defaultName", { number: index + 1 });
  const dateLabel = (date: string) =>
    format.dateTime(new Date(`${date}T00:00:00Z`), {
      dateStyle: "medium",
      timeZone: "UTC",
    });

  function update(index: number, patch: Partial<AcademicPeriodGroupInput>) {
    if (value)
      onChangeAction(
        value.map((row, current) =>
          current === index ? { ...row, ...patch } : row,
        ),
      );
  }

  function updateEnds(ends: readonly string[]) {
    if (!value) return;
    const next = value.map((row, index) => ({
      ...row,
      endDate: ends[index] ?? row.endDate,
    }));
    if (isValidAcademicPeriodGroupDates(startDate, endDate, next))
      onChangeAction(next);
  }

  return (
    <fieldset disabled={disabled} className="grid min-w-0 gap-3">
      <legend className="mb-3 text-sm font-medium">{t("question")}</legend>
      <RadioGroup
        aria-label={t("question")}
        value={value === null ? "none" : "enabled"}
        disabled={disabled}
        onValueChange={(mode) =>
          onChangeAction(
            mode === "none"
              ? null
              : distributeAcademicPeriodGroups({
                  startDate,
                  endDate,
                  count: 2,
                  name: (number) => t("defaultName", { number }),
                }),
          )
        }
        className="grid gap-3 sm:grid-cols-2"
      >
        {(["none", "enabled"] as const).map((mode) => (
          <Label
            key={mode}
            htmlFor={`${id}-${mode}`}
            className="flex cursor-pointer items-start gap-3 rounded-lg border bg-sidebar p-3 font-normal"
          >
            <RadioGroupItem
              id={`${id}-${mode}`}
              value={mode}
              aria-labelledby={`${id}-${mode}-label`}
              aria-describedby={`${id}-${mode}-description`}
              disabled={mode === "enabled" && !days}
              className="mt-0.5"
            />
            <span>
              <span id={`${id}-${mode}-label`} className="block font-medium">
                {t(mode)}
              </span>
              <span
                id={`${id}-${mode}-description`}
                className="mt-1 block text-sm text-muted-foreground"
              >
                {t(`${mode}Description`)}
              </span>
            </span>
          </Label>
        ))}
      </RadioGroup>
      {!days && (
        <p className="text-sm text-muted-foreground">{t("datesRequired")}</p>
      )}
      {value !== null && days > 0 && (
        <>
          <div className="grid gap-2">
            <Label htmlFor={`${id}-count`}>{t("count")}</Label>
            <Input
              id={`${id}-count`}
              className="w-24"
              type="number"
              inputMode="numeric"
              min={2}
              max={days}
              step={1}
              required
              value={countInput}
              aria-describedby={`${id}-redistribution`}
              onChange={(event) => {
                setCountInput(event.target.value);
                const nextCount = Number(event.target.value);
                if (
                  Number.isInteger(nextCount) &&
                  nextCount >= 2 &&
                  nextCount <= days &&
                  nextCount !== count
                )
                  onChangeAction(
                    distributeAcademicPeriodGroups({
                      startDate,
                      endDate,
                      count: nextCount,
                      previous: value,
                      name: (number) => t("defaultName", { number }),
                    }),
                  );
              }}
            />
            <p
              id={`${id}-redistribution`}
              className="text-sm text-muted-foreground"
            >
              {t("redistributionHint")}
            </p>
          </div>
          {days > 2 && (
            <div className="grid gap-1">
              <span id={`${id}-boundaries`} className="text-sm font-medium">
                {t("boundaries")}
              </span>
              <Slider
                min={1}
                max={days - 1}
                step={1}
                minStepsBetweenValues={1}
                thumbCollisionBehavior="none"
                disabled={disabled || count === days}
                aria-labelledby={`${id}-boundaries`}
                className="[&_[data-slot=slider-range]]:hidden"
                value={value
                  .slice(0, -1)
                  .map(
                    (row) =>
                      civilDayNumber(row.endDate) -
                      civilDayNumber(startDate) +
                      1,
                  )}
                getAriaLabel={(index) =>
                  t("boundaryLabel", { name: groupName(index) })
                }
                getAriaValueText={(_, day) =>
                  dateLabel(addCivilDays(startDate, day - 1))
                }
                onValueChange={(values) => {
                  if (typeof values !== "number")
                    updateEnds(
                      values.map((day) => addCivilDays(startDate, day - 1)),
                    );
                }}
              />
              <div className="flex justify-between gap-3 text-xs text-muted-foreground">
                <span>{dateLabel(startDate)}</span>
                <span>{dateLabel(endDate)}</span>
              </div>
            </div>
          )}
          <div className="overflow-hidden rounded-md border">
            <Table className="bg-card" aria-label={t("column")}>
              <TableHeader className="bg-primary/95">
                <TableRow className="hover:bg-transparent">
                  <TableHead scope="col" className="text-muted">
                    {t("name")}
                  </TableHead>
                  <TableHead scope="col" className="text-muted">
                    {t("dateRange")}
                  </TableHead>
                  <TableHead scope="col" className="w-28 text-right text-muted">
                    {t("percentage")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {ranges.map((row, index) => (
                  <TableRow key={row.id}>
                    <TableHead scope="row">
                      <div className="flex min-w-0 items-center gap-2 py-1">
                        <span className="text-muted-foreground tabular-nums">
                          {index + 1}
                        </span>
                        <Input
                          className="min-w-32"
                          aria-label={t("nameLabel", { number: index + 1 })}
                          value={row.name}
                          maxLength={MAX_PERIOD_GROUP_NAME_LENGTH}
                          required
                          aria-invalid={!row.name.trim() || undefined}
                          aria-describedby={`${id}-validation`}
                          onChange={(event) =>
                            update(index, { name: event.target.value })
                          }
                        />
                      </div>
                    </TableHead>
                    <TableCell>
                      <div className="flex items-center gap-2 whitespace-nowrap text-sm">
                        <span>{dateLabel(row.startDate)}</span>
                        <span aria-hidden="true">–</span>
                        {index < count - 1 ? (
                          <Input
                            type="date"
                            className="min-w-36"
                            aria-label={t("boundaryLabel", {
                              name: groupName(index),
                            })}
                            value={row.endDate}
                            min={row.startDate}
                            max={addCivilDays(value[index + 1].endDate, -1)}
                            required
                            onChange={(event) =>
                              updateEnds(
                                value.map((group, current) =>
                                  current === index
                                    ? event.target.value
                                    : group.endDate,
                                ),
                              )
                            }
                          />
                        ) : (
                          <span>{dateLabel(row.endDate)}</span>
                        )}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Input
                        type="number"
                        className="text-right tabular-nums"
                        aria-label={t("percentageLabel", {
                          name: groupName(index),
                        })}
                        min={0}
                        max={100}
                        step={0.01}
                        required
                        value={row.percentage}
                        aria-invalid={!valid || undefined}
                        aria-describedby={`${id}-validation`}
                        onChange={(event) =>
                          update(index, { percentage: event.target.value })
                        }
                      />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
              <TableFooter>
                <TableRow>
                  <TableCell
                    colSpan={3}
                    className="text-right tabular-nums"
                    aria-live="polite"
                  >
                    {t("total", {
                      total: format.number(total, {
                        maximumFractionDigits: 2,
                      }),
                    })}
                  </TableCell>
                </TableRow>
              </TableFooter>
            </Table>
          </div>
          <p id={`${id}-validation`} className="text-sm text-muted-foreground">
            {t("validation")}
          </p>
        </>
      )}
    </fieldset>
  );
}
