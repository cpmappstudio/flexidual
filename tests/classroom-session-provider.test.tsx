import { useEffect } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ClassroomSessionOutlet,
  ClassroomSessionProvider,
} from "@/components/classroom/classroom-session-provider";
import { useClassroomPresentation } from "@/components/classroom/classroom-presentation";
import { ClassroomWindowControls } from "@/components/classroom/classroom-window-controls";
import { useClassroomFloatingSuspension } from "@/components/classroom/classroom-floating-suspension";

const state = vi.hoisted(() => ({
  pathname: "/es/school/classroom/room-1",
  push: vi.fn(),
  mounts: vi.fn(),
  unmounts: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => state.pathname,
  useRouter: () => ({ push: state.push }),
}));
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/components/classroom/flexi-classroom-client", () => ({
  default: function Classroom() {
    const presentation = useClassroomPresentation()!;
    const report = presentation.reportPersistence;
    useEffect(() => {
      state.mounts();
      report({ canPersist: true, needsFullView: false });
      return () => {
        state.unmounts();
      };
    }, [report]);
    return (
      <>
        <input aria-label="Whiteboard state" defaultValue="" />
        <button
          onClick={() => report({ canPersist: true, needsFullView: true })}
        >
          Open full-view report
        </button>
        <span data-testid="presentation-mode">{presentation.mode}</span>
        <ClassroomWindowControls compact={presentation.mode === "compact"} />
      </>
    );
  },
}));

function Quiz() {
  useClassroomFloatingSuspension(true);
  return <input aria-label="Quiz answer" />;
}

function View({
  classroom = true,
  quiz = false,
}: {
  classroom?: boolean;
  quiz?: boolean;
}) {
  return (
    <ClassroomSessionProvider>
      {classroom && (
        <ClassroomSessionOutlet
          roomName="room-1"
          classroomPath="/es/school/classroom/room-1"
        />
      )}
      {quiz && <Quiz />}
    </ClassroomSessionProvider>
  );
}

