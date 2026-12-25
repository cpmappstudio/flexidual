import type { ComponentProps, ReactNode } from "react";
import { CurriculumIcon } from "@/components/teaching/curriculums/curriculum-icon";
import { Link } from "@/i18n/navigation";

export const homeLink =
  "font-bold text-[color-mix(in_oklab,var(--primary)_85%,black)]";
export const homeRow =
  "-mx-3 rounded-xl px-3 transition-colors hover:bg-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export const homeHeader = "bg-[color-mix(in_oklab,var(--primary)_92%,black)]";
/** The table of the student's own gradebook, for the tabs that compare courses. */
export const homeTable =
  "[&_table]:table-fixed [&_table]:text-base [&_table]:tabular-nums [&_thead]:bg-[color-mix(in_oklab,var(--primary)_92%,black)] [&_thead_th]:h-11 [&_thead_th]:px-1 [&_thead_th]:py-2 [&_thead_th]:text-[0.6875rem] [&_thead_th]:font-bold [&_thead_th]:whitespace-normal [&_thead_th]:text-white @2xl:[&_thead_th]:text-sm [&_tbody_tr]:hover:bg-primary/5";
export const homeCourseColumn =
  "px-2! py-1 text-left whitespace-normal @2xl:px-4!";

/** A titled list beside the main content: a heading over a line, never a card. */
export function HomeSection({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="min-w-0">
      <h2 className="border-b pb-2 font-bold">{title}</h2>
      <ul className="divide-y">{children}</ul>
    </section>
  );
}

/** A course as the first cell of a row. */
export function CourseName({
  course,
  ...props
}: Omit<ComponentProps<typeof Link>, "children"> & {
  course: { className: string; curriculumIconKey: string };
}) {
  return (
    <Link
      {...props}
      className="flex min-h-11 items-center gap-3 rounded-sm text-sm font-bold @2xl:text-base underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <CurriculumIcon
        iconKey={course.curriculumIconKey}
        size={32}
        className="hidden size-8 @2xl:block"
      />
      <span
        title={course.className}
        className="line-clamp-3 min-w-0 break-words whitespace-normal"
      >
        {course.className}
      </span>
    </Link>
  );
}
