import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { getFunctionName } from "convex/server";
import type { ComponentProps, ComponentType } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import ClassDetailPage from "@/app/[locale]/[orgSlug]/classes/[classId]/page";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { DEFAULT_GRADING_POLICY } from "@/lib/grading";

const state = vi.hoisted(() => ({
  now: 0,
  classId: "course",
  search: "",
  courseName: "Biology",
  authorized: true,
  userId: "teacher" as string | undefined,
  students: [] as string[],
  gradeAssignments: [] as { gradeCode: string; teacherId: string }[],
  canManageCampus: false,
  gradebookQueries: vi.fn(),
  upload: vi.fn(),
  duration: vi.fn(),
  success: vi.fn(),
  warning: vi.fn(),
  client: {},
}));

vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ userId: state.userId }) }));
vi.mock("next/dynamic", async () => {
  const { lazy } = await import("react");
  return {
    default: (load: () => Promise<{ default: ComponentType }>) => lazy(load),
  };
});
vi.mock("next-intl", () => ({
  useLocale: () => "en",
  useFormatter: () => ({ number: (value: number) => String(value) }),
  useTranslations: (namespace?: string) => (key: string) =>
    namespace ? `${namespace}.${key}` : key,
}));
vi.mock("next/navigation", () => ({
  useParams: () => ({ orgSlug: "campus", classId: state.classId }),
  useSearchParams: () => new URLSearchParams(state.search),
}));
vi.mock("@/i18n/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  Link: (props: ComponentProps<"a">) => <a {...props} />,
}));
vi.mock("@/hooks/use-current-minute", () => ({
  useCurrentMinute: () => state.now,
}));
vi.mock("@/hooks/use-staff-access", () => ({
  useStaffAccess: () => ({
    access: { canManageCampus: state.canManageCampus },
  }),
}));
vi.mock("convex/react", () => ({
  useConvex: () => state.client,
  useMutation: () => vi.fn(),
  useQueries: () => ({}),
  useQuery: (
    reference: Parameters<typeof getFunctionName>[0],
    args?: { scheduleId?: string } | "skip",
  ) => {
    if (args === "skip") return undefined;
    switch (getFunctionName(reference)) {
      case "classes:get":
        return {
          _id: state.classId,
          teacherId: "teacher",
          name: state.courseName,
          curriculumTitle: "Threshold Audit Curriculum",
          gradeName: "1st Grade",
          students: state.students,
          gradeAssignments: state.gradeAssignments,
        };
      case "users:getCurrentUser":
        return state.userId ? { _id: state.userId } : undefined;
      case "courseGradebookPublications:getOverview":
        return {
          cuts: [
            { groupId: null, publishedAt: null, hasUnpublishedChanges: false },
          ],
          publishedCuts: 0,
          totalCuts: 1,
          publishedAt: null,
          hasUnpublishedChanges: false,
          final: null,
          finalPublished: null,
        };
      case "courseGradebookPublications:getMyGrades":
        return {
          zeroWeightCategories: [],
          timeZone: "UTC",
          activities: [],
          cells: [],
          tooManyActivities: false,
          groups: [],
          groupId: null,
          publication: null,
          final: null,
        } satisfies FunctionReturnType<
          typeof api.courseGradebookPublications.getMyGrades
        >;
      case "classes:getStudents":
        state.gradebookQueries("classes:getStudents", args);
        return state.students.map((_id) => ({
          _id,
          fullName: _id,
          isActive: true,
        }));
      case "courseGradebook:get":
        state.gradebookQueries("courseGradebook:get", args);
        return {
          groups: [],
          groupId: null,
          periodName: "2026",
          ungroupedAvailable: false,
          timeZone: "America/Tegucigalpa",
          policy: DEFAULT_GRADING_POLICY,
          weights: null,
          cells: [],
          cellBatches: [],
          activities: [
            {
              id: "assignment" as Id<"courseTasks">,
              title: "Assignment",
              quiz: false,
              released: true,
              category: "assignment",
              startAt: 0,
              maxPoints: 100,
              decimalPlaces: 2,
            },
          ],
          rows: state.students.map((studentId) => ({
            studentId: studentId as Id<"users">,
            scores: {
              assignment: {
                points: null,
                assigned: true,
                hasDraft: false,
                needsReview: false,
              },
            },
            total: {
              percentage: null,
              grade: null,
              provisional: true,
              reason: "empty",
            },
          })),
          pageIndex: 0,
          pageSize: 25,
          hasNext: false,
          tooManyActivities: false,
        } satisfies FunctionReturnType<typeof api.courseGradebook.get>;
      case "lessons:getClassCurriculumProgress":
        return {
          lessons: [],
          totalLessons: 0,
          taughtLessons: 0,
          pendingLessons: 0,
          percentage: 0,
        };
      case "schedule:getMySchedule":
        return [
          { scheduleId: "current", start: 0, end: 60_000 },
          { scheduleId: "later", start: 120_000, end: 180_000 },
        ].map((schedule) => ({
          ...schedule,
          classId: state.classId,
          title: schedule.scheduleId,
          roomName: schedule.scheduleId,
          sessionType: "live",
          status: "scheduled",
          timeZone: "America/Tegucigalpa",
          canManagePrerecorded: state.authorized,
        }));
      case "classSessionVideos:getManagementContext":
        return state.authorized
          ? {
              scheduledStart: args?.scheduleId === "later" ? 120_000 : 0,
              timeZone: "America/Tegucigalpa",
              video: null,
              lessons: [],
            }
          : null;
      default:
        return [];
    }
  },
}));
vi.mock("@/lib/upload-class-session-video", () => ({
  uploadClassSessionVideo: state.upload,
  readSessionVideoDuration: state.duration,
}));
vi.mock("sonner", () => ({
  toast: { success: state.success, warning: state.warning },
}));
vi.mock("@/components/recording-player-modal", () => ({
  ScheduleRecordingPlayer: () => null,
}));
vi.mock("@/components/classroom/session-lesson-picker", () => ({
  SessionLessonPicker: () => null,
}));
vi.mock("@/components/teaching/classes/past-classes-panel", () => ({
  PastClassesPanel: () => null,
}));
vi.mock("@/components/teaching/classes/class-overview-sidebar", () => ({
  ClassOverviewSidebar: () => <aside aria-label="class.courseProgress" />,
}));
vi.mock("@/components/teaching/classes/student-manager", () => ({
  StudentManager: () => null,
}));
vi.mock("@/components/teaching/classes/course-tasks-tab", () => ({
  CourseTasksTab: () => null,
}));
vi.mock("@/components/whiteboard/course-notebook", () => ({
  CourseNotebook: () => null,
}));
vi.mock("@/components/teaching/curriculums/curriculum-icon", () => ({
  CurriculumIcon: () => null,
}));
vi.mock("@/components/student/rocket-transition", () => ({
  RocketLaunchButtonContent: () => null,
}));

