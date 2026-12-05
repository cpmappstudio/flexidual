import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isValidQuizImage,
  isValidQuizImageAlt,
  uploadQuizImages,
  MAX_QUIZ_IMAGE_BYTES,
} from "../lib/course-quiz-images";

function questions(
  images: Parameters<typeof uploadQuizImages>[0][number]["image"][],
) {
  return images.map((image, index) => ({ id: `question-${index}`, image }));
}

test("quiz images accept bounded raster files and tolerate omitted legacy descriptions", () => {
  for (const type of ["image/png", "image/jpeg", "image/webp"])
    assert.equal(isValidQuizImage({ type, size: MAX_QUIZ_IMAGE_BYTES }), true);
  for (const [type, size] of [
    ["image/svg+xml", 5],
    ["image/gif", 5],
    ["application/pdf", 5],
    ["image/png", 0],
    ["image/png", MAX_QUIZ_IMAGE_BYTES + 1],
  ] as const)
    assert.equal(isValidQuizImage({ type, size }), false);
  assert.equal(isValidQuizImageAlt(undefined), true);
  assert.equal(isValidQuizImageAlt("  "), true);
  assert.equal(isValidQuizImageAlt("x".repeat(1001)), false);
  assert.equal(isValidQuizImageAlt("Groups of counters"), true);
});

test("image uploads preserve question positions, retain saved images and never send local File objects to the quiz mutation", async () => {
  const file = new File(["png"], "pasted.png", { type: "image/png" });
  const calls: unknown[] = [];
  const refs = await uploadQuizImages(
    questions([undefined, { id: "saved", alt: "  Saved  " }, { file }]),
    async (params, init) => {
      calls.push({ params, body: init?.body });
      return new Response(JSON.stringify({ id: "new" }));
    },
    "course",
    new Map(),
    "quiz",
  );
  assert.deepEqual(refs, [
    undefined,
    { id: "saved", alt: "Saved" },
    { id: "new" },
  ]);
  assert.deepEqual(calls, [
    { params: { classId: "course", taskId: "quiz" }, body: file },
  ]);
});

test("invalid images and failed uploads abort before a quiz can be saved", async () => {
  const file = new File(["png"], "pasted.png", { type: "image/png" });
  await assert.rejects(
    uploadQuizImages(
      questions([
        { file: new File(["svg"], "invalid.svg", { type: "image/svg+xml" }) },
      ]),
      async () => {
        throw new Error("must not upload");
      },
      "course",
      new Map(),
    ),
    /INVALID_QUIZ_IMAGE/,
  );
  await assert.rejects(
    uploadQuizImages(
      questions([{ file, alt: "Counters" }]),
      async () => new Response("{}"),
      "course",
      new Map(),
    ),
    /UPLOAD_FAILED/,
  );
  await assert.rejects(
    uploadQuizImages(
      questions([{ file, alt: "Counters" }]),
      async () => {
        throw new Error("network");
      },
      "course",
      new Map(),
    ),
    /network/,
  );
});

test("retry resumes successful image uploads instead of uploading them again", async () => {
  const drafts = questions(
    ["first", "second", "third"].map((name) => ({
      file: new File([name], `${name}.png`, { type: "image/png" }),
      alt: name,
    })),
  );
  const uploads = new Map();
  const calls: string[] = [];
  let fail = true;
  const request = async (
    _params: Record<string, string>,
    init?: RequestInit,
  ) => {
    const name = (init!.body as File).name;
    calls.push(name);
    if (name === "third.png" && fail) {
      fail = false;
      throw new Error("network");
    }
    return Response.json({ id: name, serverNow: 1000, expiresAt: 3_601_000 });
  };
  await assert.rejects(
    uploadQuizImages(drafts, request, "class", uploads),
    /network/,
  );
  assert.equal(uploads.size, 2);
  const refs = await uploadQuizImages(drafts, request, "class", uploads);
  assert.deepEqual(calls, [
    "first.png",
    "second.png",
    "third.png",
    "third.png",
  ]);
  assert.deepEqual(
    refs.map((ref) => ref!.id),
    ["first.png", "second.png", "third.png"],
  );
});

