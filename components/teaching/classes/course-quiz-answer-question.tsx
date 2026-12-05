"use client";

import { CourseQuizQuestionImage } from "./course-quiz-question-image";
import type { FunctionReturnType } from "convex/server";
import type { api } from "@/convex/_generated/api";
import type { QuizAnswer } from "@/hooks/use-course-quiz-answers";
import { useFormatter, useTranslations } from "next-intl";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
  MAX_QUIZ_TEXT_LENGTH,
  updateQuizSelection,
} from "@/lib/course-quizzes";

export function CourseQuizAnswerQuestion({
  question,
  index,
  total,
  answer,
  disabled,
  onChange,
}: {
  question: FunctionReturnType<typeof api.courseQuizzes.getQuestions>[number];
  index: number;
  total: number;
  answer: QuizAnswer["answer"] | undefined;
  disabled: boolean;
  onChange: (answer: QuizAnswer["answer"]) => void;
}) {
  const t = useTranslations("courseQuizzes");
  const format = useFormatter();
  const OptionGroup = question.kind === "single_choice" ? RadioGroup : "div";
  return (
    <fieldset
      data-quiz-question
      tabIndex={-1}
      disabled={disabled}
      className={cn(
        "min-w-0 scroll-mt-2 space-y-2 outline-none",
        question.kind === "text" && "flex flex-1 flex-col",
      )}
    >
      <legend className="mb-2 w-full text-sm text-muted-foreground">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-medium text-foreground">
            {t("questionPosition", { number: index + 1, total })}
          </span>
          <span aria-hidden="true">·</span>
          <span>
            {t("questionWeightValue", {
              weight: format.number(question.maxPoints),
            })}
          </span>
        </span>
      </legend>
      <Label
        id={`prompt-${question._id}`}
        htmlFor={`answer-${question._id}`}
        className="block shrink-0 whitespace-pre-wrap break-words text-lg font-semibold leading-snug [overflow-wrap:anywhere]"
      >
        {question.prompt}{" "}
        <span className="text-destructive" aria-hidden="true">
          *
        </span>
      </Label>
      {question.image && <CourseQuizQuestionImage image={question.image} />}
      {question.kind !== "text" ? (
        <>
          <p
            id={`question-hint-${question._id}`}
            className="text-sm text-foreground/80"
          >
            {t(
              question.kind === "multiple_choice"
                ? "multipleChoiceAnswerHint"
                : "singleChoiceAnswerHint",
            )}
          </p>
          <OptionGroup
            aria-labelledby={`prompt-${question._id}`}
            aria-describedby={`question-hint-${question._id}`}
            {...(question.kind === "single_choice"
              ? {
                  disabled,
                  "aria-required": true,
                  value:
                    answer?.kind === "single_choice"
                      ? (answer.optionId ?? "")
                      : "",
                  onValueChange: (optionId: string) =>
                    onChange({
                      kind: "single_choice",
                      optionId,
                    }),
                }
              : {
                  role: "group",
                })}
            className="grid gap-0"
          >
            {question.options.map((option) => (
              <label
                key={option.id}
                className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 has-[:disabled]:cursor-default has-[[data-state=checked]]:bg-primary/10 hover:bg-muted/50 xl:min-h-9"
              >
                {question.kind === "single_choice" ? (
                  <RadioGroupItem value={option.id} aria-label={option.label} />
                ) : (
                  <Checkbox
                    aria-label={option.label}
                    disabled={disabled}
                    checked={
                      answer?.kind === "multiple_choice" &&
                      answer.optionIds.includes(option.id)
                    }
                    onCheckedChange={(checked) =>
                      onChange({
                        kind: "multiple_choice",
                        optionIds: updateQuizSelection(
                          answer?.kind === "multiple_choice"
                            ? answer.optionIds
                            : [],
                          option.id,
                          checked === true,
                        ),
                      })
                    }
                  />
                )}
                <span className="min-w-0 whitespace-pre-wrap break-words text-sm [overflow-wrap:anywhere]">
                  {option.label}
                </span>
              </label>
            ))}
          </OptionGroup>
        </>
      ) : (
        <Textarea
          id={`answer-${question._id}`}
          aria-required="true"
          className="field-sizing-fixed min-h-32 flex-1 resize-none select-text"
          rows={4}
          maxLength={MAX_QUIZ_TEXT_LENGTH}
          value={answer?.kind === "text" ? answer.text : ""}
          onChange={(event) =>
            onChange({
              kind: "text",
              text: event.target.value,
            })
          }
        />
      )}
    </fieldset>
  );
}
