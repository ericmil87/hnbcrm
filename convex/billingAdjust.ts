/**
 * Upgrade justo (U1/U2/C1, 08/12/2026): estado da cobrança avulsa do pró-rata na MESMA assinatura.
 * `temp/asaas-cartao-recorrente/PLANO-UPGRADE-JUSTO-CANAIS.md` e `docs/architecture/billing.md`.
 *
 * Máquina: `pendingAdjustment` é gravado ANTES de chamar o Asaas (ref `upg:<org>:<nonce>` = `externalReference`
 * da cobrança). O plano só troca com o pagamento RELIDO CONFIRMED/RECEIVED e depois do PUT de valor
 * (`updatePendingPayments: true`) na assinatura; recusa = nada muda. Quem conclui: a própria ação (caminho
 * rápido), o webhook PAYMENT_* sem assinatura (achado pelo ref) e a conciliação agendada/cron. Todos passam
 * por `finalizeAdjustment` (`lib/asaasAdjust.ts`) e terminam em `internalCompleteAdjustment`, idempotente pelo ref.
 */
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, internalMutation, internalQuery } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { requirePermission } from "./lib/auth";
import { applySubscriptionChange, type OrgBillingInput } from "./lib/entitlementsOps";
import { upsertInvoiceFromPayment } from "./lib/billingInvoices";
import { notifyBillingAdmins } from "./lib/billingNotify";
import { formatBrl } from "./lib/aiSpend";
import { PLANS } from "./lib/plans";
import { lockAfterPlanChange } from "./lib/planChange";
import { ADJUSTMENT_BASE_CHANGED, ADJUSTMENT_PENDING, brlOfCents } from "./lib/prorata";
import { paymentLiteValidator } from "./billingAsaas";
import { finalizeAdjustment, RECONCILE_ADJUSTMENT_DELAYS_MS } from "./lib/asaasAdjust";

const planKeyValidator = v.union(v.literal("essencial"), v.literal("profissional"), v.literal("escala"), v.literal("empresa"));
const cycleValidator = v.union(v.literal("monthly"), v.literal("yearly"));

export const pendingAdjustmentValidator = v.object({
  ref: v.string(),
  method: v.union(v.literal("card"), v.literal("invoice")),
  plan: planKeyValidator,
  cycle: cycleValidator,
  groupsAddon: v.boolean(),
  extraChannels: v.number(),
  monthlyCents: v.number(),
  chargeCents: v.number(),
  amountCents: v.number(),
  daysLeft: v.number(),
  cycleDays: v.number(),
  createdAt: v.number(),
  paymentId: v.optional(v.string()),
  paidAt: v.optional(v.number()),
});

const adjustmentStateValidator = v.union(
  v.null(),
  v.object({
    organizationId: v.id("organizations"),
    pending: pendingAdjustmentValidator,
    providerSubscriptionId: v.union(v.string(), v.null()),
    providerCustomerId: v.union(v.string(), v.null()),
  })
);

async function subOf(ctx: QueryCtx | MutationCtx, organizationId: Id<"organizations">): Promise<Doc<"orgSubscriptions"> | null> {
  return await ctx.db
    .query("orgSubscriptions")
    .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
    .first();
}

function stateOf(sub: Doc<"orgSubscriptions">) {
  if (!sub.pendingAdjustment) return null;
  return {
    organizationId: sub.organizationId,
    pending: { ...sub.pendingAdjustment },
    providerSubscriptionId: sub.providerSubscriptionId ?? null,
    providerCustomerId: sub.providerCustomerId ?? null,
  };
}

/**
 * Grava o pedido ANTES de chamar o Asaas (`settings:manage`). Recusa se já há outro ajuste (duplo clique ou
 * outra aba: nunca duas cobranças) ou se a assinatura mudou no meio (cancelamento, troca de forma de pagamento).
 */
