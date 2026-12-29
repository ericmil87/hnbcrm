/**
 * Formatadores de data, relativo, dinheiro e número. Seguem o idioma da interface (`formatLocale`:
 * idioma ativo + região do navegador); em português a saída é a de sempre (pt-BR).
 * Porta única do front: telas não devem chamar `toLocale*String` direto.
 * Puro: `now` é sempre argumento; `timeZone` é opcional (padrão: o do navegador).
 * Telefone NÃO entra aqui (porta única em `lib/phone`).
 */

import { t } from "@lingui/core/macro";
import { formatLocale } from "@/i18n/formatLocale";

/** Idioma de origem do texto. As funções abaixo usam `formatLocale()`; isto fica para quem já importa. */
export const LOCALE = "pt-BR";

/** Marcador de valor ausente. */
export const EMPTY = "—";

type Timestamp = number | Date;

interface TimeZoneOption {
  /** IANA, ex.: "America/Sao_Paulo". Padrão: fuso do navegador. */
  timeZone?: string;
}

function isValid(ts: Timestamp | null | undefined): ts is Timestamp {
  if (ts === null || ts === undefined) return false;
  return Number.isFinite(ts instanceof Date ? ts.getTime() : ts);
}

/** 09/03/2025 */
export function formatDate(ts: Timestamp, { timeZone }: TimeZoneOption = {}): string {
  if (!isValid(ts)) return EMPTY;
  return new Date(ts).toLocaleDateString(formatLocale(), {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone,
  });
}

/**
 * Data-dia do Asaas (vencimento, fim de período, cancelamento): gravada à meia-noite UTC, então
 * é formatada em UTC (no fuso de Brasília o `formatDate` local mostraria o dia anterior).
 */
export function formatDayUtc(ts: Timestamp): string {
  return formatDate(ts, { timeZone: "UTC" });
}

/** 09/03 */
export function formatDayMonth(ts: Timestamp, { timeZone }: TimeZoneOption = {}): string {
  if (!isValid(ts)) return EMPTY;
  return new Date(ts).toLocaleDateString(formatLocale(), { day: "2-digit", month: "2-digit", timeZone });
}

/** 14:30 */
export function formatTime(ts: Timestamp, { timeZone }: TimeZoneOption = {}): string {
  if (!isValid(ts)) return EMPTY;
  return new Date(ts).toLocaleTimeString(formatLocale(), {
    hour: "2-digit",
    minute: "2-digit",
    timeZone,
  });
}

/** 09/03/2025 14:30 */
export function formatDateTime(ts: Timestamp, opts: TimeZoneOption = {}): string {
  if (!isValid(ts)) return EMPTY;
  return `${formatDate(ts, opts)} ${formatTime(ts, opts)}`;
}

const MINUTE = 60_000;

export type RelativeKind = "now" | "ago" | "date" | "empty";

export interface RelativeParts {
  /** `now` = "agora"; `ago` = "há 5 min"/"há 3 h"/"há 2 dias"; `date` = data curta; `empty` = valor ausente. */
  kind: RelativeKind;
  text: string;
}

/**
 * Resultado estruturado de `formatRelative`: quem decide lógica (ex.: "há …" vs "de …") lê `kind`,
 * nunca o texto, que muda com o idioma.
 */
export function formatRelativeParts(ts: Timestamp, now: number, { timeZone }: TimeZoneOption = {}): RelativeParts {
  if (!isValid(ts)) return { kind: "empty", text: EMPTY };
  const time = new Date(ts).getTime();
  const minutes = Math.floor((now - time) / MINUTE);
  if (minutes < 1) return { kind: "now", text: t`agora` };
  if (minutes < 60) return { kind: "ago", text: t`há ${minutes} min` };
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return { kind: "ago", text: t`há ${hours} h` };
  const days = Math.floor(hours / 24);
  if (days < 7) return { kind: "ago", text: days > 1 ? t`há ${days} dias` : t`há ${days} dia` };
  const text = new Date(time).toLocaleDateString(formatLocale(), {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone,
  });
  return { kind: "date", text };
}

/**
 * Tempo decorrido: "agora", "há 5 min", "há 3 h", "há 2 dias"; a partir de 7
 * dias, a data curta ("09 de mar. de 2025"). Futuro conta como "agora".
 */
export function formatRelative(ts: Timestamp, now: number, opts: TimeZoneOption = {}): string {
  return formatRelativeParts(ts, now, opts).text;
}

/**
 * Prazo por dia de calendário (tarefas): "3d atrás", "Ontem", "Hoje",
 * "Amanhã", "4d" (até 7 dias) e depois "09 de mar.". Dia de calendário no fuso informado (padrão: o do navegador).
 */
