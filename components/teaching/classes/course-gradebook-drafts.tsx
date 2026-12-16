import { useFormatter, useTranslations } from "next-intl";
import type { Id } from "@/convex/_generated/dataModel";
import type { gradebookReadiness } from "@/lib/gradebook-report";

export function CourseGradebookDrafts({
  rows,
  students,
  activities,
}: {
  rows: ReturnType<typeof gradebookReadiness>;
  students: { _id: Id<"users">; fullName: string }[];
  activities: { id: string; title: string; maxPoints: number }[];
}) {
  const t = useTranslations();
  const format = useFormatter();
  const names = new Map(students.map((s) => [s._id, s.fullName]));
  const byId = new Map(activities.map((a) => [a.id, a]));
  const changes = rows.filter(
    (r) =>
      r.drafts.length || (r.grade !== null && r.grade !== r.publishedGrade),
  );
  if (!changes.length) return null;
  return (
    <div className="divide-y rounded-lg border bg-card text-sm [overflow-wrap:anywhere]">
      {changes.map((row) => (
        <div key={row.studentId} className="grid gap-1 p-3">
          <div className="flex flex-wrap justify-between gap-2">
            <strong>{names.get(row.studentId)}</strong>
            {row.publishedGrade !== row.grade && row.grade !== null && (
              <span className="tabular-nums">
                {row.publishedGrade !== undefined && (
                  <>
                    {t("gradebook.workflow.published")}{" "}
                    {format.number(row.publishedGrade)} →{" "}
                  </>
                )}
                {t("gradebook.teacher.draft")} {format.number(row.grade)}
              </span>
            )}
          </div>
          {row.drafts.map(({ activityId, previous: old, score }) => {
            const activity = byId.get(activityId);
            return (
              <div key={activityId} className="text-sm text-muted-foreground">
                <div className="font-semibold">
                  {activity?.title}
                  {old?.newSubmission && (
                    <> · {t("gradebook.teacher.newSubmission")}</>
                  )}
                  {score.points !== null && (
                    <>
                      {" "}
                      ·{" "}
                      {old && old.points !== score.points && (
                        <>{format.number(old.points)} → </>
                      )}
                      {format.number(score.points)} / {activity?.maxPoints}
                    </>
                  )}
                </div>
                {old?.comment !== score.comment && (
                  <>
                    <p>
                      {t("gradebook.workflow.published")} ·{" "}
                      {old?.comment || "—"}
                    </p>
                    <p>
                      {t("gradebook.teacher.draft")} · {score.comment || "—"}
                    </p>
                  </>
                )}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
