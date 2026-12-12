"use client";

import { useState } from "react";
import { useQuery } from "convex/react";
import { useFormatter, useTranslations } from "next-intl";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  COURSE_TAB_CONTENT_CLASS_NAME,
  CourseTabHeader,
} from "./course-tab-header";

export function CourseStudentGradebook({
  classId,
  initialGroupId,
}: {
  classId: Id<"classes">;
  initialGroupId?: string;
}) {
  const t = useTranslations();
  const format = useFormatter();
  const [groupId, setGroupId] = useState<string | null | undefined>(
    initialGroupId,
  );
  const data = useQuery(api.courseGradebookPublications.getMyGrades, {
    classId,
    groupId,
  });
  const publication = data?.publication;
  return (
    <section
      aria-labelledby="course-gradebook-title"
      className={COURSE_TAB_CONTENT_CLASS_NAME}
    >
      <CourseTabHeader
        headingId="course-gradebook-title"
        title={t("gradebook.student.title")}
      >
        {data && data.groups.length > 0 && (
          <Select value={data.groupId ?? ""} onValueChange={setGroupId}>
            <SelectTrigger
              aria-label={t("gradebook.manual.group")}
              className="w-56"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {data.groups.map((group) => (
                <SelectItem key={group.id} value={group.id}>
                  {group.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </CourseTabHeader>
      {data?.final && (
        <div className="rounded-lg border p-4">
          <h3 className="text-lg font-semibold">
            {t("gradebook.student.final")}:{" "}
            {format.number(data.final.total.grade)} /{" "}
            {format.number(data.final.scaleMax)}
          </h3>
          <p className="text-sm text-muted-foreground">
            {t("gradebook.publication.publishedAt", {
              date: format.dateTime(data.final.publishedAt, {
                dateStyle: "medium",
              }),
            })}
          </p>
        </div>
      )}
      {!data ? (
        <Skeleton
          role="status"
          aria-label={t("common.loading")}
          className="h-40 w-full"
        />
      ) : !publication ? (
        <p>{t("gradebook.student.notPublished")}</p>
      ) : (
        <>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-lg font-semibold">
              {t("gradebook.groupTotal", {
                group:
                  publication.context.groupName ??
                  publication.context.periodName ??
                  t("gradebook.wholePeriod"),
              })}
              : {format.number(publication.total.grade!)} /{" "}
              {format.number(publication.context.policy.scaleMax)}
            </h3>
            <p className="text-sm text-muted-foreground">
              {t("gradebook.publication.publishedAt", {
                date: format.dateTime(publication.publishedAt, {
                  dateStyle: "medium",
                }),
              })}
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b">
                  <th className="p-3 text-left">
                    {t("gradebook.manual.name")}
                  </th>
                  <th className="p-3 text-right">
                    {t("gradebook.student.grade")}
                  </th>
                  <th className="p-3 text-left">{t("gradebook.comment")}</th>
                </tr>
              </thead>
              <tbody>
                {publication.activities.map((activity) => {
                  const cell = publication.cells.find(
                    (cell) => cell.activityId === activity.id,
                  );
                  return (
                    <tr key={activity.id} className="border-b">
                      <td className="p-3">{activity.title}</td>
                      <td className="p-3 text-right tabular-nums">
                        {cell?.points == null
                          ? "—"
                          : format.number(cell.points)}{" "}
                        / {format.number(activity.grading.maxPoints)}
                      </td>
                      <td className="p-3 whitespace-pre-wrap">
                        {cell?.comment || "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
