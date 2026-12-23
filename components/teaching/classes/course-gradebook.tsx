"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import type {
  CellContext,
  ColumnDef,
  SortingState,
  Updater,
} from "@tanstack/react-table";
import type { FunctionReturnType } from "convex/server";
import { useQuery } from "convex/react";
import { useAuth } from "@clerk/nextjs";
import { toast } from "sonner";
import { hasTaskGradeDraft } from "@/hooks/use-task-grade-draft";
import { hasGradebookGradeDraft } from "@/hooks/use-gradebook-grade-draft";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import {
  ArrowRight,
  ArrowUpRight,
  ClipboardList,
  Users,
  Plus,
  Pencil,
  PencilLine,
  SlidersHorizontal,
} from "lucide-react";
import { isGradebookDraft } from "@/lib/gradebook-report";
import { EntityDialog } from "@/components/ui/entity-dialog";
import { CourseGradebookDrafts } from "./course-gradebook-drafts";
import { CourseGradebookWeights } from "./course-gradebook-weights";
import { gradebookEditsSaved } from "./course-gradebook-edits";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  CourseGradebookTable,
  EmptyGradeValue,
  scoreColumnClassName,
} from "./course-gradebook-table";
import { createSortableHeader } from "@/components/table/column-helpers";
import { Skeleton } from "@/components/ui/skeleton";
import { CourseGradebookCategory } from "./course-gradebook-category";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { CourseTaskTeacherReview } from "./course-task-detail";
import {
  FINAL_GRADE_CATEGORY,
  MAX_GRADEBOOK_ACTIVITIES,
} from "@/lib/gradebook";
import { useGradebookCells } from "@/hooks/use-gradebook-cells";
import { useGradebookReadiness } from "@/hooks/use-gradebook-readiness";
import { getErrorMessage, parseConvexError } from "@/lib/error-utils";
import { CourseGradebookColumnDialog } from "./course-gradebook-column-dialog";
import {
  CourseGradebookStatus,
  CourseGradebookCutStatus,
  publicationActionKey,
} from "./course-gradebook-status";
import { CourseGradebookFinal } from "./course-gradebook-final";
import { CourseGradebookFinalEntry } from "./course-gradebook-final-entry";
import { CourseGradebookPublication } from "./course-gradebook-publication";
import {
  CourseGradebookGradeEditor,
  GradebookDraftMarker,
} from "./course-gradebook-grade-editor";

const cutOptionClassName =
  "focus:bg-muted focus:text-foreground data-[state=checked]:bg-muted [&>span:last-child]:min-w-0 [&>span:last-child]:flex-1";
const pendingGradeIssues = new Set([
  "pending",
  "quiz_incomplete",
  "submission_changed",
]);

type Student = FunctionReturnType<typeof api.classes.getStudents>[number];
type Report = FunctionReturnType<typeof api.courseGradebook.get>;
type Row = Student & Report["rows"][number] & { publishedGrade?: number };
type Activity = Report["activities"][number];
type ColumnMeta = {
  className?: string;
  actorId?: string | null;
  activity?: Activity;
  policy?: Report["policy"];
  onReview?: (studentId: Id<"users">) => void;
};

function TotalCell({ row, column }: CellContext<Row, unknown>) {
  const t = useTranslations();
  const format = useFormatter();
  const { total } = row.original;
  const value = total.grade;
  const meta = column.columnDef.meta as ColumnMeta;
  const policy = meta.policy!;
  const official = row.original.publishedGrade;
  const number = (grade: number) =>
    format.number(grade, { maximumFractionDigits: policy.decimalPlaces });
  return (
    <span
      className="inline-flex flex-col text-base font-extrabold tabular-nums"
      title={total.provisional ? t("gradebook.provisionalHint") : undefined}
    >
      {value === null ? (
        <EmptyGradeValue
          label={t(`gradebook.totalUnavailable.${total.reason ?? "empty"}`)}
        />
      ) : (
        number(value)
      )}
      {official !== undefined && official !== value && (
        <span className="text-xs font-normal text-muted-foreground">
          {t("gradebook.teacher.publishedGrade", { grade: number(official) })}
        </span>
      )}
    </span>
  );
}

