"use client";

import { memo, useCallback, useMemo } from "react";
import {
  ClipboardCheck,
  MessagesSquare,
  PlayCircle,
  Presentation,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { AbekaProgressButton } from "@/components/abeka/abeka-progress-button";
import {
  RecordedClassesTable,
  useRecordingPlayer,
} from "@/components/recorded-classes-table";
import {
  PrerecordedProgressReport,
  PrerecordedProgressTable,
} from "@/components/recordings/prerecorded-progress-report";
import { CurriculumIcon } from "@/components/teaching/curriculums/curriculum-icon";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Link } from "@/i18n/navigation";
import { cn } from "@/lib/utils";
import { homeHeader } from "./home-section";
import type { HomeCourse } from "./student-day";
import { capitalize, useDayLabels } from "./use-day-labels";

const TILE_COLORS = [
  "bg-sky-100",
  "bg-emerald-100",
  "bg-violet-100",
  "bg-cyan-100",
  "bg-rose-100",
  "bg-amber-100",
];
const COLUMNS =
  "md:grid-cols-[minmax(0,1fr)_9rem] xl:grid-cols-[minmax(0,1fr)_10rem_20.5rem]";
const COLUMNS_WITH_ABEKA =
  "md:grid-cols-[minmax(0,1fr)_9rem] xl:grid-cols-[minmax(0,1fr)_10rem_9rem_20.5rem]";
const shortcut =
  "h-11 gap-1.5 px-2 font-medium text-foreground hover:bg-primary/10 has-[>svg]:px-2 max-md:has-[>svg]:px-1.5 [&>svg]:text-primary";

// The page renders every minute: a new table would take the focus away.
const CourseRecordings = memo(function CourseRecordings({
  course,
  orgSlug,
}: {
  course: HomeCourse;
  orgSlug: string;
}) {
  const recordedT = useTranslations("recordedClasses");
  const progressT = useTranslations("recordings");
  const { watch, player } = useRecordingPlayer();
  const args = useMemo(() => ({ classId: course.classId }), [course.classId]);
  const { className, timeZone } = course;
  const watchPrerecorded = useCallback(
    (row: { scheduleId: Id<"classSchedule">; scheduledStart: number }) =>
      watch(
        { scheduleId: row.scheduleId, className, start: row.scheduledStart },
        timeZone,
      ),
    [watch, className, timeZone],
  );
  return (
    <div className="grid min-w-0 gap-6">
      <RecordedClassesTable
        query={api.courseRecordings.list}
        args={args}
        emptyMessage={recordedT("courseEmpty")}
        showCourse={false}
        onWatch={watch}
      />
      {course.canViewPrerecordedProgress && (
        <section className="min-w-0">
          <h3 className="mb-2 font-bold">{progressT("viewingProgress")}</h3>
          <PrerecordedProgressTable
            course={course}
            orgSlug={orgSlug}
            onWatch={watchPrerecorded}
          />
        </section>
      )}
      {player}
    </div>
  );
});

function RecordingsButton(props: { course: HomeCourse; orgSlug: string }) {
  const t = useTranslations("studentHome");
  const label = `${t("recordings")} · ${props.course.className}`;
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="ghost" aria-label={label} className={shortcut}>
          <PlayCircle aria-hidden="true" />
          {t("recordings")}
        </Button>
      </DialogTrigger>
      <DialogContent
        aria-describedby={undefined}
        className="max-h-[85dvh] overflow-y-auto max-sm:px-3.5 sm:max-w-2xl"
      >
        <DialogTitle>{label}</DialogTitle>
        <CourseRecordings {...props} />
      </DialogContent>
    </Dialog>
  );
}

