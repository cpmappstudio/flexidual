"use client";

import { useMemo, useState } from "react";
import type {
  CellContext,
  ColumnDef,
  SortingState,
} from "@tanstack/react-table";
import type { FunctionReturnType } from "convex/server";
import { useQuery } from "convex/react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { MessageSquare, Plus, Pencil } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { DataTable } from "@/components/table/data-table";
import { createSortableHeader } from "@/components/table/column-helpers";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  COURSE_TAB_CONTENT_CLASS_NAME,
  CourseTabHeader,
} from "./course-tab-header";
import { CourseTaskTeacherReview } from "./course-task-detail";
import { MAX_GRADEBOOK_ACTIVITIES } from "@/lib/gradebook";
import { isPlatformGradingCategory } from "@/lib/grading-weights";
import { CourseGradebookColumnDialog } from "./course-gradebook-column-dialog";
import { CourseGradebookStatus } from "./course-gradebook-status";
import { CourseGradebookFinal } from "./course-gradebook-final";
import { CourseGradebookPublication } from "./course-gradebook-publication";
import {
  CourseGradebookGradeDialog,
  type ManualGradebookColumn,
  type GradebookScore,
} from "./course-gradebook-grade-dialog";

type Student = FunctionReturnType<typeof api.classes.getStudents>[number];
type Report = FunctionReturnType<typeof api.courseGradebook.get>;
type Row = Student & Report["rows"][number];
type Activity = Report["activities"][number];
type ColumnMeta = {
  className?: string;
  activity?: Activity;
  policy?: Report["policy"];
  manualPreview?: boolean;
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
      title={
        total.provisional
          ? t(
              meta.manualPreview
                ? "gradebook.manual.provisionalHint"
                : "gradebook.provisionalHint",
            )
          : undefined
      }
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
  if (!score?.assigned)
    return (
      <span className="text-sm text-muted-foreground">
        {t("gradebook.notAssignedShort")}
      </span>
    );
  return (
    <Button
      type="button"
      variant="ghost"
      className="h-auto min-h-11 w-full cursor-pointer rounded-none px-2 py-2 tabular-nums focus-visible:ring-inset"
      aria-label={t("gradebook.reviewFor", {
        student: row.original.fullName,
        activity: activity.title,
      })}
      title={score.needsReview ? t("grading.newSubmission") : undefined}
      onClick={() => meta.onReview?.(row.original.studentId)}
    >
      {score.points === null ? (
        <span className="text-sm text-muted-foreground">
          {t("gradebook.manual.pending")}
        </span>
      ) : (
        format.number(score.points, {
          maximumFractionDigits: activity.decimalPlaces,
        })
      )}
    </Button>
  );
}

function CommentCell({ row, column }: CellContext<Row, unknown>) {
  const t = useTranslations();
  const activity = (column.columnDef.meta as ColumnMeta).activity!;
  const comment = row.original.scores[activity.id]?.comment;
  if (!comment)
    return (
      <EmptyValue
        label={t(
          "manual" in activity
            ? "gradebook.manual.noComment"
            : "gradebook.noComment",
        )}
      />
    );
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="size-9 pointer-coarse:size-11"
          aria-label={t("gradebook.commentFor", {
            student: row.original.fullName,
            activity: activity.title,
          })}
        >
          <MessageSquare className="size-4" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="max-h-64 overflow-y-auto whitespace-pre-wrap break-words text-sm">
        {comment}
      </PopoverContent>
    </Popover>
  );
}

