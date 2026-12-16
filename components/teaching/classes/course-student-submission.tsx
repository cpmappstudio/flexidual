"use client";

import type { ReactNode } from "react";
import type { FunctionReturnType } from "convex/server";
import { MessageSquareText } from "lucide-react";
import { useTranslations } from "next-intl";
import type { api } from "@/convex/_generated/api";
import { Badge } from "@/components/ui/badge";
import { TaskAttachmentList } from "./course-task-attachments";
import { TaskPreviousCorrection } from "./course-task-previous-correction";

export function StudentSubmissionDetails({
  submission,
  timeZone,
  children,
}: {
  submission: FunctionReturnType<typeof api.courseTaskSubmissions.get>;
  timeZone: string;
  children?: ReactNode;
}) {
  const t = useTranslations("courseTasks");
  const hasSubmission = submission.submittedAt !== undefined;
  return (
    <section className="min-w-0 space-y-4 rounded-xl border bg-muted/40 p-4 sm:p-5">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-semibold text-foreground">{t("yourSubmission")}</h3>
        {hasSubmission && (
          <Badge
            variant={submission.submittedLate ? "outline" : "active"}
            className={
              submission.submittedLate
                ? "border-warning/40 bg-warning/15 text-warning-foreground"
                : undefined
            }
          >
            {t(submission.submittedLate ? "submittedLate" : "submittedOnTime")}
          </Badge>
        )}
      </div>
      {hasSubmission ? (
        <TaskAttachmentList files={submission.files} plain submission compact />
      ) : (
        <p className="text-sm text-muted-foreground">{t("notSubmitted")}</p>
      )}
      {children}
      {hasSubmission && submission.feedback && (
        <div className="flex max-w-2xl min-w-0 items-start gap-3 rounded-2xl rounded-tl-sm bg-primary/5 px-4 py-3">
          <MessageSquareText
            className="mt-0.5 size-5 shrink-0 text-primary"
            aria-hidden="true"
          />
          <div className="min-w-0 space-y-1">
            <h4 className="text-sm font-semibold text-primary">
              {t("teacherFeedback")}
            </h4>
            <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground [overflow-wrap:anywhere]">
              {submission.feedback.text}
            </p>
          </div>
        </div>
      )}
      <TaskPreviousCorrection
        correction={submission.previousCorrection}
        timeZone={timeZone}
        compactFiles
      />
    </section>
  );
}
