import type { ComponentProps } from "react";

export const COURSE_TAB_CONTENT_CLASS_NAME = "min-w-0 space-y-5";

export function CourseTabHeader({
  title,
  headingId,
  children,
  ...props
}: Omit<ComponentProps<"div">, "title" | "className"> & {
  title: string;
  headingId?: string;
}) {
  return (
    <div
      {...props}
      className="flex flex-col gap-3 sm:min-h-11 sm:flex-row sm:items-center sm:justify-between"
    >
      <h2 id={headingId} className="text-lg font-semibold">
        {title}
      </h2>
      {children}
    </div>
  );
}
