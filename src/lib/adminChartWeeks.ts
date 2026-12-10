// Weekly aggregation of daily series. Day keys are plain America/Sao_Paulo calendar days ("YYYY-MM-DD");
// weeks start on Monday and are computed on the string key (no time zone math).
import { shortDay } from "./adminDays";

const DAY_MS = 86_400_000;

/** Monday ("YYYY-MM-DD") of the week that contains `day`; the key itself when malformed. */
export function weekStartKey(day: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return day;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const back = (new Date(t).getUTCDay() + 6) % 7;
  return new Date(t - back * DAY_MS).toISOString().slice(0, 10);
}

export interface WeekBucket {
  weekStart: string;
  firstDay: string;
  lastDay: string;
  /** Days of the window that fall in this week (< 7 at the edges of the window). */
  days: number;
  /** Indices into the daily arrays. */
  from: number;
  to: number;
}

/** Groups consecutive daily keys (oldest first) into Monday-based weeks. */
export function weekBuckets(days: ReadonlyArray<string>): WeekBucket[] {
  const out: WeekBucket[] = [];
  days.forEach((day, i) => {
    const ws = weekStartKey(day);
    const last = out[out.length - 1];
    if (last && last.weekStart === ws) {
      last.lastDay = day;
      last.days += 1;
      last.to = i;
    } else {
      out.push({ weekStart: ws, firstDay: day, lastDay: day, days: 1, from: i, to: i });
    }
  });
  return out;
}

/** Sum of `values` per bucket (counts and money add up; do not use for rates). */
export function sumByBucket(values: ReadonlyArray<number>, buckets: ReadonlyArray<WeekBucket>): number[] {
  return buckets.map((b) => {
    let sum = 0;
    for (let i = b.from; i <= b.to; i++) sum += Number.isFinite(values[i]) ? values[i] : 0;
    return sum;
  });
}

/** "08/12 a 14/12", or "08/12" for a one-day bucket. */
export function weekRangeLabel(b: Pick<WeekBucket, "firstDay" | "lastDay">): string {
  return b.firstDay === b.lastDay ? shortDay(b.firstDay) : `${shortDay(b.firstDay)} a ${shortDay(b.lastDay)}`;
}
