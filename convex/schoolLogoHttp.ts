import { ConvexError } from "convex/values";
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { MAX_SCHOOL_LOGO_BYTES } from "../lib/school-logo";
import { readVerifiedUploadBody } from "./model/fileUploadBody";

const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, X-File-Size",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

export const options = httpAction(
  async () => new Response(null, { status: 204, headers }),
);

export const upload = httpAction(async (ctx, request) => {
  let storageId: Id<"_storage"> | undefined;
  try {
    const args = {
      id: new URL(request.url).searchParams.get("schoolId") as Id<"schools">,
      size: Number(request.headers.get("X-File-Size")),
      contentType: request.headers.get("Content-Type") ?? "",
    };
    if (!args.id) throw new ConvexError("INVALID_SCHOOL_LOGO");
    await ctx.runMutation(internal.schools.authorizeLogoUpload, args);
    const blob = await readVerifiedUploadBody(
      request,
      args.size,
      MAX_SCHOOL_LOGO_BYTES,
      args.contentType,
    );
    if (!blob) throw new ConvexError("INVALID_SCHOOL_LOGO");
    storageId = await ctx.storage.store(blob);
    await ctx.runMutation(internal.schools.setLogo, { id: args.id, storageId });
    storageId = undefined;
    return Response.json({}, { headers });
  } catch (error) {
    if (storageId) await ctx.storage.delete(storageId);
    if (!(error instanceof ConvexError))
      console.error("School logo upload failed", error);
    return Response.json(
      { error: error instanceof ConvexError ? error.data : "UPLOAD_FAILED" },
      { status: 400, headers },
    );
  }
});
