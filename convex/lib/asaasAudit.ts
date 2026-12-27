/**
 * Auditoria local × Asaas da assinatura (P2.2, N8), PURA. Compara o espelho `orgSubscriptions` (+ status
 * da org) com a assinatura e as cobranças relidas no Asaas e devolve divergências com códigos fixos.
 * Só detecta: quem chama (`opsBilling.internalAsaasAuditSubscriptions`) nunca escreve nada.
 *
 * Valores em centavos; datas como dia de calendário "AAAA-MM-DD" (as do Asaas já são; as locais, gravadas
 * em meia-noite UTC, saem por `billingDayOf`). Nada de id do Asaas, e-mail, documento ou link aqui.
 */
import type { Doc } from "../_generated/dataModel";
import { billingDayNotBefore, billingDayOf, periodEndAfter } from "./billingPeriod";
import { dayToMs } from "./billingInvoices";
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
  /** Org marcada como paga por fora (`manualPaid`) com a assinatura VIVA no Asaas: risco de cobrar duas vezes. */
  "manual_paid_with_live_subscription",
  /** Informativo: o "pago até" manual já passou. */
  "manual_paid_expired",
] as const;
export type AuditCode = (typeof AUDIT_CODES)[number];

/** Achados que só informam: sozinhos não tornam a linha `divergent`. */
const INFO_CODES: ReadonlySet<AuditCode> = new Set<AuditCode>(["manual_paid_expired"]);
export const isDivergent = (findings: readonly AuditFinding[]): boolean => findings.some((f) => !INFO_CODES.has(f.code));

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
  /** "Pago até" manual (`lib/manualPaid.ts`): plano pago por fora da assinatura. `day` = "AAAA-MM-DD". */
  manualPaid?: { day: string; expired: boolean };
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

/** Cobranças ainda não pagas que podem vencer (ou já venceram); apagada não conta. */
export function openChargeCount(payments: readonly AuditRemotePayment[]): number {
  return payments.filter((p) => p.deleted !== true && OPEN_FOR_DATE.has(p.status ?? "")).length;
}

/** Achados que só dependem do espelho local (valem também quando a leitura do Asaas falhou). */
export function localOnlyFindings(local: AuditLocal): AuditFinding[] {
  const out: AuditFinding[] = [];
  if (local.manualPaid) {
    // Pago por fora: não há valor nem ciclo da assinatura para espelhar.
    if (paying(local.status) && local.manualPaid.expired) out.push(finding("manual_paid_expired", local.manualPaid.day, null));
    return out;
  }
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
    // Com `manualPaid` é o esperado: o plano foi pago por fora.
    if (paying(local.status) && local.cancelAt === undefined && !local.manualPaid) {
      const remoteState =
        remote.kind === "not_found" ? "not_found" : remote.subscription.deleted ? "deleted" : (remote.subscription.status ?? null);
      out.push(finding("subscription_missing", local.status ?? null, remoteState));
    }
    return out;
  }
  const sub = remote.subscription;
  const payments = remote.payments.filter((p) => p.deleted !== true);
  if (local.manualPaid) out.push(finding("manual_paid_with_live_subscription", local.manualPaid.day, sub.status ?? null));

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

// ── Correção do espelho (op `internalAsaasResyncSubscriptionMirror`), PURA ──
// Só `chargeCents` e `currentPeriodEnd`, uma org por vez, com o operador rodando. Tudo que não é "o Asaas
// mudou valor/data da MESMA assinatura em dia" recusa (fail-closed): é caso manual, não de resync.

export const RESYNC_REFUSALS = [
  /** legacy, quiet (VIP) ou sem `billing`. */
  "excluded",
  /** Atraso se resolve pelo pagamento, nunca por resync. */
  "past_due",
  /** Qualquer status diferente de `active` (trial, read_only, canceled). */
  "not_active",
  /** Provedor diferente do Asaas ou sem `providerSubscriptionId`. */
  "no_subscription",
  /** `cancelAt`, `scheduledChange`, `pendingUpgrade`, `pendingAdjustment` ou `pendingCheckout`. */
  "pending_change",
  /** Cobrança de cartão recusada em aberto (`cardIssue`): resolve-se pelo pagamento. */
  "card_issue",
  /** `paymentStatus` diferente de `ok` (inclusive ausente). */
  "payment_status",
  /** 404, `deleted` ou status diferente de ACTIVE no Asaas. */
  "subscription_gone",
  "overdue_open",
  "cycle_mismatch",
  "payment_method_mismatch",
  /**
   * Cobrança paga no Asaas que o webhook ainda faria o ciclo andar: vencimento a partir do alvo ou do fim
   * local, ou vencimento + 1 ciclo depois do fim local. Caso manual.
   */
  "paid_unprocessed",
  /** Sem valor na assinatura ou sem data (nenhuma aberta e sem `nextDueDate`). */
  "no_target",
  /** A cobrança aberta mais cedo tem valor diferente da assinatura (valor mudado sem atualizar a cobrança gerada). */
  "open_value_mismatch",
  "target_in_past",
  /** Mais cobranças do que as lidas: não dá para afirmar que não há vencida. */
  "payments_truncated",
  "api_error",
  /** O espelho (ou o plano) mudou entre a leitura e a gravação (outra escrita no meio). */
  "changed",
  /** O alvo recebido pela mutation é inválido (valor fora de faixa, data fora da meia-noite UTC ou no passado). */
  "invalid_target",
] as const;
export type ResyncRefusal = (typeof RESYNC_REFUSALS)[number];

