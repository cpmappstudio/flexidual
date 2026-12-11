import { v } from "convex/values";
import type { Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { gradingConfigurationValidator } from "./grading";
import { taskAcademicPeriodGroupFields } from "./academicPeriodGroups";
import { MAX_GRADEBOOK_ACTIVITIES } from "../../lib/gradebook";

export const gradebookColumnFields = {
  classId: v.id("classes"),
  schoolId: v.id("schools"),
  title: v.string(),
  category: v.string(),
  grading: gradingConfigurationValidator,
  ...taskAcademicPeriodGroupFields,
  version: v.number(),
  operationId: v.string(),
  createdBy: v.id("users"),
  createdAt: v.number(),
};

export async function getGradebookEntries(
  ctx: QueryCtx,
  classId: Id<"classes">,
  groupId?: string,
  limit = MAX_GRADEBOOK_ACTIVITIES + 1,
) {
  const [taskPages, columns] = await Promise.all([
    Promise.all(
      [undefined, false].map((isDraft) =>
        ctx.db
          .query("courseTasks")
          .withIndex("by_classId_and_group_and_grading", (q) =>
            q
              .eq("classId", classId)
              .eq("academicPeriodGroup.groupId", groupId)
              .eq("isDraft", isDraft)
              .gt("grading.maxPoints", 0),
          )
          .take(limit),
      ),
    ),
    ctx.db
      .query("courseGradebookColumns")
      .withIndex("by_classId_and_groupId", (q) =>
        q.eq("classId", classId).eq("academicPeriodGroup.groupId", groupId),
      )
      .take(limit),
  ]);
  return { tasks: taskPages.flat(), columns };
}
