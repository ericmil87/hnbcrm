/**
 * Upgrade justo (U1/U2/C1): cobrança avulsa do pró-rata na MESMA assinatura (lado da action). Estado e
 * conclusão em `convex/billingAdjust.ts`. Só `lib/asaasApi.ts` fala com o Asaas; o token do cartão nunca sai de lá.
 */
import { ConvexError } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import {
  AsaasError,
  createCardPaymentWithToken,
  createInvoicePayment,
  deletePayment,
  getPayment,
  listPaymentsByExternalReference,
  updateSubscription,
  type AsaasPayment,
} from "./asaasApi";
import { checkoutErrorFor } from "./asaasCheckout";
import { brazilDay } from "./checkoutPricing";
import { isPaidStatus } from "./billingInvoices";
import { newCheckoutNonce } from "./checkoutLink";
import {
  ADJUSTMENT_CARD_REFUSED,
  ADJUSTMENT_CARD_STALE_MS,
  ADJUSTMENT_INVOICE_TTL_MS,
  ADJUSTMENT_NO_TOKEN,
  ADJUSTMENT_PENDING,
  ADJUSTMENT_ABANDON_FAILED,
  RECONCILE_ADJUSTMENT_DELAYS_MS,
  adjustmentExternalReference,
  type Prorata,
} from "./prorata";
import { PLANS, type PlanKey } from "./plans";
import { subscriptionDescription } from "./subscriptionDescription";

export { RECONCILE_ADJUSTMENT_DELAYS_MS } from "./prorata";

const ASAAS_CYCLE = { monthly: "MONTHLY", yearly: "YEARLY" } as const;

/** Descrição do plano do ajuste: vai no MESMO PUT de valor/ciclo (v0.84.1). */
const describe = (p: { plan: PlanKey; cycle: "monthly" | "yearly"; groupsAddon: boolean; extraChannels: number }) =>
  subscriptionDescription({ plan: p.plan, cycle: p.cycle, groupsAddon: p.groupsAddon, extraChannels: p.extraChannels });

export type AdjustmentOutcome =
  /** Plano novo já vale (pagamento confirmado, ou pró-rata abaixo do mínimo sem cobrança). */
  | { outcome: "applied"; chargedCents: number }
  /** Fatura avulsa (Pix/boleto) criada: o plano troca quando ela for paga. */
  | { outcome: "invoice"; chargedCents: number; invoiceUrl: string | null }
  /** A cobrança ainda não voltou confirmada (ou a resposta se perdeu): webhook/conciliação concluem. */
  | { outcome: "processing"; chargedCents: number }
  /** O cartão recusou (400): nada mudou nem foi cobrado. `message` é a mensagem PT-BR para o cliente. */
  | { outcome: "declined"; chargedCents: 0; message: string };

function toLite(p: AsaasPayment) {
  return {
    id: p.id,
    subscription: p.subscription ?? null,
    status: p.status,
    value: p.value,
    dueDate: p.dueDate,
    invoiceUrl: p.invoiceUrl ?? null,
    billingType: p.billingType,
    paymentDate: p.paymentDate ?? p.confirmedDate ?? null,
    description: p.description ?? null,
    deleted: p.deleted === true,
  };
}

/**
 * Pede o upgrade no meio do ciclo. Quem chama já autorizou, conferiu travas (quiet/legacy, troca pendente,
 * fatura vencida) e calculou o pró-rata com o MESMO `evaluatePlanChange` da prévia.
 */
