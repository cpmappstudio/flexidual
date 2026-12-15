import { ConvexError, v, type Infer } from "convex/values";
import {
  paginationOptsValidator,
  paginationResultValidator,
} from "convex/server";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { query } from "./_generated/server";
import { getCurrentUserOrThrow } from "./users";
import { requireTaskManager } from "./model/courseTaskAccess";
import { internalMutation, mutation } from "./functions";
import { internal } from "./_generated/api";
import {
  calculatePeriodGradebookTotal,
  GRADEBOOK_CELL_BUDGET,
  GRADEBOOK_PAGE_SIZE,
} from "../lib/gradebook";
import { publicationContextMatches } from "./model/gradebookPublication";
import {
  finalContribution,
  finalSummary,
  finalTotal,
  summarizeFinal,
} from "./model/gradebookFinalFields";
import { createSystemNotification } from "./model/systemNotifications";
import { getClassNotificationContext } from "./model/systemNotificationEvents";
import { isActiveStudentEnrolled } from "./model/enrollments";
import { getCoursePeriodGroups } from "./model/academicPeriodGroups";
import { latestPublished } from "./model/gradebookCutState";
import { nextStudent } from "./model/gradebookPublication";

export function latestPublishedFinal(ctx: QueryCtx, classId: Id<"classes">) {
  return ctx.db
    .query("courseGradebookFinals")
    .withIndex("by_classId_and_status", (q) =>
      q.eq("classId", classId).eq("status", "published"),
    )
    .order("desc")
    .first();
}

const gradeSourceId = v.union(
  v.id("courseGradebookFinals"),
  v.id("courseGradebookPublications"),
);

export const getState = query({
  args: { classId: v.id("classes") },
  returns: v.object({
    latest: v.union(v.null(), finalSummary),
    published: v.union(
      v.null(),
      v.object({
        id: gradeSourceId,
        wholePeriod: v.boolean(),
        status: v.literal("published"),
        publishedAt: v.number(),
        processedStudents: v.number(),
        scaleMax: v.number(),
      }),
    ),
  }),
  handler: async (ctx, { classId }) => {
    const user = await getCurrentUserOrThrow(ctx);
    const course = await requireTaskManager(ctx, classId, user._id);
    const latest = await ctx.db
      .query("courseGradebookFinals")
      .withIndex("by_classId", (q) => q.eq("classId", classId))
      .order("desc")
      .first();
    // A whole-period publication already contains the official totals.
    const groups = await getCoursePeriodGroups(ctx, course);
    const publication = groups
      ? null
      : await latestPublished(ctx, classId, null);
    const published = publication ?? (await latestPublishedFinal(ctx, classId));
    return {
      latest: latest ? summarizeFinal(latest) : null,
      published: published
        ? {
            id: published._id,
            wholePeriod: publication !== null,
            status: "published" as const,
            publishedAt: published.publishedAt!,
            processedStudents: published.processedStudents,
            scaleMax: published.context.policy.scaleMax,
          }
        : null,
    };
  },
});
export const getResults = query({
  args: {
    finalId: gradeSourceId,
    paginationOpts: paginationOptsValidator,
  },
  returns: paginationResultValidator(
    v.object({
      studentId: v.id("users"),
      studentName: v.string(),
      total: v.union(v.null(), finalTotal),
    }),
  ),
  handler: async (ctx, { finalId, paginationOpts }) => {
    const user = await getCurrentUserOrThrow(ctx);
    const source = await ctx.db.get(finalId);
    if (!source) throw new ConvexError("GRADEBOOK_PUBLICATION_NOT_FOUND");
    await requireTaskManager(ctx, source.classId, user._id);
    if (
      source.status !== "published" ||
      ("groupId" in source && source.groupId !== null)
    )
      throw new ConvexError("GRADEBOOK_PUBLICATION_NOT_READY");
    const options = {
      ...paginationOpts,
      numItems: Math.max(
        1,
        Math.min(paginationOpts.numItems, GRADEBOOK_PAGE_SIZE),
      ),
      maximumRowsRead: GRADEBOOK_PAGE_SIZE,
      maximumBytesRead: 1_000_000,
    };
    const page =
      "groupId" in source
        ? await ctx.db
            .query("courseGradebookPublicationResults")
            .withIndex("by_publicationId_and_studentId", (q) =>
              q.eq("publicationId", source._id),
            )
            .paginate(options)
        : await ctx.db
            .query("courseGradebookFinalResults")
            .withIndex("by_finalId_and_studentId", (q) =>
              q.eq("finalId", source._id),
            )
            .paginate(options);
    return {
      ...page,
      page: page.page.map(({ studentId, studentName, total }) => ({
        studentId,
        studentName,
        total:
          total?.grade != null && total.percentage !== null
            ? { grade: total.grade, percentage: total.percentage }
            : null,
      })),
    };
  },
});
export async function startFinal(
  ctx: MutationCtx,
  publication: Doc<"courseGradebookPublications">,
) {
  const previous = await ctx.db
    .query("courseGradebookFinals")
    .withIndex("by_classId_and_status", (q) =>
      q.eq("classId", publication.classId).eq("status", "preparing"),
    )
    .unique();
  if (previous)
    await ctx.db.patch("courseGradebookFinals", previous._id, {
      status: "failed",
      failure: "GRADEBOOK_PUBLICATION_CHANGED",
    });
  const lastAttempt = await ctx.db
    .query("courseGradebookFinals")
    .withIndex("by_classId", (q) => q.eq("classId", publication.classId))
    .order("desc")
    .first();
  if (lastAttempt && lastAttempt.status !== "published")
    await ctx.scheduler.runAfter(
      0,
      internal.courseGradebookFinals.removeUnpublished,
      { finalId: lastAttempt._id },
    );
  const finalId = await ctx.db.insert("courseGradebookFinals", {
    classId: publication.classId,
    triggerPublicationId: publication._id,
    context: publication.context,
    sources: [],
    sourcesComplete: false,
    status: "preparing",
    legacyOffset: 0,
    processedStudents: 0,
    batch: 0,
    createdAt: Date.now(),
  });
  await ctx.scheduler.runAfter(0, internal.courseGradebookFinals.advance, {
    finalId,
    expectedBatch: 0,
  });
  return finalId;
}
const args = {
  finalId: v.id("courseGradebookFinals"),
  expectedBatch: v.number(),
};

