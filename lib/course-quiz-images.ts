import { optimizeUploadImage } from "./optimize-upload-image";
import type { Id } from "../convex/_generated/dataModel";

export type QuizQuestionImageDraft = { alt?: string } & (
  | { file: File; id?: never }
  | { id: Id<"courseQuizImages">; file?: never }
);

export const MAX_QUIZ_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_QUIZ_IMAGE_ALT_LENGTH = 1_000;
export const QUIZ_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"];
export const QUIZ_IMAGE_ACCEPT = QUIZ_IMAGE_TYPES.join(",");

export function isValidQuizImage(file: { type: string; size: number }) {
  return (
    QUIZ_IMAGE_TYPES.includes(file.type) &&
    Number.isSafeInteger(file.size) &&
    file.size > 0 &&
    file.size <= MAX_QUIZ_IMAGE_BYTES
  );
}

export function isValidQuizImageAlt(alt?: string) {
  return alt === undefined || alt.trim().length <= MAX_QUIZ_IMAGE_ALT_LENGTH;
}

export type QuizImageUpload = {
  file: File;
  id: string;
  reusableUntil: number;
  wallReusableUntil: number;
};

export async function uploadQuizImages(
  questions: readonly {
    id: string;
    image?: { id?: string; file?: File; alt?: string };
  }[],
  request: (
    params: Record<string, string>,
    init?: RequestInit,
  ) => Promise<Response>,
  classId: string,
  uploads: Map<string, QuizImageUpload>,
  taskId?: string,
) {
  const activeFiles = new Map(
    questions.map((question) => [question.id, question.image?.file]),
  );
  for (const [key, upload] of uploads) {
    if (activeFiles.get(key) !== upload.file) uploads.delete(key);
  }
  const refs: ({ id: string; alt?: string } | undefined)[] = [];
  for (const { id: key, image } of questions) {
    if (!image) {
      refs.push(undefined);
      continue;
    }
    if (!isValidQuizImageAlt(image.alt)) throw new Error("INVALID_QUIZ_IMAGE");
    let id = image.id;
    if (image.file) {
      if (!isValidQuizImage(image.file)) throw new Error("INVALID_QUIZ_IMAGE");
      const uploaded = uploads.get(key);
      if (
        uploaded?.file === image.file &&
        performance.now() < uploaded.reusableUntil &&
        Date.now() < uploaded.wallReusableUntil
      ) {
        id = uploaded.id;
      } else {
        uploads.delete(key);
        const file = await optimizeUploadImage(image.file, {
          maxDimension: 2560,
          quality: 0.92,
        });
        const sentAt = performance.now();
        const response = await request(
          { classId, ...(taskId ? { taskId } : {}) },
          {
            method: "POST",
            body: file,
            headers: {
              "Content-Type": file.type,
              "X-File-Size": String(file.size),
            },
          },
        );
        const result: unknown = await response.json();
        if (
          !result ||
          typeof result !== "object" ||
          !("id" in result) ||
          typeof result.id !== "string"
        )
          throw new Error("UPLOAD_FAILED");
        id = result.id;
        if (
          "expiresAt" in result &&
          typeof result.expiresAt === "number" &&
          "serverNow" in result &&
          typeof result.serverNow === "number"
        ) {
          // Subtract the full request time; server validation remains authoritative.
          const reusableUntil = sentAt + result.expiresAt - result.serverNow;
          if (
            Number.isFinite(reusableUntil) &&
            reusableUntil > performance.now()
          )
            uploads.set(key, {
              file: image.file,
              id,
              reusableUntil,
              // Some browsers pause the monotonic clock during system sleep.
              wallReusableUntil: Date.now() + reusableUntil - performance.now(),
            });
        }
      }
    }
    if (!id) throw new Error("INVALID_QUIZ_IMAGE");
    refs.push({
      id,
      ...(image.alt !== undefined && { alt: image.alt.trim() }),
    });
  }
  return refs;
}
