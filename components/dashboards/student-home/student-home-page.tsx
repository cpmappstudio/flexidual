"use client";

import { useEffect, useState } from "react";
import { usePaginatedQuery, useQuery } from "convex/react";
import { endOfDay, startOfDay } from "date-fns";
import {
  BookOpen,
  ClipboardCheck,
  LayoutList,
  UserCheck,
  type LucideIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useParams } from "next/navigation";
import { gradebookContrast } from "@/components/teaching/classes/course-student-gradebook";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  pageTabClassName,
  pageTabsListClassName,
} from "@/components/underlined-tabs";
import { api } from "@/convex/_generated/api";
import { useCurrentMinute } from "@/hooks/use-current-minute";
import { useRetainedQueryResult } from "@/hooks/use-retained-query-result";
import { useUnreadCourseChats } from "@/hooks/use-unread-course-chats";
import { cn } from "@/lib/utils";
import { ActivitiesTab } from "./activities-tab";
import { AttendanceTab } from "./attendance-tab";
import { CoursesTab } from "./courses-tab";
import { GradesTab } from "./grades-tab";
import { planStudentDay } from "./student-day";
import { StudentDayBand } from "./student-day-band";

const EVENTS_PAGE = 16;

/** Every event of the day that a scope (school or campus) shares. */
function useDayEvents(scope: "school" | "campus", from: number, to: number) {
  const { results, status, loadMore } = usePaginatedQuery(
    api.student.getStudentDashboardEvents,
    { from, to, scope },
    { initialNumItems: EVENTS_PAGE },
  );
  useEffect(() => {
    if (status === "CanLoadMore") loadMore(EVENTS_PAGE);
  }, [status, loadMore]);
  return results;
}

