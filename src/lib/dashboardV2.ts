import { mergeDims, localDayHour, regroupHoursToLocal } from "../../convex/lib/metricsRead";
import { LEAD_DIM_IMPORT, REPLY_TIME_BUCKETS } from "../../convex/lib/metricsCatalog";
import { addLocalDays } from "../../convex/lib/schedTime";
import { isWidgetId, WIDGET_CATALOG, type WidgetId } from "../../convex/lib/widgetCatalog";
import { enumParam, type ParamCodec } from "./searchParamState";
import { choiceParams, choiceRange, parseChoice, RANGE_PARAMS, type PeriodChoice } from "./teamPeriodView";

/** Regras puras do Painel em três camadas (docs/architecture/dashboard.md, "Painel em três camadas"). */

// ── Camadas ─────────────────────────────────────────────────────────────────

export const DASHBOARD_LAYERS = ["needs", "today", "trends"] as const;
export type DashboardLayer = (typeof DASHBOARD_LAYERS)[number];

/** `?camada=` (só o celular tem abas); a primeira não aparece na URL. */
export const LAYER_PARAM = enumParam<DashboardLayer>(DASHBOARD_LAYERS, "needs");

const NEEDS: ReadonlySet<string> = new Set(["day_summary", "needs_you", "my_day_summary", "my_waiting", "my_also_pending"]);
/** O dia de hoje e as fotos de agora: nada aqui obedece ao período. */
const TODAY: ReadonlySet<string> = new Set([
  "today_so_far",
  "team_now",
  "my_leads_by_stage",
  "waiting_by_member",
  "funnel_now",
  "open_conversations",
]);

/** Cartão que não está nas duas primeiras camadas é de período. */
export function layerOf(widgetId: string): DashboardLayer {
  if (NEEDS.has(widgetId)) return "needs";
  return TODAY.has(widgetId) ? "today" : "trends";
}

export interface LayoutItemLike {
  widgetId: string;
  hidden?: boolean;
}

/**
 * Cartões que leem as consultas de Relatórios: no Painel, só com o módulo ligado. Os dois de equipe no período
 * leem `team.getTeamPeriod`, livre em qualquer plano.
 */
export function needsReportsModule(widgetId: WidgetId): boolean {
  return WIDGET_CATALOG[widgetId].surfaces.includes("relatorios") && widgetId !== "team_response_time" && widgetId !== "team_received_closed";
}

/**
 * Cartões que a tela mostra, na ordem do layout. `people` = pessoas ativas (`null` = ainda não se
 * sabe: os cartões de equipe esperam).
 */
export function shownItems<T extends LayoutItemLike>(
  items: readonly T[],
  { canSeeTeam, people, reportsOn = true }: { canSeeTeam: boolean; people: number | null; reportsOn?: boolean },
): T[] {
  return items.filter((item) => {
    if (item.hidden || !isWidgetId(item.widgetId)) return false;
    const def = WIDGET_CATALOG[item.widgetId];
    if (def.audience === "team" && !canSeeTeam) return false;
    if (!reportsOn && needsReportsModule(item.widgetId)) return false;
    return (def.requires?.minMembers ?? 0) <= (people ?? 0);
  });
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

/**
 * "Hoje" fica de fora: num dia quase ninguém chega a 5 respostas, o que entrou hoje mal teve tempo de fechar
 * e a mediana exige 7 dias. O dia já tem o cartão "Hoje até agora".
 */
export const DASHBOARD_PERIODS = ["7", "30", "month"] as const;
export type DashboardPeriod = (typeof DASHBOARD_PERIODS)[number];
const DEFAULT_KEY: DashboardPeriod = "30";
/** `?periodo=`, com os mesmos valores da ficha e da tabela da equipe. */
export const PERIOD_PARAM: ParamCodec<DashboardPeriod> = {
  parse: (raw) => {
    const { preset } = parseChoice(new URLSearchParams({ [RANGE_PARAMS.preset]: raw ?? "" }));
    return preset === "custom" ? DEFAULT_KEY : preset;
  },
  serialize: (preset) => (preset === DEFAULT_KEY ? null : choiceParams({ preset })[RANGE_PARAMS.preset]),
};

/** Sem o módulo Relatórios a ficha própria só lê 7 ou 30 dias (`isFreeWindow` no servidor); a leitura da equipe não tem essa trava. */
export function periodChoices({ canSeeTeam, reportsOn }: { canSeeTeam: boolean; reportsOn: boolean }): readonly DashboardPeriod[] {
  return canSeeTeam || reportsOn ? DASHBOARD_PERIODS : ["7", "30"];
}

/** Últimos 7 ou 30 dias, ou o mês corrente, hoje incluído, no fuso da conta. */
export function periodRange(preset: DashboardPeriod, now: number, timeZone: string): { from: string; to: string } {
  const { fromDay, toDay } = choiceRange({ preset }, localDayHour(now, timeZone).day);
  return { from: fromDay, to: toDay };
}

/** A escolha por trás do período de um cartão, para abrir a ficha na mesma janela (em Relatórios, qualquer uma). */
export function periodChoiceOf({ from, to }: { from: string; to: string }): PeriodChoice {
  const preset = DASHBOARD_PERIODS.find((key) => choiceRange({ preset: key }, to).fromDay === from);
  return preset ? { preset } : { preset: "custom", fromDay: from, toDay: to };
}

export const isMonthToDate = ({ from, to }: { from: string; to: string }): boolean => from === `${to.slice(0, 7)}-01`;
export const periodDays = ({ from, to }: { from: string; to: string }): number => (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;

export type Measurement =
  /** A coleta nunca registrou nada: não é zero, é "não medido". */
  | { kind: "never" }
  /** Começou no meio: "medido desde", sem comparação. */
  | { kind: "since"; day: string }
  /** Há medição desde antes do período anterior: a comparação vale. */
  | { kind: "full" };

/** `since` = `measuredSince` da fonte; `previousFrom` = início do período anterior. */
export function measurementOf(since: string | null, previousFrom: string): Measurement {
  if (since === null) return { kind: "never" };
  return since > previousFrom ? { kind: "since", day: since } : { kind: "full" };
}

// ── Números ─────────────────────────────────────────────────────────────────

/** Abaixo disto, "4 de 6" e nunca porcentagem. */
export const MIN_PERCENT_BASE = 20;
export function percentOf(part: number, total: number): number | null {
  return total >= MIN_PERCENT_BASE ? Math.round((part / total) * 100) : null;
}

/** Tempo mediano de uma pessoa só a partir daqui (a mesma régua da mediana da equipe). */
export const MIN_TIME_CASES = 5;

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
