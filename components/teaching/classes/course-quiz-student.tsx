"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useAuth } from "@clerk/nextjs";
import Image from "next/image";
import {
  useConvex,
  useConvexConnectionState,
  useMutation,
  useQuery,
} from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useFormatter, useTranslations } from "next-intl";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock3,
  LayoutGrid,
  WifiOff,
  X,
} from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Doc } from "@/convex/_generated/dataModel";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import {
  useCourseQuizAnswers,
  quizRequestError,
  type QuizRequestError,
} from "@/hooks/use-course-quiz-answers";
import { isQuizAnswerPresent } from "@/lib/course-quizzes";
import { useSessionDraft } from "@/hooks/use-session-draft";
import { CourseQuizAnswerQuestion } from "./course-quiz-answer-question";
import { CourseQuizImageSession } from "./course-quiz-image-session";
import { CourseQuizQuestionNavigator } from "./course-quiz-question-navigator";
import { useRetainedQueryResult } from "@/hooks/use-retained-query-result";
import { useCourseQuizCopyProtection } from "@/hooks/use-course-quiz-copy-protection";
import { CourseQuizInstructions } from "./course-quiz-definition";
import { CourseTaskSummary } from "./course-task-summary";
import { CourseTaskGrade } from "./course-task-grade";
import { CourseQuizResults } from "./course-quiz-results";
import { useClassroomFloatingSuspension } from "@/components/classroom/classroom-floating-suspension";

type Timing = FunctionReturnType<typeof api.courseQuizzes.start>;
type Props = { task: Doc<"courseTasks">; timeZone: string };
const CLOCK_UNCERTAINTY_MS = 5_000;
const decodeQuestionId = (value: unknown) =>
  typeof value === "string" && value.length <= 128 ? value : undefined;

function focusQuizElement(target: HTMLElement | null | undefined) {
  target?.focus({ preventScroll: true });
  target?.scrollIntoView?.({ block: "start" });
}

function subscribeOnline(listener: () => void) {
  window.addEventListener("online", listener);
  window.addEventListener("offline", listener);
  return () => {
    window.removeEventListener("online", listener);
    window.removeEventListener("offline", listener);
  };
}
const onlineSnapshot = () => navigator.onLine;
const onlineServerSnapshot = () => true;
const desktopQuery = "(min-width: 1280px)";
function subscribeDesktop(listener: () => void) {
  const media = window.matchMedia(desktopQuery);
  media.addEventListener("change", listener);
  return () => media.removeEventListener("change", listener);
}
const desktopSnapshot = () => window.matchMedia(desktopQuery).matches;
const desktopServerSnapshot = () => false;

export function CourseQuizStudent(props: Props) {
  const { userId } = useAuth();
  return userId ? (
    <QuizAttempt
      key={`${props.task._id}:${userId}`}
      {...props}
      userId={userId}
    />
  ) : (
    <Skeleton className="h-40 w-full" />
  );
}