beforeEach(() => {
  sessionStorage.clear();
  state.now = 0;
  state.classId = "course";
  state.search = "";
  state.courseName = "Biology";
  state.authorized = true;
  state.userId = "teacher";
  state.students = [];
  state.gradeAssignments = [];
  state.canManageCampus = false;
  state.gradebookQueries.mockClear();
  state.upload.mockReset();
  state.duration.mockReset().mockResolvedValue(60_000);
  state.success.mockReset();
  state.warning.mockReset();
});
afterEach(cleanup);

test("the next class shows its localized date and an icon-only upload in its header", () => {
  render(<ClassDetailPage />);
  const date = new Intl.DateTimeFormat("en", {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "America/Tegucigalpa",
  }).format(0);
  expect(screen.getByRole("heading", { level: 3, name: date })).toBeTruthy();
  expect(
    screen.queryByRole("heading", { level: 3, name: "current" }),
  ).toBeNull();
  const upload = screen.getAllByRole("button", {
    name: "sessionVideo.upload",
  })[0];
  expect(upload.textContent).toBe("");
  expect(upload.getAttribute("title")).toBe("sessionVideo.upload");
  expect(
    upload.parentElement?.parentElement?.classList.contains("col-start-3"),
  ).toBe(true);
});

test("the upcoming calendar link uses the current campus and course filter", () => {
  const view = render(<ClassDetailPage />);
  expect(
    screen
      .getByRole("link", { name: "navigation.calendar" })
      .getAttribute("href"),
  ).toBe("/campus/calendar?classId=course");
  state.classId = "other-course";
  view.rerender(<ClassDetailPage />);
  expect(
    screen
      .getByRole("link", { name: "navigation.calendar" })
      .getAttribute("href"),
  ).toBe("/campus/calendar?classId=other-course");
});

