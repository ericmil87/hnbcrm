/**
 * "Pago até" manual (puro): org pagante que pagou o plano POR FORA da assinatura do Asaas (ex.: anual em
 * cobrança avulsa parcelada). O campo `manualPaid` do espelho da assinatura guarda até quando está pago. Só
 * serve para avisar o DONO (`billing_manual_renewal_due`), para a auditoria e para o relatório: vencido, nada
 * muda sozinho (status, acesso, avisos ao cliente). Grava só `opsBilling.internalSetManualPaidUntil`, pela
 * porta; o cron só carimba `notified`.
 */
import { dayToMs } from "./billingInvoices";
import { billingDayNotBefore, billingDayOf, formatDueDay } from "./billingPeriod";
import { formatBrl } from "./aiSpend";
import { maskDigitRuns } from "./telegramFormat";
import { billingWatchExcluded } from "./platformSentinel";

const DAY_MS = 24 * 60 * 60 * 1000;

export const MANUAL_PAID_MARKS = ["d30", "d7", "due", "overdue"] as const;
export type ManualPaidMark = (typeof MANUAL_PAID_MARKS)[number];

export type ManualPaid = {
  /** Último dia pago, meia-noite UTC. */
  until: number;
  amountCents?: number;
  note?: string;
  setAt: number;
  endedSubscriptionId?: string;
  notified?: { mark: ManualPaidMark; at: number };
};

export const MANUAL_RENEWAL_ALERT_KIND = "billing_manual_renewal_due";
/** Um e-mail por marco por org: o dedupe é o carimbo `notified`, não a janela por kind (a 2ª org sumiria). */
export const MANUAL_RENEWAL_ALERT_THROTTLE_MS = 0;
/** Antecedência do 1º aviso (dias). */
export const MANUAL_PAID_FIRST_NOTICE_DAYS = 30;
const OVERDUE_REMINDER_DAYS = 7;

/** Dia de hoje em Brasília, como meia-noite UTC (a mesma escala de `until`). */
const todayMs = (now: number): number => dayToMs(billingDayNotBefore(0, now))!;

/** Dias de calendário até `until`: 0 = é hoje; negativo = vencido. */
export function manualPaidDaysLeft(until: number, now: number): number {
  return Math.round((until - todayMs(now)) / DAY_MS);
}

/** Vencido só a partir do dia SEGUINTE ao `until` (no próprio dia ainda está pago). */
export function manualPaidExpired(until: number | undefined, now: number): boolean {
  return until !== undefined && manualPaidDaysLeft(until, now) < 0;
}

/**
 * Marco a avisar agora: o mais recente já cruzado e ainda não avisado (não exige o dia exato, então um dia
 * perdido pelo cron não pula o marco). Vencido: no máximo 1 aviso a cada 7 dias, contados do último aviso do
 * dia do vencimento ou do lembrete anterior.
 */
export function manualPaidMarkDue(mp: Pick<ManualPaid, "until" | "notified">, now: number): ManualPaidMark | null {
  const left = manualPaidDaysLeft(mp.until, now);
  if (left > MANUAL_PAID_FIRST_NOTICE_DAYS) return null;
  const current: ManualPaidMark = left > 7 ? "d30" : left > 0 ? "d7" : left === 0 ? "due" : "overdue";
  const last = mp.notified;
  if (!last) return current;
  if (current === "overdue") {
    if (last.mark !== "due" && last.mark !== "overdue") return current;
    return (todayMs(now) - todayMs(last.at)) / DAY_MS >= OVERDUE_REMINDER_DAYS ? current : null;
  }
  return MANUAL_PAID_MARKS.indexOf(current) > MANUAL_PAID_MARKS.indexOf(last.mark) ? current : null;
}

/**
 * A org voltou a ter vínculo de cobrança no Asaas depois de o campo ser gravado: fim de ciclo no espelho ou
 * assinatura vinculada diferente da conferida como apagada. Sem id vinculado e sem ciclo = segue por fora.
 */
