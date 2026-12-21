"use client";
import { isCourseTeacher } from "@/convex/model/courseAssignments";

import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import Image from "next/image";
import {
  ArchiveRestore,
  BookOpen,
  Calendar as CalendarIcon,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  LoaderCircle,
  Pencil,
  LayoutList,
  ClipboardCheck,
  Users,
} from "lucide-react";

import { StudentManager } from "@/components/teaching/classes/student-manager";
import { Button } from "@/components/ui/button";
import { useParams, useSearchParams } from "next/navigation";
import { Link, useRouter } from "@/i18n/navigation";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useMemo, useRef, useState } from "react";
import { useStaffAccess } from "@/hooks/use-staff-access";
import { useCurrentMinute } from "@/hooks/use-current-minute";
import { useRetainedQueryResult } from "@/hooks/use-retained-query-result";
import { CurriculumIcon } from "@/components/teaching/curriculums/curriculum-icon";
import { ClassOverviewSidebar } from "@/components/teaching/classes/class-overview-sidebar";
import { LESSON_STATUS_STYLES } from "@/components/teaching/classes/lesson-status-styles";
import {
  NextClassPanel,
  NextClassPreview,
} from "@/components/schedule/next-class-panel";
import { RocketLaunchButtonContent } from "@/components/student/rocket-transition";
import { PastClassesPanel } from "@/components/teaching/classes/past-classes-panel";
import { toast } from "sonner";
import type { CurriculumLessonProgress } from "@/lib/course-progress";
import { getExternalClassPlatform } from "@/lib/class-session";
import { getCalendarEventPrimaryAction } from "@/lib/calendar-event-action";
import { CourseTasksTab } from "@/components/teaching/classes/course-tasks-tab";
import { CourseRecordedClasses } from "@/components/teaching/classes/course-recorded-classes";
import { CourseGradebook } from "@/components/teaching/classes/course-gradebook";
import { gradebookEditsSaved } from "@/components/teaching/classes/course-gradebook-edits";
import { CourseStudentGradebook } from "@/components/teaching/classes/course-student-gradebook";
import { CourseNotebook } from "@/components/whiteboard/course-notebook";
import {
  PrerecordedIndicator,
  SessionPrerecordedControl,
  SessionPrerecordedDialog,
} from "@/components/classroom/session-prerecorded-control";

const ITEMS_PER_PAGE = 10;

const classTabTriggerClassName =
  "relative mr-3 flex-none shrink-0 gap-1.5 rounded-lg text-sm font-medium text-muted-foreground shadow-none hover:bg-muted/60 hover:text-foreground data-[state=active]:bg-transparent data-[state=active]:text-foreground data-[state=active]:shadow-none after:pointer-events-none after:absolute after:inset-x-2 after:-bottom-[11px] after:h-0.5 after:rounded-full after:bg-transparent data-[state=active]:after:bg-secondary md:text-base";