test.each([
  "GRADING THRESHOLD CHROME mwcjyvy7",
  "Averylongcoursenamewithoutspaces".repeat(4),
])(
  "the mobile course header gives %s a full-width row below its actions",
  (name) => {
    state.courseName = name;
    state.canManageCampus = true;
    render(<ClassDetailPage />);
    const title = screen.getByRole("heading", { level: 1, name });
    const header = title.closest("header");
    const text = title.parentElement!;
    const edit = screen.getByRole("link", { name: "class.edit" });
    const actions = edit.parentElement!;
    expect(header).not.toBeNull();
    expect(text.parentElement).toBe(header);
    expect(actions.parentElement).toBe(header);
    expect(text.classList.contains("col-span-2")).toBe(true);
    expect(text.classList.contains("row-start-2")).toBe(true);
    expect(actions.classList.contains("col-start-2")).toBe(true);
    expect(actions.classList.contains("row-start-1")).toBe(true);
    expect(actions.classList.contains("sm:col-start-3")).toBe(true);
    expect(title.classList.contains("text-2xl")).toBe(true);
    expect(title.classList.contains("sm:text-3xl")).toBe(true);
    expect(title.classList.contains("[overflow-wrap:anywhere]")).toBe(true);
    expect(edit.getAttribute("href")).toBe("/campus/classes/new?edit=course");
    expect(
      screen.getByRole("link", { name: "classroom.courseChat" }).parentElement,
    ).toBe(actions);
  },
);

test.each([
  { userId: "teacher", view: "teacher" },
  { userId: "student", view: "student" },
  { userId: "tutor", view: null },
  { userId: "other-teacher", view: null },
  { userId: undefined, view: null },
])("the course gradebook chooses the view for $userId", ({ userId, view }) => {
  state.userId = userId;
  state.students = ["student"];
  render(<ClassDetailPage />);
  const tab = screen.queryByRole("tab", { name: "gradebook.tab" });
  expect(state.gradebookQueries).not.toHaveBeenCalled();
  if (!view) {
    expect(tab).toBeNull();
    return;
  }
  expect(tab).toBeTruthy();
  fireEvent.mouseDown(tab!, { button: 0, ctrlKey: false });
  expect(
    screen.getByRole("heading", { name: `gradebook.${view}.title` }),
  ).toBeTruthy();
  expect(
    screen.queryByRole("heading", {
      name: `gradebook.${view === "teacher" ? "student" : "teacher"}.title`,
    }),
  ).toBeNull();
  if (view === "student") {
    expect(state.gradebookQueries).not.toHaveBeenCalled();
    expect(screen.queryByRole("table")).toBeNull();
  } else {
    expect(state.gradebookQueries).toHaveBeenCalledWith("classes:getStudents", {
      classId: state.classId,
    });
    expect(state.gradebookQueries).toHaveBeenCalledWith(
      "courseGradebook:get",
      expect.objectContaining({
        classId: state.classId,
        studentIds: ["student"],
        pageIndex: 0,
      }),
    );
  }
});

test("multigrade teachers and authorized administrators keep the teacher gradebook view", () => {
  state.userId = "grade-teacher";
  state.gradeAssignments = [{ gradeCode: "02", teacherId: "grade-teacher" }];
  const view = render(<ClassDetailPage />);
  fireEvent.mouseDown(screen.getByRole("tab", { name: "gradebook.tab" }), {
    button: 0,
    ctrlKey: false,
  });
  expect(
    screen.getByRole("heading", { name: "gradebook.teacher.title" }),
  ).toBeTruthy();
  state.userId = "admin";
  state.gradeAssignments = [];
  state.canManageCampus = true;
  view.rerender(<ClassDetailPage />);
  expect(
    screen.getByRole("heading", { name: "gradebook.teacher.title" }),
  ).toBeTruthy();
});

