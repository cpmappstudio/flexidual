import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { ClassOverviewSidebar } from "@/components/teaching/classes/class-overview-sidebar";
import type { CurriculumLessonProgress } from "@/lib/course-progress";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));
vi.mock("@/components/ui/radial-chart", () => ({
  RadialChart: () => null,
}));

afterEach(cleanup);

function lesson(
  order: number,
  status: CurriculumLessonProgress["status"],
): CurriculumLessonProgress {
  return {
    _id: `lesson-${order}`,
    title: `Lesson ${order}`,
    order,
    status,
    sessionCount: status === "taught" ? 1 : 0,
  } as unknown as CurriculumLessonProgress;
}

function renderSidebar(lessons: CurriculumLessonProgress[]) {
  const taughtLessons = lessons.filter((l) => l.status === "taught").length;
  render(
    <ClassOverviewSidebar
      lessons={lessons}
      progress={{
        totalLessons: lessons.length,
        taughtLessons,
        pendingLessons: lessons.length - taughtLessons,
        percentage: 0,
      }}
      onViewAllLessons={() => {}}
    />,
  );
}

test("the lessons preview lists only the lessons still to teach", () => {
  renderSidebar([
    lesson(1, "taught"),
    lesson(2, "taught"),
    lesson(3, "pending"),
    lesson(4, "pending"),
  ]);
  expect(screen.queryByText("Lesson 1")).toBeNull();
  expect(screen.queryByText("Lesson 2")).toBeNull();
  expect(screen.getByText("Lesson 3")).toBeTruthy();
  expect(screen.getByText("Lesson 4")).toBeTruthy();
  expect(screen.queryByText("class.lessonTaught")).toBeNull();
});

test("taught lessons free their preview slots for later pending lessons", () => {
  renderSidebar([
    ...Array.from({ length: 20 }, (_, index) => lesson(index + 1, "taught")),
    lesson(21, "pending"),
  ]);
  expect(screen.getByText("Lesson 21")).toBeTruthy();
});

test("a fully taught curriculum says so instead of showing an empty list", () => {
  renderSidebar([lesson(1, "taught"), lesson(2, "taught")]);
  expect(screen.getByText("class.allLessonsTaught")).toBeTruthy();
  expect(screen.queryByText("lesson.noLessonsForCurriculum")).toBeNull();
});

test("a curriculum without lessons keeps its empty message", () => {
  renderSidebar([]);
  expect(screen.getByText("lesson.noLessonsForCurriculum")).toBeTruthy();
});
