import { waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { QuizImageCache } from "@/lib/quiz-image-cache";
const caches: QuizImageCache[] = [];
const request = vi.fn();
function cache() {
  const value = new QuizImageCache(request);
  caches.push(value);
  return value;
}
beforeEach(() => {
  request
    .mockReset()
    .mockImplementation(async () => new Response(new Blob(["png"])));
  let sequence = 0;
  vi.stubGlobal(
    "URL",
    Object.assign(class extends URL {}, {
      createObjectURL: vi.fn(() => `blob:image-${++sequence}`),
      revokeObjectURL: vi.fn(),
    }),
  );
});
afterEach(() => {
  for (const value of caches.splice(0)) value.dispose();
  vi.unstubAllGlobals();
});

test("one cache deduplicates pending requests and retains downloaded images", async () => {
  const value = cache();
  value.load("first");
  value.load("first");
  await waitFor(() => expect(value.get("first").url).toBeTruthy());
  const snapshot = value.get("first");
  value.load("second");
  await waitFor(() => expect(value.get("second").url).toBeTruthy());
  value.load("first");
  expect(request).toHaveBeenCalledTimes(2);
  expect(value.get("first")).toBe(snapshot);
});

test("failures stay recoverable without automatically retrying", async () => {
  request.mockRejectedValueOnce(new Error("offline"));
  const value = cache();
  value.load("first");
  await waitFor(() => expect(value.get("first").failed).toBe(true));
  value.load("first");
  expect(request).toHaveBeenCalledTimes(1);
  value.retry("first");
  await waitFor(() => expect(value.get("first").url).toBeTruthy());
  expect(request).toHaveBeenCalledTimes(2);
});

test("opening a failed background image retries it once after the connection recovers", async () => {
  request.mockImplementation(async ({ id }) => {
    if (
      id === "future" &&
      request.mock.calls.filter(([params]) => params.id === id).length === 1
    )
      throw new Error("offline");
    return new Response("image");
  });
  const value = cache();
  value.plan(["visible", "future", "last"]);
  await waitFor(() => expect(value.get("last").url).toBeTruthy());
  expect(value.get("future").failed).toBeUndefined();
  value.load("future");
  await waitFor(() => expect(value.get("future").url).toBeTruthy());
  expect(
    request.mock.calls.filter(([params]) => params.id === "future"),
  ).toHaveLength(2);
});

test("a failed foreground recovery waits for manual retry instead of retrying on every visit", async () => {
  request.mockImplementation(async ({ id }) => {
    if (id === "future") throw new Error("offline");
    return new Response("image");
  });
  const value = cache();
  value.plan(["visible", "future", "last"]);
  await waitFor(() => expect(value.get("last").url).toBeTruthy());
  value.load("future");
  await waitFor(() => expect(value.get("future").failed).toBe(true));
  value.load("future");
  value.plan(["future", "visible", "last"]);
  expect(
    request.mock.calls.filter(([params]) => params.id === "future"),
  ).toHaveLength(2);
  request.mockResolvedValueOnce(new Response("recovered"));
  value.retry("future");
  await waitFor(() => expect(value.get("future").url).toBeTruthy());
});

test("disposing aborts pending downloads and ignores a late response", async () => {
  let resolve!: (response: Response) => void;
  request.mockImplementationOnce(
    () =>
      new Promise<Response>((done) => {
        resolve = done;
      }),
  );
  const value = cache();
  value.load("first");
  const signal = request.mock.calls[0][1].signal as AbortSignal;
  value.dispose();
  resolve(new Response(new Blob(["late"])));
  await new Promise((done) => setTimeout(done, 0));
  expect(signal.aborted).toBe(true);
  expect(URL.createObjectURL).not.toHaveBeenCalled();
  expect(value.get("first").url).toBeUndefined();
});

test("separate sessions never share images and dispose all object URLs", async () => {
  const first = cache(),
    second = cache();
  first.load("same");
  second.load("same");
  await waitFor(() => expect(second.get("same").url).toBeTruthy());
  expect(request).toHaveBeenCalledTimes(2);
  expect(first.get("same").url).not.toBe(second.get("same").url);
  const url = first.get("same").url;
  first.dispose();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith(url);
  expect(second.get("same").url).toBeTruthy();
});

test("local previews do not request the server and can be recreated after disposal", async () => {
  const value = cache();
  const file = new File(["local"], "image.png", { type: "image/png" });
  value.load(file);
  await waitFor(() => expect(value.get(file).url).toBeTruthy());
  value.dispose();
  value.load(file);
  await waitFor(() => expect(value.get(file).url).toBeTruthy());
  expect(request).not.toHaveBeenCalled();
});

test("background loading follows the supplied question order with at most two downloads", async () => {
  const pending: (() => void)[] = [];
  let active = 0,
    peak = 0;
  request.mockImplementation(
    () =>
      new Promise<Response>((resolve) => {
        active++;
        peak = Math.max(peak, active);
        pending.push(() => {
          active--;
          resolve(new Response(new Blob(["image"])));
        });
      }),
  );
  const value = cache();
  value.plan(["shuffled-3", "shuffled-1", "shuffled-2", "shuffled-4"]);
  expect(request.mock.calls.map((call) => call[0].id)).toEqual([
    "shuffled-3",
    "shuffled-1",
  ]);
  while (request.mock.calls.length < 4 || pending.length) {
    pending.shift()?.();
    await new Promise((done) => setTimeout(done, 0));
  }
  expect(peak).toBe(2);
  expect(request.mock.calls.map((call) => call[0].id)).toEqual([
    "shuffled-3",
    "shuffled-1",
    "shuffled-2",
    "shuffled-4",
  ]);
});

test("a board jump preempts a background download and prioritizes the requested image", async () => {
  request.mockImplementation(
    (_params, init) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal.addEventListener("abort", () =>
          reject(new DOMException("Aborted", "AbortError")),
        );
      }),
  );
  const value = cache();
  value.plan(["first", "second", "third"]);
  const signal = request.mock.calls[0][1].signal as AbortSignal;
  value.load("jump");
  await waitFor(() => expect(request).toHaveBeenCalledTimes(3));
  expect(signal.aborted).toBe(true);
  expect(request.mock.calls[2][0]).toEqual({ id: "jump" });
});

