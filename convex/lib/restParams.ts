/**
 * Datas na REST de tarefas (`dueDate`, `recurrence.endDate`, filtros `dueBefore`/`dueAfter`). Toda a conversão é aqui,
 * no servidor (a tool do MCP repassa o valor como veio). Regra:
 *
 * - número (ou texto só de dígitos) = epoch em MILISSEGUNDOS; valor abaixo de 1e11 (parece segundos) é recusado;
 *   decimal é truncado, como antes;
 * - ISO 8601 com fuso (`Z` ou `±HH:MM`) = aquele instante;
 * - ISO SEM fuso (`2026-12-14T15:00`) = hora local no FUSO DA ORGANIZAÇÃO;
 * - só data (`2026-12-14`) = 23:59 daquele dia no fuso da organização — o mesmo que o app grava quando o prazo é
 *   escolhido sem hora (`CreateTaskModal`);
 * - qualquer outra coisa, data impossível (`2026-02-30`) ou hora inexistente no fuso (salto do horário de verão)
 *   = 400. Nunca ignorada em silêncio, nunca repassada ao validador (500).
 */
import { atLocalMinutes, isValidLocalDate, localDateOf, minutesOfDay } from "./schedTime";

export type EpochParse = { ok: true; value: number | undefined } | { ok: false; error: string };

/** Fuso usado quando a org não tem `settings.timezone` (padrão do produto). */
export const DEFAULT_ORG_TIMEZONE = "America/Sao_Paulo";

/** Menor epoch em ms aceito: abaixo disso o número quase certamente está em segundos (1e11 ms = março de 1973). */
const MIN_EPOCH_MS = 1e11;

const NUMERIC = /^-?\d+(?:\.\d+)?$/;
const DATE_ONLY = /^(\d{4}-\d{2}-\d{2})$/;
const DATE_TIME = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3})\d*)?)?(Z|[+-]\d{2}:?\d{2})?$/;

function rule(field: string): string {
  return (
    `${field} must be unix time in milliseconds or an ISO 8601 date: with Z/offset it is that instant; ` +
    `without an offset it is read in the organization's timezone; a date alone means 23:59 of that day there`
  );
}

/** `true` quando a leitura precisa do fuso da org (texto de data sem `Z`/offset). */
export function needsOrgTimezone(raw: unknown): boolean {
  if (typeof raw !== "string") return false;
  const s = raw.trim();
  if (DATE_ONLY.test(s)) return true;
  const m = DATE_TIME.exec(s);
  return !!m && !m[6];
}

function fromNumber(n: number, field: string): EpochParse {
  if (!Number.isFinite(n)) return { ok: false, error: rule(field) };
  if (Math.abs(n) < MIN_EPOCH_MS) {
    return { ok: false, error: `${field} looks like seconds: send unix time in milliseconds (e.g. 1767225600000) or an ISO 8601 date` };
  }
  return { ok: true, value: Math.trunc(n) };
}

/**
 * Lê uma data de tarefa. `tz` só é usado (e só precisa vir) quando `needsOrgTimezone(raw)`. Data sozinha = 23:59 do
 * dia (prazo); `dateOnly: "start"` = 00:00 (início de janela, como o `updatedSince` da sincronização).
 */
export function parseTaskDate(
  raw: unknown,
  field: string,
  tz: string = DEFAULT_ORG_TIMEZONE,
  opts: { dateOnly?: "start" | "end" } = {}
): EpochParse {
  if (raw === undefined || raw === null || raw === "") return { ok: true, value: undefined };
  if (typeof raw === "number") return fromNumber(raw, field);
  if (typeof raw !== "string") return { ok: false, error: rule(field) };
  const s = raw.trim();
  if (NUMERIC.test(s)) return fromNumber(Number(s), field);

  const dateOnly = DATE_ONLY.exec(s);
  if (dateOnly) {
    if (!isValidLocalDate(dateOnly[1])) return { ok: false, error: `${field}: ${dateOnly[1]} is not a real date` };
    return { ok: true, value: atLocalMinutes(dateOnly[1], opts.dateOnly === "start" ? 0 : 23 * 60 + 59, tz) };
  }

  const m = DATE_TIME.exec(s);
  if (!m) return { ok: false, error: rule(field) };
  const [, date, hh, mm, ss = "0", frac = "0", offset] = m;
  const h = Number(hh);
  const mi = Number(mm);
  const sec = Number(ss);
  if (!isValidLocalDate(date) || h > 23 || mi > 59 || sec > 59) {
    return { ok: false, error: `${field}: ${s} is not a real date/time` };
  }
  if (offset) {
    const ms = Date.parse(offset === "Z" || offset.includes(":") ? s.replace(" ", "T") : s.replace(" ", "T").replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
    return Number.isNaN(ms) ? { ok: false, error: rule(field) } : { ok: true, value: ms };
  }
  const minutes = h * 60 + mi;
  const base = atLocalMinutes(date, minutes, tz);
  if (localDateOf(base, tz) !== date || minutesOfDay(base, tz) !== minutes) {
    return { ok: false, error: `${field}: ${s} does not exist in the organization's timezone (${tz}, daylight saving gap)` };
  }
  return { ok: true, value: base + sec * 1000 + Number(frac.padEnd(3, "0")) };
}
