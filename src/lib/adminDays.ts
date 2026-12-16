// Pure rules of the /admin overview series: gap filling, period totals and comparison.
// Days are America/Sao_Paulo calendar days ("YYYY-MM-DD", see convex/lib/platformStats.ts).
import { DAY_MS, spDayKey, spDayStart } from "../../convex/lib/platformStats";

export interface AdminDayRow {
  day: string;
  signups: number;
  orgsCreated: number;
  trialsStarted: number;
  subscriptionsActivated: number;
  subscriptionsCanceled: number;
  paymentsCount: number;
  paymentsCents: number;
  refundsCents: number;
  ticketsOpened: number;
  /** First channel connected that day ("canais novos"). */
  channelsConnected: number;
  /** Organizations activated (first channel connected) that day. */
  orgsActivated: number;
  /** Organizations that paid for the first time ever that day ("novos pagantes"). */
  firstPayments: number;
  /** Organizations whose AI attended a real customer for the first time ever that day. */
  orgsFirstAiAttendance: number;
  /** Distinct users seen that day; `null` = not measured (before the presence rollup existed). */
  activeUsers: number | null;
  /** Distinct organizations with someone seen that day; `null` = not measured. */
  activeOrgs: number | null;
}

/** Summable metrics (the two "active" columns are measurements, never summed). */
export type AdminMetricKey = Exclude<keyof AdminDayRow, "day" | "activeUsers" | "activeOrgs">;

export const ADMIN_PERIODS = [7, 30, 90] as const;
export type AdminPeriod = (typeof ADMIN_PERIODS)[number];
export const DEFAULT_ADMIN_PERIOD: AdminPeriod = 30;

/** Backend limit of `platformAdmin.overview` (`OVERVIEW_DAYS_MAX`). */
export const OVERVIEW_QUERY_MAX_DAYS = 120;

export interface AdminMetricDef {
  key: AdminMetricKey;
  label: string;
  kind: "count" | "money";
  /** Which direction is good news (cancellations and refunds going up is bad). */
  good: "up" | "down" | "neutral";
}

/** Series shown on the overview, in display order. */
export const ADMIN_METRICS: ReadonlyArray<AdminMetricDef> = [
  { key: "signups", label: "Cadastros", kind: "count", good: "up" },
  { key: "orgsCreated", label: "Empresas criadas", kind: "count", good: "up" },
  { key: "trialsStarted", label: "Testes iniciados", kind: "count", good: "up" },
  { key: "subscriptionsActivated", label: "Assinaturas ativadas", kind: "count", good: "up" },
  { key: "subscriptionsCanceled", label: "Cancelamentos", kind: "count", good: "down" },
  { key: "paymentsCount", label: "Pagamentos", kind: "count", good: "up" },
  { key: "paymentsCents", label: "Pagamentos (R$)", kind: "money", good: "up" },
  { key: "refundsCents", label: "Reembolsos (R$)", kind: "money", good: "down" },
  { key: "ticketsOpened", label: "Chamados abertos", kind: "count", good: "neutral" },
  { key: "channelsConnected", label: "Canais conectados", kind: "count", good: "up" },
  { key: "orgsActivated", label: "Empresas ativadas", kind: "count", good: "up" },
  { key: "orgsFirstAiAttendance", label: "1º atendimento da IA", kind: "count", good: "up" },
  { key: "firstPayments", label: "Novos pagantes", kind: "count", good: "up" },
];

const METRIC_KEYS: AdminMetricKey[] = [
  "signups",
  "orgsCreated",
  "trialsStarted",
  "subscriptionsActivated",
  "subscriptionsCanceled",
  "paymentsCount",
  "paymentsCents",
  "refundsCents",
  "ticketsOpened",
  "channelsConnected",
  "orgsActivated",
  "orgsFirstAiAttendance",
  "firstPayments",
];

/** Number of days the overview query asks for: the period plus the previous equal one, capped by the backend. */
export function overviewQueryDays(period: number): number {
  return Math.min(OVERVIEW_QUERY_MAX_DAYS, period * 2);
}

/** Calendar day (São Paulo) of `now`. */
export function todayKey(now: number): string {
  return spDayKey(now);
}

/**
 * `now` for the `kpis` query: the start of the São Paulo day of `now`. The backend only reads the day of `now`, so
 * the arg is stable all day (no re-subscription and no "loading" flicker every minute).
 */
export function kpiQueryNow(now: number): number {
  return spDayStart(spDayKey(now)) ?? now;
}

/** `count` consecutive day keys ending at `endDay` (inclusive), oldest first. Invalid `endDay` = []. */
export function dayKeysEnding(endDay: string, count: number): string[] {
  const start = spDayStart(endDay);
  if (start === null || count <= 0) return [];
  const keys: string[] = [];
  for (let i = count - 1; i >= 0; i--) keys.push(spDayKey(start - i * DAY_MS));
  return keys;
}

