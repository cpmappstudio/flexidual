"use client";

import { useState } from "react";
import { useQuery } from "convex/react";
import { BookOpen, ClipboardCheck, LayoutList, UserCheck } from "lucide-react";
import { useTranslations } from "next-intl";
import { gradebookContrast } from "@/components/teaching/classes/course-student-gradebook";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/convex/_generated/api";
import { useRetainedQueryResult } from "@/hooks/use-retained-query-result";
import { useUnreadCourseChats } from "@/hooks/use-unread-course-chats";
import { cn } from "@/lib/utils";
import { ActivitiesTab } from "./activities-tab";
import { AttendanceTab } from "./attendance-tab";
import { CoursesTab } from "./courses-tab";
import { GradeReportDialog } from "./grade-report-dialog";
import {
  findReport,
  GradeReports,
  type OpenGradeReport,
} from "./grade-reports";
import { GradesTab } from "./grades-tab";
import { HomeTabs } from "./home-tabs";
import { nextClassByCourse, planStudentDay } from "./student-day";
import { StudentDayBand } from "./student-day-band";
import { useStudentHome } from "./use-student-home";

export default function StudentHomePage() {
  const t = useTranslations("studentHome");
  const common = useTranslations();
  const {
    orgSlug,
    now,
    dayStart,
    dayEnd,
    timeZone,
    dashboard,
    courses,
    later,
    grades,
    reports,
    reviewed,
    tasks,
    events,
  } = useStudentHome();
  const [tab, setTab] = useState<string>();
  const [openReport, setOpenReport] = useState<OpenGradeReport>();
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
  const unread = useUnreadCourseChats();

  if (dashboard === null)
    return (
      <p className="text-sm text-muted-foreground">
        {common("student.noClassesEnrolled")}
      </p>
    );
  if (
    !dashboard ||
    !own ||
    !live ||
    !later ||
    !grades ||
    !reports ||
    !reviewed ||
    !tasks
  )
    return <Skeleton className="h-96 w-full" />;

  const day = planStudentDay(own, live, now);
  const [nextClass] = [...later].sort((a, b) => a.start - b.start);
  const yearDone =
    courses.length > 0 &&
    day.lessons.length === 0 &&
    !nextClass &&
    courses.every(
      ({ classId }) => grades.find((item) => item.classId === classId)?.final,
    );
  // Reports of earlier years stay listed: only the latest year's counts here.
  const [lastFinal] = reports
    .filter((cut) => cut.isFinal)
    .sort((first, second) => second.endDate.localeCompare(first.endDate));
  const finalReport = lastFinal?.report ? lastFinal : undefined;
  const reportList = reports.length > 0 && (
    <GradeReports reports={reports} now={now} onOpen={setOpenReport} />
  );
  const openCut = openReport && findReport(reports, openReport);
  const quiz = tasks.pending.find(
    (task) => task.quizEndsAt !== undefined && task.quizEndsAt > now,
  );

  return (
    <div className={cn("-mx-4 -mt-4 min-w-0", gradebookContrast)}>
      <StudentDayBand
        name={dashboard.student.firstName || dashboard.student.fullName}
        now={now}
        timeZone={timeZone}
        day={day}
        events={events}
        courses={courses}
        quiz={quiz}
        nextClass={nextClass}
        yearDone={yearDone}
        onOpenFinalReport={
          finalReport &&
          (() => setOpenReport({ ...finalReport, review: false }))
        }
        orgSlug={orgSlug}
      />
      <HomeTabs
        value={tab ?? (yearDone ? "grades" : "activities")}
        onValueChange={setTab}
        empty={
          courses.length === 0 ? common("student.noClassesEnrolled") : undefined
        }
        tabs={[
          {
            value: "activities",
            label: common("courseTasks.tab"),
            icon: LayoutList,
            dot: tasks.pending.length > 0 && t("pendingDot"),
            content: (
              <ActivitiesTab
                tasks={tasks}
                reviewed={reviewed}
                courses={courses}
                now={now}
                orgSlug={orgSlug}
              />
            ),
          },
          {
            value: "grades",
            label: t(reports.length ? "gradesAndReports" : "grades"),
            icon: ClipboardCheck,
            content: (
              <GradesTab grades={grades} courses={courses} orgSlug={orgSlug}>
                {reportList}
              </GradesTab>
            ),
            withoutCourses: reportList,
          },
          {
            value: "attendance",
            label: common("student.attendance"),
            icon: UserCheck,
            content: (
              <AttendanceTab
                courses={courses}
                counts={dashboard.overall.attendanceCounts}
                total={dashboard.overall.verifiedSessions}
                pendingVerification={dashboard.overall.pendingVerification}
                studentName={dashboard.student.fullName}
                orgSlug={orgSlug}
              />
            ),
          },
          {
            value: "courses",
            label: t("courses"),
            icon: BookOpen,
            dot:
              courses.some(({ classId }) => unread.get(classId)) &&
              t("unreadDot"),
            content: (
              <CoursesTab
                courses={courses}
                nextClasses={nextClassByCourse(day.lessons, later, now)}
                unread={unread}
                now={now}
                timeZone={timeZone}
                orgSlug={orgSlug}
              />
            ),
          },
        ]}
      />
      {openCut?.report && (
        <GradeReportDialog
          cut={openCut}
          review={false}
          studentName={dashboard.student.fullName}
          onClose={() => setOpenReport(undefined)}
        />
      )}
    </div>
  );
}
