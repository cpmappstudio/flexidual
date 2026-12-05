"use client";

import { useRef } from "react";
import { ClipboardPaste, ImagePlus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { QUIZ_IMAGE_ACCEPT } from "@/lib/course-quiz-images";
import type { useQuizImageSelection } from "@/hooks/use-quiz-image-selection";
import { CourseQuizQuestionImage } from "./course-quiz-question-image";
import type { QuizQuestionImageDraft } from "@/lib/course-quiz-images";

export function CourseQuizQuestionImageField({
  image,
  questionId,
  disabled,
  onChange,
  selection,
}: {
  image?: QuizQuestionImageDraft;
  questionId: string;
  disabled: boolean;
  onChange: (image: QuizQuestionImageDraft | undefined) => void;
  selection: ReturnType<typeof useQuizImageSelection>;
}) {
  const t = useTranslations("courseQuizzes.images");
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="min-w-0 space-y-2">
      <input
        ref={input}
        type="file"
        className="sr-only"
        tabIndex={-1}
        aria-label={t("add")}
        accept={QUIZ_IMAGE_ACCEPT}
        disabled={disabled}
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) selection.select(file);
          event.target.value = "";
        }}
      />
      {!image ? (
        <div
          role="group"
          aria-labelledby={`${questionId}-image-paste`}
          aria-describedby={`${questionId}-image-paste-hint`}
          aria-disabled={disabled || undefined}
          tabIndex={disabled ? -1 : 0}
          className="flex flex-wrap items-center gap-3 rounded-md border border-dashed p-3 focus:border-primary focus:bg-primary/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <ClipboardPaste
            aria-hidden="true"
            className="size-5 shrink-0 text-primary"
          />
          <div className="min-w-0 flex-1 basis-48 space-y-1">
            <p id={`${questionId}-image-paste`} className="text-sm font-medium">
              {t("paste")}
            </p>
            <p
              id={`${questionId}-image-paste-hint`}
              className="text-xs text-muted-foreground"
            >
              {t("pasteHint")}
            </p>
            <p className="text-xs text-muted-foreground">{t("hint")}</p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="min-h-11"
            disabled={disabled}
            onClick={() => input.current?.click()}
          >
            {t("chooseFile")}
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="min-h-11 px-0 has-[>svg]:px-0"
            disabled={disabled}
            onClick={() => input.current?.click()}
          >
            <ImagePlus className="size-4" />
            {t("replace")}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="min-h-11 text-destructive"
            disabled={disabled}
            onClick={() => onChange(undefined)}
          >
            <Trash2 className="size-4" />
            {t("remove")}
          </Button>
        </div>
      )}
      {selection.rejected && (
        <p role="alert" className="text-sm text-destructive">
          {t("rejected")}
        </p>
      )}
      {image && <CourseQuizQuestionImage image={image} />}
      <AlertDialog
        open={!!selection.replacing}
        onOpenChange={(open) => {
          if (!open) selection.cancelReplacement();
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("replaceTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("replaceDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={selection.confirmReplacement}>
              {t("replace")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
