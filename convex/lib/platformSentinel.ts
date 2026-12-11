/**
 * Sentinela de PLATAFORMA (puro, sem ctx): veredito das sondas externas e das
 * varreduras do banco que `convex/platformSentinel.ts` transforma em condições
 * (`platformCondition`, lib/platformAlert.ts). Nada aqui lê segredo nem dado
 * de cliente; as mensagens saem só com contagens e nomes de org.
 */

import { isWebhookInterrupted, type AsaasWebhookConfig, type AsaasPaymentStatusRow } from "./asaasApi";
import { dayToMs, isPaidStatus } from "./billingInvoices";
import { maskDigitRuns } from "./telegramFormat";

// ── Envs e limiares ─────────────────────────────────────────────────────────

/** Número positivo de uma env, ou o default (ausente, vazio, NaN, ≤ 0). */
export function envNumber(raw: string | undefined, fallback: number, opts?: { min?: number; max?: number }): number {
  const n = Number((raw ?? "").trim());
  if (!raw?.trim() || !Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(opts?.max ?? Number.MAX_SAFE_INTEGER, Math.max(opts?.min ?? 0, n));
}

/** Saldo mínimo (US$) da OpenRouter antes do aviso. */
export const DEFAULT_OPENROUTER_LOW_BALANCE_USD = 5;
/** Falhas de IA (agentRuns `error`) por hora antes do aviso. */
export const DEFAULT_LLM_ERROR_BURST = 15;
/** Mensagens de saída presas antes do alerta. */
export const DEFAULT_STUCK_OUTBOUND_MIN = 3;

export const PROBE_TIMEOUT_MS = 10_000;

// ── OpenRouter ──────────────────────────────────────────────────────────────

export type OpenRouterKeyVerdict =
  | { kind: "invalid"; status: number }
  | { kind: "ok"; remainingUsd: number | null }
  | { kind: "unknown" };

/**
 * `GET /api/v1/key` (aceita a chave comum): 401/403 = chave recusada. Em 200,
 * o saldo da CHAVE é o menor entre `limit_remaining` (limite da chave; null =
 * sem limite) e `effective_budget.remaining_usd` (orçamento que bloqueia
 * primeiro). Rede/5xx/429 = desconhecido (não vira alerta de chave).
 */
export function evaluateOpenRouterKey(status: number, body: unknown): OpenRouterKeyVerdict {
  if (status === 401 || status === 403) return { kind: "invalid", status };
  if (status !== 200) return { kind: "unknown" };
  const data = (body as { data?: Record<string, unknown> } | null)?.data;
  if (!data || typeof data !== "object") return { kind: "unknown" };
  const candidates: number[] = [];
  const limitRemaining = data.limit_remaining;
  if (typeof limitRemaining === "number" && Number.isFinite(limitRemaining)) candidates.push(limitRemaining);
  const budget = data.effective_budget as { remaining_usd?: unknown } | null | undefined;
  if (budget && typeof budget.remaining_usd === "number" && Number.isFinite(budget.remaining_usd)) {
    candidates.push(budget.remaining_usd);
  }
  return { kind: "ok", remainingUsd: candidates.length ? Math.min(...candidates) : null };
}

export type OpenRouterCreditsVerdict =
  | { kind: "invalid"; status: number }
  | { kind: "ok"; balanceUsd: number }
  | { kind: "unknown" };

/** `GET /api/v1/credits` (exige chave de GESTÃO): saldo = total_credits − total_usage. */
export function evaluateOpenRouterCredits(status: number, body: unknown): OpenRouterCreditsVerdict {
  if (status === 401 || status === 403) return { kind: "invalid", status };
  if (status !== 200) return { kind: "unknown" };
  const data = (body as { data?: { total_credits?: unknown; total_usage?: unknown } } | null)?.data;
  if (typeof data?.total_credits !== "number" || typeof data?.total_usage !== "number") return { kind: "unknown" };
  return { kind: "ok", balanceUsd: Math.round((data.total_credits - data.total_usage) * 100) / 100 };
}

export function formatUsd(n: number): string {
  return `US$ ${n.toFixed(2)}`;
}

// ── Falha REAL de LLM com a chave da plataforma (gancho no agentRuns) ───────

/**
 * Marcador que `chatWithFallback`/copiloto prefixam no erro quando uma rota de
 * PLATAFORMA da OpenRouter recusou por chave (401) ou crédito (402). BYO
 * nunca recebe o marcador (a org paga a própria conta). Sobrevive ao
 * `sanitizeLlmError` (vem no início, antes do corte de 500 caracteres).
 */
export const PLATFORM_LLM_FAILURE_TAG = "[openrouter-plataforma HTTP ";

export function platformLlmFailureTag(status: number): string {
  return `${PLATFORM_LLM_FAILURE_TAG}${status}] `;
}

/** Status 401/402 do marcador, ou null. */
export function parsePlatformLlmFailure(error: string | undefined | null): 401 | 402 | null {
  if (!error) return null;
  const i = error.indexOf(PLATFORM_LLM_FAILURE_TAG);
  if (i < 0) return null;
  const status = Number(error.slice(i + PLATFORM_LLM_FAILURE_TAG.length, i + PLATFORM_LLM_FAILURE_TAG.length + 3));
  return status === 401 || status === 402 ? status : null;
}

/** Tira o marcador do texto mostrado a pessoas (ele só serve ao agentRuns). */
export function stripPlatformLlmFailureTag(error: string): string {
  return error.replace(/^\[openrouter-plataforma HTTP \d{3}\] /, "");
}

// ── Varredura de mensagens recentes ─────────────────────────────────────────

export type ScanMessage = {
  direction?: string;
  isInternal?: boolean;
  externalId?: string;
  deliveryStatus?: string;
  createdAt: number;
  metadata?: Record<string, unknown> | null;
};

/** Mesmas janelas de graça de `opsMigration.internalRedispatchStuckOutbound`. */
const RETRY_GRACE_MS = 30 * 60_000;
const SELF_HEAL_GRACE_MS = 15 * 60_000;
/** Saída com menos que isso ainda pode estar no pacing normal. */
export const STUCK_OUTBOUND_AFTER_MS = 15 * 60_000;
/** Só olha as últimas horas: mais velho que isso é incidente antigo já visto. */
export const STUCK_WINDOW_MS = 6 * 3_600_000;
/** `pending` de transcrição: o teto do POST é 9 min + 135 s de folga. */
export const STUCK_TRANSCRIPTION_AFTER_MS = 20 * 60_000;

/**
 * Saída que nunca saiu: outbound, não interna, sem `externalId` nem
 * `deliveryStatus`, entre 15 min e 6 h, fora de re-tentativa/self-heal
 * recente e sem tradução pendente (essa é retida de propósito).
 */
export function isStuckOutbound(m: ScanMessage, now: number): boolean {
  if (m.direction !== "outbound" || m.isInternal || m.externalId || m.deliveryStatus) return false;
  const age = now - m.createdAt;
  if (age < STUCK_OUTBOUND_AFTER_MS || age > STUCK_WINDOW_MS) return false;
  const meta = m.metadata ?? {};
  const retry = meta.bridgeRetry as { nextAt?: unknown } | undefined;
  if (retry && (typeof retry.nextAt !== "number" || retry.nextAt + RETRY_GRACE_MS > now)) return false;
  if (typeof meta.selfHealAt === "number" && meta.selfHealAt + SELF_HEAL_GRACE_MS > now) return false;
  const translation = meta.translation as { status?: unknown } | undefined;
  if (translation?.status === "pending") return false;
  return true;
}

/** Nota de voz com transcrição `pending` há mais de 20 min (job perdido ou fila parada). */
export function isStuckTranscription(m: ScanMessage, now: number): boolean {
  const t = (m.metadata ?? {}).transcription as { status?: unknown; at?: unknown } | undefined;
  if (!t || t.status !== "pending") return false;
  const at = typeof t.at === "number" ? t.at : m.createdAt;
  const age = now - at;
  return age > STUCK_TRANSCRIPTION_AFTER_MS && now - m.createdAt <= STUCK_WINDOW_MS;
}

/** Lista curta de nomes ("A, B e mais 3"). */
export function summarizeNames(names: string[], max = 5): string {
  const unique = [...new Set(names.filter(Boolean))];
  if (unique.length <= max) return unique.join(", ");
  return `${unique.slice(0, max).join(", ")} e mais ${unique.length - max}`;
}

// ── Gateway do bridge ───────────────────────────────────────────────────────

/** Rodada do cron "channel health": ≥ 2 sondas falharam e ≥ 80% do total. */
export function bridgeProbeRoundFailing(checked: number, probeErrors: number): boolean {
  const total = checked + probeErrors;
  return probeErrors >= 2 && total > 0 && probeErrors / total >= 0.8;
}

// ── Asaas: webhook e renovação (só detecção; nada aqui muda dado de cliente) ─

export type AsaasWebhookVerdict = "ok" | "missing" | "disabled" | "interrupted";

/**
 * Estado do webhook DESTE deployment na lista do Asaas: nenhum com a URL = `missing`; algum ligado e não
 * interrompido = `ok`; senão `interrupted` (fila parada) ou `disabled` (desligado no painel).
 */
export function evaluateAsaasWebhook(hooks: AsaasWebhookConfig[], url: string): AsaasWebhookVerdict {
  const mine = hooks.filter((w) => w.url === url);
  if (mine.length === 0) return "missing";
  if (mine.some((w) => w.enabled !== false && !isWebhookInterrupted(w))) return "ok";
  return mine.some((w) => isWebhookInterrupted(w)) ? "interrupted" : "disabled";
}

const HOUR_MS = 3_600_000;
/** Hora UTC da verificação diária de renovação (09:00 em Brasília, depois da virada do dia no Asaas). */
export const RENEWAL_CHECK_HOUR_UTC = 12;
/** Ciclo vencido há mais que isso sem pagamento processado = renovação perdida (fim do ciclo é meia-noite UTC). */
export const RENEWAL_MISSED_AFTER_MS = 48 * HOUR_MS;
/** Pagamento confirmado no Asaas (dia do pagamento, meia-noite UTC) há mais que isso sem a fatura `paid` aqui. */
export const PAID_NOT_PROCESSED_AFTER_MS = 48 * HOUR_MS;
/** Só olha pagamentos e faturas abertas dos últimos 45 dias (histórico antigo já foi visto ou é anterior à integração). */
export const RENEWAL_LOOKBACK_MS = 45 * 24 * HOUR_MS;
/** Teto de assinaturas relidas no Asaas por rodada (o resto entra só na contagem de não verificadas). */
export const RENEWAL_CHECK_MAX_SUBSCRIPTIONS = 20;
/** Páginas de cobranças por assinatura e tamanho da página (teto de chamadas por rodada = 20 × 2). */
export const RENEWAL_CHECK_MAX_PAGES = 2;
export const RENEWAL_CHECK_PAGE_SIZE = 20;

/** Org fora de toda vigia de cobrança: sem `billing`, `legacy` ou `quiet` (clientes VIP). */
export function billingWatchExcluded(billing: { status?: string; quiet?: boolean } | undefined): boolean {
  return !billing || billing.status === "legacy" || billing.quiet === true;
}

/** Alerta pontual ao dono quando o webhook registra uma recusa de cartão nova (1x por cobrança). */
export const CARD_REFUSED_ALERT_KIND = "asaas_card_refused";
/**
 * Sem janela de dedupe: cada recusa nova vira um e-mail. A repetição já é barrada antes (o alerta sai só
 * quando `cardIssue.paymentId` muda), e com uma linha só por kind a 2ª org recusada na mesma janela
 * sumiria do aviso (o e-mail suprimido não leva nome de org, só a contagem). Com 0 a porta nem toca
 * `platformAlerts` (sem disputa OCC entre recusas de orgs diferentes).
 */
export const CARD_REFUSED_ALERT_THROTTLE_MS = 0;

/**
 * Texto do alerta `asaas_card_refused`. Leva só nome da org, valor e id da cobrança: nunca e-mail,
 * CPF/CNPJ, telefone, cartão, link de pagamento nem id de cliente do Asaas.
 */
export function cardRefusedAlertText(input: { orgName: string; paymentId: string; valueBrl?: string }): {
  title: string;
  detail: string;
  howToFix: string;
} {
  const value = input.valueBrl ? ` de ${input.valueBrl}` : "";
  // Nome de MEI costuma levar CPF/CNPJ: mascarado aqui para nenhum chamador esquecer.
  return {
    title: "Cartão recusado numa cobrança",
    detail: `O cartão da org "${maskDigitRuns(input.orgName)}" foi recusado na cobrança${value} (cobrança ${input.paymentId}).`,
    howToFix:
      "O cliente já foi avisado para trocar o cartão. Acompanhe em Configurações › Uso e fatura da conta ou pelo relatório opsBilling:internalBillingReport. Se não pagar, o alerta de renovação parada chega em 48 h.",
  };
}

export type RenewalVerdict = "missed" | "ok" | "no_date" | "skip";

/**
 * Caso 1 (silêncio): org `active` com assinatura vinculada, sem cancelamento agendado, cujo fim de ciclo
 * passou há mais de 48 h. `past_due` fica de fora de propósito: o PAYMENT_OVERDUE chegou (o Asaas falou)
 * e o atraso tem alerta próprio (`asaas_past_due_grace_expired`); um pagamento dele que se perdeu é pego
 * pelo caso 2 (fatura aberta relida). Sem `currentPeriodEnd` não dá para julgar (`no_date`).
 */
export function renewalVerdict(input: {
  status: string | undefined;
  linked: boolean;
  cancelAt: number | undefined;
  currentPeriodEnd: number | undefined;
  now: number;
}): RenewalVerdict {
  if (input.status !== "active" || !input.linked || input.cancelAt !== undefined) return "skip";
  if (input.currentPeriodEnd === undefined) return "no_date";
  return input.currentPeriodEnd + RENEWAL_MISSED_AFTER_MS < input.now ? "missed" : "ok";
}

/**
 * Caso 2: cobrança CONFIRMED/RECEIVED no Asaas, paga (dia mais cedo entre confirmação e pagamento) entre
 * 45 dias e 48 h atrás. Quem chama confere se a fatura local está `paid`.
 */
export function paidLongAgo(p: AsaasPaymentStatusRow, now: number): boolean {
  const paidDay = paidDayOf(p);
  return paidDay !== undefined && paidDay + PAID_NOT_PROCESSED_AFTER_MS < now && paidDay >= now - RENEWAL_LOOKBACK_MS;
}

/** Dia (meia-noite UTC) em que a cobrança foi paga: o mais cedo entre confirmação e pagamento; não paga = undefined. */
function paidDayOf(p: AsaasPaymentStatusRow): number | undefined {
  if (p.deleted || !isPaidStatus(p.status)) return undefined;
  const days = [dayToMs(p.confirmedDate), dayToMs(p.paymentDate)].filter((d): d is number => d !== undefined);
  return days.length ? Math.min(...days) : undefined;
}

/**
 * Org em atraso que já quitou no Asaas (PAYMENT_RECEIVED perdido; a fatura local pode até estar `paid` pelo
 * PAYMENT_UPDATED): a cobrança que a deixou em atraso (vencimento `causeDue` = `graceUntil` − carência)
 * está paga no Asaas há mais de 48 h e nenhuma OUTRA cobrança lida está OVERDUE. Sem `causeDue` não dá
 * para saber qual cobrança foi: não acusa.
 */
export function pastDueSettledInAsaas(payments: AsaasPaymentStatusRow[], causeDue: number | undefined, now: number): boolean {
  if (causeDue === undefined) return false;
  if (payments.some((p) => !p.deleted && p.status === "OVERDUE")) return false;
  const cause = payments.find((p) => !p.deleted && dayToMs(p.dueDate) === causeDue);
  const paidDay = cause ? paidDayOf(cause) : undefined;
  return paidDay !== undefined && paidDay + PAID_NOT_PROCESSED_AFTER_MS < now;
}

/** Falhas de rede/5xx SEGUIDAS que encerram a rodada (o resto conta como não verificado). */
export const RENEWAL_CHECK_BREAKER = 3;
/** Orçamento de relógio da verificação (a action tem 10 min): passou disso, para de ler. */
export const RENEWAL_CHECK_TIME_BUDGET_MS = 8 * 60_000;

/**
 * Escolhe até `max` candidatas: a fila de prioridade (`active`/`past_due`) antes do resto (teste e
 * demais). O que não cabe roda por dia (`dayIndex`), para nenhuma ficar sempre fora do teto.
 */
export function pickRotating<T>(priority: T[], rest: T[], max: number, dayIndex: number): { picked: T[]; notChecked: number } {
  const rotate = (list: T[], room: number): T[] => {
    if (list.length <= room) return list;
    const offset = (dayIndex * room) % list.length;
    return [...list.slice(offset), ...list.slice(0, offset)].slice(0, room);
  };
  const first = rotate(priority, max);
  const picked = [...first, ...rotate(rest, max - first.length)];
  return { picked, notChecked: priority.length + rest.length - picked.length };
}
