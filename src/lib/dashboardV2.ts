import { mergeDims, localDayHour, regroupHoursToLocal } from "../../convex/lib/metricsRead";
import { LEAD_DIM_IMPORT, REPLY_TIME_BUCKETS } from "../../convex/lib/metricsCatalog";
import { addLocalDays } from "../../convex/lib/schedTime";
import { isWidgetId, WIDGET_CATALOG } from "../../convex/lib/widgetCatalog";
import { periodDays, presetRange, type DayRange } from "./reportPeriod";
import { enumParam, type ParamCodec } from "./searchParamState";
import { choiceParams, parseChoice, RANGE_PARAMS, type PeriodChoice } from "./teamPeriodView";

/** Regras puras do Painel em três camadas (docs/architecture/dashboard.md, "Painel em três camadas"). */

// ── Camadas ─────────────────────────────────────────────────────────────────

export const DASHBOARD_LAYERS = ["needs", "today", "trends"] as const;
export type DashboardLayer = (typeof DASHBOARD_LAYERS)[number];

/** `?camada=` (só o celular tem abas); a primeira não aparece na URL. */
export const LAYER_PARAM = enumParam<DashboardLayer>(DASHBOARD_LAYERS, "needs");

const NEEDS: ReadonlySet<string> = new Set(["day_summary", "needs_you", "my_day_summary", "my_waiting", "my_also_pending", "tasks_mine"]);
/** O dia de hoje e as fotos de agora: nada aqui obedece ao período. */
const TODAY: ReadonlySet<string> = new Set([
  "today_so_far",
  "agenda_today",
  "agenda_upcoming",
  "catalog_sales",
  "recent_activity",
  "team_now",
  "my_leads_by_stage",
  "waiting_by_member",
  "funnel_now",
  "open_conversations",
  "tasks_team",
]);

/** Cartão que não está nas duas primeiras camadas é de período. */
export function layerOf(widgetId: string): DashboardLayer {
  if (NEEDS.has(widgetId)) return "needs";
  return TODAY.has(widgetId) ? "today" : "trends";
}

export interface LayoutItemLike {
  widgetId: string;
}

/** Também estão em Relatórios, mas leem `convex/team.ts` (a foto e o período da equipe) ou `taskReports.getPeriod`, livres em qualquer plano. */
const FREE_IN_PANEL: ReadonlySet<string> = new Set(["team_response_time", "team_received_closed", "tasks_period", "funnel_now"]);

/** Cartões que leem as consultas de Relatórios: no Painel, só com o módulo ligado. */
export function needsReportsModule(widgetId: string): boolean {
  if (!isWidgetId(widgetId) || FREE_IN_PANEL.has(widgetId)) return false;
  return WIDGET_CATALOG[widgetId].surfaces.includes("relatorios");
}

export interface LayerRun<T> {
  period: boolean;
  items: T[];
}

/** Trechos seguidos de "agora" e de "período": a ordem do layout não muda e o seletor fica junto do que ele muda. */
export function layerRuns<T extends LayoutItemLike>(items: readonly T[]): LayerRun<T>[] {
  const runs: LayerRun<T>[] = [];
  for (const item of items) {
    const period = layerOf(item.widgetId) === "trends";
    const last = runs[runs.length - 1];
    if (last && last.period === period) last.items.push(item);
    else runs.push({ period, items: [item] });
  }
  return runs;
}

// ── Período ─────────────────────────────────────────────────────────────────

/** Os atalhos que a ficha e a tabela da equipe também têm. */
const SHARED_PERIODS = ["7", "30", "month"] as const;
/**
 * Em "Hoje" quase ninguém chega a 5 respostas e a mediana da equipe exige 7 dias: os cartões mostram o que há e
 * dizem quando falta base. Por isso não é o padrão.
 */
