"use client";

import { useEffect, useMemo, type ReactNode } from "react";
import { QuizImageCache } from "@/lib/quiz-image-cache";
import { QuizImageCacheContext } from "@/hooks/use-quiz-image";
import { useAuthenticatedFileRequest } from "@/hooks/use-authenticated-file-request";

export function CourseQuizImageSession({
  questions,
  currentIndex,
  children,
  preload = true,
}: {
  questions: readonly { image?: { id: string } }[];
  currentIndex: number;
  children: ReactNode;
  preload?: boolean;
}) {
  const request = useAuthenticatedFileRequest("/course-quiz-images");
  const cache = useMemo(() => new QuizImageCache(request), [request]);
  useEffect(() => () => cache.dispose(), [cache]);
  useEffect(() => {
    const ordered = [
      ...questions.slice(currentIndex),
      ...questions.slice(0, currentIndex),
    ];
    cache.plan(
      preload
        ? ordered.flatMap((question) =>
            question.image ? [question.image.id] : [],
          )
        : [],
      questions[currentIndex]?.image?.id ?? null,
    );
  }, [cache, questions, currentIndex, preload]);
  return (
    <QuizImageCacheContext value={cache}>{children}</QuizImageCacheContext>
  );
}