test("the gradebook uses the plain course-tab layout without a card or redundant description", () => {
  state.students = ["student"];
  render(<ClassDetailPage />);
  fireEvent.mouseDown(screen.getByRole("tab", { name: "gradebook.tab" }), {
    button: 0,
    ctrlKey: false,
  });
  const heading = screen.getByRole("heading", {
    name: "gradebook.teacher.title",
  });
  const section = heading.closest("section")!;
  expect(heading.className).toBe("sr-only");
  expect(section.classList.contains("space-y-3")).toBe(true);
  expect(section.classList.contains("h-full")).toBe(false);
  expect(section.classList.contains("flex")).toBe(false);
  for (const cardClass of ["rounded-xl", "border", "bg-card", "p-5"]) {
    expect(section.classList.contains(cardClass)).toBe(false);
  }
  expect(section.querySelector("p")).toBeNull();
  expect(section.querySelector("table")).toBeTruthy();
});

test("switching from a teacher to a student removes the teacher table and its queries", () => {
  state.students = ["student"];
  const view = render(<ClassDetailPage />);
  fireEvent.mouseDown(screen.getByRole("tab", { name: "gradebook.tab" }), {
    button: 0,
    ctrlKey: false,
  });
  expect(screen.getByRole("table")).toBeTruthy();
  state.gradebookQueries.mockClear();
  state.userId = "student";
  view.rerender(<ClassDetailPage />);
  expect(
    screen.getByRole("heading", { name: "gradebook.student.title" }),
  ).toBeTruthy();
  expect(screen.queryByRole("table")).toBeNull();
  expect(state.gradebookQueries).not.toHaveBeenCalled();
});

test("removing enrollment hides an open student's gradebook", () => {
  state.userId = "student";
  state.students = ["student"];
  const view = render(<ClassDetailPage />);
  fireEvent.mouseDown(screen.getByRole("tab", { name: "gradebook.tab" }), {
    button: 0,
    ctrlKey: false,
  });
  expect(
    screen.getByRole("heading", { name: "gradebook.student.title" }),
  ).toBeTruthy();
  state.students = [];
  view.rerender(<ClassDetailPage />);
  expect(screen.queryByRole("tab", { name: "gradebook.tab" })).toBeNull();
  expect(
    screen.queryByRole("heading", { name: "gradebook.student.title" }),
  ).toBeNull();
});

test.each(["teacher", "admin", "student"])(
  "production hides the gradebook and ignores direct links for %s",
  (role) => {
    vi.stubEnv("NEXT_PUBLIC_VERCEL_ENV", "production");
    try {
      state.userId = role;
      state.canManageCampus = role === "admin";
      state.students = ["student"];
      state.search = "tab=gradebook&group=first";
      render(<ClassDetailPage />);
      expect(screen.queryByRole("tab", { name: "gradebook.tab" })).toBeNull();
      expect(screen.getByRole("tab", { selected: true }).textContent).toContain(
        "schedule.sessions",
      );
      expect(screen.getByRole("tab", { name: "courseTasks.tab" })).toBeTruthy();
      expect(state.gradebookQueries).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  },
);

test("publication notification links open the student gradebook directly", () => {
  state.userId = "student";
  state.students = ["student"];
  state.search = "tab=gradebook&group=first";
  render(<ClassDetailPage />);
  expect(
    screen.getByRole("heading", { name: "gradebook.student.title" }),
  ).toBeTruthy();
  expect(state.gradebookQueries).not.toHaveBeenCalled();
});

test("leaving a linked gradebook clears its route so another publication link can reopen it", () => {
  state.userId = "student";
  state.students = ["student"];
  state.search = "tab=gradebook&group=first";
  window.history.replaceState(null, "", "?tab=gradebook&group=first");
  render(<ClassDetailPage />);
  fireEvent.mouseDown(screen.getAllByRole("tab")[0], {
    button: 0,
    ctrlKey: false,
  });
  expect(window.location.search).toBe("");
});

test("course progress appears only beside the classes tab", () => {
  const { container } = render(<ClassDetailPage />);
  const layout = container.firstElementChild!;
  expect(
    screen.getByRole("complementary", { name: "class.courseProgress" }),
  ).toBeTruthy();
  expect(layout.className).toContain("xl:grid-cols-[minmax(0,1fr)_360px]");

  fireEvent.mouseDown(screen.getByRole("tab", { name: /courseTasks.tab/ }), {
    button: 0,
    ctrlKey: false,
  });
  expect(
    screen.queryByRole("complementary", { name: "class.courseProgress" }),
  ).toBeNull();
  expect(layout.className).not.toContain("_360px]");

  fireEvent.mouseDown(screen.getByRole("tab", { name: /schedule.sessions/ }), {
    button: 0,
    ctrlKey: false,
  });
  expect(
    screen.getByRole("complementary", { name: "class.courseProgress" }),
  ).toBeTruthy();
});

async function startUpload() {
  let signal!: AbortSignal;
  let finish!: () => void;
  state.upload.mockImplementation((_client, args) => {
    signal = args.signal;
    return new Promise<void>((resolve, reject) => {
      finish = resolve;
      signal.addEventListener("abort", () =>
        reject(new DOMException("Aborted", "AbortError")),
      );
    });
  });
  const view = render(<ClassDetailPage />);
  await act(async () => {
    fireEvent.click(
      screen.getAllByRole("button", { name: "sessionVideo.upload" })[1],
    );
  });
  const input = await screen.findByLabelText("sessionVideo.file");
  fireEvent.change(input, {
    target: {
      files: [new File(["video"], "lesson.mp4", { type: "video/mp4" })],
    },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "sessionVideo.save" }));
  });
  return { ...view, signal, finish };
}