export function manualPaidBackOnAsaas(sub: {
  providerSubscriptionId?: string;
  currentPeriodEnd?: number;
  manualPaid?: { endedSubscriptionId?: string };
}): boolean {
  if (sub.currentPeriodEnd !== undefined) return true;
  return sub.providerSubscriptionId !== undefined && sub.providerSubscriptionId !== sub.manualPaid?.endedSubscriptionId;
}

/** Texto do e-mail ao dono: só nome da org (dígitos mascarados), data e valor. Nunca a nota nem dado do cliente. */
export function manualRenewalAlertText(input: { orgName: string; organizationId: string; until: number; amountCents?: number; backOnAsaas?: boolean; now: number }): {
  title: string;
  detail: string;
  howToFix: string;
  fallback: string;
} {
  const left = manualPaidDaysLeft(input.until, input.now);
  const day = formatDueDay(input.until);
  if (input.backOnAsaas) {
    return {
      title: "Conta já assina pelo Asaas: limpe o pago até manual",
      detail: `A org "${maskDigitRuns(input.orgName)}" está marcada como paga por fora até ${day}, mas já tem assinatura no Asaas. Não cobre por fora: o cliente pagaria duas vezes.`,
      howToFix:
        "Confira a assinatura no painel do Asaas e limpe o campo: npx convex run --prod opsBilling:internalSetManualPaidUntil " +
        `'{"organizationId":"${input.organizationId}","clear":true}' (dry run; para gravar, inclua "dryRun":false).`,
      fallback: "O campo não muda nada na conta: só gera este lembrete.",
    };
  }
  const when =
    left > 1 ? `vence em ${left} dias, em ${day}` : left === 1 ? `vence amanhã, ${day}` : left === 0 ? `vence hoje, ${day}` : `venceu em ${day}`;
  const amount = input.amountCents !== undefined ? ` Valor registrado: ${formatBrl(input.amountCents / 100)}.` : "";
  return {
    title: left < 0 ? "Renovação manual vencida" : "Renovação manual chegando",
    detail: `O plano pago por fora do Asaas da org "${maskDigitRuns(input.orgName)}" ${when}.${amount}`,
    howToFix:
      "Cobre o cliente por fora. Quando ele pagar, atualize a data: npx convex run --prod opsBilling:internalSetManualPaidUntil " +
      `'{"organizationId":"${input.organizationId}","until":"AAAA-MM-DD"}' (dry run; para gravar, inclua "dryRun":false). ` +
      'Se ele não vai renovar, limpe o campo com "clear":true no lugar de "until".',
    fallback: "Nada muda sozinho: a conta segue funcionando e o cliente não recebe aviso.",
  };
}

/**
 * A assinatura vinculada é a mesma que a op conferiu como apagada no Asaas (e não há troca pendente): não há o
 * que reler lá. Assinatura nova (id diferente) volta à vigia normal, mesmo com o campo ainda preenchido.
 */
export function manualPaidCoversEnded(sub: {
  providerSubscriptionId?: string;
  pendingUpgrade?: unknown;
  manualPaid?: { endedSubscriptionId?: string };
}): boolean {
  return (
    sub.providerSubscriptionId !== undefined &&
    sub.manualPaid?.endedSubscriptionId === sub.providerSubscriptionId &&
    sub.pendingUpgrade === undefined
  );
}

// ── Entrada e recusas da op ─────────────────────────────────────────────────