export const DASHBOARD_PERIODS = ["today", ...SHARED_PERIODS] as const;
export type DashboardPeriod = (typeof DASHBOARD_PERIODS)[number];
const TODAY_VALUE = "hoje";
const DEFAULT_KEY: DashboardPeriod = "30";
/** `?periodo=`, com os mesmos valores da ficha, da tabela da equipe e de Relatórios. */
export const PERIOD_PARAM: ParamCodec<DashboardPeriod> = {
  parse: (raw) => {
    if (raw === TODAY_VALUE) return "today";
    const { preset } = parseChoice(new URLSearchParams({ [RANGE_PARAMS.preset]: raw ?? "" }));
    return preset === "custom" ? DEFAULT_KEY : preset;
  },
  serialize: (preset) => {
    if (preset === "today") return TODAY_VALUE;
    return preset === DEFAULT_KEY ? null : choiceParams({ preset })[RANGE_PARAMS.preset];
  },
};

/** Sem o módulo Relatórios a ficha só lê 7 ou 30 dias (`isFreeWindow` no servidor), inclusive para a gestão: "Hoje" e "Este mês" abririam outra janela. */
export const periodChoices = (reportsOn: boolean): readonly DashboardPeriod[] => (reportsOn ? DASHBOARD_PERIODS : ["7", "30"]);

/** Hoje, os últimos 7 ou 30 dias, ou o mês corrente, hoje incluído, no fuso da conta. */
export const periodRange = (preset: DashboardPeriod, now: number, timeZone: string): DayRange => presetRange(preset, localDayHour(now, timeZone).day);

/**
 * A escolha por trás de um período, para abrir a ficha na mesma janela. Atalho anda com o dia: só serve quando o
 * período termina em `today`; qualquer outro vai com as datas.
 */
export function periodChoiceOf({ from, to }: DayRange, today: string): PeriodChoice {
  const preset = to === today ? SHARED_PERIODS.find((key) => presetRange(key, today).from === from) : undefined;
  return preset ? { preset } : { preset: "custom", fromDay: from, toDay: to };
}

/** O atalho que dá nome ao período: o escolhido; sem ele, o que as datas sugerem. */
export function periodNamed({ from, to, preset }: DayRange & { preset?: DashboardPeriod }): DashboardPeriod {
  if (preset) return preset;
  if (from === `${to.slice(0, 7)}-01`) return "month";
  const days = periodDays({ from, to });
  return days === 1 ? "today" : days === 7 ? "7" : "30";
}

// ── Números ─────────────────────────────────────────────────────────────────

/**
 * As 7 faixas do tempo de resposta em 4, para caberem numa barra por pessoa: até 5 min, 5 a 15 min,
 * 15 min a 1 h, mais de 1 h. As da régua (30 min, 2 h) cairiam no meio das que o servidor guarda.
 */
export function fourBands(buckets: readonly number[]): [number, number, number, number] {
  const at = (i: number) => buckets[i] ?? 0;
  return [at(0) + at(1), at(2), at(3), at(4) + at(5) + at(6)];
}

/** Posição da faixa na ordem do mais rápido para o mais lento; sem faixa = -1. */
export function bucketOrder(key: string | null): number {
  return REPLY_TIME_BUCKETS.findIndex((b) => b.key === key);
}

// ── Hoje ────────────────────────────────────────────────────────────────────

export interface MetricRow {
  day: string;
  metric: string;
  dim: string;
  hours: readonly number[];
}

const DAY_HOURS = 24;
const NORMAL_WEEKS = 4;
const MIN_NORMAL_DAYS = 2;

const metricHours = (rows: readonly MetricRow[], metric: string, day: string, timeZone: string): number[] =>
  regroupHoursToLocal(mergeDims(rows.filter((r) => r.metric === metric && r.dim !== LEAD_DIM_IMPORT)), timeZone)[day] ??
  new Array<number>(DAY_HOURS).fill(0);
const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);

