import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  MessageScrollerThread,
  type ScrollMessage,
} from "./fixtures/message-scroller";
import { CHAT_PAGE_SIZE } from "@/components/chat/chat-message-history";

const resizeCallbacks = new Set<ResizeObserverCallback>();
const intersections: {
  callback: IntersectionObserverCallback;
  options: IntersectionObserverInit;
  targets: Set<Element>;
}[] = [];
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
  const height = Number.parseFloat(
    (row.firstElementChild as HTMLElement).style.height,
  );
  return Number.isFinite(height) ? height : 32;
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

function intersection(
  target: Element,
  isIntersecting: boolean,
): IntersectionObserverEntry {
  const rect = target.getBoundingClientRect();
  return {
    target,
    isIntersecting,
    boundingClientRect: rect,
    intersectionRect: isIntersecting ? rect : new DOMRect(),
    intersectionRatio: isIntersecting ? 1 : 0,
    rootBounds: null,
    time: 0,
  };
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
    "IntersectionObserver",
    class {
      private observed;
      constructor(
        callback: IntersectionObserverCallback,
        options: IntersectionObserverInit = {},
      ) {
        this.observed = { callback, options, targets: new Set<Element>() };
        intersections.push(this.observed);
      }
      observe(target: Element) {
        this.observed.targets.add(target);
      }
      unobserve(target: Element) {
        this.observed.targets.delete(target);
      }
      disconnect() {
        this.observed.targets.clear();
      }
    },
  );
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
  intersections.length = 0;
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

test("loaded messages keep their real layout outside the visible area", () => {
  mountThread();
  for (const row of rows()) {
    expect(row.className).not.toMatch(
      /content-visibility|contain-intrinsic-size/,
    );
    expect(row.style.contentVisibility).not.toBe("auto");
    expect(row.style.containIntrinsicSize).toBe("");
  }
});

test("the latest-message button uses positioning supported by the installed CSS compiler", () => {
  const { getByRole } = mountThread();
  const button = getByRole("button", { name: "Latest messages", hidden: true });
  expect(button.classList.contains("start-1/2")).toBe(true);
  expect(button.classList.contains("inset-s-1/2")).toBe(false);
});

test("prepending history preserves the visible message despite a fixed notice and a replaced day marker", async () => {
  const { viewport, update } = mountThread();
  await settle();
  upwardGesture(viewport, "wheel");
  scroll(viewport, 520);
  const anchor = viewport.querySelector<HTMLElement>(
    '[data-message-id="message-6"]',
  )!;
  const before = anchor.getBoundingClientRect().top;
  update([
    ...Array.from({ length: 40 }, (_, index) => ({
      id: `older-${index}`,
      height: 60 + (index % 5) * 20,
    })),
    ...initialItems,
  ]);
  await settle();
  expect(anchor.isConnected).toBe(true);
  expect(anchor.getBoundingClientRect().top).toBe(before);
});

test("history preservation does not apply a second correction when native anchoring already handled the prepend", async () => {
  const { viewport, update } = mountThread();
  await settle();
  upwardGesture(viewport, "wheel");
  scroll(viewport, 520);
  const anchor = viewport.querySelector<HTMLElement>(
    '[data-message-id="message-6"]',
  )!;
  const before = anchor.getBoundingClientRect().top;
  const oldHeight = contentHeight();
  const oldCount = rows().length;
  const measure = vi
    .mocked(HTMLElement.prototype.getBoundingClientRect)
    .getMockImplementation()!;
  let nativelyAnchored = false;
  vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(
    function (this: HTMLElement) {
      if (!nativelyAnchored && rows().length > oldCount) {
        nativelyAnchored = true;
        viewport.scrollTop += contentHeight() - oldHeight;
      }
      return measure.call(this);
    },
  );
  update([{ id: "older-message", height: 100 }, ...initialItems]);
  await settle();
  expect(nativelyAnchored).toBe(true);
  expect(anchor.getBoundingClientRect().top).toBe(before);
});

test("prepending while following the latest message keeps the viewport at the end", async () => {
  const { viewport, update } = mountThread();
  await settle();
  update([{ id: "older-message", height: 100 }, ...initialItems]);
  await settle();
  expect(viewport.scrollTop).toBe(
    viewport.scrollHeight - viewport.clientHeight,
  );
});

