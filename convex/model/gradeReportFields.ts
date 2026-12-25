import { v, type Infer } from "convex/values";

const reportGrade = v.union(
  v.null(),
  v.object({ grade: v.number(), decimalPlaces: v.number() }),
);

/** What a grade report says: a copy, so later changes do not alter it. */
export const gradeReportContent = v.object({
  schoolName: v.string(),
  campusName: v.string(),
  studentName: v.string(),
  gradeName: v.optional(v.string()),
  startDate: v.string(),
  endDate: v.string(),
  timeZone: v.string(),
  cuts: v.array(
    v.object({ id: v.string(), name: v.string(), weightBps: v.number() }),
  ),
  // The report's own cut; later ones have no grades yet.
  cutIndex: v.number(),
  courses: v.array(
    v.object({
      classId: v.id("classes"),
      name: v.string(),
      teacherName: v.string(),
      // One per cut up to the report's own; null when it was not published.
      grades: v.array(reportGrade),
      final: reportGrade,
      categories: v.array(
        v.object({
          category: v.string(),
          name: v.optional(v.string()),
          share: v.number(),
          average: reportGrade,
          activities: v.array(
            v.object({
              title: v.string(),
              date: v.number(),
              points: v.number(),
              maxPoints: v.number(),
              decimalPlaces: v.number(),
            }),
          ),
        }),
      ),
    }),
  ),
});

export type GradeReportContent = Infer<typeof gradeReportContent>;

export const gradeReportFields = v.object({
  studentId: v.id("users"),
  periodId: v.id("academicPeriods"),
  groupId: v.string(),
  content: gradeReportContent,
  generatedAt: v.number(),
  generatedBy: v.id("users"),
});
