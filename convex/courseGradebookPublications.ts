import {
  paginationOptsValidator,
  paginationResultValidator,
} from "convex/server";
import { ConvexError, v } from "convex/values";
import { query, type QueryCtx } from "./_generated/server";
import { mutation, internalMutation } from "./functions";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { getCurrentUserOrThrow } from "./users";
import { requireTaskManager } from "./model/courseTaskAccess";
import { isActiveStudentEnrolled } from "./model/enrollments";
import { getCoursePeriodGroups } from "./model/academicPeriodGroups";
import { createSystemNotification } from "./model/systemNotifications";
import { getClassNotificationContext } from "./model/systemNotificationEvents";
import { latestPublishedFinal, startFinal } from "./courseGradebookFinals";
import {
  activePublication,
  getCutState,
  latestPublished,
  getStudentCutResult,
  ensureCutState,
  rememberPublishedCut,
} from "./model/gradebookCutState";
import {
  finalSummary,
  finalTotal,
  summarizeFinal,
  finalContribution,
} from "./model/gradebookFinalFields";
import { getStudentGradebookActivities } from "./model/studentGradebook";
import {
  listViewableStudentClasses,
  resolveStudentDashboardAccess,
  studentDashboardTargetValidator,
} from "./model/studentDashboardAccess";
import { getClassTimeZone } from "./model/timeZone";
import {
  getPublicationContext,
  getPublicationActivities,
  publicationReadiness,
  publicationContextMatches,
  readPublicationCell,
  nextStudent,
} from "./model/gradebookPublication";
import {
  publicationActivity,
  publicationDocument,
  publicationResultDocument,
  publicationCell,
  gradebookPublicationStatus,
  publicationContext,
} from "./model/gradebookPublicationFields";
import { getCourseGradebookReport } from "./courseGradebook";
import { gradebookResponseValidator } from "./model/gradebook";
import { GRADEBOOK_CELL_BUDGET, GRADEBOOK_PAGE_SIZE } from "../lib/gradebook";

const groupArgs = {
  classId: v.id("classes"),
  groupId: v.union(v.string(), v.null()),
};
const publicationArgs = { publicationId: v.id("courseGradebookPublications") };
const batchArgs = { ...publicationArgs, expectedBatch: v.number() };

async function target(
  ctx: QueryCtx,
  publicationId: Id<"courseGradebookPublications">,
) {
  const user = await getCurrentUserOrThrow(ctx);
  const publication = await ctx.db.get(
    "courseGradebookPublications",
    publicationId,
  );
  if (!publication) throw new ConvexError("GRADEBOOK_PUBLICATION_NOT_FOUND");
  const course = await requireTaskManager(ctx, publication.classId, user._id);
  return { user, course, publication };
}

export const prepare = mutation({
  args: { ...groupArgs, operationId: v.string() },
  returns: v.id("courseGradebookPublications"),
  handler: async (ctx, { classId, groupId, operationId }) => {
    const user = await getCurrentUserOrThrow(ctx);
    const course = await requireTaskManager(ctx, classId, user._id);
    if (!operationId.trim() || operationId.length > 100)
      throw new ConvexError("INVALID_GRADEBOOK_REQUEST");
    const existing = await ctx.db
      .query("courseGradebookPublications")
      .withIndex("by_classId_and_operationId", (q) =>
        q.eq("classId", classId).eq("operationId", operationId),
      )
      .unique();
    if (existing) {
      if (existing.groupId !== groupId || existing.createdBy !== user._id)
        throw new ConvexError("INVALID_GRADEBOOK_REQUEST");
      return existing._id;
    }
    if (await activePublication(ctx, classId))
      throw new ConvexError("GRADEBOOK_PUBLICATION_IN_PROGRESS");
    const configuration = await getPublicationContext(ctx, course, groupId);
    const activities = await getPublicationActivities(
      ctx,
      course,
      groupId,
      configuration.context.weights,
    );
    const previous = await latestPublished(ctx, classId, groupId);
    const cutState = await ensureCutState(ctx, classId, groupId);
    const rosterState = await ensureCutState(ctx, classId, null);
    const lastAttempt = await ctx.db
      .query("courseGradebookPublications")
      .withIndex("by_classId_and_groupId", (q) =>
        q.eq("classId", classId).eq("groupId", groupId),
      )
      .order("desc")
      .first();
    const publicationId = await ctx.db.insert("courseGradebookPublications", {
      ...configuration,
      classId,
      groupId,
      activities,
      operationId,
      createdBy: user._id,
      createdAt: Date.now(),
      sourceRevision: cutState.sourceRevision,
      rosterRevision: rosterState.rosterRevision ?? 0,
      status: "preparing",
      batch: 0,
      legacyOffset: 0,
      processedStudents: 0,
      blockedStudents: 0,
      previousPublicationId: previous?._id,
      revision: (previous?.revision ?? 0) + 1,
    });
    if (lastAttempt && lastAttempt.status !== "published")
      await ctx.scheduler.runAfter(
        0,
        internal.courseGradebookPublications.removeUnpublished,
        { publicationId: lastAttempt._id },
      );
    await ctx.scheduler.runAfter(
      0,
      internal.courseGradebookPublications.advance,
      { publicationId, expectedBatch: 0 },
    );
    return publicationId;
  },
});

