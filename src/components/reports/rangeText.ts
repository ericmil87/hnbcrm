import { t } from "@lingui/core/macro";
import { formatFullDate } from "@/lib/format";
import type { DayRange } from "@/lib/reportPeriod";

export function rangeText({ from, to }: DayRange): string {
  const first = formatFullDate(from);
  const last = formatFullDate(to);
  return from === to ? first : t`${first} a ${last}`;
}
