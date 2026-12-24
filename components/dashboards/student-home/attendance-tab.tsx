"use client";

import { useState, type ComponentProps } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { useFormatter, useTranslations } from "next-intl";
import {
  ATTENDANCE_STATUSES,
  type AttendanceStatus,
} from "@/components/attendance/attendance-status";
import { StudentAttendanceHistory } from "@/components/dashboards/student-attendance-history";
import { CourseGradebookTable } from "@/components/teaching/classes/course-gradebook-table";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { AttendanceFollowUp } from "./attendance-follow-up";
import { CourseName, homeCourseColumn, homeTable } from "./home-section";
import type { HomeCourse } from "./student-day";

type Counts = Record<AttendanceStatus, number>;

const STATUS_COLORS: Record<AttendanceStatus, string> = {
  present: "bg-success",
  partial: "bg-warning",
  absent: "bg-destructive",
  excused: "bg-info",
};
// The line under a count repeats its color in the bar.
const COUNT_COLORS: Record<AttendanceStatus, string> = {
  present: "decoration-success",
  partial: "decoration-warning",
  absent: "decoration-destructive",
  excused: "decoration-info",
};

/** How the classes of a row are split; the columns beside it say how many. */
function AttendanceBar({ counts }: { counts: Counts }) {
  const statusT = useTranslations("attendance.status");
  const format = useFormatter();
  const statuses = ATTENDANCE_STATUSES.filter((status) => counts[status] > 0);
  const total = statuses.reduce((sum, status) => sum + counts[status], 0);
  if (total === 0) return null;
  const shares = statuses.map((status) => ({
    status,
    label: statusT(status),
    share: format.number(counts[status] / total, {
      style: "percent",
      maximumFractionDigits: 1,
    }),
  }));
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div
          role="img"
          tabIndex={0}
          aria-label={shares
            .map(({ label, share }) => `${label} ${share}`)
            .join(", ")}
          className="flex h-6 items-center gap-0.5 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {statuses.map((status) => (
            <span
              key={status}
              style={{ flexGrow: counts[status] }}
              className={cn(
                "h-2.5 min-w-1.5 first:rounded-l-full last:rounded-r-full",
                STATUS_COLORS[status],
              )}
            />
          ))}
        </div>
      </TooltipTrigger>
      <TooltipContent className="text-sm">
        <ul className="grid gap-1">
          {shares.map(({ status, label, share }) => (
            <li key={status} className="flex items-center gap-2">
              <span
                className={cn(
                  "size-3 rounded-full border-2 border-white",
                  STATUS_COLORS[status],
                )}
                aria-hidden="true"
              />
              {label}
              <b className="ml-auto pl-3 tabular-nums">{share}</b>
            </li>
          ))}
        </ul>
      </TooltipContent>
    </Tooltip>
  );
}

export function AttendanceTab({
  courses,
  counts,
  total,
  studentName,
  orgSlug,
  staff,
}: {
  courses: HomeCourse[];
  counts: Counts;
  total: number;
  studentName: string;
  orgSlug: string;
  staff?: Pick<
    ComponentProps<typeof AttendanceFollowUp>,
    "studentId" | "pendingVerification" | "isTeacher" | "now"
  >;
}) {
  const t = useTranslations("studentHome");
  const historyT = useTranslations("student.attendanceHistory");
  const profileT = useTranslations("student.profile");
  const statusT = useTranslations("attendance.status");
  const [history, setHistory] = useState<{
    id: number;
    open: boolean;
    mode: "verified" | "pending";
    status?: AttendanceStatus;
    classId?: HomeCourse["classId"];
  }>({ id: 0, open: false, mode: "verified" });
  const openHistory = (filters: {
    mode: "verified" | "pending";
    status?: AttendanceStatus;
    classId?: HomeCourse["classId"];
  }) => setHistory(({ id }) => ({ ...filters, id: id + 1, open: true }));
  const inClassroom = courses.filter((course) => !course.externalType);

  const rows: { course?: HomeCourse; counts: Counts }[] = [
    ...(inClassroom.length > 1 ? [{ counts }] : []),
    ...inClassroom.map((course) => ({
      course,
      counts: course.stats.attendanceCounts,
    })),
  ];

  return (
    <>
      <div className="grid items-start gap-9 @3xl:gap-10 @3xl:has-[>aside]:grid-cols-[minmax(0,1fr)_19rem]">
        <div className="@container min-w-0">
          {total === 0 && !staff?.pendingVerification ? (
            <p className="text-muted-foreground">
              {profileT("noCompletedClassesYet")}
            </p>
          ) : (
            <CourseGradebookTable
              data={rows}
              paginate={false}
              scrollLabel={profileT("classAttendance")}
              caption={profileT("classAttendance")}
              className={cn(
                homeTable,
                inClassroom.length > 1 &&
                  "[&_tbody_tr:first-child]:bg-primary/5 [&_tbody_tr:first-child]:hover:bg-primary/5",
              )}
              columns={[
                {
                  id: "course",
                  header: t("course"),
                  meta: { className: homeCourseColumn },
                  cell: ({ row: { original: row } }) => (
                    <div className="grid grid-cols-1 items-center gap-x-6 @4xl:grid-cols-2">
                      {row.course ? (
                        <CourseName
                          course={row.course}
                          href={`/${orgSlug}/classes/${row.course.classId}`}
                        />
                      ) : (
                        <p className="flex min-h-11 items-center text-sm font-bold @2xl:text-base">
                          {historyT("allCourses")}
                        </p>
                      )}
                      <AttendanceBar counts={row.counts} />
                    </div>
                  ),
                },
                ...ATTENDANCE_STATUSES.map(
                  (status): ColumnDef<(typeof rows)[number]> => ({
                    id: status,
                    header: statusT(status),
                    meta: {
                      className:
                        "w-13.5 p-0 text-center last:w-15 @2xl:w-24 @2xl:last:w-24 @4xl:w-32 @4xl:last:w-32 [thead_&]:px-0!",
                    },
                    cell: ({ row: { original: row } }) => {
                      const count = row.counts[status];
                      return count === 0 ? (
                        <span className="text-muted-foreground">0</span>
                      ) : (
                        <Button
                          type="button"
                          variant="ghost"
                          aria-haspopup="dialog"
                          aria-label={t("countLabel", {
                            count,
                            status: statusT(status),
                            course:
                              row.course?.className ?? historyT("allCourses"),
                          })}
                          className={cn(
                            "h-11 min-w-12 text-base font-bold underline decoration-3 underline-offset-6 hover:bg-primary/10",
                            COUNT_COLORS[status],
                          )}
                          onClick={() =>
                            openHistory({
                              mode: "verified",
                              status,
                              classId: row.course?.classId,
                            })
                          }
                        >
                          {count}
                        </Button>
                      );
                    },
                  }),
                ),
              ]}
            />
          )}
        </div>
        {staff && (
          <AttendanceFollowUp
            {...staff}
            courses={courses}
            orgSlug={orgSlug}
            onOpenHistory={openHistory}
          />
        )}
      </div>
      <StudentAttendanceHistory
        key={history.id}
        open={history.open}
        onOpenChange={(open) => setHistory((current) => ({ ...current, open }))}
        mode={history.mode}
        initialFilter={history.status}
        initialClassId={history.classId}
        showRecordings={staff !== undefined}
        courses={inClassroom}
        studentId={staff?.studentId}
        studentName={studentName}
        orgSlug={orgSlug}
      />
    </>
  );
}
