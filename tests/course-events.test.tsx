import type { ComponentProps } from "react";
import { cleanup, render, renderHook, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { NextIntlClientProvider } from "next-intl";
import { CourseChatMessage } from "@/components/chat/course-chat-message";
import { useUnreadCourseChats } from "@/hooks/use-unread-course-chats";
import type { Id } from "@/convex/_generated/dataModel";
import messages from "@/messages/es.json";
import en from "@/messages/en.json";
import pt from "@/messages/pt-BR.json";
import { getCourseActivityEventKey } from "@/lib/course-activities";

vi.mock("next/navigation", () => ({
  useParams: () => ({ orgSlug: "campus" }),
}));
vi.mock("@/i18n/navigation", () => ({
  Link: (props: ComponentProps<"a">) => <a {...props} />,
}));
vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: true }),
  useMutation: () => vi.fn(),
  useQuery: () => ({ type: "campus", _id: "campus" }),
  usePaginatedQuery: (_query: unknown, args: { legacy: boolean }) => ({
    status: "Exhausted",
    loadMore: vi.fn(),
    results: args.legacy
      ? [{ notificationId: "task", classId: "course", count: 1 }]
      : [{ notificationId: "chat", classId: "course", count: 2 }],
  }),
}));
afterEach(cleanup);
const message: ComponentProps<typeof CourseChatMessage>["message"] = {
  _id: "message" as Id<"courseChatMessages">,
  classId: "course" as Id<"classes">,
  _creationTime: 1,
  authorName: "Flexidual",
  authorRole: "system",
  isOwn: false,
  body: "A fallback that should not be displayed",
  attachments: [],
  event: {
    kind: "course_task",
    taskKind: "files",
    taskId: "task" as Id<"courseTasks">,
    title: "Una tarea con un título largo y completo",
    available: true,
  },
};

test("renders the localized character and task preview without nested interactive elements", () => {
  const view = (preview = false, available = true) => (
    <NextIntlClientProvider locale="es" timeZone="UTC" messages={messages}>
      <CourseChatMessage
        message={{ ...message, event: { ...message.event!, available } }}
        preview={preview}
      />
    </NextIntlClientProvider>
  );
  const { rerender, container } = render(view());
  expect(
    container
      .querySelector('[data-slot="bubble"]')
      ?.getAttribute("data-variant"),
  ).toBe("event");
  expect(
    screen.getByText(messages.classroom.courseEvents.taskPublished),
  ).toBeTruthy();
  expect(screen.getByText(message.event!.title)).toBeTruthy();
  expect(screen.queryByText(message.body)).toBeNull();
  expect(
    screen.getByRole("link", { name: "Ver tarea" }).getAttribute("href"),
  ).toBe("/campus/classes/course?task=task");
  const avatar = container.querySelector('[data-slot="avatar"] img');
  expect(avatar?.getAttribute("src")).toContain(
    encodeURIComponent("/astronaut/happy.png"),
  );
  expect(avatar?.className).toContain("object-contain");
  rerender(view(true));
  expect(screen.queryByRole("link")).toBeNull();
  expect(screen.getByText(message.event!.title)).toBeTruthy();
  rerender(view(false, false));
  expect(screen.queryByRole("link")).toBeNull();
  expect(
    screen.getByText(messages.classroom.courseEvents.unavailable),
  ).toBeTruthy();
});

test("adds independent event notices to the human chat count in the current campus", () => {
  const { result } = renderHook(() => useUnreadCourseChats());
  expect(result.current.get("course" as Id<"classes">)).toBe(3);
  expect(result.current.size).toBe(1);
});

for (const [locale, copy] of [
  ["es", messages],
  ["en", en],
  ["pt-BR", pt],
] as const) {
  test.each(["quiz", "files", undefined] as const)(
    `${locale}: activity type %s controls copy, icon, dates and link in chat and previews`,
    (taskKind) => {
      for (const kind of ["course_task", "course_task_reminder"] as const) {
        const event = {
          ...message.event!,
          kind,
          taskKind,
          dueAt: Date.UTC(2026, 11, 4, 18),
          timeZone: "America/Bogota",
        };
        const view = (preview = false) => (
          <NextIntlClientProvider
            locale={locale}
            timeZone="UTC"
            messages={copy}
          >
            <CourseChatMessage
              message={{ ...message, event }}
              preview={preview}
            />
          </NextIntlClientProvider>
        );
        const { container, rerender, unmount } = render(view());
        const key = getCourseActivityEventKey(taskKind, kind);
        expect(screen.getByText(copy.classroom.courseEvents[key])).toBeTruthy();
        const label =
          taskKind === "quiz"
            ? copy.classroom.courseEvents.openQuiz
            : taskKind === "files"
              ? copy.classroom.courseEvents.openTask
              : copy.classroom.courseEvents.openActivity;
        expect(
          screen.getByRole("link", { name: label }).getAttribute("href"),
        ).toBe("/campus/classes/course?task=task");
        const datePrefix = (
          taskKind === "quiz"
            ? copy.classroom.courseEvents.closes
            : copy.classroom.courseEvents.deadline
        ).split("{date}")[0];
        expect(
          screen.getByText((text) => text.startsWith(datePrefix)),
        ).toBeTruthy();
        expect(
          container.querySelector(
            `img[src="/${taskKind === "quiz" ? "quizzes" : "assigments"}-icon.svg"]`,
          ) !== null,
        ).toBe(taskKind !== undefined);
        rerender(view(true));
        expect(screen.queryByRole("link")).toBeNull();
        expect(
          screen.queryByText((text) => text.startsWith(datePrefix)),
        ).toBeNull();
        expect(screen.getByText(copy.classroom.courseEvents[key])).toBeTruthy();
        unmount();
      }
    },
  );
}

test.each(["quiz", "files"] as const)(
  "%s event makes the complete bubble one link while keeping staff actions outside it",
  (taskKind) => {
    const eventMessage = {
      ...message,
      _creationTime: Date.UTC(2026, 11, 3, 18, 30),
      pinnedAt: 123,
      event: { ...message.event!, taskKind },
    };
    const { container, rerender } = render(
      <NextIntlClientProvider locale="en" timeZone="UTC" messages={en}>
        <CourseChatMessage
          message={eventMessage}
          canPin
          timeZone="America/Bogota"
        />
      </NextIntlClientProvider>,
    );
    const link = screen.getByRole("link", {
      name: taskKind === "quiz" ? "View quiz" : "View assignment",
    });
    expect(link.getAttribute("data-slot")).toBe("bubble-content");
    expect(link.contains(screen.getByText(message.event!.title))).toBe(true);
    expect(link.contains(screen.getByText("Flexidual"))).toBe(true);
    expect(link.querySelector("time")?.textContent).toBe("1:30 PM");
    expect(link.querySelector("time")?.getAttribute("title")).toBe(
      "America/Bogota",
    );
    expect(link.getAttribute("aria-describedby")).toBe(
      screen.getByText(message.event!.title).id,
    );
    expect(link.querySelector("button,a")).toBeNull();
    expect(container.querySelector("a a, a button")).toBeNull();
    expect(
      screen
        .getByRole("button", { name: en.classroom.messageOptions })
        .closest("a"),
    ).toBeNull();
    rerender(
      <NextIntlClientProvider locale="en" timeZone="UTC" messages={en}>
        <CourseChatMessage message={eventMessage} preview canPin />
      </NextIntlClientProvider>,
    );
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText("Flexidual")).toBeTruthy();
    expect(container.querySelector("time")).toBeNull();
  },
);
