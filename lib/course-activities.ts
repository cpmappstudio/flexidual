import type { Doc } from "@/convex/_generated/dataModel";

export function getCourseActivityEventKey(
  taskKind: Doc<"courseTasks">["kind"],
  eventKind: "course_task" | "course_task_reminder",
) {
  const type =
    taskKind === "quiz" ? "quiz" : taskKind === "files" ? "task" : "activity";
  return `${type}${eventKind === "course_task" ? "Published" : "Reminder"}` as const;
}
