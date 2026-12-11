// Pure rules of the /admin "Testes e renovações" page and of the "Estender teste" dialog.
// Contract: temp/super-admin/KPI-CONTRACT.md (`listTrials`, `extendTrial`).
import { adminDayMonth } from "./adminLabels";
import { DAY_MS, spDayKey } from "../../convex/lib/platformStats";
import {
  TRIAL_EXTENSION_DAYS,
  TRIAL_EXTENSION_MAX_TOTAL_DAYS,
  TRIAL_EXTENSION_REASON_MAX,
  type TrialExtensionDays,
} from "../../convex/lib/trialExtension";

export const TRIAL_BUCKETS = ["active", "expiring", "expired", "past_due", "canceled"] as const;
export type TrialBucket = (typeof TRIAL_BUCKETS)[number];
export const DEFAULT_TRIAL_BUCKET: TrialBucket = "active";

export const TRIAL_BUCKET_LABELS: Record<TrialBucket, string> = {
  active: "Em teste",
  expiring: "Acabando (7 dias)",
  expired: "Vencidos sem converter",
  past_due: "Atrasados",
  canceled: "Cancelados",
};

export const TRIAL_BUCKET_EMPTY: Record<TrialBucket, { title: string; description: string }> = {
  active: { title: "Nenhuma empresa em teste", description: "Quando alguém começar um teste, a empresa aparece aqui." },
  expiring: { title: "Nenhum teste acabando nos próximos 7 dias", description: "Ninguém precisa de contato agora por causa do fim do teste." },
  expired: { title: "Nenhum teste vencido sem converter", description: "Quem deixa o teste acabar sem assinar aparece aqui, em modo leitura." },
  past_due: { title: "Nenhum pagamento atrasado", description: "Empresas com a cobrança em atraso aparecem aqui." },
  canceled: { title: "Nenhuma assinatura cancelada", description: "Quem cancelar a assinatura aparece aqui." },
};

/** Days left at or under this are urgent (color + text + icon). */
export const URGENT_DAYS = 3;

/** Extension choices, per-organization cap and reason limit: the backend's own constants (single source). */
export const EXTEND_DAYS_OPTIONS = TRIAL_EXTENSION_DAYS;
export type ExtendDays = TrialExtensionDays;
export const EXTENSION_CAP_DAYS = TRIAL_EXTENSION_MAX_TOTAL_DAYS;
export const REASON_MIN = 3;
export const REASON_MAX = TRIAL_EXTENSION_REASON_MAX;

export interface DaysLeftLabel {
  text: string;
  tone: "error" | "warning" | "neutral";
  /** Icon to draw next to the text (color is never the only signal). */
  icon: "alert" | "clock" | "none";
  urgent: boolean;
  expired: boolean;
}

/** Whole São Paulo calendar days from `fromKey` to `toKey` ("YYYY-MM-DD"); negative when `toKey` is earlier. */
function dayDiff(fromKey: string, toKey: string): number {
  return Math.round((Date.parse(`${toKey}T00:00:00Z`) - Date.parse(`${fromKey}T00:00:00Z`)) / DAY_MS);
}

/**
 * Days-left text by São Paulo CALENDAR days (not 24 h blocks): "Vence hoje", "Vence amanhã", "Faltam 5 dias";
 * once the end has passed (`end <= now`) it reads "Venceu hoje" / "Venceu há N dias". `null` = no trial date.
 */
export function trialDaysLabel(trialEnd: number | null, now: number): DaysLeftLabel | null {
  if (trialEnd === null || !Number.isFinite(trialEnd) || !Number.isFinite(now)) return null;
  const today = spDayKey(now);
  const endDay = spDayKey(trialEnd);
  if (trialEnd <= now) {
    const n = Math.max(0, dayDiff(endDay, today));
    const text = n === 0 ? "Venceu hoje" : `Venceu há ${n} ${n === 1 ? "dia" : "dias"}`;
    return { text, tone: "error", icon: "alert", urgent: true, expired: true };
  }
  const n = Math.max(0, dayDiff(today, endDay));
  const text = n === 0 ? "Vence hoje" : n === 1 ? "Vence amanhã" : `Faltam ${n} dias`;
  if (n <= URGENT_DAYS) return { text, tone: "warning", icon: "alert", urgent: true, expired: false };
  return { text, tone: "neutral", icon: "clock", urgent: false, expired: false };
}

/** New end shown in the dialog: `max(now, current end) + days` (same rule as the backend). */
export function previewNewEnd(currentEnd: number | null, now: number, days: number): number {
  return Math.max(now, currentEnd ?? now) + days * DAY_MS;
}

/** Options that still fit under the cap. */
export function allowedExtendDays(remainingDays: number): ExtendDays[] {
  return EXTEND_DAYS_OPTIONS.filter((d) => d <= remainingDays);
}

/** `null` = valid; otherwise the message shown under the field. Mirrors the backend minimum. */
export function reasonError(reason: string): string | null {
  const t = reason.replace(/\s+/g, " ").trim();
  if (t.length < REASON_MIN) return `Informe o motivo (mínimo ${REASON_MIN} caracteres).`;
  return null;
}

/** Last active day as text: "hoje", "ontem", "há N dias", or `null` = never seen since the measurement started. */
export function lastActiveLabel(lastActiveDay: string | null, today: string): string | null {
  if (!lastActiveDay) return null;
  const a = Date.parse(`${lastActiveDay}T00:00:00Z`);
  const b = Date.parse(`${today}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  const diff = Math.round((b - a) / DAY_MS);
  if (diff <= 0) return "hoje";
  if (diff === 1) return "ontem";
  return `há ${diff} dias`;
}

/** "2 (14 dias)" / "Nenhuma". */
export function extensionsText(ext: { count: number; totalDays: number } | null | undefined): string {
  if (!ext || ext.count === 0) return "Nenhuma";
  return `${ext.count} (${ext.totalDays} ${ext.totalDays === 1 ? "dia" : "dias"})`;
}

export interface TrialEndSummary {
  /** Short caption: "até 10/01 · 30 dias" (future) / "venceu 09/12 · há 2 dias" (past). */
  text: string;
  /** Full sentence for the tooltip / screen reader: "Faltam 30 dias" / "Venceu há 2 dias". */
  full: string;
  tone: DaysLeftLabel["tone"];
  icon: DaysLeftLabel["icon"];
}

/** One short caption line for the trial end of a company row (icon + text + tone, never color alone). `null` = no date. */
export function trialEndSummary(trialEnd: number | null, now: number, timeZone?: string): TrialEndSummary | null {
  const label = trialDaysLabel(trialEnd, now);
  if (!label || trialEnd === null) return null;
  const dm = adminDayMonth(trialEnd, timeZone);
  const rest = label.expired ? label.text.replace(/^Venceu /, "") : label.text.replace(/^Faltam /, "").replace(/^Vence /, "");
  const text = label.expired ? `venceu ${dm} · ${rest}` : `até ${dm} · ${rest}`;
  return { text, full: label.text, tone: label.tone, icon: label.icon };
}
