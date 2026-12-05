import { LayoutList } from "lucide-react";
import Image from "next/image";
import type { Doc } from "@/convex/_generated/dataModel";
import { cn } from "@/lib/utils";

export function CourseActivityIcon({
  kind,
  className,
}: {
  kind?: Doc<"courseTasks">["kind"];
  className?: string;
}) {
  const classes = cn("size-6 shrink-0", className);
  if (!kind) return <LayoutList className={classes} aria-hidden="true" />;
  return (
    <Image
      src={kind === "quiz" ? "/quizzes-icon.svg" : "/assigments-icon.svg"}
      alt=""
      width={24}
      height={24}
      unoptimized
      aria-hidden="true"
      className={classes}
    />
  );
}
