"use client";

import type { FunctionReturnType } from "convex/server";
import { useFormatter, useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import type { api } from "@/convex/_generated/api";
import { shortCutName } from "@/lib/grade-report";
import { dateInTimeZone } from "@/lib/time-zone";
import { cn } from "@/lib/utils";
import { homeLink, HomeSection } from "./home-section";

export type GradeReport = FunctionReturnType<
  typeof api.gradeReports.list
>[number];
export type OpenGradeReport = Pick<GradeReport, "periodId" | "groupId"> & {
  /** Administration reviews the sheet before generating it. */
  review: boolean;
};

export const findReport = (
  reports: GradeReport[],
  { periodId, groupId }: OpenGradeReport,
) =>
  reports.find((cut) => cut.periodId === periodId && cut.groupId === groupId);

const hasEnded = ({ endDate, timeZone }: GradeReport, now: number) =>
  dateInTimeZone(now, timeZone) > endDate;

/** Whether administration has something to do with this report. */
export const needsReport = (cut: GradeReport, now: number) =>
  hasEnded(cut, now) &&
  cut.grades?.missing.length === 0 &&
  (!cut.report || cut.grades.changed.length > 0);

export function useCutTitle() {
  const t = useTranslations("studentHome.reports");
  return ({ name, isFinal }: GradeReport) =>
    isFinal ? t("withFinal", { name }) : name;
}

/** Beside the grades: one report per cut. */
export function GradeReports({
  reports,
  now,
  staff = false,
  onOpen,
}: {
  reports: GradeReport[];
  now: number;
  staff?: boolean;
  onOpen: (report: OpenGradeReport) => void;
}) {
  const t = useTranslations("studentHome.reports");
  const format = useFormatter();
  const cutTitle = useCutTitle();
  const severalPeriods =
    new Set(reports.map(({ periodId }) => periodId)).size > 1;

  const detail = (cut: GradeReport) => {
    const { report, grades } = cut;
    // Neither the first report nor an update goes out with grades missing.
    const missing =
      grades &&
      grades.missing.length > 0 &&
      t("missing", {
        count: grades.missing.length,
        course: grades.missing[0].name,
        teacher: grades.missing[0].teacherName,
      });
    if (report && grades?.changed.length)
      return (
        missing ||
        t("changed", {
          count: grades.changed.length,
          course: grades.changed[0],
        })
      );
    if (report)
      return staff
        ? t("generatedOn", {
            date: format.dateTime(report.generatedAt, {
              day: "numeric",
              month: "long",
              timeZone: cut.timeZone,
            }),
          })
        : undefined;
    if (!hasEnded(cut, now))
      return t("after", {
        date: format.dateTime(new Date(cut.endDate), {
          day: "numeric",
          month: "long",
          timeZone: "UTC",
        }),
      });
    if (!grades) return t("waiting");
    if (!grades.published) return t("noGrades");
    if (missing) return missing;
    return t(cut.isFinal ? "readyWithFinal" : "ready", {
      count: grades.published,
    });
  };

  return (
    <aside>
      <HomeSection title={t("title")}>
        {reports.map((cut) => {
          const { periodId, groupId, report } = cut;
          const title = cutTitle(cut);
          const pending = staff && needsReport(cut, now);
          const text = detail(cut);
          const available = report || pending;
          return (
            <li key={`${periodId}:${groupId}`} className="flex gap-4 py-4">
              <span
                aria-hidden="true"
                className={cn(
                  "flex h-14 w-11 shrink-0 flex-col items-center justify-center gap-1.5 overflow-hidden rounded-md border-2 bg-card text-sm font-bold",
                  available
                    ? "border-primary text-primary"
                    : "border-dashed text-muted-foreground",
                )}
              >
                {shortCutName(cut.name).slice(0, 3)}
                {available && (
                  <span className="h-1.5 w-6 border-y border-primary/40" />
                )}
              </span>
              <div className="min-w-0 text-sm">
                <h3
                  className={cn(
                    "font-bold [overflow-wrap:anywhere]",
                    !available && "text-muted-foreground",
                  )}
                >
                  {title}
                  {severalPeriods && ` · ${cut.periodName}`}
                </h3>
                {text && (
                  <p className="text-muted-foreground [overflow-wrap:anywhere]">
                    {text}
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-x-4">
                  {pending && (
                    <Button
                      type="button"
                      variant="secondary"
                      aria-haspopup="dialog"
                      aria-label={t(report ? "updateLabel" : "generateLabel", {
                        name: title,
                      })}
                      className="mt-2 h-11 rounded-full px-6 font-bold"
                      onClick={() =>
                        onOpen({ periodId, groupId, review: true })
                      }
                    >
                      {t(report ? "update" : "generate")}
                    </Button>
                  )}
                  {report && (
                    <Button
                      type="button"
                      variant="link"
                      aria-haspopup="dialog"
                      aria-label={t(
                        pending ? "viewCurrentLabel" : "viewLabel",
                        {
                          name: title,
                        },
                      )}
                      className={cn(
                        homeLink,
                        "h-11 px-0",
                        pending ? "mt-2" : "-mb-2",
                      )}
                      onClick={() =>
                        onOpen({ periodId, groupId, review: false })
                      }
                    >
                      {t(pending ? "viewCurrent" : "view")}
                    </Button>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </HomeSection>
    </aside>
  );
}