export async function runProrataAdjustment(
  ctx: ActionCtx,
  args: {
    organizationId: Id<"organizations">;
    providerSubscriptionId: string;
    providerCustomerId: string;
    method: "card" | "invoice";
    plan: PlanKey;
    cycle: "monthly" | "yearly";
    groupsAddon: boolean;
    extraChannels: number;
    monthlyBrl: number;
    chargeBrl: number;
    prorata: Prorata;
    /** Valor de cada cobrança que a ação leu (`orgSubscriptions.chargeCents`): a base do pró-rata não pode ter mudado. */
    fromChargeCents?: number;
    now: number;
  }
): Promise<AdjustmentOutcome> {
  const ref = adjustmentExternalReference(args.organizationId, newCheckoutNonce());
  const pending = {
    ref,
    method: args.method,
    plan: args.plan,
    cycle: args.cycle,
    groupsAddon: args.groupsAddon,
    extraChannels: args.extraChannels,
    monthlyCents: Math.round(args.monthlyBrl * 100),
    chargeCents: Math.round(args.chargeBrl * 100),
    amountCents: args.prorata.chargeNow ? args.prorata.amountCents : 0,
    daysLeft: args.prorata.daysLeft,
    cycleDays: args.prorata.cycleDays,
    createdAt: args.now,
  };
  // 1) Pedido gravado ANTES de qualquer chamada (duplo clique ou outra aba recusam aqui).
  await ctx.runMutation(internal.billingAdjust.internalSaveAdjustment, {
    organizationId: args.organizationId,
    pending,
    ...(args.fromChargeCents !== undefined ? { fromChargeCents: args.fromChargeCents } : {}),
  });

  // 2) Pró-rata abaixo do mínimo do cartão: aplica já e cobra o valor novo a partir do próximo ciclo.
  if (!args.prorata.chargeNow) {
    try {
      await updateSubscription(args.providerSubscriptionId, {
        value: args.chargeBrl,
        cycle: ASAAS_CYCLE[args.cycle],
        description: describe(pending),
        updatePendingPayments: true,
      });
    } catch (e) {
      // Recusado (4xx): o Asaas não mudou o valor; nada muda.
      if (e instanceof AsaasError && e.status >= 400 && e.status < 500) {
        await ctx.runMutation(internal.billingAdjust.internalClearAdjustment, { organizationId: args.organizationId, ref, reason: "failed" });
        throw checkoutErrorFor(e);
      }
      // Rede/5xx: o PUT pode ter valido. O pedido fica e a conciliação refaz o PUT (idempotente) e conclui.
      checkoutErrorFor(e);
      await scheduleReconcile(ctx, args.organizationId, ref, 0);
      return { outcome: "processing", chargedCents: 0 };
    }
    await ctx.runMutation(internal.billingAdjust.internalCompleteAdjustment, { organizationId: args.organizationId, ref });
    return { outcome: "applied", chargedCents: 0 };
  }

  // 3) Cobrança avulsa (cartão salvo ou fatura) com o ref como `externalReference`.
  const value = pending.amountCents / 100;
  const description = `HNBCRM · ajuste proporcional do upgrade (${PLANS[args.plan].label}, ${args.prorata.daysLeft} dias)`;
  const dueDate = brazilDay(args.now);
  let payment: AsaasPayment;
  try {
    payment =
      args.method === "card"
        ? await createCardPaymentWithToken({
            subscriptionId: args.providerSubscriptionId,
            customer: args.providerCustomerId,
            value,
            dueDate,
            description,
            externalReference: ref,
          })
        : await createInvoicePayment({ customer: args.providerCustomerId, value, dueDate, description, externalReference: ref });
  } catch (e) {
    // Recusa/validação (400/422): o Asaas não grava a cobrança. Nada muda.
    if (e instanceof AsaasError && (e.status === 400 || e.status === 422)) {
      const mapped = checkoutErrorFor(e); // loga rota, status e códigos (sem dados do cliente)
      await ctx.runMutation(internal.billingAdjust.internalClearAdjustment, { organizationId: args.organizationId, ref, reason: "refused" });
      if (args.method === "card") return { outcome: "declined", chargedCents: 0, message: ADJUSTMENT_CARD_REFUSED(pending.amountCents) };
      throw mapped;
    }
    // Sem token do mesmo cliente: nada foi cobrado.
    if (e instanceof AsaasError && e.status === 0 && /sem token/.test(e.message)) {
      checkoutErrorFor(e);
      await ctx.runMutation(internal.billingAdjust.internalClearAdjustment, { organizationId: args.organizationId, ref, reason: "failed" });
      throw new ConvexError(ADJUSTMENT_NO_TOKEN);
    }
    // Rede/5xx/tempo: não dá para saber se cobrou. O pedido fica e a conciliação confere pelo ref.
    checkoutErrorFor(e);
    await scheduleReconcile(ctx, args.organizationId, ref, 0);
    return { outcome: "processing", chargedCents: pending.amountCents };
  }
  await ctx.runMutation(internal.billingAdjust.internalRecordAdjustmentPayment, {
    organizationId: args.organizationId,
    ref,
    payment: toLite(payment),
  });
  await scheduleReconcile(ctx, args.organizationId, ref, 0);
  if (args.method === "invoice") {
    return { outcome: "invoice", chargedCents: pending.amountCents, invoiceUrl: payment.invoiceUrl ?? null };
  }
  // Caminho rápido do cartão: relê e conclui já (o webhook e a conciliação são idempotentes pelo ref).
  let result: FinalizeResult;
  try {
    result = await finalizeAdjustment(ctx, { organizationId: args.organizationId, ref });
  } catch {
    result = "waiting";
  }
  return result === "completed"
    ? { outcome: "applied", chargedCents: pending.amountCents }
    : { outcome: "processing", chargedCents: pending.amountCents };
}