test("uploads follow question IDs across reordering and text edits, and drop removed or replaced files", async () => {
  const first = new File(["first"], "first.png", { type: "image/png" });
  const second = new File(["second"], "second.png", { type: "image/png" });
  const drafts = [
    { id: "a", image: { file: first, alt: "First" } },
    { id: "b", image: { file: second, alt: "Second" } },
  ];
  const uploads = new Map();
  let calls = 0;
  const request = async () =>
    Response.json({
      id: `upload-${++calls}`,
      serverNow: 1000,
      expiresAt: 3_601_000,
    });
  await uploadQuizImages(drafts, request, "class", uploads);
  const reordered = await uploadQuizImages(
    [
      { ...drafts[1], image: { ...drafts[1].image, alt: "Updated" } },
      drafts[0],
    ],
    request,
    "class",
    uploads,
  );
  assert.equal(calls, 2);
  assert.deepEqual(reordered, [
    { id: "upload-2", alt: "Updated" },
    { id: "upload-1", alt: "First" },
  ]);
  const replacement = new File(["replacement"], "first.png", {
    type: "image/png",
  });
  await uploadQuizImages(
    [{ id: "a", image: { file: replacement, alt: "Replacement" } }],
    request,
    "class",
    uploads,
  );
  assert.equal(calls, 3);
  assert.equal(uploads.size, 1);
  assert.equal(uploads.get("a").file, replacement);
});

test("the same file in different questions gets independent uploads", async () => {
  const file = new File(["png"], "same.png", { type: "image/png" });
  let calls = 0;
  const refs = await uploadQuizImages(
    [
      { id: "a", image: { file, alt: "First" } },
      { id: "b", image: { file, alt: "Second" } },
    ],
    async () =>
      Response.json({
        id: `upload-${++calls}`,
        serverNow: 1000,
        expiresAt: 3_601_000,
      }),
    "class",
    new Map(),
  );
  assert.deepEqual(
    refs.map((ref) => ref!.id),
    ["upload-1", "upload-2"],
  );
});

test("cache expires using the server lease and elapsed request time, independently of the user clock", async (t) => {
  let elapsed = 100;
  t.mock.method(performance, "now", () => elapsed);
  const file = new File(["png"], "file.png", { type: "image/png" });
  const drafts = [{ id: "a", image: { file, alt: "Diagram" } }];
  const uploads = new Map();
  let calls = 0;
  const request = async () => {
    calls++;
    elapsed += 200;
    return Response.json({
      id: `upload-${calls}`,
      serverNow: 1_000_000,
      expiresAt: 1_001_000,
    });
  };
  await uploadQuizImages(drafts, request, "class", uploads);
  t.mock.method(Date, "now", () => 99_999_999_999);
  elapsed = 900;
  await uploadQuizImages(drafts, request, "class", uploads);
  assert.equal(calls, 1);
  elapsed = 1100;
  await uploadQuizImages(drafts, request, "class", uploads);
  assert.equal(calls, 2);
});

test("a resumed computer discards cached uploads even when its monotonic clock paused during sleep", async (t) => {
  const elapsed = 100;
  let wall = 1_000_000;
  t.mock.method(performance, "now", () => elapsed);
  t.mock.method(Date, "now", () => wall);
  const file = new File(["png"], "file.png", { type: "image/png" });
  const drafts = [{ id: "a", image: { file, alt: "Diagram" } }];
  const uploads = new Map();
  let calls = 0;
  const request = async () =>
    Response.json({
      id: `upload-${++calls}`,
      serverNow: 1000,
      expiresAt: 3_601_000,
    });
  await uploadQuizImages(drafts, request, "class", uploads);
  wall += 3_601_000;
  await uploadQuizImages(drafts, request, "class", uploads);
  assert.equal(calls, 2);
});