export const internalSaveAdjustment = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    pending: pendingAdjustmentValidator,
    /** `chargeCents` que a ação leu: se mudou até aqui (webhook, outra aba), o pró-rata está velho. */
    fromChargeCents: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const member = await requirePermission(ctx, args.organizationId, "settings", "manage");
    const sub = await subOf(ctx, args.organizationId);
    if (!sub?.providerSubscriptionId) throw new ConvexError("Para trocar de plano você precisa de uma assinatura ativa.");
    if (sub.pendingAdjustment) throw new ConvexError(ADJUSTMENT_PENDING);
    if (args.fromChargeCents !== undefined && sub.chargeCents !== args.fromChargeCents) throw new ConvexError(ADJUSTMENT_BASE_CHANGED);
    if (sub.cancelAt !== undefined || sub.pendingCheckout || sub.pendingUpgrade) {
      throw new ConvexError("Conclua ou cancele a troca em andamento antes de trocar de plano.");
    }
    await applySubscriptionChange(ctx, {
      organizationId: args.organizationId,
      patch: { subscription: { pendingAdjustment: args.pending, pendingAdjustmentRef: args.pending.ref, checkoutStartedAt: undefined } },
      source: "checkout",
      reason: `Ajuste de plano iniciado (${PLANS[args.pending.plan].label}, diferença proporcional ${brlOfCents(args.pending.amountCents)} de ${args.pending.daysLeft} dias)`,
      actor: member._id,
      severity: "medium",
    });
    return null;
  },
});

/** Estado do ajuste da org (sistema: conciliação e ações depois da autorização). */
export const internalAdjustmentState = internalQuery({
  args: { organizationId: v.id("organizations") },
  returns: adjustmentStateValidator,
  handler: async (ctx, args) => {
    const sub = await subOf(ctx, args.organizationId);
    return sub ? stateOf(sub) : null;
  },
});

/** Webhook da cobrança avulsa (sem assinatura): acha o ajuste pelo ref RELIDO no pagamento (índice espelho). */
export const internalAdjustmentByRef = internalQuery({
  args: { ref: v.string() },
  returns: adjustmentStateValidator,
  handler: async (ctx, args) => {
    const sub = await ctx.db
      .query("orgSubscriptions")
      .withIndex("by_pending_adjustment_ref", (q) => q.eq("pendingAdjustmentRef", args.ref))
      .first();
    if (!sub || sub.pendingAdjustment?.ref !== args.ref) return null;
    return stateOf(sub);
  },
});

/** Org da fatura já espelhada de um pagamento (ajuste concluído; evento tardio só atualiza a fatura). */
export const internalAdjustmentInvoiceOrg = internalQuery({
  args: { paymentId: v.string() },
  returns: v.union(v.id("organizations"), v.null()),
  handler: async (ctx, args) => {
    const inv = await ctx.db
      .query("billingInvoices")
      .withIndex("by_provider_payment_id", (q) => q.eq("providerPaymentId", args.paymentId))
      .first();
    return inv && inv.kind === "addon_proration" ? inv.organizationId : null;
  },
});

const ADJUSTMENT_DESCRIPTION = "Ajuste proporcional do upgrade";

/** Espelha a cobrança avulsa em `billingInvoices` ("Ajuste proporcional do upgrade") e grava o id no pendente. */
export const internalRecordAdjustmentPayment = internalMutation({
  args: { organizationId: v.id("organizations"), ref: v.string(), payment: paymentLiteValidator },
  returns: v.null(),
  handler: async (ctx, args) => {
    const now = Date.now();
    await upsertInvoiceFromPayment(ctx, {
      organizationId: args.organizationId,
      payment: { ...args.payment, description: ADJUSTMENT_DESCRIPTION },
      now,
      kind: "addon_proration",
    });
    const sub = await subOf(ctx, args.organizationId);
    const pending = sub?.pendingAdjustment;
    if (!pending || pending.ref !== args.ref || pending.paymentId === args.payment.id) return null;
    await applySubscriptionChange(ctx, {
      organizationId: args.organizationId,
      patch: { subscription: { pendingAdjustment: { ...pending, paymentId: args.payment.id } } },
      source: "checkout",
      reason: "Cobrança do ajuste de plano criada no Asaas",
      audit: "none",
    });
    return null;
  },
});