export function CoursesTab({
  courses,
  nextClasses,
  unread,
  now,
  timeZone,
  orgSlug,
  staff,
}: {
  courses: HomeCourse[];
  /** When each course meets next. */
  nextClasses: Map<string, number>;
  /** Messages of each course chat, only on the student's own page. */
  unread?: Map<string, number>;
  now: number;
  timeZone: string;
  orgSlug: string;
  staff?: { studentId: string; isTeacher: boolean };
}) {
  const t = useTranslations("studentHome");
  const staffT = useTranslations("studentHome.staff");
  const common = useTranslations();
  const labels = useDayLabels(now);
  const withAbeka = courses.some((course) => course.abekaProgress);
  const columns = withAbeka ? COLUMNS_WITH_ABEKA : COLUMNS;

  return (
    <div className="overflow-hidden rounded-md border bg-card">
      <div
        aria-hidden="true"
        className={cn(
          homeHeader,
          "hidden gap-x-5 px-4 py-3 text-sm font-bold text-white md:grid",
          columns,
        )}
      >
        <span>{t("course")}</span>
        <span>{t("nextClass")}</span>
        {withAbeka && (
          <span className="hidden xl:block">{t("abekaProgress")}</span>
        )}
      </div>
      <ul className="divide-y">
        {courses.map((course, index) => {
          const start = nextClasses.get(course.classId);
          const messages = unread?.get(course.classId) ?? 0;
          return (
            <li
              key={course.classId}
              className={cn(
                "grid items-center gap-x-5 px-3 py-3 hover:bg-primary/5 sm:px-4",
                columns,
              )}
            >
              <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-3.5">
                <span
                  className={cn(
                    "grid size-12 place-items-center rounded-xl",
                    TILE_COLORS[index % TILE_COLORS.length],
                  )}
                >
                  <CurriculumIcon
                    iconKey={course.curriculumIconKey}
                    size={32}
                    className="size-8"
                  />
                </span>
                <div className="min-w-0">
                  <h3 className="leading-snug font-bold">
                    <Link
                      href={`/${orgSlug}/classes/${course.classId}`}
                      title={course.className}
                      className="line-clamp-3 rounded-sm underline-offset-4 [overflow-wrap:anywhere] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {course.className}
                    </Link>
                  </h3>
                  {!staff?.isTeacher && (
                    <p className="text-sm text-muted-foreground">
                      {course.teacher.fullName}
                    </p>
                  )}
                </div>
              </div>
              <p className="max-md:pl-15.5 max-md:text-sm">
                <span className="text-muted-foreground md:sr-only">
                  {t("nextClass")}:{" "}
                </span>
                {start === undefined
                  ? t("unscheduled")
                  : t("dayAndTime", {
                      day: capitalize(labels.day(start, timeZone)),
                      time: labels.time(start, timeZone),
                    })}
              </p>
              {course.abekaProgress && (
                <div className="-ml-1.5 flex items-center gap-1.5 text-sm max-xl:col-span-full max-xl:pt-1 max-xl:pl-15.5">
                  <AbekaProgressButton
                    classId={course.classId}
                    timeZone={course.timeZone}
                    progress={course.abekaProgress}
                    studentId={staff?.studentId}
                    orgSlug={orgSlug}
                  />
                  <p>
                    <span className="text-muted-foreground xl:sr-only">
                      {t("abekaProgress")}:{" "}
                    </span>
                    {t("abekaLessons", course.abekaProgress)}
                  </p>
                </div>
              )}
              <div
                className={cn(
                  "flex flex-wrap items-center max-xl:col-span-full xl:-col-end-1 max-xl:pl-13.5 max-md:-mr-3 xl:grid xl:justify-items-start xl:gap-2",
                  staff
                    ? "xl:grid-cols-[9rem_minmax(0,1fr)]"
                    : "xl:grid-cols-[6.5rem_6rem_minmax(0,1fr)]",
                )}
              >
                {staff ? (
                  <>
                    <Button asChild variant="ghost" className={shortcut}>
                      <Link
                        href={`/${orgSlug}/classes/${course.classId}?tab=gradebook`}
                        aria-label={`${common("gradebook.tab")} · ${course.className}`}
                      >
                        <ClipboardCheck aria-hidden="true" />
                        {common("gradebook.tab")}
                      </Link>
                    </Button>
                    {!course.externalType &&
                      course.canViewPrerecordedProgress && (
                        <PrerecordedProgressReport
                          course={course}
                          studentId={staff.studentId}
                          orgSlug={orgSlug}
                        >
                          <Button
                            variant="ghost"
                            aria-label={`${staffT("watchedRecordings")} · ${course.className}`}
                            className={shortcut}
                          >
                            <PlayCircle aria-hidden="true" />
                            {staffT("watchedRecordings")}
                          </Button>
                        </PrerecordedProgressReport>
                      )}
                  </>
                ) : (
                  <>
                    <Button asChild variant="ghost" className={shortcut}>
                      <Link
                        href={`/${orgSlug}/chats/${course.classId}`}
                        aria-label={`${t("chat")} · ${course.className}${
                          messages
                            ? `, ${common("systemNotifications.unreadMessages", { count: messages })}`
                            : ""
                        }`}
                      >
                        <MessagesSquare aria-hidden="true" />
                        {t("chat")}
                        {messages > 0 && (
                          <span className="grid h-5 min-w-5 place-items-center rounded-full bg-destructive px-1.5 text-xs text-white tabular-nums">
                            {messages}
                          </span>
                        )}
                      </Link>
                    </Button>
                    <Button asChild variant="ghost" className={shortcut}>
                      <Link
                        href={`/${orgSlug}/classes/${course.classId}?tab=notebook`}
                        aria-label={`${common("courseNotebook.tab")} · ${course.className}`}
                      >
                        <Presentation aria-hidden="true" />
                        {common("courseNotebook.tab")}
                      </Link>
                    </Button>
                    {!course.externalType && (
                      <RecordingsButton course={course} orgSlug={orgSlug} />
                    )}
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
