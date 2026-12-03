import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  MessageScrollerThread,
  type ScrollMessage,
} from "./fixtures/message-scroller";

const resizeCallbacks = new Set<ResizeObserverCallback>();
const originalScrollTo = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  "scrollTo",
);
const initialItems = Array.from({ length: 20 }, (_, index) => ({
  id: `message-${index}`,
  height: 80,
}));

function rows() {
  return Array.from(
    document.querySelectorAll<HTMLElement>(
      '[data-slot="message-scroller-item"]',
    ),
  );
}

function rowHeight(row: HTMLElement) {
  return Number.parseFloat((row.firstElementChild as HTMLElement).style.height);
}

function contentHeight() {
  const items = rows();
  return (
    items.reduce((sum, row) => sum + rowHeight(row), 0) +
    Math.max(0, items.length - 1) * 4
  );
}

async function settle() {
  await act(async () => {
    await Promise.resolve();
    vi.advanceTimersByTime(64);
  });
}

async function resize() {
  act(() => {
    for (const callback of resizeCallbacks) callback([], {} as ResizeObserver);
  });
  await settle();
}

function scroll(viewport: HTMLElement, top: number) {
  viewport.scrollTop = top;
  fireEvent.scroll(viewport);
}

function upwardGesture(viewport: HTMLElement, input: string) {
  if (input === "wheel") {
    fireEvent.wheel(viewport, { deltaY: -2 });
  } else if (input === "touch") {
    fireEvent.touchStart(viewport, { touches: [{ clientY: 100 }] });
    fireEvent.touchMove(viewport, { touches: [{ clientY: 102 }] });
  } else if (input === "scrollbar") {
    fireEvent.pointerDown(viewport);
  } else {
    fireEvent.keyDown(viewport, {
      key: input === "Shift+Space" ? " " : input,
      shiftKey: input === "Shift+Space",
    });
  }
}

function mountThread() {
  const view = render(<MessageScrollerThread items={initialItems} />);
  const viewport = view.container.querySelector<HTMLElement>(
    '[data-slot="message-scroller-viewport"]',
  )!;
  const update = (items: ScrollMessage[]) =>
    view.rerender(<MessageScrollerThread items={items} />);
  return { ...view, viewport, update };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private callback: ResizeObserverCallback) {
        resizeCallbacks.add(callback);
      }
      observe() {}
      unobserve() {}
      disconnect() {
        resizeCallbacks.delete(this.callback);
      }
    },
  );
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.dataset.slot === "message-scroller-viewport" ? 400 : 0;
    },
  );
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(
    () => Math.max(400, contentHeight()),
  );
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      const viewport = document.querySelector<HTMLElement>(
        '[data-slot="message-scroller-viewport"]',
      );
      const items = rows();
      const index = items.indexOf(this);
      if (index >= 0) {
        const top = items
          .slice(0, index)
          .reduce((sum, row) => sum + rowHeight(row) + 4, 0);
        return new DOMRect(
          0,
          top - (viewport?.scrollTop ?? 0),
          640,
          rowHeight(this),
        );
      }
      return new DOMRect(0, 0, 640, this === viewport ? 400 : contentHeight());
    },
  );
  Object.defineProperty(HTMLElement.prototype, "scrollTo", {
    configurable: true,
    value: function (this: HTMLElement, options: ScrollToOptions) {
      this.scrollTop = Math.max(
        0,
        Math.min(options.top ?? 0, this.scrollHeight - this.clientHeight),
      );
    },
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resizeCallbacks.clear();
  if (originalScrollTo) {
    Object.defineProperty(HTMLElement.prototype, "scrollTo", originalScrollTo);
  } else {
    Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
  }
});

test.each([
  "PageUp",
  "Home",
  "ArrowUp",
  "Shift+Space",
  "wheel",
  "touch",
  "scrollbar",
])(
  "%s stays released when a two-pixel upward scroll is followed by row growth",
  async (input) => {
    const { viewport, update } = mountThread();
    await settle();
    const bottom = viewport.scrollHeight - viewport.clientHeight;
    expect(viewport.scrollTop).toBe(bottom);

    upwardGesture(viewport, input);
    scroll(viewport, bottom - 2);
    await settle();
    update(
      initialItems.map((item, index) =>
        index === 0 ? { ...item, height: item.height + 100 } : item,
      ),
    );
    // Match native scroll anchoring when a row above the reader grows.
    scroll(viewport, bottom - 2 + 100);
    await resize();
    expect(
      viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop,
    ).toBe(2);

    scroll(viewport, viewport.scrollTop - 300);
    await resize();
    expect(
      viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop,
    ).toBe(302);
  },
);

