"use client";

import { CourseQuizQuestionImage } from "./course-quiz-question-image";
import { useId, useState } from "react";
import { Check, ChevronDown, X } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import type { FunctionReturnType } from "convex/server";
import type { api } from "@/convex/_generated/api";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Label } from "@/components/ui/label";
import { sameQuizOptionIds } from "@/lib/course-quizzes";
import { isValidPoints } from "@/lib/grading";
export type QuizReview = NonNullable<
  FunctionReturnType<typeof api.courseQuizzes.getReview>
>;

export function CourseQuizReviewQuestion({
  question,
  number,
  answer,
  points,
  decimalPlaces,
  editor,
}: {
  question: QuizReview["questions"][number];
  number: number;
  answer: QuizReview["answers"][number]["answer"] | undefined;
  points: number | null | undefined;
  decimalPlaces: number;
  editor?: {
    value: string;
    readOnly: boolean;
    onChange: (value: string) => void;
  };
}) {
  const t = useTranslations("courseQuizzes");
  const format = useFormatter();
  const id = useId();
  const [optionsOpen, setOptionsOpen] = useState(false);
  const text = answer?.kind === "text" ? answer.text : "";
  const manual =
    editor !== undefined && question.kind === "text" && !!text.trim();
  const selectedIds =
    answer?.kind === "multiple_choice"
      ? answer.optionIds
      : answer?.kind === "single_choice" && answer.optionId !== null
        ? [answer.optionId]
        : [];
  const correctIds =
    question.kind === "multiple_choice"
      ? (question.correctOptionIds ?? [])
      : question.kind === "single_choice" &&
          question.correctOptionId !== undefined
        ? [question.correctOptionId]
        : [];
  const options = question.kind === "text" ? [] : question.options;
  const selected = options.filter((option) => selectedIds.includes(option.id));
  const correct = options.filter((option) => correctIds.includes(option.id));
  const matches = sameQuizOptionIds(selectedIds, correctIds);
  const invalid =
    manual &&
    editor.value.trim() !== "" &&
    !isValidPoints(Number(editor.value), question.maxPoints, decimalPlaces);
  const maximum = format.number(question.maxPoints, {
    maximumFractionDigits: decimalPlaces,
  });
  const errorId = `${id}-error`;
  return (
    <li value={number} className="min-w-0">
      <h4 className="max-w-[75ch] min-w-0 whitespace-pre-wrap break-words p-2 text-sm font-semibold [overflow-wrap:anywhere]">
        <span className="sr-only">{t("questionNumber", { number })}. </span>
        <span aria-hidden="true">{number}. </span>
        <span>{question.prompt}</span>
      </h4>
      {question.image && (
        <div className="px-2 pb-2">
          <CourseQuizQuestionImage image={question.image} />
        </div>
      )}
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-2 bg-primary/5 p-2">
        <div
          className={`min-w-0 space-y-1 ${manual ? "col-span-2 sm:col-span-1" : ""}`}
        >
          <p className="text-xs font-medium text-foreground/80">
            {t(editor === undefined ? "yourAnswer" : "studentAnswer")}
          </p>
          <p
            className={`max-w-[75ch] whitespace-pre-wrap break-words text-sm font-normal [overflow-wrap:anywhere] ${question.kind === "text" ? "leading-relaxed" : ""}`}
          >
            {question.kind === "text" ? (
              text.trim() ? (
                text
              ) : (
                t("unanswered")
              )
            ) : selected.length ? (
              <>
                <span>
                  {format.list(
                    selected.map((option) => option.label),
                    { type: "conjunction" },
                  )}
                </span>
                {matches ? (
                  <Check
                    aria-hidden="true"
                    className="ml-1 inline size-4 text-success"
                  />
                ) : (
                  <X
                    aria-hidden="true"
                    className="ml-1 inline size-4 text-destructive"
                  />
                )}
                <span className="sr-only">
                  {" "}
                  {t(matches ? "correctAnswer" : "review.incorrectAnswer")}
                </span>
              </>
            ) : (
              t("unanswered")
            )}
          </p>
          {question.kind !== "text" && !matches && correct.length > 0 && (
            <p className="max-w-[75ch] whitespace-pre-wrap break-words text-sm [overflow-wrap:anywhere]">
              <span className="text-foreground/80">
                {t(
                  correct.length === 1
                    ? "correctAnswer"
                    : "review.correctAnswers",
                )}
                :{" "}
              </span>
              {format.list(
                correct.map((option) => option.label),
                { type: "conjunction" },
              )}
            </p>
          )}
          {question.kind !== "text" && (
            <Collapsible open={optionsOpen} onOpenChange={setOptionsOpen}>
              <CollapsibleTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  className="h-auto min-h-11 justify-start gap-1 px-0 py-1 text-xs text-foreground/80 hover:bg-transparent has-[>svg]:px-0 sm:min-h-8"
                  aria-label={`${t(optionsOpen ? "review.hideOptions" : "review.showOptions")} · ${t("questionNumber", { number })}`}
                >
                  {t(optionsOpen ? "review.hideOptions" : "review.showOptions")}
                  <ChevronDown
                    aria-hidden="true"
                    className={`size-3.5 ${optionsOpen ? "rotate-180" : ""}`}
                  />
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent>
                <ul className="list-disc space-y-1 break-words pl-4 text-foreground/80 [overflow-wrap:anywhere]">
                  {question.options.map((option) => (
                    <li key={option.id}>{option.label}</li>
                  ))}
                </ul>
              </CollapsibleContent>
            </Collapsible>
          )}
        </div>
        {manual ? (
          <div className="col-span-2 grid max-w-48 gap-1 self-start sm:col-span-1 sm:col-start-2 sm:row-start-1">
            <Label htmlFor={id} className="text-xs">
              {t("review.score")}
              <span className="text-destructive" aria-hidden="true">
                *
              </span>
            </Label>
            <InputGroup className="h-11 w-24 sm:h-9">
              <InputGroupInput
                id={id}
                aria-label={t("scoreQuestion", { number, max: maximum })}
                aria-required="true"
                type="text"
                inputMode="decimal"
                value={editor.value}
                readOnly={editor.readOnly}
                onChange={(event) => {
                  const value = event.target.value.replace(",", ".");
                  if (/^-?\d*(?:\.\d*)?$/.test(value)) editor.onChange(value);
                }}
                aria-invalid={invalid || undefined}
                aria-describedby={invalid ? errorId : undefined}
                className="h-full font-semibold tabular-nums text-foreground"
              />
              <InputGroupAddon
                align="inline-end"
                aria-hidden="true"
                className="text-xs font-normal tabular-nums text-foreground/80"
              >
                / {maximum}
              </InputGroupAddon>
            </InputGroup>
            {invalid && (
              <p id={errorId} role="alert" className="text-xs text-destructive">
                {t("review.invalidScore", { max: maximum, decimalPlaces })}
              </p>
            )}
          </div>
        ) : (
          <span className="col-start-2 row-start-1 text-sm font-semibold tabular-nums text-foreground">
            {points == null ? (
              t("scorePending")
            ) : (
              <>
                <span className="sr-only">{t("review.score")}: </span>
                {format.number(points, {
                  maximumFractionDigits: decimalPlaces,
                })}{" "}
                / {maximum}
              </>
            )}
          </span>
        )}
      </div>
    </li>
  );
}
