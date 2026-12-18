"use client";

import { useMemo } from "react";
import { useTranslations } from "next-intl";
import {
  RecordedClassesTable,
  useRecordingPlayer,
} from "@/components/recorded-classes-table";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";

/** The dashboard's recorded classes table, for one course. */
export function CourseRecordedClasses({ classId }: { classId: Id<"classes"> }) {
  const t = useTranslations("recordedClasses");
  const { watch, player } = useRecordingPlayer();
  const args = useMemo(() => ({ classId }), [classId]);
  return (
    // The same surface as the past classes above it.
    <Card className="min-w-0 gap-4 rounded-[2rem] border-0 py-5 shadow-md ring-1 ring-border/80">
      <CardHeader className="px-5 sm:px-6">
        <h2 className="text-xl leading-none font-bold">{t("title")}</h2>
      </CardHeader>
      <CardContent className="min-w-0 px-5 sm:px-6">
        <RecordedClassesTable
          query={api.courseRecordings.list}
          args={args}
          emptyMessage={t("courseEmpty")}
          showCourse={false}
          onWatch={watch}
        />
      </CardContent>
      {player}
    </Card>
  );
}
