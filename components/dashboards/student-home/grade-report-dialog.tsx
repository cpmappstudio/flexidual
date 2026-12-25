"use client";

import { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useMutation, useQuery } from "convex/react";
import { Download, Printer } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import type { TaskPdfViewerHandle } from "@/components/teaching/classes/task-pdf-viewer";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useOpenerFocus } from "@/hooks/use-opener-focus";
import type { GradeReportContent } from "@/convex/model/gradeReportFields";
import { gradeReportTitle } from "@/lib/grade-report";
import { useCutTitle, type GradeReport } from "./grade-reports";

const TaskPdfViewer = dynamic(
  () => import("@/components/teaching/classes/task-pdf-viewer"),
  { ssr: false },
);

type Sheet = { url: string; blob: Blob };

/** The sheet of a report as a PDF, made in the browser. */
function useReportSheet(
  report:
    | {
        content: GradeReportContent;
        generatedAt: number;
        logoUrl: string | null;
      }
    | null
    | undefined,
) {
  const [attempt, setAttempt] = useState(0);
  const [sheet, setSheet] = useState<Sheet | "failed">();
  // Storage signs a new URL on each read: only the content makes a new sheet.
  const source = report && JSON.stringify([report.content, report.generatedAt]);
  const latest = useRef(report);
  useEffect(() => {
    latest.current = report;
  });
  useEffect(() => {
    const report = latest.current;
    if (!source || !report) return;
    let url: string | undefined;
    let cancelled = false;
    void (async () => {
      try {
        const { generateGradeReportPdf } = await import(
          "@/lib/grade-report-pdf"
        );
        const blob = await generateGradeReportPdf(
          report.content,
          report.generatedAt,
          report.logoUrl,
        );
        if (cancelled) return;
        url = URL.createObjectURL(blob);
        setSheet({ url, blob });
      } catch (error) {
        console.error("Grade report failed", error);
        if (!cancelled) setSheet("failed");
      }
    })();
    return () => {
      cancelled = true;
      setSheet(undefined);
      if (url) URL.revokeObjectURL(url);
    };
  }, [source, attempt]);
  return {
    sheet: sheet === "failed" ? undefined : sheet,
    failed: sheet === "failed",
    fail: () => setSheet("failed"),
    retry: () => setAttempt((value) => value + 1),
  };
}

export function GradeReportDialog({
  cut,
  review,
  target,
  studentName,
  onClose,
}: {
  cut: GradeReport;
  /** Administration checks the sheet with the current grades to generate it. */
  review: boolean;
  /** Whose report the staff opens; the student opens their own. */
  target?: { studentId: Id<"users">; orgSlug: string };
  studentName: string;
  onClose: () => void;
}) {
  const t = useTranslations("studentHome.reports");
  const common = useTranslations("common");
  const title = useCutTitle()(cut);
  const [openedAt] = useState(() => Date.now());
  const [done, setDone] = useState<"generated" | "updated">();
  const [saving, setSaving] = useState(false);
  const [ready, setReady] = useState<string>();
  const focusProps = useOpenerFocus();
  const heading = useRef<HTMLHeadingElement>(null);
  const viewer = useRef<TaskPdfViewerHandle>(null);
  const generate = useMutation(api.gradeReports.generate);
  const reviewing = review && !done;
  const args = target && {
    ...target,
    periodId: cut.periodId,
    groupId: cut.groupId,
  };
  const preview = useQuery(
    api.gradeReports.preview,
    reviewing && args ? args : "skip",
  );
  const saved = useQuery(
    api.gradeReports.get,
    !reviewing && cut.report ? { ...target, reportId: cut.report.id } : "skip",
  );
  const report = reviewing
    ? preview && { ...preview, generatedAt: openedAt }
    : saved;
  const { sheet, failed, fail, retry } = useReportSheet(report);
  const name = report
    ? `${gradeReportTitle(report.content).replace(" · ", " ")} - ${report.content.studentName}.pdf`
    : "";

  const save = async () => {
    if (!args) return;
    setSaving(true);
    try {
      const updated = cut.report !== null;
      await generate(args);
      setDone(updated ? "updated" : "generated");
      heading.current?.focus();
    } catch (error) {
      console.error("Grade report not saved", error);
      toast.error(t("saveError"));
    } finally {
      setSaving(false);
    }
  };
  const download = () => {
    if (!sheet) return;
    const anchor = document.createElement("a");
    anchor.href = sheet.url;
    anchor.download = name;
    anchor.click();
  };
  const print = async () => {
    try {
      await viewer.current?.print();
    } catch {
      toast.error(t("printError"));
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent
        {...focusProps}
        showCloseButton={false}
        className="flex h-[calc(100dvh-1rem)] max-w-[calc(100%-1rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-5xl"
      >
        <header className="flex flex-wrap items-center gap-x-6 gap-y-3 border-b p-4 sm:px-6">
          <div className="min-w-0 flex-1 basis-72">
            <DialogTitle
              ref={heading}
              tabIndex={-1}
              className="leading-snug font-bold outline-none"
            >
              {t(
                !reviewing
                  ? "sheetTitle"
                  : cut.report
                    ? "updateTitle"
                    : "generateTitle",
                { name: title },
              )}
            </DialogTitle>
            <DialogDescription role="status" className="text-sm">
              {reviewing
                ? t(cut.report ? "updateNotice" : "generateNotice", {
                    name: studentName,
                  })
                : done
                  ? t(done, { name: studentName })
                  : (report?.content.studentName ?? studentName)}
            </DialogDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {reviewing ? (
              <Button
                type="button"
                variant="secondary"
                className="h-11 rounded-full px-6 font-bold"
                disabled={!sheet || saving}
                onClick={() => void save()}
              >
                {saving && <Spinner aria-hidden="true" />}
                {t(cut.report ? "update" : "generate")}
              </Button>
            ) : (
              <>
                <Button
                  type="button"
                  className="h-11 rounded-full px-5 font-bold"
                  disabled={!sheet}
                  onClick={download}
                >
                  <Download aria-hidden="true" />
                  {t("download")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="h-11 rounded-full px-5 font-bold"
                  disabled={!sheet || ready !== sheet.url}
                  onClick={() => void print()}
                >
                  <Printer aria-hidden="true" />
                  {t("print")}
                </Button>
              </>
            )}
            <Button
              type="button"
              variant="ghost"
              className="h-11 rounded-full px-4 font-bold"
              disabled={saving}
              onClick={onClose}
            >
              {common(reviewing ? "cancel" : "close")}
            </Button>
          </div>
        </header>
        <div className="relative min-h-0 flex-1 bg-muted">
          {failed || report === null ? (
            <div
              role="alert"
              className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center"
            >
              <p>{t("sheetError")}</p>
              {failed && (
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11"
                  onClick={retry}
                >
                  {t("retry")}
                </Button>
              )}
            </div>
          ) : (
            <>
              {(!sheet || ready !== sheet.url) && (
                <div
                  role="status"
                  className="absolute inset-0 z-10 flex items-center justify-center gap-2 bg-background/90"
                >
                  <Spinner aria-hidden="true" />
                  {common("loading")}
                </div>
              )}
              {sheet && (
                <TaskPdfViewer
                  key={sheet.url}
                  src={sheet.url}
                  name={name}
                  viewerRef={viewer}
                  onReady={() => setReady(sheet.url)}
                  onError={fail}
                />
              )}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
