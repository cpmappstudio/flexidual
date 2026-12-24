"use client";

import { useMemo, useEffect } from "react";
import dynamic from "next/dynamic";
import { AbekaProgressButton } from "@/components/abeka/abeka-progress-button";
import { PrerecordedProgressReport } from "@/components/recordings/prerecorded-progress-report";
import { usePaginatedQuery, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge, badgeVariants } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { GraduationCap, Pencil } from "lucide-react";
import { useTranslations, useLocale } from "next-intl";
import { enUS, es, ptBR } from "date-fns/locale";
import { endOfDay, format, isSameDay, startOfDay } from "date-fns";
import { cn } from "@/lib/utils";
import { Link, useRouter } from "@/i18n/navigation";
import { useOrgBasePath } from "@/hooks/use-org-base-path";
import { useCurrentMinute } from "@/hooks/use-current-minute";
import { useRetainedQueryResult } from "@/hooks/use-retained-query-result";
import { useParams } from "next/navigation";
import {
  NextClassPanel,
  NextClassPreview,
} from "@/components/schedule/next-class-panel";
import {
  isLiveClassSession,
  isUpcomingClassSession,
} from "@/lib/class-session";
import { CurriculumIcon } from "@/components/teaching/curriculums/curriculum-icon";
import { StudentAttendanceSummary } from "@/components/dashboards/student-attendance-summary";
import { StudentPendingTasks } from "@/components/dashboards/student-pending-tasks";
import { UserPresenceText } from "@/components/presence/user-presence";

const UserDialog = dynamic(() =>
  import("@/components/admin/users/user-dialog").then(
    (module) => module.UserDialog,
  ),
);

const COURSE_CARD_ACCENTS = [
  "border-sky-200 bg-sky-50/80 before:bg-sky-400",
  "border-emerald-200 bg-emerald-50/80 before:bg-emerald-400",
  "border-amber-200 bg-amber-50/80 before:bg-amber-400",
  "border-rose-200 bg-rose-50/80 before:bg-rose-400",
  "border-violet-200 bg-violet-50/80 before:bg-violet-400",
  "border-cyan-200 bg-cyan-50/80 before:bg-cyan-400",
];
const STACKED_CARD_STYLES =
  "rounded-[2rem] bg-card p-4 shadow-md ring-1 ring-border/80 sm:p-5 xl:rounded-none xl:bg-transparent xl:p-0 xl:shadow-none xl:ring-0";

