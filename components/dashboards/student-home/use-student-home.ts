"use client";

import { useEffect, useMemo } from "react";
import { usePaginatedQuery, useQuery } from "convex/react";
import { endOfDay, startOfDay } from "date-fns";
import { useParams } from "next/navigation";
import { useLocale } from "next-intl";
import { api } from "@/convex/_generated/api";
import { useCurrentMinute } from "@/hooks/use-current-minute";
import { useRetainedQueryResult } from "@/hooks/use-retained-query-result";

const EVENTS_PAGE = 16;

type Target = { studentId?: string; orgSlug?: string };

/** Every event of the day that a scope (school or campus) shares. */
function useDayEvents(
  target: Target,
  scope: "school" | "campus",
  from: number,
  to: number,
) {
  const { results, status, loadMore } = usePaginatedQuery(
    api.student.getStudentDashboardEvents,
    { ...target, from, to, scope },
    { initialNumItems: EVENTS_PAGE },
  );
  useEffect(() => {
    if (status === "CanLoadMore") loadMore(EVENTS_PAGE);
  }, [status, loadMore]);
  return results;
}

/** What the student's own page and the profile the staff opens both show. */
export function useStudentHome(studentId?: string) {
  const { orgSlug } = useParams<{ orgSlug: string }>();
  const locale = useLocale();
  const now = useCurrentMinute();
  const dayStart = startOfDay(now).getTime();
  const dayEnd = endOfDay(now).getTime();
  const target: Target = studentId ? { studentId, orgSlug } : {};
  const scope = studentId ? `${orgSlug}:${studentId}` : "self";

  const dashboard = useRetainedQueryResult(
    useQuery(api.student.getStudentDashboardStats, {
      ...target,
      summaryOnly: true,
    }),
    scope,
  );
  const classes = dashboard?.classes;
  const courses = useMemo(
    () =>
      (classes ?? []).toSorted((first, second) =>
        first.className.localeCompare(second.className, locale, {
          numeric: true,
        }),
      ),
    [classes, locale],
  );
  const later = useRetainedQueryResult(
    useQuery(api.student.listMyNextClasses, { ...target, from: dayEnd + 1 }),
    scope,
  );
  const grades = useQuery(api.courseGradebookPublications.listMyGrades, target);
  const reports = useQuery(api.gradeReports.list, target);
  const reviewed = useQuery(api.courseTasks.listMyReviewed, target);
  const classIds = classes?.map((course) => course.classId);
  const tasks = useRetainedQueryResult(
    useQuery(
      api.courseTasks.listMyHomeTasks,
      classIds ? { ...target, classIds, now } : "skip",
    ),
    `${scope}:${classIds?.join(",") ?? "loading"}`,
  );
  const schoolEvents = useDayEvents(target, "school", dayStart, dayEnd);
  const campusEvents = useDayEvents(target, "campus", dayStart, dayEnd);

  return {
    orgSlug,
    now,
    dayStart,
    dayEnd,
    // The day is the one on the clock of who looks at it, as in the calendar.
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    dashboard,
    courses,
    later,
    grades,
    reports,
    reviewed,
    tasks,
    events: [...schoolEvents, ...campusEvents],
  };
}
