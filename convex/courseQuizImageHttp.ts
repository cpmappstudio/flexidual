import { ConvexError } from "convex/values";
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { MAX_QUIZ_IMAGE_BYTES } from "../lib/course-quiz-images";
import { readVerifiedUploadBody } from "./model/fileUploadBody";

const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, X-File-Size",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};
export const options = httpAction(
  async () => new Response(null, { status: 204, headers }),
);

export const upload = httpAction(async (ctx, request) => {
  let storageId: Id<"_storage"> | undefined;
  try {
    const params = new URL(request.url).searchParams;
    const classId = params.get("classId");
    if (!classId) throw new ConvexError("INVALID_QUIZ_IMAGE");
    const size = Number(request.headers.get("X-File-Size"));
    const contentType = request.headers.get("Content-Type") ?? "";
    const id: Id<"courseQuizImages"> = await ctx.runMutation(
      internal.courseQuizImages.reserve,
      {
        classId: classId as Id<"classes">,
        ...(params.get("taskId")
          ? { taskId: params.get("taskId") as Id<"courseTasks"> }
          : {}),
        size,
        contentType,
      },
    );
    const blob = await readVerifiedUploadBody(
      request,
      size,
      MAX_QUIZ_IMAGE_BYTES,
      contentType,
    );
    if (!blob) throw new ConvexError("INVALID_QUIZ_IMAGE");
    storageId = await ctx.storage.store(blob);
    const timing = await ctx.runMutation(internal.courseQuizImages.complete, {
      id,
      storageId,
    });
    storageId = undefined;
    return Response.json({ id, ...timing }, { headers });
  } catch (error) {
    if (storageId) await ctx.storage.delete(storageId);
    if (!(error instanceof ConvexError))
      console.error("Quiz image upload failed", error);
    return Response.json(
      { error: error instanceof ConvexError ? error.data : "UPLOAD_FAILED" },
      { status: 400, headers },
    );
  }
});

export const read = httpAction(async (ctx, request) => {
  try {
    const id = new URL(request.url).searchParams.get("id");
    if (!id) return new Response(null, { status: 400, headers });
    const image = await ctx.runMutation(internal.courseQuizImages.read, {
      id: id as Id<"courseQuizImages">,
    });
    const blob = await ctx.storage.get(image.storageId);
    if (!blob) return new Response(null, { status: 404, headers });
    return new Response(blob, {
      headers: { ...headers, "Content-Type": image.contentType },
    });
  } catch {
    return new Response(null, { status: 403, headers });
  }
});
