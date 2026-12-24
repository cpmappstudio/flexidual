"use client";

import { useState } from "react";
import Image from "next/image";
import type { FunctionReturnType } from "convex/server";
import { FileQuestion, FileText } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { StudentTaskHistory } from "@/components/dashboards/student-task-history";
import { CurriculumIcon } from "@/components/teaching/curriculums/curriculum-icon";
import { Button } from "@/components/ui/button";
import type { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Link } from "@/i18n/navigation";
import { cn } from "@/lib/utils";
import { homeLink, homeRow, HomeSection } from "./home-section";
import type { HomeCourse, HomeTasks } from "./student-day";
import { capitalize, useDayLabels } from "./use-day-labels";

export function ActivitiesTab({
  tasks,
  reviewed,
  courses,
  now,
  orgSlug,
  staff,
}: {
  tasks: HomeTasks;
  reviewed: FunctionReturnType<typeof api.courseTasks.listMyReviewed>;
  courses: HomeCourse[];
  now: number;
  orgSlug: string;
  staff?: {
    studentId: string;
    studentName: string;
    toGrade: FunctionReturnType<typeof api.courseTasks.listStudentToGrade>;
    isTeacher: boolean;
  };
}) {
  const t = useTranslations("studentHome");
  const staffT = useTranslations("studentHome.staff");
  const taskT = useTranslations("courseTasks");
  const format = useFormatter();
  const labels = useDayLabels(now);
  const [historyOpen, setHistoryOpen] = useState(false);
  const courseById = new Map(courses.map((course) => [course.classId, course]));
  const courseName = (classId: Id<"classes">) =>
    courseById.get(classId)?.className;
  const taskHref = (task: { classId: string; taskId: string }) =>
    `/${orgSlug}/classes/${task.classId}?task=${task.taskId}`;
  // For the staff, work already handed in opens on this student's submission.
  const submissionHref = (task: { classId: string; taskId: string }) =>
    staff ? `${taskHref(task)}&student=${staff.studentId}` : taskHref(task);

  const dueLabel = ({ dueAt, timeZone }: HomeTasks["pending"][number]) => {
    if (dueAt === undefined) return taskT("noDeadline");
    const nearby = labels.nearby(dueAt, timeZone);
    if (dueAt <= now)
      return nearby
        ? t("wasDue", { day: nearby })
        : t("wasDueOn", { date: labels.monthDay(dueAt, timeZone) });
    return labels.daysAway(dueAt, timeZone) === 0
      ? t("todayUntil", { time: labels.time(dueAt, timeZone) })
      : capitalize(labels.day(dueAt, timeZone));
  };
  const isOverdue = (task: HomeTasks["pending"][number]) =>
    task.dueAt !== undefined && task.dueAt <= now;
  const pendingRow = (task: HomeTasks["pending"][number]) => {
    const late = isOverdue(task);
    const kind = !task.quiz
      ? t("task")
      : task.quizEndsAt !== undefined && task.quizEndsAt > now
        ? t("quizInProgress")
        : !task.individualAccess
          ? t("quiz")
          : staff
            ? staffT("quizForStudent", { name: staff.studentName })
            : t("quizForYou");
    return {
      task,
      href: taskHref(task),
      detail: kind,
      end: dueLabel(task),
      endClassName: cn(
        late && "text-destructive",
        (late ||
          (task.dueAt !== undefined &&
            labels.daysAway(task.dueAt, task.timeZone) === 0)) &&
          "font-bold",
      ),
    };
  };
  const toGrade = {
    title: staffT("toGrade"),
    late: false,
    rows: (staff?.toGrade ?? []).map((task) => {
      const nearby = labels.nearby(task.submittedAt, task.timeZone);
      const submitted = nearby
        ? staffT("submitted", { day: nearby })
        : staffT("submittedOn", {
            date: labels.monthDay(task.submittedAt, task.timeZone),
          });
      const kind = t(task.quiz ? "quiz" : "task");
      return {
        task,
        href: submissionHref(task),
        detail: staff?.isTeacher ? `${kind} · ${submitted}` : kind,
        end: staff?.isTeacher ? staffT("gradeWork") : submitted,
        endClassName: staff?.isTeacher ? homeLink : undefined,
      };
    }),
  };
  const overdue = {
    title: t("overdue"),
    late: true,
    rows: tasks.pending.filter(isOverdue).map(pendingRow),
  };
  const toDo = {
    title: t("toDo"),
    late: false,
    rows: tasks.pending.filter((task) => !isOverdue(task)).map(pendingRow),
  };
  // Grading is the teacher's own work, so it goes first for them.
  const groups = staff?.isTeacher
    ? [toGrade, overdue, toDo]
    : [overdue, toDo, toGrade];

  const hasReviews = reviewed.length > 0 || tasks.missed.length > 0;

  const reviewedList = reviewed.length > 0 && (
    <HomeSection key="reviewed" title={t("reviewed")}>
      {reviewed.map((task) => (
        <li key={task.taskId}>
          <Link
            href={submissionHref(task)}
            className={cn(homeRow, "group block py-3 text-sm")}
          >
            <span className="flex items-baseline justify-between gap-3">
              <span
                title={task.title}
                className="line-clamp-2 min-w-0 font-bold [overflow-wrap:anywhere]"
              >
                {task.title}
              </span>
              {task.grade && (
                <span className="shrink-0 tabular-nums">
                  <span className="text-base font-bold">
                    {format.number(task.grade.points, {
                      maximumFractionDigits: 2,
                    })}
                  </span>
                  <span className="text-muted-foreground">
                    /{format.number(task.grade.max)}
                  </span>
                </span>
              )}
            </span>
            <span className="block text-muted-foreground [overflow-wrap:anywhere]">
              {courseName(task.classId)} ·{" "}
              {capitalize(
                labels.nearby(task.reviewedAt, task.timeZone) ??
                  labels.monthDay(task.reviewedAt, task.timeZone, "short"),
              )}
            </span>
            {task.comment && (
              <span className="mt-1 line-clamp-3 [overflow-wrap:anywhere]">
                {t("comment", { comment: task.comment })}
              </span>
            )}
            {task.correctedFile && (
              <span
                className={cn(
                  homeLink,
                  "mt-1 block underline-offset-4 group-hover:underline",
                )}
              >
                {t("correctedPdf")}
              </span>
            )}
          </Link>
        </li>
      ))}
    </HomeSection>
  );
  const missedList = tasks.missed.length > 0 && (
    <HomeSection key="missed" title={t("missed")}>
      {tasks.missed.map((task) => {
        const nearby = labels.nearby(task.closedAt, task.timeZone);
        return (
          <li key={task.taskId}>
            <Link
              href={taskHref(task)}
              className={cn(homeRow, "block py-3 text-sm")}
            >
              <span
                title={task.title}
                className="line-clamp-2 font-bold [overflow-wrap:anywhere]"
              >
                {task.title}
              </span>
              <span className="block text-muted-foreground [overflow-wrap:anywhere]">
                {courseName(task.classId)} ·{" "}
                {nearby
                  ? t("closed", { day: nearby })
                  : t("closedOn", {
                      date: labels.monthDay(
                        task.closedAt,
                        task.timeZone,
                        "short",
                      ),
                    })}
              </span>
            </Link>
          </li>
        );
      })}
    </HomeSection>
  );

  return (
    <div
      className={cn(
        "grid items-start gap-9",
        hasReviews && "@3xl:grid-cols-[minmax(0,1fr)_19rem] @3xl:gap-10",
      )}
    >
      <div className="grid min-w-0 gap-2">
        {groups.every(({ rows }) => rows.length === 0) ? (
          <div className="flex items-center gap-4 sm:gap-8">
            <Image
              src="/astronaut/clap.png"
              alt=""
              width={128}
              height={128}
              className="h-28 w-auto object-contain sm:h-32"
            />
            <div>
              <h2 className="text-xl font-bold sm:text-2xl">
                {staff ? staffT("studentUpToDate") : t("upToDate")}
              </h2>
              <p className="text-muted-foreground">
                {staff
                  ? staffT(
                      staff.isTeacher ? "nothingToGrade" : "nothingToSubmit",
                    )
                  : t("nothingToDo")}
              </p>
            </div>
          </div>
        ) : (
          <div className="divide-y overflow-hidden rounded-md border bg-card">
            {groups.map(
              ({ title, rows, late }) =>
                rows.length > 0 && (
                  <section key={title}>
                    <h2
                      className={cn(
                        "border-b bg-primary/5 px-3 py-2 font-bold sm:px-4",
                        late && "bg-destructive/5 text-destructive",
                      )}
                    >
                      {title}{" "}
                      <span className="ml-1 font-normal tabular-nums">
                        {rows.length}
                      </span>
                    </h2>
                    <ul className="divide-y">
                      {rows.map(({ task, href, detail, end, endClassName }) => {
                        const Icon = task.quiz ? FileQuestion : FileText;
                        return (
                          <li key={task.taskId}>
                            <Link
                              href={href}
                              className="grid min-h-16 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 px-3 py-2 transition-colors hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:gap-x-4 sm:px-4"
                            >
                              <CurriculumIcon
                                iconKey={
                                  courseById.get(task.classId)
                                    ?.curriculumIconKey
                                }
                                className="size-9"
                                size={36}
                              />
                              <span className="min-w-0">
                                <span
                                  title={task.title}
                                  className="line-clamp-2 font-bold [overflow-wrap:anywhere]"
                                >
                                  {task.title}
                                </span>
                                <span className="block text-sm text-muted-foreground [overflow-wrap:anywhere]">
                                  <Icon
                                    className="mr-1.5 inline size-4 align-[-0.1875rem]"
                                    aria-hidden="true"
                                  />
                                  {detail} · {courseName(task.classId)}
                                </span>
                              </span>
                              <span
                                className={cn(
                                  "max-w-28 text-right text-sm sm:max-w-none",
                                  endClassName,
                                )}
                              >
                                {end}
                              </span>
                            </Link>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                ),
            )}
          </div>
        )}
        <Button
          type="button"
          variant="link"
          aria-haspopup="dialog"
          className={cn(homeLink, "h-11 justify-self-start px-0")}
          onClick={() => setHistoryOpen(true)}
        >
          {t("allActivities")}
        </Button>
      </div>

      {hasReviews && (
        <aside className="grid min-w-0 gap-8">
          {/* The staff looks first for what was never handed in. */}
          {staff ? [missedList, reviewedList] : [reviewedList, missedList]}
        </aside>
      )}
      <StudentTaskHistory
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        courses={courses}
        now={now}
        orgSlug={orgSlug}
        studentId={staff?.studentId}
      />
    </div>
  );
}
