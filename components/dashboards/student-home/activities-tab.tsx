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
}: {
  tasks: HomeTasks;
  reviewed: FunctionReturnType<typeof api.courseTasks.listMyReviewed>;
  courses: HomeCourse[];
  now: number;
  orgSlug: string;
}) {
  const t = useTranslations("studentHome");
  const taskT = useTranslations("courseTasks");
  const format = useFormatter();
  const labels = useDayLabels(now);
  const [historyOpen, setHistoryOpen] = useState(false);
  const courseById = new Map(courses.map((course) => [course.classId, course]));
  const courseName = (classId: Id<"classes">) =>
    courseById.get(classId)?.className;
  const taskHref = (task: { classId: string; taskId: string }) =>
    `/${orgSlug}/classes/${task.classId}?task=${task.taskId}`;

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
  const overdue = tasks.pending.filter(isOverdue);
  const toDo = tasks.pending.filter((task) => !isOverdue(task));

  const hasReviews = reviewed.length > 0 || tasks.missed.length > 0;

  return (
    <div
      className={cn(
        "grid items-start gap-9",
        hasReviews && "@3xl:grid-cols-[minmax(0,1fr)_19rem] @3xl:gap-10",
      )}
    >
      <div className="grid min-w-0 gap-2">
        {tasks.pending.length === 0 ? (
          <div className="flex items-center gap-4 sm:gap-8">
            <Image
              src="/astronaut/clap.png"
              alt=""
              width={128}
              height={128}
              className="h-28 w-auto object-contain sm:h-32"
            />
            <div>
              <h2 className="text-xl font-bold sm:text-2xl">{t("upToDate")}</h2>
              <p className="text-muted-foreground">{t("nothingToDo")}</p>
            </div>
          </div>
        ) : (
          <div className="divide-y overflow-hidden rounded-md border bg-card">
            {[
              { title: t("overdue"), items: overdue, late: true },
              { title: t("toDo"), items: toDo, late: false },
            ].map(
              ({ title, items, late }) =>
                items.length > 0 && (
                  <section key={title}>
                    <h2
                      className={cn(
                        "border-b bg-primary/5 px-3 py-2 font-bold sm:px-4",
                        late && "bg-destructive/5 text-destructive",
                      )}
                    >
                      {title}{" "}
                      <span className="ml-1 font-normal tabular-nums">
                        {items.length}
                      </span>
                    </h2>
                    <ul className="divide-y">
                      {items.map((task) => {
                        const Icon = task.quiz ? FileQuestion : FileText;
                        const kind = !task.quiz
                          ? "task"
                          : task.quizEndsAt !== undefined &&
                              task.quizEndsAt > now
                            ? "quizInProgress"
                            : task.individualAccess
                              ? "quizForYou"
                              : "quiz";
                        const today =
                          task.dueAt !== undefined &&
                          labels.daysAway(task.dueAt, task.timeZone) === 0;
                        return (
                          <li key={task.taskId}>
                            <Link
                              href={taskHref(task)}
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
                                  {t(kind)} · {courseName(task.classId)}
                                </span>
                              </span>
                              <span
                                className={cn(
                                  "max-w-28 text-right text-sm sm:max-w-none",
                                  late && "text-destructive",
                                  (late || today) && "font-bold",
                                )}
                              >
                                {dueLabel(task)}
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
          {reviewed.length > 0 && (
            <HomeSection title={t("reviewed")}>
              {reviewed.map((task) => (
                <li key={task.taskId}>
                  <Link
                    href={taskHref(task)}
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
          )}
          {tasks.missed.length > 0 && (
            <HomeSection title={t("missed")}>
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
          )}
        </aside>
      )}
      <StudentTaskHistory
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        courses={courses}
        now={now}
        orgSlug={orgSlug}
      />
    </div>
  );
}