/** Espelho mínimo para decidir (tipo estrutural: esta lib não cita a tabela; guard `entitlementsPort`). */
export type ResyncLocalSub = {
  billingProvider?: "manual" | "asaas";
  providerSubscriptionId?: string;
  cancelAt?: number;
  scheduledChange?: unknown;
  pendingUpgrade?: unknown;
  pendingAdjustment?: unknown;
  pendingCheckout?: unknown;
  cardIssue?: unknown;
  paymentStatus?: string;
};

/** Recusas que só dependem do estado local (valem antes da API e de novo dentro da mutation). */
export function resyncLocalRefusal(
  billing: { status?: string; quiet?: boolean } | undefined,
  sub: ResyncLocalSub | null
): ResyncRefusal | null {
  if (billingWatchExcluded(billing)) return "excluded";
  if (billing?.status === "past_due") return "past_due";
  if (billing?.status !== "active") return "not_active";
  if (!sub || sub.billingProvider !== "asaas" || !sub.providerSubscriptionId) return "no_subscription";
  if (
    sub.cancelAt !== undefined ||
    sub.scheduledChange !== undefined ||
    sub.pendingUpgrade !== undefined ||
    sub.pendingAdjustment !== undefined ||
    sub.pendingCheckout !== undefined
  ) {
    return "pending_change";
  }
  if (sub.cardIssue !== undefined) return "card_issue";
  if (sub.paymentStatus !== "ok") return "payment_status";
  return null;
}

/** Teto do `chargeCents` aceito pela gravação (R$ 1.000.000, o mesmo teto da trava de preço das ops). */
export const RESYNC_MAX_CHARGE_CENTS = 100_000_000;
const DAY_MS_RESYNC = 24 * 60 * 60 * 1000;

/**
 * Validação do alvo DENTRO da mutation (não confia no que a action mandou): `chargeCents` inteiro em
 * (0, teto]; `currentPeriodEnd` em meia-noite UTC e não antes de hoje (dia de Brasília).
 */
export function resyncTargetValid(after: { chargeCents: number; currentPeriodEnd: number }, now: number): boolean {
  const c = after.chargeCents;
  const end = after.currentPeriodEnd;
  if (!Number.isInteger(c) || c <= 0 || c > RESYNC_MAX_CHARGE_CENTS) return false;
  if (!Number.isInteger(end) || end % DAY_MS_RESYNC !== 0) return false;
  return billingDayNotBefore(end, now) === billingDayOf(end);
}

export type ResyncMirror = { chargeCents: number | null; currentPeriodEnd: number | null };
/** Cobrança aberta mais cedo (para o operador ver no dry run): centavos e dia "AAAA-MM-DD". */
export type ResyncOpenCharge = { cents: number | null; day: string };
export type ResyncPlan =
  | { ok: false; reason: ResyncRefusal; open?: ResyncOpenCharge | null }
  | {
      ok: true;
      before: ResyncMirror;
      after: { chargeCents: number; currentPeriodEnd: number };
      wouldChange: boolean;
      open: ResyncOpenCharge | null;
    };

/** Abertas para a data alvo (OVERDUE recusa antes). */
const OPEN_FOR_TARGET = new Set(["PENDING", "AWAITING_RISK_ANALYSIS"]);