test("rapid navigation keeps queued images eligible while aborted token requests settle", async () => {
  const pending: (() => void)[] = [];
  request.mockImplementation(
    (_params, init) =>
      new Promise<Response>((resolve, reject) => {
        pending.push(() => {
          if (init.signal.aborted)
            reject(new DOMException("Aborted", "AbortError"));
          else resolve(new Response("image"));
        });
      }),
  );
  const value = cache();
  value.plan(["a", "b", "c", "d", "e"]);
  value.load("c");
  value.plan(["c", "d", "e", "a", "b"], "c");
  value.load("d");
  value.plan(["d", "e", "a", "b", "c"], "d");
  for (let step = 0; step < 10 && pending.length; step++) {
    pending.splice(0).forEach((finish) => finish());
    await new Promise((done) => setTimeout(done, 0));
  }
  expect(value.get("c").url).toBeTruthy();
  expect(
    request.mock.calls.filter(([params]) => params.id === "c"),
  ).toHaveLength(1);
});

test("a fifty-image quiz stops background work at 20 MiB and makes room for a demanded image", async () => {
  const bytes = new Uint8Array(5 * 1024 * 1024);
  request.mockImplementation(async () => new Response(bytes));
  const value = cache();
  const order = Array.from({ length: 50 }, (_, i) => `image-${i}`);
  value.plan(order);
  await waitFor(() => expect(value.get("image-3").url).toBeTruthy());
  expect(request).toHaveBeenCalledTimes(4);
  expect(value.get("image-4").url).toBeUndefined();
  const firstUrl = value.get("image-0").url;
  value.load("image-49");
  await waitFor(() => expect(value.get("image-49").url).toBeTruthy());
  expect(request).toHaveBeenCalledTimes(5);
  expect(URL.revokeObjectURL).toHaveBeenCalledWith(firstUrl);
  expect(value.get("image-0").url).toBeUndefined();
  expect(value.get("image-49").url).toBeTruthy();
});

test("only the current and two nearest images are decoded ahead of rendering", async () => {
  const decoded: string[] = [];
  vi.stubGlobal(
    "Image",
    class {
      src = "";
      decode() {
        decoded.push(this.src);
        return Promise.resolve();
      }
    },
  );
  const value = cache();
  value.plan(["a", "b", "c", "d", "e"]);
  await waitFor(() => expect(value.get("e").url).toBeTruthy());
  expect(decoded).toHaveLength(3);
  const url = value.get("e").url;
  value.load("e");
  await waitFor(() => expect(decoded).toHaveLength(4));
  expect(decoded[3]).toBe(url);
  expect(request).toHaveBeenCalledTimes(5);
});

test("background failures do not prevent other images from loading or retry endlessly", async () => {
  request.mockImplementation(async ({ id }) => {
    if (id === "bad") throw new Error("offline");
    return new Response(new Blob(["image"]));
  });
  const value = cache();
  value.plan(["good", "bad", "last"]);
  await waitFor(() => expect(value.get("last").url).toBeTruthy());
  value.plan(["bad", "last", "good"]);
  expect(request).toHaveBeenCalledTimes(3);
  expect(value.get("bad").url).toBeUndefined();
  expect(value.get("bad").failed).toBeUndefined();
});

test("a decoding failure releases its URL and can be retried", async () => {
  let fail = true;
  vi.stubGlobal(
    "Image",
    class {
      src = "";
      decode() {
        if (fail) {
          fail = false;
          return Promise.reject(new Error("invalid image"));
        }
        return Promise.resolve();
      }
    },
  );
  const value = cache();
  value.load("image");
  await waitFor(() => expect(value.get("image").failed).toBe(true));
  expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
  value.retry("image");
  await waitFor(() => expect(value.get("image").url).toBeTruthy());
  expect(value.get("image").failed).toBeUndefined();
  expect(request).toHaveBeenCalledTimes(2);
});

test("a question without an image prepares only the next two images", async () => {
  const decoded: string[] = [];
  vi.stubGlobal(
    "Image",
    class {
      src = "";
      decode() {
        decoded.push(this.src);
        return Promise.resolve();
      }
    },
  );
  const value = cache();
  value.plan(["next-1", "next-2", "next-3", "next-4"], null);
  await waitFor(() => expect(value.get("next-4").url).toBeTruthy());
  expect(decoded).toHaveLength(2);
});
