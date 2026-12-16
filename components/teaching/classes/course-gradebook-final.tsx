"use client";

import { usePaginatedQuery, useQuery } from "convex/react";
import { useFormatter, useTranslations } from "next-intl";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import {
  COURSE_TAB_CONTENT_CLASS_NAME,
  CourseTabHeader,
} from "./course-tab-header";

export function CourseGradebookFinal({
  classId,
  onClose,
}: {
  classId: Id<"classes">;
  onClose: () => void;
}) {
  const t = useTranslations();
  const format = useFormatter();
  const data = useQuery(api.courseGradebookFinals.getState, { classId });
  const { results, status, loadMore } = usePaginatedQuery(
    api.courseGradebookFinals.getResults,
    data?.published ? { finalId: data.published.id } : "skip",
    { initialNumItems: 25 },
  );
  return (
    <section
      className={COURSE_TAB_CONTENT_CLASS_NAME}
      aria-labelledby="course-final-title"
    >
      <CourseTabHeader
        headingId="course-final-title"
        title={t("gradebook.workflow.courseFinal")}
      >
        <Button type="button" variant="outline" onClick={onClose}>
          {t("gradebook.workflow.backToGrades")}
        </Button>
      </CourseTabHeader>
      {!data ? (
        <p role="status">{t("common.loading")}</p>
      ) : (
        <>
          {!data.published?.wholePeriod &&
            data.latest?.status !== "published" && (
              <p role="status">
                {t(`gradebook.finalStatus.${data.latest?.status ?? "blocked"}`)}
              </p>
            )}
          {data.published && (
            <>
              <p className="text-sm text-muted-foreground">
                {t("gradebook.publication.publishedAt", {
                  date: format.dateTime(data.published.publishedAt!, {
                    dateStyle: "medium",
                    timeStyle: "short",
                  }),
                })}
              </p>
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b">
                    <th className="p-2 text-left">{t("navigation.student")}</th>
                    <th className="p-2 text-right">
                      {t("gradebook.scaleGrade", {
                        max: data.published.scaleMax,
                      })}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {results.map((row) => (
                    <tr key={row.studentId} className="border-b">
                      <td className="p-2">{row.studentName}</td>
                      <td className="p-2 text-right tabular-nums">
                        {row.total ? format.number(row.total.grade) : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {status === "CanLoadMore" && (
                <Button variant="outline" onClick={() => loadMore(25)}>
                  {t("gradebook.publication.loadMore")}
                </Button>
              )}
              {(status === "LoadingFirstPage" || status === "LoadingMore") && (
                <p role="status">{t("common.loading")}</p>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
