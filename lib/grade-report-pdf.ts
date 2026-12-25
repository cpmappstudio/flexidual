import type { GradeReportContent } from "../convex/model/gradeReportFields";
import { buildGradeReport } from "./grade-report";

async function read(url: string) {
  const response = await fetch(url);
  if (!response.ok) throw new Error("GRADE_REPORT_ASSET_UNAVAILABLE");
  return response;
}

/** Loaded only when someone opens a report: the generator is heavy. */
export async function generateGradeReportPdf(
  content: GradeReportContent,
  generatedAt: number,
  logoUrl: string | null,
) {
  const [{ default: pdfMake }, normal, bold, logo] = await Promise.all([
    import("pdfmake/build/pdfmake"),
    read("/fonts/nunito/nunito-400.ttf").then((file) => file.arrayBuffer()),
    read("/fonts/nunito/nunito-700.ttf").then((file) => file.arrayBuffer()),
    // Without its logo the school would get an incomplete sheet: better to fail.
    logoUrl
      ? read(logoUrl)
          .then((file) => file.blob())
          .then(
            (blob) =>
              new Promise<string>((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(reader.result as string);
                reader.onerror = () => reject(reader.error);
                reader.readAsDataURL(blob);
              }),
          )
      : undefined,
  ]);
  pdfMake.setFonts({ Nunito: { normal, bold } });
  return pdfMake
    .createPdf(buildGradeReport(content, generatedAt, logo))
    .getBlob();
}
