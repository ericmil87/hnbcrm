/**
 * Datas na REST de tarefas: o contrato é epoch em milissegundos (número ou texto só de dígitos), e também se aceita uma
 * data ISO 8601 (`2026-12-14T23:26:39Z`). O que não for nem um nem outro é RECUSADO (400) — nunca ignorado em silêncio
 * (antes `Number("2026-…")` = NaN sumia o filtro) nem repassado ao validador (500).
 */
export type EpochParse = { ok: true; value: number | undefined } | { ok: false };

const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

export function parseEpochMs(raw: unknown): EpochParse {
  if (raw === undefined || raw === null || raw === "") return { ok: true, value: undefined };
  if (typeof raw === "number") return Number.isFinite(raw) ? { ok: true, value: raw } : { ok: false };
  if (typeof raw !== "string") return { ok: false };
  const s = raw.trim();
  if (/^-?\d+$/.test(s)) return { ok: true, value: Number(s) };
  if (!ISO_DATE.test(s)) return { ok: false };
  const ms = Date.parse(s);
  return Number.isNaN(ms) ? { ok: false } : { ok: true, value: ms };
}

export function invalidDateMessage(field: string): string {
  return `${field} must be a timestamp in milliseconds or an ISO 8601 date (e.g. 2026-12-14T15:00:00Z)`;
}
