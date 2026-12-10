/**
 * Auditoria local × Asaas da assinatura (P2.2, N8), PURA. Compara o espelho `orgSubscriptions` (+ status
 * da org) com a assinatura e as cobranças relidas no Asaas e devolve divergências com códigos fixos.
 * Só detecta: quem chama (`opsBilling.internalAsaasAuditSubscriptions`) nunca escreve nada.
 *
 * Valores em centavos; datas como dia de calendário "AAAA-MM-DD" (as do Asaas já são; as locais, gravadas
 * em meia-noite UTC, saem por `billingDayOf`). Nada de id do Asaas, e-mail, documento ou link aqui.
 */
import { billingDayOf } from "./billingPeriod";
import { trialEndOf } from "./entitlements";
import { billingWatchExcluded } from "./platformSentinel";

/**
 * Teste com assinatura vinculada (P2.3, N3; o relatório completa com "nenhuma fatura de assinatura paga"):
 * `expired` = `read_only` vinda do teste (o cron só muda o status e `trialEndsAt` fica) ou `trial` já vencido
 * (o cron ainda não rodou); `valid` = `trial` em vigor. Fim do teste pela MESMA regra do resolve e do cron
 * (`trialEndOf`). legacy/quiet/sem billing = `null` (nunca marcadas). Só leitura.
 */
export function unpaidTrialSubscription(
  billing: { status?: string; quiet?: boolean; trialEndsAt?: number; cardGraceUntil?: number } | undefined,
  linked: boolean,
  now: number
): "expired" | "valid" | null {
  if (!linked || billingWatchExcluded(billing) || !billing) return null;
  const end = trialEndOf(billing);
  if (end === undefined) return null;
  if (billing.status === "read_only") return "expired";
  if (billing.status === "trial") return end <= now ? "expired" : "valid";
  return null;
}

export const AUDIT_CODES = [
  "subscription_missing",
  "value_mismatch",
  "charge_cents_missing",
  "cycle_mismatch",
  "payment_method_mismatch",
  "next_due_mismatch",
  "open_charge_value_mismatch",
  "overdue_open",
  "period_end_missing",
] as const;
export type AuditCode = (typeof AUDIT_CODES)[number];

/** Um lado da comparação: centavos, dia "AAAA-MM-DD", ciclo/forma normalizados ou ausente. */
export type AuditSide = number | string | null;
export type AuditFinding = { code: AuditCode; local: AuditSide; remote: AuditSide; dueDay: string | null };

export type AuditLocal = {
  /** `organizations.billing.status`. */
  status: string | undefined;
  cancelAt?: number;
  chargeCents?: number;
  billingCycle?: "monthly" | "yearly" | "quarterly";
  paymentMethod?: "card" | "invoice";
  currentPeriodEnd?: number;
  paymentStatus?: "ok" | "pending" | "overdue";
  /** Downgrade/troca de ciclo agendada: o PUT de valor/ciclo no Asaas já foi feito na hora do pedido. */
  scheduledChange?: { cycle: "monthly" | "yearly"; chargeCents: number; effectiveAt: number };
  /** Upgrade justo em andamento: depois do pagamento o PUT leva a assinatura a `chargeCents` dele. */
  pendingAdjustment?: { chargeCents: number };
};

export type AuditRemotePayment = { status?: string; dueDate?: string; value?: number; deleted?: boolean };
export type AuditRemote =
  | { kind: "not_found" }
  | {
      kind: "found";
      subscription: { status?: string; deleted?: boolean; value?: number; cycle?: string; billingType?: string; nextDueDate?: string };
      payments: readonly AuditRemotePayment[];
    };

const CYCLE_TO_ASAAS = { monthly: "MONTHLY", yearly: "YEARLY", quarterly: "QUARTERLY" } as const;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

const cents = (brl: number | undefined): number | null =>
  typeof brl === "number" && Number.isFinite(brl) ? Math.round(brl * 100) : null;
const day = (s: string | undefined): string | null => (typeof s === "string" && DAY_RE.test(s.slice(0, 10)) ? s.slice(0, 10) : null);
const paying = (status: string | undefined) => status === "active" || status === "past_due";

/** Assinatura que não existe mais no Asaas: 404, `deleted:true` ou status diferente de ACTIVE (INACTIVE/EXPIRED). */
export function remoteSubscriptionGone(remote: AuditRemote): boolean {
  if (remote.kind === "not_found") return true;
  const s = remote.subscription;
  return s.deleted === true || (s.status !== undefined && s.status !== "ACTIVE");
}

/**
 * Valores aceitos para a assinatura no Asaas. `scheduledChange`: o PUT de valor já foi feito, vale só o novo.
 * `pendingAdjustment`: antes do pagamento vale o atual; depois do PUT, o do ajuste (ambos aceitos).
 */