function ScoreCell({ row, column }: CellContext<Row, unknown>) {
  const t = useTranslations();
  const format = useFormatter();
  const meta = column.columnDef.meta as ColumnMeta;
  const activity = meta.activity!;
  const score = row.original.scores[activity.id];
  const issue = score?.issue
    ? t(`gradebook.publication.issue.${score.issue}`)
    : undefined;
  if (!score?.assigned)
    return (
      <EmptyGradeValue
        label={t(
          !("manual" in activity) && activity.released === false
            ? "gradebook.notYetAvailable"
            : "gradebook.notAssignedShort",
        )}
      />
    );
  const draft = isGradebookDraft(score);
  const scheduled = score.points !== null && score.availableAt !== undefined;
  const status = draft
    ? t("gradebook.teacher.draft")
    : scheduled
      ? t("gradebook.teacher.scheduled")
      : undefined;
  const number = (points: number) =>
    format.number(points, { maximumFractionDigits: activity.decimalPlaces });
  const previous =
    draft &&
    score.publishedPoints !== undefined &&
    score.publishedPoints !== score.points
      ? t("gradebook.teacher.publishedGrade", {
          grade: number(score.publishedPoints),
        })
      : undefined;
  const label = [
    issue ?? (score.needsReview ? t("grading.newSubmission") : undefined),
    status,
    previous,
  ]
    .filter(Boolean)
    .join(" · ");
  const value =
    score.points === null
      ? t(
          score.issue === "invalid"
            ? "gradebook.reviewGrade"
            : "courseTasks.pending",
        )
      : number(score.points);
  return (
    <div
      title={label || undefined}
      data-draft={draft || undefined}
      className="flex h-full min-h-11 items-center justify-center data-[draft]:bg-warning/10"
    >
      {"manual" in activity ? (
        <CourseGradebookGradeEditor
          key={`${meta.actorId}:${activity.id}:${row.original.studentId}`}
          column={activity}
          score={score}
          studentId={row.original.studentId}
          studentName={row.original.fullName}
        />
      ) : (
        <Button
          type="button"
          variant={score.points === null ? "link" : "ghost"}
          className={`h-full min-h-11 w-full cursor-pointer flex-col gap-0 rounded-none px-2 py-1 font-semibold tabular-nums hover:bg-primary/10 ${score.points === null ? "text-[color-mix(in_oklab,var(--primary)_80%,black)] dark:text-primary" : "text-base"}`}
          aria-label={t("gradebook.reviewFor", {
            student: row.original.fullName,
            activity: activity.title,
          })}
          aria-description={[value, label].filter(Boolean).join(" · ")}
          onClick={() => meta.onReview?.(row.original.studentId)}
        >
          <span className="inline-flex items-center gap-1.5">
            {value}
            {draft && <GradebookDraftMarker />}
          </span>
          {previous && (
            <span className="text-xs font-normal text-muted-foreground">
              {previous}
            </span>
          )}
        </Button>
      )}
    </div>
  );
}

