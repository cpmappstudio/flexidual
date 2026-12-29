import { ConvexError, type Infer } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import type { gradeResultValidator } from "./grading";
import { notifyTaskReviewed } from "./systemNotificationEvents";

export async function publishTaskGrade(
  ctx: MutationCtx,
  grade: Doc<"courseTaskGrades">,
  result: Infer<typeof gradeResultValidator>,
  authorId: Id<"users"> | null,
  operationId: string,
) {
  const version = grade.version + 1;
  let published: Infer<typeof gradeResultValidator>;
  if (result.source === "automatic") {
    if (authorId !== null) throw new ConvexError("INVALID_GRADE_REQUEST");
    published = { ...result, updatedAt: Date.now() };
  } else {
    if (authorId === null) throw new ConvexError("INVALID_GRADE_REQUEST");
    published = { ...result, authorId, updatedAt: Date.now() };
  }
  await ctx.db.patch("courseTaskGrades", grade._id, {
    published,
    draft: undefined,
    version,
    lastOperationId: operationId,
    lastOperationBy: authorId,
    lastOperationKind: "publish",
  });
  await ctx.db.insert("courseTaskGradeHistory", {
    gradeId: grade._id,
    version,
    ...published,
  });
  await notifyTaskReviewed(ctx, grade);
  return version;
}