export const processBatch = internalMutation({
  args,
  returns: v.null(),
  handler: async (ctx, { finalId, expectedBatch }) => {
    let final = await ctx.db.get("courseGradebookFinals", finalId);
    if (!final || final.status !== "preparing" || final.batch !== expectedBatch)
      return null;
    const [course, trigger] = await Promise.all([
      ctx.db.get("classes", final.classId),
      ctx.db.get("courseGradebookPublications", final.triggerPublicationId),
    ]);
    if (
      !course ||
      !trigger ||
      !(await publicationContextMatches(ctx, course, trigger))
    ) {
      await ctx.db.patch("courseGradebookFinals", finalId, {
        status: "failed",
        failure: "GRADEBOOK_PUBLICATION_CHANGED",
      });
      return null;
    }
    const groups = final.context.periodGroups?.groups;
    const groupIds: (string | null)[] = groups?.map((group) => group.id) ?? [
      null,
    ];
    if (!final.sourcesComplete) {
      const sources = [...final.sources];
      while (sources.length < groupIds.length) {
        const publication = await latestPublished(
          ctx,
          final.classId,
          groupIds[sources.length],
        );
        if (!publication || publication.periodId !== trigger.periodId) {
          await ctx.db.patch("courseGradebookFinals", finalId, {
            status: "blocked",
            failure: "GRADEBOOK_FINAL_MISSING_CUT",
            blockedGroupId: groupIds[sources.length],
          });
          return null;
        }
        sources.push({
          publicationId: publication._id,
          groupId: publication.groupId,
          scaleMax: publication.context.policy.scaleMax,
        });
        if (
          (await ctx.meta.getTransactionMetrics()).bytesRead.remaining <
          8 * 1024 * 1024
        )
          break;
      }
      await ctx.db.patch("courseGradebookFinals", finalId, {
        sources,
        sourcesComplete: sources.length === groupIds.length,
        batch: expectedBatch + 1,
      });
      return null;
    }
    let processedCells = 0;
    let visited = 0;
    while (
      processedCells < GRADEBOOK_CELL_BUDGET &&
      visited < GRADEBOOK_PAGE_SIZE
    ) {
      const next = await nextStudent(ctx, course, final);
      if (!next) {
        final = {
          ...final,
          status: final.processedStudents ? "published" : "blocked",
        };
        break;
      }
      visited++;
      const { student, cursor } = next;
      if (!student) {
        final = { ...final, ...cursor };
        continue;
      }
      const existing = await ctx.db
        .query("courseGradebookFinalResults")
        .withIndex("by_finalId_and_studentId", (q) =>
          q.eq("finalId", finalId).eq("studentId", student._id),
        )
        .unique();
      const contributions: Infer<typeof finalContribution>[] = [
        ...(existing?.contributions ?? []),
      ];
      while (
        contributions.length < final.sources.length &&
        processedCells < GRADEBOOK_CELL_BUDGET
      ) {
        const source = final.sources[contributions.length];
        const row = await ctx.db
          .query("courseGradebookPublicationResults")
          .withIndex("by_publicationId_and_studentId", (q) =>
            q
              .eq("publicationId", source.publicationId)
              .eq("studentId", student._id),
          )
          .unique();
        if (!row?.complete || !row.canPublish || row.total.grade === null) {
          await ctx.db.patch("courseGradebookFinals", finalId, {
            status: "blocked",
            failure: "GRADEBOOK_FINAL_MISSING_STUDENT",
            blockedGroupId: source.groupId,
            blockedStudentId: student._id,
          });
          return null;
        }
        contributions.push({
          groupId: source.groupId,
          grade: row.total.grade,
          scaleMax: source.scaleMax,
        });
        processedCells++;
        if (
          (await ctx.meta.getTransactionMetrics()).bytesRead.remaining <
          8 * 1024 * 1024
        )
          break;
      }
      const complete = contributions.length === final.sources.length;
      const total = complete
        ? calculatePeriodGradebookTotal(
            groups,
            contributions,
            final.context.policy,
          ).total
        : null;
      if (complete && !total) throw new ConvexError("INVALID_GRADING_WEIGHTS");
      const fields = {
        finalId,
        studentId: student._id,
        studentName: student.fullName,
        contributions,
        total,
      };
      if (existing)
        await ctx.db.patch("courseGradebookFinalResults", existing._id, fields);
      else await ctx.db.insert("courseGradebookFinalResults", fields);
      if (!complete) break;
      final = {
        ...final,
        ...cursor,
        processedStudents: final.processedStudents + 1,
      };
      if (
        (await ctx.meta.getTransactionMetrics()).bytesRead.remaining <
        8 * 1024 * 1024
      )
        break;
    }
    await ctx.db.patch("courseGradebookFinals", finalId, {
      status: final.status,
      lastStudentId: final.lastStudentId,
      legacyOffset: final.legacyOffset,
      processedStudents: final.processedStudents,
      batch: expectedBatch + 1,
      ...(final.status === "published" ? { publishedAt: Date.now() } : {}),
    });
    // Without cuts, the publication already notified students of this grade.
    if (final.status === "published" && groups)
      await ctx.scheduler.runAfter(
        0,
        internal.courseGradebookFinals.notifyStudents,
        { finalId },
      );
    return null;
  },
});