export function CourseGradebook({ classId }: { classId: Id<"classes"> }) {
  const t = useTranslations();
  const format = useFormatter();
  const locale = useLocale();
  const [openedAt] = useState(() => Date.now());
  const [groupId, setGroupId] = useState<string | null>();
  const [pageIndex, setPageIndex] = useState(0);
  const [publicationOpen, setPublicationOpen] = useState(false);
  const [finalOpen, setFinalOpen] = useState(false);
  const [resumePublication, setResumePublication] = useState(false);
  const [review, setReview] = useState<{
    taskId: Id<"courseTasks">;
    studentId: Id<"users">;
    quiz: boolean;
  }>();
  const [columnDialog, setColumnDialog] = useState<{
    columnId?: Id<"courseGradebookColumns">;
  }>();
  const [manualReview, setManualReview] = useState<{
    column: ManualGradebookColumn;
    studentId: Id<"users">;
    score: GradebookScore;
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
  const data = useQuery(
    api.courseGradebook.get,
    students === undefined
      ? "skip"
      : {
          classId,
          groupId,
          studentIds: sortedStudents.map((student) => student._id),
          pageIndex,
          now: openedAt,
        },
  );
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
              manualPreview: data.manualPreview,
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
              manualPreview: data.manualPreview,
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
                  onClick={() => setColumnDialog({ columnId: activity.id })}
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
                activity,
                onReview: (studentId: Id<"users">) => {
                  if ("manual" in activity) {
                    const score = data.rows.find(
                      (row) => row.studentId === studentId,
                    )?.scores[activity.id];
                    if (score)
                      setManualReview({ column: activity, studentId, score });
                  } else
                    setReview({
                      taskId: activity.id,
                      studentId,
                      quiz: activity.quiz,
                    });
                },
              },
            },
            {
              id: `comment:${activity.id}`,
              header: t("gradebook.comment"),
              cell: CommentCell,
              enableSorting: false,
              meta: { className: "min-w-20 text-center", activity },
            },
          ],
        }),
      ),
    ];
  }, [data, groupName, studentHeader, t, format]);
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
    setManualReview(undefined);
    if (resumePublication) {
      setResumePublication(false);
      setPublicationOpen(true);
    }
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
      <CourseTabHeader
        headingId="course-gradebook-title"
        title={t("gradebook.teacher.title")}
      >
        <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
          {data && data.groups.length + Number(data.ungroupedAvailable) <= 1 ? (
            <span className="text-sm text-muted-foreground">{groupName}</span>
          ) : (
            <Select
              value={data?.groupId ? `group:${data.groupId}` : "ungrouped"}
              disabled={
                !data ||
                data.groups.length + Number(data.ungroupedAvailable) <= 1
              }
              onValueChange={(value) => {
                setGroupId(
                  value === "ungrouped" ? null : value.slice("group:".length),
                );
                setPageIndex(0);
              }}
            >
              <SelectTrigger
                aria-label={t("gradebook.group")}
                className="w-full min-w-0 sm:w-56"
              >
                <SelectValue>
                  <span className="truncate">
                    {data ? groupName : t("common.loading")}
                  </span>
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {data?.groups.map((group) => (
                  <SelectItem key={group.id} value={`group:${group.id}`}>
                    {group.name}
                  </SelectItem>
                ))}
                {data && (data.ungroupedAvailable || !data.groups.length) && (
                  <SelectItem value="ungrouped">
                    {data.groups.length
                      ? t("gradebook.ungrouped")
                      : (data.periodName ?? t("gradebook.wholePeriod"))}
                  </SelectItem>
                )}
              </SelectContent>
            </Select>
          )}
          <Button
            type="button"
            disabled={
              !data ||
              data.tooManyActivities ||
              data.activities.length >= MAX_GRADEBOOK_ACTIVITIES
            }
            aria-label={t("gradebook.add")}
            onClick={() => setColumnDialog({})}
          >
            <Plus aria-hidden="true" /> {t("gradebook.add")}
          </Button>
          {data &&
            data.activities.length > 0 &&
            (!data.groups.length || data.groupId) && (
              <Button
                type="button"
                variant="outline"
                disabled={data.tooManyActivities}
                onClick={() => setPublicationOpen(true)}
              >
                {t(
                  overview?.publishedAt
                    ? "gradebook.publication.reviewChanges"
                    : "gradebook.publication.open",
                )}
              </Button>
            )}
        </div>
      </CourseTabHeader>
      {overview && (
        <CourseGradebookStatus
          classId={classId}
          overview={overview}
          groups={data?.groups ?? []}
          students={students ?? []}
          onFinal={() => setFinalOpen(true)}
          onReviewGroup={(id) => {
            setGroupId(id);
            setPageIndex(0);
            setPublicationOpen(true);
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
          <div className="[&_table]:border-separate [&_table]:border-spacing-0 [&_:is(th,td)]:border-r [&_:is(th,td)]:border-b [&_th]:border-[color-mix(in_oklab,var(--primary)_85%,black)] [&_tr>:last-child]:border-r-0 [&_tbody>tr:last-child>td]:border-b-0 [&_thead>tr:nth-child(2)>th]:text-muted/80">
            <DataTable
              data={rows}
              columns={columns}
              emptyMessage={t("class.noStudents")}
              scrollLabel={t("gradebook.teacher.title")}
              server={{
                sorting,
                columnFilters: [],
                onSortingChange: (updater) => {
                  setSorting((current) =>
                    typeof updater === "function" ? updater(current) : updater,
                  );
                  setPageIndex(0);
                },
                onColumnFiltersChange: () => undefined,
                pageIndex: data.pageIndex,
                hasNext: data.hasNext,
                isLoading: false,
                onPrevious: () => setPageIndex(Math.max(0, data.pageIndex - 1)),
                onNext: () => setPageIndex(data.pageIndex + 1),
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
          onReview={({ activity, cell, studentId }) => {
            if (activity.source === "manual") {
              const column = data.activities.find(
                (a): a is ManualGradebookColumn =>
                  "manual" in a && a.id === activity.id,
              );
              if (!column) return false;
              setManualReview({
                column,
                studentId,
                score: {
                  points: cell.points,
                  comment: cell.comment,
                  assigned: cell.assigned,
                  version: cell.version,
                  hasDraft: false,
                  needsReview: false,
                },
              });
            } else
              setReview({
                taskId: activity.id,
                studentId,
                quiz: activity.quiz,
              });
            setResumePublication(true);
            setPublicationOpen(false);
            return true;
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
      {manualReview && (
        <CourseGradebookGradeDialog
          key={`${manualReview.column.id}:${manualReview.studentId}`}
          column={
            data?.activities.find(
              (activity): activity is ManualGradebookColumn =>
                "manual" in activity && activity.id === manualReview.column.id,
            ) ?? manualReview.column
          }
          score={
            data?.rows.find((row) => row.studentId === manualReview.studentId)
              ?.scores[manualReview.column.id] ?? manualReview.score
          }
          studentId={manualReview.studentId}
          studentName={
            students?.find((student) => student._id === manualReview.studentId)
              ?.fullName ?? ""
          }
          onClose={closeReview}
        />
      )}
    </section>
  );
}