function acceptedSubscriptionValues(local: AuditLocal): number[] {
  if (local.scheduledChange) return [local.scheduledChange.chargeCents];
  const out: number[] = [];
  if (local.chargeCents !== undefined) out.push(local.chargeCents);
  if (local.pendingAdjustment) out.push(local.pendingAdjustment.chargeCents);
  return out;
}

/**
 * Valores aceitos para uma cobrança PENDING. Com troca agendada, a cobrança que vence a partir de `effectiveAt`
 * já sai no valor novo (o PUT foi com `updatePendingPayments:true`); antes disso aceita os dois.
 */
function acceptedChargeValues(local: AuditLocal, dueDay: string | null): number[] {
  const sc = local.scheduledChange;
  if (sc) {
    if (dueDay !== null && dueDay >= billingDayOf(sc.effectiveAt)) return [sc.chargeCents];
    return local.chargeCents !== undefined ? [local.chargeCents, sc.chargeCents] : [sc.chargeCents];
  }
  return acceptedSubscriptionValues(local);
}

/** Cobrança aberta no Asaas (não paga, não apagada). */
function isOpen(p: AuditRemotePayment): boolean {
  return p.deleted !== true && (p.status === "PENDING" || p.status === "OVERDUE");
}

export function auditSubscription(local: AuditLocal, remote: AuditRemote): AuditFinding[] {
  const out: AuditFinding[] = [];
  const push = (code: AuditCode, l: AuditSide, r: AuditSide, dueDay: string | null = null) =>
    out.push({ code, local: l, remote: r, dueDay });

  if (paying(local.status) && local.chargeCents === undefined) push("charge_cents_missing", null, null);
  if (paying(local.status) && local.currentPeriodEnd === undefined) push("period_end_missing", null, null);

  if (remote.kind === "not_found" || remoteSubscriptionGone(remote)) {
    // Sumiu no Asaas com a org pagando e sem cancelamento agendado: o espelho diz que cobra, o Asaas não cobra.
    if (paying(local.status) && local.cancelAt === undefined) {
      const remoteState =
        remote.kind === "not_found" ? "not_found" : remote.subscription.deleted ? "deleted" : (remote.subscription.status ?? null);
      push("subscription_missing", local.status ?? null, remoteState);
    }
    return out;
  }
  const sub = remote.subscription;
  const payments = remote.payments.filter((p) => p.deleted !== true);

  const accepted = acceptedSubscriptionValues(local);
  const remoteValue = cents(sub.value);
  if (accepted.length > 0 && remoteValue !== null && !accepted.includes(remoteValue)) {
    push("value_mismatch", accepted[0]!, remoteValue);
  }

  const localCycle = local.scheduledChange?.cycle ?? local.billingCycle;
  const expectedCycle = localCycle ? CYCLE_TO_ASAAS[localCycle] : null;
  if (sub.cycle !== undefined && expectedCycle !== sub.cycle) push("cycle_mismatch", expectedCycle, sub.cycle);

  // `paymentMethod` ausente = fatura; no Asaas só CREDIT_CARD é cartão recorrente (UNDEFINED/BOLETO/PIX = fatura).
  if (sub.billingType !== undefined) {
    const localMethod = local.paymentMethod === "card" ? "card" : "invoice";
    const remoteMethod = sub.billingType === "CREDIT_CARD" ? "card" : "invoice";
    if (localMethod !== remoteMethod) push("payment_method_mismatch", localMethod, remoteMethod);
  }

  // Próxima cobrança: a aberta de vencimento mais cedo (nunca pela posição na lista). Sem nenhuma aberta,
  // o `nextDueDate` da assinatura (o Asaas ainda não gerou a do fim do ciclo).
  if (local.currentPeriodEnd !== undefined) {
    const openDays = payments.filter(isOpen).map((p) => day(p.dueDate)).filter((d): d is string => d !== null).sort();
    const remoteNext = openDays[0] ?? day(sub.nextDueDate);
    const localEnd = billingDayOf(local.currentPeriodEnd);
    if (remoteNext !== null && remoteNext !== localEnd) push("next_due_mismatch", localEnd, remoteNext);
  }

  for (const p of payments) {
    if (p.status !== "PENDING") continue;
    const dueDay = day(p.dueDate);
    const okValues = acceptedChargeValues(local, dueDay);
    const v = cents(p.value);
    if (okValues.length > 0 && v !== null && !okValues.includes(v)) push("open_charge_value_mismatch", okValues[0]!, v, dueDay);
  }

  if (local.status === "active" && local.paymentStatus !== "overdue") {
    for (const p of payments) {
      if (p.status !== "OVERDUE") continue;
      push("overdue_open", local.paymentStatus ?? null, cents(p.value), day(p.dueDate));
    }
  }

  return out;
}
