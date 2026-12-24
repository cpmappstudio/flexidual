"use client";

import { useRef, useState } from "react";
import Image from "next/image";
import { useQuery } from "convex/react";
import { useFormatter, useTranslations } from "next-intl";
import { AbekaCourseReport } from "@/components/abeka/abeka-course-report";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { RadialChart } from "@/components/ui/radial-chart";
import { Spinner } from "@/components/ui/spinner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";

const ABEKA_COLOR = "#86338a";

/** A course's Abeka progress ring; it opens the course's Abeka report. */
export function AbekaProgressButton({
  classId,
  timeZone,
  progress,
  studentId,
  orgSlug,
}: {
  classId: Id<"classes">;
  timeZone: string;
  progress: {
    completed: number;
    total: number;
    percentage: number;
    syncedAt: number;
  };
  studentId?: string;
  orgSlug: string;
}) {
  const t = useTranslations();
  const formatter = useFormatter();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLElement | null>(null);
  const report = useQuery(
    api.student.getAbekaCourseReport,
    open ? { classId, ...(studentId ? { studentId, orgSlug } : {}) } : "skip",
  );
  return (
    <>
      <RadialChart
        value={progress.percentage}
        label="Abeka"
        onClick={(event) => {
          trigger.current = event.currentTarget;
          setOpen(true);
        }}
        ariaLabel={`${t("settings.integrations.report")} · ${t(
          "student.abekaProgress",
          progress,
        )}`}
        fill={ABEKA_COLOR}
        config={{ progress: { label: "Abeka", color: ABEKA_COLOR } }}
        className="size-11 shrink-0"
        tooltip={
          <div className="grid gap-1.5">
            <span className="font-medium">
              Abeka ·{" "}
              {formatter.number(progress.percentage / 100, {
                style: "percent",
                maximumFractionDigits: 2,
              })}
            </span>
            <span className="text-muted-foreground">
              {t("student.abekaLastSync", {
                date: formatter.dateTime(progress.syncedAt, {
                  dateStyle: "medium",
                  timeStyle: "short",
                  timeZone,
                }),
              })}
            </span>
          </div>
        }
        center={
          <Image
            src="/providers/abeka-logo.svg"
            alt=""
            width={24}
            height={16}
            className="h-4 w-6 object-contain"
          />
        }
      />
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          className="sm:max-w-2xl"
          aria-describedby={undefined}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            trigger.current?.focus();
          }}
        >
          <DialogTitle className="sr-only">
            Abeka · {report?.subjectName ?? t("settings.integrations.report")}
          </DialogTitle>
          {report === undefined ? (
            <Spinner aria-label={t("settings.integrations.loading")} />
          ) : report ? (
            <AbekaCourseReport
              report={report}
              collapsible={false}
              timeZone={timeZone}
            />
          ) : (
            <p className="text-sm text-muted-foreground">
              {t("settings.integrations.noReports")}
            </p>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
