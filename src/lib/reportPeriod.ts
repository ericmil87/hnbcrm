/**
 * Período de Relatórios: o que a barra escolhe, o que vai na URL e o período anterior. Puro.
 * Os dias são LOCAIS da conta (`AAAA-MM-DD`) e as duas pontas entram. O período anterior é o mesmo do
 * servidor (`previousPeriod` em `convex/lib/teamPeriod.ts`): tantos dias quantos o atual, logo antes.
 */
import { writeParams } from "./searchParamState";

export const MAX_PERIOD_DAYS = 92;
export const PERIOD_PRESETS = ["today", "7", "30", "90", "month", "custom"] as const;
export type PeriodPreset = (typeof PERIOD_PRESETS)[number];
export const DEFAULT_PRESET: PeriodPreset = "30";

export interface DayRange {
  from: string;
  to: string;
}

export interface PeriodChoice {
  preset: PeriodPreset;
  /** Só em `custom`. */
  range?: DayRange;
}

export type PeriodProblem = "incomplete" | "inverted" | "too_long" | "future";

const DAY_MS = 86_400_000;
const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

const dayIndex = (day: string) => Date.parse(`${day}T00:00:00.000Z`) / DAY_MS;
const fromIndex = (index: number) => new Date(index * DAY_MS).toISOString().slice(0, 10);

/** Dia que existe no calendário (31/02 não). */
export function isDayKey(value: string | null | undefined): value is string {
  if (!value || !DAY_KEY.test(value)) return false;
  const index = dayIndex(value);
  return Number.isFinite(index) && fromIndex(index) === value;
}

export function shiftDay(day: string, days: number): string {
  return fromIndex(dayIndex(day) + days);
}

/** Quantos dias o período tem, com as duas pontas. */
export function periodDays({ from, to }: DayRange): number {
  return dayIndex(to) - dayIndex(from) + 1;
}

export function daysOfRange({ from, to }: DayRange): string[] {
  return Array.from({ length: Math.max(0, periodDays({ from, to })) }, (_, i) => shiftDay(from, i));
}

export function previousRange(range: DayRange): DayRange {
  const days = periodDays(range);
  return { from: shiftDay(range.from, -days), to: shiftDay(range.from, -1) };
}

/** Por que um intervalo digitado não serve; `null` = serve. */
export function periodProblem(from: string, to: string, today: string): PeriodProblem | null {
  if (!isDayKey(from) || !isDayKey(to)) return "incomplete";
  if (from > to) return "inverted";
  if (to > today) return "future";
  if (periodDays({ from, to }) > MAX_PERIOD_DAYS) return "too_long";
  return null;
}

/** Atalho → dias, com `today` no fuso da conta. A única conta de atalho do app: Painel, ficha, tabela e Relatórios. */
export function presetRange(preset: Exclude<PeriodPreset, "custom">, today: string): DayRange {
  if (preset === "today") return { from: today, to: today };
  if (preset === "month") return { from: `${today.slice(0, 7)}-01`, to: today };
  return { from: shiftDay(today, 1 - Number(preset)), to: today };
}

export function resolveChoice(choice: PeriodChoice, today: string): DayRange {
  if (choice.preset !== "custom") return presetRange(choice.preset, today);
  if (choice.range && periodProblem(choice.range.from, choice.range.to, today) === null) return choice.range;
  return presetRange("30", today);
}

/**
 * O dia de hoje ainda não acabou: comparar com ontem inteiro mostraria sempre queda. Quem lê mostra
 * "ontem, o dia todo", sem seta.
 */
export function isPartialDay(range: DayRange, today: string): boolean {
  return range.from === today && range.to === today;
}

// ── URL ─────────────────────────────────────────────────────────────────────

const PRESET_PARAM: Record<PeriodPreset, string> = {
  today: "hoje",
  "7": "7",
  "30": "30",
  "90": "90",
  month: "mes",
  custom: "intervalo",
};

export function readPeriod(params: URLSearchParams): PeriodChoice {
  const raw = params.get("periodo");
  const preset = PERIOD_PRESETS.find((p) => PRESET_PARAM[p] === raw) ?? DEFAULT_PRESET;
  if (preset !== "custom") return { preset };
  const from = params.get("de");
  const to = params.get("ate");
  return isDayKey(from) && isDayKey(to) ? { preset, range: { from, to } } : { preset: DEFAULT_PRESET };
}

/** Endereço para mandar a alguém: o período vira datas, senão "30 dias" aberto amanhã é outro período. */
export function fixedPeriodLink(href: string, range: DayRange): string {
  const url = new URL(href);
  url.search = writeParams(url.searchParams, periodWrites({ preset: "custom", range })).toString();
  return url.toString();
}

export function periodWrites(choice: PeriodChoice): Record<string, string | null> {
  const custom = choice.preset === "custom" ? choice.range : undefined;
  const preset = choice.preset === "custom" && !custom ? DEFAULT_PRESET : choice.preset;
  return {
    periodo: preset === DEFAULT_PRESET ? null : PRESET_PARAM[preset],
    de: custom?.from ?? null,
    ate: custom?.to ?? null,
  };
}