export default function StudentHubPage({ studentId }: { studentId: string }) {
  const t = useTranslations();
  const presenceT = useTranslations("presence");
  const locale = useLocale();
  const basePath = useOrgBasePath();
  const router = useRouter();
  const { orgSlug } = useParams<{ orgSlug: string }>();
  const presence = useQuery(api.presence.studentProfile, {
    studentId,
    orgSlug,
  });
  const currentDateLocale =
    locale === "es" ? es : locale === "pt-BR" ? ptBR : enUS;

  const now = useCurrentMinute();

  // Queries
  const roundedNow = Math.floor(now / 60_000) * 60_000;
  const dayStart = startOfDay(now).getTime();
  const dayEnd = endOfDay(now).getTime();
  const dashboardResult = useQuery(api.student.getStudentDashboardStats, {
    summaryOnly: true,
    studentId,
    orgSlug,
  });
  const studentScheduleResult = useQuery(
    api.student.getStudentDashboardSchedule,
    { studentId, orgSlug, from: dayStart, to: dayEnd },
  );
  const studentEventArgs = {
    studentId,
    orgSlug,
    from: dayStart,
    to: dayEnd,
  };
  const schoolEvents = usePaginatedQuery(
    api.student.getStudentDashboardEvents,
    { ...studentEventArgs, scope: "school" },
    { initialNumItems: 16 },
  );
  const campusEvents = usePaginatedQuery(
    api.student.getStudentDashboardEvents,
    { ...studentEventArgs, scope: "campus" },
    { initialNumItems: 16 },
  );
  const dashboardScopeKey = `${orgSlug}:${studentId}`;
  const dashboardData = useRetainedQueryResult(
    dashboardResult,
    dashboardScopeKey,
  );
  const events = useRetainedQueryResult(
    studentScheduleResult,
    dashboardScopeKey,
  );
  const storedAvatarUrl = useQuery(
    api.users.getAvatarUrl,
    dashboardData?.student.avatarStorageId
      ? { storageId: dashboardData.student.avatarStorageId }
      : "skip",
  );

  const upcomingLessons = useMemo(() => {
    if (!events) return [];

    return events
      .filter((event) => isUpcomingClassSession(event, event.end, now))
      .sort((a, b) => a.start - b.start);
  }, [events, now]);

  const todayLessons = useMemo(() => {
    const today = new Date(now);
    return upcomingLessons.filter((lesson) =>
      isSameDay(new Date(lesson.start), today),
    );
  }, [now, upcomingLessons]);

  const classStats = dashboardData?.classes ?? [];
  const studentProfile = dashboardData?.student;
  const overallStats = dashboardData?.overall;

  const liveLessons = events?.filter(isLiveClassSession) ?? [];
  const nextLesson = liveLessons[0] ?? todayLessons[0] ?? null;
  const lessonsForOverlap = [...todayLessons, ...liveLessons];
  const eligibleEvent = (event: (typeof schoolEvents.results)[number]) =>
    (event.end > now || event.isLive) &&
    !lessonsForOverlap.some(
      (lesson) => event.start < lesson.end && lesson.start < event.end,
    );
  const nextSchoolEvent = schoolEvents.results.find(eligibleEvent);
  const nextCampusEvent = campusEvents.results.find(eligibleEvent);
  const { status: schoolEventStatus, loadMore: loadSchoolEvents } =
    schoolEvents;
  const { status: campusEventStatus, loadMore: loadCampusEvents } =
    campusEvents;
  useEffect(() => {
    if (events === undefined) return;
    if (!nextSchoolEvent && schoolEventStatus === "CanLoadMore")
      loadSchoolEvents(16);
  }, [events, nextSchoolEvent, schoolEventStatus, loadSchoolEvents]);
  useEffect(() => {
    if (events === undefined) return;
    if (!nextCampusEvent && campusEventStatus === "CanLoadMore")
      loadCampusEvents(16);
  }, [events, nextCampusEvent, campusEventStatus, loadCampusEvents]);
  const nextEvent =
    (nextSchoolEvent || schoolEventStatus === "Exhausted") &&
    (nextCampusEvent || campusEventStatus === "Exhausted")
      ? [nextSchoolEvent, nextCampusEvent]
          .filter((event) => event !== undefined)
          .sort((a, b) => a.start - b.start)[0]
      : undefined;
  const focusedEvent =
    nextEvent &&
    (!nextLesson ||
      (!isLiveClassSession(nextLesson) && nextEvent.start < nextLesson.start))
      ? nextEvent
      : null;
  const laterTodayLessons = todayLessons
    .filter(
      (lesson) => focusedEvent || lesson.scheduleId !== nextLesson?.scheduleId,
    )
    .slice(0, 3);
  const displayName = studentProfile?.fullName || "Student";
  const avatarUrl = storedAvatarUrl || studentProfile?.imageUrl;
  const gradeLabel = studentProfile?.gradeName
    ? studentProfile.gradeName
    : studentProfile?.grade
      ? `${t("student.grade")} ${studentProfile.grade}`
      : t("student.grade");
  const editableStudentOrgId = dashboardData?.canEdit
    ? studentProfile?.orgId
    : undefined;

  const attendanceCounts =
    overallStats?.attendanceCounts ??
    classStats.reduce(
      (counts, item) => ({
        present: counts.present + item.stats.attendanceCounts.present,
        partial: counts.partial + item.stats.attendanceCounts.partial,
        absent: counts.absent + item.stats.attendanceCounts.absent,
        excused: counts.excused + item.stats.attendanceCounts.excused,
      }),
      { present: 0, partial: 0, absent: 0, excused: 0 },
    );
  const verifiedSessions =
    overallStats?.verifiedSessions ??
    Object.values(attendanceCounts).reduce((total, count) => total + count, 0);
  const pendingVerification =
    overallStats?.pendingVerification ??
    classStats.reduce(
      (total, item) => total + item.stats.pendingVerification,
      0,
    );
  const presenceBadgeContent = (
    <>
      <span
        aria-hidden="true"
        className={cn(
          "size-1.5 rounded-full",
          presence?.online ? "bg-success" : "bg-muted-foreground/70",
        )}
      />
      {presenceT(presence?.online ? "online" : "offline")}
    </>
  );

  if (
    dashboardData === undefined ||
    (dashboardData !== null && events === undefined)
  ) {
    return <Skeleton className="h-96 w-full" />;
  }

  if (dashboardData === null) {
    return (
      <p className="text-sm text-muted-foreground">
        {t("errors.permissionDenied")}
      </p>
    );
  }

  return (
    <div className="flex w-full min-w-0 flex-col xl:h-[calc(100svh-var(--header-height)-2rem)]">
      <div className="flex min-h-0 flex-col gap-4 xl:flex-1">
        <div className="grid gap-5 xl:min-h-0 xl:flex-1 xl:grid-cols-[minmax(0,1fr)_360px]">
          <div className="contents xl:grid xl:min-h-0 xl:grid-rows-[minmax(260px,280px)_minmax(0,1fr)] xl:gap-4">
            <Card className="contents xl:relative xl:flex xl:min-h-0 xl:flex-col xl:justify-center xl:gap-0 xl:rounded-[2rem] xl:border-0 xl:py-0 xl:shadow-md xl:ring-1 xl:ring-border/80">
              <CardContent className="contents xl:grid xl:w-full xl:grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)] xl:grid-rows-[auto_1fr] xl:gap-x-5 xl:gap-y-3 xl:p-4">
                <div
                  className={cn(
                    STACKED_CARD_STYLES,
                    "order-1 min-w-0 xl:contents",
                  )}
                >
                  <div className="flex min-w-0 flex-col justify-center gap-2 xl:col-start-1 xl:row-start-1">
                    <div className="relative flex w-full items-center justify-start gap-3 text-left sm:gap-4">
                      <div className="flex shrink-0 flex-col items-center gap-2">
                        <div className="relative h-16 w-16 shrink-0 overflow-hidden rounded-full border-[4px] border-warning bg-primary/10 shadow-inner sm:h-20 sm:w-20">
                          <Avatar className="h-full w-full rounded-none">
                            {avatarUrl && (
                              <AvatarImage
                                src={avatarUrl}
                                alt={displayName}
                                className="object-cover"
                              />
                            )}
                            <AvatarFallback className="rounded-none bg-gradient-to-br from-primary to-secondary">
                              <span className="text-3xl font-bold text-primary-foreground">
                                {displayName.charAt(0).toUpperCase()}
                              </span>
                            </AvatarFallback>
                          </Avatar>
                        </div>
                        {editableStudentOrgId && (
                          <div className="absolute right-0 top-0 flex justify-center xl:static">
                            <UserDialog
                              user={studentProfile}
                              defaultRole="student"
                              allowedRoles={["student"]}
                              scope={{
                                orgType: "campus",
                                orgId: editableStudentOrgId,
                              }}
                              hideRole
                              onDeleted={() =>
                                router.replace(`${basePath}/students`)
                              }
                              trigger={
                                <Button
                                  type="button"
                                  size="xs"
                                  className="h-6 text-xs"
                                >
                                  <Pencil
                                    className="size-3"
                                    aria-hidden="true"
                                  />
                                  {t("student.edit")}
                                </Button>
                              }
                            />
                          </div>
                        )}
                      </div>
                      <div
                        className={cn(
                          "min-w-0 flex-1 xl:flex-initial",
                          editableStudentOrgId && "pr-24 sm:pr-28 xl:pr-0",
                        )}
                      >
                        <h2 className="max-w-full text-balance text-lg font-bold leading-snug text-foreground">
                          {displayName}
                        </h2>
                        <p className="mt-1 text-sm font-medium text-muted-foreground">
                          {gradeLabel}
                        </p>
                        {presence !== undefined && (
                          <div>
                            {presence?.online ? (
                              <Badge
                                variant="outline"
                                className="gap-1.5 rounded-full border-0 bg-success/10 px-2.5 py-1 text-xs font-semibold text-success"
                              >
                                {presenceBadgeContent}
                              </Badge>
                            ) : (
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <button
                                    type="button"
                                    className={cn(
                                      badgeVariants({ variant: "outline" }),
                                      "gap-1.5 rounded-full border-0 bg-muted px-2.5 py-1 text-xs font-semibold text-muted-foreground hover:bg-muted/80",
                                    )}
                                  >
                                    {presenceBadgeContent}
                                  </button>
                                </TooltipTrigger>
                                <TooltipContent side="bottom" sideOffset={6}>
                                  <UserPresenceText status={presence} />
                                </TooltipContent>
                              </Tooltip>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="mt-5 min-w-0 xl:col-start-1 xl:row-start-2 xl:mt-0 xl:self-center">
                    <StudentAttendanceSummary
                      counts={attendanceCounts}
                      verifiedSessions={verifiedSessions}
                      pendingVerification={pendingVerification}
                      loadPendingOnDemand
                      courses={classStats.map((classStat) => ({
                        classId: classStat.classId,
                        className: classStat.className,
                      }))}
                      studentId={studentId}
                      studentName={displayName}
                      orgSlug={orgSlug}
                      hasProfileAction={Boolean(editableStudentOrgId)}
                      compact
                    />
                  </div>
                </div>

                <div
                  className={cn(
                    STACKED_CARD_STYLES,
                    "relative order-3 min-w-0 xl:col-start-2 xl:row-span-2 xl:row-start-1 xl:order-none xl:pl-5",
                  )}
                >
                  <Separator
                    orientation="vertical"
                    className="absolute inset-y-0 left-0 hidden xl:block"
                  />
                  <StudentPendingTasks
                    courses={dashboardData?.classes.map((item) => ({
                      classId: item.classId,
                      className: item.className,
                      timeZone: item.timeZone,
                      curriculumIconKey: item.curriculumIconKey,
                    }))}
                    now={roundedNow}
                    orgSlug={orgSlug}
                    studentId={studentId}
                  />
                </div>
              </CardContent>
            </Card>

            <section className="relative isolate order-4 flex min-h-0 flex-col overflow-hidden rounded-[2rem] bg-card p-5 shadow-md ring-1 ring-border/80 after:pointer-events-none after:absolute after:inset-x-0 after:top-0 after:z-10 after:hidden after:h-20 after:bg-gradient-to-b after:from-card after:via-card/90 after:to-card/0 after:content-[''] xl:order-none xl:min-h-0 xl:after:block">
              <div className="relative z-20">
                <h2 className="text-xl font-bold text-foreground">
                  {t("student.myClasses")}
                </h2>
              </div>
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-16 right-0 z-20 w-12 bg-gradient-to-l from-card via-card/85 to-transparent xl:hidden"
              />
              <div className="relative z-0 mt-2 grid auto-cols-[minmax(220px,82%)] grid-flow-col gap-3 overflow-x-auto overscroll-x-contain pb-2 pr-8 snap-x snap-mandatory sm:auto-cols-[minmax(260px,48%)] lg:auto-cols-[minmax(280px,32%)] xl:min-h-0 xl:flex-1 xl:auto-cols-auto xl:grid-flow-row xl:grid-cols-2 xl:content-start xl:overflow-x-hidden xl:overflow-y-auto xl:overscroll-contain xl:pb-0 xl:pr-1 xl:snap-none xl:[scrollbar-gutter:stable]">
                {classStats.length === 0 ? (
                  <div className="col-span-full flex h-full min-h-32 flex-col items-center justify-center rounded-2xl border border-dashed text-center text-muted-foreground">
                    <GraduationCap className="mb-2 h-8 w-8 opacity-60" />
                    <p className="px-4 text-sm font-medium">
                      {t("student.noClassesEnrolled")}
                    </p>
                  </div>
                ) : (
                  classStats.map((classItem, index) => (
                    <div
                      key={classItem.classId}
                      className={cn(
                        "relative min-h-[76px] scroll-ml-1 snap-start overflow-hidden rounded-2xl border px-4 py-3 pl-5 shadow-sm transition-colors before:absolute before:inset-y-3 before:left-0 before:w-1 before:rounded-r-full hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                        COURSE_CARD_ACCENTS[index % COURSE_CARD_ACCENTS.length],
                      )}
                    >
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                        <Link
                          href={`/${orgSlug}/classes/${classItem.classId}`}
                          aria-label={classItem.className}
                          className="flex min-w-[min(100%,16rem)] flex-1 items-center gap-3 after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
                        >
                          <CurriculumIcon
                            iconKey={classItem.curriculumIconKey}
                            className="size-11 shrink-0"
                            size={44}
                          />
                          <div className="min-w-0 flex-1">
                            <p className="break-words text-sm font-semibold text-foreground">
                              {classItem.className}
                            </p>
                            <p className="break-words text-xs text-muted-foreground">
                              {classItem.teacher.fullName}
                            </p>
                          </div>
                        </Link>
                        <div className="relative z-10 ml-auto flex shrink-0 items-center gap-0">
                          {classItem.canViewPrerecordedProgress && (
                            <PrerecordedProgressReport
                              key={`${studentId}:${classItem.classId}`}
                              course={classItem}
                              studentId={studentId}
                              orgSlug={orgSlug}
                            />
                          )}
                          {classItem.abekaProgress && (
                            <AbekaProgressButton
                              classId={classItem.classId}
                              timeZone={classItem.timeZone}
                              progress={classItem.abekaProgress}
                              studentId={studentId}
                              orgSlug={orgSlug}
                            />
                          )}
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </section>
          </div>

          <aside className="order-2 grid xl:order-none xl:min-h-0">
            <NextClassPanel
              nextClass={
                focusedEvent
                  ? {
                      id: focusedEvent.occurrenceId,
                      title: focusedEvent.title,
                      start: focusedEvent.start,
                      end: focusedEvent.end,
                      status: focusedEvent.status,
                      isLive: focusedEvent.isLive,
                      sessionType: "live",
                    }
                  : nextLesson
                    ? {
                        id: nextLesson.scheduleId,
                        title: nextLesson.className || nextLesson.title,
                        start: nextLesson.start,
                        end: nextLesson.end,
                        status: nextLesson.status,
                        isLive: nextLesson.isLive,
                        sessionType: nextLesson.sessionType ?? "live",
                      }
                    : null
              }
              heading={focusedEvent ? t("events.nextSession") : undefined}
              showProviderBadge={!focusedEvent}
            >
              {laterTodayLessons.length > 0 ? (
                <NextClassPreview
                  label={t("student.today.laterToday")}
                  items={laterTodayLessons.map((lesson) => ({
                    id: lesson.scheduleId,
                    title: lesson.className || lesson.title,
                    meta: format(lesson.start, "h:mm a", {
                      locale: currentDateLocale,
                    }),
                    sessionType: lesson.sessionType ?? "live",
                  }))}
                />
              ) : (
                nextLesson &&
                !focusedEvent && (
                  <p className="mt-4 rounded-full bg-card/75 px-4 py-2 text-sm font-semibold text-foreground/75">
                    {t("student.today.doneForToday")}
                  </p>
                )
              )}
            </NextClassPanel>
          </aside>
        </div>
      </div>
    </div>
  );
}