test("history prefetch uses one viewport of lookahead, requests once, and rearms after the next page", async () => {
  const loadMore = vi.fn();
  const view = render(
    <MessageScrollerThread
      items={initialItems}
      history={{ status: "CanLoadMore", loadMore }}
    />,
  );
  await settle();
  const sentinel = view.getByRole("button", {
    name: "Load earlier messages",
  }).parentElement!;
  const observer = intersections.find((entry) => entry.targets.has(sentinel))!;
  const viewport = view.container.querySelector(
    '[data-slot="message-scroller-viewport"]',
  );
  expect(observer.options.root).toBe(viewport);
  expect(observer.options.rootMargin).toBe("400px 0px 0px 0px");
  act(() =>
    observer.callback(
      [intersection(sentinel, false)],
      {} as IntersectionObserver,
    ),
  );
  expect(loadMore).not.toHaveBeenCalled();
  act(() => {
    for (let i = 0; i < 3; i++) {
      observer.callback(
        [intersection(sentinel, true)],
        {} as IntersectionObserver,
      );
    }
  });
  expect(loadMore).toHaveBeenCalledExactlyOnceWith(CHAT_PAGE_SIZE);

  view.rerender(
    <MessageScrollerThread
      items={initialItems}
      history={{ status: "LoadingMore", loadMore }}
    />,
  );
  expect(
    view
      .getByRole("button", { name: "Load earlier messages" })
      .hasAttribute("disabled"),
  ).toBe(true);
  view.rerender(
    <MessageScrollerThread
      items={initialItems}
      history={{ status: "CanLoadMore", loadMore }}
    />,
  );
  const next = intersections.find((entry) => entry.targets.has(sentinel))!;
  expect(next).not.toBe(observer);
  act(() =>
    next.callback([intersection(sentinel, true)], {} as IntersectionObserver),
  );
  expect(loadMore).toHaveBeenCalledTimes(2);
});

test("prefetch adapts to a resized or newly shown viewport and ignores callbacks after unmount", async () => {
  const loadMore = vi.fn();
  const view = render(
    <MessageScrollerThread
      items={initialItems}
      history={{ status: "CanLoadMore", loadMore }}
    />,
  );
  const viewport = view.container.querySelector<HTMLElement>(
    '[data-slot="message-scroller-viewport"]',
  )!;
  const sentinel = view.getByRole("button", {
    name: "Load earlier messages",
  }).parentElement!;
  Object.defineProperty(viewport, "clientHeight", {
    configurable: true,
    get: () => 700,
  });
  await resize();
  const observer = intersections.find((entry) => entry.targets.has(sentinel))!;
  expect(observer.options.rootMargin).toBe("700px 0px 0px 0px");
  view.unmount();
  act(() =>
    observer.callback(
      [intersection(sentinel, true)],
      {} as IntersectionObserver,
    ),
  );
  expect(loadMore).not.toHaveBeenCalled();
});

test("removing the history loader preserves the message and does not expose the latest message", async () => {
  const loadMore = vi.fn();
  const view = render(
    <MessageScrollerThread
      items={initialItems}
      history={{ status: "LoadingMore", loadMore }}
    />,
  );
  await settle();
  const viewport = view.container.querySelector<HTMLElement>(
    '[data-slot="message-scroller-viewport"]',
  )!;
  upwardGesture(viewport, "wheel");
  scroll(viewport, 520);
  const anchor = viewport.querySelector<HTMLElement>(
    '[data-message-id="message-6"]',
  )!;
  const latest = viewport.querySelector<HTMLElement>(
    '[data-message-id="message-19"]',
  )!;
  const before = anchor.getBoundingClientRect().top;
  const visibility = intersections.find((entry) => entry.targets.has(latest))!;
  act(() =>
    visibility.callback(
      [intersection(latest, false), intersection(anchor, true)],
      {} as IntersectionObserver,
    ),
  );
  await settle();
  view.rerender(<MessageScrollerThread items={initialItems} />);
  await settle();
  expect(anchor.getBoundingClientRect().top).toBe(before);
  expect(latest.getBoundingClientRect().top).toBeGreaterThan(
    viewport.clientHeight,
  );
  expect(view.getByLabelText("Visible messages").textContent).toBe("message-6");
});

test("the manual history-loading button remains available", () => {
  const loadMore = vi.fn();
  const view = render(
    <MessageScrollerThread
      items={initialItems}
      history={{ status: "CanLoadMore", loadMore }}
    />,
  );
  fireEvent.click(view.getByRole("button", { name: "Load earlier messages" }));
  expect(loadMore).toHaveBeenCalledExactlyOnceWith(CHAT_PAGE_SIZE);
});

test("an initially hidden chat does not prefetch until its viewport is shown", async () => {
  const height = vi.spyOn(HTMLElement.prototype, "clientHeight", "get");
  height.mockReturnValue(0);
  const loadMore = vi.fn();
  const view = render(
    <MessageScrollerThread
      items={initialItems}
      history={{ status: "CanLoadMore", loadMore }}
    />,
  );
  const sentinel = view.getByRole("button", {
    name: "Load earlier messages",
  }).parentElement!;
  expect(
    intersections.find((entry) => entry.targets.has(sentinel)),
  ).toBeUndefined();
  height.mockImplementation(function (this: HTMLElement) {
    return this.dataset.slot === "message-scroller-viewport" ? 400 : 0;
  });
  await resize();
  const observer = intersections.find((entry) => entry.targets.has(sentinel))!;
  expect(observer.options.rootMargin).toBe("400px 0px 0px 0px");
  act(() =>
    observer.callback(
      [intersection(sentinel, true)],
      {} as IntersectionObserver,
    ),
  );
  expect(loadMore).toHaveBeenCalledExactlyOnceWith(CHAT_PAGE_SIZE);
});
