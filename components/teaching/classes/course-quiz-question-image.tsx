"use client";

import Image from "next/image";
import { useContext, useId, useState } from "react";
import { useTranslations } from "next-intl";
import { useNearViewport } from "@/hooks/use-near-viewport";
import { QuizImageCacheContext, useQuizImage } from "@/hooks/use-quiz-image";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import type { QuizQuestionImageDraft } from "@/lib/course-quiz-images";

export function CourseQuizQuestionImage({
  image,
}: {
  image: QuizQuestionImageDraft;
}) {
  const t = useTranslations("courseQuizzes.images");
  const alt = image.alt?.trim() || t("questionImage");
  const session = useContext(QuizImageCacheContext);
  const { ref, visible } = useNearViewport<HTMLDivElement>(
    !image.file && !session,
  );
  return (
    <div ref={ref} className="min-w-0">
      {visible ? (
        <QuizQuestionImageContent image={image} alt={alt} />
      ) : (
        <div role="img" aria-label={alt} className="min-h-32" />
      )}
    </div>
  );
}

function QuizQuestionImageContent({
  image,
  alt,
}: {
  image: QuizQuestionImageDraft;
  alt: string;
}) {
  const descriptionId = useId();
  const t = useTranslations("courseQuizzes.images");
  const { url, failed, retry, fail, eager } = useQuizImage(image);
  const [open, setOpen] = useState(false);
  if (failed)
    return (
      <div
        role="alert"
        className="flex items-center gap-2 text-sm text-destructive"
      >
        {t("loadError")}
        <Button type="button" variant="ghost" size="sm" onClick={retry}>
          {t("retry")}
        </Button>
      </div>
    );
  if (!url)
    return (
      <div
        role="status"
        className="flex min-h-32 items-center gap-2 py-2 text-sm text-muted-foreground"
      >
        <Spinner className="size-4" />
        {t("loading")}
      </div>
    );
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <span id={descriptionId} className="sr-only">
        {alt}
      </span>
      <DialogTrigger asChild>
        <button
          type="button"
          aria-label={t("enlarge")}
          aria-describedby={descriptionId}
          className="block w-fit max-w-full rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <Image
            src={url}
            alt={alt}
            width={960}
            height={640}
            unoptimized
            loading={eager ? "eager" : "lazy"}
            draggable={false}
            onError={fail}
            className="h-auto max-h-56 w-auto max-w-full object-contain"
          />
        </button>
      </DialogTrigger>
      <DialogContent
        aria-describedby={undefined}
        className="max-h-[90dvh] overflow-auto sm:max-w-4xl"
      >
        <DialogTitle className="sr-only">{t("enlarge")}</DialogTitle>
        <Image
          src={url}
          alt={alt}
          width={1600}
          height={1200}
          unoptimized
          draggable={false}
          className="h-auto w-auto max-w-full object-contain"
        />
      </DialogContent>
    </Dialog>
  );
}