export const MANUAL_PAID_REFUSALS = [
  /** legacy, quiet (VIP) ou sem `billing`. */
  "excluded",
  /** Status diferente de `active`/`past_due`. */
  "not_paying",
  /** `until` ausente ou fora de "AAAA-MM-DD". */
  "invalid_date",
  "date_in_past",
  /** Mais de `MANUAL_PAID_MAX_YEARS` à frente (erro de digitação). */
  "date_too_far",
  "invalid_amount",
  "note_too_long",
  /** `clear:true` junto com `until`, `amountCents` ou `note`. */
  "clear_with_values",
  /** O espelho tem `currentPeriodEnd`: a assinatura cobra (ou cobrava até lá) pelo Asaas. */
  "period_end_set",
  /** Cancelamento, troca, upgrade, ajuste ou checkout pendente. */
  "pending_change",
  /** Assinatura relida no Asaas e ainda viva. */
  "live_subscription",
  /** Assinatura encerrada, mas com cobrança aberta: ao vencer, o webhook poria a org em atraso e avisaria o cliente. */
  "open_charges",
  /** Mais cobranças do que as lidas: não dá para afirmar que não há aberta. */
  "payments_truncated",
  /** A leitura no Asaas falhou: sem prova de que a assinatura acabou, não grava. */
  "api_error",
  /** O espelho mudou entre a leitura e a gravação. */
  "changed",
] as const;
export type ManualPaidRefusal = (typeof MANUAL_PAID_REFUSALS)[number];

export const MANUAL_PAID_NOTE_MAX = 200;
export const MANUAL_PAID_MAX_YEARS = 5;
/** R$ 1.000.000, o mesmo teto do resync do espelho. */
const MAX_AMOUNT_CENTS = 100_000_000;

export type ManualPaidInput = { until?: string; amountCents?: number; note?: string; clear?: boolean };
/** O que a op grava (sem `setAt`/`notified`, que a mutation preenche); `null` = limpar o campo. */
export type ManualPaidValue = { until: number; amountCents?: number; note?: string };

export function parseManualPaidInput(
  input: ManualPaidInput,
  now: number
): { ok: true; value: ManualPaidValue | null } | { ok: false; reason: ManualPaidRefusal } {
  if (input.clear === true) {
    return input.until !== undefined || input.amountCents !== undefined || input.note !== undefined
      ? { ok: false, reason: "clear_with_values" }
      : { ok: true, value: null };
  }
  const until = dayToMs(input.until);
  // Ida e volta: `Date.UTC` aceita 31/02 e devolve março.
  if (until === undefined || billingDayOf(until) !== input.until) return { ok: false, reason: "invalid_date" };
  const left = manualPaidDaysLeft(until, now);
  if (left < 0) return { ok: false, reason: "date_in_past" };
  if (left > MANUAL_PAID_MAX_YEARS * 366) return { ok: false, reason: "date_too_far" };
  const amount = input.amountCents;
  if (amount !== undefined && (!Number.isInteger(amount) || amount <= 0 || amount > MAX_AMOUNT_CENTS)) {
    return { ok: false, reason: "invalid_amount" };
  }
  const note = input.note?.trim();
  if (note !== undefined && note.length > MANUAL_PAID_NOTE_MAX) return { ok: false, reason: "note_too_long" };
  return { ok: true, value: { until, ...(amount !== undefined ? { amountCents: amount } : {}), ...(note ? { note } : {}) } };
}

/**
 * Recusas que só dependem do estado local (antes da API e de novo dentro da mutation). Limpar o campo só recusa
 * VIP: é justamente a saída de quem voltou a ter assinatura viva ou foi cancelado.
 */
export function manualPaidLocalRefusal(
  billing: { status?: string; quiet?: boolean } | undefined,
  sub: {
    currentPeriodEnd?: number;
    cancelAt?: number;
    scheduledChange?: unknown;
    pendingUpgrade?: unknown;
    pendingAdjustment?: unknown;
    pendingCheckout?: unknown;
  } | null,
  clear: boolean
): ManualPaidRefusal | null {
  if (billingWatchExcluded(billing)) return "excluded";
  if (clear) return null;
  if (billing?.status !== "active" && billing?.status !== "past_due") return "not_paying";
  if (!sub) return null;
  if (
    sub.cancelAt !== undefined ||
    sub.scheduledChange !== undefined ||
    sub.pendingUpgrade !== undefined ||
    sub.pendingAdjustment !== undefined ||
    sub.pendingCheckout !== undefined
  ) {
    return "pending_change";
  }
  return sub.currentPeriodEnd !== undefined ? "period_end_set" : null;
}
