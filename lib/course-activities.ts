import type { Doc } from "../convex/_generated/dataModel";

export function getCourseActivityEventKey(
  taskKind: Doc<"courseTasks">["kind"],
  eventKind: "course_task" | "course_task_reminder",
) {
  const type =
    taskKind === "quiz" ? "quiz" : taskKind === "files" ? "task" : "activity";
  return `${type}${eventKind === "course_task" ? "Published" : "Reminder"}` as const;
}

/** Notices that belong to one activity and open it. */
export function isActivityNotification(
  kind: Doc<"systemNotifications">["kind"],
) {
  return (
    kind === "course_task" ||
    kind === "course_task_reminder" ||
    kind === "course_quiz_access" ||
    kind === "course_task_reviewed"
  );
}
