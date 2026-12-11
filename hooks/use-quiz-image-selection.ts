"use client";

import { useState, type ClipboardEvent } from "react";
import {
  isValidQuizImage,
  type QuizQuestionImageDraft,
} from "@/lib/course-quiz-images";

export function useQuizImageSelection(
  image: QuizQuestionImageDraft | undefined,
  onChange: (image: QuizQuestionImageDraft) => void,
  disabled: boolean,
) {
  const [replacing, setReplacing] = useState<File>();
  const [rejected, setRejected] = useState(false);
  function select(file: File, pasted = false) {
    if (disabled) return;
    const valid = isValidQuizImage(file);
    setRejected(!valid);
    if (!valid) return;
    if (pasted && image) setReplacing(file);
    else onChange({ file });
  }
  function onPaste(event: ClipboardEvent) {
    if (disabled) return;
    const file = Array.from(event.clipboardData.items)
      .find((item) => item.kind === "file" && item.type.startsWith("image/"))
      ?.getAsFile();
    if (!file) return;
    // Preserve ordinary text paste, including mixed clipboard content.
    if (!event.clipboardData.getData("text/plain")) event.preventDefault();
    select(file, true);
    return true;
  }
  return {
    select,
    onPaste,
    rejected,
    replacing,
    cancelReplacement: () => setReplacing(undefined),
    confirmReplacement: () => {
      if (replacing) select(replacing);
      setReplacing(undefined);
    },
  };
}
