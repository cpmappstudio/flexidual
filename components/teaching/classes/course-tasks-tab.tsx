"use client";

import { useId, useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { useMutation, usePaginatedQuery } from "convex/react";
import { useFormatter, useTranslations } from "next-intl";
import Image from "next/image";
import { ArrowLeft, ChevronDown, Plus, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import { api } from "@/convex/_generated/api";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { DataTable } from "@/components/table/data-table";
import { cn } from "@/lib/utils";
import { CourseTaskDetail } from "./course-task-detail";
import { CourseTaskEditor } from "./course-task-editor";
import { CourseQuizEditor } from "./course-quiz-editor";
import {
  COURSE_TAB_CONTENT_CLASS_NAME,
  CourseTabHeader,
} from "./course-tab-header";
import type { TaskAttachment } from "./course-task-attachments";
import { parseConvexError } from "@/lib/error-utils";

const PAGE_SIZE = 25;

export function CourseTasksTab({
  classId,
  canManage,
  timeZone,
  initialTaskId,
}: {
  classId: Id<"classes">;
  canManage: boolean;
  timeZone: string;
  initialTaskId?: Id<"courseTasks">;
}) {
  const t = useTranslations("courseTasks");
  const gradingT = useTranslations("grading");
  const quizT = useTranslations("courseQuizzes");
  const format = useFormatter();
  const removeTask = useMutation(api.courseTasks.remove);
  const headingId = useId();
  const { results, status, loadMore } = usePaginatedQuery(
    api.courseTasks.listForClass,
    { classId },
    { initialNumItems: PAGE_SIZE },
  );
  const [selectedId, setSelectedId] = useState<Id<"courseTasks"> | undefined>(
    initialTaskId,
  );
  // Move focus between a row and its detail only when the person navigated there.
  const [focus, setFocus] = useState<{
    target: "back" | "row";
    taskId?: Id<"courseTasks">;
  }>();
  const [requestedPageIndex, setPageIndex] = useState(0);
  const [editor, setEditor] = useState<{
    kind: "files" | "quiz";
    task?: Doc<"courseTasks">;
    materials: TaskAttachment[];
  }>();
  const [taskToDelete, setTaskToDelete] = useState<Doc<"courseTasks">>();
  const [deleting, setDeleting] = useState(false);
  const [deletedTaskIds, setDeletedTaskIds] = useState<Set<string>>(
    () => new Set(),
  );

  const [previousInitialTaskId, setPreviousInitialTaskId] =
    useState(initialTaskId);
  if (previousInitialTaskId !== initialTaskId) {
    setPreviousInitialTaskId(initialTaskId);
    setSelectedId(initialTaskId);
    setFocus(undefined);
  }

  // Convex returns the activities in ascending availability order.
  const visibleTasks = results.filter((task) => !deletedTaskIds.has(task._id));
  type CourseTask = (typeof visibleTasks)[number];
  const loadedPageCount = Math.max(
    1,
    Math.ceil(visibleTasks.length / PAGE_SIZE),
  );
  const pageIndex =
    status === "LoadingMore"
      ? requestedPageIndex
      : Math.min(requestedPageIndex, loadedPageCount - 1);
  const pageStart = pageIndex * PAGE_SIZE;
  const pageEnd = pageStart + PAGE_SIZE;

  function select(id: Id<"courseTasks">) {
    setSelectedId(id);
    const url = new URL(window.location.href);
    url.searchParams.set("task", id);
    url.searchParams.delete("student");
    window.history.replaceState(null, "", url);
  }

  function openFromTable(id: Id<"courseTasks">) {
    select(id);
    setFocus({ target: "back" });
  }

  function showTable() {
    setFocus({ target: "row", taskId: selectedId });
    setSelectedId(undefined);
    const url = new URL(window.location.href);
    url.searchParams.delete("task");
    url.searchParams.delete("student");
    window.history.replaceState(null, "", url);
  }

  async function confirmDelete() {
    if (!taskToDelete || deleting) return;
    setDeleting(true);
    try {
      await removeTask({ taskId: taskToDelete._id });
      setDeletedTaskIds((current) => new Set(current).add(taskToDelete._id));
      if (selectedId === taskToDelete._id) {
        setSelectedId(undefined);
        setFocus(undefined);
        const url = new URL(window.location.href);
        url.searchParams.delete("task");
        url.searchParams.delete("student");
        window.history.replaceState(null, "", url);
      }
      setTaskToDelete(undefined);
      toast.success(t("deleteSuccess"));
    } catch (error) {
      toast.error(
        parseConvexError(error)?.code === "TASK_HAS_GRADES"
          ? gradingT("hasGrades")
          : t("deleteFailed"),
      );
    } finally {
      setDeleting(false);
    }
  }

  function formatTaskDate(value: number) {
    return format.dateTime(value, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone,
    });
  }

  const columns: ColumnDef<CourseTask, unknown>[] = [
    {
      id: "position",
      header: "#",
      cell: ({ row }) => (
        <span className="tabular-nums text-muted-foreground">
          {pageStart + row.index + 1}
        </span>
      ),
      meta: { className: "w-12" },
    },
    {
      id: "title",
      header: t("title"),
      cell: ({ row }) => {
        const task = row.original;
        const quiz = task.kind === "quiz";
        return (
          <button
            type="button"
            autoFocus={focus?.target === "row" && focus.taskId === task._id}
            onClick={() => openFromTable(task._id)}
            className="flex min-h-11 min-w-0 items-center gap-2 rounded-md text-left font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <Image
              src={quiz ? "/quizzes-icon.svg" : "/assigments-icon.svg"}
              alt={t(quiz ? "quizType" : "assignmentType")}
              width={20}
              height={20}
              className="size-5 shrink-0"
            />
            <span className="flex min-w-0 flex-col">
              <span className="whitespace-normal break-words [overflow-wrap:anywhere]">
                {task.title}
              </span>
              {/* Small screens fold the deadline column under the title. */}
              <span className="text-xs font-normal text-muted-foreground md:hidden">
                {task.dueAt === undefined
                  ? t("noDeadline")
                  : t("deadline", { date: formatTaskDate(task.dueAt) })}
              </span>
            </span>
          </button>
        );
      },
    },
    {
      id: "availableFrom",
      header: t("availableFrom"),
      cell: ({ row }) => {
        const date = row.original.releasedAt ?? row.original.availableAt;
        return date === undefined ? t("noStartDate") : formatTaskDate(date);
      },
      meta: { className: "hidden md:table-cell" },
    },
    {
      id: "deadline",
      header: t("deadlineLabel"),
      cell: ({ row }) =>
        row.original.dueAt === undefined
          ? t("noDeadline")
          : formatTaskDate(row.original.dueAt),
      meta: { className: "hidden md:table-cell" },
    },
  ];

  return (
    <div
      className={cn(
        COURSE_TAB_CONTENT_CLASS_NAME,
        "has-[[data-quiz-active=true]]:[&_[data-quiz-overview]]:hidden",
      )}
    >
      <CourseTabHeader
        data-quiz-overview
        title={t("heading")}
        headingId={headingId}
      >
        {canManage && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" className="min-h-11 self-start">
                <Plus className="size-4" aria-hidden="true" />
                {t("newActivity")}
                <ChevronDown className="size-4" aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              onCloseAutoFocus={(event) => {
                if (editor) event.preventDefault();
              }}
            >
              <DropdownMenuItem
                className="min-h-11"
                onSelect={() => setEditor({ kind: "files", materials: [] })}
              >
                <Image
                  src="/assigments-icon.svg"
                  width={20}
                  height={20}
                  alt=""
                />
                {t("newTask")}
              </DropdownMenuItem>
              <DropdownMenuItem
                className="min-h-11"
                onSelect={() => setEditor({ kind: "quiz", materials: [] })}
              >
                <Image src="/quizzes-icon.svg" width={20} height={20} alt="" />
                {quizT("newQuiz")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </CourseTabHeader>
      <Card
        role="region"
        aria-labelledby={headingId}
        className="min-w-0 gap-0 overflow-hidden rounded-[2rem] border-0 py-5 shadow-md ring-1 ring-border/80 has-[[data-quiz-active=true]]:overflow-visible has-[[data-quiz-active=true]]:rounded-none has-[[data-quiz-active=true]]:bg-transparent has-[[data-quiz-active=true]]:py-0 has-[[data-quiz-active=true]]:shadow-none has-[[data-quiz-active=true]]:ring-0 has-[[data-quiz-active=true]]:[&_[data-slot=card-content]]:px-0"
      >
        <CardContent className="min-w-0 px-5 sm:px-6">
          {selectedId ? (
            <div className="min-w-0 space-y-2">
              <Button
                data-quiz-overview
                type="button"
                variant="ghost"
                size="icon"
                className="-ml-3 size-12"
                autoFocus={focus?.target === "back"}
                onClick={showTable}
                aria-label={t("backToActivities")}
                title={t("backToActivities")}
              >
                <ArrowLeft className="size-5" aria-hidden="true" />
              </Button>
              <CourseTaskDetail
                key={selectedId}
                classId={classId}
                taskId={selectedId}
                timeZone={timeZone}
                onEdit={(task, materials) =>
                  setEditor({
                    kind: task.kind === "quiz" ? "quiz" : "files",
                    task,
                    materials,
                  })
                }
                onDelete={setTaskToDelete}
              />
            </div>
          ) : status === "LoadingFirstPage" ? (
            <Skeleton className="h-72 w-full rounded-2xl" />
          ) : (
            <DataTable
              data={visibleTasks.slice(pageStart, pageEnd)}
              columns={columns}
              emptyMessage={t("empty")}
              bordered={false}
              paginate={
                pageIndex > 0 ||
                status !== "Exhausted" ||
                visibleTasks.length > pageEnd
              }
              onRowClick={(task) => openFromTable(task._id)}
              server={{
                sorting: [],
                columnFilters: [],
                onSortingChange: () => undefined,
                onColumnFiltersChange: () => undefined,
                pageIndex,
                hasNext:
                  visibleTasks.length > pageEnd || status !== "Exhausted",
                isLoading:
                  status === "LoadingMore" && visibleTasks.length <= pageStart,
                onPrevious: () => setPageIndex(Math.max(0, pageIndex - 1)),
                onNext: () => {
                  if (
                    visibleTasks.length <= pageEnd &&
                    status === "CanLoadMore"
                  )
                    loadMore(PAGE_SIZE);
                  setPageIndex(pageIndex + 1);
                },
              }}
            />
          )}
        </CardContent>
      </Card>
      {editor?.kind === "quiz" && (
        <CourseQuizEditor
          key={editor.task?._id ?? "new-quiz"}
          classId={classId}
          task={editor.task}
          timeZone={timeZone}
          onClose={() => setEditor(undefined)}
          onSaved={(id) => {
            setEditor(undefined);
            select(id);
          }}
        />
      )}
      {editor?.kind === "files" && (
        <CourseTaskEditor
          key={editor.task?._id ?? "new"}
          classId={classId}
          task={editor.task}
          materials={editor.materials}
          timeZone={timeZone}
          onClose={() => setEditor(undefined)}
          onSaved={(id) => {
            setEditor(undefined);
            select(id);
          }}
        />
      )}
      <AlertDialog
        open={taskToDelete !== undefined}
        onOpenChange={(open) => {
          if (!open && !deleting) setTaskToDelete(undefined);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader className="items-center text-center sm:text-center">
            <span className="flex size-10 items-center justify-center rounded-full bg-destructive/10 text-destructive">
              <TriangleAlert className="size-5" aria-hidden="true" />
            </span>
            <AlertDialogTitle>
              {taskToDelete?.kind === "quiz"
                ? quizT("deleteConfirmTitle")
                : t("deleteConfirmTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-3 text-center">
                <p>{t("deleteConfirmDescription")}</p>
                <p className="min-w-0 break-words font-semibold text-foreground [overflow-wrap:anywhere]">
                  {taskToDelete?.title}
                </p>
                <p>{t("deleteConfirmConsequences")}</p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="flex-col items-stretch justify-center sm:flex-row sm:items-center sm:justify-center">
            <AlertDialogCancel disabled={deleting} className="w-full sm:w-auto">
              {t("cancel")}
            </AlertDialogCancel>
            <Button
              type="button"
              variant="destructive"
              disabled={deleting}
              onClick={confirmDelete}
              className="w-full sm:w-auto"
            >
              {deleting
                ? t("deletingTask")
                : taskToDelete?.kind === "quiz"
                  ? quizT("deleteQuiz")
                  : t("deleteTask")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
