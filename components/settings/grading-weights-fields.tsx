"use client";

import { useId, useRef } from "react";
import { Plus, X } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { FlexidualLogo } from "@/components/ui/flexidual-logo";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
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
  MAX_GRADING_CATEGORIES,
  MAX_GRADING_CATEGORY_NAME_LENGTH,
  gradingWeightInputs,
  isPlatformGradingCategory,
  parseGradingWeightInputs,
  type GradingWeightInputs,
  type GradingWeights,
} from "@/lib/grading-weights";

export function GradingWeightsFields({
  value,
  onChangeAction,
  disabled = false,
}: {
  value: GradingWeightInputs;
  onChangeAction: (value: GradingWeightInputs) => void;
  disabled?: boolean;
}) {
  const t = useTranslations("grading.weights");
  const format = useFormatter();
  const id = useId();
  const focusCategory = useRef<string | null>(null);
  const total = value.reduce(
    (sum, row) => sum + (Number(row.percentage) || 0),
    0,
  );
  const invalid = !parseGradingWeightInputs(value);

  function update(
    category: string,
    patch: { name?: string; percentage?: string },
  ) {
    onChangeAction(
      value.map((row) =>
        row.category === category ? { ...row, ...patch } : row,
      ),
    );
  }

  return (
    <fieldset disabled={disabled} className="grid gap-3">
      <legend className="sr-only">{t("title")}</legend>
      <div className="overflow-hidden rounded-md border">
        <Table
          className="bg-card"
          aria-label={t("title")}
          scrollLabel={t("title")}
        >
          <TableHeader className="bg-primary/95">
            <TableRow className="hover:bg-transparent">
              <TableHead scope="col" className="text-muted">
                {t("category")}
              </TableHead>
              <TableHead scope="col" className="w-40 text-right text-muted">
                {t("percentage")}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {value.map((row, index) => {
              const platform = isPlatformGradingCategory(row.category);
              const name = isPlatformGradingCategory(row.category)
                ? t(`categories.${row.category}`)
                : (row.name ?? "");
              const label = name || t("namePlaceholder");
              return (
                <TableRow key={row.category}>
                  <TableHead scope="row" aria-label={label}>
                    <div className="flex min-w-0 items-center gap-2 py-1">
                      {platform ? (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <span
                              role="img"
                              aria-label={t("platformCategory")}
                              tabIndex={0}
                              className="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-primary/5 outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:size-11"
                            >
                              <FlexidualLogo stacked className="h-5 w-8" />
                            </span>
                          </TooltipTrigger>
                          <TooltipContent>
                            {t("platformCategoryTooltip")}
                          </TooltipContent>
                        </Tooltip>
                      ) : (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-9 shrink-0 rounded-full text-muted-foreground hover:text-destructive pointer-coarse:size-11"
                          aria-label={t("removeCategory", { name: label })}
                          onClick={() => {
                            focusCategory.current =
                              (value[index + 1] ?? value[index - 1])
                                ?.category ?? null;
                            onChangeAction(
                              value.filter(
                                (entry) => entry.category !== row.category,
                              ),
                            );
                          }}
                        >
                          <X className="size-4" aria-hidden="true" />
                        </Button>
                      )}
                      <Input
                        id={`${id}-${row.category}-name`}
                        ref={(input) => {
                          if (input && focusCategory.current === row.category) {
                            focusCategory.current = null;
                            input.focus();
                          }
                        }}
                        aria-label={t("categoryName", { number: index + 1 })}
                        className="min-w-0 read-only:cursor-default read-only:bg-muted/40"
                        value={name}
                        readOnly={platform}
                        maxLength={MAX_GRADING_CATEGORY_NAME_LENGTH}
                        placeholder={t("namePlaceholder")}
                        onChange={
                          platform
                            ? undefined
                            : (event) =>
                                update(row.category, {
                                  name: event.target.value,
                                })
                        }
                        required
                        aria-invalid={!name.trim() || undefined}
                        aria-describedby={`${id}-validation`}
                      />
                      <Label
                        className="sr-only"
                        htmlFor={`${id}-${row.category}`}
                      >
                        {label} (%)
                      </Label>
                    </div>
                  </TableHead>
                  <TableCell>
                    <Input
                      id={`${id}-${row.category}`}
                      className="text-right tabular-nums"
                      type="number"
                      min={0}
                      max={100}
                      step={0.01}
                      value={row.percentage}
                      onChange={(event) =>
                        update(row.category, {
                          percentage: event.target.value,
                        })
                      }
                      required
                      aria-invalid={invalid || undefined}
                      aria-describedby={`${id}-total ${id}-validation`}
                    />
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
          <TableFooter>
            <TableRow>
              <TableCell>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  className="size-9 rounded-full pointer-coarse:size-11"
                  aria-label={t("addCategory")}
                  disabled={value.length >= MAX_GRADING_CATEGORIES}
                  onClick={() => {
                    const category = `custom:${crypto.randomUUID()}`;
                    focusCategory.current = category;
                    onChangeAction([
                      ...value,
                      { category, name: "", percentage: "0" },
                    ]);
                  }}
                >
                  <Plus className="size-4" aria-hidden="true" />
                </Button>
              </TableCell>
              <TableCell
                id={`${id}-total`}
                className="text-right tabular-nums"
                aria-live="polite"
              >
                {t("total", {
                  total: format.number(total, { maximumFractionDigits: 2 }),
                })}
              </TableCell>
            </TableRow>
          </TableFooter>
        </Table>
      </div>
      <p id={`${id}-validation`} className="text-sm text-muted-foreground">
        {t("validation")} {t("categoryLimit", { max: MAX_GRADING_CATEGORIES })}
      </p>
    </fieldset>
  );
}

export function CourseGradingWeightsFields({
  value,
  institutionalWeights,
  onChangeAction,
  disabled = false,
}: {
  value: GradingWeightInputs | null;
  institutionalWeights: GradingWeights | null;
  onChangeAction: (value: GradingWeightInputs | null) => void;
  disabled?: boolean;
}) {
  const t = useTranslations("grading.weights");
  const id = useId();
  return (
    <section className="grid gap-3">
      <h2 className="text-lg font-semibold">{t("title")}</h2>
      <p className="text-sm text-muted-foreground">{t("courseDescription")}</p>
      <div className="flex items-center gap-2">
        <Checkbox
          id={id}
          checked={value !== null}
          disabled={disabled}
          onCheckedChange={(checked) =>
            onChangeAction(
              checked === true
                ? gradingWeightInputs(institutionalWeights)
                : null,
            )
          }
        />
        <Label htmlFor={id}>{t("override")}</Label>
      </div>
      {value === null && !institutionalWeights ? (
        <p className="text-sm text-muted-foreground">{t("notConfigured")}</p>
      ) : (
        <GradingWeightsFields
          value={value ?? gradingWeightInputs(institutionalWeights)}
          onChangeAction={onChangeAction}
          disabled={disabled || value === null}
        />
      )}
    </section>
  );
}
