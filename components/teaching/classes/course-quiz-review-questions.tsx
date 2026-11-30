"use client";

import { useCourseQuizCopyProtection } from "@/hooks/use-course-quiz-copy-protection";
import {
  CourseQuizReviewQuestion,
  type QuizReview,
} from "./course-quiz-review-question";

export function CourseQuizReviewQuestions({ review }: { review: QuizReview }) {
  const protectedContent = useCourseQuizCopyProtection<HTMLOListElement>(true);
  const answers = new Map(
    review.answers.map((answer) => [answer.questionId, answer.answer]),
  );
  const scores = new Map(
    review.scores.map((score) => [score.questionId, score.points]),
  );
  return (
    <ol
      ref={protectedContent}
      className="min-w-0 divide-y divide-primary/25 select-none"
    >
      {review.questions.map((question, index) => (
        <CourseQuizReviewQuestion
          key={question._id}
          question={question}
          number={index + 1}
          answer={answers.get(question._id)}
          points={scores.get(question._id)}
          decimalPlaces={review.grading.decimalPlaces}
        />
      ))}
    </ol>
  );
}
