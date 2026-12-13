"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import type {
  CellContext,
  ColumnDef,
  SortingState,
} from "@tanstack/react-table";
import type { FunctionReturnType } from "convex/server";
import { useQuery } from "convex/react";
import { useAuth } from "@clerk/nextjs";
import { toast } from "sonner";
import { hasGradebookGradeDraft } from "@/hooks/use-gradebook-grade-draft";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { Plus, Pencil } from "lucide-react";
import { gradebookEditsSaved } from "./course-gradebook-edits";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { DataTable } from "@/components/table/data-table";
import { createSortableHeader } from "@/components/table/column-helpers";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { COURSE_TAB_CONTENT_CLASS_NAME } from "./course-tab-header";
import { CourseTaskTeacherReview } from "./course-task-detail";
import { MAX_GRADEBOOK_ACTIVITIES } from "@/lib/gradebook";
import { useGradebookCells } from "@/hooks/use-gradebook-cells";
import { useGradebookReadiness } from "@/hooks/use-gradebook-readiness";
import { getErrorMessage, parseConvexError } from "@/lib/error-utils";
import { isPlatformGradingCategory } from "@/lib/grading-weights";
import { CourseGradebookColumnDialog } from "./course-gradebook-column-dialog";
import {
  CourseGradebookStatus,
  CourseGradebookCutStatus,
} from "./course-gradebook-status";
import { CourseGradebookFinal } from "./course-gradebook-final";
import { CourseGradebookPublication } from "./course-gradebook-publication";
import { CourseGradebookGradeEditor } from "./course-gradebook-grade-editor";

const cutOptionClassName =
  "focus:bg-muted focus:text-foreground data-[state=checked]:bg-muted [&>span:last-child]:min-w-0 [&>span:last-child]:flex-1";
const pendingGradeIssues = new Set([
  "pending",
  "quiz_incomplete",
  "submission_changed",
]);

type Student = FunctionReturnType<typeof api.classes.getStudents>[number];
type Report = FunctionReturnType<typeof api.courseGradebook.get>;
type Row = Student & Report["rows"][number];
type Activity = Report["activities"][number];
type ColumnMeta = {
  className?: string;
  actorId?: string | null;
  activity?: Activity;
  policy?: Report["policy"];
  issue?: (studentId: Id<"users">) => string | undefined;
  onReview?: (studentId: Id<"users">) => void;
};

function EmptyValue({ label }: { label: string }) {
  return (
    <span className="text-muted-foreground">
      <span aria-hidden="true">—</span>
      <span className="sr-only">{label}</span>
    </span>
  );
}

