"use client";

import { useEffect, useRef, type ComponentProps, type ReactNode } from "react";
import Image from "next/image";
import type { FunctionReturnType } from "convex/server";
import { Check } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { CurriculumIcon } from "@/components/teaching/curriculums/curriculum-icon";
import type { api } from "@/convex/_generated/api";
import { Link } from "@/i18n/navigation";
import {
  getExternalClassPlatform,
  isLiveClassSession,
  isUpcomingClassSession,
} from "@/lib/class-session";
import { cn } from "@/lib/utils";
import type { DayLesson, HomeCourse, planStudentDay } from "./student-day";
import { useDayLabels } from "./use-day-labels";

export type DayEvent = FunctionReturnType<
  typeof api.student.getStudentDashboardEvents
>["page"][number];

export const bandLink =
  "rounded-sm font-bold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white";

export const bandTitle =
  "line-clamp-2 text-2xl leading-tight font-bold tracking-tight [overflow-wrap:anywhere]";
export const bandButton =
  "h-11 rounded-full border-2 border-white bg-transparent px-8 text-base font-bold text-white hover:bg-white hover:text-primary focus-visible:ring-white max-sm:grow";
export const classroomPath = (orgSlug: string, lesson: DayLesson) =>
  `/${orgSlug}/classroom/${encodeURIComponent(lesson.roomName)}`;

function RouteStep({
  time,
  picture,
  name,
  note,
  state,
  last,
}: {
  time: string;
  picture: ReactNode;
  name: ReactNode;
  note?: ReactNode;
  state?: "done" | "current" | "cancelled";
  last: boolean;
}) {
  const t = useTranslations("studentHome");
  return (
    <li
      aria-current={state === "current" ? "step" : undefined}
      className={cn(
        "flex shrink-0 items-center gap-2.5 text-sm",
        !last && "grow",
        state === "current" && "font-bold",
      )}
    >
      <span
        className={cn(
          "relative grid size-9 shrink-0 place-items-center rounded-full bg-white",
          state === "current" &&
            "ring-2 ring-secondary ring-offset-2 ring-offset-[color-mix(in_srgb,var(--primary),black_38%)]",
          state === "cancelled" &&
            "bg-[color-mix(in_srgb,var(--primary),white_72%)] [&_img]:opacity-50 [&_img]:grayscale",
        )}
      >
        {picture}
        {state === "done" && (
          <span className="absolute -bottom-0.5 -right-1 grid size-4.5 place-items-center rounded-full bg-secondary text-secondary-foreground">
            <Check className="size-3" strokeWidth={3} aria-hidden="true" />
            <span className="sr-only">{t("finished")}</span>
          </span>
        )}
      </span>
      <span className="max-w-48 min-w-0">
        <span className="block whitespace-nowrap tabular-nums">
          {time}
          {note && (
            <>
              {" · "}
              <span className="text-[color-mix(in_srgb,var(--secondary),white_50%)]">
                {note}
              </span>
            </>
          )}
        </span>
        <span
          className={cn(
            "line-clamp-2 [overflow-wrap:anywhere]",
            state === "cancelled" && "line-through",
          )}
        >
          {name}
        </span>
      </span>
      {!last && (
        <span
          aria-hidden="true"
          className={cn(
            "mr-2.5 min-w-5 grow border-t-2",
            state === "done"
              ? "border-secondary"
              : "border-dashed border-white/50",
          )}
        />
      )}
    </li>
  );
}

type DayStep = Omit<ComponentProps<typeof RouteStep>, "last"> & {
  key: string;
};

/**
 * The day in one line. When it does not fit, it moves with the day: the step in
 * turn goes first and the finished ones stay behind it, a scroll away.
 */
export function DayRoute({
  steps,
  label,
  title,
}: {
  steps: DayStep[];
  label: string;
  /** What the route is of, when the band does not say it above. */
  title?: ReactNode;
}) {
  const list = useRef<HTMLOListElement>(null);
  const turn = (
    steps.find(({ state }) => state === "current") ??
    steps.find(({ state }) => state === undefined) ??
    steps.at(-1)
  )?.key;
  const position = steps.findIndex(({ key }) => key === turn);
  useEffect(() => {
    const route = list.current;
    const step = route?.children[position];
    if (!route || !(step instanceof HTMLElement)) return;
    const [first] = route.children as HTMLCollectionOf<HTMLElement>;
    // The font, the events and the window can change what fits after the start.
    const observer = new ResizeObserver(() => {
      route.scrollLeft = step.offsetLeft - first.offsetLeft;
    });
    for (const item of route.children) observer.observe(item);
    return () => observer.disconnect();
  }, [turn, position, steps.length]);
  return (
    <section
      aria-label={label}
      className="bg-[color-mix(in_srgb,var(--primary),black_38%)]"
    >
      {title && (
        <p className="mx-auto w-full max-w-6xl px-4 pt-2.5 text-sm font-bold last:pb-2.5 md:px-10">
          {title}
        </p>
      )}
      {steps.length > 0 && (
        <ol
          ref={list}
          className="mx-auto flex w-full max-w-6xl overflow-x-auto px-4 py-3 [scrollbar-color:rgb(255_255_255/0.4)_transparent] [scrollbar-width:thin] md:px-10"
        >
          {steps.map(({ key, ...step }, index) => (
            <RouteStep key={key} last={index === steps.length - 1} {...step} />
          ))}
        </ol>
      )}
    </section>
  );
}

