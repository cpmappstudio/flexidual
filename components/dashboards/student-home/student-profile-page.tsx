"use client";

import { useState } from "react";
import dynamic from "next/dynamic";
import { useQuery } from "convex/react";
import {
  BookOpen,
  ClipboardCheck,
  LayoutList,
  Pencil,
  UserCheck,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { UserPresenceText } from "@/components/presence/user-presence";
import { gradebookContrast } from "@/components/teaching/classes/course-student-gradebook";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/convex/_generated/api";
import { useOrgBasePath } from "@/hooks/use-org-base-path";
import { useRetainedQueryResult } from "@/hooks/use-retained-query-result";
import { useRouter } from "@/i18n/navigation";
import { cn } from "@/lib/utils";
import { ActivitiesTab } from "./activities-tab";
import { AttendanceTab } from "./attendance-tab";
import { CoursesTab } from "./courses-tab";
import { GradeReportDialog } from "./grade-report-dialog";
import {
  findReport,
  GradeReports,
  needsReport,
  type OpenGradeReport,
} from "./grade-reports";
import { GradesTab } from "./grades-tab";
import {
  bandButton,
  bandTitle,
  DayRoute,
  HomeBand,
  useDaySteps,
} from "./home-band";
import { HomeTabs, type HomeTab } from "./home-tabs";
import { nextClassByCourse, planStudentDay } from "./student-day";
import { capitalize, useDayLabels } from "./use-day-labels";
import { useStudentHome } from "./use-student-home";

const UserDialog = dynamic(() =>
  import("@/components/admin/users/user-dialog").then(
    (module) => module.UserDialog,
  ),
);

/** A student's page as administration and the student's teachers see it. */
export default function StudentProfilePage({
  studentId,
}: {
  studentId: string;
}) {
  const t = useTranslations("studentHome");
  const staffT = useTranslations("studentHome.staff");
  const common = useTranslations();
  const router = useRouter();
  const basePath = useOrgBasePath();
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
  } = useStudentHome(studentId);
  const labels = useDayLabels(now);
  const [tab, setTab] = useState<string>();
  const [openReport, setOpenReport] = useState<OpenGradeReport>();
  const target = { studentId, orgSlug };
  const schedule = useRetainedQueryResult(
    useQuery(api.student.getStudentDashboardSchedule, {
      ...target,
      from: dayStart,
      to: dayEnd,
    }),
    `${orgSlug}:${studentId}`,
  );
  const toGrade = useQuery(api.courseTasks.listStudentToGrade, target);
  const presence = useQuery(api.presence.studentProfile, target);
  const storedAvatarUrl = useQuery(
    api.users.getAvatarUrl,
    dashboard?.student.avatarStorageId
      ? { storageId: dashboard.student.avatarStorageId }
      : "skip",
  );
  const day = planStudentDay(schedule ?? [], [], now);
  const steps = useDaySteps({ day, events, courses, now, timeZone, orgSlug });

  if (dashboard === null)
    return (
      <p className="text-sm text-muted-foreground">
        {common("errors.permissionDenied")}
      </p>
    );
  if (
    !dashboard ||
    !schedule ||
    !later ||
    !grades ||
    !reports ||
    !reviewed ||
    !tasks ||
    !toGrade
  )
    return <Skeleton className="h-96 w-full" />;

  const { student, overall, canEdit } = dashboard;
  const openCut = openReport && findReport(reports, openReport);
  // Whoever manages the campus sees every course; a teacher, only their own.
  const isTeacher = !canEdit;
  const avatarUrl = storedAvatarUrl || student.imageUrl;
  const grade =
    student.gradeName ??
    (student.grade && `${common("student.grade")} ${student.grade}`);

  const activities: HomeTab = {
    value: "activities",
    label: common("courseTasks.tab"),
    icon: LayoutList,
    dot: isTeacher && toGrade.length > 0 && staffT("toGradeDot"),
    content: (
      <ActivitiesTab
        tasks={tasks}
        reviewed={reviewed}
        courses={courses}
        now={now}
        orgSlug={orgSlug}
        staff={{
          studentId,
          studentName: student.firstName || student.fullName,
          toGrade,
          isTeacher,
        }}
      />
    ),
  };
  const reportList = reports.length > 0 && (
    <GradeReports reports={reports} now={now} staff onOpen={setOpenReport} />
  );
  const gradesTab: HomeTab = {
    value: "grades",
    label: t(reports.length ? "gradesAndReports" : "grades"),
    icon: ClipboardCheck,
    dot: reports.some((cut) => needsReport(cut, now)) && staffT("reportDot"),
    content: (
      <GradesTab grades={grades} courses={courses} orgSlug={orgSlug} staff>
        {reportList}
      </GradesTab>
    ),
    withoutCourses: reportList,
  };
  const tabs: HomeTab[] = [
    ...(isTeacher ? [activities, gradesTab] : [gradesTab, activities]),
    {
      value: "attendance",
      label: common("student.attendance"),
      icon: UserCheck,
      dot: overall.pendingVerification > 0 && staffT("toVerifyDot"),
      content: (
        <AttendanceTab
          courses={courses}
          counts={overall.attendanceCounts}
          total={overall.verifiedSessions}
          pendingVerification={overall.pendingVerification}
          studentName={student.fullName}
          orgSlug={orgSlug}
          staff={{
            studentId,
            isTeacher,
            now,
          }}
        />
      ),
    },
    {
      value: "courses",
      label: common("navigation.classes"),
      icon: BookOpen,
      content: (
        <CoursesTab
          courses={courses}
          nextClasses={nextClassByCourse(day.lessons, later, now)}
          now={now}
          timeZone={timeZone}
          orgSlug={orgSlug}
          staff={{ studentId, isTeacher }}
        />
      ),
    },
  ];

  return (
    <div className={cn("-mx-4 -mt-4 min-w-0", gradebookContrast)}>
      <HomeBand
        picture={
          <Avatar
            className={cn(
              "size-16 border-3 border-secondary bg-white sm:size-24",
              canEdit && "sm:row-span-2",
            )}
          >
            {avatarUrl && <AvatarImage src={avatarUrl} alt="" />}
            <AvatarFallback className="bg-white text-3xl font-bold text-primary sm:text-4xl">
              {student.fullName.charAt(0).toUpperCase()}
            </AvatarFallback>
          </Avatar>
        }
        text={
          <>
            {grade && <p className="text-sm sm:text-base">{grade}</p>}
            <h1 title={student.fullName} className={bandTitle}>
              {student.fullName}
            </h1>
            {presence !== undefined && (
              <p className="flex items-center gap-2 text-sm text-white/90 sm:text-base">
                {presence?.online ? (
                  <>
                    <span
                      aria-hidden="true"
                      className="size-2 rounded-full bg-[color-mix(in_srgb,var(--success),white_45%)]"
                    />
                    {common("presence.online")}
                  </>
                ) : (
                  <UserPresenceText status={presence} />
                )}
              </p>
            )}
          </>
        }
        actions={
          canEdit &&
          student.orgId && (
            <UserDialog
              user={student}
              defaultRole="student"
              allowedRoles={["student"]}
              scope={{ orgType: "campus", orgId: student.orgId }}
              hideRole
              onDeleted={() => router.replace(`${basePath}/students`)}
              trigger={
                <Button type="button" variant="outline" className={bandButton}>
                  <Pencil aria-hidden="true" />
                  {common("student.edit")}
                </Button>
              }
            />
          )
        }
      >
        <DayRoute
          steps={steps}
          label={staffT("day")}
          title={
            <>
              {capitalize(labels.longDate(now, timeZone))}
              {steps.length === 0 && (
                <span className="font-normal">
                  {" · "}
                  {staffT(isTeacher ? "noOwnClasses" : "noClasses")}
                </span>
              )}
            </>
          }
        />
      </HomeBand>
      <HomeTabs
        value={tab ?? tabs[0].value}
        onValueChange={setTab}
        empty={courses.length === 0 ? staffT("noCourses") : undefined}
        tabs={tabs}
      />
      {openCut && (
        <GradeReportDialog
          cut={openCut}
          review={openReport.review}
          target={{ studentId: student._id, orgSlug }}
          studentName={student.firstName || student.fullName}
          onClose={() => setOpenReport(undefined)}
        />
      )}
    </div>
  );
}
