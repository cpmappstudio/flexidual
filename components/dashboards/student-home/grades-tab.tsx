"use client";

import type { ColumnDef } from "@tanstack/react-table";
import type { FunctionReturnType } from "convex/server";
import { useFormatter, useTranslations } from "next-intl";
import {
  CourseGradebookTable,
  EmptyGradeValue,
} from "@/components/teaching/classes/course-gradebook-table";
import type { api } from "@/convex/_generated/api";
import { Link } from "@/i18n/navigation";
import { cn } from "@/lib/utils";
import { CourseName, homeCourseColumn, homeTable } from "./home-section";
import type { HomeCourse } from "./student-day";

export type HomeGrades = FunctionReturnType<
  typeof api.courseGradebookPublications.listMyGrades
>;

export function GradesTab({
  grades,
  courses,
  orgSlug,
  staff = false,
}: {
  grades: HomeGrades;
  courses: HomeCourse[];
  orgSlug: string;
  /** The staff also sees which grades of the published columns are missing. */
  staff?: boolean;
}) {
  const t = useTranslations("studentHome");
  const staffT = useTranslations("studentHome.staff");
  const gradeT = useTranslations("gradebook.student");
  const format = useFormatter();
  const gradesByCourse = new Map(grades.map((item) => [item.classId, item]));
  // Courses can follow different periods: a cut is the same one by its name.
  const cuts = [
    ...new Set(grades.flatMap((item) => item.cuts.map((cut) => cut.name))),
  ];
  const columns = [
    ...cuts.map((name) => ({
      name,
      // Undefined when the course does not have this cut.
      result: (classId: HomeCourse["classId"]) =>
        gradesByCourse.get(classId)?.cuts.find((cut) => cut.name === name)
          ?.result,
    })),
    {
      name: cuts.length ? t("final") : gradeT("grade"),
      result: (classId: HomeCourse["classId"]) =>
        gradesByCourse.get(classId)?.final,
    },
  ];
  // Courses of several periods bring more cuts than fit: the table scrolls.
  const manyColumns = columns.length > 5;
  const latest = columns.findLastIndex((column) =>
    courses.some((course) => column.result(course.classId)),
  );

  return (
    <CourseGradebookTable
      data={courses}
      paginate={false}
      scrollLabel={t("grades")}
      caption={t("grades")}
      className={cn(
        homeTable,
        manyColumns && "[&_table]:min-w-lg @2xl:[&_table]:min-w-4xl",
      )}
      columns={[
        {
          id: "course",
          header: t("course"),
          meta: { className: homeCourseColumn },
          cell: ({ row: { original: course } }) => (
            <CourseName
              course={course}
              href={`/${orgSlug}/classes/${course.classId}?tab=gradebook`}
            />
          ),
        },
        ...columns.map(
          (column, index): ColumnDef<HomeCourse> => ({
            id: `grade:${index}`,
            header: column.name,
            meta: {
              className: cn(
                "w-12 px-0 text-center last:w-14 @2xl:w-22 @2xl:last:w-22 [thead_&]:px-0!",
                !manyColumns && "@4xl:w-28 @4xl:last:w-28",
                index === latest &&
                  "bg-primary/5 font-bold [thead_&]:bg-black/10",
              ),
            },
            cell: ({ row: { original: course } }) => {
              const result = column.result(course.classId);
              if (result)
                return format.number(result.grade, {
                  maximumFractionDigits: result.decimalPlaces,
                });
              return staff && result === null && index <= latest ? (
                <Link
                  href={`/${orgSlug}/classes/${course.classId}?tab=gradebook`}
                  aria-label={staffT("missingGradeLabel", {
                    course: course.className,
                    column: column.name,
                  })}
                  className="-my-2 grid min-h-11 place-items-center rounded-sm text-xs font-bold text-destructive underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring @2xl:text-sm"
                >
                  {staffT("missingGrade")}
                </Link>
              ) : (
                <EmptyGradeValue label={gradeT("missingGrade")} />
              );
            },
          }),
        ),
      ]}
    />
  );
}
