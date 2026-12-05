"use client";

import { useEffect, useRef } from "react";
import { CheckCircle2, Circle } from "lucide-react";
import { useTranslations } from "next-intl";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function CourseQuizQuestionNavigator({
  questions,
  currentIndex,
  answeredIds,
  disabled,
  onSelect,
}: {
  questions: { _id: Id<"courseQuizQuestions"> }[];
  currentIndex: number;
  answeredIds: Set<Id<"courseQuizQuestions">>;
  disabled: boolean;
  onSelect: (questionId: Id<"courseQuizQuestions">) => void;
}) {
  const t = useTranslations("courseQuizzes");
  const list = useRef<HTMLElement>(null);
  useEffect(() => {
    const container = list.current;
    const current = container?.querySelector<HTMLElement>(
      '[aria-current="step"]',
    );
    if (!container || !current) return;
    const bounds = container.getBoundingClientRect();
    const target = current.getBoundingClientRect();
    if (target.top < bounds.top) container.scrollTop -= bounds.top - target.top;
    else if (target.bottom > bounds.bottom)
      container.scrollTop += target.bottom - bounds.bottom;
  }, [currentIndex]);
  return (
    <div className="flex min-h-0 flex-col gap-3">
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
        <span className="flex items-center gap-1">
          <span className="size-3 rounded-sm bg-primary" aria-hidden="true" />
          {t("currentQuestion")}
        </span>
        <span className="flex items-center gap-1">
          <CheckCircle2 className="size-3 text-primary" aria-hidden="true" />
          {t("answered")}
        </span>
        <span className="flex items-center gap-1">
          <Circle className="size-3 text-muted-foreground" aria-hidden="true" />
          {t("unanswered")}
        </span>
      </div>
      <nav
        ref={list}
        aria-label={t("questionNavigator")}
        className="grid min-h-0 grid-cols-5 content-start gap-1 overflow-y-auto"
      >
        {questions.map((question, index) => {
          const current = index === currentIndex;
          const answered = answeredIds.has(question._id);
          const StatusIcon = answered ? CheckCircle2 : Circle;
          return (
            <Button
              key={question._id}
              type="button"
              variant={current ? "default" : "outline"}
              className={cn(
                "h-12 min-w-11 flex-col gap-0.5 p-0",
                answered && !current && "border-primary/30 bg-primary/10",
              )}
              aria-current={current ? "step" : undefined}
              aria-label={t("navigateQuestion", {
                number: index + 1,
                status: t(answered ? "answered" : "unanswered"),
              })}
              disabled={disabled}
              onClick={() => onSelect(question._id)}
            >
              {index + 1}
              <StatusIcon className="size-3" aria-hidden="true" />
            </Button>
          );
        })}
      </nav>
    </div>
  );
}
