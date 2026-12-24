"use client";

import { useState, type ReactNode } from "react";
import { usePaginatedQuery, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useTranslations } from "next-intl";
import type { AttendanceStatus } from "@/components/attendance/attendance-status";
import { PendingSessionCloseout } from "@/components/dashboards/student-attendance-history";
import { Button } from "@/components/ui/button";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { cn } from "@/lib/utils";
import { homeLink, homeRow, HomeSection } from "./home-section";
import type { HomeCourse } from "./student-day";
import { capitalize, useDayLabels } from "./use-day-labels";

const LATEST = 3;

type PendingSession = FunctionReturnType<
  typeof api.student.listStudentPendingAttendance
>["page"][number];

function ClassRow({
  course,
  children,
  onOpen,
}: {
  course?: HomeCourse;
  children: ReactNode;
  onOpen?: () => void;
}) {
  const className = cn(homeRow, "block w-full py-3 text-left text-sm");
  const content = (
    <>
      <span className="line-clamp-2 font-bold [overflow-wrap:anywhere]">
        {course?.className}
      </span>
      {children}
    </>
  );
  return (
    <li>
      {onOpen ? (
        <button
          type="button"
          aria-haspopup="dialog"
          className={cn(className, "cursor-pointer")}
          onClick={onOpen}
        >
          {content}
        </button>
      ) : (
        <div className="py-3 text-sm">{content}</div>
      )}
    </li>
  );
}

/** Beside the attendance table: classes to verify and the latest absences. */
export function AttendanceFollowUp({
  courses,
  studentId,
  orgSlug,
  pendingVerification,
  isTeacher,
  now,
  onOpenHistory,
}: {
  courses: HomeCourse[];
  studentId: string;
  orgSlug: string;
  pendingVerification: number;
  isTeacher: boolean;
  now: number;
  onOpenHistory: (filters: {
    mode: "verified" | "pending";
    status?: AttendanceStatus;
    classId?: Id<"classes">;
  }) => void;
}) {
  const t = useTranslations("studentHome");
  const staffT = useTranslations("studentHome.staff");
  const historyT = useTranslations("student.attendanceHistory");
  const statusT = useTranslations("attendance.status");
  const labels = useDayLabels(now);
  const [closeout, setCloseout] = useState<PendingSession>();
  const target = { studentId, orgSlug };
  const pending = usePaginatedQuery(
    api.student.listStudentPendingAttendance,
    pendingVerification > 0 ? target : "skip",
    { initialNumItems: LATEST },
  );
  const absences = useQuery(api.student.listStudentAbsences, target) ?? [];
  const toVerify = pending.results.slice(0, LATEST);
  const courseOf = (classId: string) =>
    courses.find((course) => course.classId === classId);

  return (
    <>
      {(toVerify.length > 0 || absences.length > 0) && (
        <aside className="grid min-w-0 gap-8">
          {toVerify.length > 0 && (
            <div>
              <HomeSection title={staffT("toVerify")}>
                {toVerify.map((session) => {
                  const course = courseOf(session.classId);
                  return (
                    <ClassRow
                      key={session.scheduleId}
                      course={course}
                      onOpen={
                        session.canCompleteReport
                          ? () => setCloseout(session)
                          : undefined
                      }
                    >
                      <span className="block text-muted-foreground">
                        {t("dayAndTime", {
                          day: capitalize(
                            labels.longDate(session.start, session.timeZone),
                          ),
                          time: labels.time(session.start, session.timeZone),
                        })}
                      </span>
                      {!isTeacher && (
                        <span className="block text-muted-foreground">
                          {course?.teacher.fullName}
                        </span>
                      )}
                      {session.canCompleteReport && (
                        <span className={cn(homeLink, "block")}>
                          {historyT("completeRecord")}
                        </span>
                      )}
                    </ClassRow>
                  );
                })}
              </HomeSection>
              {pendingVerification > toVerify.length && (
                <Button
                  type="button"
                  variant="link"
                  aria-haspopup="dialog"
                  className={cn(homeLink, "h-11 px-0")}
                  onClick={() => onOpenHistory({ mode: "pending" })}
                >
                  {staffT("allToVerify", { count: pendingVerification })}
                </Button>
              )}
            </div>
          )}
          {absences.length > 0 && (
            <HomeSection title={staffT("absences")}>
              {absences.map((absence) => (
                <ClassRow
                  key={absence.scheduleId}
                  course={courseOf(absence.classId)}
                  onOpen={() =>
                    onOpenHistory({
                      mode: "verified",
                      status: absence.status,
                      classId: absence.classId,
                    })
                  }
                >
                  <span className="block text-muted-foreground">
                    {capitalize(
                      labels.longDate(absence.start, absence.timeZone),
                    )}
                  </span>
                  <span className="block text-muted-foreground [overflow-wrap:anywhere]">
                    {absence.excuseReason
                      ? staffT("absenceReason", {
                          status: statusT(absence.status),
                          reason: absence.excuseReason,
                        })
                      : statusT(absence.status)}
                  </span>
                </ClassRow>
              ))}
            </HomeSection>
          )}
        </aside>
      )}
      <PendingSessionCloseout
        session={closeout}
        onClose={() => setCloseout(undefined)}
      />
    </>
  );
}
