import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { CourseQuizQuestionImage } from "@/components/teaching/classes/course-quiz-question-image";
import type { Id } from "@/convex/_generated/dataModel";
import en from "@/messages/en.json";
const request = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/use-authenticated-file-request", () => ({
  useAuthenticatedFileRequest: () => request,
}));
const image = {
  id: "image" as Id<"courseQuizImages">,
  alt: "Four counters in a row",
};
beforeEach(() => {
  request
    .mockReset()
    .mockImplementation(
      async () => new Response(new Blob(["png"], { type: "image/png" })),
    );
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    value: vi.fn(() => "blob:private-image"),
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    value: vi.fn(),
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
function mount() {
  return render(
    <NextIntlClientProvider locale="en" messages={en}>
      <CourseQuizQuestionImage image={image} />
    </NextIntlClientProvider>,
  );
}
test("protected image announces its description, opens by keyboard-compatible button and releases its local URL", async () => {
  const { unmount } = mount();
  const button = await screen.findByRole("button", {
    name: en.courseQuizzes.images.enlarge,
  });
  expect(
    document.getElementById(button.getAttribute("aria-describedby")!)
      ?.textContent,
  ).toBe(image.alt);
  expect(screen.getByRole("img").getAttribute("alt")).toBe(image.alt);
  expect(request).toHaveBeenCalledWith(
    { id: image.id },
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );
  fireEvent.click(button);
  expect(screen.getByRole("dialog")).toBeTruthy();
  unmount();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:private-image");
});
test("an image load failure gives a recoverable retry without changing quiz state", async () => {
  request.mockRejectedValueOnce(new Error("offline"));
  mount();
  await screen.findByRole("alert");
  fireEvent.click(
    screen.getByRole("button", { name: en.courseQuizzes.images.retry }),
  );
  await screen.findByRole("button", { name: en.courseQuizzes.images.enlarge });
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
});

test.each([undefined, " "])(
  "images without a description retain a label and can be enlarged (%s)",
  async (alt) => {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <CourseQuizQuestionImage
          image={{ id: image.id, ...(alt !== undefined && { alt }) }}
        />
      </NextIntlClientProvider>,
    );
    const button = await screen.findByRole("button", {
      name: en.courseQuizzes.images.enlarge,
    });
    expect(screen.getByRole("img").getAttribute("alt")).toBe(
      en.courseQuizzes.images.questionImage,
    );
    fireEvent.click(button);
    expect(
      screen
        .getAllByRole("img")
        .every(
          (node) =>
            node.getAttribute("alt") === en.courseQuizzes.images.questionImage,
        ),
    ).toBe(true);
  },
);

function observeImages() {
  const observers: {
    target?: Element;
    trigger: (visible: boolean) => void;
    disconnect: () => void;
  }[] = [];
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      entry: (typeof observers)[number];
      constructor(callback: IntersectionObserverCallback) {
        this.entry = {
          trigger: (visible) =>
            callback(
              [{ isIntersecting: visible } as IntersectionObserverEntry],
              this as unknown as IntersectionObserver,
            ),
          disconnect: vi.fn(),
        };
        observers.push(this.entry);
      }
      observe(target: Element) {
        this.entry.target = target;
      }
      disconnect() {
        this.entry.disconnect();
      }
    },
  );
  return observers;
}

test("off-screen image bodies are not requested until their placeholder approaches the viewport", async () => {
  const observers = observeImages();
  mount();
  expect(request).not.toHaveBeenCalled();
  expect(screen.getByRole("img").getAttribute("aria-label")).toBe(image.alt);
  act(() => observers[0].trigger(false));
  expect(request).not.toHaveBeenCalled();
  act(() => observers[0].trigger(true));
  await screen.findByRole("button", { name: en.courseQuizzes.images.enlarge });
  expect(request).toHaveBeenCalledOnce();
  expect(observers[0].disconnect).toHaveBeenCalled();
  act(() => observers[0].trigger(true));
  expect(request).toHaveBeenCalledOnce();
});

test("twenty question images download only the ones approaching the viewport", async () => {
  const observers = observeImages();
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      {Array.from({ length: 20 }, (_, index) => (
        <CourseQuizQuestionImage
          key={index}
          image={{
            id: `image-${index}` as Id<"courseQuizImages">,
            alt: `Diagram ${index}`,
          }}
        />
      ))}
    </NextIntlClientProvider>,
  );
  expect(observers).toHaveLength(20);
  expect(request).not.toHaveBeenCalled();
  act(() => {
    observers[0].trigger(true);
    observers[1].trigger(true);
  });
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  expect(request.mock.calls.map((call) => call[0].id)).toEqual([
    "image-0",
    "image-1",
  ]);
});

test("local image previews remain immediate without downloads or viewport observation", async () => {
  const observers = observeImages();
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <CourseQuizQuestionImage
        image={{
          file: new File(["image"], "local.png", { type: "image/png" }),
          alt: "Local diagram",
        }}
      />
    </NextIntlClientProvider>,
  );
  await screen.findByRole("button", { name: en.courseQuizzes.images.enlarge });
  expect(observers).toHaveLength(0);
  expect(request).not.toHaveBeenCalled();
});

test("an unseen question replaced before scrolling requests only its current image", async () => {
  const observers = observeImages();
  const { rerender } = mount();
  rerender(
    <NextIntlClientProvider locale="en" messages={en}>
      <CourseQuizQuestionImage
        image={{
          id: "replacement" as Id<"courseQuizImages">,
          alt: "Replacement",
        }}
      />
    </NextIntlClientProvider>,
  );
  act(() => observers[0].trigger(true));
  await screen.findByRole("button", { name: en.courseQuizzes.images.enlarge });
  expect(request).toHaveBeenCalledOnce();
  expect(request.mock.calls[0][0]).toEqual({ id: "replacement" });
});