function QuizAttempt({ task, timeZone, userId }: Props & { userId: string }) {
  const protectedContent = useCourseQuizCopyProtection<HTMLDivElement>();
  const t = useTranslations("courseQuizzes");
  const format = useFormatter();
  const convex = useConvex();
  const { isWebSocketConnected, connectionCount } = useConvexConnectionState();
  const browserOnline = useSyncExternalStore(
    subscribeOnline,
    onlineSnapshot,
    onlineServerSnapshot,
  );
  const connected = isWebSocketConnected && browserOnline;
  const isDesktop = useSyncExternalStore(
    subscribeDesktop,
    desktopSnapshot,
    desktopServerSnapshot,
  );
  const [desktopNavigatorOpen, setDesktopNavigatorOpen] = useState(true);
  const [mobileNavigatorOpen, setMobileNavigatorOpen] = useState(false);
  const navigatorTrigger = useRef<HTMLButtonElement>(null);
  const drawerSelection = useRef(false);
  // The clock is local; autosaves do not invalidate the separate questions query.
  const queryArgs = { taskId: task._id, now: task.updatedAt };
  const result = useQuery(api.courseQuizzes.getAttempt, queryArgs);
  const data = useRetainedQueryResult(result, `${task._id}:${userId}`);
  const questionsResult = useQuery(api.courseQuizzes.getQuestions, {
    taskId: task._id,
  });
  const questions = useRetainedQueryResult(
    questionsResult,
    `${task._id}:${userId}`,
  );
  const start = useMutation(api.courseQuizzes.start);
  const [timing, setTiming] = useState<Timing>();
  const [clockNow, setClockNow] = useState<number | null>(null);
  const anchor = useRef<{
    serverNow: number;
    monotonicAt: number;
    wallAt: number;
  } | null>(null);
  const synchronizing = useRef<Promise<void> | null>(null);
  const lastConnection = useRef(connectionCount);
  const [starting, setStarting] = useState(false);
  const [clockError, setClockError] = useState<QuizRequestError | null>(null);
  const [receipt, setReceipt] = useState<{ submittedAt: number }>();
  const [confirming, setConfirming] = useState(false);
  const cursor = useSessionDraft(
    `flexidual:quiz-position:v1:${userId}:${task._id}`,
    decodeQuestionId,
  );
  const currentIndex = Math.max(
    0,
    questions?.findIndex((question) => question._id === cursor.draft) ?? 0,
  );
  const currentQuestion = questions?.[currentIndex];
  const section = useRef<HTMLElement>(null);
  const receiptHeading = useRef<HTMLHeadingElement>(null);
  const startButton = useRef<HTMLButtonElement>(null);
  const attempt = data?.attempt ?? timing;
  const submittedAt =
    data?.attempt?.submittedAt ?? timing?.submittedAt ?? receipt?.submittedAt;
  const completed = submittedAt !== undefined;
  useClassroomFloatingSuspension(starting || (!!attempt && !completed));
  const endsAt =
    attempt && data
      ? Math.min(attempt.timeLimitAt, task.dueAt ?? data.dueAt)
      : undefined;
  const remaining =
    task.quiz?.closedAt !== undefined && attempt
      ? 0
      : endsAt === undefined || clockNow === null
        ? null
        : Math.max(0, Math.ceil((endsAt - clockNow) / 1_000));
  const expired = remaining === 0;
  const enabled =
    !!attempt &&
    !completed &&
    questions !== undefined &&
    remaining !== null &&
    remaining > 0 &&
    clockError === null;
  const drafts = useCourseQuizAnswers({
    taskId: task._id,
    answers: data?.answers ?? [],
    enabled,
    connected,
    completed,
    storageKey: `flexidual:quiz-answers:v1:${userId}:${task._id}`,
  });

  const synchronize = useCallback((): Promise<void> => {
    if (synchronizing.current) return synchronizing.current;
    const request = (async () => {
      try {
        let sentAt = performance.now();
        let sample = await start({ taskId: task._id });
        // A response held during disconnection is not a fresh clock sample.
        if (
          performance.now() - sentAt > CLOCK_UNCERTAINTY_MS &&
          sample.submittedAt === undefined
        ) {
          sentAt = performance.now();
          sample = await start({ taskId: task._id });
          if (performance.now() - sentAt > CLOCK_UNCERTAINTY_MS)
            throw new Error("CLOCK_SYNC_DELAYED");
        }
        const receivedAt = performance.now();
        // Count the full round trip so latency cannot grant apparent extra time.
        const serverNow = sample.serverNow + receivedAt - sentAt;
        anchor.current = {
          serverNow,
          monotonicAt: receivedAt,
          wallAt: Date.now(),
        };
        setClockNow(serverNow);
        setTiming(sample);
        setClockError(null);
      } catch (cause) {
        setClockError(quizRequestError(cause));
      } finally {
        synchronizing.current = null;
      }
    })();
    synchronizing.current = request;
    return request;
  }, [start, task._id]);

  const startedAt = attempt?.startedAt;
  useEffect(() => {
    if (startedAt === undefined || completed) return;
    if (!connected) lastConnection.current = -1;
    if (
      connected &&
      (!anchor.current || lastConnection.current !== connectionCount)
    ) {
      lastConnection.current = connectionCount;
      void synchronize();
    }
    const timer = window.setInterval(() => {
      // Some devices stop the monotonic clock during sleep; resync before allowing more edits.
      if (
        !connected &&
        anchor.current &&
        Math.abs(
          Date.now() -
            anchor.current.wallAt -
            (performance.now() - anchor.current.monotonicAt),
        ) > CLOCK_UNCERTAINTY_MS
      ) {
        setClockNow(null);
        setClockError("save");
      } else if (anchor.current)
        setClockNow(
          anchor.current.serverNow +
            performance.now() -
            anchor.current.monotonicAt,
        );
    }, 1_000);
    const resume = () => {
      if (connected && document.visibilityState === "visible")
        void synchronize();
    };
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [startedAt, completed, connected, connectionCount, synchronize]);

  const stage =
    data === undefined || questions === undefined
      ? null
      : completed
        ? "submitted"
        : attempt
          ? "answering"
          : "overview";
  useEffect(() => {
    const target =
      stage === "submitted"
        ? receiptHeading.current
        : stage === "answering"
          ? (section.current?.querySelector<HTMLElement>(
              "[data-quiz-question]",
            ) ?? section.current)
          : startButton.current;
    focusQuizElement(target);
  }, [stage, currentQuestion?._id]);

  if (data === undefined || questions === undefined)
    return <Skeleton className="h-56 w-full" />;
  const answeredIds = new Set(
    questions
      .filter((question) => isQuizAnswerPresent(drafts.answerFor(question._id)))
      .map((question) => question._id),
  );
  const answered = answeredIds.size;
  const allAnswered = questions.length > 0 && answered === questions.length;
  if (confirming && !allAnswered) setConfirming(false);
  const atLastQuestion =
    questions.length > 0 && currentIndex === questions.length - 1;
  const pendingQuestions = questions.filter(
    (question) => !answeredIds.has(question._id),
  );
  function goTo(questionId: string) {
    if (questionId === currentQuestion?._id) {
      const target = section.current?.querySelector<HTMLElement>(
        "[data-quiz-question]",
      );
      focusQuizElement(target);
    }
    cursor.setDraft(questionId);
    if (mobileNavigatorOpen) drawerSelection.current = true;
    setMobileNavigatorOpen(false);
  }

  const position = t("questionPosition", {
    number: currentQuestion ? currentIndex + 1 : 0,
    total: questions.length,
  });
  const navigatorOpen = isDesktop ? desktopNavigatorOpen : mobileNavigatorOpen;
  const navigatorId = `quiz-navigation-${task._id}`;
  const navigator = (
    <CourseQuizQuestionNavigator
      questions={questions}
      currentIndex={currentIndex}
      answeredIds={answeredIds}
      disabled={drafts.submitting}
      onSelect={goTo}
    />
  );
  const navigatorToggle = (
    <Button
      ref={navigatorTrigger}
      type="button"
      variant={isDesktop ? "default" : "outline"}
      className={cn(
        isDesktop
          ? "fixed right-0 top-[calc(var(--header-height,4rem)+1rem)] z-40 size-11 rounded-l-lg rounded-r-none transition-transform duration-200 ease-out motion-reduce:transition-none"
          : "min-h-11 shrink-0",
        isDesktop && desktopNavigatorOpen && "-translate-x-72",
      )}
      aria-label={`${t("questionNavigator")}: ${position}`}
      title={t(navigatorOpen ? "hideQuestions" : "showQuestions")}
      aria-expanded={navigatorOpen}
      aria-controls={navigatorOpen ? navigatorId : undefined}
      aria-haspopup={isDesktop ? undefined : "dialog"}
      disabled={drafts.submitting || questions.length === 0}
      onClick={() => {
        if (isDesktop) setDesktopNavigatorOpen(!desktopNavigatorOpen);
        else {
          if (!mobileNavigatorOpen) drawerSelection.current = false;
          setMobileNavigatorOpen(!mobileNavigatorOpen);
        }
      }}
    >
      {!isDesktop ? (
        <>
          <LayoutGrid aria-hidden="true" />
          {t("questionNavigator")}
        </>
      ) : navigatorOpen ? (
        <ChevronRight aria-hidden="true" />
      ) : (
        <ChevronLeft aria-hidden="true" />
      )}
    </Button>
  );

  const clockText =
    remaining === null
      ? "—"
      : [
          ...(remaining >= 3_600 ? [Math.floor(remaining / 3_600)] : []),
          Math.floor(remaining / 60) % 60,
          remaining % 60,
        ]
          .map((part) => String(part).padStart(2, "0"))
          .join(":");
  const blockedStart =
    task.quiz?.closedAt !== undefined ||
    clockError === "expired" ||
    clockError === "access";

  async function begin() {
    if (starting || !connected) return;
    setStarting(true);
    try {
      await synchronize();
    } finally {
      setStarting(false);
    }
  }
  async function deliver() {
    if (!allAnswered) return;
    const result = await drafts.submit();
    if (result) setReceipt(result);
    setConfirming(false);
  }

  const connectionFeedback = (
    <>
      {!completed && !connected && (
        <p
          role="status"
          className="flex items-start gap-2 text-sm text-warning-foreground"
        >
          <WifiOff className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          {t("offlineHint")}
        </p>
      )}
      {!completed && clockError && clockError !== "expired" && (
        <div role="alert" className="space-y-2 text-sm">
          <p>
            {t(
              clockError === "access"
                ? "accessLost"
                : attempt
                  ? "clockSyncError"
                  : "startError",
            )}
          </p>
          {clockError !== "access" && attempt && (
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              disabled={!connected}
              onClick={() => void synchronize()}
            >
              {t("retryClock")}
            </Button>
          )}
        </div>
      )}
    </>
  );

  return (
    <section
      ref={section}
      tabIndex={-1}
      className={cn(
        "min-w-0 scroll-mt-[calc(var(--header-height,4rem)+1rem)] space-y-3 outline-none",
        stage === "answering" &&
          "flex h-[calc(100dvh-var(--header-height,4rem)-2rem)] min-h-0 flex-col",
        stage === "answering" &&
          isDesktop &&
          "transition-[margin-right] duration-200 ease-out motion-reduce:transition-none",
        stage === "answering" && isDesktop && desktopNavigatorOpen && "mr-72",
      )}
      aria-label={t("studentQuiz")}
      data-quiz-active={stage === "answering" ? "true" : undefined}
      data-carousel-keyboard-ignore={stage === "answering" ? "" : undefined}
    >
      {completed ? (
        <>
          <div role="status" className="flex items-start gap-3">
            <Check
              className="mt-0.5 size-5 shrink-0 text-primary"
              aria-hidden="true"
            />
            <div className="space-y-1">
              <h4
                ref={receiptHeading}
                tabIndex={-1}
                className="scroll-mt-[calc(var(--header-height,4rem)+1rem)] font-semibold outline-none"
              >
                {t("attemptSubmitted")}
              </h4>
              <p className="text-sm text-muted-foreground">
                {t("submittedAt", {
                  date: format.dateTime(submittedAt, {
                    dateStyle: "medium",
                    timeStyle: "short",
                    timeZone,
                  }),
                })}
              </p>
            </div>
          </div>
          <CourseTaskGrade taskId={task._id} timeZone={timeZone} />
          <CourseQuizResults task={task} timeZone={timeZone} />
        </>
      ) : !attempt ? (
        <>
          <CourseQuizInstructions description={task.description} />
          <CourseTaskSummary task={task} timeZone={timeZone} />
          <p className="text-sm">
            {t(blockedStart ? "quizClosed" : "startRules")}
          </p>
          {task.quiz?.closedAt !== undefined && (
            <CourseTaskGrade taskId={task._id} timeZone={timeZone} />
          )}
          {!blockedStart && (
            <Collapsible className="group">
              <CollapsibleTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  className="min-h-11 px-0 hover:bg-transparent has-[>svg]:px-0"
                >
                  {t("scoringRulesTitle")}
                  <ChevronDown
                    aria-hidden="true"
                    className="size-4 transition-transform group-data-[state=open]:rotate-180 motion-reduce:transition-none"
                  />
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent>
                <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
                  <li>{t("unansweredScoreHint")}</li>
                  <li>{t("multipleChoiceScoringHint")}</li>
                </ul>
              </CollapsibleContent>
            </Collapsible>
          )}
          {!blockedStart && (
            <Button
              ref={startButton}
              type="button"
              className="min-h-11"
              disabled={starting || !connected}
              onClick={() => void begin()}
            >
              {starting && <Spinner aria-hidden="true" />}
              {t("startQuiz")}
            </Button>
          )}
        </>
      ) : (
        <>
          <h2 className="flex min-w-0 shrink-0 items-start gap-2 text-base font-medium xl:pr-10">
            <Image
              src="/quizzes-icon.svg"
              alt=""
              width={24}
              height={24}
              className="mt-0.5 size-6 shrink-0"
            />
            <span className="min-w-0 break-words [overflow-wrap:anywhere]">
              {task.title}
            </span>
          </h2>
          <div className="shrink-0 space-y-1 border-b bg-background pb-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
                <div className="flex items-center gap-2">
                  <Clock3 className="size-4 text-primary" aria-hidden="true" />
                  <span
                    role="timer"
                    aria-live="off"
                    aria-label={t("timeRemaining")}
                    className="text-xl font-semibold tabular-nums"
                  >
                    {clockText}
                  </span>
                </div>
                <p
                  role="status"
                  className="flex flex-wrap items-center gap-x-1 text-sm text-muted-foreground"
                >
                  <span className="font-medium text-foreground">
                    {t("answeredCount", {
                      count: answered,
                      total: questions.length,
                    })}
                  </span>
                  {(answered > 0 || drafts.hasPending || drafts.saving) && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-xs">
                        {t(
                          drafts.saving && connected && !expired
                            ? "savingAnswers"
                            : drafts.hasPending
                              ? "unsavedAnswers"
                              : "answersSaved",
                        )}
                      </span>
                    </>
                  )}
                </p>
              </div>
              {!isDesktop && navigatorToggle}
            </div>
            {remaining === null && (
              <p
                role="status"
                className="flex items-center gap-2 text-sm text-muted-foreground"
              >
                <Spinner aria-hidden="true" />
                {t("syncingClock")}
              </p>
            )}
            {expired ? (
              <p role="status" className="text-sm font-medium">
                {t("timeExpiredHint")}
              </p>
            ) : (
              remaining !== null &&
              remaining <= 60 && (
                <p
                  role="status"
                  className="text-sm font-medium text-warning-foreground"
                >
                  {t("oneMinuteLeft")}
                </p>
              )
            )}
          </div>
          <div className="flex min-h-0 min-w-0 max-w-4xl flex-1 flex-col">
            <div
              data-quiz-answer-scroll
              className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain pb-3 [scrollbar-gutter:stable]"
            >
              {connectionFeedback}
              {drafts.error && (
                <div
                  role="alert"
                  className="space-y-3 rounded-md border border-destructive/30 p-3 text-sm"
                >
                  <p>
                    {t(
                      drafts.error === "conflict"
                        ? "answerConflict"
                        : drafts.error === "incomplete"
                          ? "answerAllQuestions"
                          : drafts.error === "expired"
                            ? "timeExpiredHint"
                            : drafts.error === "access"
                              ? "accessLost"
                              : "answerSaveError",
                    )}
                  </p>
                  {drafts.error === "conflict" ? (
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11"
                      disabled={!connected || !enabled}
                      onClick={() =>
                        void drafts.loadSaved(
                          async () =>
                            (
                              await convex.query(
                                api.courseQuizzes.getAttempt,
                                queryArgs,
                              )
                            ).answers,
                        )
                      }
                    >
                      {t("loadSavedAnswers")}
                    </Button>
                  ) : (
                    drafts.error === "save" && (
                      <Button
                        type="button"
                        variant="outline"
                        className="min-h-11"
                        disabled={!connected || !enabled}
                        onClick={drafts.retry}
                      >
                        {t("retrySave")}
                      </Button>
                    )
                  )}
                </div>
              )}
              <div
                ref={protectedContent}
                className="flex flex-1 flex-col select-none"
              >
                {currentQuestion && (
                  <CourseQuizImageSession
                    questions={questions}
                    currentIndex={currentIndex}
                    preload={connected && !expired && clockError === null}
                  >
                    <CourseQuizAnswerQuestion
                      key={currentQuestion._id}
                      question={currentQuestion}
                      index={currentIndex}
                      total={questions.length}
                      answer={drafts.answerFor(currentQuestion._id)}
                      disabled={!enabled || drafts.submitting}
                      onChange={(answer) =>
                        drafts.edit(currentQuestion._id, answer)
                      }
                    />
                  </CourseQuizImageSession>
                )}
              </div>
            </div>
            <div
              data-quiz-actions
              className="z-10 grid h-[calc(4.5rem+env(safe-area-inset-bottom))] shrink-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-2 border-t bg-background pb-[env(safe-area-inset-bottom)] min-[360px]:h-[calc(3.5rem+env(safe-area-inset-bottom))]"
            >
              <Button
                type="button"
                variant="outline"
                className="min-h-11 justify-self-start"
                disabled={
                  !currentQuestion || currentIndex === 0 || drafts.submitting
                }
                onClick={() => goTo(questions[currentIndex - 1]._id)}
              >
                <ArrowLeft aria-hidden="true" />
                {t("previousQuestion")}
              </Button>
              {atLastQuestion ? (
                allAnswered ? (
                  !expired && (
                    <Button
                      type="button"
                      className="min-h-11 justify-self-end"
                      disabled={
                        !enabled ||
                        !connected ||
                        drafts.submitting ||
                        !!drafts.error
                      }
                      onClick={() => setConfirming(true)}
                    >
                      {drafts.submitting && <Spinner aria-hidden="true" />}
                      {t("submitQuiz")}
                    </Button>
                  )
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    className="h-auto min-h-11 max-w-full justify-self-end whitespace-normal text-center"
                    disabled={drafts.submitting}
                    onClick={() => {
                      if (drafts.error === "incomplete") drafts.retry();
                      goTo(pendingQuestions[0]._id);
                    }}
                  >
                    {t("reviewPendingQuestions", {
                      count: pendingQuestions.length,
                    })}
                  </Button>
                )
              ) : (
                <Button
                  type="button"
                  className="min-h-11 justify-self-end"
                  disabled={!currentQuestion || drafts.submitting}
                  onClick={() => goTo(questions[currentIndex + 1]._id)}
                >
                  {t("nextQuestion")}
                  <ArrowRight aria-hidden="true" />
                </Button>
              )}
            </div>
          </div>
          {isDesktop && (
            <aside
              id={navigatorId}
              aria-label={t("questionNavigator")}
              aria-hidden={!desktopNavigatorOpen}
              inert={!desktopNavigatorOpen}
              className={cn(
                "fixed inset-y-0 right-0 top-(--header-height,4rem) z-30 flex w-72 min-h-0 flex-col gap-3 border-l bg-background p-4 transition-transform duration-200 ease-out motion-reduce:transition-none",
                !desktopNavigatorOpen && "translate-x-full",
              )}
            >
              <h3 className="text-sm font-semibold">
                {t("questionNavigator")}
              </h3>
              {navigator}
            </aside>
          )}
          {isDesktop && navigatorToggle}
          {!isDesktop && (
            <Sheet
              open={mobileNavigatorOpen}
              onOpenChange={setMobileNavigatorOpen}
            >
              <SheetContent
                id={navigatorId}
                className="w-[min(100vw,22rem)] gap-0 p-0 motion-reduce:animate-none! motion-reduce:transition-none! [&>button:last-child]:hidden"
                onCloseAutoFocus={(event) => {
                  event.preventDefault();
                  if (drawerSelection.current) {
                    focusQuizElement(
                      section.current?.querySelector<HTMLElement>(
                        "[data-quiz-question]",
                      ),
                    );
                  } else
                    navigatorTrigger.current?.focus({ preventScroll: true });
                }}
              >
                <SheetHeader>
                  <div className="flex items-center justify-between gap-2">
                    <SheetTitle>{t("questionNavigator")}</SheetTitle>
                    <Button
                      type="button"
                      variant="ghost"
                      className="size-11"
                      aria-label={t("hideQuestions")}
                      onClick={() => setMobileNavigatorOpen(false)}
                    >
                      <X aria-hidden="true" />
                    </Button>
                  </div>
                  <SheetDescription className="sr-only">
                    {position}
                  </SheetDescription>
                </SheetHeader>
                <div className="flex min-h-0 flex-1 flex-col px-4 pb-4">
                  {navigator}
                </div>
              </SheetContent>
            </Sheet>
          )}
        </>
      )}
      {!attempt && connectionFeedback}
      <AlertDialog
        open={confirming && allAnswered && !completed && !expired}
        onOpenChange={(open) => {
          if (!drafts.submitting) setConfirming(open);
        }}
      >
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const target =
              receiptHeading.current ??
              section.current?.querySelector<HTMLElement>(
                "[data-quiz-question]",
              );
            focusQuizElement(target);
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{t("confirmSubmitTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("confirmSubmitHint")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={drafts.submitting}>
              {t("keepAnswering")}
            </AlertDialogCancel>
            <Button
              type="button"
              disabled={
                !allAnswered ||
                !enabled ||
                !connected ||
                drafts.submitting ||
                !!drafts.error
              }
              onClick={() => void deliver()}
            >
              {drafts.submitting && <Spinner aria-hidden="true" />}
              {t("confirmSubmit")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
