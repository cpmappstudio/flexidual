"use client";

import {
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import Image from "next/image";
import type { FunctionReturnType } from "convex/server";
import { Check, ExternalLink } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { RocketLaunchButtonContent } from "@/components/student/rocket-transition";
import { CurriculumIcon } from "@/components/teaching/curriculums/curriculum-icon";
import { Button } from "@/components/ui/button";
import type { api } from "@/convex/_generated/api";
import { useRocketSound } from "@/hooks/use-rocket-sound";
import { Link, useRouter } from "@/i18n/navigation";
import {
  getExternalClassPlatform,
  isLiveClassSession,
  isUpcomingClassSession,
} from "@/lib/class-session";
import { cn } from "@/lib/utils";
import type {
  DayLesson,
  HomeCourse,
  HomeTasks,
  planStudentDay,
} from "./student-day";
import { capitalize, useDayLabels } from "./use-day-labels";

export type DayEvent = FunctionReturnType<
  typeof api.student.getStudentDashboardEvents
>["page"][number];

const bandLink =
  "rounded-sm font-bold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white";
const mainButton =
  "group relative h-11 overflow-hidden rounded-full bg-secondary px-8 text-base font-bold text-secondary-foreground has-[>svg]:px-8 hover:bg-secondary/90 focus-visible:ring-white max-sm:grow max-sm:px-4 max-sm:has-[>svg]:px-4";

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
function DayRoute({ steps }: { steps: DayStep[] }) {
  const t = useTranslations("studentHome");
  const list = useRef<HTMLOListElement>(null);
  const turn = (
    steps.find(({ state }) => state === "current") ??
    steps.find(({ state }) => state === undefined) ??
    steps[steps.length - 1]
  ).key;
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
      aria-label={t("yourDay")}
      className="bg-[color-mix(in_srgb,var(--primary),black_38%)]"
    >
      <ol
        ref={list}
        className="mx-auto flex w-full max-w-6xl overflow-x-auto px-4 py-3 [scrollbar-color:rgb(255_255_255/0.4)_transparent] [scrollbar-width:thin] md:px-10"
      >
        {steps.map(({ key, ...step }, index) => (
          <RouteStep key={key} last={index === steps.length - 1} {...step} />
        ))}
      </ol>
    </section>
  );
}

