import { t } from "@lingui/core/macro";
import {
  ATTENTION_AFTER_DAYS_MAX,
  ATTENTION_AFTER_DAYS_MIN,
  DAY_MS,
  HOUR_MS,
  isValidAttentionAfterDays,
} from "../../convex/lib/noContactLeads";
import { formatCappedCount } from "./dashboardOverview";
import { formatCount } from "./format";

/**
 * Regras puras da aba "Sem contato" do Requer atenção e do aviso por etapa
 * (`stages.attentionAfterDays`). Os limites vêm do servidor (`convex/lib/noContactLeads.ts`).
 */

export { ATTENTION_AFTER_DAYS_MAX, ATTENTION_AFTER_DAYS_MIN };

/** Valor inicial ao ligar o aviso numa etapa. */
export const ATTENTION_AFTER_DAYS_DEFAULT = 7;

/** `now` da query: hora cheia (o servidor recusa outro valor e a assinatura fica estável por uma hora). */
export const NO_CONTACT_NOW_STEP_MS = HOUR_MS;

const NOW_MIN = Date.UTC(2025, 0, 1);
const NOW_MAX = Date.UTC(2100, 0, 1);

/**
 * Espelho de `isValidAttentionNow` (`convex/attentionNoContact.ts`, módulo de servidor que o front não importa;
 * o teste de paridade confere os dois): hora cheia entre 2025 e 2100. Relógio do aparelho fora disso
 * faria o servidor lançar erro, então a consulta nem sai.
 */
export function isValidAttentionNow(now: number): boolean {
  return Number.isInteger(now) && now % NO_CONTACT_NOW_STEP_MS === 0 && now > NOW_MIN && now < NOW_MAX;
}

export type NoContactKind = "customer_waiting" | "no_team_contact";

/** Abas do Requer atenção; o id vai na URL (`?aba=sem-contato`). */
export const ATTENTION_TABS = ["pedidos", "sem-contato"] as const;
export type AttentionTab = (typeof ATTENTION_TABS)[number];

/**
 * Texto digitado no campo de dias → inteiro de 1 a 365, ou `null` (vazio, decimal, fora da faixa).
 * Nunca devolve decimal: "7,5" e "7.5" são inválidos em vez de arredondados.
 */
export function parseAttentionDays(raw: string): number | null {
  const text = raw.trim();
  if (!/^\d+$/.test(text)) return null;
  const n = Number(text);
  return isValidAttentionAfterDays(n) ? n : null;
}

/** Mantém só dígitos (até 3) enquanto a pessoa digita. */
export function sanitizeAttentionDaysInput(raw: string): string {
  return raw.replace(/\D/g, "").slice(0, 3);
}

/**
 * Qual aba aparece. O servidor decide o que cada lista devolve; aqui só se escolhe o que mostrar:
 * quem só vê uma das duas listas cai nela, mesmo com `?aba=` apontando para a outra.
 */
export function resolveAttentionTab(opts: {
  canHandoffs: boolean;
  canNoContact: boolean;
  param: AttentionTab;
}): AttentionTab {
  if (opts.canHandoffs && opts.canNoContact) return opts.param;
  if (opts.canNoContact) return "sem-contato";
  return "pedidos";
}

/** Dias inteiros desde `sinceAt` (nunca negativo: relógio adiantado vira 0). */
export function daysSince(sinceAt: number, now: number): number {
  return Math.max(0, Math.floor((now - sinceAt) / DAY_MS));
}

/** Frase da linha do lead; frases inteiras por ramo, menos de 24 h vira "há menos de 1 dia". */
export function noContactSinceLabel(kind: NoContactKind, sinceAt: number, now: number): string {
  const days = daysSince(sinceAt, now);
  if (kind === "customer_waiting") {
    return days === 0 ? t`Cliente aguardando há menos de 1 dia` : t`Cliente aguardando há ${days} d`;
  }
  return days === 0 ? t`Sem contato nosso há menos de 1 dia` : t`Sem contato nosso há ${days} d`;
}

/** "50+" quando a lista foi cortada; sem corte, o número. Cortada com zero visível é "0+" (não dá para afirmar "0"). */
export function noContactCountLabel(count: number, truncated: boolean): string {
  return truncated && count === 0 ? `${formatCount(0)}+` : formatCappedCount(count, truncated);
}

/** "aviso após 7 dias" (cabeçalho do grupo). */
export function attentionAfterLabel(days: number): string {
  return days === 1 ? t`aviso após ${days} dia` : t`aviso após ${days} dias`;
}
