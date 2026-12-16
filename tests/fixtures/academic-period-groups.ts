import type { Id } from "@/convex/_generated/dataModel";
import type { CoursePeriodGroups } from "@/convex/model/academicPeriodGroups";

export const PERIOD_GROUP_NOW = Date.UTC(2027, 0, 2, 12);

export function coursePeriodGroups(): CoursePeriodGroups {
  return {
    periodId: "period" as Id<"academicPeriods">,
    startDate: "2027-01-01",
    endDate: "2027-01-10",
    version: 0,
    timeZone: "UTC",
    groups: [
      {
        id: "first",
        name: "First term",
        endDate: "2027-01-05",
        weightBps: 5000,
      },
      {
        id: "second",
        name: "Second term",
        endDate: "2027-01-10",
        weightBps: 5000,
      },
    ],
  };
}