export function formatDueRelative(dueDate: number, now: number, { timeZone }: TimeZoneOption = {}): string {
  // O dia de calendário como número de dias (UTC do próprio dia): a diferença não sente horário de verão.
  const dayIndex = (value: number) => {
    const [y, m, d] = new Date(value).toLocaleDateString("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone }).split("-").map(Number);
    return Date.UTC(y, m - 1, d) / (1000 * 60 * 60 * 24);
  };
  const diffDays = dayIndex(dueDate) - dayIndex(now);

  const daysAgo = Math.abs(diffDays);
  if (diffDays < -1) return t`${daysAgo}d atrás`;
  if (diffDays === -1) return t`Ontem`;
  if (diffDays === 0) return t`Hoje`;
  if (diffDays === 1) return t`Amanhã`;
  if (diffDays <= 7) return t`${diffDays}d`;
  return new Date(dueDate).toLocaleDateString(formatLocale(), { day: "2-digit", month: "short", timeZone });
}

interface MoneyOptions {
  /** Casas decimais máximas. Padrão: as da moeda (2 para BRL). */
  fractionDigits?: number;
  /** "R$ 1,5 mil" / "R$ 2 mi". */
  compact?: boolean;
}

/**
 * Valor monetário. Ausente ou não finito → "—". Moeda inválida cai em BRL.
 */
export function formatMoney(
  value: number | null | undefined,
  currency: string = "BRL",
  { fractionDigits, compact }: MoneyOptions = {}
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return EMPTY;
  const options: Intl.NumberFormatOptions = {
    style: "currency",
    currency: currency || "BRL",
    ...(fractionDigits !== undefined && {
      maximumFractionDigits: fractionDigits,
      minimumFractionDigits: Math.min(fractionDigits, 2),
    }),
    ...(compact && { notation: "compact", maximumFractionDigits: fractionDigits ?? 1, minimumFractionDigits: 0 }),
    // Fora do português o Intl escreve o real como "197 BRL" (es); o símbolo "R$" é o que o cliente conhece.
    ...((currency || "BRL") === "BRL" && formatLocale() !== "pt-BR" && { currencyDisplay: "narrowSymbol" as const }),
  };
  try {
    return new Intl.NumberFormat(formatLocale(), options).format(value);
  } catch {
    return new Intl.NumberFormat(formatLocale(), { ...options, currency: "BRL" }).format(value);
  }
}

/**
 * Dinheiro abreviado por extenso curto, para cartões e linhas estreitas: "R$ 850", "R$ 18,4 mil",
 * "R$ 4,6 milhões". Nunca "mi", que se confunde com "mil". Ausente ou não finito → "—".
 */
export function formatMoneyShort(value: number | null | undefined, currency: string = "BRL"): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return EMPTY;
  const abs = Math.abs(value);
  if (abs < 1000) return formatMoney(value, currency, { fractionDigits: 0 });
  const amount = new Intl.NumberFormat(formatLocale(), {
    notation: "compact",
    compactDisplay: "long",
    maximumFractionDigits: 1,
  }).format(abs);
  // Posição do símbolo e espaçamento são os da moeda no idioma: troca só o número de um "R$ 1".
  const shell = formatMoney(1, currency, { fractionDigits: 0 });
  return `${value < 0 ? "-" : ""}${shell.replace("1", () => amount)}`;
}

/** Segundos → "45 s", "3 min", "1 h 20 min". */
export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return EMPTY;
  const s = Math.max(0, Math.round(seconds));
  // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (formatação)
  if (s < 60) return `${s} s`;
  const min = Math.round(s / 60);
  // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (formatação)
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const rest = min % 60;
  // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (formatação)
  return rest ? `${h} h ${rest} min` : `${h} h`;
}

/**
 * Espera ou tempo corrido: "45 s", "3 h 10 min"; a partir de 2 dias, "5 dias". É a base de tudo que diz "há …"
 * sobre uma espera.
 */
export function formatWait(ms: number): string {
  const days = Math.floor(ms / 86_400_000);
  if (days >= 2) return t`${days} dias`;
  return formatDuration(Math.max(0, ms) / 1000);
}

/** "terça-feira, 1 de dezembro"; `short` abrevia o dia da semana. */
export function formatWeekdayDate(ts: Timestamp, { timeZone, short = false }: TimeZoneOption & { short?: boolean } = {}): string {
  if (!isValid(ts)) return EMPTY;
  return new Intl.DateTimeFormat(formatLocale(), { weekday: short ? "short" : "long", day: "numeric", month: "long", timeZone }).format(ts);
}

/** Dia da semana de uma chave de dia: "2026-12-01" → "terça-feira". Meio-dia UTC: nenhum fuso muda o dia. */
export function formatWeekday(date: string, style: "short" | "long" = "long"): string {
  return new Intl.DateTimeFormat(formatLocale(), { weekday: style, timeZone: "UTC" }).format(new Date(`${date}T12:00:00Z`));
}

/** Número com até `digits` casas: 3,5. */
export function formatDecimal(n: number, digits = 1): string {
  return new Intl.NumberFormat(formatLocale(), { maximumFractionDigits: digits }).format(n);
}

/** Chave de dia "2026-09-28" → "28/09". */
export function formatDayKeyMonth(date: string): string {
  const [, m, d] = date.split("-");
  return `${d}/${m}`;
}

