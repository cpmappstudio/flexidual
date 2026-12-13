import type { Infer } from "convex/values";
import type {
  gradebookResponseValidator,
  gradebookCellValidator,
} from "../convex/model/gradebook";
import {
  calculateGradebookTotal,
  getGradebookPublicationReadiness,
} from "./gradebook";

type Report = Infer<typeof gradebookResponseValidator>;
type Cell = Infer<typeof gradebookCellValidator>;

export function completeGradebookReport(
  report: Report,
  batches: Cell[][],
): Report {
  const cells = [...report.cells, ...batches.flat()];
  const complete = batches.length === report.cellBatches.length;
  return {
    ...report,
    cells,
    cellBatches: complete ? [] : report.cellBatches,
    rows: report.rows.map((row) => {
      const values = cells.filter((cell) => cell.studentId === row.studentId);
      return {
        ...row,
        scores: Object.fromEntries(
          values.map((cell) => [cell.activityId, cell.score]),
        ),
        total: complete
          ? calculateGradebookTotal(
              values.map((cell) => cell.contribution),
              report.weights,
              report.policy,
            )
          : {
              percentage: null,
              grade: null,
              provisional: true,
              reason: "empty",
            },
      };
    }),
  };
}

export function gradebookReadiness(report: Report) {
  return report.rows.map((row) => {
    const cells = report.cells.filter(
      (cell) => cell.studentId === row.studentId,
    );
    const result = getGradebookPublicationReadiness(
      cells.map((cell) => cell.contribution),
      report.weights,
      report.policy,
    );
    return {
      studentId: row.studentId,
      canPublish: report.cellBatches.length === 0 && result.canPublish,
      issues: cells
        .filter((cell) => cell.score.issue)
        .map((cell) => ({
          activityId: cell.activityId,
          issue: cell.score.issue,
        })),
    };
  });
}