test("unmounting an observed image aborts its pending request and creates no object URL", async () => {
  const observers = observeImages();
  let resolve!: (response: Response) => void;
  request.mockImplementationOnce(
    () =>
      new Promise<Response>((done) => {
        resolve = done;
      }),
  );
  const { unmount } = mount();
  act(() => observers[0].trigger(true));
  await waitFor(() => expect(request).toHaveBeenCalledOnce());
  const signal = request.mock.calls[0][1].signal as AbortSignal;
  unmount();
  expect(signal.aborted).toBe(true);
  await act(async () => resolve(new Response(new Blob(["image"]))));
  expect(URL.createObjectURL).not.toHaveBeenCalled();
});

test("a shared attempt keeps images ready across question unmounts and releases them on exit", async () => {
  const observers = observeImages();
  const { CourseQuizImageSession } = await import(
    "@/components/teaching/classes/course-quiz-image-session"
  );
  const questions = [image, { id: "second" as Id<"courseQuizImages"> }].map(
    (image) => ({ image }),
  );
  const component = (index: number) => (
    <NextIntlClientProvider locale="en" messages={en}>
      <CourseQuizImageSession questions={questions} currentIndex={index}>
        <CourseQuizQuestionImage key={index} image={questions[index].image} />
      </CourseQuizImageSession>
    </NextIntlClientProvider>
  );
  const { rerender, unmount } = render(component(0));
  await screen.findByRole("button", { name: en.courseQuizzes.images.enlarge });
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  await act(async () => {});
  rerender(component(1));
  expect(screen.queryByRole("status")).toBeNull();
  expect(
    screen.getByRole("button", { name: en.courseQuizzes.images.enlarge }),
  ).toBeTruthy();
  rerender(component(0));
  expect(request).toHaveBeenCalledTimes(2);
  expect(URL.revokeObjectURL).not.toHaveBeenCalled();
  expect(observers).toHaveLength(0);
  expect(screen.getByRole("img").getAttribute("loading")).toBe("eager");
  unmount();
  expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
});

test("pausing preloading retains the current image and resumes warming when allowed", async () => {
  const { CourseQuizImageSession } = await import(
    "@/components/teaching/classes/course-quiz-image-session"
  );
  const questions = Array.from({ length: 4 }, (_, index) => ({
    image: { id: `session-${index}` as Id<"courseQuizImages"> },
  }));
  const component = (preload: boolean) => (
    <NextIntlClientProvider locale="en" messages={en}>
      <CourseQuizImageSession
        questions={questions}
        currentIndex={0}
        preload={preload}
      >
        <CourseQuizQuestionImage image={questions[0].image} />
      </CourseQuizImageSession>
    </NextIntlClientProvider>
  );
  const { rerender } = render(component(false));
  await screen.findByRole("button", { name: en.courseQuizzes.images.enlarge });
  expect(request).toHaveBeenCalledTimes(1);
  rerender(component(true));
  await waitFor(() => expect(request).toHaveBeenCalledTimes(4));
  await act(async () => {});
  rerender(component(false));
  expect(
    screen.getByRole("button", { name: en.courseQuizzes.images.enlarge }),
  ).toBeTruthy();
  expect(URL.revokeObjectURL).not.toHaveBeenCalled();
});

test("opening an image after a failed preload recovers without displaying a stale error", async () => {
  const { CourseQuizImageSession } = await import(
    "@/components/teaching/classes/course-quiz-image-session"
  );
  let offline = true;
  request.mockImplementation(async ({ id }) => {
    if (id === "future" && offline) throw new Error("offline");
    return new Response("image");
  });
  const questions = ["visible", "future", "last"].map((id) => ({
    image: { id: id as Id<"courseQuizImages"> },
  }));
  const component = (index: number) => (
    <NextIntlClientProvider locale="en" messages={en}>
      <CourseQuizImageSession questions={questions} currentIndex={index}>
        <CourseQuizQuestionImage key={index} image={questions[index].image} />
      </CourseQuizImageSession>
    </NextIntlClientProvider>
  );
  const { rerender } = render(component(0));
  await screen.findByRole("button", { name: en.courseQuizzes.images.enlarge });
  await waitFor(() => expect(request).toHaveBeenCalledTimes(3));
  await act(async () => {});
  offline = false;
  rerender(component(1));
  expect(screen.queryByRole("alert")).toBeNull();
  await screen.findByRole("button", { name: en.courseQuizzes.images.enlarge });
  expect(
    request.mock.calls.filter(([params]) => params.id === "future"),
  ).toHaveLength(2);
  rerender(component(0));
  rerender(component(1));
  expect(request).toHaveBeenCalledTimes(4);
});

test("Strict Mode setup and cleanup leave the attempt usable without leaking object URLs", async () => {
  const { StrictMode } = await import("react");
  const { CourseQuizImageSession } = await import(
    "@/components/teaching/classes/course-quiz-image-session"
  );
  const questions = [{ image }];
  const { unmount } = render(
    <StrictMode>
      <NextIntlClientProvider locale="en" messages={en}>
        <CourseQuizImageSession questions={questions} currentIndex={0}>
          <CourseQuizQuestionImage image={image} />
        </CourseQuizImageSession>
      </NextIntlClientProvider>
    </StrictMode>,
  );
  await screen.findByRole("button", { name: en.courseQuizzes.images.enlarge });
  const created = vi.mocked(URL.createObjectURL).mock.calls.length;
  expect(created).toBeGreaterThan(0);
  unmount();
  expect(URL.revokeObjectURL).toHaveBeenCalledTimes(created);
});
