"use client";

import { ChevronRight, Pin } from "lucide-react";
import Image from "next/image";
import { useFormatter, useTranslations } from "next-intl";
import { useId } from "react";
import { Avatar } from "@/components/ui/avatar";
import { BubbleContent } from "@/components/ui/bubble";
import { Link } from "@/i18n/navigation";
import { useOrgBasePath } from "@/hooks/use-org-base-path";
import { cn } from "@/lib/utils";
import { CourseActivityIcon } from "@/components/course-activity-icon";
import { getCourseActivityEventKey } from "@/lib/course-activities";
import type { ChatMessage } from "./course-chat-message";

export function CourseEventAvatar({ className }: { className?: string }) {
  return (
    <Avatar size="sm" className={cn("shrink-0 bg-transparent", className)}>
      <Image
        src="/astronaut/happy.png"
        alt=""
        width={36}
        height={36}
        sizes="36px"
        className="size-full object-contain"
      />
    </Avatar>
  );
}

export function CourseEventContent({
  message,
  preview = false,
  timeZone,
  canPin = false,
}: {
  message: ChatMessage;
  preview?: boolean;
  timeZone?: string;
  canPin?: boolean;
}) {
  const t = useTranslations("classroom.courseEvents");
  const classroomT = useTranslations("classroom");
  const format = useFormatter();
  const basePath = useOrgBasePath();
  const titleId = useId();
  const event = message.event;
  if (!event) return null;

  const interactive = !preview && event.available;
  const openLabel = t(
    event.taskKind === "quiz"
      ? "openQuiz"
      : event.taskKind === "files"
        ? "openTask"
        : "openActivity",
  );
  const content = (
    <>
      <div
        className={cn(
          "flex items-center justify-between gap-3 bg-linear-to-r from-[color-mix(in_srgb,var(--primary),black_12%)] to-[color-mix(in_srgb,var(--primary),black_4%)] px-3 py-2 text-primary-foreground",
          canPin && !preview && "pr-10",
        )}
      >
        <span className="text-xs font-bold sm:text-sm">{t("sender")}</span>
        <span className="flex shrink-0 items-center gap-2">
          {message.pinnedAt !== undefined && (
            <Pin className="size-3" aria-label={classroomT("pinnedMessage")} />
          )}
          {!preview && timeZone && (
            <time
              className="whitespace-nowrap text-xs"
              dateTime={new Date(message._creationTime).toISOString()}
              title={timeZone}
            >
              {format.dateTime(message._creationTime, {
                timeZone,
                hour: "numeric",
                minute: "2-digit",
              })}
            </time>
          )}
        </span>
      </div>
      <div className="grid min-w-0 grid-cols-[1.5rem_minmax(0,1fr)_1rem] gap-x-2.5 p-3">
        <CourseActivityIcon
          kind={event.taskKind}
          className="col-start-1 row-span-4 row-start-1"
        />
        <p className="col-start-2 mb-1 text-xs font-medium text-muted-foreground sm:text-sm">
          {t(getCourseActivityEventKey(event.taskKind, event.kind))}
        </p>
        <p
          id={titleId}
          className={cn(
            "col-start-2 text-base leading-snug font-semibold [overflow-wrap:anywhere] sm:text-lg",
            preview && "line-clamp-2",
          )}
        >
          {event.title}
        </p>
        {!preview && (
          <p className="col-start-2 mt-1.5 text-xs leading-relaxed text-muted-foreground sm:text-sm">
            {!event.available
              ? t("unavailable")
              : event.dueAt === undefined
                ? t("noDeadline")
                : t(event.taskKind === "quiz" ? "closes" : "deadline", {
                    date: format.dateTime(event.dueAt, {
                      dateStyle: "medium",
                      timeStyle: "short",
                      ...(event.timeZone ? { timeZone: event.timeZone } : {}),
                    }),
                  })}
          </p>
        )}
        {interactive && (
          <>
            <span className="col-start-2 mt-2.5 text-sm font-semibold text-primary underline-offset-4 group-hover/activity:underline group-focus-visible/activity:underline">
              {openLabel}
            </span>
            <ChevronRight
              className="col-start-3 row-span-4 row-start-1 size-4 self-center text-primary"
              aria-hidden="true"
            />
          </>
        )}
      </div>
    </>
  );

  return (
    <BubbleContent
      asChild
      className="group/activity w-full rounded-bl-sm p-0 text-left shadow-none"
    >
      {interactive ? (
        <Link
          href={`${basePath}/classes/${message.classId}?task=${encodeURIComponent(event.taskId)}`}
          aria-label={openLabel}
          aria-describedby={titleId}
        >
          {content}
        </Link>
      ) : (
        <div>{content}</div>
      )}
    </BubbleContent>
  );
}
