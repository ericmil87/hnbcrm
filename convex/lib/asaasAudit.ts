/**
 * Auditoria local × Asaas da assinatura (P2.2, N8), PURA. Compara o espelho `orgSubscriptions` (+ status
 * da org) com a assinatura e as cobranças relidas no Asaas e devolve divergências com códigos fixos.
 * Só detecta: quem chama (`opsBilling.internalAsaasAuditSubscriptions`) nunca escreve nada.
 *
 * Valores em centavos; datas como dia de calendário "AAAA-MM-DD" (as do Asaas já são; as locais, gravadas
 * em meia-noite UTC, saem por `billingDayOf`). Nada de id do Asaas, e-mail, documento ou link aqui.
 */
import type { Doc } from "../_generated/dataModel";
import { billingDayOf } from "./billingPeriod";
import { priceCheckout } from "./checkoutPricing";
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

/**
 * Valor de CADA cobrança depois do repreço do fim da trava de fundador, enquanto o espelho não acompanhou.
 * `internalRecordReprice` grava só `basePriceCents`/`priceLockedUntil`; `chargeCents` só muda no próximo
 * pagamento. Mesmo cálculo de `repriceAfterLockExpiry` (`priceCheckout` com a trava vencida, avaliado em
 * `until`, sem relógio). `null` quando o caso não está em vigor: nada reprecificado, trava trocada/removida
 * depois (o `until` tratado não é o da trava atual), Empresa, ciclo fora de mensal/anual, ou `chargeCents`
 * já igual ao valor reprecificado.
 */
