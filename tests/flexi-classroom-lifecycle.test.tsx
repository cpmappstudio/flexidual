import { createElement, StrictMode, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DisconnectReason,
  Room,
  type RoomOptions,
  type RoomConnectOptions,
} from "livekit-client";

type LiveKitRoomTestProps = {
  children?: ReactNode;
  token?: string;
  options?: RoomOptions;
  connectOptions?: RoomConnectOptions;
  audio?: boolean;
  video?: boolean;
  onDisconnected?: (reason?: number) => void | Promise<void>;
  onError?: (error: Error) => void;
  onConnected?: () => void | Promise<void>;
};

const createSessionStatus = () => ({
  scheduleId: "schedule-1",
  status: "scheduled",
  isPrimaryTeacher: false,
  roomAdmin: true,
  isLive: true,
  leadershipRole: "admin" as string | null,
  start: Date.UTC(2026, 8, 2, 17, 0),
  end: Date.UTC(2026, 8, 2, 18, 30),
  liveExtensionEndsAt: undefined as number | undefined,
  timeZone: "America/Bogota",
  activationStartedAt: Date.UTC(2026, 8, 2, 17, 55),
  activationId: "activation-1",
  canStart: false,
  canReopen: false,
  startAvailableAt: Date.UTC(2026, 8, 2, 16, 0),
  reopenUntil: undefined as number | undefined,
  endedAt: undefined as number | undefined,
  endedByName: undefined as string | undefined,
  endedAutomatically: false,
});

const createEventSessionStatus = () => ({
  ...createSessionStatus(),
  eventId: "event-1",
  eventTitle: "Flag ceremony",
  leadershipRole: "teacher" as string | null,
  canStart: false,
  isPrimaryTeacher: true,
  isSessionLeader: true,
});

const createScheduleDetails = (roomName = "room-1") => ({
  sessionLeaderId: "user-1",
  sessionClosureStatus: "pending",
  class: {
    _id: `class-${roomName}`,
    name: `Classroom ${roomName}`,
    curriculumIconKey: "test",
  },
});

const testState = vi.hoisted(() => ({
  roomLifecycle: {
    mounts: 0,
    unmounts: 0,
    mountedTokens: [] as Array<string | undefined>,
  },
  queryLifecycle: {
    loadingTransitions: 0,
    simulateMinuteLoading: false,
  },
  queryErrors: {
    scheduleDetails: undefined as Error | undefined,
    sessionStatus: undefined as Error | undefined,
  },
  sessionStatus: undefined as
    | ReturnType<typeof createSessionStatus>
    | null
    | undefined,
  eventSessionStatus: undefined as
    | ReturnType<typeof createEventSessionStatus>
    | null
    | undefined,
  scheduleDetails: undefined as
    | ReturnType<typeof createScheduleDetails>
    | null
    | undefined,
  currentUser: {
    user: { _id: "user-1" } as { _id: string } | null | undefined,
    isLoading: false,
    isAuthenticated: true,
  },
  getToken: vi.fn(),
  endSession: vi.fn(async () => null),
  markLive: vi.fn(async () => null),
  reopenLiveSession: vi.fn(async () => null),
  startEvent: vi.fn(async () => null),
  reopenEvent: vi.fn(async () => null),
  logPresence: vi.fn(async () => null),
  setSidebarOpen: vi.fn(),
  translate: vi.fn((key: string) => key),
  searchParams: { get: () => null },
  pathname: "/es/school/classroom/room-1",
  fullscreen: {
    isFullscreen: false,
    isSupported: false,
    toggleFullscreen: vi.fn(),
  },
  router: {
    push: vi.fn(),
    back: vi.fn(),
  },
  liveKitProps: null as LiveKitRoomTestProps | null,
}));

vi.mock("@/convex/_generated/api", () => ({
  api: {
    livekit: {
      getToken: "getToken",
      endSession: "endSession",
    },
    schedule: {
      getSessionStatus: "getSessionStatus",
      getWithDetails: "getWithDetails",
      logStudentPresence: "logStudentPresence",
      markLive: "markLive",
      reopenLiveSession: "reopenLiveSession",
    },
    eventRoom: {
      getSessionStatus: "getEventSessionStatus",
      start: "startEvent",
      reopen: "reopenEvent",
    },
  },
}));

vi.mock("convex/react", async () => {
  const React = await import("react");

  return {
    useAction: (action: string) =>
      action === "endSession" ? testState.endSession : testState.getToken,
    useMutation: (mutation: string) =>
      mutation === "markLive"
        ? testState.markLive
        : mutation === "reopenLiveSession"
          ? testState.reopenLiveSession
          : mutation === "startEvent"
            ? testState.startEvent
            : mutation === "reopenEvent"
              ? testState.reopenEvent
              : testState.logPresence,
    useQuery: (query: string, args: unknown) => {
      if (query === "getEventSessionStatus")
        return args === "skip" ? undefined : testState.eventSessionStatus;
      const isSessionStatus = query === "getSessionStatus";

      const queryKey =
        args && typeof args === "object" && "now" in args
          ? String((args as { now: number }).now)
          : query;
      const [result, setResult] = React.useState<unknown>(
        testState.sessionStatus,
      );
      const previousQueryKey = React.useRef(queryKey);

      const queryError = isSessionStatus
        ? testState.queryErrors.sessionStatus
        : testState.queryErrors.scheduleDetails;
      if (args !== "skip" && queryError) throw queryError;

      React.useEffect(() => {
        if (
          !isSessionStatus ||
          !testState.queryLifecycle.simulateMinuteLoading ||
          previousQueryKey.current === queryKey
        )
          return;

        previousQueryKey.current = queryKey;
        testState.queryLifecycle.loadingTransitions += 1;
        setResult(undefined);

        const timer = window.setTimeout(
          () => setResult(testState.sessionStatus),
          25,
        );
        return () => window.clearTimeout(timer);
      }, [queryKey, isSessionStatus]);

      if (!isSessionStatus)
        return args === "skip" ? undefined : testState.scheduleDetails;
      if (!testState.queryLifecycle.simulateMinuteLoading)
        return testState.sessionStatus;

      return result;
    },
  };
});

vi.mock("@livekit/components-react", async () => {
  const React = await import("react");

  return {
    LiveKitRoom: (props: LiveKitRoomTestProps) => {
      testState.liveKitProps = props;
      const initialToken = React.useRef(props.token);

      React.useEffect(() => {
        testState.roomLifecycle.mounts += 1;
        testState.roomLifecycle.mountedTokens.push(initialToken.current);
        return () => {
          testState.roomLifecycle.unmounts += 1;
        };
      }, []);

      return React.createElement(
        "div",
        { "data-testid": "livekit-room" },
        props.children,
      );
    },
  };
});

