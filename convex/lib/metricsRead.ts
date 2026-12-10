/**
 * Painel v2: leitura PURA de `metricsDaily`. As linhas guardam 24 casas por hora UTC; aqui elas
 * são reagrupadas no dia e na hora LOCAIS da conta. Sem import de servidor: o front usa direto.
 *
 * Exato para fusos de hora cheia (todos os do Brasil). Em fuso de meia hora a casa UTC cai na
 * hora local em que ela COMEÇA. Horário de verão: o deslocamento é o do instante de cada casa.
 */

export type MetricRowLike = { day: string; hours: readonly number[] };

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let fmt = formatters.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
    });
    formatters.set(timeZone, fmt);
  }
  return fmt;
}

/** Fuso inválido ou ausente cai em UTC (nunca lança na tela). */
export function safeMetricsTimezone(timeZone: string | null | undefined): string {
  if (!timeZone) return "UTC";
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone });
    return timeZone;
  } catch {
    return "UTC";
  }
}

/** Dia (`AAAA-MM-DD`) e hora (0–23) locais de um instante. */
export function localDayHour(at: number, timeZone: string): { day: string; hour: number } {
  if (timeZone === "UTC") {
    const iso = new Date(at).toISOString();
    return { day: iso.slice(0, 10), hour: Number(iso.slice(11, 13)) };
  }
  const parts = formatterFor(timeZone).formatToParts(new Date(at));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return { day: `${get("year")}-${get("month")}-${get("day")}`, hour: Number(get("hour")) % 24 };
}

function utcStart(day: string): number {
  return Date.parse(`${day}T00:00:00.000Z`);
}
function isoDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Soma as linhas (de UMA métrica/dimensão, ou já filtradas por quem chama) por dia e hora locais.
 * Devolve `{ "AAAA-MM-DD": [24 números] }` só com os dias que receberam algum valor.
 */
export function regroupHoursToLocal(rows: readonly MetricRowLike[], timeZone: string): Record<string, number[]> {
  const tz = safeMetricsTimezone(timeZone);
  const out: Record<string, number[]> = {};
  for (const row of rows) {
    const start = utcStart(row.day);
    if (Number.isNaN(start)) continue;
    for (let h = 0; h < 24; h++) {
      const value = row.hours[h] ?? 0;
      if (value === 0) continue;
      const local = localDayHour(start + h * HOUR_MS, tz);
      (out[local.day] ??= new Array<number>(24).fill(0))[local.hour] += value;
    }
  }
  return out;
}

/** Total por dia local. */
export function totalsByLocalDay(rows: readonly MetricRowLike[], timeZone: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [day, hours] of Object.entries(regroupHoursToLocal(rows, timeZone))) {
    out[day] = hours.reduce((sum, n) => sum + n, 0);
  }
  return out;
}

/**
 * Dias UTC que precisam ser lidos para cobrir os dias LOCAIS de `fromLocalDay` a `toLocalDay`
 * (inclusive). Um dia local toca no máximo 2 dias UTC; para "hoje" isso dá os 2 dias de `getToday`.
 */
export function utcDaysForLocalRange(fromLocalDay: string, toLocalDay: string, timeZone: string): string[] {
  const tz = safeMetricsTimezone(timeZone);
  const first = utcStart(fromLocalDay) - DAY_MS;
  const last = utcStart(toLocalDay) + DAY_MS;
  if (Number.isNaN(first) || Number.isNaN(last) || last < first) return [];
  const out: string[] = [];
  for (let ms = first; ms <= last; ms += DAY_MS) {
    const day = isoDay(ms);
    // O dia UTC entra se alguma das suas horas cai num dia local da faixa.
    const a = localDayHour(ms, tz).day;
    const b = localDayHour(ms + DAY_MS - 1, tz).day;
    if (b >= fromLocalDay && a <= toLocalDay) out.push(day);
  }
  return out;
}

/** Soma as dimensões de uma lista de linhas (mesma métrica) num só vetor de linhas por dia. */
export function mergeDims<T extends MetricRowLike>(rows: readonly T[]): MetricRowLike[] {
  const byDay = new Map<string, number[]>();
  for (const row of rows) {
    let hours = byDay.get(row.day);
    if (!hours) {
      hours = new Array<number>(24).fill(0);
      byDay.set(row.day, hours);
    }
    for (let h = 0; h < 24; h++) hours[h] += row.hours[h] ?? 0;
  }
  return [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, hours]) => ({ day, hours }));
}
