import type { FunctionReturnType } from "convex/server";
import type { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  isLiveClassSession,
  isUpcomingClassSession,
  type ClassSessionType,
} from "@/lib/class-session";

export type HomeCourse = NonNullable<
  FunctionReturnType<typeof api.student.getStudentDashboardStats>
>["classes"][number];
export type HomeTasks = FunctionReturnType<
  typeof api.courseTasks.listMyHomeTasks
>;

export type DayLesson = {
  scheduleId: Id<"classSchedule">;
  classId?: Id<"classes">;
  className: string;
  title: string;
  teacherName?: string;
  start: number;
  end: number;
  roomName: string;
  status: "scheduled" | "active" | "completed" | "cancelled";
  isLive: boolean;
  sessionType?: ClassSessionType;
};

/**
 * Today's classes in order, and the one to show first: a live class, even one
 * the student joins as a guest, or else the next one.
 */
export function planStudentDay(
  own: DayLesson[],
  live: DayLesson[],
  now: number,
) {
  const lessons = [
    ...new Map(
      [...live, ...own].map((lesson) => [lesson.scheduleId, lesson]),
    ).values(),
  ].sort((first, second) => first.start - second.start);
  const upcoming = lessons.filter((lesson) =>
    isUpcomingClassSession(lesson, lesson.end, now),
  );
  return {
    lessons,
    next: upcoming.find(isLiveClassSession) ?? upcoming[0] ?? null,
    finished:
      upcoming.length === 0 &&
      lessons.some((lesson) => lesson.status !== "cancelled"),
  };
}

/** When each course meets next: today's classes first, then the later ones. */
export function nextClassByCourse(
  lessons: DayLesson[],
  later: { classId: string; start: number }[],
  now: number,
) {
  const next = new Map(later.map((item) => [item.classId, item.start]));
  for (const lesson of [...lessons].reverse())
    if (
      lesson.classId &&
      lesson.status !== "cancelled" &&
      lesson.status !== "completed" &&
      lesson.end > now
    )
      next.set(lesson.classId, lesson.start);
  return next;
}