vi.mock("next/navigation", () => ({
  usePathname: () => testState.pathname,
  useParams: () => ({ locale: "es", orgSlug: "school" }),
  useRouter: () => testState.router,
  useSearchParams: () => testState.searchParams,
}));

vi.mock("next-intl", () => ({
  useTranslations: () => testState.translate,
}));

vi.mock("@/hooks/use-current-user", () => ({
  useCurrentUser: () => testState.currentUser,
}));

vi.mock("@/hooks/use-fullscreen", () => ({
  useFullscreen: () => testState.fullscreen,
}));

vi.mock("@/components/ui/sidebar", () => ({
  useSidebar: () => ({ setOpen: testState.setSidebarOpen }),
}));

vi.mock("@/components/classroom/active-classroom-ui", async () => {
  const { ClassroomWindowControls } = await import(
    "@/components/classroom/classroom-window-controls"
  );
  return {
    ActiveClassroomUI: ({
      onRequestCloseout,
      countdown,
    }: {
      countdown?: ReactNode;
      onRequestCloseout: () => void;
    }) =>
      createElement(
        "div",
        null,
        createElement("button", { onClick: onRequestCloseout }, "Open report"),
        createElement(ClassroomWindowControls),
        countdown,
      ),
  };
});

vi.mock("@/components/classroom/session-closeout-dialog", async () => {
  const React = await import("react");
  return {
    SessionCloseoutDialog: ({
      open,
      required,
      onReopen,
      isReopening,
      onOpenChange,
      onComplete,
    }: {
      open: boolean;
      required?: boolean;
      onReopen?: () => void | Promise<void>;
      isReopening?: boolean;
      onOpenChange: (open: boolean) => void;
      onComplete: () => Promise<void>;
    }) => {
      const [notes, setNotes] = React.useState("");
      return open
        ? React.createElement(
            "div",
            {
              "data-testid": "closeout",
              "data-required": required ? "true" : "false",
            },
            React.createElement("input", {
              "aria-label": "Report notes",
              value: notes,
              onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
                setNotes(event.target.value),
            }),
            React.createElement(
              "button",
              { onClick: () => void onComplete().catch(() => {}) },
              "Save report",
            ),
            onReopen &&
              React.createElement(
                "button",
                { disabled: isReopening, onClick: () => void onReopen() },
                "Reopen from report",
              ),
            !required &&
              React.createElement(
                "button",
                { onClick: () => onOpenChange(false) },
                "Close report",
              ),
          )
        : null;
    },
  };
});

vi.mock("@/components/classroom/student-classroom-ui", () => ({
  StudentClassroomUI: ({ countdown }: { countdown?: ReactNode }) => countdown,
}));

vi.mock("@/components/classroom/companion-classroom-ui", () => ({
  CompanionClassroomUI: ({ countdown }: { countdown?: ReactNode }) => countdown,
}));

vi.mock("@/components/classroom/classroom-entry-loader", () => ({
  ClassroomEntryLoader: ({
    label,
    onComplete,
  }: {
    label: string;
    onComplete: () => void;
  }) =>
    createElement(
      "div",
      null,
      label,
      createElement("button", { onClick: onComplete }, "Finish entrance"),
    ),
}));

vi.mock("framer-motion", () => ({
  useReducedMotion: () => false,
  AnimatePresence: ({ children }: { children: ReactNode }) => children,
  motion: {
    div: ({
      initial,
      animate,
      exit,
      transition,
      ...props
    }: Record<string, unknown>) => {
      void initial;
      void animate;
      void exit;
      void transition;
      return createElement("div", props);
    },
  },
}));

import FlexiClassroom from "@/components/classroom/flexi-classroom";
import {
  ClassroomSessionProvider,
  ClassroomSessionOutlet,
} from "@/components/classroom/classroom-session-provider";
import { useClassroomFloatingSuspension } from "@/components/classroom/classroom-floating-suspension";

vi.mock(
  "@/components/classroom/flexi-classroom-client",
  async () => import("@/components/classroom/flexi-classroom"),
);

function ActiveQuiz() {
  useClassroomFloatingSuspension(true);
  return createElement("textarea", { "aria-label": "Quiz answer" });
}

function PersistentClassroom({
  show = true,
  roomName = "room-1",
  isStudentView = true,
  quiz = false,
}: {
  show?: boolean;
  roomName?: string;
  isStudentView?: boolean;
  quiz?: boolean;
}) {
  return createElement(
    ClassroomSessionProvider,
    null,
    show
      ? createElement(ClassroomSessionOutlet, {
          roomName,
          isStudentView,
          classroomPath: `/es/school/classroom/${roomName}`,
        })
      : createElement("div", null, "Dashboard"),
    quiz && createElement(ActiveQuiz),
  );
}

async function flushPromises() {
  await act(async () => {
    await Promise.resolve();
  });
}