/** Só o espelho da fatura (evento tardio de ajuste já concluído/encerrado: reembolso, exclusão). */
export const internalMirrorAdjustmentPayment = internalMutation({
  args: { organizationId: v.id("organizations"), payment: paymentLiteValidator },
  returns: v.null(),
  handler: async (ctx, args) => {
    await upsertInvoiceFromPayment(ctx, {
      organizationId: args.organizationId,
      payment: { ...args.payment, description: ADJUSTMENT_DESCRIPTION },
      now: Date.now(),
      kind: "addon_proration",
    });
    return null;
  },
});

/**
 * Conclui o ajuste (idempotente pelo ref): plano, canais e add-on novos valem já; a assinatura passa a cobrar
 * o valor novo (o PUT já foi feito por quem chama). `payment` ausente = pró-rata abaixo do mínimo (sem cobrança).
 * Ator sistema (`source:"webhook"`): o pagamento confirmado relido (ou o PUT confirmado, sem cobrança) decide.
 */
export const internalCompleteAdjustment = internalMutation({
  args: { organizationId: v.id("organizations"), ref: v.string(), payment: v.optional(paymentLiteValidator) },
  returns: v.union(v.literal("completed"), v.literal("stale")),
  handler: async (ctx, args) => {
    const now = Date.now();
    const org = await ctx.db.get(args.organizationId);
    const sub = await subOf(ctx, args.organizationId);
    const pending = sub?.pendingAdjustment;
    if (!org || !sub || !pending || pending.ref !== args.ref) return "stale";
    if (args.payment) {
      await upsertInvoiceFromPayment(ctx, {
        organizationId: args.organizationId,
        payment: { ...args.payment, description: ADJUSTMENT_DESCRIPTION },
        now,
        kind: "addon_proration",
      });
    }
    const { updatedAt: _u, cardGraceUntil: _g, ...rest } = org.billing ?? { status: "legacy" as const, updatedAt: 0 };
    void _u;
    void _g;
    const current: OrgBillingInput = rest;
    const groups = pending.plan === "essencial" && pending.groupsAddon;
    const addons =
      pending.plan === "essencial" ? { ...(current.addons ?? {}), groups } : current.addons ? { ...current.addons, groups: undefined } : undefined;
    const priceLock = lockAfterPlanChange(current.priceLock, current.plan, pending.plan);
    const planChanged = current.plan !== pending.plan;
    await applySubscriptionChange(ctx, {
      organizationId: args.organizationId,
      patch: {
        billing: { ...current, plan: pending.plan, extraChannels: pending.extraChannels, ...(addons ? { addons } : {}), priceLock },
        subscription: {
          chargeCents: pending.chargeCents,
          basePriceCents: pending.monthlyCents,
          addons: { groupsAddon: groups, extraChannels: pending.extraChannels },
          // A troca agendada (se havia) perdeu o sentido: o valor no Asaas agora é o do plano novo.
          scheduledChange: undefined,
          pendingAdjustment: undefined,
          pendingAdjustmentRef: undefined,
        },
      },
      source: "webhook",
      reason: args.payment
        ? `Upgrade com diferença proporcional paga (${brlOfCents(pending.amountCents)}, ${pending.daysLeft} de ${pending.cycleDays} dias): ${PLANS[pending.plan].label}, ${pending.extraChannels} canal(is) extra(s)`
        : `Upgrade aplicado sem cobrança agora (diferença proporcional ${brlOfCents(pending.amountCents)} abaixo do mínimo de R$ 5,00): ${PLANS[pending.plan].label}, ${pending.extraChannels} canal(is) extra(s)`,
      severity: "high",
    });
    if (args.payment) {
      await notifyBillingAdmins(ctx, {
        organizationId: args.organizationId,
        type: "plan_payment_received",
        data: {
          planLabel: PLANS[pending.plan].label,
          ...(args.payment.value !== undefined ? { amountBrl: formatBrl(args.payment.value) } : {}),
          paymentMethod: pending.method === "card" ? "card" : "invoice",
        },
        dedupeKey: `plan_payment_received:${args.payment.id}`,
      });
    }
    await notifyBillingAdmins(ctx, {
      organizationId: args.organizationId,
      type: "plan_changed",
      data: { planLabel: planChanged ? PLANS[pending.plan].label : `${PLANS[pending.plan].label} (${pending.extraChannels} canal(is) extra(s))` },
      dedupeKey: `plan_changed:${args.ref}`,
    });
    return "completed";
  },
});