export default function StudentHomePage() {
  const t = useTranslations("studentHome");
  const common = useTranslations();
  const { orgSlug } = useParams<{ orgSlug: string }>();
  const now = useCurrentMinute();
  const dayStart = startOfDay(now).getTime();
  const dayEnd = endOfDay(now).getTime();
  // The day is the one on the student's own clock, as in the calendar.
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [tab, setTab] = useState<string>();

  const dashboard = useRetainedQueryResult(
    useQuery(api.student.getStudentDashboardStats, { summaryOnly: true }),
    "self",
  );
  const own = useRetainedQueryResult(
    useQuery(api.schedule.getMySchedule, {
      now: dayStart,
      from: dayStart,
      to: dayEnd,
      includeAttendance: false,
      includeRecordings: false,
    }),
    "self",
  );
  const live = useQuery(api.schedule.listAccessibleLiveClasses, {});
  const later = useRetainedQueryResult(
    useQuery(api.student.listMyNextClasses, { from: dayEnd + 1 }),
    "self",
  );
  const grades = useQuery(api.courseGradebookPublications.listMyGrades, {});
  const reviewed = useQuery(api.courseTasks.listMyReviewed, {});
  const classIds = dashboard?.classes.map((course) => course.classId);
  const tasks = useRetainedQueryResult(
    useQuery(
      api.courseTasks.listMyHomeTasks,
      classIds ? { classIds, now } : "skip",
    ),
    classIds?.join(",") ?? "loading",
  );
  const schoolEvents = useDayEvents("school", dayStart, dayEnd);
  const campusEvents = useDayEvents("campus", dayStart, dayEnd);
  const unread = useUnreadCourseChats();

  if (dashboard === null)
    return (
      <p className="text-sm text-muted-foreground">
        {common("student.noClassesEnrolled")}
      </p>
    );
  if (!dashboard || !own || !live || !later || !grades || !reviewed || !tasks)
    return <Skeleton className="h-96 w-full" />;

  const courses = dashboard.classes;
  const day = planStudentDay(own, live, now);
  const [nextClass] = [...later].sort((a, b) => a.start - b.start);
  const yearDone =
    courses.length > 0 &&
    day.lessons.length === 0 &&
    !nextClass &&
    courses.every(
      ({ classId }) => grades.find((item) => item.classId === classId)?.final,
    );
  // Today's classes come first, then the first one after today.
  const nextClasses = new Map<string, number>(
    later.map((item) => [item.classId, item.start]),
  );
  for (const lesson of [...day.lessons].reverse())
    if (
      lesson.classId &&
      lesson.status !== "cancelled" &&
      lesson.status !== "completed" &&
      lesson.end > now
    )
      nextClasses.set(lesson.classId, lesson.start);
  const quiz = tasks.pending.find(
    (task) => task.quizEndsAt !== undefined && task.quizEndsAt > now,
  );
  const tabs: {
    value: string;
    label: string;
    icon: LucideIcon;
    /** What the dot on the tab means, when it has one. */
    dot?: string | false;
  }[] = [
    {
      value: "activities",
      label: common("courseTasks.tab"),
      icon: LayoutList,
      dot: tasks.pending.length > 0 && t("pendingDot"),
    },
    { value: "grades", label: t("grades"), icon: ClipboardCheck },
    {
      value: "attendance",
      label: common("student.attendance"),
      icon: UserCheck,
    },
    {
      value: "courses",
      label: t("courses"),
      icon: BookOpen,
      dot: courses.some(({ classId }) => unread.get(classId)) && t("unreadDot"),
    },
  ];

  return (
    <div className={cn("-mx-4 -mt-4 min-w-0", gradebookContrast)}>
      <StudentDayBand
        name={dashboard.student.firstName || dashboard.student.fullName}
        now={now}
        timeZone={timeZone}
        day={day}
        events={[...schoolEvents, ...campusEvents]}
        courses={courses}
        quiz={quiz}
        nextClass={nextClass}
        yearDone={yearDone}
        orgSlug={orgSlug}
      />
      <Tabs
        value={tab ?? (yearDone ? "grades" : "activities")}
        onValueChange={setTab}
        className="gap-0"
      >
        <div className="overflow-x-auto border-b bg-card">
          <TabsList
            aria-label={t("summary")}
            className={cn(
              pageTabsListClassName,
              "mx-auto min-w-max max-w-6xl border-b-0 px-4 pt-2.5 md:px-10",
            )}
          >
            {tabs.map(({ value, label, icon: Icon, dot }) => (
              <TabsTrigger
                key={value}
                value={value}
                className={cn(pageTabClassName, "first:-ml-2")}
              >
                <Icon className="size-4" aria-hidden="true" />
                {label}
                {dot && (
                  <>
                    <span
                      className="size-2 shrink-0 rounded-full bg-destructive"
                      aria-hidden="true"
                    />
                    <span className="sr-only">{dot}</span>
                  </>
                )}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <div className="@container mx-auto w-full max-w-6xl px-4 pb-10 pt-6 md:px-10">
          {courses.length === 0 ? (
            <p className="text-muted-foreground">
              {common("student.noClassesEnrolled")}
            </p>
          ) : (
            <>
              <TabsContent value="activities">
                <ActivitiesTab
                  tasks={tasks}
                  reviewed={reviewed}
                  courses={courses}
                  now={now}
                  orgSlug={orgSlug}
                />
              </TabsContent>
              <TabsContent value="grades">
                <GradesTab
                  grades={grades}
                  courses={courses}
                  orgSlug={orgSlug}
                />
              </TabsContent>
              <TabsContent value="attendance">
                <AttendanceTab
                  courses={courses}
                  counts={dashboard.overall.attendanceCounts}
                  total={dashboard.overall.verifiedSessions}
                  studentName={dashboard.student.fullName}
                  orgSlug={orgSlug}
                />
              </TabsContent>
              <TabsContent value="courses">
                <CoursesTab
                  courses={courses}
                  nextClasses={nextClasses}
                  unread={unread}
                  now={now}
                  timeZone={timeZone}
                  orgSlug={orgSlug}
                />
              </TabsContent>
            </>
          )}
        </div>
      </Tabs>
    </div>
  );
}
