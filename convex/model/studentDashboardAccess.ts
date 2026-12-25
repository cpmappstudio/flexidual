import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { getCurrentUserFromAuth } from "../users";
import { canManageCampusPeople, canViewStudentProfile } from "../permissions";
import { isCourseTeacher } from "./courseAssignments";
import { listActiveStudentClasses } from "./enrollments";
import { getSoleStudentCampusId } from "./membership";
import { v } from "convex/values";

export const studentDashboardTargetValidator = v.object({
  studentId: v.optional(v.string()),
  orgSlug: v.optional(v.string()),
});

export async function resolveStudentDashboardAccess(
  ctx: QueryCtx,
  args: { studentId?: string; orgSlug?: string },
) {
  const viewer = await getCurrentUserFromAuth(ctx);
  if (!viewer) return null;

  const requestedStudentId = args.studentId
    ? ctx.db.normalizeId("users", args.studentId)
    : viewer._id;
  if (!requestedStudentId) return null;

  const student = await ctx.db.get("users", requestedStudentId);
  if (!student) return null;

  let viewsAllCourses = student._id === viewer._id;
  let campus =
    args.studentId && args.orgSlug
      ? await ctx.db
          .query("campuses")
          .withIndex("by_slug", (q) => q.eq("slug", args.orgSlug!))
          .first()
      : null;
  if (!args.studentId) {
    const studentCampusId = await getSoleStudentCampusId(ctx, student._id);
    campus = studentCampusId ? await ctx.db.get(studentCampusId) : null;
  }
  if (args.studentId && !campus) return null;

  if (campus) {
    const studentMembership = await ctx.db
      .query("roleAssignments")
      .withIndex("by_user_org", (q) =>
        q
          .eq("userId", student._id)
          .eq("orgId", campus._id)
          .eq("orgType", "campus"),
      )
      .collect();
    if (!studentMembership.some(({ role }) => role === "student")) return null;
    viewsAllCourses ||= await canManageCampusPeople(
      ctx,
      viewer._id,
      campus._id,
      campus.schoolId,
    );
    if (
      !viewsAllCourses &&
      !(await canViewStudentProfile(
        ctx,
        viewer._id,
        campus._id,
        campus.schoolId,
        student._id,
      ))
    )
      return null;
  }

  return { viewer, student, campus, viewsAllCourses };
}

export type StudentDashboardAccess = NonNullable<
  Awaited<ReturnType<typeof resolveStudentDashboardAccess>>
>;

/** Administration, as opposed to the student looking at their own page. */
export function managesStudent({
  viewer,
  student,
  viewsAllCourses,
}: StudentDashboardAccess) {
  return viewsAllCourses && viewer._id !== student._id;
}

/** Teachers see only the courses they teach; enrollment is checked separately. */
export function canViewStudentCourse(
  { viewer, campus, viewsAllCourses }: StudentDashboardAccess,
  course: Doc<"classes">,
) {
  return (
    (!campus || course.campusId === campus._id) &&
    (viewsAllCourses || isCourseTeacher(course, viewer._id))
  );
}

export async function listViewableStudentClasses(
  ctx: QueryCtx,
  access: StudentDashboardAccess,
) {
  const courses = await listActiveStudentClasses(
    ctx,
    access.student._id,
    access.campus?._id,
  );
  return courses.filter((course) => canViewStudentCourse(access, course));
}