/** What the student has now, and the classes and events of the day. */
export function StudentDayBand({
  name,
  now,
  timeZone,
  day,
  events,
  courses,
  quiz,
  nextClass,
  yearDone,
  orgSlug,
}: {
  name: string;
  now: number;
  timeZone: string;
  day: ReturnType<typeof planStudentDay>;
  events: DayEvent[];
  courses: HomeCourse[];
  quiz?: HomeTasks["pending"][number];
  /** The first class after today. */
  nextClass?: { classId: string; start: number };
  yearDone: boolean;
  orgSlug: string;
}) {
  const t = useTranslations("studentHome");
  const common = useTranslations();
  const format = useFormatter();
  const labels = useDayLabels(now);
  const router = useRouter();
  const playRocketSound = useRocketSound();
  const [launching, setLaunching] = useState<DayLesson>();
  const courseOf = (classId?: string) =>
    courses.find((course) => course.classId === classId);

  const classroomPath = (lesson: DayLesson) =>
    `/${orgSlug}/classroom/${encodeURIComponent(lesson.roomName)}`;
  const { next, lessons } = day;
  const platform = getExternalClassPlatform(next?.sessionType);
  const calendarLabel = common("student.today.viewCalendar");

  const hero: {
    astronaut?: string;
    iconKey?: string;
    title: string;
    detail?: string;
    action?: ReactNode;
  } = (() => {
    if (quiz?.quizEndsAt) {
      const course = courseOf(quiz.classId);
      return {
        iconKey: course?.curriculumIconKey,
        title: t("quizTitle", { title: quiz.title }),
        detail: t("quizTimeLeft", {
          course: course?.className ?? "",
          minutes: Math.max(1, Math.floor((quiz.quizEndsAt - now) / 60_000)),
        }),
        action: (
          <Button asChild className={mainButton}>
            <Link
              href={`/${orgSlug}/classes/${quiz.classId}?task=${quiz.taskId}`}
            >
              {t("continueQuiz")}
            </Link>
          </Button>
        ),
      };
    }
    if (next) {
      const time = format.dateTimeRange(next.start, next.end, {
        timeStyle: "short",
        timeZone,
      });
      const teacher =
        next.teacherName ?? courseOf(next.classId)?.teacher.fullName;
      return {
        iconKey: courseOf(next.classId)?.curriculumIconKey,
        title: next.className || next.title,
        detail: teacher ? t("timeWithTeacher", { time, teacher }) : time,
        action: platform ? (
          <Button asChild className={mainButton}>
            <a
              href={platform.url}
              target="_blank"
              rel="noopener noreferrer"
              onClick={playRocketSound}
            >
              {common("classroom.goToPlatform", { platform: platform.name })}
              <ExternalLink className="size-4" aria-hidden="true" />
            </a>
          </Button>
        ) : (
          <Button
            type="button"
            className={mainButton}
            aria-busy={launching !== undefined}
            onClick={() => setLaunching((current) => current ?? next)}
          >
            <RocketLaunchButtonContent
              label={t("enterClass")}
              isLaunching={launching !== undefined}
              onComplete={() => {
                if (!launching) return;
                setLaunching(undefined);
                playRocketSound();
                router.push(classroomPath(launching));
              }}
            />
          </Button>
        ),
      };
    }
    if (yearDone)
      return {
        astronaut: "takeoff",
        title: t("yearDone"),
        detail: t("yearDoneDetail", { count: courses.length }),
      };
    const course = courseOf(nextClass?.classId)?.className;
    return {
      astronaut: day.finished ? "jump" : "reading",
      title: t(day.finished ? "classesDone" : "noClassesToday"),
      detail:
        nextClass && course
          ? t(
              labels.daysAway(nextClass.start, timeZone) === 1
                ? "backTomorrow"
                : "backOn",
              {
                date: labels.longDate(nextClass.start, timeZone),
                time: labels.time(nextClass.start, timeZone),
                course,
              },
            )
          : undefined,
    };
  })();

  const lessonNote = (lesson: DayLesson) => {
    if (lesson.status === "cancelled") return t("cancelled");
    if (!isUpcomingClassSession(lesson, lesson.end, now)) return;
    const external = getExternalClassPlatform(lesson.sessionType);
    if (lesson === next) {
      // The quiz has the main button, so the class keeps its way in here.
      if (quiz)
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
          <Link href={classroomPath(lesson)} className={bandLink}>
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

  // One class alone would only repeat what is above.
  const alreadyShown =
    !quiz && next !== null && lessons.length === 1 && events.length === 0;
  const steps = [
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

  return (
    <header className="bg-[color-mix(in_srgb,var(--primary),black_25%)] text-white">
      <div className="relative isolate overflow-hidden">
        <div
          aria-hidden="true"
          className="absolute inset-0 -z-10 bg-[url('/flexidual-bg-pattern.webp')] bg-cover bg-center opacity-5"
        />
        <div className="mx-auto grid w-full max-w-6xl grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-3 px-4 py-4 sm:gap-x-5 md:px-10">
          {hero.astronaut ? (
            <Image
              src={`/astronaut/${hero.astronaut}.png`}
              alt=""
              width={96}
              height={96}
              className="h-16 w-auto object-contain sm:row-span-2 sm:h-24"
            />
          ) : (
            <span className="grid size-16 place-items-center rounded-full bg-white sm:row-span-2 sm:size-24">
              <CurriculumIcon
                iconKey={hero.iconKey}
                size={56}
                className="size-10 sm:size-14"
              />
            </span>
          )}
          <div className="min-w-0 self-end">
            <p className="flex flex-wrap gap-x-3 text-sm sm:text-base">
              <span className="font-bold [overflow-wrap:anywhere]">
                {t("greeting", { name })}
              </span>
              <span className="text-white/90">
                {capitalize(labels.longDate(now, timeZone))}
              </span>
            </p>
            <h1
              title={hero.title}
              className="line-clamp-2 text-2xl leading-tight font-bold tracking-tight [overflow-wrap:anywhere]"
            >
              {hero.title}
            </h1>
            {hero.detail && (
              <p className="text-sm text-white/90 sm:text-base">
                {hero.detail}
              </p>
            )}
          </div>
          <div className="col-span-2 flex flex-wrap items-center gap-x-5 gap-y-2 self-start sm:col-span-1 sm:col-start-2">
            {hero.action}
            {hero.action ? (
              <Link
                href={`/${orgSlug}/calendar`}
                className={cn(bandLink, "max-sm:text-sm")}
              >
                {calendarLabel}
              </Link>
            ) : (
              <Button
                asChild
                variant="outline"
                className="h-11 rounded-full border-2 border-white bg-transparent px-8 text-base font-bold text-white hover:bg-white hover:text-primary focus-visible:ring-white max-sm:grow"
              >
                <Link href={`/${orgSlug}/calendar`}>{calendarLabel}</Link>
              </Button>
            )}
          </div>
        </div>
      </div>
      {!alreadyShown && steps.length > 0 && <DayRoute steps={steps} />}
    </header>
  );
}
