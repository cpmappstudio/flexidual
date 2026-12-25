import { readFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import { generateGradeReportPdf } from "@/lib/grade-report-pdf";

// Opaque: jsdom has no Worker, which a transparent one needs.
const LOGO =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQ0vIBAADaAIlFGI3CAAAAAElFTkSuQmCC";
const content = {
  schoolName: "Central School",
  campusName: "North",
  studentName: "Sofía Reyes",
  startDate: "2026-08-17",
  endDate: "2027-05-28",
  timeZone: "UTC",
  cuts: [{ id: "q1", name: "Quarter 1", weightBps: 10_000 }],
  cutIndex: 0,
  courses: [
    {
      classId: "math" as Id<"classes">,
      name: "Math 7",
      teacherName: "Ana Mejía",
      grades: [{ grade: 90, decimalPlaces: 0 }],
      final: { grade: 90, decimalPlaces: 0 },
      categories: [],
    },
  ],
};
const serve = (logoStatus: number) =>
  vi.stubGlobal("fetch", async (url: string) =>
    url.startsWith("/fonts/")
      ? new Response(readFileSync(`public${url}`))
      : new Response(Buffer.from(LOGO, "base64"), {
          status: logoStatus,
          headers: { "Content-Type": "image/png" },
        }),
  );
afterEach(() => vi.unstubAllGlobals());

test("makes the PDF with the app's own fonts and the logo", async () => {
  serve(200);
  const pdf = await generateGradeReportPdf(content, 1, "https://files/logo");
  expect(pdf.type).toBe("application/pdf");
  expect(pdf.size).toBeGreaterThan(5_000);
});

test("fails rather than print a report without the school's logo", async () => {
  serve(404);
  await expect(
    generateGradeReportPdf(content, 1, "https://files/logo"),
  ).rejects.toThrow("GRADE_REPORT_ASSET_UNAVAILABLE");
});