export const removeUnpublished = internalMutation({
  args: { finalId: v.id("courseGradebookFinals") },
  returns: v.null(),
  handler: async (ctx, { finalId }) => {
    const final = await ctx.db.get("courseGradebookFinals", finalId);
    if (!final || final.status === "published" || final.status === "preparing")
      return null;
    const rows = await ctx.db
      .query("courseGradebookFinalResults")
      .withIndex("by_finalId_and_studentId", (q) => q.eq("finalId", finalId))
      .take(25);
    for (const row of rows)
      await ctx.db.delete("courseGradebookFinalResults", row._id);
    if (rows.length === 25)
      await ctx.scheduler.runAfter(
        0,
        internal.courseGradebookFinals.removeUnpublished,
        { finalId },
      );
    else await ctx.db.delete("courseGradebookFinals", finalId);
    return null;
  },
});

export const advance = internalMutation({
  args,
  returns: v.null(),
  handler: async (ctx, input) => {
    const final = await ctx.db.get("courseGradebookFinals", input.finalId);
    if (
      !final ||
      final.status !== "preparing" ||
      final.batch !== input.expectedBatch
    )
      return null;
    try {
      await ctx.runMutation(
        internal.courseGradebookFinals.processBatch,
        input,
        {
          transactionLimits: {
            bytesRead: 12 * 1024 * 1024,
            bytesWritten: 6 * 1024 * 1024,
          },
        },
      );
    } catch (error) {
      console.error("Final grade consolidation failed", error);
      await ctx.db.patch("courseGradebookFinals", input.finalId, {
        status: "failed",
        failure: "GRADEBOOK_PUBLICATION_FAILED",
      });
      return null;
    }
    const updated = await ctx.db.get("courseGradebookFinals", input.finalId);
    if (updated?.status === "preparing")
      await ctx.scheduler.runAfter(0, internal.courseGradebookFinals.advance, {
        finalId: updated._id,
        expectedBatch: updated.batch,
      });
    return null;
  },
});