test("an upward gesture stays released before the first scroll frame and after a shrinking row clamps the viewport", async () => {
  const { viewport, update } = mountThread();
  await settle();
  upwardGesture(viewport, "PageUp");
  const writes = vi.spyOn(viewport, "scrollTop", "set");
  await resize();
  expect(writes).not.toHaveBeenCalled();

  scroll(viewport, viewport.scrollTop - 2);
  update(
    initialItems.map((item, index) =>
      index === 0 ? { ...item, height: 20 } : item,
    ),
  );
  scroll(viewport, viewport.scrollHeight - viewport.clientHeight);
  writes.mockClear();
  await resize();
  expect(writes).not.toHaveBeenCalled();
});

test.each(["wheel", "End", "button", "touch", "scrollbar"])(
  "new messages do not move the reader, and %s can resume following",
  async (input) => {
    const { viewport, update, getByRole } = mountThread();
    await settle();
    upwardGesture(viewport, "PageUp");
    scroll(viewport, viewport.scrollTop - 300);
    const readingPosition = viewport.scrollTop;
    const withNewMessage = [
      ...initialItems,
      { id: "new-message", height: 100 },
    ];
    update(withNewMessage);
    await resize();
    expect(viewport.scrollTop).toBe(readingPosition);

    if (input === "button") {
      fireEvent.click(getByRole("button", { name: "Latest messages" }));
    } else {
      if (input === "wheel") fireEvent.wheel(viewport, { deltaY: 300 });
      else if (input === "touch") {
        fireEvent.touchStart(viewport, { touches: [{ clientY: 100 }] });
        fireEvent.touchMove(viewport, { touches: [{ clientY: 90 }] });
      } else if (input === "scrollbar") fireEvent.pointerDown(viewport);
      else fireEvent.keyDown(viewport, { key: input });
      scroll(viewport, viewport.scrollHeight - viewport.clientHeight);
    }
    await settle();
    update([...withNewMessage, { id: "latest-message", height: 100 }]);
    await resize();
    expect(viewport.scrollTop).toBe(
      viewport.scrollHeight - viewport.clientHeight,
    );
  },
);

test.each(["none", "downward wheel", "horizontal wheel", "zoom"])(
  "following at the bottom survives %s and content growth",
  async (input) => {
    const { viewport, update } = mountThread();
    await settle();
    if (input !== "none") {
      fireEvent.wheel(viewport, {
        deltaY: input === "horizontal wheel" ? 0 : 100,
        deltaX: input === "horizontal wheel" ? 100 : 0,
        ctrlKey: input === "zoom",
      });
    }
    update([...initialItems, { id: "new-message", height: 100 }]);
    await resize();
    expect(viewport.scrollTop).toBe(
      viewport.scrollHeight - viewport.clientHeight,
    );
  },
);

test("a downward gesture at the clamped bottom resumes following without a scroll event", async () => {
  const { viewport, update } = mountThread();
  await settle();
  upwardGesture(viewport, "PageUp");
  await resize();
  fireEvent.wheel(viewport, { deltaY: 100 });
  update([...initialItems, { id: "new-message", height: 100 }]);
  await resize();
  expect(viewport.scrollTop).toBe(
    viewport.scrollHeight - viewport.clientHeight,
  );
});

test("manual return to the bottom respects autoScroll=false", async () => {
  const view = render(
    <MessageScrollerThread items={initialItems} autoScroll={false} />,
  );
  const viewport = view.container.querySelector<HTMLElement>(
    '[data-slot="message-scroller-viewport"]',
  )!;
  await settle();
  fireEvent.wheel(viewport, { deltaY: 100 });
  const position = viewport.scrollTop;
  view.rerender(
    <MessageScrollerThread
      items={[...initialItems, { id: "new-message", height: 100 }]}
      autoScroll={false}
    />,
  );
  await resize();
  expect(viewport.scrollTop).toBe(position);
});