export function CourseGradebook({
  classId,
  canManageClass = false,
}: {
  classId: Id<"classes">;
  canManageClass?: boolean;
}) {
  const t = useTranslations();
  const format = useFormatter();
  const locale = useLocale();
  const { userId } = useAuth();
  const tableRef = useRef<HTMLDivElement>(null);
  const gradesSaved = useCallback(
    () =>
      gradebookEditsSaved(
        tableRef.current,
        t("gradebook.manual.pendingChanges"),
      ),
    [t],
  );
  const [openedAt] = useState(() => Date.now());
  const [groupId, setGroupId] = useState<string | null>();
  const [pageIndex, setPageIndex] = useState(0);
  const [publicationMode, setPublicationMode] = useState<
    "preview" | "publish"
  >();
  const [weightsOpen, setWeightsOpen] = useState(false);
  const [finalOpen, setFinalOpen] = useState(false);
  const [review, setReview] = useState<{
    taskId: Id<"courseTasks">;
    studentId: Id<"users">;
    quiz: boolean;
  }>();
  const [columnDialog, setColumnDialog] = useState<{
    columnId?: Id<"courseGradebookColumns">;
  }>();
  const [sorting, setSorting] = useState<SortingState>([
    { id: "student", desc: false },
  ]);
  const students = useQuery(api.classes.getStudents, { classId });
  const sortedStudents = useMemo(
    () =>
      (students ?? [])
        .filter((student) => student.isActive)
        .sort(
          (a, b) =>
            (a.fullName.localeCompare(b.fullName, locale, {
              numeric: true,
              sensitivity: "base",
            }) || a._id.localeCompare(b._id)) * (sorting[0]?.desc ? -1 : 1),
        ),
    [students, locale, sorting],
  );
  const studentIds = useMemo(
    () => sortedStudents.map((student) => student._id),
    [sortedStudents],
  );
  const initialData = useQuery(
    api.courseGradebook.get,
    students === undefined
      ? "skip"
      : {
          classId,
          groupId,
          studentIds,
          pageIndex,
          now: openedAt,
        },
  );
  const reports = useMemo(() => ({ visible: initialData }), [initialData]);
  const completed = useGradebookCells(classId, reports).visible;
  if (completed instanceof Error) throw completed;
  const data = completed;
  const canCheck =
    !!data &&
    studentIds.length > 0 &&
    !data.tooManyActivities &&
    data.activities.length > 0 &&
    (!data.groups.length || !!data.groupId);
  const readiness = useGradebookReadiness({
    classId,
    groupId: data?.groupId ?? null,
    studentIds,
    activityCount: data?.activities.length ?? 0,
    enabled: canCheck,
  });
  const draftCount =
    readiness.loading || readiness.error
      ? 0
      : readiness.rows.reduce((sum, row) => sum + row.drafts.length, 0);
  const unclassified =
    data?.activities.filter(
      (a) => !("manual" in a) && a.released && !a.category,
    ).length ?? 0;
  const pendingCount = readiness.rows.reduce(
    (sum, row) =>
      sum +
      row.issues.filter((cell) => pendingGradeIssues.has(cell.issue ?? ""))
        .length,
    0,
  );
  const otherBlocked = readiness.rows.some(
    (row) =>
      !row.canPublish &&
      (!row.issues.length ||
        row.issues.some((cell) => !pendingGradeIssues.has(cell.issue ?? ""))),
  );
  const awaitingActivities =
    !!data?.activities.length &&
    data.activities.every(
      (activity) => !("manual" in activity) && activity.released === false,
    );
  const reviewWeights =
    otherBlocked &&
    readiness.rows.some((row) => !row.canPublish && row.issues.length === 0) &&
    !pendingCount &&
    !unclassified &&
    !awaitingActivities &&
    !readiness.loading &&
    !readiness.error;
  const publicationMessage = readiness.error
    ? getErrorMessage(
        parseConvexError(readiness.error) ?? { code: "UNKNOWN_ERROR" },
        t,
      )
    : readiness.loading
      ? t("gradebook.publication.checking")
      : awaitingActivities
        ? t("gradebook.publication.notYetAvailable")
        : "";
  const overview = useQuery(
    api.courseGradebookPublications.getOverview,
    data ? { classId, groupId: data.groupId } : "skip",
  );
  const groupName =
    data?.groups.find((group) => group.id === data.groupId)?.name ??
    (data?.groups.length
      ? t("gradebook.ungrouped")
      : (data?.periodName ?? t("gradebook.wholePeriod")));
  const published =
    overview?.publishedAt != null && !overview.hasUnpublishedChanges;
  const canUpdate =
    overview?.publishedAt != null &&
    overview.hasUnpublishedChanges &&
    readiness.ready;
  const hasFinalGrade = data?.activities.some(
    (activity) => activity.category === FINAL_GRADE_CATEGORY,
  );
  const showFinalOption = !!data?.groups.length && !!overview?.finalPublished;
  const showPeriodSelector =
    data &&
    (showFinalOption ||
      data.groups.length + Number(data.ungroupedAvailable) > 1);
  const studentHeader = useMemo(
    () =>
      createSortableHeader(t("navigation.student"), {
        className:
          "gap-1 px-0 text-xs font-bold sm:text-sm has-[>svg]:px-0 pointer-coarse:min-h-11 [&>svg]:ml-0",
      }),
    [t],
  );
  const columns = useMemo<ColumnDef<Row>[]>(() => {
    if (!data) return [];
    const totalLabel = published
      ? data.groupId
        ? t("gradebook.student.cutGrade", { group: groupName })
        : t("gradebook.student.final")
      : t("gradebook.teacher.average");
    return [
      {
        id: "student",
        accessorFn: (student) => student.fullName,
        header: studentHeader,
        enableHiding: false,
        meta: {
          className:
            "sticky left-0 z-10 w-(--student-width) bg-card px-2 py-1 font-semibold whitespace-normal sm:px-3 [overflow-wrap:anywhere] [thead_&]:bg-primary",
        },
      },
      {
        id: "total-grade",
        header: () => (
          <div>
            {totalLabel}
            <div className="text-xs font-medium">
              /{format.number(data.policy.scaleMax)}
            </div>
          </div>
        ),
        cell: TotalCell,
        enableSorting: false,
        meta: {
          className:
            "w-(--average-width) px-1 text-center py-1 whitespace-normal [overflow-wrap:anywhere] bg-primary/5 [thead_&]:bg-black/10",
          policy: data.policy,
        },
      },
      ...data.activities.map(
        (activity): ColumnDef<Row> => ({
          id: `score:${activity.id}`,
          header: () => {
            const due =
              activity.dueAt === undefined
                ? undefined
                : t("gradebook.dueDate", {
                    date: format.dateTime(activity.dueAt, {
                      dateStyle: "short",
                      timeZone: data.timeZone,
                    }),
                  });
            const scale = format.number(activity.maxPoints, {
              maximumFractionDigits: 20,
            });
            const title = (
              <span className="block min-w-0 text-balance">
                {activity.title}&nbsp;
                <span className="text-xs font-medium whitespace-nowrap tabular-nums">
                  /{scale}
                </span>
              </span>
            );
            return (
              <div className="grid justify-items-center gap-1.5 leading-snug">
                <div title={due} className="min-w-0 font-bold">
                  {"manual" in activity &&
                  !data.closed &&
                  activity.category !== FINAL_GRADE_CATEGORY ? (
                    <Button
                      type="button"
                      variant="ghost"
                      className="h-auto min-h-6 max-w-full cursor-pointer gap-1 p-0 font-bold whitespace-normal hover:bg-black/15 hover:text-white has-[>svg]:px-0 pointer-coarse:min-h-11"
                      aria-label={t("gradebook.manual.editColumn", {
                        name: `${activity.title} /${scale}`,
                      })}
                      onClick={() => {
                        if (gradesSaved())
                          setColumnDialog({ columnId: activity.id });
                      }}
                    >
                      {title}
                      <Pencil className="size-3.5" aria-hidden="true" />
                    </Button>
                  ) : "manual" in activity ? (
                    title
                  ) : (
                    <Link
                      href={`?task=${encodeURIComponent(activity.id)}`}
                      title={
                        due
                          ? `${t("gradebook.openActivity")} · ${due}`
                          : t("gradebook.openActivity")
                      }
                      className="group/activity-link inline-flex max-w-full cursor-pointer items-start justify-center gap-1 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
                      onClick={(event) => {
                        if (!gradesSaved()) event.preventDefault();
                      }}
                    >
                      <span className="min-w-0 text-balance decoration-2 underline-offset-4 group-hover/activity-link:underline group-focus-visible/activity-link:underline">
                        {activity.title}&nbsp;
                        <span className="text-xs font-medium whitespace-nowrap tabular-nums">
                          /{scale}
                        </span>
                      </span>
                      <ArrowUpRight
                        className="mt-0.5 size-3.5 shrink-0 -translate-x-1 opacity-0 transition-all group-hover/activity-link:translate-x-0 group-hover/activity-link:opacity-100 group-focus-visible/activity-link:translate-x-0 group-focus-visible/activity-link:opacity-100"
                        aria-hidden="true"
                      />
                    </Link>
                  )}
                </div>
                {activity.category !== FINAL_GRADE_CATEGORY && (
                  <div className="flex min-h-7 min-w-0 max-w-full items-center justify-center pointer-coarse:min-h-11">
                    <CourseGradebookCategory
                      activity={activity}
                      gradesSaved={gradesSaved}
                      weights={data.weights}
                    />
                  </div>
                )}
                {activity.dueAt !== undefined && (
                  <time
                    className="sr-only"
                    dateTime={new Date(activity.dueAt).toISOString()}
                  >
                    {due}
                  </time>
                )}
              </div>
            );
          },
          cell: ScoreCell,
          enableSorting: false,
          meta: {
            className: cn(
              scoreColumnClassName,
              activity.category !== FINAL_GRADE_CATEGORY &&
                "[thead_&]:align-bottom",
            ),
            actorId: userId,
            activity,
            onReview: (studentId: Id<"users">) => {
              if (!("manual" in activity))
                setReview({
                  taskId: activity.id,
                  studentId,
                  quiz: activity.quiz,
                });
            },
          },
        }),
      ),
    ];
  }, [
    data,
    published,
    groupName,
    studentHeader,
    t,
    format,
    gradesSaved,
    userId,
  ]);
  const rows = useMemo(() => {
    const roster = new Map(
      sortedStudents.map((student) => [student._id, student]),
    );
    const totals = new Map(
      data?.cells.map((cell) => [cell.studentId, cell.publishedGrade]),
    );
    return (data?.rows ?? []).flatMap((row) => {
      const student = roster.get(row.studentId);
      return student
        ? [{ ...student, ...row, publishedGrade: totals.get(row.studentId) }]
        : [];
    });
  }, [data, sortedStudents]);
  function canPublishCut() {
    if (!data || !gradesSaved()) return false;
    const roster = new Set<string>(studentIds);
    const activities = new Set<string>(data.activities.map(({ id }) => id));
    if (
      hasGradebookGradeDraft(userId, activities, roster) ||
      hasTaskGradeDraft(
        userId,
        (taskId, studentId) => activities.has(taskId) && roster.has(studentId),
      )
    ) {
      toast.warning(t("gradebook.manual.unsavedDrafts"));
      return false;
    }
    return true;
  }
  function openPublication() {
    if (canPublishCut()) setPublicationMode("publish");
  }
  function closeReview() {
    setReview(undefined);
  }
  const tableProps = data && {
    className: cn(
      "[&_[data-slot=table-container]]:max-h-[80svh] [&_[data-slot=table-container]]:scroll-pt-28 [&_[data-slot=table-container]]:scroll-ps-(--student-width)",
      "[&_table]:table-fixed [&_table]:min-w-[calc(var(--student-width)+var(--average-width)+var(--activity-width)*var(--activity-count))]",
      "[&_thead]:z-20 [&_thead]:bg-primary [&_thead_th]:text-white [&_thead_th]:font-bold [&_thead_th]:py-2 [&_tbody_td]:h-11",
    ),
    columns,
    scrollLabel: t("gradebook.teacher.title"),
    server: {
      sorting,
      columnFilters: [],
      onSortingChange: (updater: Updater<SortingState>) => {
        if (!gradesSaved()) return;
        setSorting((current) =>
          typeof updater === "function" ? updater(current) : updater,
        );
        setPageIndex(0);
      },
      onColumnFiltersChange: () => undefined,
      pageIndex: data.pageIndex,
      hasNext: data.hasNext,
      isLoading: false,
      onPrevious: () => {
        if (gradesSaved()) setPageIndex(Math.max(0, data.pageIndex - 1));
      },
      onNext: () => {
        if (gradesSaved()) setPageIndex(data.pageIndex + 1);
      },
    },
  };
  if (finalOpen)
    return (
      <CourseGradebookFinal
        classId={classId}
        onClose={() => setFinalOpen(false)}
      />
    );
  return (
    <section
      aria-labelledby="course-gradebook-title"
      className="min-w-0 space-y-3 [--activity-width:9rem] [--average-width:5.5rem] [--student-width:6.5rem] sm:[--activity-width:10rem] sm:[--average-width:8rem] sm:[--student-width:11rem]"
      style={
        {
          "--activity-count": data?.finalGradeAvailable
            ? 1
            : (data?.activities.length ?? 0),
        } as React.CSSProperties
      }
    >
      <div className="min-w-0">
        <h2 id="course-gradebook-title" className="sr-only">
          {t("gradebook.teacher.title")}
        </h2>
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div className="grid min-w-0 max-w-full flex-auto gap-1">
            {data && !showPeriodSelector ? (
              <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
                <span className="text-base font-extrabold [overflow-wrap:anywhere]">
                  {groupName}
                </span>
                {!data.groups.length && overview?.publishedAt != null && (
                  <time
                    className="text-xs text-muted-foreground max-sm:basis-full"
                    dateTime={new Date(overview.publishedAt).toISOString()}
                  >
                    {t("gradebook.teacher.finalPublished", {
                      date: format.dateTime(overview.publishedAt, {
                        dateStyle: "medium",
                        timeStyle: "short",
                        timeZone: data.timeZone,
                      }),
                    })}
                  </time>
                )}
                {published && data.groupId && (
                  <span className="text-sm font-semibold text-success">
                    {t("gradebook.workflow.published")}
                  </span>
                )}
              </div>
            ) : (
              <Select
                value={data?.groupId ? `group:${data.groupId}` : "ungrouped"}
                disabled={!data}
                onValueChange={(value) => {
                  if (!gradesSaved()) return;
                  if (value === "final") {
                    setFinalOpen(true);
                    return;
                  }
                  setGroupId(
                    value === "ungrouped" ? null : value.slice("group:".length),
                  );
                  setPageIndex(0);
                }}
              >
                <SelectTrigger
                  aria-label={t("gradebook.group")}
                  className="w-full min-w-0 max-w-full cursor-pointer border-primary/50 bg-card font-semibold hover:border-primary sm:w-72 sm:shrink-0"
                >
                  <SelectValue className="min-w-0 flex-1 justify-between">
                    <span className="min-w-0 truncate text-left">
                      {data ? groupName : t("common.loading")}
                    </span>
                    <CourseGradebookCutStatus
                      state={overview?.cuts.find(
                        (cut) => cut.groupId === data?.groupId,
                      )}
                    />
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {data?.groups.map((group) => (
                    <SelectItem
                      key={group.id}
                      value={`group:${group.id}`}
                      textValue={group.name}
                      className={cutOptionClassName}
                    >
                      <span className="flex w-full min-w-0 items-center justify-between gap-3">
                        <span className="min-w-0 truncate" title={group.name}>
                          {group.name}
                        </span>
                        <CourseGradebookCutStatus
                          state={overview?.cuts.find(
                            (cut) => cut.groupId === group.id,
                          )}
                        />
                      </span>
                    </SelectItem>
                  ))}
                  {data && (data.ungroupedAvailable || !data.groups.length) && (
                    <SelectItem
                      value="ungrouped"
                      className={cutOptionClassName}
                    >
                      <span className="flex w-full min-w-0 items-center justify-between gap-3">
                        <span className="min-w-0 truncate">
                          {data.groups.length
                            ? t("gradebook.ungrouped")
                            : (data.periodName ?? t("gradebook.wholePeriod"))}
                        </span>
                        <CourseGradebookCutStatus
                          state={overview?.cuts.find(
                            (cut) => cut.groupId === null,
                          )}
                        />
                      </span>
                    </SelectItem>
                  )}
                  {showFinalOption && (
                    <SelectItem value="final" className={cutOptionClassName}>
                      {t("gradebook.workflow.courseFinal")}
                    </SelectItem>
                  )}
                </SelectContent>
              </Select>
            )}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm empty:hidden">
              {data?.closed && (
                <span className="text-sm text-muted-foreground">
                  {t("gradebook.teacher.closed")}
                </span>
              )}
              {canCheck &&
                (publicationMessage ||
                  unclassified ||
                  pendingCount > 0 ||
                  otherBlocked) && (
                  <div
                    id="gradebook-publication-readiness"
                    role="status"
                    className="text-sm text-muted-foreground"
                  >
                    {publicationMessage ||
                      [
                        unclassified
                          ? t("gradebook.teacher.unclassified", {
                              count: unclassified,
                            })
                          : "",
                        pendingCount
                          ? t("gradebook.publication.missingGrades", {
                              count: pendingCount,
                            })
                          : "",
                        !pendingCount && !unclassified && otherBlocked
                          ? t("gradebook.publication.otherBlockers")
                          : "",
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                  </div>
                )}
              {draftCount > 0 && (
                <Button
                  type="button"
                  variant="link"
                  className="h-auto min-h-6 cursor-pointer gap-1.5 p-0 font-semibold text-amber-800 has-[>svg]:px-0 dark:text-amber-300 pointer-coarse:min-h-11"
                  onClick={() => {
                    if (canUpdate) openPublication();
                    else if (gradesSaved()) setPublicationMode("preview");
                  }}
                >
                  <PencilLine className="size-3.5" aria-hidden="true" />
                  {t("gradebook.teacher.reviewDrafts", { count: draftCount })}
                  <ArrowRight className="size-3.5" aria-hidden="true" />
                </Button>
              )}
              {overview && (
                <CourseGradebookStatus
                  classId={classId}
                  overview={overview}
                  groups={data?.groups ?? []}
                  students={students ?? []}
                  onReviewGroup={(id) => {
                    if (!gradesSaved()) return;
                    setGroupId(id);
                    setPageIndex(0);
                  }}
                />
              )}
            </div>
          </div>
          <div className="flex max-w-full flex-wrap items-center gap-2 max-sm:w-full max-sm:[&>button]:grow [&>button]:cursor-pointer pointer-coarse:[&>button]:min-h-11">
            {data && (
              <Button
                type="button"
                variant={reviewWeights ? "outline" : "ghost"}
                className="has-[>svg]:px-2"
                onClick={() => {
                  if (gradesSaved()) setWeightsOpen(true);
                }}
              >
                <SlidersHorizontal aria-hidden="true" />
                {t(
                  reviewWeights
                    ? "gradebook.teacher.reviewWeights"
                    : "gradebook.teacher.weights",
                )}
              </Button>
            )}
            {!data?.closed && !data?.finalGradeAvailable && !hasFinalGrade && (
              <Button
                type="button"
                variant="outline"
                className="bg-card"
                disabled={
                  !data ||
                  data.tooManyActivities ||
                  data.activities.length >= MAX_GRADEBOOK_ACTIVITIES
                }
                aria-label={t("gradebook.add")}
                onClick={() => {
                  if (gradesSaved()) setColumnDialog({});
                }}
              >
                <Plus aria-hidden="true" /> {t("gradebook.add")}
              </Button>
            )}
            {data &&
              ((overview?.publishedAt === null && readiness.ready) ||
                (canUpdate && draftCount === 0)) && (
                <Button type="button" onClick={openPublication}>
                  {t(
                    canUpdate
                      ? "gradebook.teacher.review"
                      : publicationActionKey(data.groupId, false),
                  )}
                </Button>
              )}
          </div>
        </div>
      </div>
      {!data || !tableProps ? (
        <Skeleton
          role="status"
          aria-label={t("common.loading")}
          className="h-56 w-full"
        />
      ) : data.tooManyActivities ? (
        <p role="alert" className="text-sm text-destructive">
          {t("gradebook.tooManyActivities", { max: MAX_GRADEBOOK_ACTIVITIES })}
        </p>
      ) : data.finalGradeAvailable && data.groupId && studentIds.length ? (
        <div ref={tableRef}>
          <CourseGradebookFinalEntry
            key={data.groupId}
            classId={classId}
            groupId={data.groupId}
            groupName={groupName}
            students={sortedStudents.map(
              (student): Row => ({
                ...student,
                studentId: student._id,
                scores: {},
                total: {
                  percentage: null,
                  grade: null,
                  provisional: true,
                  reason: "empty",
                },
              }),
            )}
            policy={data.policy}
            table={tableProps}
          />
        </div>
      ) : !studentIds.length || !data.activities.length ? (
        <div
          className="grid justify-items-center gap-3 rounded-xl border bg-card px-5 py-12 text-center"
          role="status"
        >
          {!studentIds.length ? (
            <Users className="size-8 text-primary" aria-hidden="true" />
          ) : (
            <ClipboardList className="size-8 text-primary" aria-hidden="true" />
          )}
          <p className="font-bold">
            {t(
              !studentIds.length
                ? "class.noStudents"
                : "gradebook.noActivities",
            )}
          </p>
          <p className="text-sm text-muted-foreground">
            {t(
              !studentIds.length
                ? "gradebook.teacher.rosterHint"
                : "gradebook.teacher.activitiesHint",
            )}
          </p>
        </div>
      ) : (
        <CourseGradebookTable
          {...tableProps}
          paginate={data.hasNext || data.pageIndex > 0}
          ref={tableRef}
          data={rows}
        />
      )}
      {weightsOpen && data && (
        <CourseGradebookWeights
          classId={classId}
          editable={canManageClass && !data.closed}
          activities={data.activities}
          onClose={() => setWeightsOpen(false)}
        />
      )}
      {review && data && (
        <CourseTaskTeacherReview
          key={`${review.taskId}:${review.studentId}`}
          {...review}
          canGrade
          timeZone={data.timeZone}
          onClose={closeReview}
        />
      )}
      {publicationMode === "preview" && data && (
        <EntityDialog
          open
          title={t("gradebook.teacher.review")}
          showSubmit={false}
          cancelLabel={t("common.close")}
          onOpenChange={(open) => {
            if (!open) setPublicationMode(undefined);
          }}
          onSubmit={(e) => e.preventDefault()}
        >
          <CourseGradebookDrafts
            rows={
              overview?.publishedAt == null
                ? readiness.rows.filter((row) => row.drafts.length > 0)
                : readiness.rows
            }
            students={sortedStudents}
            activities={data.activities}
          />
        </EntityDialog>
      )}
      {publicationMode === "publish" && data && (
        <CourseGradebookPublication
          key={data.groupId ?? "period"}
          classId={classId}
          groupId={data.groupId}
          groupName={groupName}
          rows={readiness.rows}
          students={sortedStudents}
          onClose={() => setPublicationMode(undefined)}
          canPublish={canPublishCut}
          onGroupChange={(id) => {
            setGroupId(id);
            setPageIndex(0);
          }}
        />
      )}
      {columnDialog && data && (
        <CourseGradebookColumnDialog
          classId={classId}
          groupId={data.groupId}
          columnId={columnDialog.columnId}
          onClose={() => setColumnDialog(undefined)}
          onSaved={(selected) => {
            setGroupId(selected);
            setPageIndex(0);
            setColumnDialog(undefined);
          }}
        />
      )}
    </section>
  );
}
