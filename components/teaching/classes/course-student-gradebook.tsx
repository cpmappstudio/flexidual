"use client";

import { useCallback, useMemo, useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { useQueries, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ClipboardCheck } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  getGradingCategories,
  GRADING_WEIGHT_TOTAL,
  isPlatformGradingCategory,
} from "@/lib/grading-weights";
import { MAX_GRADEBOOK_ACTIVITIES } from "@/lib/gradebook";
import { cn } from "@/lib/utils";
import { CourseGradebookCutStatus } from "./course-gradebook-status";
import { CourseQuizResults } from "./course-quiz-results";
import { StudentSubmissionDetails } from "./course-student-submission";
import { CourseTaskSummary } from "./course-task-summary";
import { COURSE_TAB_CONTENT_CLASS_NAME } from "./course-tab-header";
import {
  CourseGradebookTable,
  EmptyGradeValue,
} from "./course-gradebook-table";

type Grades = FunctionReturnType<
  typeof api.courseGradebookPublications.getMyGrades
>;
type Activity = Grades["activities"][number];

function StudentActivityReview({
  taskId,
  classId,
  timeZone,
  submissionRevision,
}: {
  taskId: Id<"courseTasks">;
  classId: Id<"classes">;
  timeZone: string;
  submissionRevision?: number;
}) {
  const t = useTranslations();
  // A published cut can outlive access to the original activity.
  const requests = useMemo(
    () => ({
      task: { query: api.courseTasks.get, args: { taskId } },
      submission: { query: api.courseTaskSubmissions.get, args: { taskId } },
    }),
    [taskId],
  );
  const { task, submission } = useQueries(requests) as {
    [K in keyof typeof requests]:
      | FunctionReturnType<(typeof requests)[K]["query"]>
      | Error
      | undefined;
  };
  if (
    task instanceof Error ||
    submission instanceof Error ||
    task === null ||
    task?.isDraft ||
    (task && task.classId !== classId)
  )
    return <p role="status">{t("courseTasks.notFound")}</p>;
  if (!task || !submission) return <Skeleton className="h-40 w-full" />;
  if (
    submissionRevision !== undefined &&
    submissionRevision !== submission.submissionRevision
  )
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {t("gradebook.student.earlierSubmission")}
      </p>
    );
  if (task.kind === "quiz")
    return submission.submittedAt === undefined ? (
      <CourseTaskSummary task={task} timeZone={timeZone} />
    ) : (
      <CourseQuizResults task={task} timeZone={timeZone} />
    );
  return (
    <StudentSubmissionDetails submission={submission} timeZone={timeZone} />
  );
}

