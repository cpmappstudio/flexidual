"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
} from "react";
import { QuizImageCache } from "@/lib/quiz-image-cache";
import type { QuizQuestionImageDraft } from "@/lib/course-quiz-images";
import { useAuthenticatedFileRequest } from "./use-authenticated-file-request";

export const QuizImageCacheContext = createContext<QuizImageCache | null>(null);
const serverSnapshot = () => undefined;

export function useQuizImage(image: QuizQuestionImageDraft) {
  const shared = useContext(QuizImageCacheContext);
  const request = useAuthenticatedFileRequest("/course-quiz-images");
  const source = image.file ?? image.id;
  const cache = useMemo(
    () => shared ?? new QuizImageCache(request),
    [shared, request],
  );
  const snapshot = useCallback(() => cache.get(source), [cache, source]);
  const loaded = useSyncExternalStore(
    cache.subscribe,
    snapshot,
    serverSnapshot,
  );
  useEffect(() => {
    cache.load(source);
    return () => {
      if (!shared) cache.dispose();
    };
  }, [cache, source, shared]);
  return {
    ...loaded,
    eager: shared !== null,
    retry: () => cache.retry(source),
    fail: () => cache.fail(source),
  };
}
