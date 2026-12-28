/** Horas da semana a partir dos contadores por dia e hora locais (`regroupHoursToLocal`). Puro. */

/** Semana começando na segunda; o número é o de `getUTCDay` (0 = domingo). */
export const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;

type HoursByDay = Readonly<Record<string, readonly number[]>>;

const weekdayOf = (day: string) => new Date(`${day}T12:00:00.000Z`).getUTCDay();

/** 7 × 24, pelo dia da semana. */
export function weekHours(byDay: HoursByDay): number[][] {
  const week = Array.from({ length: 7 }, () => new Array<number>(24).fill(0));
  for (const [day, hours] of Object.entries(byDay)) {
    const row = week[weekdayOf(day)];
    hours.forEach((n, hour) => (row[hour] += n));
  }
  return week;
}

export interface PeakCell {
  weekday: number;
  hour: number;
  count: number;
}

export function peakCell(week: readonly (readonly number[])[]): PeakCell | null {
  let peak: PeakCell | null = null;
  for (const weekday of WEEK_ORDER) {
    week[weekday].forEach((count, hour) => {
      if (count > (peak?.count ?? 0)) peak = { weekday, hour, count };
    });
  }
  return peak;
}

/** 0 (nada) a 4 (perto do pico). */
export function heatLevel(count: number, max: number): 0 | 1 | 2 | 3 | 4 {
  if (count <= 0 || max <= 0) return 0;
  return Math.min(4, Math.ceil((count / max) * 4)) as 1 | 2 | 3 | 4;
}

export interface BusinessHours {
  weekdays: readonly number[];
  startHour: number;
  endHour: number;
}

export function offHoursCount(byDay: HoursByDay, business: BusinessHours): { off: number; total: number } {
  let off = 0;
  let total = 0;
  for (const [day, hours] of Object.entries(byDay)) {
    const works = business.weekdays.includes(weekdayOf(day));
    hours.forEach((n, hour) => {
      total += n;
      if (!works || hour < business.startHour || hour >= business.endHour) off += n;
    });
  }
  return { off, total };
}