describe("FlexiClassroom LiveKit lifecycle", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-02T18:00:00.000Z"));
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn(() => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
    vi.clearAllMocks();
    testState.roomLifecycle.mounts = 0;
    testState.roomLifecycle.unmounts = 0;
    testState.roomLifecycle.mountedTokens = [];
    testState.queryLifecycle.loadingTransitions = 0;
    testState.queryLifecycle.simulateMinuteLoading = false;
    testState.queryErrors.scheduleDetails = undefined;
    testState.queryErrors.sessionStatus = undefined;
    testState.sessionStatus = createSessionStatus();
    testState.eventSessionStatus = undefined;
    testState.scheduleDetails = createScheduleDetails();
    testState.currentUser = {
      user: { _id: "user-1" },
      isLoading: false,
      isAuthenticated: true,
    };
    testState.getToken.mockImplementation(
      async ({ roomName }: { roomName: string }) => `token-${roomName}`,
    );
    testState.liveKitProps = null;
    testState.pathname = "/es/school/classroom/room-1";
    vi.spyOn(window, "focus").mockImplementation(() => {});
    vi.stubGlobal("documentPictureInPicture", undefined);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each([false, true])(
    "connects in parallel and reveals the room after connection and animation (student: %s)",
    async (isStudentView) => {
      let resolveToken!: (token: string) => void;
      testState.getToken.mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            resolveToken = resolve;
          }),
      );
      render(
        createElement(FlexiClassroom, { roomName: "room-1", isStudentView }),
      );
      expect(screen.getByText("classroom.entering")).toBeTruthy();
      expect(testState.roomLifecycle.mounts).toBe(0);

      await act(async () => resolveToken("ready-token"));
      expect(screen.getByText("classroom.entering")).toBeTruthy();
      expect(testState.roomLifecycle.mounts).toBe(1);
      expect(testState.roomLifecycle.mountedTokens).toEqual(["ready-token"]);
      fireEvent.click(screen.getByRole("button", { name: "Finish entrance" }));
      expect(screen.getByText("classroom.entering")).toBeTruthy();
      await act(async () => {
        await testState.liveKitProps?.onConnected?.();
      });
      expect(screen.queryByText("classroom.entering")).toBeNull();
      expect(testState.roomLifecycle.mounts).toBe(1);
      expect(testState.roomLifecycle.unmounts).toBe(0);
    },
  );

  it("currently cannot initialize presence without crypto.randomUUID", () => {
    vi.stubGlobal("crypto", {});
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    expect(() =>
      render(createElement(FlexiClassroom, { roomName: "room-1" })),
    ).toThrow(/randomUUID/);
    consoleError.mockRestore();
  });

  it.each([
    ["session status", "sessionStatus"],
    ["schedule details", "scheduleDetails"],
  ] as const)("does not contain a %s query exception", (_, query) => {
    testState.queryErrors[query] = new Error(`${query} failed`);
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    expect(() =>
      render(createElement(FlexiClassroom, { roomName: "room-1" })),
    ).toThrow(`${query} failed`);
    expect(testState.getToken).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it("preserves the same room, token and presence while navigating away and back", async () => {
    const view = render(createElement(PersistentClassroom));
    await flushPromises();
    const originalRoom = screen.getByTestId("livekit-room");
    await act(async () => {
      await testState.liveKitProps?.onConnected?.();
    });
    testState.pathname = "/es/school";
    fireEvent.click(screen.getByRole("button", { name: "Finish entrance" }));
    view.rerender(createElement(PersistentClassroom, { show: false }));
    expect(screen.queryByText("classroom.entering")).toBeNull();
    expect(screen.getByTestId("livekit-room")).toBe(originalRoom);
    expect(originalRoom.closest("[data-classroom-mini]")).not.toBeNull();
    testState.pathname = "/es/school/classroom/room-1";
    view.rerender(createElement(PersistentClassroom));
    expect(screen.queryByText("classroom.entering")).toBeNull();
    expect(screen.getByTestId("livekit-room")).toBe(originalRoom);
    expect(originalRoom.closest("[data-classroom-mini]")).toBeNull();
    expect(testState.roomLifecycle).toMatchObject({ mounts: 1, unmounts: 0 });
    expect(testState.getToken).toHaveBeenCalledTimes(1);
    expect(testState.logPresence).toHaveBeenCalledTimes(1);
    expect(testState.logPresence).toHaveBeenLastCalledWith({
      scheduleId: "schedule-1",
      action: "join",
      activationId: "activation-1",
      connectionId: expect.any(String),
    });
  });

  it("does not keep a waiting room subscribed after leaving its page", async () => {
    testState.sessionStatus = {
      ...createSessionStatus(),
      isLive: false,
      roomAdmin: false,
    };
    const view = render(createElement(PersistentClassroom));
    await flushPromises();
    view.rerender(createElement(PersistentClassroom, { show: false }));
    await flushPromises();
    expect(screen.queryByTestId("livekit-room")).toBeNull();
    expect(testState.getToken).not.toHaveBeenCalled();
    expect(document.querySelector("[data-classroom-mini]")).toBeNull();
  });

  it("blocks staff before the start window without requesting a room token", async () => {
    testState.sessionStatus = {
      ...createSessionStatus(),
      isLive: false,
      canStart: false,
      startAvailableAt: Date.UTC(2026, 8, 2, 19, 0),
    };

    render(createElement(FlexiClassroom, { roomName: "room-1" }));
    await flushPromises();

    expect(screen.getByText("classroom.hasntStarted")).toBeTruthy();
    expect(screen.getByText("classroom.startAvailableAt")).toBeTruthy();
    expect(screen.queryByText("classroom.startClass")).toBeNull();
    expect(testState.getToken).not.toHaveBeenCalled();
  });

  it("starts an eligible class from the confirmation flow", async () => {
    testState.sessionStatus = {
      ...createSessionStatus(),
      isLive: false,
      canStart: true,
    };

    render(createElement(FlexiClassroom, { roomName: "room-1" }));
    await flushPromises();
    fireEvent.click(screen.getByText("classroom.confirmStartClassAsLeader"));
    await flushPromises();

    expect(testState.markLive).toHaveBeenCalledWith({
      roomName: "room-1",
      isLive: true,
    });
    expect(testState.getToken).not.toHaveBeenCalled();
  });

  it("starts an event without class presence or schedule details", async () => {
    testState.eventSessionStatus = {
      ...createEventSessionStatus(),
      status: "scheduled",
      isLive: false,
      canStart: true,
    };
    render(createElement(FlexiClassroom, { roomName: "event-room-1" }));
    await flushPromises();
    fireEvent.click(screen.getByText("events.confirmStart"));
    await flushPromises();
    expect(testState.startEvent).toHaveBeenCalledWith({
      roomName: "event-room-1",
    });
    expect(testState.markLive).not.toHaveBeenCalled();
    expect(testState.logPresence).not.toHaveBeenCalled();
  });

  it("ends an active event without opening the class report", async () => {
    testState.eventSessionStatus = createEventSessionStatus();
    render(createElement(FlexiClassroom, { roomName: "event-room-1" }));
    await flushPromises();
    expect(testState.roomLifecycle.mounts).toBe(1);
    fireEvent.click(screen.getByText("Open report"));
    await flushPromises();
    expect(testState.endSession).toHaveBeenCalledWith({
      roomName: "event-room-1",
      expectedActivationId: "activation-1",
    });
    expect(screen.queryByText("SessionCloseoutDialog")).toBeNull();
    expect(testState.logPresence).not.toHaveBeenCalled();
  });

  it("keeps the event connection when leadership transfers between room administrators", async () => {
    testState.eventSessionStatus = createEventSessionStatus();
    const view = render(
      createElement(FlexiClassroom, { roomName: "event-room-1" }),
    );
    await flushPromises();
    expect(testState.getToken).toHaveBeenCalledOnce();
    testState.eventSessionStatus = {
      ...createEventSessionStatus(),
      isSessionLeader: false,
    };
    view.rerender(createElement(FlexiClassroom, { roomName: "event-room-1" }));
    await flushPromises();
    expect(testState.getToken).toHaveBeenCalledOnce();
    expect(testState.roomLifecycle.unmounts).toBe(0);
  });

  it("reopens an eligible completed class from its closed state", async () => {
    testState.sessionStatus = {
      ...createSessionStatus(),
      status: "completed",
      isLive: false,
      canReopen: true,
      endedAt: Date.UTC(2026, 8, 2, 17, 58),
      endedByName: "Taylor Teacher",
    };

    render(createElement(FlexiClassroom, { roomName: "room-1" }));
    expect(screen.getByText("classroom.endedBy")).toBeTruthy();
    fireEvent.click(screen.getByText("classroom.reopenClass"));
    fireEvent.click(screen.getByText("classroom.confirmReopenClass"));
    await flushPromises();

    expect(testState.reopenLiveSession).toHaveBeenCalledWith({
      roomName: "room-1",
    });
    expect(screen.queryByText("classroom.endedBy")).toBeNull();
  });

  it("does not collapse the sidebar again when restoring the full classroom", async () => {
    const layoutListeners: Array<() => void> = [];
    vi.mocked(window.matchMedia).mockImplementation(
      (query) =>
        ({
          matches: query === "(orientation: portrait)",
          addEventListener: vi.fn((_event, listener) => {
            layoutListeners.push(listener as () => void);
          }),
          removeEventListener: vi.fn(),
        }) as unknown as MediaQueryList,
    );
    const view = render(
      createElement(PersistentClassroom, { isStudentView: false }),
    );
    await flushPromises();
    expect(testState.setSidebarOpen).toHaveBeenCalledTimes(1);
    testState.pathname = "/es/school";
    view.rerender(
      createElement(PersistentClassroom, { show: false, isStudentView: false }),
    );
    act(() => layoutListeners.forEach((listener) => listener()));
    expect(testState.setSidebarOpen).toHaveBeenCalledTimes(1);
    testState.pathname = "/es/school/classroom/room-1";
    view.rerender(createElement(PersistentClassroom, { isStudentView: false }));
    expect(testState.setSidebarOpen).toHaveBeenCalledTimes(1);
    expect(testState.roomLifecycle).toMatchObject({ mounts: 1, unmounts: 0 });
  });

  it("keeps floating controls enabled when the same room's view changes", async () => {
    const view = render(createElement(PersistentClassroom));
    await flushPromises();
    const room = screen.getByTestId("livekit-room");
    view.rerender(createElement(PersistentClassroom, { isStudentView: false }));
    expect(screen.getByTestId("livekit-room")).toBe(room);
    expect(
      screen.getByRole("button", { name: "openClassroomWindow" }),
    ).toBeTruthy();
    expect(testState.roomLifecycle).toMatchObject({ mounts: 1, unmounts: 0 });
  });

  it("keeps the student's LiveKit room and token while a quiz hides the miniview, then shows it on exit", async () => {
    const view = render(createElement(PersistentClassroom));
    await flushPromises();
    const room = screen.getByTestId("livekit-room");
    const token = testState.liveKitProps?.token;
    testState.pathname = "/es/school/classes/class-1";
    view.rerender(
      createElement(PersistentClassroom, { show: false, quiz: true }),
    );
    await flushPromises();

    const mini = document.querySelector<HTMLElement>("[data-classroom-mini]")!;
    expect(mini.hidden).toBe(true);
    expect(mini.contains(room)).toBe(true);
    expect(testState.liveKitProps?.token).toBe(token);
    expect(testState.roomLifecycle).toMatchObject({ mounts: 1, unmounts: 0 });
    fireEvent.change(screen.getByLabelText("Quiz answer"), {
      target: { value: "My answer" },
    });
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(testState.roomLifecycle).toMatchObject({ mounts: 1, unmounts: 0 });
    expect(testState.router.push).not.toHaveBeenCalled();

    view.rerender(createElement(PersistentClassroom, { show: false }));
    await flushPromises();
    expect(mini.hidden).toBe(false);
    expect(screen.getByTestId("livekit-room")).toBe(room);
    expect(testState.getToken).toHaveBeenCalledTimes(1);
    expect(testState.liveKitProps?.token).toBe(token);
    expect(testState.roomLifecycle).toMatchObject({ mounts: 1, unmounts: 0 });
  });

  it("retains one persistent room when React replays effects in StrictMode", async () => {
    const renderRoom = (show: boolean) =>
      createElement(
        StrictMode,
        null,
        createElement(PersistentClassroom, { show }),
      );
    const view = render(renderRoom(true));
    await flushPromises();
    const room = screen.getByTestId("livekit-room");
    const lifecycle = { ...testState.roomLifecycle };
    view.rerender(renderRoom(false));
    view.rerender(renderRoom(true));
    expect(screen.getByTestId("livekit-room")).toBe(room);
    expect(testState.roomLifecycle).toEqual(lifecycle);
    expect(testState.getToken).toHaveBeenCalledTimes(1);
  });

  it("preserves the report draft and restores its classroom when opened from the mini room", async () => {
    const view = render(
      createElement(PersistentClassroom, { isStudentView: false }),
    );
    await flushPromises();
    testState.pathname = "/es/school";
    view.rerender(
      createElement(PersistentClassroom, { show: false, isStudentView: false }),
    );
    fireEvent.click(screen.getByText("Open report"));
    fireEvent.change(screen.getByLabelText("Report notes"), {
      target: { value: "Saved draft" },
    });
    expect(testState.router.push).toHaveBeenCalledWith(
      "/es/school/classroom/room-1",
    );
    testState.pathname = "/es/school/classroom/room-1";
    view.rerender(createElement(PersistentClassroom, { isStudentView: false }));
    expect(
      (screen.getByLabelText("Report notes") as HTMLInputElement).value,
    ).toBe("Saved draft");
    expect(testState.roomLifecycle).toMatchObject({ mounts: 1, unmounts: 0 });
  });

  it("cleans up the persistent room after leaving or revoking authentication", async () => {
    const view = render(createElement(PersistentClassroom));
    await flushPromises();
    testState.pathname = "/es/school";
    view.rerender(createElement(PersistentClassroom, { show: false }));
    testState.currentUser = {
      user: null,
      isLoading: false,
      isAuthenticated: false,
    };
    view.rerender(createElement(PersistentClassroom, { show: false }));
    await flushPromises();
    expect(screen.queryByTestId("livekit-room")).toBeNull();
    expect(document.querySelector("[data-classroom-mini]")).toBeNull();
    expect(testState.roomLifecycle).toMatchObject({ mounts: 1, unmounts: 1 });
  });

  it("keeps the same live room in Document PiP while navigating and restores it on window close", async () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const external = frame.contentWindow!;
    external.close = vi.fn();
    const requestWindow = vi.fn(async () => external);
    vi.stubGlobal("documentPictureInPicture", { requestWindow });
    const view = render(
      createElement(PersistentClassroom, { isStudentView: false }),
    );
    await flushPromises();
    const originalRoom = screen.getByTestId("livekit-room");
    fireEvent.click(screen.getByRole("button", { name: "floatingWindow" }));
    await flushPromises();
    expect(within(external.document.body).getByTestId("livekit-room")).toBe(
      originalRoom,
    );
    testState.pathname = "/es/school";
    view.rerender(
      createElement(PersistentClassroom, { show: false, isStudentView: false }),
    );
    expect(external.document.body.contains(originalRoom)).toBe(true);
    act(() => external.dispatchEvent(new Event("pagehide")));
    expect(screen.getByTestId("livekit-room")).toBe(originalRoom);
    expect(originalRoom.closest("[data-classroom-mini]")).not.toBeNull();
    expect(testState.roomLifecycle).toMatchObject({ mounts: 1, unmounts: 0 });
    expect(testState.getToken).toHaveBeenCalledTimes(1);
    frame.remove();
  });

  it("restores the original classroom when its report is opened from Document PiP", async () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const external = frame.contentWindow!;
    external.close = vi.fn();
    vi.stubGlobal("documentPictureInPicture", {
      requestWindow: async () => external,
    });
    const view = render(
      createElement(PersistentClassroom, { isStudentView: false }),
    );
    await flushPromises();
    fireEvent.click(screen.getByRole("button", { name: "floatingWindow" }));
    await flushPromises();
    testState.pathname = "/es/school";
    view.rerender(
      createElement(PersistentClassroom, { show: false, isStudentView: false }),
    );
    fireEvent.click(within(external.document.body).getByText("Open report"));
    expect(screen.getByTestId("closeout")).toBeTruthy();
    expect(external.close).toHaveBeenCalledTimes(1);
    expect(testState.router.push).toHaveBeenCalledWith(
      "/es/school/classroom/room-1",
    );
    expect(testState.roomLifecycle).toMatchObject({ mounts: 1, unmounts: 0 });
    frame.remove();
  });

  it.each(["student", "staff", "companion"])(
    "updates the %s countdown without reconnecting the room",
    async (viewType) => {
      const props = {
        roomName: "room-1",
        isStudentView: viewType === "student",
        isCompanion: viewType === "companion",
      };
      const view = render(createElement(FlexiClassroom, props));
      await flushPromises();
      const initialOptions = testState.liveKitProps!.options;
      const initialConnectOptions = testState.liveKitProps!.connectOptions;
      expect(initialOptions).toMatchObject({
        adaptiveStream: true,
        dynacast: true,
      });
      expect(initialConnectOptions).toEqual({
        autoSubscribe: viewType !== "companion",
      });
      expect(testState.liveKitProps).toMatchObject({
        audio: false,
        video: false,
      });
      const sdkRoom = new Room(initialOptions);
      const sdkDefaults = new Room();
      expect(sdkRoom.options.publishDefaults).toEqual(
        sdkDefaults.options.publishDefaults,
      );
      expect(sdkRoom.options.audioCaptureDefaults).toEqual(
        sdkDefaults.options.audioCaptureDefaults,
      );
      expect(sdkRoom.options.videoCaptureDefaults).toEqual(
        sdkDefaults.options.videoCaptureDefaults,
      );
      expect(screen.getByRole("timer").textContent).toContain("30:00");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect(screen.getByRole("timer").textContent).toContain("29:59");
      vi.setSystemTime(new Date("2026-09-02T18:32:00.000Z"));
      fireEvent.focus(window);
      expect(screen.getByRole("timer").textContent).toContain("00:00");
      expect(testState.endSession).not.toHaveBeenCalled();
      testState.sessionStatus = {
        ...createSessionStatus(),
        liveExtensionEndsAt: Date.UTC(2026, 8, 2, 18, 40),
      };
      view.rerender(createElement(FlexiClassroom, props));
      expect(screen.getByRole("timer").textContent).toContain("+08:00");
      expect(testState.roomLifecycle).toMatchObject({ mounts: 1, unmounts: 0 });
      expect(testState.getToken).toHaveBeenCalledTimes(1);
      expect(testState.endSession).not.toHaveBeenCalled();
      expect(testState.liveKitProps!.options).toBe(initialOptions);
      expect(testState.liveKitProps!.connectOptions).toBe(
        initialConnectOptions,
      );
    },
  );

  it("keeps one LiveKit room mounted across two minute query refreshes", async () => {
    testState.queryLifecycle.simulateMinuteLoading = true;
    render(
      createElement(FlexiClassroom, {
        roomName: "room-1",
        isStudentView: true,
      }),
    );

    await flushPromises();
    await act(async () => {
      await testState.liveKitProps?.onConnected?.();
    });
    fireEvent.click(screen.getByRole("button", { name: "Finish entrance" }));

    expect(screen.getByTestId("livekit-room")).toBeTruthy();
    expect(testState.roomLifecycle).toMatchObject({ mounts: 1, unmounts: 0 });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_025);
    });

    expect(testState.queryLifecycle.loadingTransitions).toBe(1);
    expect(screen.queryByText("classroom.entering")).toBeNull();
    expect(screen.getByRole("timer").textContent).toContain("29:00");
    expect(testState.roomLifecycle).toMatchObject({ mounts: 1, unmounts: 0 });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(59_975);
    });

    expect(testState.queryLifecycle.loadingTransitions).toBe(2);
    expect(screen.queryByText("classroom.entering")).toBeNull();
    expect(screen.getByRole("timer").textContent).toContain("28:00");
    expect(screen.getByTestId("livekit-room")).toBeTruthy();
    expect(testState.roomLifecycle).toMatchObject({ mounts: 1, unmounts: 0 });
    expect(testState.getToken).toHaveBeenCalledTimes(1);
  });

  it("keeps the room mounted while schedule details refresh", async () => {
    const view = render(createElement(FlexiClassroom, { roomName: "room-1" }));
    await flushPromises();

    testState.scheduleDetails = undefined;
    view.rerender(createElement(FlexiClassroom, { roomName: "room-1" }));

    expect(screen.getByTestId("livekit-room")).toBeTruthy();
    expect(testState.roomLifecycle).toMatchObject({ mounts: 1, unmounts: 0 });
  });

  it("keeps the room mounted while the current user refreshes", async () => {
    const view = render(createElement(FlexiClassroom, { roomName: "room-1" }));
    await flushPromises();

    testState.currentUser = {
      user: undefined,
      isLoading: true,
      isAuthenticated: true,
    };
    view.rerender(createElement(FlexiClassroom, { roomName: "room-1" }));

    expect(screen.getByTestId("livekit-room")).toBeTruthy();
    expect(testState.roomLifecycle).toMatchObject({ mounts: 1, unmounts: 0 });
  });

  it("does not request another token when the same user object is refreshed", async () => {
    const view = render(createElement(FlexiClassroom, { roomName: "room-1" }));
    await flushPromises();

    testState.currentUser = {
      user: { _id: "user-1" },
      isLoading: false,
      isAuthenticated: true,
    };
    view.rerender(createElement(FlexiClassroom, { roomName: "room-1" }));
    await flushPromises();

    expect(testState.getToken).toHaveBeenCalledTimes(1);
  });

  it("requests a scoped token when the authenticated user changes", async () => {
    const view = render(createElement(FlexiClassroom, { roomName: "room-1" }));
    await flushPromises();

    testState.currentUser = {
      user: { _id: "user-2" },
      isLoading: false,
      isAuthenticated: true,
    };
    view.rerender(createElement(FlexiClassroom, { roomName: "room-1" }));
    await flushPromises();

    expect(testState.getToken).toHaveBeenCalledTimes(2);
    expect(testState.roomLifecycle).toMatchObject({ mounts: 2, unmounts: 1 });
  });

  it("requests a scoped token when companion mode changes", async () => {
    const view = render(createElement(FlexiClassroom, { roomName: "room-1" }));
    await flushPromises();

    view.rerender(
      createElement(FlexiClassroom, {
        roomName: "room-1",
        isCompanion: true,
      }),
    );
    await flushPromises();

    expect(testState.getToken).toHaveBeenNthCalledWith(1, {
      roomName: "room-1",
      isCompanion: false,
      expectedActivationId: "activation-1",
    });
    expect(testState.getToken).toHaveBeenNthCalledWith(2, {
      roomName: "room-1",
      isCompanion: true,
      expectedActivationId: "activation-1",
    });
    expect(testState.roomLifecycle).toMatchObject({ mounts: 2, unmounts: 1 });
  });

  it("unmounts the room after authentication is definitively revoked", async () => {
    const view = render(createElement(FlexiClassroom, { roomName: "room-1" }));
    await flushPromises();

    testState.currentUser = {
      user: null,
      isLoading: false,
      isAuthenticated: false,
    };
    view.rerender(createElement(FlexiClassroom, { roomName: "room-1" }));

    expect(screen.queryByTestId("livekit-room")).toBeNull();
    expect(testState.roomLifecycle).toMatchObject({ mounts: 1, unmounts: 1 });
  });

  it("requests one token when React replays effects in development", async () => {
    render(
      createElement(
        StrictMode,
        null,
        createElement(FlexiClassroom, { roomName: "room-1" }),
      ),
    );
    await flushPromises();

    expect(testState.getToken).toHaveBeenCalledTimes(1);
  });

  it("recovers from an initial token error without reloading the page", async () => {
    testState.getToken.mockRejectedValueOnce(new Error("temporary failure"));
    render(createElement(FlexiClassroom, { roomName: "room-1" }));
    await flushPromises();

    expect(screen.queryByTestId("livekit-room")).toBeNull();
    fireEvent.click(screen.getByText("classroom.tryAgain"));
    await flushPromises();

    expect(testState.getToken).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("livekit-room")).toBeTruthy();
  });

  it("keeps the room visible when LiveKit reports a connection error", async () => {
    render(createElement(FlexiClassroom, { roomName: "room-1" }));
    await flushPromises();

    act(() => {
      testState.liveKitProps?.onError?.(new Error("network interruption"));
    });

    expect(screen.getByTestId("livekit-room")).toBeTruthy();
    expect(screen.getByText("classroom.tryAgain")).toBeTruthy();
    expect(testState.roomLifecycle).toMatchObject({ mounts: 1, unmounts: 0 });
  });

  it("retries with a fresh token without reloading the page", async () => {
    render(createElement(FlexiClassroom, { roomName: "room-1" }));
    await flushPromises();

    act(() => {
      testState.liveKitProps?.onError?.(new Error("connection failed"));
    });
    fireEvent.click(screen.getByText("classroom.tryAgain"));
    await flushPromises();

    expect(testState.getToken).toHaveBeenCalledTimes(2);
    expect(testState.roomLifecycle).toMatchObject({ mounts: 2, unmounts: 1 });
    expect(screen.getByTestId("livekit-room")).toBeTruthy();
  });

  it("waits for the new room connection after retrying an already connected room", async () => {
    render(createElement(FlexiClassroom, { roomName: "room-1" }));
    await flushPromises();
    await act(async () => {
      await testState.liveKitProps?.onConnected?.();
    });
    fireEvent.click(screen.getByRole("button", { name: "Finish entrance" }));
    expect(screen.queryByText("classroom.entering")).toBeNull();

    act(() => {
      testState.liveKitProps?.onError?.(new Error("connection failed"));
    });
    fireEvent.click(screen.getByText("classroom.tryAgain"));
    await flushPromises();
    expect(testState.roomLifecycle).toMatchObject({ mounts: 2, unmounts: 1 });
    fireEvent.click(screen.getByRole("button", { name: "Finish entrance" }));
    expect(screen.getByText("classroom.entering")).toBeTruthy();
    await act(async () => {
      await testState.liveKitProps?.onConnected?.();
    });
    expect(screen.queryByText("classroom.entering")).toBeNull();
  });

  it("does not navigate away after an unexpected final disconnect", async () => {
    render(createElement(FlexiClassroom, { roomName: "room-1" }));
    await flushPromises();

    await act(async () => {
      await testState.liveKitProps?.onDisconnected?.(0);
    });

    expect(testState.router.push).not.toHaveBeenCalled();
    expect(screen.getByTestId("livekit-room")).toBeTruthy();
    expect(screen.getByText("classroom.tryAgain")).toBeTruthy();
  });

  it("does not retry automatically when the same identity opens another tab", async () => {
    render(createElement(FlexiClassroom, { roomName: "room-1" }));
    await flushPromises();

    await act(async () => {
      await testState.liveKitProps?.onDisconnected?.(
        DisconnectReason.DUPLICATE_IDENTITY,
      );
    });

    expect(testState.getToken).toHaveBeenCalledTimes(1);
    expect(testState.router.push).not.toHaveBeenCalled();
    expect(screen.getByText("classroom.duplicateSession")).toBeTruthy();
  });

  it("navigates after a client-initiated disconnect", async () => {
    render(createElement(FlexiClassroom, { roomName: "room-1" }));
    await flushPromises();

    await act(async () => {
      await testState.liveKitProps?.onDisconnected?.(1);
    });

    expect(testState.router.push).toHaveBeenCalledWith("/es/school");
  });

  it("does not replay entrance while saving student departure or navigating away", async () => {
    let finishLeave!: () => void;
    render(
      createElement(FlexiClassroom, {
        roomName: "room-1",
        isStudentView: true,
      }),
    );
    await flushPromises();
    await act(async () => {
      await testState.liveKitProps?.onConnected?.();
    });
    fireEvent.click(screen.getByRole("button", { name: "Finish entrance" }));
    expect(screen.queryByText("classroom.entering")).toBeNull();
    testState.logPresence.mockImplementationOnce(
      () => new Promise<null>((resolve) => (finishLeave = () => resolve(null))),
    );

    let departure: void | Promise<void>;
    act(() => {
      departure = testState.liveKitProps?.onDisconnected?.(
        DisconnectReason.CLIENT_INITIATED,
      );
    });
    expect(testState.router.push).not.toHaveBeenCalled();
    expect(screen.queryByText("classroom.entering")).toBeNull();
    expect(testState.roomLifecycle).toMatchObject({ mounts: 1, unmounts: 0 });
    await act(async () => {
      finishLeave();
      await departure;
    });
    expect(testState.router.push).toHaveBeenCalledWith("/es/school");
    expect(screen.queryByText("classroom.entering")).toBeNull();
  });

  it("unmounts only after a confirmed terminal session state", async () => {
    const view = render(createElement(FlexiClassroom, { roomName: "room-1" }));
    await flushPromises();

    testState.sessionStatus = {
      ...createSessionStatus(),
      status: "completed",
      isLive: false,
    };
    view.rerender(createElement(FlexiClassroom, { roomName: "room-1" }));

    expect(screen.queryByTestId("livekit-room")).toBeNull();
    expect(screen.getByText("classroom.classEnded")).toBeTruthy();
    expect(testState.roomLifecycle).toMatchObject({ mounts: 1, unmounts: 1 });
  });

  it("requests a fresh token when the same occurrence is reopened", async () => {
    testState.getToken
      .mockResolvedValueOnce("initial-token")
      .mockResolvedValueOnce("reopened-token");
    const view = render(createElement(FlexiClassroom, { roomName: "room-1" }));
    await flushPromises();
    expect(testState.roomLifecycle.mountedTokens).toEqual(["initial-token"]);

    testState.sessionStatus = {
      ...createSessionStatus(),
      status: "completed",
      isLive: false,
      canReopen: true,
      endedAt: Date.UTC(2026, 8, 2, 17, 58),
    };
    view.rerender(createElement(FlexiClassroom, { roomName: "room-1" }));
    expect(screen.queryByTestId("livekit-room")).toBeNull();

    testState.sessionStatus = {
      ...createSessionStatus(),
      status: "active",
      isLive: true,
      activationStartedAt: Date.UTC(2026, 8, 2, 18, 1),
      activationId: "activation-2",
    };
    view.rerender(createElement(FlexiClassroom, { roomName: "room-1" }));
    await flushPromises();

    expect(testState.getToken).toHaveBeenCalledTimes(2);
    expect(testState.roomLifecycle.mountedTokens).toEqual([
      "initial-token",
      "reopened-token",
    ]);
  });

  it("ignores a cleanup disconnect after a terminal state is confirmed", async () => {
    const view = render(createElement(FlexiClassroom, { roomName: "room-1" }));
    await flushPromises();
    const disconnect = testState.liveKitProps?.onDisconnected;

    testState.sessionStatus = {
      ...createSessionStatus(),
      status: "completed",
      isLive: false,
    };
    view.rerender(createElement(FlexiClassroom, { roomName: "room-1" }));
    await act(async () => {
      await disconnect?.(1);
    });

    expect(testState.router.push).not.toHaveBeenCalled();
    expect(screen.getByText("classroom.classEnded")).toBeTruthy();
  });

  it("preserves the report draft when the live room closes automatically", async () => {
    const view = render(createElement(FlexiClassroom, { roomName: "room-1" }));
    await flushPromises();
    fireEvent.click(screen.getByText("Open report"));
    const notes = screen.getByLabelText("Report notes");
    fireEvent.change(notes, { target: { value: "Unfinished lesson notes" } });
    testState.sessionStatus = {
      ...createSessionStatus(),
      status: "completed",
      isLive: false,
    };
    view.rerender(createElement(FlexiClassroom, { roomName: "room-1" }));
    expect(screen.queryByTestId("livekit-room")).toBeNull();
    expect(screen.getByLabelText("Report notes")).toBe(notes);
    expect((notes as HTMLInputElement).value).toBe("Unfinished lesson notes");
    expect(testState.router.push).not.toHaveBeenCalled();

    testState.scheduleDetails = {
      ...createScheduleDetails(),
      sessionClosureStatus: "completed",
    };
    fireEvent.click(screen.getByText("Save report"));
    view.rerender(createElement(FlexiClassroom, { roomName: "room-1" }));
    await flushPromises();
    expect(testState.endSession).not.toHaveBeenCalled();
    expect(screen.queryByTestId("closeout")).toBeNull();
  });

  it("keeps a manually opened closeout in fullscreen and lets it close", async () => {
    const fullscreenRoot = document.createElement("div");
    Object.defineProperty(document, "fullscreenElement", {
      configurable: true,
      value: fullscreenRoot,
    });
    const exitFullscreen = vi.fn(async () => undefined);
    Object.defineProperty(document, "exitFullscreen", {
      configurable: true,
      value: exitFullscreen,
    });

    render(createElement(FlexiClassroom, { roomName: "room-1" }));
    await flushPromises();
    fireEvent.click(screen.getByText("Open report"));

    expect(screen.getByTestId("closeout").dataset.required).toBe("false");
    expect(exitFullscreen).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText("Close report"));
    expect(screen.queryByTestId("closeout")).toBeNull();

    Object.defineProperty(document, "fullscreenElement", {
      configurable: true,
      value: null,
    });
  });

  it("opens a pending report on reentry only for its responsible person", async () => {
    testState.sessionStatus = {
      ...createSessionStatus(),
      status: "completed",
      isLive: false,
    };
    const view = render(createElement(FlexiClassroom, { roomName: "room-1" }));
    expect(screen.getByTestId("closeout").dataset.required).toBe("true");
    testState.currentUser.user = { _id: "other-staff" };
    view.rerender(createElement(FlexiClassroom, { roomName: "room-1" }));
    expect(screen.queryByTestId("closeout")).toBeNull();
  });

  it("keeps an automatic closeout required during the reopen window", () => {
    testState.sessionStatus = {
      ...createSessionStatus(),
      status: "completed",
      isLive: false,
      canReopen: true,
      endedAutomatically: true,
    };

    render(createElement(FlexiClassroom, { roomName: "room-1" }));

    expect(screen.getByTestId("closeout").dataset.required).toBe("true");
    expect(screen.getByText("Reopen from report")).toBeTruthy();
    expect(screen.queryByText("Close report")).toBeNull();
  });

  it("reopens directly from a required report and enters the new live activation", async () => {
    testState.sessionStatus = {
      ...createSessionStatus(),
      status: "completed",
      isLive: false,
      canReopen: true,
      endedAutomatically: true,
    };
    const view = render(createElement(FlexiClassroom, { roomName: "room-1" }));

    fireEvent.click(screen.getByText("Reopen from report"));
    await flushPromises();

    expect(testState.reopenLiveSession).toHaveBeenCalledOnce();
    expect(testState.reopenLiveSession).toHaveBeenCalledWith({
      roomName: "room-1",
    });
    expect(screen.queryByTestId("closeout")).toBeNull();
    expect(screen.queryByText("classroom.classEnded")).toBeNull();
    expect(testState.router.push).not.toHaveBeenCalled();

    testState.sessionStatus = {
      ...createSessionStatus(),
      status: "active",
      isLive: true,
      activationId: "activation-2",
    };
    view.rerender(createElement(FlexiClassroom, { roomName: "room-1" }));
    await flushPromises();

    expect(screen.getByTestId("livekit-room")).toBeTruthy();

    testState.sessionStatus = {
      ...testState.sessionStatus,
      status: "completed",
      isLive: false,
      canReopen: false,
    };
    view.rerender(createElement(FlexiClassroom, { roomName: "room-1" }));
    expect(screen.getByTestId("closeout").dataset.required).toBe("true");
  });

  it("keeps the required report open when reopening fails", async () => {
    testState.sessionStatus = {
      ...createSessionStatus(),
      status: "completed",
      isLive: false,
      canReopen: true,
    };
    testState.reopenLiveSession.mockRejectedValueOnce(new Error("expired"));
    render(createElement(FlexiClassroom, { roomName: "room-1" }));

    fireEvent.click(screen.getByText("Reopen from report"));
    await flushPromises();

    expect(screen.getByTestId("closeout").dataset.required).toBe("true");
    expect(screen.getByText("Reopen from report")).toBeTruthy();
  });

  it("does not force a closeout for students or companion devices", () => {
    testState.sessionStatus = {
      ...createSessionStatus(),
      status: "completed",
      isLive: false,
    };
    const view = render(
      createElement(FlexiClassroom, {
        roomName: "room-1",
        isStudentView: true,
      }),
    );
    expect(screen.queryByTestId("closeout")).toBeNull();
    view.rerender(
      createElement(FlexiClassroom, { roomName: "room-1", isCompanion: true }),
    );
    expect(screen.queryByTestId("closeout")).toBeNull();
  });

  it("closes a pending report when another authorized device completes it", () => {
    testState.sessionStatus = {
      ...createSessionStatus(),
      status: "completed",
      isLive: false,
    };
    const view = render(createElement(FlexiClassroom, { roomName: "room-1" }));
    expect(screen.getByTestId("closeout")).toBeTruthy();
    testState.scheduleDetails = {
      ...createScheduleDetails(),
      sessionClosureStatus: "completed",
    };
    view.rerender(createElement(FlexiClassroom, { roomName: "room-1" }));
    expect(screen.queryByTestId("closeout")).toBeNull();
  });

  it("keeps the report open if ending the live room fails", async () => {
    testState.endSession.mockRejectedValueOnce(new Error("temporary failure"));
    render(createElement(FlexiClassroom, { roomName: "room-1" }));
    await flushPromises();
    fireEvent.click(screen.getByText("Open report"));
    fireEvent.click(screen.getByText("Save report"));
    await flushPromises();
    expect(screen.getByTestId("closeout")).toBeTruthy();
    fireEvent.click(screen.getByText("Save report"));
    await flushPromises();
    expect(testState.endSession).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId("closeout")).toBeNull();
  });

  it("unmounts when Convex confirms that the room no longer exists", async () => {
    const view = render(createElement(FlexiClassroom, { roomName: "room-1" }));
    await flushPromises();

    testState.sessionStatus = null;
    view.rerender(createElement(FlexiClassroom, { roomName: "room-1" }));

    expect(screen.queryByTestId("livekit-room")).toBeNull();
    expect(screen.getByText("classroom.notFound")).toBeTruthy();
    expect(testState.roomLifecycle).toMatchObject({ mounts: 1, unmounts: 1 });
  });

  it("does not reuse the previous room or token when roomName changes", async () => {
    const view = render(createElement(FlexiClassroom, { roomName: "room-1" }));
    await flushPromises();

    testState.sessionStatus = {
      ...createSessionStatus(),
      scheduleId: "schedule-2",
    };
    testState.scheduleDetails = createScheduleDetails("room-2");
    view.rerender(createElement(FlexiClassroom, { roomName: "room-2" }));
    await flushPromises();

    expect(testState.roomLifecycle).toMatchObject({ mounts: 2, unmounts: 1 });
    expect(testState.roomLifecycle.mountedTokens).toEqual([
      "token-room-1",
      "token-room-2",
    ]);
  });

  it("joins immediately when Convex changes a waiting session to live", async () => {
    testState.sessionStatus = {
      ...createSessionStatus(),
      roomAdmin: false,
      isLive: false,
      leadershipRole: null,
    };
    const view = render(
      createElement(FlexiClassroom, {
        roomName: "room-1",
        isStudentView: true,
      }),
    );

    expect(screen.queryByTestId("livekit-room")).toBeNull();
    expect(testState.getToken).not.toHaveBeenCalled();

    testState.sessionStatus = {
      ...createSessionStatus(),
      roomAdmin: false,
      isLive: true,
      leadershipRole: null,
    };
    view.rerender(
      createElement(FlexiClassroom, {
        roomName: "room-1",
        isStudentView: true,
      }),
    );
    await flushPromises();

    expect(screen.getByTestId("livekit-room")).toBeTruthy();
    expect(testState.getToken).toHaveBeenCalledTimes(1);
  });
});
