import type { Infer } from "convex/values";
import type { academicPeriodGroupValidator } from "../convex/model/academicPeriodGroups";
import { GRADING_WEIGHT_TOTAL, percentageToWeightBps } from "./grading-weights";
import { addCivilDays, civilDayNumber, isValidCivilDate } from "./time-zone";

export const MAX_ACADEMIC_PERIOD_DAYS = 400;
export const MAX_PERIOD_GROUP_NAME_LENGTH = 100;
export type AcademicPeriodGroup = Infer<typeof academicPeriodGroupValidator>;
export type AcademicPeriodGroupInput = Omit<
  AcademicPeriodGroup,
  "weightBps"
> & { percentage: string };

export function academicPeriodDayCount(startDate: string, endDate: string) {
  if (!isValidCivilDate(startDate) || !isValidCivilDate(endDate)) return 0;
  const span = civilDayNumber(endDate) - civilDayNumber(startDate);
  return span > 0 && span <= MAX_ACADEMIC_PERIOD_DAYS ? span + 1 : 0;
}

export function isValidAcademicPeriodGroupDates(
  startDate: string,
  endDate: string,
  groups: readonly Pick<AcademicPeriodGroup, "endDate">[],
) {
  const days = academicPeriodDayCount(startDate, endDate);
  return (
    days > 0 &&
    groups.length >= 2 &&
    groups.length <= days &&
    groups[groups.length - 1].endDate === endDate &&
    groups.every(
      (group, index) =>
        isValidCivilDate(group.endDate) &&
        group.endDate <= endDate &&
        (index === 0
          ? group.endDate >= startDate
          : group.endDate > groups[index - 1].endDate),
    )
  );
}

export function isValidAcademicPeriodGroups(
  startDate: string,
  endDate: string,
  groups: readonly AcademicPeriodGroup[],
) {
  return (
    isValidAcademicPeriodGroupDates(startDate, endDate, groups) &&
    new Set(groups.map((group) => group.id)).size === groups.length &&
    groups.every(
      ({ id, name, weightBps }) =>
        /^[a-zA-Z0-9-]{1,64}$/.test(id) &&
        name.trim().length > 0 &&
        name.length <= MAX_PERIOD_GROUP_NAME_LENGTH &&
        Number.isSafeInteger(weightBps) &&
        weightBps >= 0 &&
        weightBps <= GRADING_WEIGHT_TOTAL,
    ) &&
    groups.reduce((sum, group) => sum + group.weightBps, 0) ===
      GRADING_WEIGHT_TOTAL
  );
}

export function academicPeriodGroupRanges<T extends { endDate: string }>(
  startDate: string,
  groups: readonly T[],
) {
  return groups.map((group, index) => ({
    ...group,
    startDate:
      index === 0 ? startDate : addCivilDays(groups[index - 1].endDate, 1),
  }));
}

export function academicPeriodGroupForDate(
  period: {
    startDate: string;
    endDate: string;
    groups: readonly AcademicPeriodGroup[];
  },
  day: string,
) {
  if (!isValidCivilDate(day) || day < period.startDate || day > period.endDate)
    return undefined;
  return period.groups.find((group) => group.endDate >= day)?.id;
}

export function academicPeriodGroupInputs(
  groups: readonly AcademicPeriodGroup[],
): AcademicPeriodGroupInput[] {
  return groups.map(({ weightBps, ...group }) => ({
    ...group,
    percentage: String(weightBps / 100),
  }));
}

export function parseAcademicPeriodGroupInputs(
  startDate: string,
  endDate: string,
  inputs: readonly AcademicPeriodGroupInput[],
): AcademicPeriodGroup[] | null {
  const groups = inputs.map(({ percentage, ...group }) => ({
    ...group,
    name: group.name.trim(),
    weightBps: percentageToWeightBps(percentage) ?? -1,
  }));
  return isValidAcademicPeriodGroups(startDate, endDate, groups)
    ? groups
    : null;
}

export function distributeAcademicPeriodGroups({
  startDate,
  endDate,
  count,
  previous = [],
  name,
}: {
  startDate: string;
  endDate: string;
  count: number;
  previous?: readonly AcademicPeriodGroupInput[];
  name: (number: number) => string;
}): AcademicPeriodGroupInput[] {
  const days = academicPeriodDayCount(startDate, endDate);
  if (!Number.isInteger(count) || count < 2 || count > days)
    throw new Error("INVALID_ACADEMIC_PERIOD_GROUP_COUNT");
  const weight = Math.floor(GRADING_WEIGHT_TOTAL / count);
  const remainder = GRADING_WEIGHT_TOTAL % count;
  return Array.from({ length: count }, (_, index) => ({
    id: previous[index]?.id ?? crypto.randomUUID(),
    name: previous[index]?.name ?? name(index + 1),
    endDate: addCivilDays(
      startDate,
      Math.floor((days * (index + 1)) / count) - 1,
    ),
    percentage:
      previous.length === count
        ? previous[index].percentage
        : String((weight + (index < remainder ? 1 : 0)) / 100),
  }));
}