export function CourseStudentGradebook({
  classId,
  initialGroupId,
}: {
  classId: Id<"classes">;
  initialGroupId?: string;
}) {
  const t = useTranslations();
  const format = useFormatter();
  const [groupId, setGroupId] = useState<string | null | undefined>(
    initialGroupId,
  );
  const [selectedId, setSelectedId] = useState<string>();
  const [finalOpen, setFinalOpen] = useState(false);
  const data = useQuery(api.courseGradebookPublications.getMyGrades, {
    classId,
    groupId,
  });
  const publication = data?.publication;
  const activities = publication?.activities ?? data?.activities ?? [];
  const cells = useMemo(
    () =>
      new Map(
        (publication?.cells ?? data?.cells ?? []).map((cell) => [
          cell.activityId,
          cell,
        ]),
      ),
    [publication?.cells, data?.cells],
  );
  const availableGrades = activities.filter(
    (activity) => cells.get(activity.id)?.points != null,
  ).length;
  const selected = activities.find((activity) => activity.id === selectedId);
  const selectedCell = selected && cells.get(selected.id);
  const groupName =
    data?.groups.find((group) => group.id === data.groupId)?.name ??
    t("gradebook.wholePeriod");
  const wholePeriod =
    data?.groups.length === 0 &&
    !data.final?.cuts.some((cut) => cut.groupId !== null);
  const summary = publication
    ? {
        total: publication.total,
        publishedAt: publication.publishedAt,
        ...publication.context.policy,
      }
    : wholePeriod
      ? data.final
      : null;
  const status = {
    publishedAt: summary?.publishedAt ?? null,
    hasUnpublishedChanges: false,
  };
  const cutWeight = publication?.context.periodGroups?.groups.find(
    (group) => group.id === data?.groupId,
  )?.weightBps;
  const weights = publication
    ? getGradingCategories(publication.context.weights)
    : [];
  const categoryWeight = (activity: Activity) =>
    weights.find((weight) => weight.category === activity.category);
  const categoryName = (activity: Activity) =>
    activity.category && isPlatformGradingCategory(activity.category)
      ? t(`grading.weights.categories.${activity.category}`)
      : (activity.categoryName ?? categoryWeight(activity)?.name ?? "—");
  const percentage = (weightBps: number) =>
    format.number(weightBps / GRADING_WEIGHT_TOTAL, {
      style: "percent",
      maximumFractionDigits: 2,
    });
  const gradeValue = useCallback(
    (activity: Activity) => {
      const cell = cells.get(activity.id);
      return cell?.points == null
        ? null
        : `${format.number(cell.institutionalPoints ?? cell.points, { maximumFractionDigits: activity.grading.decimalPlaces })} / ${format.number(cell.institutionalPoints === undefined ? activity.grading.maxPoints : activity.grading.scaleMax)}`;
    },
    [cells, format],
  );
  const columns = useMemo<ColumnDef<Activity>[]>(
    () => [
      {
        id: "activity",
        header: t("gradebook.student.activity"),
        meta: { className: "px-3 py-1 whitespace-normal break-words" },
        cell: ({ row }) => (
          <Button
            variant="link"
            className="h-auto min-h-6 max-w-full justify-start whitespace-normal p-0 pl-3 text-left font-medium text-foreground pointer-coarse:min-h-11"
            onClick={() => setSelectedId(row.original.id)}
            aria-label={t("gradebook.student.detailsFor", {
              name: row.original.title,
            })}
          >
            {row.original.title}
          </Button>
        ),
      },
      {
        id: "grade",
        header: t("gradebook.student.grade"),
        meta: {
          className: "w-32 px-3 py-1 text-right whitespace-normal tabular-nums",
        },
        cell: ({ row }) => {
          const value = gradeValue(row.original);
          return value === null ? (
            <EmptyGradeValue label={t("gradebook.pendingValue")} />
          ) : (
            <span className="text-base font-semibold">{value}</span>
          );
        },
      },
    ],
    [t, gradeValue],
  );
  const publishedDate = (timestamp: number) =>
    t("gradebook.publication.publishedAt", {
      date: format.dateTime(timestamp, {
        dateStyle: "medium",
        timeZone: data?.timeZone,
      }),
    });
  return (
    <section
      aria-labelledby="course-gradebook-title"
      className={cn(COURSE_TAB_CONTENT_CLASS_NAME, "space-y-3")}
    >
      <h2 id="course-gradebook-title" className="sr-only">
        {t("gradebook.student.title")}
      </h2>
      {!data ? (
        <Skeleton
          role="status"
          aria-label={t("common.loading")}
          className="h-40 w-full"
        />
      ) : (
        <>
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 empty:hidden">
            {data.groups.length > 1 ? (
              <Select
                value={data.groupId ?? ""}
                onValueChange={(id) => {
                  setGroupId(id);
                  setSelectedId(undefined);
                }}
              >
                <SelectTrigger
                  aria-label={t("gradebook.manual.group")}
                  className="w-full min-w-0 sm:w-80"
                >
                  <SelectValue className="min-w-0 flex-1 justify-between">
                    <span className="min-w-0 truncate">{groupName}</span>
                    <CourseGradebookCutStatus state={status} />
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {data.groups.map((group) => (
                    <SelectItem
                      key={group.id}
                      value={group.id}
                      className="focus:bg-muted focus:text-foreground data-[state=checked]:bg-muted"
                    >
                      {group.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : !wholePeriod || !summary ? (
              <div className="flex flex-wrap items-center gap-3">
                <span>{groupName}</span>
                <CourseGradebookCutStatus state={status} />
              </div>
            ) : null}
            {!summary && !data.tooManyActivities && activities.length > 0 && (
              <p role="status" className="text-sm text-muted-foreground">
                {availableGrades === 0
                  ? t("gradebook.student.noGrades")
                  : t("gradebook.student.availableGrades", {
                      count: availableGrades,
                      total: activities.length,
                    })}
              </p>
            )}
            {!wholePeriod && data.final && (
              <Button
                variant="link"
                className="ml-auto h-auto p-0"
                onClick={() => setFinalOpen(true)}
              >
                {t("gradebook.student.final")}:{" "}
                {format.number(data.final.total.grade, {
                  maximumFractionDigits: data.final.decimalPlaces,
                })}{" "}
                / {format.number(data.final.scaleMax)}
              </Button>
            )}
          </div>
          {summary && (
            <div className="flex items-center justify-between gap-3 rounded-lg border bg-card px-3 py-2">
              <div>
                <h3 className="font-semibold">
                  {t(
                    wholePeriod
                      ? "gradebook.student.finalGrade"
                      : "gradebook.student.cutGrade",
                  )}
                </h3>
                <div className="flex flex-col text-xs text-muted-foreground sm:flex-row sm:gap-2">
                  {cutWeight !== undefined && (
                    <span className="sm:border-r sm:pr-2">
                      {t("gradebook.student.periodWeight", {
                        percentage: percentage(cutWeight),
                      })}
                    </span>
                  )}
                  <span>{publishedDate(summary.publishedAt)}</span>
                </div>
              </div>
              <p className="text-2xl font-bold whitespace-nowrap text-primary tabular-nums sm:text-3xl">
                {format.number(summary.total.grade!, {
                  maximumFractionDigits: summary.decimalPlaces,
                })}{" "}
                <span className="text-sm font-normal text-muted-foreground">
                  / {format.number(summary.scaleMax)}
                </span>
              </p>
            </div>
          )}
          {data.tooManyActivities ? (
            <p role="alert">
              {t("gradebook.tooManyActivities", {
                max: MAX_GRADEBOOK_ACTIVITIES,
              })}
            </p>
          ) : activities.length > 0 ? (
            <CourseGradebookTable
              data={activities}
              columns={columns}
              caption={groupName}
              paginate={false}
              scrollLabel={t("gradebook.student.title")}
              className="[&_table]:table-fixed [&_th]:h-auto [&_thead_th]:py-2 [&_thead_th]:font-semibold [&_tbody_th]:bg-primary/10 [&_tbody_th]:px-3 [&_tbody_th]:py-1 [&_tbody_th]:font-semibold [&_tbody_th]:whitespace-normal [&_tbody_th]:break-words"
              rowGroup={{
                key: (activity) =>
                  activity.category ?? activity.categoryName ?? "",
                header: (activity) => {
                  const weight = categoryWeight(activity);
                  return (
                    <>
                      {categoryName(activity)}
                      {weight && (
                        <span className="whitespace-nowrap tabular-nums">
                          {" · "}
                          {percentage(weight.weightBps)}
                        </span>
                      )}
                    </>
                  );
                },
              }}
            />
          ) : (
            <div
              role="status"
              className="flex flex-col items-center gap-3 rounded-lg border border-dashed bg-card px-4 py-10 text-center"
            >
              <ClipboardCheck
                className="size-7 text-primary"
                aria-hidden="true"
              />
              <p className="text-sm font-medium">
                {t("gradebook.student.noActivities")}
              </p>
            </div>
          )}
        </>
      )}
      {selected && (
        <Sheet
          open
          onOpenChange={(open) => {
            if (!open) setSelectedId(undefined);
          }}
        >
          <SheetContent
            className={cn(
              "w-full overflow-y-auto [&>button]:size-9",
              selected.source === "task" ? "sm:max-w-2xl" : "sm:max-w-lg",
            )}
          >
            <SheetHeader className="pr-12">
              <SheetTitle className="break-words [overflow-wrap:anywhere]">
                {selected.title}
              </SheetTitle>
              <SheetDescription>{categoryName(selected)}</SheetDescription>
            </SheetHeader>
            <div className="space-y-5 px-4 pb-4">
              <p className="text-lg font-semibold tabular-nums">
                {gradeValue(selected) ?? t("gradebook.pendingValue")}
              </p>
              {selectedCell?.comment && (
                <div className="space-y-2">
                  <h3 className="font-semibold">{t("gradebook.comment")}</h3>
                  <p className="whitespace-pre-wrap break-words">
                    {selectedCell.comment}
                  </p>
                </div>
              )}
              {selected.source === "task" && data && (
                <StudentActivityReview
                  taskId={selected.id}
                  classId={classId}
                  timeZone={data.timeZone}
                  submissionRevision={selectedCell?.submissionRevision}
                />
              )}
            </div>
          </SheetContent>
        </Sheet>
      )}
      {!wholePeriod && finalOpen && data?.final && (
        <Sheet open onOpenChange={setFinalOpen}>
          <SheetContent className="w-full overflow-y-auto sm:max-w-lg [&>button]:size-9">
            <SheetHeader className="pr-12">
              <SheetTitle>
                {t("gradebook.student.final")}:{" "}
                {format.number(data.final.total.grade, {
                  maximumFractionDigits: data.final.decimalPlaces,
                })}{" "}
                / {format.number(data.final.scaleMax)}
              </SheetTitle>
              <SheetDescription>
                {publishedDate(data.final.publishedAt)}
              </SheetDescription>
            </SheetHeader>
            <Table scrollLabel={t("gradebook.student.final")}>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">
                    {t("gradebook.manual.group")}
                  </TableHead>
                  <TableHead scope="col">
                    {t("gradebook.student.weight")}
                  </TableHead>
                  <TableHead scope="col" className="text-right">
                    {t("gradebook.student.grade")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.final.cuts.map((cut) => (
                  <TableRow key={cut.groupId ?? "period"}>
                    <TableCell className="whitespace-normal">
                      {cut.name}
                    </TableCell>
                    <TableCell>{percentage(cut.weightBps)}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {format.number(cut.grade, {
                        maximumFractionDigits: 2,
                      })}{" "}
                      / {format.number(cut.scaleMax)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </SheetContent>
        </Sheet>
      )}
    </section>
  );
}
