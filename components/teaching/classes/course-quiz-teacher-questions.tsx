"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import {
  UnderlinedTabsList,
  UnderlinedTabsTrigger,
} from "@/components/underlined-tabs";
import { isAutomaticQuizQuestion } from "@/lib/course-quizzes";
import {
  CourseQuizReviewQuestion,
  type QuizReview,
} from "./course-quiz-review-question";

export function CourseQuizTeacherQuestions({
  review,
  editor,
  onTabChange,
}: {
  review: QuizReview;
  onTabChange: () => void;
  editor: {
    scores: Record<string, string>;
    readOnly: boolean;
    onChange: (questionId: string, value: string) => void;
  };
}) {
  const t = useTranslations("courseQuizzes");
  const [selected, setSelected] = useState("manual");
  const answers = new Map(
    review.answers.map((answer) => [answer.questionId, answer.answer]),
  );
  const scores = new Map(
    review.scores.map((score) => [score.questionId, score.points]),
  );
  const questions = review.questions.map((question, index) => ({
    question,
    number: index + 1,
  }));
  const groups = [
    {
      key: "manual",
      label: "review.manualTab",
      questions: questions.filter(
        ({ question }) => !isAutomaticQuizQuestion(question),
      ),
    },
    {
      key: "automatic",
      label: "review.automaticTab",
      questions: questions.filter(({ question }) =>
        isAutomaticQuizQuestion(question),
      ),
    },
  ].filter((group) => group.questions.length > 0);
  const active = groups.some((group) => group.key === selected)
    ? selected
    : groups[0]?.key;
  return (
    <Tabs
      value={active}
      onValueChange={(value) => {
        setSelected(value);
        onTabChange();
      }}
      className="min-w-0 gap-3 first:pt-3"
    >
      <UnderlinedTabsList
        aria-label={t("review.groups")}
        className={`sticky top-0 z-10 h-auto bg-background ${groups.length === 1 ? "grid-cols-1" : ""}`}
      >
        {groups.map((group) => (
          <UnderlinedTabsTrigger
            key={group.key}
            value={group.key}
            className="h-full min-h-11 min-w-0 whitespace-normal px-2 py-2"
          >
            <span>
              {t(group.label)}{" "}
              <span className="whitespace-nowrap">
                ({group.questions.length})
              </span>
            </span>
          </UnderlinedTabsTrigger>
        ))}
      </UnderlinedTabsList>
      {groups.map((group) => (
        <TabsContent
          key={group.key}
          value={group.key}
          className="min-w-0 space-y-3"
        >
          <ol className="min-w-0 divide-y divide-primary/25">
            {group.questions.map(({ question, number }) => (
              <CourseQuizReviewQuestion
                key={question._id}
                question={question}
                number={number}
                answer={answers.get(question._id)}
                points={scores.get(question._id)}
                decimalPlaces={review.grading.decimalPlaces}
                editor={{
                  value:
                    editor.scores[question._id] ??
                    (scores.get(question._id) == null
                      ? ""
                      : String(scores.get(question._id))),
                  readOnly: editor.readOnly,
                  onChange: (value) => editor.onChange(question._id, value),
                }}
              />
            ))}
          </ol>
        </TabsContent>
      ))}
    </Tabs>
  );
}