describe("classroom miniview", () => {
  beforeEach(() => {
    state.pathname = "/es/school/classroom/room-1";
    vi.clearAllMocks();
    Object.defineProperty(
      HTMLVideoElement.prototype,
      "webkitSetPresentationMode",
      {
        configurable: true,
        value: vi.fn(),
      },
    );
    vi.stubGlobal("documentPictureInPicture", undefined);
  });
  afterEach(() => {
    cleanup();
    delete (
      HTMLVideoElement.prototype as HTMLVideoElement & {
        webkitSetPresentationMode?: unknown;
      }
    ).webkitSetPresentationMode;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("minimizes and restores the same classroom without opening a browser window", () => {
    const open = vi.spyOn(window, "open");
    render(<View />);
    const board = screen.getByLabelText("Whiteboard state");
    fireEvent.change(board, { target: { value: "Existing drawing" } });
    fireEvent.click(screen.getByRole("button", { name: "floatingWindow" }));
    const mini = document.querySelector("[data-classroom-mini]")!;
    expect(mini.contains(board)).toBe(true);
    expect((mini as HTMLElement).hidden).toBe(false);
    expect(screen.getByTestId("presentation-mode").textContent).toBe("compact");
    expect(screen.queryByRole("button", { name: "floatingWindow" })).toBeNull();
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "returnToClassroom" }));
    expect(screen.getByLabelText("Whiteboard state")).toBe(board);
    expect((board as HTMLInputElement).value).toBe("Existing drawing");
    expect(screen.getByTestId("presentation-mode").textContent).toBe("full");
    expect((mini as HTMLElement).hidden).toBe(true);
    expect(state.mounts).toHaveBeenCalledTimes(1);
    expect(state.unmounts).not.toHaveBeenCalled();
  });

  it("preserves the same classroom while navigating away and back", () => {
    const view = render(<View />);
    const board = screen.getByLabelText("Whiteboard state");
    fireEvent.change(board, { target: { value: "Keep drawing" } });
    state.pathname = "/es/school/calendar";
    view.rerender(<View classroom={false} />);
    expect(
      document.querySelector("[data-classroom-mini]")?.contains(board),
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "returnToClassroom" }));
    expect(state.push).toHaveBeenCalledWith("/es/school/classroom/room-1");
    state.pathname = "/es/school/classroom/room-1";
    view.rerender(<View />);
    expect(screen.getByLabelText("Whiteboard state")).toBe(board);
    expect((board as HTMLInputElement).value).toBe("Keep drawing");
    expect(screen.getByTestId("presentation-mode").textContent).toBe("full");
    expect(state.mounts).toHaveBeenCalledTimes(1);
    expect(state.unmounts).not.toHaveBeenCalled();
  });

  it("does not move an already restored classroom when a full-view dialog opens", () => {
    render(<View />);
    const board = screen.getByLabelText("Whiteboard state");
    const host = board.parentElement!;
    const outlet = host.parentElement!;
    const append = vi.spyOn(outlet, "append");

    fireEvent.click(
      screen.getByRole("button", { name: "Open full-view report" }),
    );

    expect(append).not.toHaveBeenCalled();
    expect(host.parentElement).toBe(outlet);
  });

  it.each([false, true])(
    "hides the classroom during a quiz and restores it without remounting (already minimized: %s)",
    (minimized) => {
      const view = render(<View />);
      const board = screen.getByLabelText("Whiteboard state");
      fireEvent.change(board, { target: { value: "Keep drawing" } });
      if (minimized)
        fireEvent.click(screen.getByRole("button", { name: "floatingWindow" }));

      state.pathname = "/es/school/classes/class-1";
      view.rerender(<View classroom={false} quiz />);
      const mini = document.querySelector<HTMLElement>(
        "[data-classroom-mini]",
      )!;
      expect(mini.hidden).toBe(true);
      expect(mini.contains(board)).toBe(true);
      expect(
        screen.queryByRole("button", { name: "returnToClassroom" }),
      ).toBeNull();
      expect(screen.getByRole("textbox", { name: "Quiz answer" })).toBeTruthy();
      expect(state.push).not.toHaveBeenCalled();
      expect(state.mounts).toHaveBeenCalledTimes(1);
      expect(state.unmounts).not.toHaveBeenCalled();

      view.rerender(<View classroom={false} />);
      expect(mini.hidden).toBe(false);
      expect(
        screen.getByRole("button", { name: "returnToClassroom" }),
      ).toBeTruthy();
      expect(screen.getByLabelText("Whiteboard state")).toBe(board);
      expect((board as HTMLInputElement).value).toBe("Keep drawing");
      expect(state.mounts).toHaveBeenCalledTimes(1);
      expect(state.unmounts).not.toHaveBeenCalled();
    },
  );

  it.each(["document", "popup"])(
    "closes an open %s window during a quiz and restores the same room in the miniview",
    async (kind) => {
      const frame = document.createElement("iframe");
      document.body.append(frame);
      const external = frame.contentWindow!;
      external.close = vi.fn(() =>
        external.dispatchEvent(new Event("pagehide")),
      );
      const open = vi.spyOn(window, "open").mockReturnValue(external);
      if (kind === "document") {
        vi.stubGlobal("documentPictureInPicture", {
          requestWindow: vi.fn(async () => external),
        });
      } else {
        delete (
          HTMLVideoElement.prototype as HTMLVideoElement & {
            webkitSetPresentationMode?: unknown;
          }
        ).webkitSetPresentationMode;
      }
      const view = render(<View />);
      const board = screen.getByLabelText("Whiteboard state");
      await act(async () => {
        fireEvent.click(
          screen.getByRole("button", {
            name:
              kind === "document" ? "floatingWindow" : "openClassroomWindow",
          }),
        );
      });
      expect(external.document.body.contains(board)).toBe(true);

      state.pathname = "/es/school/classes/class-1";
      view.rerender(<View classroom={false} quiz />);
      const mini = document.querySelector<HTMLElement>(
        "[data-classroom-mini]",
      )!;
      expect(external.close).toHaveBeenCalledTimes(1);
      expect(mini.hidden).toBe(true);
      expect(mini.contains(board)).toBe(true);
      expect(state.push).not.toHaveBeenCalled();

      view.rerender(<View classroom={false} />);
      expect(mini.hidden).toBe(false);
      expect(screen.getByLabelText("Whiteboard state")).toBe(board);
      expect(
        screen.getByRole("button", { name: "returnToClassroom" }),
      ).toBeTruthy();
      expect(open).toHaveBeenCalledTimes(kind === "popup" ? 1 : 0);
      expect(state.mounts).toHaveBeenCalledTimes(1);
      expect(state.unmounts).not.toHaveBeenCalled();
      frame.remove();
    },
  );

  it("restores Chrome's closed Document PiP into a miniview with only the restore action", async () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const external = frame.contentWindow!;
    external.close = vi.fn();
    vi.stubGlobal("documentPictureInPicture", {
      requestWindow: vi.fn(async () => external),
    });
    const view = render(<View />);
    const board = screen.getByLabelText("Whiteboard state");
    fireEvent.change(board, { target: { value: "Keep drawing" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "floatingWindow" }));
    });
    expect(external.document.body.contains(board)).toBe(true);
    state.pathname = "/es/school/calendar";
    view.rerender(<View classroom={false} />);
    act(() => external.dispatchEvent(new Event("pagehide")));
    expect(
      document.querySelector("[data-classroom-mini]")?.contains(board),
    ).toBe(true);
    expect(screen.getByTestId("presentation-mode").textContent).toBe("compact");
    expect(
      screen.getAllByRole("button", { name: "returnToClassroom" }),
    ).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "floatingWindow" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "returnToClassroom" }));
    expect(state.push).toHaveBeenCalledWith("/es/school/classroom/room-1");
    state.pathname = "/es/school/classroom/room-1";
    view.rerender(<View />);
    expect(screen.getByLabelText("Whiteboard state")).toBe(board);
    expect((board as HTMLInputElement).value).toBe("Keep drawing");
    expect(screen.getByRole("button", { name: "floatingWindow" })).toBeTruthy();
    expect(state.mounts).toHaveBeenCalledTimes(1);
    expect(state.unmounts).not.toHaveBeenCalled();
    frame.remove();
  });
});
