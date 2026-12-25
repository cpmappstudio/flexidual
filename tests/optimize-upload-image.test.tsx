import { afterEach, expect, test, vi } from "vitest";
import { optimizeUploadImage } from "@/lib/optimize-upload-image";
import { uploadQuizImages } from "@/lib/course-quiz-images";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function fixture(width = 3840, height = 2160) {
  const file = new File(["x".repeat(100)], "question.png", {
    type: "image/png",
  });
  const bitmap = { width, height, close: vi.fn() };
  const decode = vi.fn().mockResolvedValue(bitmap);
  vi.stubGlobal("createImageBitmap", decode);
  const context = { drawImage: vi.fn(), fillRect: vi.fn() };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    context as unknown as CanvasRenderingContext2D,
  );
  const encode = vi
    .spyOn(HTMLCanvasElement.prototype, "toBlob")
    .mockImplementation((callback, type) =>
      callback(new Blob(["webp"], { type })),
    );
  return { file, bitmap, decode, context, encode };
}

test.each([
  [3840, 2160, undefined, 1920, 1080, 0.85],
  [2160, 3840, undefined, 1080, 1920, 0.85],
  [3840, 2160, { maxDimension: 2560, quality: 0.92 }, 2560, 1440, 0.92],
  [2160, 3840, { maxDimension: 2560, quality: 0.92 }, 1440, 2560, 0.92],
  [400, 200, { maxDimension: 2560, quality: 0.92 }, 400, 200, 0.92],
] as const)(
  "optimizes %sx%s with %o while retaining proportions and transparency",
  async (width, height, options, expectedWidth, expectedHeight, quality) => {
    const f = fixture(width, height);
    const result = await optimizeUploadImage(f.file, options);
    expect(f.context.drawImage).toHaveBeenCalledWith(
      f.bitmap,
      0,
      0,
      expectedWidth,
      expectedHeight,
    );
    expect(f.context.fillRect).not.toHaveBeenCalled();
    expect(f.encode).toHaveBeenCalledWith(
      expect.any(Function),
      "image/webp",
      quality,
    );
    expect(result.name).toBe("question.webp");
    expect(result.type).toBe("image/webp");
    expect(result.size).toBeLessThan(f.file.size);
    expect(f.bitmap.close).toHaveBeenCalledOnce();
  },
);

test("keeps the requested format", async () => {
  const f = fixture();
  const result = await optimizeUploadImage(f.file, { type: "image/png" });
  expect([result.name, result.type]).toEqual(["question.png", "image/png"]);
  expect(result.size).toBeLessThan(f.file.size);
});

test.each(["null", "empty", "unsupported", "larger", "throw"])(
  "retains the original if encoding returns %s",
  async (failure) => {
    const f = fixture();
    f.encode.mockImplementation((callback) => {
      if (failure === "throw") throw new Error("canvas failed");
      callback(
        failure === "null"
          ? null
          : new Blob(
              failure === "empty"
                ? []
                : [failure === "larger" ? "x".repeat(200) : "png"],
              { type: failure === "unsupported" ? "image/png" : "image/webp" },
            ),
      );
    });
    expect(await optimizeUploadImage(f.file)).toBe(f.file);
    expect(f.bitmap.close).toHaveBeenCalledOnce();
  },
);

test("retains non-images, unsupported browsers and decode/context failures without blocking upload", async () => {
  const f = fixture();
  const pdf = new File(["pdf"], "lesson.pdf", { type: "application/pdf" });
  expect(await optimizeUploadImage(pdf)).toBe(pdf);
  expect(f.decode).not.toHaveBeenCalled();
  f.decode.mockRejectedValueOnce(new Error("decode failed"));
  expect(await optimizeUploadImage(f.file)).toBe(f.file);
  vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(null);
  expect(await optimizeUploadImage(f.file)).toBe(f.file);
  expect(f.bitmap.close).toHaveBeenCalledOnce();
  vi.stubGlobal("createImageBitmap", undefined);
  expect(await optimizeUploadImage(f.file)).toBe(f.file);
});

test("quiz upload sends the optimized bytes with matching MIME and size, while retaining stored references", async () => {
  const f = fixture();
  const request = vi
    .fn()
    .mockResolvedValue(new Response(JSON.stringify({ id: "optimized-image" })));
  const result = await uploadQuizImages(
    [
      { id: "first", image: { file: f.file, alt: "Diagram" } },
      { id: "second", image: { id: "already-saved", alt: "Saved" } },
    ],
    request,
    "class",
    new Map(),
    "quiz",
  );
  expect(request).toHaveBeenCalledOnce();
  const [params, init] = request.mock.calls[0];
  expect(params).toEqual({ classId: "class", taskId: "quiz" });
  expect(init.body.type).toBe("image/webp");
  expect(init.body.size).toBe(4);
  expect(init.headers).toEqual({
    "Content-Type": "image/webp",
    "X-File-Size": "4",
  });
  expect(f.encode).toHaveBeenCalledWith(
    expect.any(Function),
    "image/webp",
    0.92,
  );
  expect(result).toEqual([
    { id: "optimized-image", alt: "Diagram" },
    { id: "already-saved", alt: "Saved" },
  ]);
});
