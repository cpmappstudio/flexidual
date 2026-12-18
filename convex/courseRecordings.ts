import { ConvexError, type Infer, v } from "convex/values";
import { internal } from "./_generated/api";
import { internalQuery, query } from "./_generated/server";
import {
  DASHBOARD_READ_BUDGET,
  pageCourseRecordedSessions,
  recordedResult,
} from "./adminSessionDashboard";
import { getClassTimeZone } from "./model/timeZone";
import { canAccessClass } from "./permissions";
import { getCurrentUserOrThrow } from "./users";

const args = {
  classId: v.id("classes"),
  cursor: v.union(v.string(), v.null()),
};

/** The course page's recorded classes: the dashboard library, for one course. */
export const list = query({
  args,
  returns: recordedResult,
  handler: (ctx, args): Promise<Infer<typeof recordedResult>> =>
    ctx.runQuery(internal.courseRecordings.read, args, {
      transactionLimits: { bytesRead: DASHBOARD_READ_BUDGET },
    }),
});

export const read = internalQuery({
  args,
  returns: recordedResult,
  handler: async (ctx, { classId, cursor }) => {
    const user = await getCurrentUserOrThrow(ctx);
    const course = await ctx.db.get("classes", classId);
    // The same rule as playing a class (recordings.getPlayback).
    if (!course || !(await canAccessClass(ctx, user._id, course)))
      throw new ConvexError("PERMISSION_DENIED");
    // A course's classes are its own whatever its period, legacy ones included.
    const page = await pageCourseRecordedSessions(
      ctx,
      course,
      { from: 0, to: Number.MAX_SAFE_INTEGER },
      cursor,
    );
    return {
      timeZone: (await getClassTimeZone(ctx, course)) ?? "UTC",
      ...page,
    };
  },
});