export function emptyDay(day: string): AdminDayRow {
  return {
    day,
    signups: 0,
    orgsCreated: 0,
    trialsStarted: 0,
    subscriptionsActivated: 0,
    subscriptionsCanceled: 0,
    paymentsCount: 0,
    paymentsCents: 0,
    refundsCents: 0,
    ticketsOpened: 0,
    channelsConnected: 0,
    orgsActivated: 0,
    firstPayments: 0,
    orgsFirstAiAttendance: 0,
    activeUsers: null,
    activeOrgs: null,
  };
}

/**
 * One row per calendar day for the `count` days ending at `endDay`, oldest first. Days the backend
 * did not return become zeros; rows outside the window are dropped.
 */
export function fillDays(rows: ReadonlyArray<AdminDayRow>, endDay: string, count: number): AdminDayRow[] {
  const byDay = new Map(rows.map((r) => [r.day, r]));
  return dayKeysEnding(endDay, count).map((day) => byDay.get(day) ?? emptyDay(day));
}

export type AdminTotals = Record<AdminMetricKey, number>;

export function sumDays(rows: ReadonlyArray<AdminDayRow>): AdminTotals {
  const totals = Object.fromEntries(METRIC_KEYS.map((k) => [k, 0])) as AdminTotals;
  for (const row of rows) for (const k of METRIC_KEYS) totals[k] += row[k];
  return totals;
}

/** Percent change; `null` when the previous value is 0 (nothing to compare against). */
export function deltaPct(current: number, previous: number): number | null {
  if (previous === 0) return null;
  return Math.round(((current - previous) / previous) * 100);
}

export interface PeriodView {
  /** Filled rows of the selected period, oldest first. */
  current: AdminDayRow[];
  totals: AdminTotals;
  /** Totals of the previous equal period, or `null` when the data does not demonstrably cover it. */
  previous: AdminTotals | null;
}

/**
 * Splits the raw backend rows into the selected period and the previous equal one.
 * The previous period only counts as covered when the oldest returned row is not newer than its
 * first day: missing days are zeros only if history demonstrably reaches that far back (a young
 * platform, or a 90-day window capped at 120 days, would otherwise compare against fake zeros).
 */
export function buildPeriodView(rows: ReadonlyArray<AdminDayRow>, period: number, endDay: string): PeriodView {
  const current = fillDays(rows, endDay, period);
  const totals = sumDays(current);
  const prevKeys = dayKeysEnding(endDay, period * 2).slice(0, period);
  const oldest = rows.reduce<string | null>((min, r) => (min === null || r.day < min ? r.day : min), null);
  const covered = prevKeys.length > 0 && oldest !== null && oldest <= prevKeys[0];
  if (!covered) return { current, totals, previous: null };
  const prevSet = new Set(prevKeys);
  const previous = sumDays(fillDays(rows.filter((r) => prevSet.has(r.day)), prevKeys[prevKeys.length - 1], period));
  return { current, totals, previous };
}

/** "12/03" for the chart readout/table (day keys are plain calendar days, no time zone math). */
export function shortDay(day: string): string {
  const [, m, d] = day.split("-");
  return m && d ? `${d}/${m}` : day;
}

export interface MetricComparison {
  text: string;
  tone: "good" | "bad" | "neutral";
}

/** "+12% vs. período anterior" for one metric; `null` when there is no covered previous period. */
export function metricComparison(def: Pick<AdminMetricDef, "key" | "good">, totals: AdminTotals, previous: AdminTotals | null): MetricComparison | null {
  if (!previous) return null;
  const cur = totals[def.key];
  const prev = previous[def.key];
  if (cur === prev) return { text: "igual ao período anterior", tone: "neutral" };
  if (prev === 0) return { text: "sem registros no período anterior", tone: "neutral" };
  const pct = deltaPct(cur, prev);
  if (pct === null) return null;
  if (def.good === "neutral") return { text: `${pct > 0 ? "+" : ""}${pct}% vs. período anterior`, tone: "neutral" };
  const up = cur > prev;
  const good = (def.good === "up") === up;
  return { text: `${pct > 0 ? "+" : ""}${pct}% vs. período anterior`, tone: good ? "good" : "bad" };
}

/** First day with a real measurement of active users/orgs ("medindo desde"), or `null` when none. */
export function firstMeasuredDay(rows: ReadonlyArray<AdminDayRow>): string | null {
  let first: string | null = null;
  for (const r of rows) {
    if ((r.activeUsers !== null || r.activeOrgs !== null) && (first === null || r.day < first)) first = r.day;
  }
  return first;
}