export function repricedChargeCents(
  billing: Pick<NonNullable<Doc<"organizations">["billing"]>, "plan" | "extraChannels" | "priceLock"> | undefined,
  /** Campos do espelho da assinatura (tipo estrutural: esta lib pura não cita a tabela; guard `entitlementsPort`). */
  sub: {
    priceLockedUntil?: number;
    billingCycle?: "monthly" | "yearly" | "quarterly";
    addons?: { groupsAddon?: boolean };
    chargeCents?: number;
  }
): number | null {
  const lock = billing?.priceLock;
  if (!billing || !lock || lock.kind !== "founder" || lock.until === undefined) return null;
  if (sub.priceLockedUntil === undefined || sub.priceLockedUntil !== lock.until) return null;
  if (!billing.plan || billing.plan === "empresa") return null;
  if (sub.billingCycle !== "monthly" && sub.billingCycle !== "yearly") return null;
  const priced = priceCheckout({
    plan: billing.plan,
    cycle: sub.billingCycle,
    groupsAddon: sub.addons?.groupsAddon === true && billing.plan === "essencial",
    billing: { plan: billing.plan, extraChannels: billing.extraChannels, priceLock: lock },
    now: lock.until,
  });
  if (!priced.ok) return null;
  const cents = Math.round(priced.price.chargeBrl * 100);
  return cents === sub.chargeCents ? null : cents;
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
  /** Org pagante com provedor Asaas, sem cancelamento e SEM assinatura vinculada (só leitura local). */
  "subscription_unlinked",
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
  /** Upgrade justo em andamento: depois do pagamento o PUT leva a assinatura a `chargeCents`/`cycle` dele. */
  pendingAdjustment?: { chargeCents: number; cycle: "monthly" | "yearly" };
  /** Upgrade/troca por assinatura nova aguardando pagamento: a antiga pode ter o vencimento adiado (`pushOldDueDate`). */
  pendingUpgrade?: boolean;
  /** Repreço do fim da trava em vigor (`repricedChargeCents`): o Asaas já cobra este valor, o espelho ainda não. */
  repricedChargeCents?: number;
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
/** Abertas para a DATA da próxima cobrança (cartão em análise de risco ainda não foi cobrado). */
const OPEN_FOR_DATE = new Set(["PENDING", "OVERDUE", "AWAITING_RISK_ANALYSIS"]);
/** Pagas no Asaas (o webhook pode ainda não ter processado: assunto da sentinela, não da auditoria). */
const PAID = new Set(["CONFIRMED", "RECEIVED", "RECEIVED_IN_CASH"]);

const cents = (brl: number | undefined): number | null =>
  typeof brl === "number" && Number.isFinite(brl) ? Math.round(brl * 100) : null;
const day = (s: string | undefined): string | null => (typeof s === "string" && DAY_RE.test(s.slice(0, 10)) ? s.slice(0, 10) : null);
const paying = (status: string | undefined) => status === "active" || status === "past_due";
const finding = (code: AuditCode, local: AuditSide, remote: AuditSide, dueDay: string | null = null): AuditFinding => ({
  code,
  local,
  remote,
  dueDay,
});

/** Assinatura que não existe mais no Asaas: 404, `deleted:true` ou status diferente de ACTIVE (INACTIVE/EXPIRED). */
export function remoteSubscriptionGone(remote: AuditRemote): boolean {
  if (remote.kind === "not_found") return true;
  const s = remote.subscription;
  return s.deleted === true || (s.status !== undefined && s.status !== "ACTIVE");
}

/** Achados que só dependem do espelho local (valem também quando a leitura do Asaas falhou). */
export function localOnlyFindings(local: AuditLocal): AuditFinding[] {
  const out: AuditFinding[] = [];
  if (paying(local.status) && local.chargeCents === undefined) out.push(finding("charge_cents_missing", null, null));
  if (paying(local.status) && local.currentPeriodEnd === undefined) out.push(finding("period_end_missing", null, null));
  return out;
}

/**
 * Valores aceitos para a assinatura no Asaas. `scheduledChange`: o PUT de valor já foi feito, vale só o novo.
 * `pendingAdjustment`: antes do pagamento vale o atual; depois do PUT, o do ajuste (ambos aceitos). Repreço do
 * fim da trava em vigor: o valor de tabela também (o espelho só acompanha no próximo pagamento).
 */
function acceptedSubscriptionValues(local: AuditLocal): number[] {
  if (local.scheduledChange) return [local.scheduledChange.chargeCents];
  const out: number[] = [];
  // Repreço em vigor: `internalRecordReprice` só grava depois de o PUT dar certo, então a ASSINATURA já está no
  // valor de tabela; o `chargeCents` antigo nela é divergência real.
  if (local.repricedChargeCents !== undefined) out.push(local.repricedChargeCents);
  else if (local.chargeCents !== undefined) out.push(local.chargeCents);
  if (local.pendingAdjustment) out.push(local.pendingAdjustment.chargeCents);
  return out;
}

/**
 * Cobranças abertas sem troca agendada: as da assinatura + o `chargeCents` antigo quando o repreço está em vigor
 * (as geradas antes dele ficam no valor antigo, PUT com `updatePendingPayments:false`).
 */
function acceptedOpenChargeValues(local: AuditLocal): number[] {
  const out = acceptedSubscriptionValues(local);
  if (local.repricedChargeCents !== undefined && local.chargeCents !== undefined) out.push(local.chargeCents);
  return out;
}

/**
 * Valores aceitos para uma cobrança aberta. Com troca agendada, a cobrança que vence a partir de `effectiveAt`
 * já sai no valor novo (o PUT foi com `updatePendingPayments:true`); antes disso aceita os dois.
 */
function acceptedChargeValues(local: AuditLocal, dueDay: string | null): number[] {
  const sc = local.scheduledChange;
  if (sc) {
    if (dueDay !== null && dueDay >= billingDayOf(sc.effectiveAt)) return [sc.chargeCents];
    return local.chargeCents !== undefined ? [local.chargeCents, sc.chargeCents] : [sc.chargeCents];
  }
  return acceptedOpenChargeValues(local);
}

/** Ciclos aceitos: o agendado (PUT feito) ou o atual (ausente = mensal, como `periodEndAfter`) + o do ajuste. */
function acceptedCycles(local: AuditLocal): string[] {
  if (local.scheduledChange) return [CYCLE_TO_ASAAS[local.scheduledChange.cycle]];
  const out: string[] = [CYCLE_TO_ASAAS[local.billingCycle ?? "monthly"]];
  if (local.pendingAdjustment) out.push(CYCLE_TO_ASAAS[local.pendingAdjustment.cycle]);
  return out;
}

export function auditSubscription(local: AuditLocal, remote: AuditRemote): AuditFinding[] {
  const out = localOnlyFindings(local);

  if (remote.kind === "not_found" || remoteSubscriptionGone(remote)) {
    // Sumiu no Asaas com a org pagando e sem cancelamento agendado: o espelho diz que cobra, o Asaas não cobra.
    if (paying(local.status) && local.cancelAt === undefined) {
      const remoteState =
        remote.kind === "not_found" ? "not_found" : remote.subscription.deleted ? "deleted" : (remote.subscription.status ?? null);
      out.push(finding("subscription_missing", local.status ?? null, remoteState));
    }
    return out;
  }
  const sub = remote.subscription;
  const payments = remote.payments.filter((p) => p.deleted !== true);

  const accepted = acceptedSubscriptionValues(local);
  const remoteValue = cents(sub.value);
  if (accepted.length > 0 && remoteValue !== null && !accepted.includes(remoteValue)) {
    out.push(finding("value_mismatch", accepted[0]!, remoteValue));
  }

  const cycles = acceptedCycles(local);
  if (sub.cycle !== undefined && !cycles.includes(sub.cycle)) out.push(finding("cycle_mismatch", cycles[0]!, sub.cycle));

  // `paymentMethod` ausente = fatura; no Asaas só CREDIT_CARD é cartão recorrente (UNDEFINED/BOLETO/PIX = fatura).
  if (sub.billingType !== undefined) {
    const localMethod = local.paymentMethod === "card" ? "card" : "invoice";
    const remoteMethod = sub.billingType === "CREDIT_CARD" ? "card" : "invoice";
    if (localMethod !== remoteMethod) out.push(finding("payment_method_mismatch", localMethod, remoteMethod));
  }

  // Próxima cobrança: a aberta de vencimento mais cedo (nunca pela posição na lista); sem nenhuma aberta, o
  // `nextDueDate` da assinatura (o Asaas ainda não gerou a do fim do ciclo). Não compara com upgrade/troca
  // por assinatura nova pendente (o fluxo antigo adia a antiga) nem quando a cobrança do fim do ciclo já está
  // paga no Asaas e o webhook ainda não a processou (isso a sentinela vigia).
  if (local.currentPeriodEnd !== undefined && !local.pendingUpgrade) {
    const localEnd = billingDayOf(local.currentPeriodEnd);
    const paidAtEnd = payments.some((p) => PAID.has(p.status ?? "") && day(p.dueDate) === localEnd);
    if (!paidAtEnd) {
      const openDays = payments
        .filter((p) => OPEN_FOR_DATE.has(p.status ?? ""))
        .map((p) => day(p.dueDate))
        .filter((d): d is string => d !== null)
        .sort();
      const remoteNext = openDays[0] ?? day(sub.nextDueDate);
      if (remoteNext !== null && remoteNext !== localEnd) out.push(finding("next_due_mismatch", localEnd, remoteNext));
    }
  }

  for (const p of payments) {
    if (p.status !== "PENDING" && p.status !== "OVERDUE") continue;
    const dueDay = day(p.dueDate);
    const okValues = acceptedChargeValues(local, dueDay);
    const v = cents(p.value);
    if (okValues.length > 0 && v !== null && !okValues.includes(v)) out.push(finding("open_charge_value_mismatch", okValues[0]!, v, dueDay));
  }

  if (local.status === "active" && local.paymentStatus !== "overdue") {
    for (const p of payments) {
      if (p.status !== "OVERDUE") continue;
      out.push(finding("overdue_open", local.paymentStatus ?? null, cents(p.value), day(p.dueDate)));
    }
  }

  return out;
}
