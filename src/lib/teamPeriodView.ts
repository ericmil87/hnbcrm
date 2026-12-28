/**
 * Regras puras dos blocos "no período" (ficha e tabela da equipe): escolha de datas, conversão, ordem e o que
 * se pode comparar. Os números vêm prontos de `convex/team.ts`; nenhum balde é recalculado aqui.
 */
import type { FunctionReturnType } from "convex/server";
import { t } from "@lingui/core/macro";
import type { api } from "../../convex/_generated/api";
import { formatLocale } from "@/i18n/formatLocale";
import { addLocalDays, diffLocalDays, isValidLocalDate } from "./agendaZone";
import { EMPTY, formatCount, formatFullDate } from "./format";

export type TeamPeriodResult = FunctionReturnType<typeof api.team.getTeamPeriod>;
export type TeamPeriod = TeamPeriodResult["current"];
export type PeriodRow = TeamPeriod["rows"][number];
export type PeriodCounts = TeamPeriod["totals"];
export type PeriodMedian = NonNullable<TeamPeriod["median"]>;
export type MemberPeriodResult = FunctionReturnType<typeof api.team.getMemberPeriod>;
export type MemberPeriod = MemberPeriodResult["current"];
export type PeriodTruncated = TeamPeriod["truncated"];
export type MeasuredSince = TeamPeriodResult["measuredSince"];
export type PeriodLeadItem = FunctionReturnType<typeof api.team.getPeriodLeads>["items"][number];

// ── Datas ───────────────────────────────────────────────────────────────────

export interface PeriodRange {
  fromDay: string;
  toDay: string;
}
export type PeriodChoice = { preset: "7" | "30" | "month" } | ({ preset: "custom" } & PeriodRange);
export type PeriodPreset = PeriodChoice["preset"];

export const DEFAULT_PERIOD: PeriodChoice = { preset: "30" };
/** Teto do servidor (`MAX_PERIOD_DAYS`). */
export const PERIOD_MAX_DAYS = 92;
/** Abaixo disto o tempo de uma pessoa não diz nada (`MIN_CASES_FOR_TIME_MEDIAN` no servidor). */
export const MIN_CASES_FOR_TIME = 5;
/** Porcentagem só com esta base; abaixo, "4 de 6". */
export const MIN_BASE_FOR_PERCENT = 20;

const PRESET_PARAM: Record<PeriodPreset, string> = { "7": "7", "30": "30", month: "mes", custom: "datas" };
/** `source` = `equipe` quando a lista abre da tabela da equipe. */
export const RANGE_PARAMS = { preset: "periodo", from: "de", to: "ate", source: "origem" } as const;

export type RangeProblem = "incomplete" | "inverted" | "future" | "too_long";
export function rangeProblem({ fromDay, toDay }: PeriodRange, today?: string): RangeProblem | null {
  if (!isValidLocalDate(fromDay) || !isValidLocalDate(toDay)) return "incomplete";
  if (fromDay > toDay) return "inverted";
  if (today !== undefined && toDay > today) return "future";
  return diffLocalDays(fromDay, toDay) + 1 > PERIOD_MAX_DAYS ? "too_long" : null;
}

/** Os dias que vieram no endereço; `null` = ausentes ou inválidos. */
export function parseRange(params: URLSearchParams): PeriodRange | null {
  const range = { fromDay: params.get(RANGE_PARAMS.from) ?? "", toDay: params.get(RANGE_PARAMS.to) ?? "" };
  return rangeProblem(range) === null ? range : null;
}

export function parseChoice(params: URLSearchParams): PeriodChoice {
  const raw = params.get(RANGE_PARAMS.preset);
  if (raw === PRESET_PARAM.custom) {
    const range = parseRange(params);
    return range ? { preset: "custom", ...range } : DEFAULT_PERIOD;
  }
  const preset = (["7", "30", "month"] as const).find((p) => PRESET_PARAM[p] === raw);
  return preset ? { preset } : DEFAULT_PERIOD;
}

export function choiceParams(choice: PeriodChoice): Record<string, string> {
  return {
    [RANGE_PARAMS.preset]: PRESET_PARAM[choice.preset],
    ...(choice.preset === "custom" && { [RANGE_PARAMS.from]: choice.fromDay, [RANGE_PARAMS.to]: choice.toDay }),
  };
}

/** Os dias locais da escolha; `today` no fuso da conta. */
export function choiceRange(choice: PeriodChoice, today: string): PeriodRange {
  switch (choice.preset) {
    case "custom":
      return { fromDay: choice.fromDay, toDay: choice.toDay };
    case "month":
      return { fromDay: `${today.slice(0, 8)}01`, toDay: today };
    default:
      return { fromDay: addLocalDays(today, 1 - Number(choice.preset)), toDay: today };
  }
}

export function rangeText({ fromDay, toDay }: PeriodRange): string {
  const from = formatFullDate(fromDay);
  const to = formatFullDate(toDay);
  return fromDay === toDay ? from : t`${from} a ${to}`;
}

// ── Listas ──────────────────────────────────────────────────────────────────

