"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { useFormatter, useTranslations } from "next-intl";
import { toast } from "sonner";
import { ChevronDown } from "lucide-react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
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
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { useIsMobile } from "@/hooks/use-mobile";
import { isValidPoints, sameGradingConfiguration } from "@/lib/grading";
import { isQuizGradeScheduled, sumQuizPoints } from "@/lib/course-quizzes";
import { cn } from "@/lib/utils";
import type { QuizReview } from "./course-quiz-review-question";
import { CourseQuizTeacherQuestions } from "./course-quiz-teacher-questions";
import { CourseQuizAccessDialog } from "./course-quiz-access-dialog";
import { GradeValue } from "./course-task-grade";

type ReviewChanges = {
  scores: Record<string, string>;
  comment: string;
  version: number;
  submissionRevision: number;
  grading: QuizReview["grading"];
  operationId: string;
};

type Props = {
  taskId: Id<"courseTasks">;
  studentId: Id<"users">;
  timeZone: string;
  onClose: () => void;
};

export function CourseQuizTeacherReview({
  taskId,
  studentId,
  timeZone,
  onClose,
}: Props) {
  const t = useTranslations("courseQuizzes");
  const tasksT = useTranslations("courseTasks");
  const format = useFormatter();
  const isMobile = useIsMobile();
  const submission = useQuery(api.courseTaskSubmissions.get, {
    taskId,
    studentId,
  });
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(false);
  const [confirmingLeave, setConfirmingLeave] = useState(false);
  return (
    <>
      <Sheet
        open
        onOpenChange={(open) => {
          if (!open && !busy) {
            if (pending) setConfirmingLeave(true);
            else onClose();
          }
        }}
      >
        <SheetContent
          side={isMobile ? "bottom" : "right"}
          className={cn(
            "w-full gap-0 overflow-hidden p-0 [&>button]:flex [&>button]:size-11 [&>button]:items-center [&>button]:justify-center",
            isMobile
              ? "h-[90dvh] max-h-[90dvh] rounded-t-2xl pb-[env(safe-area-inset-bottom)]"
              : "sm:max-w-2xl",
          )}
        >
          <SheetHeader className="shrink-0 gap-1 border-b py-3 pl-4 pr-16 text-left sm:pl-5">
            <SheetTitle className="break-words text-lg font-semibold tracking-tight [overflow-wrap:anywhere]">
              {submission?.studentName ?? tasksT("review")}
            </SheetTitle>
            <SheetDescription className="sr-only">
              {t("reviewDescription")}
            </SheetDescription>
            {submission?.submittedAt !== undefined && (
              <p className="text-xs text-muted-foreground">
                {t("submittedAt", {
                  date: format.dateTime(submission.submittedAt, {
                    dateStyle: "medium",
                    timeStyle: "short",
                    timeZone,
                  }),
                })}
              </p>
            )}
          </SheetHeader>
          {submission === undefined ? (
            <div className="p-5">
              <Skeleton className="h-40 w-full" />
            </div>
          ) : submission.submittedAt === undefined ? (
            <UnsubmittedQuiz
              taskId={taskId}
              studentId={studentId}
              studentName={submission.studentName}
              timeZone={timeZone}
              busy={busy}
              setBusy={setBusy}
            />
          ) : (
            <QuizReviewLoader
              taskId={taskId}
              studentId={studentId}
              timeZone={timeZone}
              onBusyChange={setBusy}
              onPendingChange={setPending}
            />
          )}
        </SheetContent>
      </Sheet>
      <AlertDialog open={confirmingLeave} onOpenChange={setConfirmingLeave}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("leaveTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("leaveReviewDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("keepEditing")}</AlertDialogCancel>
            <AlertDialogAction onClick={onClose}>
              {t("discardChanges")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function UnsubmittedQuiz({
  taskId,
  studentId,
  studentName,
  timeZone,
  busy,
  setBusy,
}: Omit<Props, "onClose"> & {
  studentName: string;
  busy: boolean;
  setBusy: (busy: boolean) => void;
}) {
  const t = useTranslations("courseQuizzes");
  const grading = useTranslations("grading");
  const grade = useQuery(api.courseTaskGrades.get, { taskId, studentId });
  const saveZero = useMutation(api.courseTaskGrades.saveMissedQuizZero);
  const publish = useMutation(api.courseTaskGrades.publish);
  const [accessOpen, setAccessOpen] = useState(false);
  if (!grade) return <Skeleton className="m-5 h-20" />;
  const result = grade.draft ?? grade.published;
  if (!grade.grading || (!grade.missedQuiz && result?.source !== "no_attempt"))
    return (
      <p className="p-5 text-sm text-muted-foreground">
        {t("reviewAfterSubmission")}
      </p>
    );

  async function recordZero() {
    if (busy || !grade?.grading) return;
    setBusy(true);
    try {
      const write = grade.draft ? publish : saveZero;
      await write({
        taskId,
        studentId,
        expectedGrading: grade.grading,
        expectedVersion: grade.version,
        expectedSubmissionRevision: 0,
        operationId: crypto.randomUUID(),
      });
    } catch {
      toast.error(grading("saveError"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-4 p-5">
      <p className="text-sm">
        {t("missed")} {grade.missedQuiz?.canGrant && t("zeroAccessHint")}
      </p>
      {result && (
        <div className="flex items-center gap-2">
          <GradeValue points={result.points} grading={grade.grading} />
          <span className="text-sm">
            {grade.draft ? t("privateDraft") : grading("published")}
          </span>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {grade.missedQuiz?.canGrant && (
          <Button disabled={busy} onClick={() => setAccessOpen(true)}>
            {t("access.action")}
          </Button>
        )}
        {grade.missedQuiz && (
          <Button disabled={busy} variant="outline" onClick={recordZero}>
            {t("gradeZero")}
          </Button>
        )}
        {grade.draft &&
          (grade.cutPublished ? (
            <p className="text-sm">{grading("cutUpdateHint")}</p>
          ) : (
            <Button disabled={busy} onClick={recordZero}>
              {grading("publish")}
            </Button>
          ))}
      </div>
      {accessOpen && (
        <CourseQuizAccessDialog
          taskId={taskId}
          student={{ id: studentId, name: studentName }}
          timeZone={timeZone}
          onClose={() => setAccessOpen(false)}
        />
      )}
    </div>
  );
}

function QuizReviewLoader({
  taskId,
  studentId,
  ...props
}: Omit<Props, "onClose"> & {
  onBusyChange: (busy: boolean) => void;
  onPendingChange: (pending: boolean) => void;
}) {
  const review = useQuery(api.courseQuizzes.getReview, { taskId, studentId });
  const grade = useQuery(api.courseTaskGrades.get, { taskId, studentId });
  if (!review || !grade)
    return (
      <div className="p-5">
        <Skeleton className="h-40 w-full" />
      </div>
    );
  return (
    <QuizReviewEditor
      key={`${taskId}:${studentId}`}
      taskId={taskId}
      studentId={studentId}
      review={review}
      grade={grade}
      {...props}
    />
  );
}

export function QuizReviewEditor({
  taskId,
  studentId,
  timeZone,
  review,
  grade,
  onBusyChange,
  onPendingChange,
}: Omit<Props, "onClose"> & {
  review: QuizReview;
  grade: FunctionReturnType<typeof api.courseTaskGrades.get>;
  onBusyChange: (busy: boolean) => void;
  onPendingChange: (pending: boolean) => void;
}) {
  const t = useTranslations("courseQuizzes");
  const format = useFormatter();
  const gradingT = useTranslations("grading");
  const saveReview = useMutation(api.courseQuizzes.saveReview);
  const [draft, setDraft] = useState<ReviewChanges>();
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [pendingVersion, setPendingVersion] = useState(0);
  const [saveFailed, setSaveFailed] = useState(false);
  const saveOperation = useRef<{ version: number; id: string } | undefined>(
    undefined,
  );
  const commentId = useId();
  const reviewBody = useRef<HTMLDivElement>(null);
  const savedScores = Object.fromEntries(
    review.scores.map(({ questionId, points }) => [
      questionId,
      points === null ? "" : String(points),
    ]),
  );
  const scores = draft?.scores ?? savedScores;
  const comment = draft?.comment ?? review.comment ?? "";
  const textQuestions = review.questions.filter(
    (question) => question.kind === "text",
  );
  const hasAnswer = (id: string) =>
    review.answers.some(
      ({ questionId, answer }) =>
        questionId === id && answer.kind === "text" && !!answer.text.trim(),
    );
  const manualScores = textQuestions.map((question) => ({
    questionId: question._id,
    points: !hasAnswer(question._id)
      ? 0
      : (scores[question._id] ?? "").trim() === ""
        ? null
        : Number(scores[question._id]),
  }));
  const valid = manualScores.every(
    ({ questionId, points }) =>
      points === null ||
      isValidPoints(
        points,
        textQuestions.find((q) => q._id === questionId)!.maxPoints,
        review.grading.decimalPlaces,
      ),
  );
  const incomplete = manualScores.filter(
    ({ points }) => points === null,
  ).length;
  const total = sumQuizPoints(
    [
      ...review.scores
        .filter(
          ({ questionId }) => !textQuestions.some((q) => q._id === questionId),
        )
        .map(({ points }) => points ?? 0),
      ...manualScores.map(({ points }) => points ?? 0),
    ],
    review.grading.decimalPlaces,
  );
  const hasChanges =
    manualScores.some(
      ({ questionId, points }) =>
        points !==
        (review.scores.find((score) => score.questionId === questionId)
          ?.points ?? null),
    ) || comment.trim() !== (review.comment ?? "");
  const contextChanged =
    !!draft &&
    (draft.submissionRevision !== review.submissionRevision ||
      !sameGradingConfiguration(draft.grading, review.grading));
  const recovered =
    !!draft && !contextChanged && !hasChanges && draft.version < review.version;
  const stale =
    !!draft &&
    (contextChanged || (draft.version !== review.version && !recovered));
  const waiting =
    review.version < pendingVersion || grade.version !== review.version;
  const canSubmit =
    !busy &&
    !waiting &&
    !stale &&
    !incomplete &&
    valid &&
    (hasChanges ||
      (!grade.draft && !grade.published) ||
      (!grade.cutPublished &&
        (grade.draft?.submissionRevision === review.submissionRevision ||
          !grade.published)));
  const pending = busy || waiting || stale || hasChanges;
  const closingDate =
    grade.availableAt !== undefined
      ? format.dateTime(grade.availableAt, {
          dateStyle: "medium",
          timeStyle: "short",
          timeZone,
        })
      : undefined;
  const publishAtClose = closingDate !== undefined;
  const scheduledDate =
    isQuizGradeScheduled(grade) && !hasChanges ? closingDate : undefined;
  useEffect(() => {
    onPendingChange(pending);
  }, [pending, onPendingChange]);
  if (recovered) {
    setDraft(undefined);
    setSaveFailed(false);
  }
  useEffect(() => {
    if (!hasChanges) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    const navigation = (window as Window & { navigation?: EventTarget })
      .navigation;
    const warnOnBack = (event: Event) => {
      if (
        event.cancelable &&
        "navigationType" in event &&
        event.navigationType === "traverse" &&
        !window.confirm(t("leaveReviewDescription"))
      )
        event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    navigation?.addEventListener("navigate", warnOnBack);
    return () => {
      window.removeEventListener("beforeunload", warn);
      navigation?.removeEventListener("navigate", warnOnBack);
    };
  }, [hasChanges, t]);

  function edit(patch: Partial<Pick<ReviewChanges, "scores" | "comment">>) {
    setSaveFailed(false);
    saveOperation.current = undefined;
    setDraft({
      scores,
      comment,
      version: review.version,
      submissionRevision: review.submissionRevision,
      grading: review.grading,
      ...(recovered ? undefined : draft),
      ...patch,
      operationId: crypto.randomUUID(),
    });
  }

  async function submitReview() {
    if (inFlight.current || !canSubmit) return;
    inFlight.current = true;
    setBusy(true);
    onBusyChange(true);
    try {
      const localOperationId = draft?.operationId;
      if (saveOperation.current?.version !== review.version)
        saveOperation.current = {
          version: review.version,
          id: crypto.randomUUID(),
        };
      const operationId = saveOperation.current.id;
      const version = await saveReview({
        taskId,
        studentId,
        scores: manualScores,
        comment: comment.trim() || undefined,
        expectedVersion: draft?.version ?? review.version,
        expectedSubmissionRevision:
          draft?.submissionRevision ?? review.submissionRevision,
        expectedGrading: draft?.grading ?? review.grading,
        operationId,
        publish: !grade.cutPublished,
      });
      setDraft((current) =>
        current?.operationId === localOperationId ? undefined : current,
      );
      setSaveFailed(false);
      if (!grade.cutPublished && !publishAtClose)
        toast.success(gradingT("published"));
      setPendingVersion(version);
    } catch {
      setSaveFailed(true);
    } finally {
      inFlight.current = false;
      setBusy(false);
      onBusyChange(false);
    }
  }

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      data-pending-quiz-review={pending ? taskId : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        void submitReview();
      }}
    >
      <div
        key={`${taskId}:${studentId}`}
        ref={reviewBody}
        className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 pb-3 sm:px-5"
      >
        {grade.published &&
          (hasChanges || grade.draft) &&
          (!valid || incomplete > 0 || grade.published.points !== total) && (
            <div className="flex flex-wrap items-center gap-2 pt-3 text-sm">
              <span>
                {t(publishAtClose ? "preparedGrade" : "publishedGrade")}
              </span>
              <GradeValue
                points={grade.published.points}
                grading={review.grading}
              />
            </div>
          )}
        <CourseQuizTeacherQuestions
          review={review}
          onTabChange={() => {
            if (reviewBody.current) reviewBody.current.scrollTop = 0;
          }}
          editor={{
            scores,
            readOnly: busy || waiting || stale,
            onChange: (id, value) =>
              edit({ scores: { ...scores, [id]: value } }),
          }}
        />
      </div>
      <div className="shrink-0 space-y-2 border-t bg-background px-4 pb-3 pt-1 sm:px-5">
        <Collapsible
          defaultOpen={!!comment}
          className="group/comment border-b pb-1 data-[state=open]:space-y-2"
        >
          <CollapsibleTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              className="h-auto min-h-8 justify-start py-1 text-xs text-muted-foreground hover:bg-transparent has-[>svg]:px-0 pointer-coarse:min-h-11"
            >
              {t("review.comment")}
              <ChevronDown
                aria-hidden="true"
                className="size-3.5 group-data-[state=open]/comment:rotate-180"
              />
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent className="grid">
            <Label className="sr-only" htmlFor={commentId}>
              {t("review.comment")}
            </Label>
            <Textarea
              id={commentId}
              value={comment}
              maxLength={2000}
              rows={2}
              placeholder={t("review.commentPlaceholder")}
              readOnly={busy || waiting || stale}
              onChange={(event) => edit({ comment: event.target.value })}
            />
          </CollapsibleContent>
        </Collapsible>
        <div
          className="flex flex-wrap items-center justify-between gap-2 text-sm"
          aria-live="polite"
        >
          {valid && !incomplete ? (
            <div>
              <div className="flex items-center gap-2">
                <span>{gradingT("title")}</span>
                <GradeValue points={total} grading={review.grading} />
              </div>
            </div>
          ) : (
            <span>
              {!valid ? t("review.checkScores") : t("review.gradePending")}
            </span>
          )}
          <span className="text-xs text-muted-foreground">
            {scheduledDate
              ? t("review.scheduled", { date: scheduledDate })
              : t(
                  hasChanges
                    ? "reviewUnsaved"
                    : grade.draft
                      ? "privateDraft"
                      : grade.published
                        ? "gradePublished"
                        : "reviewNotSaved",
                )}
          </span>
        </div>
        {(waiting ||
          hasChanges ||
          incomplete ||
          (grade.cutPublished
            ? !!grade.draft
            : canSubmit || (publishAtClose && !scheduledDate))) && (
          <p className="text-xs text-muted-foreground">
            {waiting
              ? t("reviewUpdating")
              : incomplete
                ? t("partialReviewHint")
                : grade.cutPublished
                  ? gradingT("cutUpdateHint")
                  : publishAtClose
                    ? t("publishAtCloseHint", { date: closingDate })
                    : t("publishNowHint")}
          </p>
        )}
        {stale || saveFailed ? (
          <p role="alert" className="text-sm text-destructive">
            {t(
              stale
                ? contextChanged
                  ? "reviewContextChanged"
                  : "reviewChanged"
                : grade.cutPublished
                  ? "saveError"
                  : "reviewPublishError",
            )}
          </p>
        ) : null}
        {stale && draft && (
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => setDraft(undefined)}
            >
              {gradingT("loadCurrent")}
            </Button>
            {!contextChanged && (
              <Button
                type="button"
                variant="outline"
                disabled={busy || waiting}
                onClick={() =>
                  setDraft({
                    ...draft,
                    version: review.version,
                    operationId: crypto.randomUUID(),
                  })
                }
              >
                {t("keepReviewChanges")}
              </Button>
            )}
          </div>
        )}
        {!scheduledDate && (
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="submit" disabled={!canSubmit}>
              {busy && <Spinner aria-hidden="true" />}
              {grade.cutPublished
                ? t("save")
                : publishAtClose
                  ? t("publishAtClose")
                  : gradingT("publish")}
            </Button>
          </div>
        )}
      </div>
    </form>
  );
}