/**
 * Alvo do espelho a partir da assinatura e das cobranças RELIDAS: `chargeCents` = valor da assinatura em
 * centavos (mesmo `Math.round(value * 100)` do webhook); `currentPeriodEnd` = meia-noite UTC do vencimento da
 * cobrança aberta mais cedo (PENDING/AWAITING_RISK_ANALYSIS, por `dueDate`, nunca pela posição) ou, sem
 * aberta, do `nextDueDate` da assinatura. Recusa (fail-closed) assinatura apagada/inativa, cobrança vencida,
 * ciclo/forma divergentes (ausentes contam como divergentes), cobrança paga ainda não refletida e alvo antes
 * de hoje (dia de Brasília).
 */
export function resyncMirrorPlan(
  local: {
    chargeCents?: number;
    currentPeriodEnd?: number;
    billingCycle?: "monthly" | "yearly" | "quarterly";
    paymentMethod?: "card" | "invoice";
  },
  remote: AuditRemote,
  now: number
): ResyncPlan {
  if (remote.kind !== "found" || remoteSubscriptionGone(remote)) return { ok: false, reason: "subscription_gone" };
  const sub = remote.subscription;
  const payments = remote.payments.filter((p) => p.deleted !== true);
  if (payments.some((p) => p.status === "OVERDUE")) return { ok: false, reason: "overdue_open" };
  if (sub.cycle !== CYCLE_TO_ASAAS[local.billingCycle ?? "monthly"]) return { ok: false, reason: "cycle_mismatch" };
  if (sub.billingType === undefined) return { ok: false, reason: "payment_method_mismatch" };
  const remoteMethod = sub.billingType === "CREDIT_CARD" ? "card" : "invoice";
  if (remoteMethod !== (local.paymentMethod === "card" ? "card" : "invoice")) return { ok: false, reason: "payment_method_mismatch" };

  const chargeCents = cents(sub.value);
  // Aberta mais cedo por vencimento (nunca pela posição na lista).
  let openest: { cents: number | null; day: string } | null = null;
  for (const p of payments) {
    if (!OPEN_FOR_TARGET.has(p.status ?? "")) continue;
    const d = day(p.dueDate);
    if (d !== null && (openest === null || d < openest.day)) openest = { cents: cents(p.value), day: d };
  }
  const targetDay = openest?.day ?? day(sub.nextDueDate);
  const targetMs = targetDay !== null ? dayToMs(targetDay) : undefined;
  if (chargeCents === null || chargeCents <= 0 || targetDay === null || targetMs === undefined) {
    return { ok: false, reason: "no_target", open: openest };
  }
  // A cobrança já gerada é o que o Asaas vai cobrar e o que o aviso "cobrança a caminho" anuncia: valor
  // diferente do da assinatura (ou ausente) = alguém mudou o valor sem atualizar a cobrança. Caso manual.
  if (openest !== null && openest.cents !== chargeCents) return { ok: false, reason: "open_value_mismatch", open: openest };
  if (billingDayNotBefore(targetMs, now) !== targetDay) return { ok: false, reason: "target_in_past", open: openest };

  const before: ResyncMirror = { chargeCents: local.chargeCents ?? null, currentPeriodEnd: local.currentPeriodEnd ?? null };
  const after = { chargeCents, currentPeriodEnd: targetMs };
  // Espelho já no alvo: nada a gravar (idempotente). A checagem de pagamento abaixo compara com o fim local,
  // que depois de um resync que recuou a data é o próprio alvo, e recusaria a 2ª rodada sem motivo.
  if (before.chargeCents === after.chargeCents && before.currentPeriodEnd === after.currentPeriodEnd) {
    return { ok: true, before, after, wouldChange: false, open: openest };
  }

  // Paga no Asaas que o webhook ainda faria o ciclo andar (ou que perdeu o evento): vencimento no alvo ou depois,
  // no fim local ou depois, ou vencimento + 1 ciclo além do fim local (regra do `nextPaidPeriod`). Mexer agora
  // faria o pagamento parecer "de ciclo anterior" e sumir o recibo.
  const localEndDay = local.currentPeriodEnd !== undefined ? billingDayOf(local.currentPeriodEnd) : null;
  const floor = localEndDay !== null && localEndDay < targetDay ? localEndDay : targetDay;
  const advancesPeriod = (dueDay: string | null): boolean => {
    if (dueDay === null) return false;
    if (dueDay >= floor) return true;
    const dueMs = dayToMs(dueDay);
    return local.currentPeriodEnd !== undefined && dueMs !== undefined && periodEndAfter(dueMs, local.billingCycle) > local.currentPeriodEnd;
  };
  if (payments.some((p) => PAID.has(p.status ?? "") && advancesPeriod(day(p.dueDate)))) {
    return { ok: false, reason: "paid_unprocessed", open: openest };
  }

  return { ok: true, before, after, wouldChange: true, open: openest };
}
