"use client";

import { TZDate } from "@date-fns/tz";
import { differenceInCalendarDays } from "date-fns";
import { useFormatter, useLocale, useTranslations } from "next-intl";

export const capitalize = (text: string) =>
  text.charAt(0).toLocaleUpperCase() + text.slice(1);

/** How the student home names a day: "ayer", "jueves 14", "27 de enero". */
export function useDayLabels(now: number) {
  const t = useTranslations("studentHome");
  const format = useFormatter();
  const locale = useLocale();

  const daysAway = (date: number, timeZone: string) =>
    differenceInCalendarDays(
      new TZDate(date, timeZone),
      new TZDate(now, timeZone),
    );
  const time = (date: number, timeZone: string) =>
    format.dateTime(date, { timeStyle: "short", timeZone });
  const weekday = (date: number, timeZone: string) =>
    format.dateTime(date, { weekday: "long", timeZone });
  const monthDay = (
    date: number,
    timeZone: string,
    month: "long" | "short" = "long",
  ) => format.dateTime(date, { day: "numeric", month, timeZone });
  /** "ayer", "hoy" or "mañana"; null for any other day. */
  const nearby = (date: number, timeZone: string) => {
    const days = daysAway(date, timeZone);
    return Math.abs(days) <= 1
      ? new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(
          days,
          "day",
        )
      : null;
  };
  const day = (date: number, timeZone: string) => {
    const days = daysAway(date, timeZone);
    return (
      nearby(date, timeZone) ??
      (days > 1 && days < 7
        ? t("weekdayAndDay", {
            weekday: weekday(date, timeZone),
            day: format.dateTime(date, { day: "numeric", timeZone }),
          })
        : monthDay(date, timeZone))
    );
  };
  return {
    daysAway,
    time,
    monthDay,
    nearby,
    day,
    longDate: (date: number, timeZone: string) =>
      t("longDate", {
        weekday: weekday(date, timeZone),
        date: monthDay(date, timeZone),
      }),
  };
}