/** The classes and events of a day, in order, as steps of its route. */
export function useDaySteps({
  day: { lessons, next },
  events,
  courses,
  now,
  timeZone,
  orgSlug,
  linkNext = false,
}: {
  day: ReturnType<typeof planStudentDay>;
  events: DayEvent[];
  courses: HomeCourse[];
  now: number;
  timeZone: string;
  orgSlug: string;
  /** The next class carries its way in, when the band does not have it. */
  linkNext?: boolean;
}): DayStep[] {
  const t = useTranslations("studentHome");
  const common = useTranslations();
  const format = useFormatter();
  const labels = useDayLabels(now);
  const courseOf = (classId?: string) =>
    courses.find((course) => course.classId === classId);
  const lessonNote = (lesson: DayLesson) => {
    if (lesson.status === "cancelled") return t("cancelled");
    if (!isUpcomingClassSession(lesson, lesson.end, now)) return;
    const external = getExternalClassPlatform(lesson.sessionType);
    if (lesson === next) {
      if (linkNext)
        return external ? (
          <a
            href={external.url}
            target="_blank"
            rel="noopener noreferrer"
            className={bandLink}
          >
            {common("classroom.goToPlatform", { platform: external.name })}
          </a>
        ) : (
          <Link href={classroomPath(orgSlug, lesson)} className={bandLink}>
            {t("enterClass")}
          </Link>
        );
      if (isLiveClassSession(lesson)) return common("student.liveNow");
      if (lesson.start <= now)
        return t("started", { time: format.relativeTime(lesson.start, now) });
      const minutes = Math.round((lesson.start - now) / 60_000);
      return t("startsIn", {
        duration: format.number(
          minutes < 60 ? minutes : Math.round(minutes / 60),
          {
            style: "unit",
            unit: minutes < 60 ? "minute" : "hour",
            unitDisplay: "short",
          },
        ),
      });
    }
    if (isLiveClassSession(lesson)) return common("student.liveNow");
    return external ? t("onPlatform", { platform: external.name }) : undefined;
  };

  return [
    ...lessons.map((lesson) => ({
      key: lesson.scheduleId as string,
      start: lesson.start,
      time: labels.time(lesson.start, timeZone),
      picture: (
        <CurriculumIcon
          iconKey={courseOf(lesson.classId)?.curriculumIconKey}
          size={24}
          className="size-5.5"
        />
      ),
      name: lesson.className || lesson.title,
      note: lessonNote(lesson),
      state:
        lesson.status === "cancelled"
          ? ("cancelled" as const)
          : lesson === next
            ? ("current" as const)
            : isUpcomingClassSession(lesson, lesson.end, now)
              ? undefined
              : ("done" as const),
    })),
    ...events.map((event) => ({
      key: event.occurrenceId as string,
      start: event.start,
      time: labels.time(event.start, timeZone),
      picture: (
        <Image
          src="/event-calendar-star.svg"
          alt=""
          width={24}
          height={24}
          className="size-5.5"
        />
      ),
      name: (
        <Link
          href={`/${orgSlug}/calendar?eventId=${event.eventId}`}
          className="rounded-sm underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
        >
          {event.title}
        </Link>
      ),
      note: event.isLive ? common("student.liveNow") : t("event"),
      state: event.end > now || event.isLive ? undefined : ("done" as const),
    })),
  ].sort((first, second) => first.start - second.start);
}

/** The band at the top: a picture, some lines and actions over the pattern. */
export function HomeBand({
  picture,
  text,
  actions,
  children,
}: {
  picture: ReactNode;
  text: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <header className="bg-[color-mix(in_srgb,var(--primary),black_25%)] text-white">
      <div className="relative isolate overflow-hidden">
        <div
          aria-hidden="true"
          className="absolute inset-0 -z-10 bg-[url('/flexidual-bg-pattern.webp')] bg-cover bg-center opacity-5"
        />
        <div className="mx-auto grid w-full max-w-6xl grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-3 px-4 py-4 sm:gap-x-5 md:px-10">
          {picture}
          <div className={cn("min-w-0", actions && "self-end")}>{text}</div>
          {actions && (
            <div className="col-span-2 flex flex-wrap items-center gap-x-5 gap-y-2 self-start sm:col-span-1 sm:col-start-2">
              {actions}
            </div>
          )}
        </div>
      </div>
      {children}
    </header>
  );
}