export interface TodayNumbers {
  conversations: number;
  leads: number;
  /** Conversas do dia em que a IA respondeu. */
  aiConversations: number;
  closed: number;
  /** Conversas por hora local. */
  hours: number[];
}

export function todayNumbers(rows: readonly MetricRow[], day: string, timeZone: string): TodayNumbers {
  const hours = metricHours(rows, "conv_active", day, timeZone);
  const total = (metric: string) => sum(metricHours(rows, metric, day, timeZone));
  return { conversations: sum(hours), leads: total("leads_created"), aiConversations: total("conv_ai"), closed: total("leads_won"), hours };
}

/** Os dias a ler para "um dia normal": do mesmo dia da semana de 4 semanas atrás até o de 1 semana atrás. */
export function normalDayRange(today: string): { from: string; to: string } {
  return { from: addLocalDays(today, -7 * NORMAL_WEEKS), to: addLocalDays(today, -7) };
}

export interface NormalDay {
  /** Quantos dias iguais entraram (2 a 4). */
  days: number;
  /** Conversas esperadas até este minuto (a mediana dos dias). */
  expected: number;
  /** Acumulado por fim de hora: o menor e o maior dos dias. */
  low: number[];
  high: number[];
}

export const cumulative = (hours: readonly number[]): number[] => {
  let total = 0;
  return hours.map((n) => (total += n));
};

/** `null` = menos de 2 dias iguais medidos. O primeiro dia com dado pode ter começado no meio: não entra. */
export function normalDay(
  rows: readonly MetricRow[],
  { today, hour, minute, timeZone }: { today: string; hour: number; minute: number; timeZone: string },
): NormalDay | null {
  const byDay = regroupHoursToLocal(mergeDims(rows.filter((r) => r.metric === "conv_active")), timeZone);
  const first = Object.keys(byDay).sort()[0];
  if (first === undefined) return null;
  const windowStart = normalDayRange(today).from;
  const days = Array.from({ length: NORMAL_WEEKS }, (_, i) => addLocalDays(today, -7 * (i + 1))).filter(
    (day) => day > first || (day === first && day === windowStart),
  );
  if (days.length < MIN_NORMAL_DAYS) return null;
  const hoursOf = days.map((day) => byDay[day] ?? new Array<number>(DAY_HOURS).fill(0));
  const curves = hoursOf.map(cumulative);
  const untilNow = hoursOf.map((h) => sum(h.slice(0, hour)) + (h[hour] ?? 0) * (minute / 60)).sort((a, b) => a - b);
  const mid = Math.floor(untilNow.length / 2);
  return {
    days: days.length,
    expected: Math.round(untilNow.length % 2 ? untilNow[mid] : (untilNow[mid - 1] + untilNow[mid]) / 2),
    low: Array.from({ length: DAY_HOURS }, (_, h) => Math.min(...curves.map((c) => c[h]))),
    high: Array.from({ length: DAY_HOURS }, (_, h) => Math.max(...curves.map((c) => c[h]))),
  };
}

/** Janela de horas do gráfico: do começo do movimento ao fim dele, sempre com a hora de agora. */
export function chartHours(hours: readonly number[], normal: NormalDay | null, nowHour: number): { from: number; to: number } {
  const active = hours.flatMap((n, h) => (n > 0 ? [h] : []));
  if (normal) {
    const total = normal.high[DAY_HOURS - 1];
    normal.high.forEach((n, h) => {
      const before = h === 0 ? 0 : normal.high[h - 1];
      if (total > 0 && n > before) active.push(h);
    });
  }
  const from = Math.min(nowHour, ...active);
  return { from, to: Math.max(nowHour, from + 1, ...active) };
}

// ── Saudação ────────────────────────────────────────────────────────────────

export type DayPart = "morning" | "afternoon" | "night";
export function dayPart(hour: number): DayPart {
  if (hour >= 5 && hour < 12) return "morning";
  return hour >= 12 && hour < 18 ? "afternoon" : "night";
}