export default function ClassDetailPage() {
  const t = useTranslations();
  const locale = useLocale();
  const router = useRouter();
  const params = useParams();
  const searchParams = useSearchParams();
  const classId = params.classId as Id<"classes">;
  const [activeTab, setActiveTab] = useState("schedule");
  const [linkedTaskId, setLinkedTaskId] = useState<Id<"courseTasks">>();
  const [isLaunchingClassroom, setIsLaunchingClassroom] = useState(false);
  const [isRestoringChat, setIsRestoringChat] = useState(false);
  const [prerecordedSession, setPrerecordedSession] = useState<{
    classId: Id<"classes">;
    scheduleId: Id<"classSchedule">;
  } | null>(null);
  if (prerecordedSession && prerecordedSession.classId !== classId) {
    setPrerecordedSession(null);
  }
  const tabsRef = useRef<HTMLDivElement>(null);
  const orgSlug = (params.orgSlug as string) || "system";
  const { access } = useStaffAccess();
  const queryNow = useCurrentMinute();
  const canManageClass = access?.canManageCampus ?? false;
  const canViewCurriculumSettings = access?.canViewInstitutionSettings ?? false;

  const [roadmapPage, setRoadmapPage] = useState(1);

  const classData = useQuery(api.classes.get, { id: classId });
  const currentUser = useQuery(api.users.getCurrentUser);
  const canManageActivities =
    canManageClass ||
    Boolean(classData && isCourseTeacher(classData, currentUser?._id));
  const gradebookView = canManageActivities
    ? "teacher"
    : currentUser && classData?.students?.includes(currentUser._id)
      ? "student"
      : null;
  const showGradebook = gradebookView !== null;
  const pendingTaskResult = useQuery(api.courseTasks.listMyPending, {
    classIds: [classId],
    now: queryNow,
  });
  const pendingTasks = useRetainedQueryResult(pendingTaskResult, classId);
  const setArchived = useMutation(api.courseChatMessages.setArchived);

  const curriculumProgress = useQuery(api.lessons.getClassCurriculumProgress, {
    classId,
  });

  const scheduleResult = useQuery(api.schedule.getMySchedule, {
    classId,
    now: queryNow,
    includeAttendance: false,
    includeRecordings: false,
  });
  const pastClassesResult = useQuery(api.sessionRecords.listRecent, {
    classId,
    now: queryNow,
  });
  const allScheduleItems = useRetainedQueryResult(scheduleResult, classId);
  const pastClasses = useRetainedQueryResult(pastClassesResult, classId);
  const classSchedule = useMemo(
    () =>
      (allScheduleItems ?? [])
        .filter((schedule) => schedule.classId === classId)
        .sort((a, b) => a.start - b.start),
    [allScheduleItems, classId],
  );
  const lessons = curriculumProgress?.lessons ?? [];

  const gradebookLink =
    showGradebook && searchParams.get("tab") === "gradebook";
  const [previousGradebookLink, setPreviousGradebookLink] = useState(false);
  if (gradebookLink !== previousGradebookLink) {
    setPreviousGradebookLink(gradebookLink);
    if (gradebookLink) setActiveTab("gradebook");
  }

  const taskId = searchParams.get("task");
  const [previousTaskId, setPreviousTaskId] = useState<
    string | null | undefined
  >();
  if (previousTaskId !== taskId) {
    setPreviousTaskId(taskId);
    setLinkedTaskId(taskId ? (taskId as Id<"courseTasks">) : undefined);
    if (taskId) {
      setActiveTab("tasks");
    }
  }

  function handleTabChange(value: string) {
    if (
      activeTab === "gradebook" &&
      value !== activeTab &&
      !gradebookEditsSaved(
        tabsRef.current,
        t("gradebook.manual.pendingChanges"),
      )
    )
      return;
    setActiveTab(value);
    const url = new URL(window.location.href);
    if (value !== "gradebook") {
      url.searchParams.delete("tab");
      url.searchParams.delete("group");
    }
    // Any tab change drops the linked activity, so a later link to the same
    // activity (for example from a Gradebook column) changes the URL again.
    if (value !== activeTab) {
      setLinkedTaskId(undefined);
      url.searchParams.delete("task");
      url.searchParams.delete("student");
    }
    if (url.href !== window.location.href)
      window.history.replaceState(null, "", url);
  }

  if (
    classData === undefined ||
    curriculumProgress === undefined ||
    allScheduleItems === undefined
  ) {
    return (
      <div className="p-6 space-y-6">
        <div className="flex items-center gap-3">
          <Skeleton className="size-16 shrink-0 rounded-lg" />
          <div className="space-y-2">
            <Skeleton className="h-8 w-64" />
            <Skeleton className="h-5 w-40" />
          </div>
        </div>
        <Skeleton className="h-[400px] w-full" />
      </div>
    );
  }

  if (!classData) return <div className="p-6">{t("class.notFound")}</div>;

  const availableSchedules =
    classSchedule?.filter(
      (schedule) =>
        schedule.status !== "cancelled" &&
        (schedule.end > queryNow ||
          schedule.isLive ||
          (schedule.status === "completed" &&
            schedule.sessionStartedAt !== undefined &&
            (schedule.sessionReopenUntil ?? 0) > queryNow)),
    ) ?? [];
  const nextSchedule =
    availableSchedules.find(
      (schedule) =>
        schedule.status === "active" ||
        schedule.isLive ||
        (schedule.status === "completed" &&
          schedule.sessionStartedAt !== undefined &&
          (schedule.sessionReopenUntil ?? 0) > queryNow) ||
        (queryNow >= schedule.start && queryNow <= schedule.end),
    ) ??
    availableSchedules[0] ??
    null;
  const nextScheduleExternalPlatform = getExternalClassPlatform(
    nextSchedule?.sessionType,
  );
  const nextScheduleAction = nextSchedule
    ? getCalendarEventPrimaryAction({
        isStudent: false,
        now: queryNow,
        start: nextSchedule.start,
        end: nextSchedule.end,
        status: nextSchedule.status,
        isLive: nextSchedule.isLive,
        roomName: nextSchedule.roomName,
        sessionType: nextSchedule.sessionType,
        canLeadSession: nextSchedule.canLeadSession,
        sessionStartedAt: nextSchedule.sessionStartedAt,
        sessionReopenUntil: nextSchedule.sessionReopenUntil,
      })
    : null;
  const laterSchedules = nextSchedule
    ? availableSchedules
        .filter((schedule) => schedule.scheduleId !== nextSchedule.scheduleId)
        .slice(0, 3)
    : [];
  const totalRoadmapPages = Math.ceil((lessons?.length || 0) / ITEMS_PER_PAGE);
  function openPrerecordedSession(scheduleId: Id<"classSchedule">) {
    setPrerecordedSession({ classId, scheduleId });
  }
  function formatScheduleDate(schedule: { start: number; timeZone: string }) {
    return new Intl.DateTimeFormat(locale, {
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZone: schedule.timeZone,
    }).format(schedule.start);
  }
  const paginatedLessons =
    lessons?.slice(
      (roadmapPage - 1) * ITEMS_PER_PAGE,
      roadmapPage * ITEMS_PER_PAGE,
    ) || [];
  const showCourseProgress = activeTab === "schedule";
  const handleViewAllLessons = () => {
    setActiveTab("curriculum");
    tabsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const handleClassroomLaunchComplete = () => {
    if (!nextSchedule) return;
    router.push(`/${orgSlug}/classroom/${nextSchedule.roomName}`);
  };
  const handleRestoreChat = async () => {
    if (isRestoringChat) return;
    setIsRestoringChat(true);
    try {
      await setArchived({ classId, archived: false });
      toast.success(t("navigation.chatRestored"));
    } catch {
      toast.error(t("navigation.restoreChatError"));
    } finally {
      setIsRestoringChat(false);
    }
  };

  return (
    <div
      className={`grid gap-5 xl:min-h-[calc(100svh-var(--header-height)-2rem)] ${showCourseProgress ? "xl:grid-cols-[minmax(0,1fr)_360px]" : ""} has-[[data-quiz-active=true]]:xl:grid-cols-1 has-[[data-quiz-active=true]]:[&>aside]:hidden has-[[data-quiz-active=true]]:[&_[data-course-overview]]:hidden`}
    >
      <div className="min-w-0 space-y-6">
        {/* Header Area */}
        <header
          data-course-overview
          className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-3 sm:grid-cols-[auto_minmax(0,1fr)_auto]"
        >
          <CurriculumIcon
            iconKey={classData.curriculumIconKey}
            size={64}
            className="size-12 sm:size-16"
          />
          <div className="col-span-2 row-start-2 min-w-0 space-y-1 sm:col-span-1 sm:col-start-2 sm:row-start-1">
            <h1 className="text-2xl leading-tight font-bold tracking-tight [overflow-wrap:anywhere] sm:text-3xl">
              {classData.name}
            </h1>
            <p className="text-sm leading-relaxed text-muted-foreground [overflow-wrap:anywhere] sm:text-base">
              <span className="font-medium text-foreground">
                {classData.curriculumTitle}
              </span>
              {(classData.gradeName || classData.gradeCode) && (
                <>
                  <span aria-hidden="true"> · </span>
                  <span className="font-medium text-foreground">
                    {classData.gradeName ?? classData.gradeCode}
                  </span>
                </>
              )}
            </p>
          </div>
          <div className="col-start-2 row-start-1 flex items-center justify-end gap-2 sm:col-start-3">
            {classData.chatArchivedAt !== undefined ? (
              canManageClass ? (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={t("classroom.archivedChat")}
                      title={t("classroom.archivedChat")}
                      className="size-11 border-0 p-0 opacity-50 shadow-none hover:bg-transparent sm:size-10"
                    >
                      <Image
                        src="/chat-icon.svg"
                        alt=""
                        width={36}
                        height={36}
                        aria-hidden="true"
                        className="size-9 object-contain grayscale"
                      />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem
                      disabled={isRestoringChat}
                      onSelect={() => void handleRestoreChat()}
                    >
                      {isRestoringChat ? (
                        <LoaderCircle className="animate-spin" />
                      ) : (
                        <ArchiveRestore />
                      )}
                      {t("navigation.unarchiveChat")}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : (
                <Button
                  variant="ghost"
                  size="icon"
                  disabled
                  aria-label={t("classroom.archivedChat")}
                  title={t("classroom.archivedChat")}
                  className="size-11 border-0 p-0 opacity-50 shadow-none sm:size-10"
                >
                  <Image
                    src="/chat-icon.svg"
                    alt=""
                    width={36}
                    height={36}
                    aria-hidden="true"
                    className="size-9 object-contain grayscale"
                  />
                </Button>
              )
            ) : (
              <Button
                asChild
                variant="ghost"
                size="icon"
                className="size-11 border-0 p-0 shadow-none hover:bg-transparent sm:size-10"
              >
                <Link
                  href={`/${orgSlug}/chats/${classData._id}`}
                  aria-label={t("classroom.courseChat")}
                  title={t("classroom.courseChat")}
                >
                  <Image
                    src="/chat-icon.svg"
                    alt=""
                    width={36}
                    height={36}
                    aria-hidden="true"
                    className="size-9 object-contain"
                  />
                </Link>
              </Button>
            )}
            {canManageClass && (
              <Button asChild className="max-sm:size-11 max-sm:p-0">
                <Link
                  href={`/${orgSlug}/classes/new?edit=${classData._id}`}
                  aria-label={t("class.edit")}
                >
                  <Pencil className="size-4" aria-hidden="true" />
                  <span className="hidden sm:inline">{t("class.edit")}</span>
                </Link>
              </Button>
            )}
          </div>
        </header>

        <div ref={tabsRef} className="w-full min-w-0">
          <Tabs
            value={activeTab}
            onValueChange={handleTabChange}
            className="w-full"
          >
            <div data-course-overview className="mb-2 overflow-x-auto">
              <TabsList className="relative z-10 mb-0 flex h-auto min-h-9 w-full justify-start rounded-none border-b border-border/70 bg-transparent p-0 pb-2.5 text-foreground">
                <TabsTrigger
                  value="schedule"
                  className={classTabTriggerClassName}
                >
                  <CalendarIcon className="size-4" aria-hidden="true" />
                  {t("schedule.sessions")} ({classSchedule?.length || 0})
                </TabsTrigger>
                <TabsTrigger
                  value="notebook"
                  className={classTabTriggerClassName}
                >
                  <BookOpen className="size-4" aria-hidden="true" />
                  {t("courseNotebook.tab")}
                </TabsTrigger>
                <TabsTrigger value="tasks" className={classTabTriggerClassName}>
                  <LayoutList className="size-4" aria-hidden="true" />
                  {t("courseTasks.tab")}
                  {pendingTasks && pendingTasks.length > 0 && (
                    <>
                      <span
                        className="size-2 shrink-0 rounded-full bg-destructive"
                        aria-hidden="true"
                      />
                      <span className="sr-only">
                        {t("courseTasks.pendingIndicator")}
                      </span>
                    </>
                  )}
                </TabsTrigger>
                {showGradebook && (
                  <TabsTrigger
                    value="gradebook"
                    className={classTabTriggerClassName}
                  >
                    <ClipboardCheck className="size-4" aria-hidden="true" />
                    {t("gradebook.tab")}
                  </TabsTrigger>
                )}
                <TabsTrigger
                  value="curriculum"
                  className={classTabTriggerClassName}
                >
                  <BookOpen className="size-4" aria-hidden="true" />
                  {t("navigation.curriculum")}
                </TabsTrigger>
                <TabsTrigger
                  value="students"
                  className={classTabTriggerClassName}
                >
                  <Users className="size-4" aria-hidden="true" />
                  {t("navigation.students")} ({classData.students.length})
                </TabsTrigger>
              </TabsList>
            </div>

            {/* --- SCHEDULE TAB --- */}
            <TabsContent value="schedule" className="mt-0 space-y-5">
              <NextClassPanel
                nextClass={
                  nextSchedule
                    ? {
                        id: nextSchedule.scheduleId,
                        title: formatScheduleDate(nextSchedule),
                        start: nextSchedule.start,
                        end: nextSchedule.end,
                        status: nextSchedule.status,
                        isLive: nextSchedule.isLive,
                        sessionType: nextSchedule.sessionType ?? "live",
                      }
                    : null
                }
                action={
                  nextSchedule && nextScheduleExternalPlatform ? (
                    <Button
                      asChild
                      className="mt-4 h-10 rounded-full bg-info px-6 text-sm font-bold text-info-foreground shadow-lg hover:bg-info/90 xl:mt-5 xl:h-11 xl:px-8 xl:text-base"
                    >
                      <a
                        href={nextScheduleExternalPlatform.url}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {t("classroom.goToPlatform", {
                          platform: nextScheduleExternalPlatform.name,
                        })}
                        <ExternalLink className="size-4" aria-hidden="true" />
                      </a>
                    </Button>
                  ) : nextSchedule && nextScheduleAction ? (
                    <Button
                      type="button"
                      onClick={() => {
                        if (!isLaunchingClassroom) {
                          setIsLaunchingClassroom(true);
                        }
                      }}
                      aria-busy={isLaunchingClassroom}
                      className="group relative mt-4 h-10 overflow-hidden rounded-full bg-info px-6 text-sm font-bold text-info-foreground shadow-lg hover:bg-info/90 xl:mt-5 xl:h-11 xl:px-8 xl:text-base"
                    >
                      <RocketLaunchButtonContent
                        label={t(
                          nextScheduleAction === "reopen-live"
                            ? "classroom.reopenClass"
                            : nextScheduleAction === "start-live"
                              ? "classroom.startClass"
                              : "dashboard.enterLive",
                        )}
                        isLaunching={isLaunchingClassroom}
                        onComplete={handleClassroomLaunchComplete}
                      />
                    </Button>
                  ) : undefined
                }
                layout={laterSchedules.length > 0 ? "split" : "stacked"}
                headerAction={
                  nextSchedule &&
                  (nextSchedule.canManagePrerecorded ||
                    nextSchedule.hasPrerecorded) ? (
                    <div className="flex items-center gap-2">
                      {nextSchedule.hasPrerecorded &&
                        !nextSchedule.canManagePrerecorded && (
                          <PrerecordedIndicator />
                        )}
                      <SessionPrerecordedControl
                        scheduleId={nextSchedule.scheduleId}
                        canManage={nextSchedule.canManagePrerecorded}
                        hasPrerecorded={nextSchedule.hasPrerecorded}
                        onOpen={openPrerecordedSession}
                        iconOnly
                      />
                    </div>
                  ) : undefined
                }
              >
                <NextClassPreview
                  label={t("schedule.upcoming")}
                  className="md:mt-0 md:h-full md:max-w-none xl:mt-0"
                  headerAction={
                    <Link
                      href={`/${orgSlug}/calendar?classId=${classId}`}
                      className="shrink-0 rounded-sm text-xs font-semibold text-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                    >
                      {t("navigation.calendar")}
                    </Link>
                  }
                  items={laterSchedules.map((schedule) => ({
                    id: schedule.scheduleId,
                    meta: formatScheduleDate(schedule),
                    sessionType: schedule.sessionType ?? "live",
                    hasPrerecorded: schedule.hasPrerecorded,
                    action: (
                      <SessionPrerecordedControl
                        scheduleId={schedule.scheduleId}
                        canManage={schedule.canManagePrerecorded}
                        hasPrerecorded={schedule.hasPrerecorded}
                        onOpen={openPrerecordedSession}
                        iconOnly
                      />
                    ),
                  }))}
                />
              </NextClassPanel>
              <PastClassesPanel sessions={pastClasses} />
              <CourseRecordedClasses classId={classId} />
            </TabsContent>

            {/* --- CURRICULUM TAB --- */}
            <TabsContent value="curriculum" className="mt-0">
              <CurriculumOverview
                lessons={paginatedLessons}
                totalLessons={lessons.length}
                curriculumId={classData.curriculumId}
                orgSlug={orgSlug}
                canViewCurriculumSettings={canViewCurriculumSettings}
                currentPage={roadmapPage}
                totalPages={totalRoadmapPages}
                onPageChange={setRoadmapPage}
              />
            </TabsContent>

            {/* --- STUDENTS TAB --- */}
            <TabsContent value="tasks" className="mt-0">
              <CourseTasksTab
                classId={classId}
                canManage={canManageActivities}
                timeZone={
                  classData.timeZone ??
                  Intl.DateTimeFormat().resolvedOptions().timeZone ??
                  "UTC"
                }
                initialTaskId={linkedTaskId}
              />
            </TabsContent>

            {showGradebook && (
              <TabsContent value="gradebook" className="mt-0">
                {gradebookView === "teacher" ? (
                  <CourseGradebook
                    key={classId}
                    classId={classId}
                    canManageClass={canManageClass}
                  />
                ) : (
                  <CourseStudentGradebook
                    key={`${classId}:${searchParams.get("group") ?? ""}`}
                    classId={classId}
                    initialGroupId={searchParams.get("group") ?? undefined}
                  />
                )}
              </TabsContent>
            )}

            <TabsContent value="notebook" className="mt-0">
              {activeTab === "notebook" && (
                <CourseNotebook key={classId} classId={classId} />
              )}
            </TabsContent>
            <TabsContent value="students" className="mt-0">
              <StudentManager
                classId={classId}
                canManage={canManageClass}
                canViewProfiles={canManageActivities}
              />
            </TabsContent>
          </Tabs>
        </div>
      </div>

      {showCourseProgress && (
        <ClassOverviewSidebar
          lessons={lessons}
          progress={
            curriculumProgress ?? {
              totalLessons: 0,
              taughtLessons: 0,
              pendingLessons: 0,
              percentage: 0,
            }
          }
          onViewAllLessons={handleViewAllLessons}
        />
      )}
      {/* Keep uploads mounted when the clock moves a session between cards. */}
      {prerecordedSession && prerecordedSession.classId === classId && (
        <SessionPrerecordedDialog
          key={prerecordedSession.scheduleId}
          scheduleId={prerecordedSession.scheduleId}
          onOpenChange={(open) => {
            if (!open) setPrerecordedSession(null);
          }}
        />
      )}
    </div>
  );
}

function CurriculumOverview({
  lessons,
  totalLessons,
  curriculumId,
  orgSlug,
  canViewCurriculumSettings,
  currentPage,
  totalPages,
  onPageChange,
}: {
  lessons: CurriculumLessonProgress[];
  totalLessons: number;
  curriculumId: Id<"curriculums">;
  orgSlug: string;
  canViewCurriculumSettings: boolean;
  currentPage: number;
  totalPages: number;
  onPageChange: React.Dispatch<React.SetStateAction<number>>;
}) {
  const t = useTranslations();
  const format = useFormatter();

  return (
    <div>
      <div>
        <div className="flex flex-col sm:flex-row justify-between">
          <div className="space-y-1">
            <h2 className="text-lg font-semibold">
              {t("navigation.curriculum")}
            </h2>
            <p className="text-sm text-muted-foreground">
              {t("class.curriculumReadOnlyDescription")}
            </p>
          </div>
          {canViewCurriculumSettings && (
            <Button
              variant="outline"
              size="sm"
              className="justify-start bg-background"
              asChild
            >
              <Link
                href={`/${orgSlug}/settings/curriculums?curriculumId=${curriculumId}`}
              >
                {t("class.manageCurriculumInSection")}
              </Link>
            </Button>
          )}
        </div>
      </div>
      <div className="space-y-4 pt-2">
        {totalLessons === 0 ? (
          <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
            {t("lesson.noLessonsForCurriculum")}
          </div>
        ) : (
          <ItemGroup className="gap-3">
            {lessons.map((lesson) => {
              return (
                <Item key={lesson._id} variant="outline" className="bg-sidebar">
                  <ItemMedia
                    variant="icon"
                    className={`rounded-full border-0 font-bold ${LESSON_STATUS_STYLES[lesson.status].indicator}`}
                  >
                    {lesson.order}
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle className="flex-wrap text-base">
                      <span>{lesson.title}</span>
                      <Badge
                        variant="outline"
                        className={LESSON_STATUS_STYLES[lesson.status].badge}
                      >
                        {t(
                          lesson.status === "taught"
                            ? "class.lessonTaught"
                            : "class.lessonPending",
                        )}
                      </Badge>
                    </ItemTitle>
                    <ItemDescription>
                      {lesson.description || t("common.noDescription")}
                    </ItemDescription>
                    {lesson.lastTaughtAt !== undefined && (
                      <p className="text-xs text-muted-foreground">
                        {t("class.lessonTaughtDetails", {
                          count: lesson.sessionCount,
                          date: format.dateTime(lesson.lastTaughtAt, {
                            dateStyle: "medium",
                          }),
                        })}
                      </p>
                    )}
                  </ItemContent>
                </Item>
              );
            })}
          </ItemGroup>
        )}

        {totalPages > 1 && (
          <div className="flex items-center justify-center gap-4 pt-4 border-t border-border/50">
            <Button
              variant="outline"
              size="icon"
              onClick={() => onPageChange((p) => Math.max(1, p - 1))}
              disabled={currentPage === 1}
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <span className="text-sm font-medium text-muted-foreground">
              {currentPage} / {totalPages}
            </span>
            <Button
              variant="outline"
              size="icon"
              onClick={() => onPageChange((p) => Math.min(totalPages, p + 1))}
              disabled={currentPage === totalPages}
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