async function scheduleReconcile(ctx: ActionCtx, organizationId: Id<"organizations">, ref: string, step: number): Promise<void> {
  await ctx.scheduler.runAfter(RECONCILE_ADJUSTMENT_DELAYS_MS[step], internal.billingAdjust.internalReconcileAdjustment, {
    organizationId,
    ref,
    step: step + 1,
  });
}

export type FinalizeResult = "completed" | "cleared" | "waiting" | "stale";

/**
 * Conclui o ajuste a partir do pagamento RELIDO (nunca do corpo do webhook nem do retorno da criação):
 * pago = PUT do valor novo na assinatura (`updatePendingPayments: true`, só DEPOIS do pagamento) e conclusão;
 * recusado/estornado/apagado = encerra sem mudar nada; fatura vencida/expirada = apaga a cobrança e encerra;
 * sem cobrança achada pelo ref depois do prazo = encerra (nada foi cobrado). PUT falhou = lança (quem chama
 * tenta de novo; o plano só troca com o valor do Asaas certo).
 */
export async function finalizeAdjustment(
  ctx: ActionCtx,
  args: { organizationId: Id<"organizations">; ref: string }
): Promise<FinalizeResult> {
  const state = await ctx.runQuery(internal.billingAdjust.internalAdjustmentState, { organizationId: args.organizationId });
  if (!state || state.pending.ref !== args.ref) return "stale";
  const { pending } = state;
  const now = Date.now();
  // Sem cobrança (pró-rata abaixo do mínimo): a ação caiu entre o PUT e a conclusão. Refaz o PUT
  // (mesmo valor, idempotente) e conclui; nunca encerra como falha um upgrade que não cobra nada.
  if (pending.amountCents === 0) {
    if (!state.providerSubscriptionId) throw new Error("assinatura ausente para o PUT do ajuste");
    await updateSubscription(state.providerSubscriptionId, {
      value: pending.chargeCents / 100,
      cycle: ASAAS_CYCLE[pending.cycle],
      description: describe(pending),
      updatePendingPayments: true,
    });
    const done = await ctx.runMutation(internal.billingAdjust.internalCompleteAdjustment, { organizationId: args.organizationId, ref: args.ref });
    return done === "completed" ? "completed" : "stale";
  }
  let payment: AsaasPayment | null = null;
  if (pending.paymentId) {
    try {
      payment = await getPayment(pending.paymentId);
    } catch (e) {
      if (!(e instanceof AsaasError && e.status === 404)) throw e;
    }
  } else {
    const found = (await listPaymentsByExternalReference(args.ref)).filter((p) => p.externalReference === args.ref);
    payment = found.find((p) => isPaidStatus(p.status)) ?? found.find((p) => !p.deleted) ?? found[0] ?? null;
    if (payment) {
      await ctx.runMutation(internal.billingAdjust.internalRecordAdjustmentPayment, {
        organizationId: args.organizationId,
        ref: args.ref,
        payment: toLite(payment),
      });
    }
  }
  const age = now - pending.createdAt;
  if (!payment) {
    const ttl = pending.method === "card" ? ADJUSTMENT_CARD_STALE_MS : ADJUSTMENT_INVOICE_TTL_MS;
    if (age < ttl) return "waiting";
    await ctx.runMutation(internal.billingAdjust.internalClearAdjustment, { organizationId: args.organizationId, ref: args.ref, reason: "failed" });
    return "cleared";
  }
  if (payment.externalReference && payment.externalReference !== args.ref) return "stale";
  const lite = toLite(payment);
  if (isPaidStatus(payment.status) && payment.deleted !== true) {
    if (!state.providerSubscriptionId) throw new Error("assinatura ausente para o PUT do ajuste");
    await updateSubscription(state.providerSubscriptionId, {
      value: pending.chargeCents / 100,
      cycle: ASAAS_CYCLE[pending.cycle],
      description: describe(pending),
      updatePendingPayments: true,
    });
    const done = await ctx.runMutation(internal.billingAdjust.internalCompleteAdjustment, {
      organizationId: args.organizationId,
      ref: args.ref,
      payment: lite,
    });
    return done === "completed" ? "completed" : "stale";
  }
  const status = payment.status ?? "";
  if (payment.deleted === true || status === "REFUNDED" || status === "REFUND_REQUESTED" || status === "CHARGEBACK_REQUESTED") {
    await ctx.runMutation(internal.billingAdjust.internalClearAdjustment, {
      organizationId: args.organizationId,
      ref: args.ref,
      reason: status.startsWith("REFUND") ? "refunded" : "failed",
      payment: lite,
    });
    return "cleared";
  }
  // Cartão em análise de risco do Asaas: não é recusa; espera o desfecho (webhook/conciliação/cron diário).
  if (status === "AWAITING_RISK_ANALYSIS") return "waiting";
  if (status === "OVERDUE" || (pending.method === "invoice" && age >= ADJUSTMENT_INVOICE_TTL_MS) || (pending.method === "card" && age >= ADJUSTMENT_CARD_STALE_MS && status !== "PENDING")) {
    try {
      await deletePayment(payment.id);
    } catch {
      return "waiting"; // não conseguiu apagar: tenta de novo antes de encerrar (não deixa fatura viva sem pedido)
    }
    await ctx.runMutation(internal.billingAdjust.internalClearAdjustment, {
      organizationId: args.organizationId,
      ref: args.ref,
      reason: pending.method === "card" ? "refused" : "expired",
      payment: { ...lite, deleted: true },
    });
    return "cleared";
  }
  return "waiting";
}