/** Encerra o ajuste sem trocar nada (recusa, expirou, falhou antes de cobrar). Fatura aberta vira cancelada. */
export const internalClearAdjustment = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    ref: v.string(),
    reason: v.union(v.literal("refused"), v.literal("expired"), v.literal("failed"), v.literal("refunded"), v.literal("abandoned")),
    payment: v.optional(paymentLiteValidator),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const now = Date.now();
    const sub = await subOf(ctx, args.organizationId);
    const pending = sub?.pendingAdjustment;
    if (args.payment) {
      await upsertInvoiceFromPayment(ctx, {
        organizationId: args.organizationId,
        payment: { ...args.payment, description: ADJUSTMENT_DESCRIPTION },
        now,
        kind: "addon_proration",
      });
    }
    if (!pending || pending.ref !== args.ref) return null;
    if (pending.paymentId && !args.payment) {
      const inv = await ctx.db
        .query("billingInvoices")
        .withIndex("by_provider_payment_id", (q) => q.eq("providerPaymentId", pending.paymentId))
        .first();
      if (inv && inv.organizationId === args.organizationId && (inv.status === "pending" || inv.status === "overdue")) {
        await ctx.db.patch(inv._id, { status: "canceled", updatedAt: now });
      }
    }
    const label = {
      refused: `o cartão recusou a cobrança de ${brlOfCents(pending.amountCents)}`,
      expired: "a fatura do ajuste não foi paga a tempo",
      failed: "nenhuma cobrança foi feita",
      refunded: "a cobrança do ajuste foi estornada",
      abandoned: "a fatura do ajuste foi apagada pelo cancelamento ou reembolso",
    }[args.reason];
    await applySubscriptionChange(ctx, {
      organizationId: args.organizationId,
      patch: { subscription: { pendingAdjustment: undefined, pendingAdjustmentRef: undefined } },
      source: "checkout",
      reason: `Ajuste de plano não concluído: ${label}. O plano não mudou.`,
      severity: args.reason === "refused" ? "medium" : "high",
    });
    return null;
  },
});

/**
 * Conciliação agendada (a ação caiu depois de cobrar, webhook perdido, fatura não paga). Token anti-zumbi = ref.
 * Backoff `RECONCILE_ADJUSTMENT_DELAYS_MS`; esgotado, o cron diário continua olhando.
 */
export const internalReconcileAdjustment = internalAction({
  args: { organizationId: v.id("organizations"), ref: v.string(), step: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    let outcome: string;
    try {
      outcome = await finalizeAdjustment(ctx, { organizationId: args.organizationId, ref: args.ref });
    } catch {
      outcome = "error";
    }
    if ((outcome === "waiting" || outcome === "error") && args.step < RECONCILE_ADJUSTMENT_DELAYS_MS.length) {
      await ctx.scheduler.runAfter(RECONCILE_ADJUSTMENT_DELAYS_MS[args.step], internal.billingAdjust.internalReconcileAdjustment, {
        organizationId: args.organizationId,
        ref: args.ref,
        step: args.step + 1,
      });
    }
    return null;
  },
});


/**
 * Reembolso abortado (B1): o estorno de uma cobrança do ajuste falhou ANTES do principal; nada foi cancelado.
 * Audit high pela porta e o marcador `adjustmentRefundIssue` (relatório) até um reembolso concluir.
 */
export const internalRecordAdjustmentRefundFailure = internalMutation({
  args: { organizationId: v.id("organizations"), failedPaymentIds: v.array(v.string()), refundedPaymentIds: v.array(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const member = await requirePermission(ctx, args.organizationId, "settings", "manage");
    await applySubscriptionChange(ctx, {
      organizationId: args.organizationId,
      patch: { subscription: { adjustmentRefundIssue: { at: Date.now(), paymentIds: args.failedPaymentIds } } },
      source: "checkout",
      reason:
        `Reembolso NÃO concluído: o estorno de ${args.failedPaymentIds.length} cobrança(s) do ajuste de plano falhou ` +
        `(${args.refundedPaymentIds.length} já estornada(s)). Nada foi cancelado; o cliente pode tentar de novo.`,
      actor: member._id,
      severity: "high",
    });
    return null;
  },
});
