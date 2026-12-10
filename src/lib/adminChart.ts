// Pure text/label helpers of the /admin charts (summaries, day labels). Geometry lives in adminChartScale.ts.
import { shortDay } from "./adminDays";

/** Text alternative of a chart (screen readers get this instead of the picture). */
export function chartSummary(title: string, days: ReadonlyArray<{ day: string; value: number }>, fmt: (n: number) => string): string {
  if (days.length === 0) return `${title}: sem dados.`;
  const total = days.reduce((s, d) => s + d.value, 0);
  const peak = days.reduce((best, d) => (d.value > best.value ? d : best), days[0]);
  const peakText = peak.value > 0 ? ` Maior valor: ${fmt(peak.value)} em ${peak.day.slice(8, 10)}/${peak.day.slice(5, 7)}.` : " Nenhum valor no período.";
  return `${title}: ${days.length} dias, total ${fmt(total)}.${peakText}`;
}

const WEEKDAYS = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"] as const;

/** Weekday (0 = Sunday) of a plain calendar day key; `null` for a malformed key. */
export function weekdayIndex(day: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return null;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).getUTCDay();
}

/** "seg, 08/12" (day keys are plain calendar days: no time zone math). */
export function dayLabel(day: string): string {
  const wd = weekdayIndex(day);
  const short = day.length >= 10 ? `${day.slice(8, 10)}/${day.slice(5, 7)}` : day;
  return wd === null ? short : `${WEEKDAYS[wd]}, ${short}`;
}

export interface SummarySeries {
  label: string;
  values: ReadonlyArray<number>;
}

/** Text alternative of a multi-series chart: one sentence per series (total and peak day). */
export function multiSeriesSummary(title: string, days: ReadonlyArray<string>, series: ReadonlyArray<SummarySeries>, fmt: (n: number) => string): string {
  if (days.length === 0 || series.length === 0) return `${title}: sem dados.`;
  const parts = series.map((s) => {
    const total = s.values.reduce((sum, v) => sum + v, 0);
    let peakIdx = 0;
    s.values.forEach((v, i) => {
      if (v > s.values[peakIdx]) peakIdx = i;
    });
    const peak = s.values[peakIdx] > 0 ? `, maior valor ${fmt(s.values[peakIdx])} em ${shortDay(days[peakIdx] ?? "")}` : ", nenhum valor";
    return `${s.label}: total ${fmt(total)}${peak}`;
  });
  return `${title}: ${days.length} dias. ${parts.join(". ")}.`;
}
