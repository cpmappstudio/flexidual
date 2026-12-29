"use client";

import { useState, type ReactNode } from "react";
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

const VISIBLE_ROWS = 5;

type ActivityRow = {
  task: { taskId: string; title: string; quiz: boolean };
  course?: HomeCourse;
  href: string;
  detail: string;
  end: ReactNode;
};

/** A titled group of rows, with the first ones in view and the rest a step away. */
function ActivityGroup({
  title,
  rows,
  late,
}: {
  title: string;
  rows: ActivityRow[];
  late?: boolean;
}) {
  const t = useTranslations("studentHome");
  const [expanded, setExpanded] = useState(false);
  if (rows.length === 0) return null;
  return (
    <section>
      <h2
        className={cn(
          "border-b bg-primary/5 px-3 py-2 font-bold sm:px-4",
          late && "bg-destructive/5 text-destructive",
        )}
      >
        {title}{" "}
        <span className="ml-1 font-normal tabular-nums">{rows.length}</span>
      </h2>
      <ul className="divide-y">
        {(expanded ? rows : rows.slice(0, VISIBLE_ROWS)).map(
          ({ task, course, href, detail, end }) => {
            const Icon = task.quiz ? FileQuestion : FileText;
            return (
              <li key={task.taskId}>
                <Link
                  href={href}
                  className="grid min-h-16 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 px-3 py-2 transition-colors hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:gap-x-4 sm:px-4"
                >
                  <CurriculumIcon
                    iconKey={course?.curriculumIconKey}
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
                      {detail} · {course?.className}
                    </span>
                  </span>
                  <span className="max-w-28 text-right text-sm sm:max-w-none">
                    {end}
                  </span>
                </Link>
              </li>
            );
          },
        )}
      </ul>
      {rows.length > VISIBLE_ROWS && (
        <button
          type="button"
          aria-expanded={expanded}
          className={cn(
            homeLink,
            "flex min-h-11 w-full cursor-pointer items-center border-t px-3 text-left text-sm transition-colors hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-4",
          )}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? t("showLess") : t("showAll", { count: rows.length })}
        </button>
      )}
    </section>
  );
}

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
    /** Only for the teacher, who is the one that grades. */
    toGrade?: FunctionReturnType<typeof api.courseTasks.listStudentToGrade>;
  };
}) {
  const t = useTranslations("studentHome");
  const staffT = useTranslations("studentHome.staff");
  const taskT = useTranslations("courseTasks");
  const gradebookT = useTranslations("gradebook.teacher");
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
    return labels.daysAway(dueAt, timeZone) === 0
      ? t("todayUntil", { time: labels.time(dueAt, timeZone) })
      : capitalize(labels.day(dueAt, timeZone));
  };
  const pendingRow = (task: HomeTasks["pending"][number], end: ReactNode) => {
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
      course: courseById.get(task.classId),
      href: taskHref(task),
      detail: kind,
      end,
    };
  };
  const toGrade = (staff?.toGrade ?? []).map((task) => {
    const nearby = labels.nearby(task.submittedAt, task.timeZone);
    const submitted = nearby
      ? staffT("submitted", { day: nearby })
      : staffT("submittedOn", {
          date: labels.monthDay(task.submittedAt, task.timeZone),
        });
    return {
      task,
      course: courseById.get(task.classId),
      href: submissionHref(task),
      detail: `${t(task.quiz ? "quiz" : "task")} · ${submitted}`,
      end: task.draft ? (
        <span className="text-muted-foreground">{gradebookT("draft")}</span>
      ) : (
        <span className={homeLink}>{staffT("gradeWork")}</span>
      ),
    };
  });
  const isOverdue = (task: HomeTasks["pending"][number]) =>
    task.dueAt !== undefined && task.dueAt <= now;
  // First what can still be handed in, then what closed; the latest on top.
  const missed = [
    ...tasks.pending
      .filter(isOverdue)
      .toReversed()
      .map((task) => {
        const nearby = labels.nearby(task.dueAt!, task.timeZone);
        return pendingRow(
          task,
          <>
            <span className="block font-bold">{t("stillOpen")}</span>
            <span className="text-destructive">
              {nearby
                ? t("wasDue", { day: nearby })
                : t("wasDueOn", {
                    date: labels.monthDay(task.dueAt!, task.timeZone, "short"),
                  })}
            </span>
          </>,
        );
      }),
    ...tasks.missed.map((task) => {
      const nearby = labels.nearby(task.closedAt, task.timeZone);
      return {
        task,
        course: courseById.get(task.classId),
        href: taskHref(task),
        detail: t(task.quiz ? "quiz" : "task"),
        end: (
          <span className="text-muted-foreground">
            {nearby
              ? t("closed", { day: nearby })
              : t("closedOn", {
                  date: labels.monthDay(task.closedAt, task.timeZone, "short"),
                })}
          </span>
        ),
      };
    }),
  ];
  const toDo = tasks.pending
    .filter((task) => !isOverdue(task))
    .map((task) =>
      pendingRow(
        task,
        <span
          className={cn(
            task.dueAt !== undefined &&
              labels.daysAway(task.dueAt, task.timeZone) === 0 &&
              "font-bold",
          )}
        >
          {dueLabel(task)}
        </span>,
      ),
    );

  return (
    <div
      className={cn(
        "grid items-start gap-9",
        reviewed.length > 0 &&
          "@3xl:grid-cols-[minmax(0,1fr)_19rem] @3xl:gap-10",
      )}
    >
      <div className="grid min-w-0 gap-2">
        {toGrade.length + missed.length + toDo.length === 0 ? (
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
                  ? staffT(staff.toGrade ? "nothingToGrade" : "nothingToSubmit")
                  : t("nothingToDo")}
              </p>
            </div>
          </div>
        ) : (
          <div className="divide-y overflow-hidden rounded-md border bg-card">
            {/* Grading is the teacher's own work, so it goes first. */}
            <ActivityGroup title={staffT("toGrade")} rows={toGrade} />
            <ActivityGroup title={t("missed")} rows={missed} late />
            <ActivityGroup title={t("toDo")} rows={toDo} />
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

      {reviewed.length > 0 && (
        <aside className="min-w-0">
          <HomeSection title={t("reviewed")}>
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
                        labels.monthDay(
                          task.reviewedAt,
                          task.timeZone,
                          "short",
                        ),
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
