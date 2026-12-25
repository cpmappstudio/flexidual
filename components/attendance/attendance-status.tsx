import {
  ClockFading,
  FilePenLine,
  type LucideIcon,
  UserCheck,
  UserX,
} from "lucide-react";

import { cn } from "@/lib/utils";

export type AttendanceStatus = "present" | "partial" | "absent" | "excused";

export const ATTENDANCE_STATUSES: AttendanceStatus[] = [
  "present",
  "partial",
  "absent",
  "excused",
];

export const ATTENDANCE_STATUS_APPEARANCE: Record<
  AttendanceStatus,
  {
    icon: LucideIcon;
    softClassName: string;
  }
> = {
  present: {
    icon: UserCheck,
    softClassName: "bg-success/10 text-success",
  },
  partial: {
    icon: ClockFading,
    softClassName: "bg-warning/15 text-warning-foreground",
  },
  absent: {
    icon: UserX,
    softClassName: "bg-destructive/10 text-destructive",
  },
  excused: {
    icon: FilePenLine,
    softClassName: "bg-info/10 text-gray",
  },
};

export function AttendanceStatusBadge({
  status,
  label,
  className,
}: {
  status: AttendanceStatus;
  label: string;
  className?: string;
}) {
  const appearance = ATTENDANCE_STATUS_APPEARANCE[status];
  const Icon = appearance.icon;

  return (
    <span
      className={cn(
        "inline-flex w-fit shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium",
        appearance.softClassName,
        className,
      )}
    >
      <Icon className="size-3.5" aria-hidden="true" />
      {label}
    </span>
  );
}
