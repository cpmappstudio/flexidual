"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Search } from "lucide-react";
import type { Id } from "@/convex/_generated/dataModel";
import { api } from "@/convex/_generated/api";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Spinner } from "@/components/ui/spinner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useCurrentTime } from "@/hooks/use-current-time";
import { MAX_QUIZ_ACCESS_STUDENTS } from "@/lib/course-quizzes";
import { localDateTimeToUtc } from "@/lib/time-zone";
import { parseConvexError } from "@/lib/error-utils";
import { useDebouncedValue } from "@/hooks/use-debounced-value";

type Props = { taskId: Id<"courseTasks">; timeZone: string };

export function CourseQuizAccessButton(props: Props) {
  const t = useTranslations("courseQuizzes.access");
  const now = useCurrentTime();
  const settings = useQuery(api.courseQuizAccess.get, {
    taskId: props.taskId,
    now,
  });
  const [open, setOpen] = useState(false);
  if (!settings?.canGrant) return null;
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="min-h-11"
        onClick={() => setOpen(true)}
      >
        {t("action")}
      </Button>
      {open && (
        <CourseQuizAccessDialog {...props} onClose={() => setOpen(false)} />
      )}
    </>
  );
}

export function CourseQuizAccessDialog({
  taskId,
  timeZone,
  onClose,
  student,
}: Props & {
  onClose: () => void;
  student?: { id: Id<"users">; name: string };
}) {
  const t = useTranslations("courseQuizzes.access");
  const quizT = useTranslations("courseQuizzes");
  const common = useTranslations("common");
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebouncedValue(search);
  const { results, status, loadMore } = usePaginatedQuery(
    api.courseQuizAccess.listStudents,
    student ? "skip" : { taskId, search: debouncedSearch },
    { initialNumItems: 20 },
  );
  const grant = useMutation(api.courseQuizAccess.grant);
  const [selected, setSelected] = useState<Set<Id<"users">>>(() => new Set());
  const [scheduled, setScheduled] = useState(false);
  const [availableAt, setAvailableAt] = useState("");
  const [dueAt, setDueAt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const operation = useRef({ key: "", id: "" });
  const selectionValid = !!student || selected.size > 0;
  const limitReached = selected.size >= MAX_QUIZ_ACCESS_STUDENTS;
  const searching = search !== debouncedSearch || status === "LoadingFirstPage";

  useEffect(() => {
    if (status === "CanLoadMore" && results.length === 0) loadMore(20);
  }, [status, results.length, loadMore]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !selectionValid) return;
    setError(undefined);
    let start: number | undefined;
    let end: number;
    try {
      start = scheduled ? localDateTimeToUtc(availableAt, timeZone) : undefined;
      end = localDateTimeToUtc(dueAt, timeZone);
      if (
        end <= Date.now() ||
        (start !== undefined && (start <= Date.now() || end <= start))
      )
        throw new Error();
    } catch {
      setError(quizT("invalidDates"));
      return;
    }
    const studentIds = student ? [student.id] : [...selected].sort();
    const key = JSON.stringify([studentIds, start, end]);
    if (operation.current.key !== key)
      operation.current = { key, id: crypto.randomUUID() };
    setBusy(true);
    try {
      await grant({
        taskId,
        studentIds,
        availableAt: start,
        dueAt: end,
        operationId: operation.current.id,
      });
      toast.success(t("saved"));
      onClose();
    } catch (cause) {
      const parsed = parseConvexError(cause);
      if (parsed?.invalidStudentIds?.length) {
        const invalid = new Set(parsed.invalidStudentIds);
        setSelected(
          (previous) => new Set([...previous].filter((id) => !invalid.has(id))),
        );
        setError(t("selectionChanged"));
      } else {
        setError(
          parsed?.code === "INVALID_QUIZ_ACCESS_DATES"
            ? quizT("invalidDates")
            : t("error"),
        );
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto sm:max-w-xl"
        showCloseButton={!busy}
        onEscapeKeyDown={(event) => {
          if (busy) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          if (busy) event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        <form onSubmit={(event) => void submit(event)} className="space-y-4">
          {student ? (
            <p className="font-medium">{student.name}</p>
          ) : (
            <fieldset disabled={busy} className="min-w-0 space-y-2">
              <legend className="mb-2 text-sm font-medium">
                {t("students")} <span className="text-destructive">*</span>
              </legend>
              <p
                id="quiz-access-students-hint"
                className="text-xs text-muted-foreground"
              >
                {t("studentsHint")}
              </p>
              <Label htmlFor="quiz-access-search" className="sr-only">
                {t("search")}
              </Label>
              <div className="relative">
                <Search
                  aria-hidden="true"
                  className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                />
                <Input
                  id="quiz-access-search"
                  type="search"
                  value={search}
                  placeholder={t("search")}
                  className="pl-9"
                  onChange={(event) => setSearch(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.nativeEvent.isComposing)
                      event.preventDefault();
                  }}
                  aria-describedby="quiz-access-students-hint"
                />
              </div>
              <div
                className="max-h-48 overflow-y-auto"
                aria-busy={searching || status === "LoadingMore"}
              >
                {searching ? (
                  <Spinner />
                ) : results.length === 0 ? (
                  <p
                    className="py-2 text-sm text-muted-foreground"
                    role="status"
                  >
                    {status === "CanLoadMore" || status === "LoadingMore" ? (
                      <Spinner />
                    ) : (
                      t(debouncedSearch ? "noResults" : "empty")
                    )}
                  </p>
                ) : (
                  results.map((row) => (
                    <Label
                      key={row.studentId}
                      className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md px-2 py-1 hover:bg-muted"
                    >
                      <Checkbox
                        checked={selected.has(row.studentId)}
                        disabled={!selected.has(row.studentId) && limitReached}
                        aria-describedby={
                          limitReached ? "quiz-access-limit" : undefined
                        }
                        onCheckedChange={(checked) =>
                          setSelected((previous) => {
                            const next = new Set(previous);
                            if (checked) next.add(row.studentId);
                            else next.delete(row.studentId);
                            return next;
                          })
                        }
                      />
                      <span className="min-w-0 break-words">
                        {row.studentName}
                      </span>
                    </Label>
                  ))
                )}
              </div>
              {status === "CanLoadMore" && !searching && results.length > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => loadMore(20)}
                >
                  {t("loadMore")}
                </Button>
              )}
              <p className="text-xs text-muted-foreground" role="status">
                {t("selected", { count: selected.size })}
              </p>
              {limitReached && (
                <p
                  id="quiz-access-limit"
                  className="text-xs text-muted-foreground"
                  role="status"
                >
                  {t("limit", { max: MAX_QUIZ_ACCESS_STUDENTS })}
                </p>
              )}
            </fieldset>
          )}
          <fieldset disabled={busy} className="space-y-2">
            <legend
              id="quiz-access-start-label"
              className="mb-1 text-sm font-medium"
            >
              {t("start")}
            </legend>
            <RadioGroup
              aria-labelledby="quiz-access-start-label"
              value={scheduled ? "scheduled" : "now"}
              onValueChange={(value) => setScheduled(value === "scheduled")}
              disabled={busy}
              className="flex flex-wrap gap-4"
            >
              <Label className="flex min-h-11 cursor-pointer items-center gap-2">
                <RadioGroupItem value="now" />
                {t("now")}
              </Label>
              <Label className="flex min-h-11 cursor-pointer items-center gap-2">
                <RadioGroupItem value="scheduled" />
                {t("schedule")}
              </Label>
            </RadioGroup>
          </fieldset>
          <div
            className={scheduled ? "grid gap-3 sm:grid-cols-2" : "grid gap-3"}
          >
            {scheduled && (
              <div className="space-y-2">
                <Label htmlFor="quiz-access-start">
                  {t("from")}{" "}
                  <span aria-hidden="true" className="text-destructive">
                    *
                  </span>
                </Label>
                <Input
                  id="quiz-access-start"
                  type="datetime-local"
                  value={availableAt}
                  onChange={(event) => setAvailableAt(event.target.value)}
                  required
                  disabled={busy}
                />
              </div>
            )}
            <div className="space-y-2">
              <Label htmlFor="quiz-access-due">
                {t("to")}{" "}
                <span aria-hidden="true" className="text-destructive">
                  *
                </span>
              </Label>
              <Input
                id="quiz-access-due"
                type="datetime-local"
                value={dueAt}
                onChange={(event) => setDueAt(event.target.value)}
                required
                disabled={busy}
              />
            </div>
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={onClose}
            >
              {common("cancel")}
            </Button>
            <Button
              type="submit"
              disabled={
                busy || !selectionValid || !dueAt || (scheduled && !availableAt)
              }
            >
              {busy && <Spinner />}
              {t("confirm")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
