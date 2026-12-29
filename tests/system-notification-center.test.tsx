import type { ComponentProps, ReactNode } from "react";
import type { FunctionReturnType } from "convex/server";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { SystemNotificationCenter } from "@/components/notifications/system-notification-center";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import en from "@/messages/en.json";
import es from "@/messages/es.json";
import pt from "@/messages/pt-BR.json";

type Notice = FunctionReturnType<
  typeof api.systemNotifications.list
>["page"][number];
const state = vi.hoisted(() => ({
  notices: [] as Notice[],
  markRead: vi.fn(async () => null),
  push: vi.fn(),
}));
vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: true }),
  useMutation: () => state.markRead,
  usePaginatedQuery: () => ({
    results: state.notices,
    status: "Exhausted",
    loadMore: vi.fn(),
  }),
}));
vi.mock("@/hooks/use-unread-notification-count", () => ({
  useUnreadNotificationCount: () => 1,
}));
vi.mock("@/i18n/navigation", () => ({
  useRouter: () => ({ push: state.push }),
}));
vi.mock("@/components/ui/responsive-feed-panel", () => ({
  ResponsiveFeedPanel: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
}));
vi.mock("@/components/ui/scroll-area", () => ({
  ScrollArea: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
// Keep the real icon rendering while omitting Next's image loader in jsdom.
vi.mock("next/image", () => ({
  default: ({
    unoptimized,
    alt,
    ...props
  }: ComponentProps<"img"> & { unoptimized?: boolean }) => {
    void unoptimized;
    // eslint-disable-next-line @next/next/no-img-element -- Test double for next/image.
    return <img alt={alt ?? ""} {...props} />;
  },
}));
beforeEach(() => {
  state.markRead.mockClear();
  state.push.mockClear();
});
afterEach(cleanup);

test.each([
  ["en", en],
  ["es", es],
  ["pt-BR", pt],
] as const)(
  "%s: individual quiz notices have their own copy and open the quiz",
  async (locale, messages) => {
    state.notices = [
      {
        _id: "individual" as Id<"systemNotifications">,
        _creationTime: 1,
        createdAt: 1,
        recipientId: "student" as Id<"users">,
        kind: "course_quiz_access",
        taskKind: "quiz",
        taskId: "task" as Id<"courseTasks">,
        classId: "course" as Id<"classes">,
        organizationSlug: "campus",
        taskTitle: "Recovery quiz",
        className: "Arithmetic",
        taskDueAt: Date.UTC(2030, 11, 12, 15),
        taskTimeZone: "America/Bogota",
        dedupeKey: "individual",
      },
    ];
    render(
      <NextIntlClientProvider
        locale={locale}
        messages={messages}
        timeZone="America/Bogota"
      >
        <SystemNotificationCenter />
      </NextIntlClientProvider>,
    );
    fireEvent.click(
      screen
        .getByText(messages.systemNotifications.items.course_quiz_access.title)
        .closest("button")!,
    );
    await waitFor(() =>
      expect(state.push).toHaveBeenCalledWith(
        "/campus/classes/course?task=task",
      ),
    );
  },
);

test.each([
  ["en", en, "Activity reviewed"],
  ["es", es, "Actividad revisada"],
  ["pt-BR", pt, "Atividade revisada"],
] as const)(
  "%s: review notices show the activity and course without a due date",
  async (locale, messages, title) => {
    state.notices = [
      {
        _id: "reviewed" as Id<"systemNotifications">,
        _creationTime: 1,
        createdAt: 1,
        recipientId: "student" as Id<"users">,
        kind: "course_task_reviewed",
        taskKind: "files",
        taskId: "task" as Id<"courseTasks">,
        classId: "course" as Id<"classes">,
        organizationSlug: "campus",
        taskTitle: "Lab report 2",
        className: "Science 7",
        taskDueAt: Date.UTC(2030, 11, 12, 15),
        taskTimeZone: "America/Bogota",
        dedupeKey: "reviewed",
      },
    ];
    render(
      <NextIntlClientProvider
        locale={locale}
        messages={messages}
        timeZone="America/Bogota"
      >
        <SystemNotificationCenter />
      </NextIntlClientProvider>,
    );
    const notice = screen.getByText(title).closest("button")!;
    expect(notice.textContent).toContain("Lab report 2");
    expect(notice.textContent).toContain("Science 7");
    expect(notice.textContent).not.toContain("2030");
    fireEvent.click(notice);
    await waitFor(() =>
      expect(state.push).toHaveBeenCalledWith(
        "/campus/classes/course?task=task",
      ),
    );
  },
);

for (const [locale, messages] of [
  ["en", en],
  ["es", es],
  ["pt-BR", pt],
] as const) {
  test.each(["files", "quiz"] as const)(
    `${locale}: %s notices and reminders use type-specific presentation and preserve navigation`,
    async (taskKind) => {
      const now = Date.UTC(2026, 11, 3, 20);
      state.notices = ["course_task", "course_task_reminder"].map(
        (kind, i) => ({
          _id: `notice${i}` as Id<"systemNotifications">,
          _creationTime: now,
          kind: kind as "course_task" | "course_task_reminder",
          taskKind,
          recipientId: "student" as Id<"users">,
          taskId: "task" as Id<"courseTasks">,
          classId: "course" as Id<"classes">,
          messageId: `message${i}` as Id<"courseChatMessages">,
          organizationSlug: "campus",
          taskTitle: "Practice activity",
          className: "Arithmetic 1",
          taskDueAt: now + 86400000,
          taskTimeZone: "America/Bogota",
          createdAt: now,
          dedupeKey: `${kind}:task`,
          ...(i === 1 ? { readAt: now } : {}),
        }),
      );
      const { container } = render(
        <NextIntlClientProvider
          locale={locale}
          messages={messages}
          timeZone="UTC"
          now={new Date(now)}
        >
          <SystemNotificationCenter />
        </NextIntlClientProvider>,
      );
      const copy = messages.classroom.courseEvents;
      const title =
        taskKind === "quiz" ? copy.quizPublished : copy.taskPublished;
      expect(screen.getByText(title)).toBeTruthy();
      expect(
        screen.getByText(
          taskKind === "quiz" ? copy.quizReminder : copy.taskReminder,
        ),
      ).toBeTruthy();
      expect(screen.getAllByText("Practice activity")).toHaveLength(2);
      expect(screen.getAllByText("Arithmetic 1")).toHaveLength(2);
      expect(
        screen.getAllByText((text) =>
          text.startsWith(
            (taskKind === "quiz" ? copy.closes : copy.deadline).split(
              "{date}",
            )[0],
          ),
        ),
      ).toHaveLength(2);
      expect(
        container.querySelectorAll(
          `img[src="/${taskKind === "quiz" ? "quizzes" : "assigments"}-icon.svg"]`,
        ),
      ).toHaveLength(2);
      expect(container.querySelector('img[src*="astronaut"]')).toBeNull();
      expect(screen.queryByRole("link")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: new RegExp(title) }));
      await waitFor(() =>
        expect(state.push).toHaveBeenCalledWith(
          "/campus/chats/course?message=message0",
        ),
      );
      expect(state.markRead).toHaveBeenCalledExactlyOnceWith({
        notificationId: "notice0",
      });
      fireEvent.click(
        screen.getByRole("button", {
          name: new RegExp(
            taskKind === "quiz" ? copy.quizReminder : copy.taskReminder,
          ),
        }),
      );
      await waitFor(() =>
        expect(state.push).toHaveBeenCalledWith(
          "/campus/chats/course?message=message1",
        ),
      );
      expect(state.markRead).toHaveBeenCalledTimes(1);
    },
  );
}

test("course teacher assignment notifications keep their own meaning and presentation", () => {
  const now = Date.UTC(2026, 11, 3, 20);
  state.notices = [
    {
      _id: "assignment" as Id<"systemNotifications">,
      _creationTime: now,
      recipientId: "teacher" as Id<"users">,
      kind: "course_assignment",
      action: "added",
      classId: "course" as Id<"classes">,
      className: "Arithmetic 1",
      organizationSlug: "campus",
      createdAt: now,
      dedupeKey: "teacher-assignment",
    },
  ];
  const { container } = render(
    <NextIntlClientProvider
      locale="en"
      messages={en}
      timeZone="UTC"
      now={new Date(now)}
    >
      <SystemNotificationCenter />
    </NextIntlClientProvider>,
  );
  expect(
    screen.getByText(en.systemNotifications.items.courseAssignmentAdded.title),
  ).toBeTruthy();
  expect(container.querySelector("svg.lucide-book-open")).not.toBeNull();
  expect(container.querySelector('img[src="/assigments-icon.svg"]')).toBeNull();
  expect(
    screen.queryByText(en.classroom.courseEvents.taskPublished),
  ).toBeNull();
});

for (const [locale, messages] of [
  ["en", en],
  ["es", es],
  ["pt-BR", pt],
] as const) {
  test.each([
    ["gradebook_published", "first", "gradebook_published"],
    ["gradebook_published", undefined, "gradebook_final_published"],
    ["gradebook_final_published", undefined, "gradebook_final_published"],
  ] as const)(
    `${locale}: %s notices for group %s show translated copy and open official grades`,
    async (kind, gradebookGroupId, key) => {
      state.notices = [
        {
          _id: "gradebook" as Id<"systemNotifications">,
          _creationTime: 1,
          createdAt: 1,
          recipientId: "student" as Id<"users">,
          kind,
          classId: "course" as Id<"classes">,
          className: "Math",
          organizationSlug: "campus",
          gradebookGroupName: "First",
          gradebookGroupId,
          dedupeKey: "gradebook",
        },
      ];
      render(
        <NextIntlClientProvider
          locale={locale}
          messages={messages}
          timeZone="UTC"
        >
          <SystemNotificationCenter />
        </NextIntlClientProvider>,
      );
      const title = messages.systemNotifications.items[key].title;
      expect(screen.getByText(title)).toBeTruthy();
      fireEvent.click(screen.getByText(title).closest("button")!);
      await waitFor(() =>
        expect(state.push).toHaveBeenCalledWith(
          `/campus/classes/course?tab=gradebook${gradebookGroupId ? "&group=first" : ""}`,
        ),
      );
      expect(state.markRead).toHaveBeenCalledExactlyOnceWith({
        notificationId: "gradebook",
      });
    },
  );
}