export const getReadiness = query({
  args: { ...groupArgs, studentIds: v.array(v.id("users")) },
  returns: gradebookResponseValidator,
  handler: async (ctx, { classId, groupId, studentIds }) => {
    const user = await getCurrentUserOrThrow(ctx);
    const course = await requireTaskManager(ctx, classId, user._id);
    await getPublicationContext(ctx, course, groupId);
    if (new Set(studentIds).size !== studentIds.length)
      throw new ConvexError("INVALID_GRADEBOOK_PAGE");
    const report = await getCourseGradebookReport(ctx, {
      classId,
      groupId,
      studentIds,
      pageIndex: 0,
      now: 0,
    });
    if (report.tooManyActivities)
      throw new ConvexError("GRADEBOOK_COLUMN_LIMIT");
    if (report.hasNext) throw new ConvexError("INVALID_GRADEBOOK_PAGE");
    if (report.rows.length !== studentIds.length)
      throw new ConvexError("INVALID_STUDENT");
    if (!report.activities.length)
      throw new ConvexError("GRADEBOOK_PUBLICATION_EMPTY");
    return report;
  },
});

export const getState = query({
  args: groupArgs,
  returns: v.object({
    latest: v.union(v.null(), publicationDocument),
    published: v.union(v.null(), publicationDocument),
    active: v.union(v.null(), publicationDocument),
    final: v.union(v.null(), finalSummary),
    reviewValid: v.boolean(),
  }),
  handler: async (ctx, { classId, groupId }) => {
    const user = await getCurrentUserOrThrow(ctx);
    const course = await requireTaskManager(ctx, classId, user._id);
    const [latest, published, active] = await Promise.all([
      ctx.db
        .query("courseGradebookPublications")
        .withIndex("by_classId_and_groupId", (q) =>
          q.eq("classId", classId).eq("groupId", groupId),
        )
        .order("desc")
        .first(),
      latestPublished(ctx, classId, groupId),
      activePublication(ctx, classId),
    ]);
    const final = await latestPublishedFinal(ctx, classId);
    return {
      latest,
      published,
      active,
      reviewValid: Boolean(
        latest &&
          (latest.status === "preparing" || latest.status === "ready") &&
          (await publicationContextMatches(ctx, course, latest)),
      ),
      final: final
        ? {
            id: final._id,
            status: final.status,
            publishedAt: final.publishedAt,
            processedStudents: final.processedStudents,
          }
        : null,
    };
  },
});