test("the course keeps one upload and its selected session when an upcoming class becomes next, then leaves the list", async () => {
  const upload = await startUpload();
  const dialog = screen.getByRole("dialog");
  const transfer = state.upload.mock.calls[0][1];
  expect(transfer.scheduleId).toBe("later");
  expect(upload.signal.aborted).toBe(false);
  for (const now of [60_001, 180_001]) {
    state.now = now;
    await act(async () => upload.rerender(<ClassDetailPage />));
    expect(screen.getAllByRole("dialog")).toEqual([dialog]);
    expect(upload.signal.aborted).toBe(false);
    expect(state.upload).toHaveBeenCalledOnce();
  }
  await act(async () => upload.finish());
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(state.success).toHaveBeenCalledWith("sessionVideo.saved");
});

test("moving the dialog does not bypass permission revocation during an upload", async () => {
  const upload = await startUpload();
  state.authorized = false;
  await act(async () => upload.rerender(<ClassDetailPage />));
  expect(upload.signal.aborted).toBe(true);
  expect(screen.getByRole("alert").textContent).toBe(
    "sessionVideo.unavailable",
  );
  expect(
    (
      screen.getByRole("button", {
        name: "sessionVideo.save",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  expect(state.success).not.toHaveBeenCalled();
});

test("changing course closes and aborts the previous upload without reopening it on return", async () => {
  const upload = await startUpload();
  state.classId = "other-course";
  await act(async () => upload.rerender(<ClassDetailPage />));
  expect(upload.signal.aborted).toBe(true);
  expect(screen.queryByRole("dialog")).toBeNull();
  state.classId = "course";
  await act(async () => upload.rerender(<ClassDetailPage />));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(state.success).not.toHaveBeenCalled();
});

test.each([false, true])(
  "the real course page protects pending grade edits on tab changes: administrator=%s",
  (administrator) => {
    state.canManageCampus = administrator;
    if (administrator) state.userId = "admin";
    render(<ClassDetailPage />);
    fireEvent.mouseDown(screen.getByRole("tab", { name: "gradebook.tab" }), {
      button: 0,
      ctrlKey: false,
    });
    const region = screen.getAllByRole("region", {
      name: "gradebook.teacher.title",
    })[0];
    const form = document.createElement("form");
    form.setAttribute("data-pending-grade", "true");
    const input = document.createElement("input");
    input.value = "12";
    form.append(input);
    region.append(form);
    fireEvent.mouseDown(screen.getByRole("tab", { name: /courseTasks.tab/ }), {
      button: 0,
      ctrlKey: false,
    });
    expect(
      screen
        .getByRole("tab", { name: "gradebook.tab" })
        .getAttribute("data-state"),
    ).toBe("active");
    expect(input.value).toBe("12");
    expect(state.warning).toHaveBeenCalledWith(
      "gradebook.manual.pendingChanges",
    );
    form.removeAttribute("data-pending-grade");
    fireEvent.mouseDown(screen.getByRole("tab", { name: /courseTasks.tab/ }), {
      button: 0,
      ctrlKey: false,
    });
    expect(
      screen
        .getByRole("tab", { name: /courseTasks.tab/ })
        .getAttribute("data-state"),
    ).toBe("active");
  },
);