/** Chave de dia "2026-09-28" → "28/09/2026". */
export function formatFullDate(date: string): string {
  const [y, m, d] = date.split("-");
  return `${d}/${m}/${y}`;
}

/** Custo em dólar; abaixo de 1 centavo (e acima de zero) vira "menos de US$ 0,01". */
export function formatUsd(value: number): string {
  if (value > 0 && value < 0.01) return t`menos de US$ 0,01`;
  return formatMoney(value, "USD");
}

/** Inteiro com separador de milhar: 1.234.567. */
export function formatCount(n: number): string {
  return n.toLocaleString(formatLocale());
}

/**
 * "12,5" / "12.5" → 12.5; vazio ou inválido → null. Lê o que a pessoa digitou, em qualquer idioma:
 * a primeira vírgula vira ponto. Em inglês "1.5" e "1,5" dão 1.5, mas "1,234.5" (milhar com vírgula) é
 * inválido (null): não há separador de milhar na digitação.
 */
export function parseDecimal(raw: string): number | null {
  if (raw.trim() === "") return null;
  const value = Number(raw.replace(",", "."));
  return Number.isFinite(value) ? value : null;
}

/**
 * Data e hora compactas: sem o ano quando `ts` cai no mesmo ano de `now` ("09/03 14:30"),
 * com o ano completo nos demais casos ("09/03/2024 14:30"). Para linhas estreitas (375 px).
 */
export function formatDateTimeShort(ts: Timestamp, now: number, opts: TimeZoneOption = {}): string {
  if (!isValid(ts)) return EMPTY;
  const year = (value: Timestamp | number) =>
    new Date(value).toLocaleDateString(formatLocale(), { year: "numeric", timeZone: opts.timeZone });
  if (year(ts) !== year(now)) return formatDateTime(ts, opts);
  const day = new Date(ts).toLocaleDateString(formatLocale(), { day: "2-digit", month: "2-digit", timeZone: opts.timeZone });
  return `${day} ${formatTime(ts, opts)}`;
}

/**
 * Separador de dia do thread de mensagens (estilo WhatsApp): "Hoje", "Ontem",
 * "seg., 3 de nov." no mesmo ano de `now`, "3 de nov. de 2025" nos demais.
 * Dia de calendário no fuso informado (padrão: o do navegador).
 */
export function formatDayLabel(ts: Timestamp, now: number, { timeZone }: TimeZoneOption = {}): string {
  if (!isValid(ts)) return EMPTY;
  const key = (value: Timestamp) =>
    new Date(value).toLocaleDateString("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone });
  const day = key(ts);
  if (day === key(now)) return t`Hoje`;
  // Meio-dia de "ontem" evita a borda do horário de verão.
  const [y, m, d] = key(now).split("-").map(Number);
  const yesterday = Date.UTC(y, m - 1, d - 1, 12);
  if (day === new Date(yesterday).toISOString().slice(0, 10)) return t`Ontem`;
  const sameYear = day.slice(0, 4) === key(now).slice(0, 4);
  return new Date(ts).toLocaleDateString(
    formatLocale(),
    sameYear
      ? { weekday: "short", day: "numeric", month: "short", timeZone }
      : { day: "numeric", month: "short", year: "numeric", timeZone }
  );
}

const DAY_MS = 86_400_000;

/**
 * Hora da lista de conversas (estilo WhatsApp): hoje "14:30", ontem "Ontem",
 * de 2 a 6 dias atrás o dia da semana ("segunda", "sábado"), senão "09/03/25".
 * Dia de calendário no fuso informado (padrão: o do navegador).
 */
export function formatListTime(ts: Timestamp, now: number, { timeZone }: TimeZoneOption = {}): string {
  if (!isValid(ts)) return EMPTY;
  const dayIndex = (value: Timestamp) => {
    const [y, m, d] = new Date(value)
      .toLocaleDateString("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone })
      .split("-")
      .map(Number);
    return Math.round(Date.UTC(y, m - 1, d) / DAY_MS);
  };
  const diff = dayIndex(now) - dayIndex(ts);
  if (diff === 0) return formatTime(ts, { timeZone });
  if (diff === 1) return t`Ontem`;
  if (diff > 1 && diff < 7) {
    return new Date(ts).toLocaleDateString(formatLocale(), { weekday: "long", timeZone }).replace(/-feira$/, "");
  }
  return new Date(ts).toLocaleDateString(formatLocale(), { day: "2-digit", month: "2-digit", year: "2-digit", timeZone });
}

/**
 * Valor de `<input type="month">` ("2026-10") como texto: "out. de 2026".
 * Vazio ou fora do formato: `null` (o chamador mostra o rótulo padrão).
 */
export function formatMonthValue(value: string | null | undefined): string | null {
  const match = /^(\d{4})-(\d{2})$/.exec(value ?? "");
  if (!match) return null;
  const month = Number(match[2]);
  if (month < 1 || month > 12) return null;
  // Meio-dia UTC do dia 15: nenhum fuso muda o mês.
  return new Date(Date.UTC(Number(match[1]), month - 1, 15, 12)).toLocaleDateString(formatLocale(), {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}