export const getResults = query({
  args: { ...publicationArgs, paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(publicationResultDocument),
  handler: async (ctx, { publicationId, paginationOpts }) => {
    await target(ctx, publicationId);
    return ctx.db
      .query("courseGradebookPublicationResults")
      .withIndex("by_publicationId_and_studentId", (q) =>
        q.eq("publicationId", publicationId),
      )
      .paginate({
        ...paginationOpts,
        numItems: Math.max(
          1,
          Math.min(paginationOpts.numItems, GRADEBOOK_PAGE_SIZE),
        ),
        maximumRowsRead: Math.max(
          1,
          Math.min(
            paginationOpts.maximumRowsRead ?? GRADEBOOK_PAGE_SIZE,
            GRADEBOOK_PAGE_SIZE,
          ),
        ),
        maximumBytesRead: Math.max(
          1,
          Math.min(paginationOpts.maximumBytesRead ?? 1_000_000, 1_000_000),
        ),
      });
  },
});

export const publish = mutation({
  args: {
    ...publicationArgs,
    expectedFinalId: v.optional(
      v.union(v.id("courseGradebookFinals"), v.null()),
    ),
  },
  returns: gradebookPublicationStatus,
  handler: async (ctx, { publicationId, expectedFinalId }) => {
    const { user, course, publication } = await target(ctx, publicationId);
    if (publication.status === "published") return "published" as const;
    const final = await latestPublishedFinal(ctx, publication.classId);
    if (final && final._id !== expectedFinalId)
      throw new ConvexError("GRADEBOOK_FINAL_CHANGED");
    if (publication.status !== "ready")
      throw new ConvexError("GRADEBOOK_PUBLICATION_NOT_READY");
    if (!(await publicationContextMatches(ctx, course, publication))) {
      await ctx.db.patch("courseGradebookPublications", publicationId, {
        status: "failed",
        failure: "GRADEBOOK_PUBLICATION_CHANGED",
      });
      return "failed" as const;
    }
    const previous = await latestPublished(
      ctx,
      course._id,
      publication.groupId,
    );
    if (previous?._id !== publication.previousPublicationId)
      throw new ConvexError("GRADEBOOK_PUBLICATION_CHANGED");
    await ctx.db.patch("courseGradebookPublications", publicationId, {
      status: "published",
      publishedBy: user._id,
      publishedAt: Date.now(),
    });
    await rememberPublishedCut(ctx, publication);
    await ctx.scheduler.runAfter(
      0,
      internal.courseGradebookPublications.notifyStudents,
      { publicationId },
    );
    await startFinal(ctx, publication);
    return "published" as const;
  },
});

async function getStudentFinal(
  ctx: QueryCtx,
  classId: Id<"classes">,
  studentId: Id<"users">,
) {
  const final = await latestPublishedFinal(ctx, classId);
  if (!final) return null;
  const result = await ctx.db
    .query("courseGradebookFinalResults")
    .withIndex("by_finalId_and_studentId", (q) =>
      q.eq("finalId", final._id).eq("studentId", studentId),
    )
    .unique();
  return result?.total
    ? { ...final, total: result.total, contributions: result.contributions }
    : null;
}

export const getMyGrades = query({
  args: {
    classId: v.id("classes"),
    groupId: v.optional(v.union(v.string(), v.null())),
  },
  returns: v.object({
    groups: v.array(
      v.object({
        id: v.string(),
        name: v.string(),
        weightBps: v.number(),
      }),
    ),
    groupId: v.union(v.string(), v.null()),
    timeZone: v.string(),
    activities: v.array(publicationActivity),
    cells: v.array(publicationCell),
    zeroWeightCategories: v.array(v.string()),
    tooManyActivities: v.boolean(),
    final: v.union(
      v.null(),
      v.object({
        publishedAt: v.number(),
        total: finalTotal,
        scaleMax: v.number(),
        decimalPlaces: v.number(),
        cuts: v.array(
          finalContribution.extend({ name: v.string(), weightBps: v.number() }),
        ),
      }),
    ),
    publication: v.union(
      v.null(),
      v.object({
        publishedAt: v.number(),
        revision: v.number(),
        context: publicationContext,
        activities: v.array(publicationActivity),
        cells: v.array(publicationCell),
        total: publicationResultDocument.fields.total,
      }),
    ),
  }),
  handler: async (ctx, { classId, groupId: requested }) => {
    const user = await getCurrentUserOrThrow(ctx);
    const course = await ctx.db.get("classes", classId);
    if (!course || !(await isActiveStudentEnrolled(ctx, course, user._id)))
      throw new ConvexError("PERMISSION_DENIED");
    const configuration = await getCoursePeriodGroups(ctx, course);
    const groups = (configuration?.groups ?? []).map(
      ({ id, name, weightBps }) => ({ id, name, weightBps }),
    );
    const groupId =
      groups.find((group) => group.id === requested)?.id ??
      groups.at(0)?.id ??
      null;
    const published = await latestPublished(ctx, classId, groupId);
    const result = await getStudentCutResult(ctx, published, user._id);
    const final = await getStudentFinal(ctx, classId, user._id);
    const live = result
      ? {
          activities: [],
          cells: [],
          zeroWeightCategories: [],
          tooManyActivities: false,
        }
      : await getStudentGradebookActivities(
          ctx,
          course,
          groupId,
          user._id,
          !published,
        );
    return {
      groups,
      groupId,
      timeZone:
        configuration?.timeZone ??
        (await getClassTimeZone(ctx, course)) ??
        "UTC",
      ...live,
      final: final
        ? {
            publishedAt: final.publishedAt!,
            total: final.total,
            scaleMax: final.context.policy.scaleMax,
            decimalPlaces: final.context.policy.decimalPlaces,
            cuts: final.contributions.map((cut) => {
              const group = final.context.periodGroups?.groups.find(
                (group) => group.id === cut.groupId,
              );
              return {
                ...cut,
                name: group?.name ?? final.context.periodName ?? course.name,
                weightBps: group?.weightBps ?? 10000,
              };
            }),
          }
        : null,
      publication:
        published && result
          ? {
              publishedAt: published.publishedAt!,
              revision: published.revision,
              context: published.context,
              activities: published.activities.filter((activity) =>
                result.cells.some(
                  (cell) => cell.activityId === activity.id && cell.assigned,
                ),
              ),
              cells: result.cells
                .filter((cell) => cell.assigned)
                .map((cell) => {
                  const summary = { ...cell };
                  delete summary.quizPoints;
                  delete summary.automatic;
                  delete summary.noAttempt;
                  return summary;
                }),
              total: result.total,
            }
          : null,
    };
  },
});

const homeGrade = v.union(
  v.null(),
  v.object({
    grade: v.number(),
    scaleMax: v.number(),
    decimalPlaces: v.number(),
  }),
);

/** The student home: every published cut and final grade, by course. */
export const listMyGrades = query({
  args: studentDashboardTargetValidator.fields,
  returns: v.array(
    v.object({
      classId: v.id("classes"),
      cuts: v.array(v.object({ name: v.string(), result: homeGrade })),
      final: homeGrade,
    }),
  ),
  handler: async (ctx, args) => {
    const access = await resolveStudentDashboardAccess(ctx, args);
    if (!access) return [];
    const studentId = access.student._id;
    const readCut = async (course: Doc<"classes">, groupId: string | null) => {
      const published = await latestPublished(ctx, course._id, groupId);
      const result = await getStudentCutResult(ctx, published, studentId);
      if (!published || !result || result.total.grade === null) return null;
      const { scaleMax, decimalPlaces } = published.context.policy;
      return { grade: result.total.grade, scaleMax, decimalPlaces };
    };
    return Promise.all(
      (await listViewableStudentClasses(ctx, access)).map(async (course) => {
        const groups = (await getCoursePeriodGroups(ctx, course))?.groups ?? [];
        const [cuts, whole, final] = await Promise.all([
          Promise.all(
            groups.map(async ({ id, name }) => ({
              name,
              result: await readCut(course, id),
            })),
          ),
          // Without cuts, the whole period's grade is the course's final one.
          groups.length ? null : readCut(course, null),
          getStudentFinal(ctx, course._id, studentId),
        ]);
        return {
          classId: course._id,
          cuts,
          final:
            whole ??
            (final && {
              grade: final.total.grade,
              scaleMax: final.context.policy.scaleMax,
              decimalPlaces: final.context.policy.decimalPlaces,
            }),
        };
      }),
    );
  },
});

export const notifyStudents = internalMutation({
  args: publicationArgs,
  returns: v.null(),
  handler: async (ctx, { publicationId }) => {
    const publication = await ctx.db.get(
      "courseGradebookPublications",
      publicationId,
    );
    if (
      !publication ||
      publication.status !== "published" ||
      publication.notificationsComplete
    )
      return null;
    const course = await ctx.db.get("classes", publication.classId);
    if (!course) return null;
    const context = await getClassNotificationContext(ctx, course);
    const rows = await ctx.db
      .query("courseGradebookPublicationResults")
      .withIndex("by_publicationId_and_studentId", (q) => {
        const scope = q.eq("publicationId", publicationId);
        return publication.notificationCursor
          ? scope.gt("studentId", publication.notificationCursor)
          : scope;
      })
      .take(8);
    for (const row of rows) {
      if (!(await isActiveStudentEnrolled(ctx, course, row.studentId)))
        continue;
      await createSystemNotification(ctx, {
        ...context,
        recipientId: row.studentId,
        actorId: publication.publishedBy,
        kind: "gradebook_published",
        classId: course._id,
        className: publication.context.className,
        gradebookPublicationId: publicationId,
        gradebookGroupName:
          publication.context.groupName ??
          publication.context.periodName ??
          course.name,
        gradebookGroupId: publication.groupId ?? undefined,
        dedupeKey: `gradebook:${publicationId}:${row.studentId}`,
      });
    }
    await ctx.db.patch("courseGradebookPublications", publicationId, {
      notificationCursor:
        rows.at(-1)?.studentId ?? publication.notificationCursor,
      notificationsComplete: rows.length < 8,
    });
    if (rows.length === 8)
      await ctx.scheduler.runAfter(
        0,
        internal.courseGradebookPublications.notifyStudents,
        { publicationId },
      );
    return null;
  },
});

export const cancel = mutation({
  args: publicationArgs,
  returns: v.null(),
  handler: async (ctx, { publicationId }) => {
    const { publication } = await target(ctx, publicationId);
    if (publication.status === "preparing" || publication.status === "ready")
      await ctx.db.patch("courseGradebookPublications", publicationId, {
        status: "failed",
        failure: "GRADEBOOK_PUBLICATION_CANCELLED",
      });
    return null;
  },
});

export const processBatch = internalMutation({
  args: batchArgs,
  returns: v.null(),
  handler: async (ctx, { publicationId, expectedBatch }) => {
    let publication = await ctx.db.get(
      "courseGradebookPublications",
      publicationId,
    );
    if (
      !publication ||
      publication.status !== "preparing" ||
      publication.batch !== expectedBatch
    )
      return null;
    const actor = await ctx.db.get("users", publication.createdBy);
    if (!actor?.isActive) throw new ConvexError("PERMISSION_DENIED");
    const course = await requireTaskManager(
      ctx,
      publication.classId,
      actor._id,
    );
    if (!(await publicationContextMatches(ctx, course, publication))) {
      await ctx.db.patch("courseGradebookPublications", publicationId, {
        status: "failed",
        failure: "GRADEBOOK_PUBLICATION_CHANGED",
      });
      return null;
    }
    let processedCells = 0;
    let visited = 0;
    while (
      processedCells < GRADEBOOK_CELL_BUDGET &&
      visited < GRADEBOOK_PAGE_SIZE
    ) {
      const next = await nextStudent(ctx, course, publication);
      if (!next) {
        publication = {
          ...publication,
          status:
            publication.processedStudents && !publication.blockedStudents
              ? "ready"
              : "blocked",
        };
        break;
      }
      visited++;
      const { student, cursor } = next;
      if (!student) {
        publication = { ...publication, ...cursor };
        continue;
      }
      const existing = await ctx.db
        .query("courseGradebookPublicationResults")
        .withIndex("by_publicationId_and_studentId", (q) =>
          q.eq("publicationId", publicationId).eq("studentId", student._id),
        )
        .unique();
      if (existing?.complete)
        throw new ConvexError("INVALID_GRADEBOOK_REQUEST");
      const cells = [...(existing?.cells ?? [])];
      while (
        cells.length < publication.activities.length &&
        processedCells < GRADEBOOK_CELL_BUDGET
      ) {
        cells.push(
          await readPublicationCell(
            ctx,
            publication.activities[cells.length],
            student._id,
          ),
        );
        processedCells++;
        if (
          (await ctx.meta.getTransactionMetrics()).bytesRead.remaining <
          8 * 1024 * 1024
        )
          break;
      }
      const complete = cells.length === publication.activities.length;
      const result = publicationReadiness(
        publication.activities,
        cells,
        publication.context,
      );
      const fields = {
        publicationId,
        studentId: student._id,
        studentName: student.fullName,
        cells,
        complete,
        canPublish: complete && result.canPublish,
        total: result.total,
      };
      if (existing)
        await ctx.db.patch(
          "courseGradebookPublicationResults",
          existing._id,
          fields,
        );
      else await ctx.db.insert("courseGradebookPublicationResults", fields);
      if (!complete) break;
      publication = {
        ...publication,
        ...cursor,
        processedStudents: publication.processedStudents + 1,
        blockedStudents:
          publication.blockedStudents + (result.canPublish ? 0 : 1),
      };
      if (
        (await ctx.meta.getTransactionMetrics()).bytesRead.remaining <
        8 * 1024 * 1024
      )
        break;
    }
    await ctx.db.patch("courseGradebookPublications", publicationId, {
      status: publication.status,
      lastStudentId: publication.lastStudentId,
      legacyOffset: publication.legacyOffset,
      processedStudents: publication.processedStudents,
      blockedStudents: publication.blockedStudents,
      batch: expectedBatch + 1,
    });
    return null;
  },
});

export const advance = internalMutation({
  args: batchArgs,
  returns: v.null(),
  handler: async (ctx, args) => {
    const publication = await ctx.db.get(
      "courseGradebookPublications",
      args.publicationId,
    );
    if (
      !publication ||
      publication.status !== "preparing" ||
      publication.batch !== args.expectedBatch
    )
      return null;
    try {
      await ctx.runMutation(
        internal.courseGradebookPublications.processBatch,
        args,
        {
          transactionLimits: {
            bytesRead: 12 * 1024 * 1024,
            bytesWritten: 6 * 1024 * 1024,
          },
        },
      );
    } catch (error) {
      console.error("Gradebook publication preparation failed", error);
      await ctx.db.patch("courseGradebookPublications", args.publicationId, {
        status: "failed",
        failure: "GRADEBOOK_PUBLICATION_FAILED",
      });
      return null;
    }
    const updated = await ctx.db.get(
      "courseGradebookPublications",
      args.publicationId,
    );
    if (updated?.status === "preparing")
      await ctx.scheduler.runAfter(
        0,
        internal.courseGradebookPublications.advance,
        { publicationId: updated._id, expectedBatch: updated.batch },
      );
    return null;
  },
});

export const removeUnpublished = internalMutation({
  args: publicationArgs,
  returns: v.null(),
  handler: async (ctx, { publicationId }) => {
    const publication = await ctx.db.get(
      "courseGradebookPublications",
      publicationId,
    );
    if (
      !publication ||
      (publication.status !== "failed" && publication.status !== "blocked")
    )
      return null;
    const rows = await ctx.db
      .query("courseGradebookPublicationResults")
      .withIndex("by_publicationId_and_studentId", (q) =>
        q.eq("publicationId", publicationId),
      )
      .take(8);
    for (const row of rows)
      await ctx.db.delete("courseGradebookPublicationResults", row._id);
    if (rows.length === 8)
      await ctx.scheduler.runAfter(
        0,
        internal.courseGradebookPublications.removeUnpublished,
        { publicationId },
      );
    else await ctx.db.delete("courseGradebookPublications", publicationId);
    return null;
  },
});

export const getOverview = query({
  args: groupArgs,
  returns: v.object({
    cuts: v.array(
      v.object({
        groupId: v.union(v.string(), v.null()),
        publishedAt: v.union(v.number(), v.null()),
        hasUnpublishedChanges: v.boolean(),
      }),
    ),
    publishedCuts: v.number(),
    totalCuts: v.number(),
    publishedAt: v.union(v.number(), v.null()),
    hasUnpublishedChanges: v.boolean(),
    final: v.union(v.null(), finalSummary),
    finalPublished: v.union(v.null(), finalSummary),
  }),
  handler: async (ctx, { classId, groupId }) => {
    const user = await getCurrentUserOrThrow(ctx);
    const course = await requireTaskManager(ctx, classId, user._id);
    const [configuration, published, final, finalPublished] = await Promise.all(
      [
        getCoursePeriodGroups(ctx, course),
        latestPublished(ctx, classId, groupId),
        ctx.db
          .query("courseGradebookFinals")
          .withIndex("by_classId", (q) => q.eq("classId", classId))
          .order("desc")
          .first(),
        latestPublishedFinal(ctx, classId),
      ],
    );
    const groupIds = new Set<string | null>(
      configuration?.groups.map((g) => g.id) ?? [null],
    );
    const states = (
      await Promise.all(
        [...new Set([...groupIds, groupId, null])].map((id) =>
          getCutState(ctx, classId, id),
        ),
      )
    ).filter((row): row is NonNullable<typeof row> => row !== null);
    const rosterRevision =
      states.find((row) => row.groupId === null)?.rosterRevision ?? 0;
    const cuts = await Promise.all(
      [...new Set([...groupIds, groupId])].map(async (id) => {
        const official =
          id === groupId ? published : await latestPublished(ctx, classId, id);
        const current = states.find((row) => row.groupId === id);
        return {
          groupId: id,
          publishedAt: official?.publishedAt ?? null,
          hasUnpublishedChanges: Boolean(
            official &&
              ((official.sourceRevision ?? 0) !==
                (current?.sourceRevision ?? 0) ||
                (official.rosterRevision ?? 0) !== rosterRevision ||
                !(await publicationContextMatches(ctx, course, official))),
          ),
        };
      }),
    );
    return {
      cuts,
      publishedCuts: states.filter(
        (row) =>
          row.publicationId &&
          row.periodId === course.academicPeriodId &&
          groupIds.has(row.groupId),
      ).length,
      totalCuts: groupIds.size,
      publishedAt: published?.publishedAt ?? null,
      hasUnpublishedChanges: cuts.find((cut) => cut.groupId === groupId)!
        .hasUnpublishedChanges,
      final: final ? summarizeFinal(final) : null,
      finalPublished: finalPublished ? summarizeFinal(finalPublished) : null,
    };
  },
});

// Existing official results retain their data; only the small per-cut index is backfilled.
export const backfillCutStates = internalMutation({
  args: { cursor: v.union(v.string(), v.null()) },
  returns: v.null(),
  handler: async (ctx, { cursor }) => {
    const page = await ctx.db.query("courseGradebookPublications").paginate({
      cursor,
      numItems: 25,
      maximumRowsRead: 25,
      maximumBytesRead: 1_000_000,
    });
    for (const publication of page.page) {
      if (publication.status === "published")
        await rememberPublishedCut(ctx, publication);
    }
    if (!page.isDone)
      await ctx.scheduler.runAfter(
        0,
        internal.courseGradebookPublications.backfillCutStates,
        { cursor: page.continueCursor },
      );
    return null;
  },
});

export const removeCutStatesByClass = internalMutation({
  args: { classId: v.id("classes") },
  returns: v.null(),
  handler: async (ctx, { classId }) => {
    if (await ctx.db.get("classes", classId)) return null;
    const states = await ctx.db
      .query("courseGradebookCutStates")
      .withIndex("by_classId_and_groupId", (q) => q.eq("classId", classId))
      .take(25);
    for (const state of states)
      await ctx.db.delete("courseGradebookCutStates", state._id);
    if (states.length === 25)
      await ctx.scheduler.runAfter(
        0,
        internal.courseGradebookPublications.removeCutStatesByClass,
        { classId },
      );
    return null;
  },
});
