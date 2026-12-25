"use client";

import { useState, type ReactNode } from "react";
import Image from "next/image";
import { ExternalLink } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { RocketLaunchButtonContent } from "@/components/student/rocket-transition";
import { CurriculumIcon } from "@/components/teaching/curriculums/curriculum-icon";
import { Button } from "@/components/ui/button";
import { useRocketSound } from "@/hooks/use-rocket-sound";
import { Link, useRouter } from "@/i18n/navigation";
import { getExternalClassPlatform } from "@/lib/class-session";
import { cn } from "@/lib/utils";
import {
  bandButton,
  bandLink,
  bandTitle,
  classroomPath,
  DayRoute,
  HomeBand,
  useDaySteps,
  type DayEvent,
} from "./home-band";
import type {
  DayLesson,
  HomeCourse,
  HomeTasks,
  planStudentDay,
} from "./student-day";
import { capitalize, useDayLabels } from "./use-day-labels";

const mainButton =
  "group relative h-11 overflow-hidden rounded-full bg-secondary px-8 text-base font-bold text-secondary-foreground has-[>svg]:px-8 hover:bg-secondary/90 focus-visible:ring-white max-sm:grow max-sm:px-4 max-sm:has-[>svg]:px-4";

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
  onOpenFinalReport,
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
  /** Once administration has generated it. */
  onOpenFinalReport?: () => void;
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
                router.push(classroomPath(orgSlug, launching));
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
        action: onOpenFinalReport && (
          <Button
            type="button"
            className={mainButton}
            aria-haspopup="dialog"
            onClick={onOpenFinalReport}
          >
            {t("reports.viewFinal")}
          </Button>
        ),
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

  // One class alone would only repeat what is above.
  const alreadyShown =
    !quiz && next !== null && lessons.length === 1 && events.length === 0;
  const steps = useDaySteps({
    day,
    events,
    courses,
    now,
    timeZone,
    orgSlug,
    linkNext: quiz !== undefined,
  });

  return (
    <HomeBand
      picture={
        hero.astronaut ? (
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
        )
      }
      text={
        <>
          <p className="flex flex-wrap gap-x-3 text-sm sm:text-base">
            <span className="font-bold [overflow-wrap:anywhere]">
              {t("greeting", { name })}
            </span>
            <span className="text-white/90">
              {capitalize(labels.longDate(now, timeZone))}
            </span>
          </p>
          <h1 title={hero.title} className={bandTitle}>
            {hero.title}
          </h1>
          {hero.detail && (
            <p className="text-sm text-white/90 sm:text-base">{hero.detail}</p>
          )}
        </>
      }
      actions={
        <>
          {hero.action}
          {hero.action ? (
            <Link
              href={`/${orgSlug}/calendar`}
              className={cn(bandLink, "max-sm:text-sm")}
            >
              {calendarLabel}
            </Link>
          ) : (
            <Button asChild variant="outline" className={bandButton}>
              <Link href={`/${orgSlug}/calendar`}>{calendarLabel}</Link>
            </Button>
          )}
        </>
      }
    >
      {!alreadyShown && steps.length > 0 && (
        <DayRoute steps={steps} label={t("yourDay")} />
      )}
    </HomeBand>
  );
}
