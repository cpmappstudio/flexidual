"use client";

import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { useQueries, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ChevronRight, ClipboardCheck } from "lucide-react";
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
import {
  availableCategoryWeight,
  MAX_GRADEBOOK_ACTIVITIES,
} from "@/lib/gradebook";
import { cn } from "@/lib/utils";
import { CourseQuizResults } from "./course-quiz-results";
import { StudentSubmissionDetails } from "./course-student-submission";
import { CourseTaskSummary } from "./course-task-summary";
import { COURSE_TAB_CONTENT_CLASS_NAME } from "./course-tab-header";
import {
  CourseGradebookTable,
  EmptyGradeValue,
} from "./course-gradebook-table";

export const gradebookContrast =
  "[--muted-foreground:color-mix(in_oklab,var(--foreground)_82%,var(--card))]";

type Grades = FunctionReturnType<
  typeof api.courseGradebookPublications.getMyGrades
>;
type Activity = Grades["activities"][number];

function StudentActivityReview({
  taskId,
  classId,
  timeZone,
  submissionRevision,
  graded,
  children,
}: {
  taskId: Id<"courseTasks">;
  classId: Id<"classes">;
  timeZone: string;
  submissionRevision?: number;
  graded: boolean;
  children: ReactNode;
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
    return (
      <>
        {children}
        <p role="status">{t("courseTasks.notFound")}</p>
      </>
    );
  if (!task || !submission)
    return (
      <>
        {children}
        <Skeleton className="h-40 w-full" />
      </>
    );
  if (
    submissionRevision !== undefined &&
    submissionRevision !== submission.submissionRevision
  )
    return (
      <>
        <p role="status" className="text-sm font-medium">
          {t("gradebook.student.earlierSubmission")}
        </p>
        {children}
      </>
    );
  const submitted = submission.submittedAt !== undefined;
  const quiz = task.kind === "quiz";
  if (quiz && !submitted)
    return (
      <>
        {children}
        <p className="font-semibold">
          {t(
            task.quiz?.closedAt !== undefined
              ? "gradebook.student.quizClosed"
              : "gradebook.student.quizMissing",
          )}
        </p>
        <CourseTaskSummary task={task} timeZone={timeZone} />
      </>
    );
  return (
    <>
      {children}
      {!graded && submitted && (
        <p className="font-semibold">
          {t(
            quiz
              ? "gradebook.student.quizSubmitted"
              : "gradebook.student.submitted",
          )}
        </p>
      )}
      {quiz ? (
        <CourseQuizResults task={task} timeZone={timeZone} />
      ) : (
        <StudentSubmissionDetails submission={submission} timeZone={timeZone} />
      )}
    </>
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
  const trigger = useRef<HTMLButtonElement>(null);
  const restoreFocus = (event: Event) => {
    event.preventDefault();
    trigger.current?.focus();
  };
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
  const group = data?.groups.find((group) => group.id === data.groupId);
  const groupName = group?.name ?? t("class.academicPeriod");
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
  const final = wholePeriod ? summary : data?.final;
  const cutWeight =
    publication?.context.periodGroups?.groups.find(
      (group) => group.id === data?.groupId,
    )?.weightBps ?? group?.weightBps;
  const weights = publication
    ? getGradingCategories(publication.context.weights)
    : [];
  const assignedWeight = availableCategoryWeight(
    weights,
    activities.map((activity) => activity.category),
  );
  const categoryWeight = (activity: Activity) =>
    weights.find((weight) => weight.category === activity.category);
  const categoryShare = (activity: Activity) => {
    const weight = categoryWeight(activity);
    if (weight && assignedWeight > 0) return weight.weightBps / assignedWeight;
    if (
      weight?.weightBps === 0 ||
      (activity.category &&
        data?.zeroWeightCategories?.includes(activity.category))
    )
      return 0;
  };
  const categoryName = (activity: Activity) =>
    activity.category && isPlatformGradingCategory(activity.category)
      ? t(`grading.weights.categories.${activity.category}`)
      : (activity.categoryName ?? categoryWeight(activity)?.name);
  const percentage = (share: number) =>
    format.number(share, {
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
  const canReview = useCallback(
    (activity: Activity) =>
      activity.source === "task" || !!cells.get(activity.id)?.comment?.trim(),
    [cells],
  );
  const columns = useMemo<ColumnDef<Activity>[]>(
    () => [
      {
        id: "activity",
        header: t("gradebook.student.activity"),
        meta: {
          className: "px-3 py-2 whitespace-normal [overflow-wrap:anywhere]",
        },
        cell: ({ row: { original: activity } }) =>
          canReview(activity) ? (
            <Button
              variant="link"
              className="h-auto max-w-full cursor-pointer justify-start whitespace-normal p-0 text-left font-medium text-foreground after:absolute after:inset-0 focus-visible:ring-0 focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-primary"
              onClick={(event) => {
                trigger.current = event.currentTarget;
                setSelectedId(activity.id);
              }}
              aria-haspopup="dialog"
              aria-label={t("gradebook.student.detailsFor", {
                name: activity.title,
              })}
            >
              {activity.title}
            </Button>
          ) : (
            activity.title
          ),
      },
      {
        id: "grade",
        header: () => (
          <span className="pr-6">{t("gradebook.student.grade")}</span>
        ),
        meta: {
          className:
            "w-28 px-3 py-2 text-right whitespace-normal tabular-nums sm:w-36",
        },
        cell: ({ row: { original: activity } }) => {
          const value = gradeValue(activity);
          return (
            <div className="flex min-h-7 items-center justify-end gap-2">
              {value === null ? (
                <EmptyGradeValue label={t("gradebook.student.missingGrade")} />
              ) : (
                <span className="text-base font-bold">{value}</span>
              )}
              <ChevronRight
                aria-hidden="true"
                className={cn(
                  "size-4 shrink-0 text-muted-foreground",
                  !canReview(activity) && "invisible",
                )}
              />
            </div>
          );
        },
      },
    ],
    [t, gradeValue, canReview],
  );
  const publishedDate = (timestamp: number) =>
    t("gradebook.student.publishedAt", {
      date: format.dateTime(timestamp, {
        dateStyle: "medium",
        timeZone: data?.timeZone,
      }),
    });
  const selectedGrade = selected && gradeValue(selected);
  const gradeCount =
    availableGrades === activities.length
      ? t("gradebook.student.publishedGrades", { count: availableGrades })
      : t("gradebook.student.availableGrades", {
          count: availableGrades,
          total: activities.length,
        });
  const unpublished = wholePeriod
    ? t("gradebook.student.unpublishedFinal")
    : t("gradebook.student.unpublishedCut", { group: groupName });
  const sheetProps = {
    closeLabel: t("common.close"),
    onCloseAutoFocus: restoreFocus,
    className: cn(
      gradebookContrast,
      "w-full gap-0 overflow-y-auto [&>button]:grid [&>button]:size-11 [&>button]:cursor-pointer [&>button]:place-items-center",
      selected?.source === "task" ? "sm:max-w-2xl" : "sm:max-w-lg",
    ),
  };
  const feedback = (
    <>
      {selectedGrade && (
        <p className="text-xl font-bold tabular-nums">{selectedGrade}</p>
      )}
      {selectedCell?.comment && (
        <div className="space-y-1">
          <h3 className="font-semibold">{t("gradebook.comment")}</h3>
          <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">
            {selectedCell.comment}
          </p>
        </div>
      )}
    </>
  );
  return (
    <section
      aria-labelledby="course-gradebook-title"
      className={cn(
        COURSE_TAB_CONTENT_CLASS_NAME,
        gradebookContrast,
        "space-y-3",
      )}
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
          {final && (
            <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 rounded-lg border bg-card px-3 py-2 sm:flex">
              <div className="row-span-2 min-w-0 flex-1 [overflow-wrap:anywhere]">
                <h3 className="font-bold">
                  {t(
                    wholePeriod
                      ? "gradebook.student.finalGrade"
                      : "gradebook.workflow.courseFinal",
                  )}
                </h3>
                <p className="text-sm text-muted-foreground">
                  {publishedDate(final.publishedAt)}
                </p>
              </div>
              <p className="text-right text-2xl font-bold whitespace-nowrap text-primary tabular-nums sm:text-3xl">
                {format.number(final.total.grade!, {
                  maximumFractionDigits: final.decimalPlaces,
                })}{" "}
                <span className="text-sm font-normal text-muted-foreground">
                  / {format.number(final.scaleMax)}
                </span>
              </p>
              {!wholePeriod && (
                <Button
                  variant="link"
                  className="min-h-10 cursor-pointer justify-end gap-1 px-0 font-semibold text-[color-mix(in_oklab,var(--primary)_85%,black)] has-[>svg]:px-0 pointer-coarse:min-h-11"
                  aria-haspopup="dialog"
                  onClick={(event) => {
                    trigger.current = event.currentTarget;
                    setFinalOpen(true);
                  }}
                >
                  {t("gradebook.student.calculation")}
                  <ChevronRight aria-hidden="true" />
                </Button>
              )}
            </div>
          )}
          {(!wholePeriod || (!summary && activities.length > 0)) && (
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
              {data.groups.length > 1 ? (
                <Select value={data.groupId ?? ""} onValueChange={setGroupId}>
                  <SelectTrigger
                    aria-label={t("gradebook.student.period")}
                    className="w-full min-w-0 cursor-pointer border-primary/80 bg-card font-semibold hover:border-primary sm:w-52 pointer-coarse:min-h-11 [&_svg]:opacity-100"
                  >
                    <SelectValue>
                      <span className="truncate" title={groupName}>
                        {groupName}
                      </span>
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {data.groups.map((group) => (
                      <SelectItem
                        key={group.id}
                        value={group.id}
                        className="cursor-pointer focus:bg-muted focus:text-foreground data-[state=checked]:bg-muted"
                      >
                        {group.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <h3 className="font-bold [overflow-wrap:anywhere]">
                  {groupName}
                </h3>
              )}
              {summary ? (
                <>
                  <div className="min-w-0 flex-1 text-sm">
                    <h3 className="sr-only">
                      {t("gradebook.student.cutGrade", { group: groupName })}
                    </h3>
                    <p className="flex flex-col text-muted-foreground">
                      {cutWeight !== undefined && (
                        <span className="font-semibold text-foreground">
                          {t("gradebook.student.periodWeight", {
                            percentage: percentage(
                              cutWeight / GRADING_WEIGHT_TOTAL,
                            ),
                          })}
                        </span>
                      )}
                      <span>{publishedDate(summary.publishedAt)}</span>
                    </p>
                  </div>
                  <p className="ml-auto pr-3 text-lg font-bold whitespace-nowrap tabular-nums">
                    {format.number(summary.total.grade!, {
                      maximumFractionDigits: summary.decimalPlaces,
                    })}{" "}
                    <span className="text-sm font-normal text-muted-foreground">
                      / {format.number(summary.scaleMax)}
                    </span>
                  </p>
                </>
              ) : (
                !data.tooManyActivities &&
                activities.length > 0 && (
                  <p
                    role="status"
                    className="text-sm text-muted-foreground [overflow-wrap:anywhere]"
                  >
                    {availableGrades === 0
                      ? t("gradebook.student.noGrades")
                      : `${gradeCount} · ${unpublished}`}
                  </p>
                )
              )}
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
              className="[&_tbody_tr]:relative [&_tbody_tr:has(button):hover]:bg-primary/5 [&_thead]:bg-[color-mix(in_oklab,var(--primary)_92%,black)] [&_table]:table-fixed [&_th]:h-auto [&_thead_th]:py-2 [&_thead_th]:font-bold [&_thead_th]:text-white [&_tbody_th]:bg-primary/5 [&_tbody_th]:px-3 [&_tbody_th]:py-1 [&_tbody_th]:font-semibold [&_tbody_th]:whitespace-normal [&_tbody_th]:break-words"
              rowGroup={
                activities.some(categoryName)
                  ? {
                      key: (activity) =>
                        activity.category ?? activity.categoryName ?? "",
                      header: (activity) => {
                        const share = categoryShare(activity);
                        const name =
                          categoryName(activity) ??
                          t("gradebook.student.otherActivities");
                        return share === undefined
                          ? name
                          : `${name} · ${percentage(share)}`;
                      },
                    }
                  : undefined
              }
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
          {availableGrades < activities.length && (
            <p className="text-sm text-muted-foreground">
              <span aria-hidden="true">— </span>
              {t("gradebook.student.missingGrade")}
            </p>
          )}
        </>
      )}
      {selected && data && (
        <Sheet
          open
          onOpenChange={(open) => {
            if (!open) setSelectedId(undefined);
          }}
        >
          <SheetContent {...sheetProps}>
            <SheetHeader className="pr-16">
              <SheetTitle className="text-lg [overflow-wrap:anywhere]">
                {selected.title}
              </SheetTitle>
              <SheetDescription
                className={cn(
                  "[overflow-wrap:anywhere]",
                  !categoryName(selected) && "sr-only",
                )}
              >
                {categoryName(selected) ?? t("gradebook.student.title")}
                {categoryShare(selected) === 0 && (
                  <> · {t("gradebook.student.excluded")}</>
                )}
              </SheetDescription>
            </SheetHeader>
            <div className="space-y-3 px-4 pb-4">
              {selected.source === "task" ? (
                <StudentActivityReview
                  taskId={selected.id}
                  classId={classId}
                  timeZone={data.timeZone}
                  submissionRevision={selectedCell?.submissionRevision}
                  graded={selectedGrade != null}
                >
                  {feedback}
                </StudentActivityReview>
              ) : (
                feedback
              )}
            </div>
          </SheetContent>
        </Sheet>
      )}
      {!wholePeriod && finalOpen && data?.final && (
        <Sheet open onOpenChange={setFinalOpen}>
          <SheetContent {...sheetProps}>
            <SheetHeader className="pr-16">
              <SheetTitle>
                {t("gradebook.workflow.courseFinal")}:{" "}
                {format.number(data.final.total.grade, {
                  maximumFractionDigits: data.final.decimalPlaces,
                })}{" "}
                / {format.number(data.final.scaleMax)}
              </SheetTitle>
              <SheetDescription>
                {publishedDate(data.final.publishedAt)}
              </SheetDescription>
            </SheetHeader>
            <Table scrollLabel={t("gradebook.workflow.courseFinal")}>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">
                    {t("gradebook.student.period")}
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
                    <TableCell className="whitespace-normal [overflow-wrap:anywhere]">
                      {cut.name}
                    </TableCell>
                    <TableCell>
                      {percentage(cut.weightBps / GRADING_WEIGHT_TOTAL)}
                    </TableCell>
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