/**
 * Cancelar ou reembolsar com um ajuste aberto (M2): a fatura avulsa ainda não paga é apagada no Asaas e o
 * pedido encerrado, e a ação segue. Recusa só quando não dá para encerrar com segurança: cobrança de
 * CARTÃO do ajuste em andamento, fatura já paga (o webhook conclui) ou falha ao apagar.
 */
export async function abandonOpenAdjustment(ctx: ActionCtx, organizationId: Id<"organizations">): Promise<void> {
  const state = await ctx.runQuery(internal.billingAdjust.internalAdjustmentState, { organizationId });
  if (!state) return;
  const { pending } = state;
  if (pending.method === "card") throw new ConvexError(ADJUSTMENT_PENDING);
  let payment: AsaasPayment | null = null;
  try {
    if (pending.paymentId) payment = await getPayment(pending.paymentId);
    else {
      const found = (await listPaymentsByExternalReference(pending.ref)).filter((p) => p.externalReference === pending.ref);
      payment = found.find((p) => isPaidStatus(p.status)) ?? found.find((p) => !p.deleted) ?? null;
    }
  } catch (e) {
    if (!(e instanceof AsaasError && e.status === 404)) throw new ConvexError(ADJUSTMENT_ABANDON_FAILED);
  }
  if (payment && isPaidStatus(payment.status) && payment.deleted !== true) throw new ConvexError(ADJUSTMENT_PENDING);
  if (payment && payment.deleted !== true) {
    try {
      await deletePayment(payment.id);
    } catch {
      throw new ConvexError(ADJUSTMENT_ABANDON_FAILED);
    }
  }
  await ctx.runMutation(internal.billingAdjust.internalClearAdjustment, {
    organizationId,
    ref: pending.ref,
    reason: "abandoned",
    ...(payment ? { payment: { ...toLite(payment), deleted: true } } : {}),
  });
}