export const notifyStudents = internalMutation({
  args: { finalId: v.id("courseGradebookFinals") },
  returns: v.null(),
  handler: async (ctx, { finalId }) => {
    const final = await ctx.db.get("courseGradebookFinals", finalId);
    if (!final || final.status !== "published" || final.notificationsComplete)
      return null;
    const course = await ctx.db.get("classes", final.classId);
    if (!course) return null;
    const context = await getClassNotificationContext(ctx, course);
    const rows = await ctx.db
      .query("courseGradebookFinalResults")
      .withIndex("by_finalId_and_studentId", (q) => {
        const scope = q.eq("finalId", finalId);
        return final.notificationCursor
          ? scope.gt("studentId", final.notificationCursor)
          : scope;
      })
      .take(25);
    for (const row of rows)
      if (await isActiveStudentEnrolled(ctx, course, row.studentId))
        await createSystemNotification(ctx, {
          ...context,
          recipientId: row.studentId,
          kind: "gradebook_final_published",
          classId: course._id,
          className: final.context.className,
          gradebookFinalId: finalId,
          dedupeKey: `gradebook-final:${finalId}:${row.studentId}`,
        });
    await ctx.db.patch("courseGradebookFinals", finalId, {
      notificationCursor: rows.at(-1)?.studentId ?? final.notificationCursor,
      notificationsComplete: rows.length < 25,
    });
    if (rows.length === 25)
      await ctx.scheduler.runAfter(
        0,
        internal.courseGradebookFinals.notifyStudents,
        { finalId },
      );
    return null;
  },
});

export const retry = mutation({
  args: {
    classId: v.id("classes"),
    expectedFinalId: v.id("courseGradebookFinals"),
  },
  returns: v.id("courseGradebookFinals"),
  handler: async (ctx, { classId, expectedFinalId }) => {
    const user = await getCurrentUserOrThrow(ctx);
    const course = await requireTaskManager(ctx, classId, user._id);
    const latest = await ctx.db
      .query("courseGradebookFinals")
      .withIndex("by_classId", (q) => q.eq("classId", classId))
      .order("desc")
      .first();
    if (!latest) throw new ConvexError("GRADEBOOK_PUBLICATION_NOT_FOUND");
    if (latest._id !== expectedFinalId) {
      if (latest.status === "preparing") return latest._id;
      throw new ConvexError("GRADEBOOK_FINAL_CHANGED");
    }
    if (
      latest.status !== "failed" ||
      latest.failure !== "GRADEBOOK_PUBLICATION_FAILED"
    )
      throw new ConvexError("GRADEBOOK_PUBLICATION_NOT_READY");
    const trigger = await ctx.db.get(
      "courseGradebookPublications",
      latest.triggerPublicationId,
    );
    if (!trigger || !(await publicationContextMatches(ctx, course, trigger)))
      throw new ConvexError("GRADEBOOK_PUBLICATION_CHANGED");
    return startFinal(ctx, trigger);
  },
});