function TotalCell({ row, column }: CellContext<Row, unknown>) {
  const t = useTranslations();
  const format = useFormatter();
  const { total } = row.original;
  const percentage = column.id === "total-percentage";
  const value = percentage ? total.percentage : total.grade;
  const meta = column.columnDef.meta as ColumnMeta;
  const policy = meta.policy!;
  if (value === null)
    return (
      <span title={t(`gradebook.totalUnavailable.${total.reason ?? "empty"}`)}>
        <EmptyValue
          label={t(`gradebook.totalUnavailable.${total.reason ?? "empty"}`)}
        />
      </span>
    );
  return (
    <span
      className="inline-flex flex-col font-semibold tabular-nums"
      title={total.provisional ? t("gradebook.provisionalHint") : undefined}
    >
      {percentage
        ? format.number(value / 100, {
            style: "percent",
            maximumFractionDigits: 2,
          })
        : format.number(value, {
            maximumFractionDigits: policy.decimalPlaces,
          })}
      {total.provisional && !percentage && (
        <span className="text-xs font-normal text-muted-foreground">
          {t("gradebook.provisional")}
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
  const issue = meta.issue?.(row.original.studentId);
  if (!score?.assigned)
    return (
      <span className="text-sm text-muted-foreground">
        {t(
          !("manual" in activity) && activity.released === false
            ? "gradebook.notYetAvailable"
            : "gradebook.notAssignedShort",
        )}
      </span>
    );
  if ("manual" in activity)
    return (
      <div title={issue}>
        <CourseGradebookGradeEditor
          key={`${meta.actorId}:${activity.id}:${row.original.studentId}`}
          column={activity}
          score={score}
          studentId={row.original.studentId}
          studentName={row.original.fullName}
        />
      </div>
    );
  return (
    <Button
      type="button"
      variant={score.points === null ? "link" : "ghost"}
      size="sm"
      className="h-auto w-auto cursor-pointer px-2 py-1 tabular-nums pointer-coarse:min-h-11"
      aria-label={t("gradebook.reviewFor", {
        student: row.original.fullName,
        activity: activity.title,
      })}
      title={
        issue ?? (score.needsReview ? t("grading.newSubmission") : undefined)
      }
      onClick={() => meta.onReview?.(row.original.studentId)}
    >
      {score.points === null
        ? t("courseTasks.pending")
        : format.number(score.points, {
            maximumFractionDigits: activity.decimalPlaces,
          })}
    </Button>
  );
}

export function CourseGradebook({ classId }: { classId: Id<"classes"> }) {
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
  const [publicationOpen, setPublicationOpen] = useState(false);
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
      [...(students ?? [])].sort(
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
  const publicationMessage = readiness.error
    ? getErrorMessage(
        parseConvexError(readiness.error) ?? { code: "UNKNOWN_ERROR" },
        t,
      )
    : readiness.loading
      ? t("gradebook.publication.checking")
      : !studentIds.length
        ? t("class.noStudents")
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
  const studentHeader = useMemo(
    () => createSortableHeader(t("navigation.student")),
    [t],
  );
  const columns = useMemo<ColumnDef<Row>[]>(() => {
    if (!data) return [];
    const centered = "min-w-24 text-center whitespace-normal";
    return [
      {
        id: "student",
        accessorFn: (student) => student.fullName,
        header: studentHeader,
        enableHiding: false,
        meta: {
          className:
            "sticky left-0 z-10 min-w-40 bg-card font-medium whitespace-normal [overflow-wrap:anywhere] [thead_&]:bg-primary sm:min-w-48",
        },
      },
      {
        id: "total",
        header: t("gradebook.groupTotal", { group: groupName }),
        meta: { className: centered },
        columns: [
          {
            id: "total-percentage",
            header: t("gradebook.percentage"),
            cell: TotalCell,
            enableSorting: false,
            meta: {
              className: centered,
              policy: data.policy,
            },
          },
          {
            id: "total-grade",
            header: t("gradebook.scaleGrade", {
              max: format.number(data.policy.scaleMax),
            }),
            cell: TotalCell,
            enableSorting: false,
            meta: {
              className: centered,
              policy: data.policy,
            },
          },
        ],
      },
      ...data.activities.map(
        (activity): ColumnDef<Row> => ({
          id: `activity:${activity.id}`,
          header: () => (
            <div className="space-y-1 py-2">
              <div>{activity.title}</div>
              {"manual" in activity && (
                <Button
                  type="button"
                  variant="ghost"
                  aria-label={t("gradebook.manual.editColumn", {
                    name: activity.title,
                  })}
                  onClick={() => {
                    if (gradesSaved())
                      setColumnDialog({ columnId: activity.id });
                  }}
                >
                  <Pencil className="size-4" aria-hidden="true" />
                </Button>
              )}
              <div className="flex flex-wrap items-center justify-center gap-2 text-xs font-normal text-muted/80">
                {activity.dueAt !== undefined && (
                  <time dateTime={new Date(activity.dueAt).toISOString()}>
                    {t("gradebook.dueDate", {
                      date: format.dateTime(activity.dueAt, {
                        dateStyle: "short",
                        timeZone: data.timeZone,
                      }),
                    })}
                  </time>
                )}
                <Badge variant="secondary">
                  {activity.category &&
                  isPlatformGradingCategory(activity.category)
                    ? t(`grading.weights.categories.${activity.category}`)
                    : (activity.categoryName ??
                      t("grading.weights.unclassified"))}
                </Badge>
              </div>
            </div>
          ),
          meta: {
            className:
              "min-w-56 max-w-80 text-center whitespace-normal [overflow-wrap:anywhere]",
          },
          columns: [
            {
              id: `score:${activity.id}`,
              header: () => (
                <span className="tabular-nums">
                  /
                  {format.number(activity.maxPoints, {
                    maximumFractionDigits: 20,
                  })}
                </span>
              ),
              cell: ScoreCell,
              enableSorting: false,
              meta: {
                className: `${centered} p-0`,
                actorId: userId,
                activity,
                issue: (studentId: Id<"users">) => {
                  const issue = readiness.rows
                    .find((row) => row.studentId === studentId)
                    ?.issues.find(
                      (cell) => cell.activityId === activity.id,
                    )?.issue;
                  return issue
                    ? t(`gradebook.publication.issue.${issue}`)
                    : undefined;
                },
                onReview: (studentId: Id<"users">) => {
                  if (!("manual" in activity))
                    setReview({
                      taskId: activity.id,
                      studentId,
                      quiz: activity.quiz,
                    });
                },
              },
            },
          ],
        }),
      ),
    ];
  }, [
    data,
    groupName,
    studentHeader,
    t,
    format,
    readiness.rows,
    gradesSaved,
    userId,
  ]);
  const rows = useMemo(() => {
    const roster = new Map(
      sortedStudents.map((student) => [student._id, student]),
    );
    return (data?.rows ?? []).flatMap((row) => {
      const student = roster.get(row.studentId);
      return student ? [{ ...student, ...row }] : [];
    });
  }, [data, sortedStudents]);
  function closeReview() {
    setReview(undefined);
  }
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
      className={COURSE_TAB_CONTENT_CLASS_NAME}
    >
      <div className="grid gap-2">
        <h2 id="course-gradebook-title" className="sr-only">
          {t("gradebook.teacher.title")}
        </h2>
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-x-3 gap-y-2">
            {data &&
            data.groups.length + Number(data.ungroupedAvailable) <= 1 ? (
              <div className="flex min-w-0 items-center gap-2 text-sm">
                <span className="truncate">{groupName}</span>
                <CourseGradebookCutStatus
                  state={overview?.cuts.find(
                    (cut) => cut.groupId === data.groupId,
                  )}
                />
              </div>
            ) : (
              <Select
                value={data?.groupId ? `group:${data.groupId}` : "ungrouped"}
                disabled={
                  !data ||
                  data.groups.length + Number(data.ungroupedAvailable) <= 1
                }
                onValueChange={(value) => {
                  if (!gradesSaved()) return;
                  setGroupId(
                    value === "ungrouped" ? null : value.slice("group:".length),
                  );
                  setPageIndex(0);
                }}
              >
                <SelectTrigger
                  aria-label={t("gradebook.group")}
                  className="w-full min-w-0 max-w-full sm:w-80 sm:shrink-0"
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
                </SelectContent>
              </Select>
            )}
            {canCheck &&
              (publicationMessage || pendingCount > 0 || otherBlocked) && (
                <div
                  id="gradebook-publication-readiness"
                  role="status"
                  className="text-xs text-muted-foreground"
                >
                  {publicationMessage ||
                    (pendingCount > 0
                      ? t("gradebook.publication.missingGrades", {
                          count: pendingCount,
                        })
                      : t("gradebook.publication.otherBlockers"))}
                </div>
              )}
          </div>
          <div className="flex max-w-full shrink-0 flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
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
            {data &&
              overview &&
              readiness.ready &&
              (overview.publishedAt === null ||
                overview.hasUnpublishedChanges) && (
                <Button
                  type="button"
                  onClick={() => {
                    if (!gradesSaved()) return;
                    if (
                      hasGradebookGradeDraft(
                        userId,
                        new Set(
                          data.activities
                            .filter((activity) => "manual" in activity)
                            .map((activity) => activity.id),
                        ),
                        new Set(studentIds),
                      )
                    ) {
                      toast.warning(t("gradebook.manual.unsavedDrafts"));
                      return;
                    }
                    setPublicationOpen(true);
                  }}
                >
                  {t(
                    overview.publishedAt !== null
                      ? "gradebook.publication.update"
                      : "gradebook.publication.open",
                  )}
                </Button>
              )}
          </div>
        </div>
      </div>
      {overview && (
        <CourseGradebookStatus
          classId={classId}
          overview={overview}
          groups={data?.groups ?? []}
          students={students ?? []}
          onFinal={() => {
            if (gradesSaved()) setFinalOpen(true);
          }}
          onReviewGroup={(id) => {
            if (!gradesSaved()) return;
            setGroupId(id);
            setPageIndex(0);
          }}
        />
      )}
      {!data ? (
        <Skeleton
          role="status"
          aria-label={t("common.loading")}
          className="h-56 w-full"
        />
      ) : data.tooManyActivities ? (
        <p role="alert" className="text-sm text-destructive">
          {t("gradebook.tooManyActivities", { max: MAX_GRADEBOOK_ACTIVITIES })}
        </p>
      ) : (
        <>
          {!data.activities.length && (
            <p className="text-sm text-muted-foreground">
              {t("gradebook.noActivities")}
            </p>
          )}
          <div
            ref={tableRef}
            className="[&_table]:border-separate [&_table]:border-spacing-0 [&_:is(th,td)]:border-r [&_:is(th,td)]:border-b [&_th]:border-[color-mix(in_oklab,var(--primary)_85%,black)] [&_tr>:last-child]:border-r-0 [&_tbody>tr:last-child>td]:border-b-0 [&_thead>tr:nth-child(2)>th]:text-muted/80"
          >
            <DataTable
              data={rows}
              columns={columns}
              emptyMessage={t("class.noStudents")}
              scrollLabel={t("gradebook.teacher.title")}
              server={{
                sorting,
                columnFilters: [],
                onSortingChange: (updater) => {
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
                  if (gradesSaved())
                    setPageIndex(Math.max(0, data.pageIndex - 1));
                },
                onNext: () => {
                  if (gradesSaved()) setPageIndex(data.pageIndex + 1);
                },
              }}
            />
          </div>
        </>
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
      {publicationOpen && data && (
        <CourseGradebookPublication
          key={data.groupId ?? "period"}
          classId={classId}
          groupId={data.groupId}
          groupName={groupName}
          onClose={() => setPublicationOpen(false)}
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