export const PERIOD_BUCKETS = [
  "received",
  "no_reply_left",
  "closed_no_reply",
  "still_waiting",
  "won",
  "lost",
  "cohort_won",
  "cohort_open",
  "cohort_lost",
] as const;
export type PeriodBucket = (typeof PERIOD_BUCKETS)[number];
export const parsePeriodBucket = (raw: string | null): PeriodBucket =>
  PERIOD_BUCKETS.find((bucket) => bucket === raw) ?? "received";

export const PERIOD_LIST_KEYS = ["none", "shared", "device", "all"] as const;
export type PeriodListKey = (typeof PERIOD_LIST_KEYS)[number];
export const isPeriodListKey = (key: string): key is PeriodListKey => (PERIOD_LIST_KEYS as readonly string[]).includes(key);

// ── Números ─────────────────────────────────────────────────────────────────

/** Fração 0..1 dos recebidos que fecharam; `null` = base pequena demais para porcentagem. */
export function conversionRatio({ won, total }: PeriodCounts["cohort"]): number | null {
  return total < MIN_BASE_FOR_PERCENT ? null : Math.min(1, won / total);
}

/** "21%" com base de 20 ou mais; abaixo, "4 de 6"; sem base, "—". */
export function conversionText(cohort: PeriodCounts["cohort"]): string {
  if (cohort.total === 0) return EMPTY;
  const ratio = conversionRatio(cohort);
  if (ratio === null) return cohortText(cohort);
  return new Intl.NumberFormat(formatLocale(), { style: "percent", maximumFractionDigits: 0 }).format(ratio);
}
export function cohortText({ won, total }: PeriodCounts["cohort"]): string {
  const wonText = formatCount(won);
  const totalText = formatCount(total);
  return t`${wonText} de ${totalText}`;
}

/** Mediana de tempo que se pode mostrar; `null` = poucos casos. */
export const shownMedianMs = (stats: PeriodCounts["firstReply"]): number | null =>
  stats.count >= MIN_CASES_FOR_TIME ? stats.medianMs : null;

export const messagesTotal = ({ messages }: Pick<PeriodCounts, "messages">) => messages.app + messages.device;

// ── Medição e comparação ────────────────────────────────────────────────────

/** De onde sai o número: registro de atribuição ou contadores por pessoa. */
export type PeriodSource = keyof MeasuredSince;

export interface SourceState {
  /** `false` = a coleta ainda não gravou nada na conta: mostre "não medido", nunca 0. */
  measured: boolean;
  /** O período anterior é comparável (todo ele depois do início da medição). */
  comparable: boolean;
  /** Dia a mostrar em "Medido desde", quando a medição começou no meio do que está na tela. */
  since: string | null;
}

export function sourceState(
  measuredSince: MeasuredSince,
  source: PeriodSource,
  current: PeriodRange,
  previous: PeriodRange | null
): SourceState {
  const since = measuredSince[source];
  if (since === null) return { measured: false, comparable: false, since: null };
  const comparable = previous !== null && previous.fromDay >= since;
  return { measured: true, comparable, since: current.fromDay < since || (previous !== null && !comparable) ? since : null };
}

// ── Tabela da equipe ────────────────────────────────────────────────────────

export interface PeriodRowGroups {
  people: PeriodRow[];
  /** Sem responsável, quem saiu, número compartilhado e aparelho, nesta ordem. */
  unowned: PeriodRow[];
}
const UNOWNED_ORDER: Record<PeriodRow["kind"], number> = { person: -1, none: 0, removed: 1, shared: 2, device: 3 };

export type PeriodSortKey = "name" | "received" | "firstReply" | "messages" | "won" | "lost" | "value" | "conversion";
export interface PeriodSort {
  key: PeriodSortKey;
  dir: "asc" | "desc";
}
export const DEFAULT_SORT: PeriodSort = { key: "received", dir: "desc" };
/** Nome e tempo começam do menor; contagens, do maior. */
export const firstDirection = (key: PeriodSortKey): PeriodSort["dir"] => (key === "name" || key === "firstReply" ? "asc" : "desc");

function sortValue(row: PeriodRow, key: PeriodSortKey): number | string | null {
  switch (key) {
    case "name":
      return row.name ?? "";
    case "received":
      return row.received;
    case "firstReply":
      return shownMedianMs(row.firstReply);
    case "messages":
      return messagesTotal(row);
    case "won":
      return row.won;
    case "lost":
      return row.lost;
    // Só se oferece com uma moeda na conta: valores de moedas diferentes não se comparam.
    case "value":
      return row.wonValue[0]?.total ?? 0;
    case "conversion":
      return conversionRatio(row.cohort);
  }
}

/** Pessoas na ordem pedida (quem não tem o número vai para o fim); o grupo sem dono claro não se ordena. */
export function groupPeriodRows(rows: readonly PeriodRow[], { key, dir }: PeriodSort): PeriodRowGroups {
  const sign = dir === "asc" ? 1 : -1;
  const people = rows
    .filter((r) => r.kind === "person")
    .sort((a, b) => {
      const [x, y] = [sortValue(a, key), sortValue(b, key)];
      if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
      return sign * (typeof x === "string" ? x.localeCompare(String(y), formatLocale()) : x - Number(y));
    });
  const unowned = rows.filter((r) => r.kind !== "person").sort((a, b) => UNOWNED_ORDER[a.kind] - UNOWNED_ORDER[b.kind]);
  return { people, unowned };
}
