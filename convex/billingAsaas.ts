/**
 * Cobrança pelo Asaas: funções INTERNAS (nenhuma pública). O checkout (`billing.startCheckout`)
 * e as ops chamam estas para ler contexto, carimbar a tentativa e gravar o resultado; o webhook
 * (`billingHttp.ts`) ingere e processa eventos aqui. A API do Asaas só é tocada por
 * `lib/asaasApi.ts`. A org nunca vem do corpo do evento: é resolvida relendo o pagamento.
 *
 * PII (documento, e-mail financeiro) mora em `orgSubscriptions`, nunca em log nem em audit.
 */
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, internalMutation, internalQuery } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { requireAccountWithEmail, requirePermission } from "./lib/auth";
import { applySubscriptionChange, setBillingStatus, type OrgBillingInput } from "./lib/entitlementsOps";
import { cancelOpenInvoicesForSubscription, dayToMs, invoiceStatusOf, isPaidStatus, upsertInvoiceFromPayment } from "./lib/billingInvoices";
import { noteInvoiceStatusTransition } from "./lib/platformStats";
import {
  AsaasError,
  cancelSubscription,
  configureCustomerNotifications,
  getPayment,
  listSubscriptionPayments,
  refundPayment,
  getSubscription,
  isAsaasEnabled,
  updateSubscriptionValue,
  isPaymentReceivedEvent,
  type AsaasPayment,
  type AsaasSubscription,
} from "./lib/asaasApi";
import { repriceAfterLockExpiry } from "./lib/lockExpiry";
import { resolveEntitlements, trialEndOf } from "./lib/entitlements";
import { pauseCampaignsForReadOnly, rearmScheduledMessagesForOrg } from "./billingCron";
import { notifyBillingAdmins } from "./lib/billingNotify";
import { formatBrl } from "./lib/aiSpend";
import { PLANS } from "./lib/plans";
import { lockAfterPlanChange } from "./lib/planChange";
import { firstPaidInvoice, paidSubscriptionCount } from "./lib/refund";
import { formatDueDay, nextPaidPeriod, PAST_DUE_GRACE_DAYS, periodEndAfter, resolvePeriod } from "./lib/billingPeriod";
import {
  CHECKOUT_ORPHAN,
  CONFIRM_THROTTLE_MS,
  RECONCILE_DELAYS_MS,
  checkoutAbandoned,
  matchSubscription,
  nextReconcileDelay,
  parseCheckoutExternalReference,
} from "./lib/checkoutLink";
import { linkCheckoutSubscription, type LinkOutcome } from "./lib/cardCheckout";
import { CEP_RATE_LIMITS, cepRateKey } from "./lib/cepLookup";
import { evaluateFixedWindow } from "./lib/onboardingBudget";
import { billingAddressValidator } from "./schema";
import { finalizeAdjustment } from "./lib/asaasAdjust";
import { isAdjustmentReference, UPG_ORPHAN } from "./lib/prorata";
import { currentPlanAddons, expectedSubscriptionDescription } from "./lib/subscriptionDescription";
import { syncSubscriptionDescription } from "./lib/asaasDescription";
import { selfCheckoutRefusalFor } from "./lib/checkoutPricing";
import { platformAlert } from "./lib/platformAlert";
import {
  billingWatchExcluded,
  CARD_REFUSED_ALERT_KIND,
  CARD_REFUSED_ALERT_THROTTLE_MS,
  cardRefusedAlertText,
} from "./lib/platformSentinel";

const planKeyValidator = v.union(v.literal("essencial"), v.literal("profissional"), v.literal("escala"), v.literal("empresa"));
const CHECKOUT_COOLDOWN_MS = 60_000;

const pendingCheckoutValidator = v.object({
  checkoutId: v.string(),
  kind: v.union(v.literal("new"), v.literal("switch"), v.literal("upgrade"), v.literal("reactivate")),
  plan: planKeyValidator,
  cycle: v.union(v.literal("monthly"), v.literal("yearly")),
  groupsAddon: v.boolean(),
  monthlyCents: v.number(),
  valueCents: v.number(),
  nextDueDate: v.string(),
  nonce: v.string(),
  createdAt: v.number(),
  expiresAt: v.number(),
  lastConfirmAt: v.optional(v.number()),
});

export const paymentLiteValidator = v.object({
  id: v.string(),
  subscription: v.optional(v.union(v.string(), v.null())),
  status: v.optional(v.string()),
  value: v.optional(v.number()),
  dueDate: v.optional(v.string()),
  invoiceUrl: v.optional(v.union(v.string(), v.null())),
  billingType: v.optional(v.string()),
  paymentDate: v.optional(v.union(v.string(), v.null())),
  description: v.optional(v.union(v.string(), v.null())),
  deleted: v.optional(v.boolean()),
});

// ── Checkout ────────────────────────────────────────────────────────────────

/** Contexto do checkout (settings:manage + conta com e-mail). Sem documento nem e-mail na saída. */
export const internalCheckoutContext = internalQuery({
  args: { organizationId: v.id("organizations") },
  returns: v.object({
    orgName: v.string(),
    quiet: v.boolean(),
    status: v.union(v.string(), v.null()),
    plan: v.union(planKeyValidator, v.null()),
    trialEndsAt: v.union(v.number(), v.null()),
    extraChannels: v.number(),
    priceLock: v.union(
      v.null(),
      v.object({
        kind: v.union(v.literal("founder"), v.literal("frozen")),
        monthlyBrl: v.optional(v.number()),
        discountPct: v.optional(v.number()),
        until: v.optional(v.number()),
      })
    ),
    providerSubscriptionId: v.union(v.string(), v.null()),
    /** Cliente do Asaas já existente (P1: o endereço dele pré-preenche o checkout). Só id. */
    providerCustomerId: v.optional(v.union(v.string(), v.null())),
    /** Cartão recorrente: checkout ainda aberto (substituído/cancelado por um novo checkout). */
    pendingCheckoutId: v.union(v.string(), v.null()),
    pendingCheckout: v.union(v.null(), pendingCheckoutValidator),
  }),
  handler: async (ctx, args) => {
    await requirePermission(ctx, args.organizationId, "settings", "manage");
    await requireAccountWithEmail(ctx);
    const org = await ctx.db.get(args.organizationId);
    if (!org) throw new ConvexError("Organização não encontrada");
    const sub = await ctx.db
      .query("orgSubscriptions")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .first();
    return {
      orgName: org.name,
      quiet: org.billing?.quiet === true,
      status: org.billing?.status ?? null,
      plan: org.billing?.plan ?? null,
      trialEndsAt: org.billing?.trialEndsAt ?? null,
      extraChannels: org.billing?.extraChannels ?? 0,
      priceLock: org.billing?.priceLock ? { ...org.billing.priceLock } : null,
      // Cancelada por nós (cancelAt/reembolso): já não existe no Asaas, não é "assinatura anterior".
      providerSubscriptionId: sub?.cancelAt !== undefined ? null : (sub?.providerSubscriptionId ?? null),
      providerCustomerId: sub?.providerCustomerId ?? null,
      pendingCheckoutId: sub?.pendingCheckoutId ?? null,
      pendingCheckout: sub?.pendingCheckout ? { ...sub.pendingCheckout } : null,
    };
  },
});

/** Mesmo contexto do checkout, SEM sessão: só para as ops (`internal*` rodadas pelo operador). */
export const internalCheckoutContextOps = internalQuery({
  args: { organizationId: v.id("organizations") },
  returns: v.object({
    orgName: v.string(),
    quiet: v.boolean(),
    status: v.union(v.string(), v.null()),
    plan: v.union(planKeyValidator, v.null()),
    trialEndsAt: v.union(v.number(), v.null()),
    extraChannels: v.number(),
    priceLock: v.union(
      v.null(),
      v.object({
        kind: v.union(v.literal("founder"), v.literal("frozen")),
        monthlyBrl: v.optional(v.number()),
        discountPct: v.optional(v.number()),
        until: v.optional(v.number()),
      })
    ),
    providerSubscriptionId: v.union(v.string(), v.null()),
    providerCustomerId: v.optional(v.union(v.string(), v.null())),
    pendingCheckoutId: v.union(v.string(), v.null()),
    pendingCheckout: v.union(v.null(), pendingCheckoutValidator),
  }),
  handler: async (ctx, args) => {
    const org = await ctx.db.get(args.organizationId);
    if (!org) throw new ConvexError("Organização não encontrada");
    const sub = await ctx.db
      .query("orgSubscriptions")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .first();
    return {
      orgName: org.name,
      quiet: org.billing?.quiet === true,
      status: org.billing?.status ?? null,
      plan: org.billing?.plan ?? null,
      trialEndsAt: org.billing?.trialEndsAt ?? null,
      extraChannels: org.billing?.extraChannels ?? 0,
      priceLock: org.billing?.priceLock ? { ...org.billing.priceLock } : null,
      // Cancelada por nós (cancelAt/reembolso): já não existe no Asaas, não é "assinatura anterior".
      providerSubscriptionId: sub?.cancelAt !== undefined ? null : (sub?.providerSubscriptionId ?? null),
      providerCustomerId: sub?.providerCustomerId ?? null,
      pendingCheckoutId: sub?.pendingCheckoutId ?? null,
      pendingCheckout: sub?.pendingCheckout ? { ...sub.pendingCheckout } : null,
    };
  },
});

/**
 * Anti duplo clique: carimba a tentativa (60 s) pela porta; uma segunda dentro da janela é recusada.
 * Devolve o carimbo para `withCheckoutLock` (`lib/checkoutLock.ts`) soltá-lo se a tentativa falhar.
 */
export const internalBeginCheckout = internalMutation({
  args: { organizationId: v.id("organizations") },
  returns: v.object({ startedAt: v.number() }),
  handler: async (ctx, args) => {
    const member = await requirePermission(ctx, args.organizationId, "settings", "manage");
    await requireAccountWithEmail(ctx);
    const now = Date.now();
    const sub = await ctx.db
      .query("orgSubscriptions")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .first();
    if (sub?.checkoutStartedAt !== undefined && now - sub.checkoutStartedAt < CHECKOUT_COOLDOWN_MS) {
      throw new ConvexError("Já estamos criando a sua assinatura. Aguarde alguns segundos e tente de novo.");
    }
    await applySubscriptionChange(ctx, {
      organizationId: args.organizationId,
      patch: { subscription: { checkoutStartedAt: now } },
      source: "checkout",
      reason: "Início do checkout",
      actor: member._id,
      audit: "none",
    });
    return { startedAt: now };
  },
});

/**
 * Solta a trava de uma tentativa que FALHOU sem efeito no Asaas (`withCheckoutLock`). Só apaga o carimbo
 * se ainda for o desta tentativa: o de outra aba (ou já limpo por uma gravação de sucesso) fica.
 */
export const internalReleaseCheckout = internalMutation({
  args: { organizationId: v.id("organizations"), startedAt: v.number() },
  returns: v.object({ released: v.boolean() }),
  handler: async (ctx, args) => {
    const sub = await ctx.db
      .query("orgSubscriptions")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .first();
    if (!sub || sub.checkoutStartedAt !== args.startedAt) return { released: false };
    await applySubscriptionChange(ctx, {
      organizationId: args.organizationId,
      patch: { subscription: { checkoutStartedAt: undefined } },
      source: "checkout",
      reason: "Checkout falhou: trava liberada",
      audit: "none",
    });
    return { released: true };
  },
});

/**
 * Busca de CEP (T3): `settings:manage` + conta com e-mail e limite de taxa por pessoa e por org (janela
 * fixa em `authEmailThrottle`, chave `cep-lookup user:<id>`/`org:<id>`; a poda diária já existente apaga as
 * janelas velhas). Estourado não incrementa. Nada do CEP é gravado.
 */
export const internalBeginCepLookup = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    /** M5: só autoriza (Asaas/flag desligados ou CEP inválido): não gasta a cota. */
    authOnly: v.optional(v.boolean()),
  },
  returns: v.object({ allowed: v.boolean(), reason: v.optional(v.union(v.literal("quiet"), v.literal("rate_limited"))) }),
  handler: async (ctx, args) => {
    const member = await requirePermission(ctx, args.organizationId, "settings", "manage");
    await requireAccountWithEmail(ctx);
    if (args.authOnly === true) return { allowed: false };
    // VIP/`quiet` não paga no cartão sozinho (D11) e `legacy` não assina sozinha (10/12/2026): a busca nem sai
    // daqui. Mesma regra do `startCheckout` (`selfCheckoutRefusalFor`); o motivo segue `quiet` (o cliente vê `unavailable`).
    const billing = (await ctx.db.get(args.organizationId))?.billing;
    if (selfCheckoutRefusalFor({ status: billing?.status ?? null, quiet: billing?.quiet === true })) return { allowed: false, reason: "quiet" as const };
    const now = Date.now();
    const plan: Array<{ key: string; row: Doc<"authEmailThrottle"> | null; next: { windowStart: number; count: number } }> = [];
    for (const spec of CEP_RATE_LIMITS) {
      const key = cepRateKey(spec.scope, spec.scope === "user" ? String(member.userId) : String(args.organizationId));
      const row = await ctx.db
        .query("authEmailThrottle")
        .withIndex("by_email", (q) => q.eq("email", key))
        .first();
      const decision = evaluateFixedWindow(row ? { windowStart: row.windowStart, count: row.count } : null, now, spec);
      if (!decision.allowed) return { allowed: false, reason: "rate_limited" as const };
      plan.push({ key, row, next: decision.next });
    }
    for (const p of plan) {
      if (p.row) await ctx.db.patch(p.row._id, p.next);
      else await ctx.db.insert("authEmailThrottle", { email: p.key, ...p.next });
    }
    return { allowed: true };
  },
});

/**
 * Dados do pagador para pré-preencher a página do cartão na troca de cartão e na reativação (T4, rota A):
 * nome, documento, e-mail, celular e endereço gravados. PII: só volta para a action que monta o
 * `customerData` (nunca para o cliente nem para log). `settings:manage`.
 */
export const internalCheckoutPayer = internalQuery({
  args: { organizationId: v.id("organizations") },
  returns: v.object({
    billingName: v.union(v.string(), v.null()),
    billingDocument: v.union(v.string(), v.null()),
    billingEmail: v.union(v.string(), v.null()),
    billingPhone: v.union(v.string(), v.null()),
    billingAddress: v.union(v.null(), billingAddressValidator),
  }),
  handler: async (ctx, args) => {
    await requirePermission(ctx, args.organizationId, "settings", "manage");
    const sub = await ctx.db
      .query("orgSubscriptions")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .first();
    return {
      billingName: sub?.billingName ?? null,
      billingDocument: sub?.billingDocument ?? null,
      billingEmail: sub?.billingEmail ?? null,
      billingPhone: sub?.billingPhone ?? null,
      billingAddress: sub?.billingAddress ? { ...sub.billingAddress } : null,
    };
  },
});

/** Grava o resultado do checkout (ids, ciclo, tomador, plano pendente) e a 1ª fatura. NÃO muda status nem plano. */
export const internalSaveCheckout = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    plan: planKeyValidator,
    providerCustomerId: v.string(),
    providerSubscriptionId: v.string(),
    billingCycle: v.union(v.literal("monthly"), v.literal("yearly")),
    billingEmail: v.string(),
    billingDocument: v.string(),
    billingName: v.string(),
    groupsAddon: v.boolean(),
    extraChannels: v.number(),
    monthlyCents: v.number(),
    billingPhone: v.optional(v.string()),
    firstPayment: v.optional(paymentLiteValidator),
    /** Assinatura anterior cancelada no Asaas por este checkout: as faturas abertas dela viram canceled. */
    canceledSubscriptionId: v.optional(v.string()),
    /** Chamado por op (sem sessão): o ator é o sistema. */
    viaOps: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const now = Date.now();
    const member = args.viaOps ? null : await requirePermission(ctx, args.organizationId, "settings", "manage");
    // Carência legada do cartão (campo sem escritor desde 08/12): assinar por fatura a encerra.
    const graceClear = withoutCardGrace((await ctx.db.get(args.organizationId))?.billing);
    await applySubscriptionChange(ctx, {
      organizationId: args.organizationId,
      patch: {
        subscription: {
          billingProvider: "asaas",
          providerCustomerId: args.providerCustomerId,
          providerSubscriptionId: args.providerSubscriptionId,
          billingCycle: args.billingCycle,
          billingEmail: args.billingEmail,
          billingDocument: args.billingDocument,
          billingName: args.billingName,
          ...(args.billingPhone !== undefined ? { billingPhone: args.billingPhone } : {}),
          pendingPlanChange: { plan: args.plan, at: now },
          basePriceCents: args.monthlyCents,
          addons: { groupsAddon: args.groupsAddon, extraChannels: args.extraChannels },
          paymentStatus: "pending",
          checkoutStartedAt: undefined,
          // Assinatura nova: nada do ciclo anterior sobrevive.
          cancelAt: undefined,
          scheduledChange: undefined,
          pendingUpgrade: undefined,
          chargeCents: undefined,
          currentPeriodStart: undefined,
          currentPeriodEnd: undefined,
          // Fatura: checkout de cartão pendente e dados do cartão saem (ausente = fatura).
          paymentMethod: undefined,
          pendingCheckout: undefined,
          pendingCheckoutId: undefined,
          cardBrand: undefined,
          cardLast4: undefined,
        },
        ...(graceClear ? { billing: graceClear } : {}),
      },
      // `checkout` só escreve campos de cobrança; a ops de venda manual usa a mesma variante.
      source: "checkout",
      reason: args.viaOps ? "Assinatura criada por op" : "Assinatura criada no checkout",
      actor: member?._id,
      severity: "high",
    });
    if (args.canceledSubscriptionId) {
      await cancelOpenInvoicesForSubscription(ctx, args.organizationId, args.canceledSubscriptionId, now);
    }
    if (args.firstPayment) {
      await upsertInvoiceFromPayment(ctx, { organizationId: args.organizationId, payment: args.firstPayment, now });
    }
    return null;
  },
});

/** `billing` sem `cardGraceUntil` (para a exceção `isCardGraceClear` da porta), ou null se não há carência. */
function withoutCardGrace(billing: Doc<"organizations">["billing"] | undefined): OrgBillingInput | null {
  if (!billing || billing.cardGraceUntil === undefined) return null;
  const { updatedAt: _u, cardGraceUntil: _g, ...rest } = billing;
  void _u;
  void _g;
  return rest;
}

// ── Cartão recorrente (PR 2): checkout hospedado, vínculo, conciliação ─────


/**
 * Grava o checkout de cartão ANTES de o link ir ao cliente (D14): `pendingCheckout` + o espelho
 * indexado `pendingCheckoutId` e os dados de cobrança informados. Nada de assinatura, status ou plano.
 * Agenda o 1º passo da conciliação (5 min).
 */
export const internalSaveCardCheckout = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    checkout: v.object({
      checkoutId: v.string(),
      plan: planKeyValidator,
      cycle: v.union(v.literal("monthly"), v.literal("yearly")),
      groupsAddon: v.boolean(),
      monthlyCents: v.number(),
      valueCents: v.number(),
      nextDueDate: v.string(),
      nonce: v.string(),
      expiresAt: v.number(),
      /** Ausente = `new` (1ª assinatura). PR 3: `switch`, `upgrade`, `reactivate`. */
      kind: v.optional(v.union(v.literal("new"), v.literal("switch"), v.literal("upgrade"), v.literal("reactivate"))),
    }),
    // Só no `new` (o formulário do checkout): nos fluxos do ciclo de vida o tomador já está gravado.
    billingName: v.optional(v.string()),
    billingDocument: v.optional(v.string()),
    billingEmail: v.optional(v.string()),
    billingPhone: v.optional(v.string()),
    /** Endereço de cobrança do formulário, já completado pela busca de CEP do servidor (T3). */
    billingAddress: v.optional(billingAddressValidator),
    extraChannels: v.number(),
    /** Troca/upgrade pendente anterior (nunca paga) já apagada no Asaas: sai daqui também. */
    canceledPendingUpgradeId: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const member = await requirePermission(ctx, args.organizationId, "settings", "manage");
    const now = Date.now();
    const { kind, ...checkout } = args.checkout;
    await applySubscriptionChange(ctx, {
      organizationId: args.organizationId,
      patch: {
        subscription: {
          billingProvider: "asaas",
          ...(args.billingName !== undefined ? { billingName: args.billingName } : {}),
          ...(args.billingDocument !== undefined ? { billingDocument: args.billingDocument } : {}),
          ...(args.billingEmail !== undefined ? { billingEmail: args.billingEmail } : {}),
          ...(args.billingPhone !== undefined ? { billingPhone: args.billingPhone } : {}),
          ...(args.billingAddress !== undefined ? { billingAddress: args.billingAddress } : {}),
          // Canais extras escolhidos no modal (C1): valem na ativação (o vínculo lê `addons`).
          addons: { groupsAddon: checkout.groupsAddon, extraChannels: args.extraChannels },
          pendingCheckout: { ...checkout, kind: kind ?? "new", createdAt: now },
          pendingCheckoutId: checkout.checkoutId,
          checkoutStartedAt: undefined,
          ...(args.canceledPendingUpgradeId ? { pendingUpgrade: undefined, pendingUpgradeSubscriptionId: undefined } : {}),
        },
      },
      source: "checkout",
      reason: `Checkout de cartão criado (${CHECKOUT_KIND_LABEL[kind ?? "new"]}; aguardando o pagamento na página do Asaas)`,
      actor: member._id,
    });
    if (args.canceledPendingUpgradeId) {
      await cancelOpenInvoicesForSubscription(ctx, args.organizationId, args.canceledPendingUpgradeId, now);
    }
    await ctx.scheduler.runAfter(RECONCILE_DELAYS_MS[0], internal.billingAsaas.internalReconcileCheckout, {
      organizationId: args.organizationId,
      checkoutId: args.checkout.checkoutId,
      step: 0,
    });
    return null;
  },
});

const CHECKOUT_KIND_LABEL = { new: "assinatura", switch: "troca para cartão", upgrade: "upgrade", reactivate: "reativação" } as const;

/** Checkout PENDENTE com este id (índice `by_pending_checkout_id`), ou null. Sem PII. */
export const internalCheckoutLinkContext = internalQuery({
  args: { checkoutId: v.string() },
  returns: v.union(v.null(), v.object({ organizationId: v.id("organizations"), pending: pendingCheckoutValidator })),
  handler: async (ctx, args) => {
    const sub = await ctx.db
      .query("orgSubscriptions")
      .withIndex("by_pending_checkout_id", (q) => q.eq("pendingCheckoutId", args.checkoutId))
      .first();
    if (!sub?.pendingCheckout || sub.pendingCheckout.checkoutId !== args.checkoutId) return null;
    return { organizationId: sub.organizationId, pending: { ...sub.pendingCheckout } };
  },
});

const linkCandidateValidator = v.object({
  id: v.string(),
  customer: v.optional(v.union(v.string(), v.null())),
  value: v.optional(v.number()),
  cycle: v.optional(v.string()),
  billingType: v.optional(v.string()),
  checkoutSession: v.optional(v.union(v.string(), v.null())),
  externalReference: v.optional(v.union(v.string(), v.null())),
  status: v.optional(v.string()),
  deleted: v.optional(v.boolean()),
  dateCreated: v.optional(v.string()),
  cardBrand: v.optional(v.string()),
  cardLast4: v.optional(v.string()),
});

/**
 * Vínculo checkout -> assinatura (idempotente; ator sistema, `source:"webhook"`). Desde 08/12 a cobrança é
 * imediata: o vínculo NÃO grava `billing.cardGraceUntil` (campo legado, sem escritor desde 08/12).
 * Confere de novo, na transação, com `matchSubscription` (checkout, cartão, ciclo, valor em centavos,
 * viva, sem dono em outra org). Divergente = audit high e nada muda.
 * Vinculou: assinatura, cliente criado pelo Asaas, `paymentMethod:"card"` (da releitura), plano
 * pendente; a fatura anterior nunca paga sai; eventos que esperavam o vínculo voltam à fila. O teste
 * só termina no 1º pagamento confirmado (webhook).
 */
export const internalLinkCheckoutSubscription = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    checkoutId: v.string(),
    subscription: linkCandidateValidator,
    triggerEventDocId: v.optional(v.id("billingWebhookEvents")),
  },
  returns: v.object({ outcome: v.union(v.literal("linked"), v.literal("already"), v.literal("stale"), v.literal("mismatch")) }),
  handler: async (ctx, args) => {
    const now = Date.now();
    const sub = await ctx.db
      .query("orgSubscriptions")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .first();
    if (sub?.providerSubscriptionId === args.subscription.id && sub.paymentMethod === "card") return { outcome: "already" as const };
    if (sub?.pendingUpgrade?.subscriptionId === args.subscription.id) return { outcome: "already" as const };
    const pending = sub?.pendingCheckout;
    if (!sub || !pending || pending.checkoutId !== args.checkoutId) return { outcome: "stale" as const };
    const owner = await ctx.db
      .query("orgSubscriptions")
      .withIndex("by_provider_subscription", (q) => q.eq("providerSubscriptionId", args.subscription.id))
      .first();
    const verdict = matchSubscription(pending, args.subscription, {
      organizationId: args.organizationId,
      ownerOrgId: owner ? owner.organizationId : null,
    });
    if (!verdict.ok) {
      await auditWebhook(ctx, args.organizationId, "CHECKOUT_LINK", `assinatura do checkout não vinculada (${verdict.reason})`, "high", now);
      return { outcome: "mismatch" as const };
    }
    const org = await ctx.db.get(args.organizationId);
    if (!org) return { outcome: "stale" as const };
    if (pending.kind !== "new") {
      // O estado mudou depois do pedido (outra troca pendente, cancelamento ou troca agendada): não sobrescreve.
      const conflict = lifecycleLinkConflict(sub, pending, args.subscription.id);
      if (conflict) {
        await auditWebhook(ctx, args.organizationId, "CHECKOUT_LINK", `assinatura do checkout não vinculada (${conflict})`, "high", now);
        return { outcome: "mismatch" as const };
      }
      await linkLifecycleCheckout(ctx, { organizationId: args.organizationId, sub, org, pending, candidate: args.subscription, now });
      await requeueCheckoutEvents(ctx, args.checkoutId, args.triggerEventDocId);
      // Reativação: a assinatura do checkout já é a da org (sem descrição): best-effort. Troca/upgrade só
      // viram a da org no 1º pagamento (o sync sai de lá).
      if (pending.kind === "reactivate") {
        await ctx.scheduler.runAfter(0, internal.billingAsaas.internalSyncSubscriptionDescription, {
          organizationId: args.organizationId,
          reason: "reactivate_link",
        });
      }
      await ctx.scheduler.runAfter(0, internal.billingAsaas.internalAfterCardLink, {
        organizationId: args.organizationId,
        subscriptionId: args.subscription.id,
        ...(args.subscription.customer ? { customerId: args.subscription.customer } : {}),
        quiet: org.billing?.quiet === true,
      });
      return { outcome: "linked" as const };
    }
    const previous = sub.providerSubscriptionId && sub.providerSubscriptionId !== args.subscription.id ? sub.providerSubscriptionId : undefined;
    await applySubscriptionChange(ctx, {
      organizationId: args.organizationId,
      patch: {
        subscription: {
          billingProvider: "asaas",
          providerSubscriptionId: args.subscription.id,
          ...(args.subscription.customer ? { providerCustomerId: args.subscription.customer } : {}),
          paymentMethod: "card",
          billingCycle: pending.cycle,
          pendingPlanChange: { plan: pending.plan, at: now },
          basePriceCents: pending.monthlyCents,
          chargeCents: pending.valueCents,
          addons: { groupsAddon: pending.groupsAddon, extraChannels: sub.addons?.extraChannels ?? org.billing?.extraChannels ?? 0 },
          paymentStatus: "pending",
          pendingCheckout: undefined,
          pendingCheckoutId: undefined,
          cardBrand: args.subscription.cardBrand,
          cardLast4: args.subscription.cardLast4,
          cardIssue: undefined,
          cancelAt: undefined,
          scheduledChange: undefined,
          pendingUpgrade: undefined,
          currentPeriodStart: undefined,
          currentPeriodEnd: undefined,
          ...(previous ? { lastProviderSubscriptionId: previous } : {}),
        },
      },
      source: "webhook",
      reason: "Cartão cadastrado pelo checkout do Asaas (1ª cobrança hoje)",
      severity: "high",
    });
    // Assinatura anterior por fatura, nunca paga (o checkout recusou se estivesse paga): sai. Paga depois
    // da criação do checkout = duplicada, estornada pelo mesmo action do upgrade.
    if (previous) {
      await cancelOpenInvoicesForSubscription(ctx, args.organizationId, previous, now);
      await ctx.scheduler.runAfter(0, internal.billingAsaas.internalCancelReplacedSubscription, {
        organizationId: args.organizationId,
        subscriptionId: previous,
        refundPaidSince: pending.createdAt,
        attempt: 0,
      });
    }
    await requeueCheckoutEvents(ctx, args.checkoutId, args.triggerEventDocId);
    await ctx.scheduler.runAfter(0, internal.billingAsaas.internalAfterCardLink, {
      organizationId: args.organizationId,
      subscriptionId: args.subscription.id,
      ...(args.subscription.customer ? { customerId: args.subscription.customer } : {}),
      quiet: org.billing?.quiet === true,
    });
    return { outcome: "linked" as const };
  },
});

/** Eventos que esperavam o vínculo (em retry ou esgotados) voltam à fila; o MESMO apply decide. */
async function requeueCheckoutEvents(ctx: MutationCtx, checkoutId: string, triggerEventDocId: Id<"billingWebhookEvents"> | undefined) {
  const waiting = await ctx.db
    .query("billingWebhookEvents")
    .withIndex("by_provider_checkout", (q) => q.eq("providerCheckoutId", checkoutId))
    .take(50);
  for (const e of waiting) {
    if (e._id === triggerEventDocId) continue;
    if (e.status === "failed" || (e.status === "pending" && e.attempts > 0)) {
      await ctx.db.patch(e._id, { status: "pending", attempts: 0, error: undefined, processedAt: undefined });
      await ctx.scheduler.runAfter(0, internal.billingAsaas.internalProcessEvent, { eventDocId: e._id });
    }
  }
}

/**
 * O checkout do ciclo de vida ainda vale para o estado atual? `null` = pode vincular. Troca/upgrade: nada de
 * outra assinatura pendente nem cancelamento/troca agendados surgidos depois do pedido. Reativação: ainda
 * sem assinatura em cobrança e sem troca agendada.
 */
function lifecycleLinkConflict(sub: Doc<"orgSubscriptions">, pending: NonNullable<Doc<"orgSubscriptions">["pendingCheckout"]>, candidateId: string): string | null {
  if (pending.kind === "reactivate") {
    if (sub.providerSubscriptionId !== undefined && sub.providerSubscriptionId !== candidateId) return "assinatura em cobrança surgiu depois do pedido";
    if (sub.scheduledChange) return "troca agendada surgiu depois do pedido";
    return null;
  }
  if (sub.pendingUpgrade && sub.pendingUpgrade.subscriptionId !== candidateId) return "outra troca pendente";
  if (sub.cancelAt !== undefined) return "cancelamento agendado depois do pedido";
  if (sub.scheduledChange) return "troca agendada depois do pedido";
  return null;
}

/**
 * Vínculo dos checkouts do ciclo de vida (PR 3):
 *  - `switch`/`upgrade`: a assinatura nova vira `pendingUpgrade` (a máquina do upgrade): o plano/forma de
 *    pagamento só trocam quando o 1º pagamento dela CONFIRMA; aí a antiga cai (e o que foi pago nela depois
 *    do pedido é estornado). `at` = criação do checkout (o pedido). Nada de PUT na antiga.
 *  - `reactivate`: a assinatura nova (1ª cobrança em `cancelAt`) passa a ser a da org e o `cancelAt` sai.
 *    Desistiu do checkout = continua cancelado.
 */
async function linkLifecycleCheckout(
  ctx: MutationCtx,
  args: {
    organizationId: Id<"organizations">;
    sub: Doc<"orgSubscriptions">;
    org: Doc<"organizations">;
    pending: NonNullable<Doc<"orgSubscriptions">["pendingCheckout"]>;
    candidate: { id: string; customer?: string | null; cardBrand?: string; cardLast4?: string };
    now: number;
  }
): Promise<void> {
  const { pending, candidate, sub, org } = args;
  if (pending.kind === "reactivate") {
    const status = org.billing?.status;
    const paying = status === "active" || status === "past_due";
    await applySubscriptionChange(ctx, {
      organizationId: args.organizationId,
      patch: {
        subscription: {
          providerSubscriptionId: candidate.id,
          ...(candidate.customer ? { providerCustomerId: candidate.customer } : {}),
          paymentMethod: "card",
          chargeCents: pending.valueCents,
          cancelAt: undefined,
          pendingCheckout: undefined,
          pendingCheckoutId: undefined,
          cardBrand: candidate.cardBrand,
          cardLast4: candidate.cardLast4,
          cardIssue: undefined,
          // O cron já encerrou (cancelAt passou): o 1º pagamento reativa pelo caminho de sempre.
          ...(!paying ? { pendingPlanChange: { plan: pending.plan, at: args.now } } : {}),
        },
      },
      source: "webhook",
      reason: "Assinatura reativada com cartão (checkout do Asaas)",
      severity: "high",
    });
    return;
  }
  const kind = pending.kind === "switch" ? ("switch" as const) : ("upgrade" as const);
  await applySubscriptionChange(ctx, {
    organizationId: args.organizationId,
    patch: {
      subscription: {
        pendingUpgrade: {
          subscriptionId: candidate.id,
          plan: pending.plan,
          cycle: pending.cycle,
          groupsAddon: pending.groupsAddon,
          monthlyCents: pending.monthlyCents,
          chargeCents: pending.valueCents,
          at: pending.createdAt,
          kind,
          ...(candidate.customer ? { customerId: candidate.customer } : {}),
          ...(candidate.cardBrand ? { cardBrand: candidate.cardBrand } : {}),
          ...(candidate.cardLast4 ? { cardLast4: candidate.cardLast4 } : {}),
        },
        pendingUpgradeSubscriptionId: candidate.id,
        pendingCheckout: undefined,
        pendingCheckoutId: undefined,
      },
    },
    source: "webhook",
    reason: kind === "switch" ? "Novo cartão cadastrado (aguardando o 1º pagamento)" : `Upgrade com cartão cadastrado (${PLANS[pending.plan].label}, aguardando o 1º pagamento)`,
    severity: "high",
  });
  void sub;
}

/** Vários candidatos para o mesmo checkout: não vincula, audit high. */
export const internalRecordCheckoutAmbiguous = internalMutation({
  args: { organizationId: v.id("organizations"), checkoutId: v.string(), count: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await auditWebhook(ctx, args.organizationId, "CHECKOUT_LINK", `checkout com ${args.count} assinaturas candidatas: não vinculado`, "high", Date.now());
    return null;
  },
});

/**
 * Depois do vínculo: (1) notificações do cliente que o Asaas criou (só e-mail; `quiet` desliga tudo) e
 * (2) cada cobrança já gerada entra pelo MESMO caminho do webhook como evento sintético
 * (`reconcile:<pagamento>:<tipo>`, dedupe por id): o real e o sintético nunca ativam duas vezes.
 */
export const internalAfterCardLink = internalAction({
  args: { organizationId: v.id("organizations"), subscriptionId: v.string(), customerId: v.optional(v.string()), quiet: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (!isAsaasEnabled()) return null;
    if (args.customerId) {
      try {
        await configureCustomerNotifications(args.customerId, { quiet: args.quiet });
      } catch {
        // cortesia: não bloqueia
      }
    }
    let payments: AsaasPayment[] = [];
    try {
      payments = await listSubscriptionPayments(args.subscriptionId);
    } catch {
      return null; // o webhook real e a varredura cobrem
    }
    for (const p of payments) {
      const paid = isPaidStatus(p.status);
      await ctx.runMutation(internal.billingAsaas.internalIngestEvent, {
        eventId: `reconcile:${p.id}:${paid ? "CONFIRMED" : "CREATED"}`,
        event: paid ? "PAYMENT_CONFIRMED" : "PAYMENT_CREATED",
        paymentId: p.id,
        subscriptionId: args.subscriptionId,
      });
    }
    return null;
  },
});

// ── Descrição da assinatura (v0.84.1) ──────────────────────────────────────

/**
 * A assinatura gravada da org e a descrição que ela deveria ter (`expectedSubscriptionDescription`).
 * `null` = não mexer (sem assinatura vinculada, cancelamento agendado, org cancelada, sem plano).
 */
export const internalDescriptionContext = internalQuery({
  args: { organizationId: v.id("organizations") },
  returns: v.union(v.null(), v.object({ providerSubscriptionId: v.string(), expected: v.string() })),
  handler: async (ctx, args) => {
    const org = await ctx.db.get(args.organizationId);
    if (!org) return null;
    const sub = await ctx.db
      .query("orgSubscriptions")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .first();
    const expected = expectedSubscriptionDescription(org.billing, sub);
    if (!expected || !sub?.providerSubscriptionId) return null;
    return { providerSubscriptionId: sub.providerSubscriptionId, expected };
  },
});

/**
 * Página de assinaturas vinculadas (op de backfill da descrição). Só linhas com `providerSubscriptionId`
 * (legacy sem assinatura nunca entra) e a descrição esperada (`null` = pular).
 */
export const internalDescriptionPage = internalQuery({
  args: {
    organizationId: v.optional(v.id("organizations")),
    cursor: v.optional(v.union(v.string(), v.null())),
    pageSize: v.optional(v.number()),
  },
  returns: v.object({
    items: v.array(
      v.object({
        organizationId: v.id("organizations"),
        providerSubscriptionId: v.string(),
        expected: v.union(v.string(), v.null()),
      })
    ),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    const numItems = Math.min(Math.max(Math.floor(args.pageSize ?? 25), 1), 100);
    const orgId = args.organizationId;
    let rows: Doc<"orgSubscriptions">[];
    let isDone = true;
    let continueCursor = "";
    if (orgId) {
      const one = await ctx.db
        .query("orgSubscriptions")
        .withIndex("by_organization", (q) => q.eq("organizationId", orgId))
        .first();
      rows = one ? [one] : [];
    } else {
      const page = await ctx.db
        .query("orgSubscriptions")
        .withIndex("by_provider_subscription", (q) => q.gt("providerSubscriptionId", ""))
        .paginate({ numItems, cursor: args.cursor ?? null });
      rows = page.page;
      isDone = page.isDone;
      continueCursor = page.continueCursor;
    }
    const items: Array<{ organizationId: Id<"organizations">; providerSubscriptionId: string; expected: string | null }> = [];
    for (const sub of rows) {
      if (!sub.providerSubscriptionId) continue;
      const org = await ctx.db.get(sub.organizationId);
      items.push({
        organizationId: sub.organizationId,
        providerSubscriptionId: sub.providerSubscriptionId,
        expected: org ? expectedSubscriptionDescription(org.billing, sub) : null,
      });
    }
    return { items, isDone, continueCursor };
  },
});

/** Falha ao gravar a descrição: audit medium com o status HTTP (sem corpo, sem PII). Nada mais muda. */
export const internalRecordDescriptionFailure = internalMutation({
  args: { organizationId: v.id("organizations"), status: v.number(), reason: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.db.insert("auditLogs", {
      organizationId: args.organizationId,
      entityType: "organization",
      entityId: args.organizationId,
      action: "update",
      actorType: "system",
      metadata: { kind: "billing_subscription_description", status: args.status, reason: args.reason.slice(0, 80) },
      description: `Cobrança (Asaas): descrição da assinatura não gravada (HTTP ${args.status})`,
      severity: "medium",
      createdAt: Date.now(),
    });
    return null;
  },
});

/**
 * Best-effort (v0.84.1): a assinatura passou a refletir um plano (ativação/vínculo, troca agendada aplicada
 * pelo cron, reativação por checkout). Relê no Asaas e só faz o PUT da descrição se ela estiver vazia ou no
 * formato antigo (`descriptionNeedsUpdate`); `updatePendingPayments:false`, então cobrança já gerada não muda. NUNCA lança nem desfaz nada: falha = log/audit com o status. Agendado só por `internal.*`.
 */
export const internalSyncSubscriptionDescription = internalAction({
  args: { organizationId: v.id("organizations"), reason: v.string() },
  returns: v.union(v.literal("updated"), v.literal("unchanged"), v.literal("skipped"), v.literal("failed")),
  handler: async (ctx, args) => {
    try {
      if (!isAsaasEnabled()) return "skipped" as const;
      const target: { providerSubscriptionId: string; expected: string } | null = await ctx.runQuery(
        internal.billingAsaas.internalDescriptionContext,
        { organizationId: args.organizationId }
      );
      if (!target) return "skipped" as const;
      const out = await syncSubscriptionDescription(target.providerSubscriptionId, target.expected, { dryRun: false });
      if (out.outcome === "updated") return "updated" as const;
      if (out.outcome === "unchanged") return "unchanged" as const;
      if (out.outcome === "failed") {
        console.warn(`[billing] descrição da assinatura não gravada (${args.reason}): HTTP ${out.status}`);
        await ctx.runMutation(internal.billingAsaas.internalRecordDescriptionFailure, {
          organizationId: args.organizationId,
          status: out.status,
          reason: args.reason,
        });
        return "failed" as const;
      }
      return "skipped" as const;
    } catch {
      console.warn(`[billing] descrição da assinatura não gravada (${args.reason}): erro interno`);
      try {
        await ctx.runMutation(internal.billingAsaas.internalRecordDescriptionFailure, {
          organizationId: args.organizationId,
          status: 0,
          reason: args.reason,
        });
      } catch {
        // melhor esforço
      }
      return "failed" as const;
    }
  },
});

/** Limpa o checkout pendente (expirou, abandonado). Só se ainda é o mesmo checkout. */
export const internalClosePendingCheckout = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    checkoutId: v.string(),
    reason: v.union(v.literal("expired"), v.literal("abandoned"), v.literal("orphan")),
    eventDocId: v.optional(v.id("billingWebhookEvents")),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const now = Date.now();
    const sub = await ctx.db
      .query("orgSubscriptions")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .first();
    if (sub?.pendingCheckout?.checkoutId === args.checkoutId) {
      await applySubscriptionChange(ctx, {
        organizationId: args.organizationId,
        patch: { subscription: { pendingCheckout: undefined, pendingCheckoutId: undefined } },
        source: args.eventDocId ? "webhook" : "cron",
        reason:
          args.reason === "expired"
            ? "Checkout de cartão expirou sem pagamento"
            : args.reason === "orphan"
              ? "Checkout de cartão vencido com assinatura divergente"
              : "Checkout de cartão abandonado (sem assinatura)",
        audit: "none",
      });
      // Divergente/ambíguo: um audit high só, no momento em que o pendente sai (o evento órfão segue no relatório).
      if (args.reason === "orphan") {
        await auditWebhook(ctx, args.organizationId, "CHECKOUT_LINK", "checkout vencido com assinatura divergente: pendente limpo, revisar à mão", "high", now);
      }
    }
    if (args.eventDocId) {
      const ev = await ctx.db.get(args.eventDocId);
      if (ev && ev.status === "pending") {
        await ctx.db.patch(ev._id, { status: "processed", processedAt: now, organizationId: args.organizationId });
      }
    }
    return null;
  },
});

/** Encerra um evento ainda pendente (caminho do cartão, que decide na action). */
/** B2: cobrança paga com ref `upg:` sem pedido nem fatura. Audit high na org do ref (se existe); evento `failed`. */
export const internalMarkUpgOrphan = internalMutation({
  args: { eventDocId: v.id("billingWebhookEvents"), ref: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const ev = await ctx.db.get(args.eventDocId);
    if (!ev || ev.status !== "pending") return null;
    const now = Date.now();
    const rawOrg = args.ref.split(":")[1] ?? "";
    const orgId = ctx.db.normalizeId("organizations", rawOrg);
    const org = orgId ? await ctx.db.get(orgId) : null;
    if (org) await auditWebhook(ctx, org._id, ev.event, "cobrança do ajuste de plano paga sem pedido (órfã): o Eric decide o estorno", "high", now);
    await ctx.db.patch(ev._id, {
      status: "failed",
      processedAt: now,
      error: `${UPG_ORPHAN}: cobrança do ajuste paga sem pedido`,
      ...(org ? { organizationId: org._id } : {}),
    });
    return null;
  },
});

export const internalFinishEvent = internalMutation({
  args: {
    eventDocId: v.id("billingWebhookEvents"),
    status: v.union(v.literal("processed"), v.literal("ignored"), v.literal("failed")),
    error: v.optional(v.string()),
    organizationId: v.optional(v.id("organizations")),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const ev = await ctx.db.get(args.eventDocId);
    if (!ev || ev.status !== "pending") return null;
    await ctx.db.patch(ev._id, {
      status: args.status,
      processedAt: Date.now(),
      ...(args.error ? { error: args.error.slice(0, 200) } : {}),
      ...(args.organizationId ? { organizationId: args.organizationId } : {}),
    });
    return null;
  },
});

/**
 * Conciliação (D13): roda 5 min / 30 min / 2 h / 24 h depois de criar o checkout e na varredura diária.
 * Token anti-zumbi = o id do checkout (outro checkout pendente ou nenhum = para). Achou: vincula.
 * Não achou e o checkout venceu há mais de 1 h: limpa o pendente. Falha de API: só segue a cadeia.
 */
export const internalReconcileCheckout = internalAction({
  args: { organizationId: v.id("organizations"), checkoutId: v.string(), step: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (!isAsaasEnabled()) return null;
    const link = await ctx.runQuery(internal.billingAsaas.internalCheckoutLinkContext, { checkoutId: args.checkoutId });
    if (!link || link.organizationId !== args.organizationId) return null;
    let outcome: LinkOutcome | "error";
    try {
      outcome = await linkCheckoutSubscription(ctx, { organizationId: args.organizationId, pending: link.pending, subscriptionId: null });
    } catch {
      outcome = "error";
    }
    if (outcome === "linked" || outcome === "already" || outcome === "stale") return null;
    const now = Date.now();
    if ((outcome === "not_found" || outcome === "mismatch" || outcome === "ambiguous") && checkoutAbandoned(link.pending, now)) {
      await ctx.runMutation(internal.billingAsaas.internalClosePendingCheckout, {
        organizationId: args.organizationId,
        checkoutId: args.checkoutId,
        reason: outcome === "not_found" ? "abandoned" : "orphan",
      });
      return null;
    }
    const delay = nextReconcileDelay(link.pending.createdAt, args.step + 1, now);
    if (delay !== null) {
      await ctx.scheduler.runAfter(delay, internal.billingAsaas.internalReconcileCheckout, {
        organizationId: args.organizationId,
        checkoutId: args.checkoutId,
        step: args.step + 1,
      });
    }
    return null;
  },
});

/**
 * Retorno `?checkout=ok` (`billing.confirmCheckout`): `settings:manage`; carimba a tentativa (no máximo
 * 1 a cada 15 s por org) e devolve o checkout pendente para a action conciliar uma vez.
 */
export const internalConfirmCheckoutBegin = internalMutation({
  args: { organizationId: v.id("organizations") },
  returns: v.object({
    state: v.union(v.literal("linked"), v.literal("pending"), v.literal("none")),
    pending: v.union(v.null(), pendingCheckoutValidator),
  }),
  handler: async (ctx, args) => {
    // Revisão final (M4): escreve (carimbo + conciliação), então `settings:manage` como quem abriu o checkout.
    await requirePermission(ctx, args.organizationId, "settings", "manage");
    const now = Date.now();
    const sub = await ctx.db
      .query("orgSubscriptions")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .first();
    const p = sub?.pendingCheckout;
    if (!p) {
      const linked = sub?.paymentMethod === "card" && sub.providerSubscriptionId !== undefined;
      return { state: linked ? ("linked" as const) : ("none" as const), pending: null };
    }
    if (p.lastConfirmAt !== undefined && now - p.lastConfirmAt < CONFIRM_THROTTLE_MS) return { state: "pending" as const, pending: null };
    await applySubscriptionChange(ctx, {
      organizationId: args.organizationId,
      patch: { subscription: { pendingCheckout: { ...p, lastConfirmAt: now } } },
      source: "checkout",
      reason: "Confirmação do retorno do checkout",
      audit: "none",
    });
    return { state: "pending" as const, pending: { ...p } };
  },
});

/** Estado do vínculo para o retorno do checkout (sem PII nem ids). */
export const internalCheckoutState = internalQuery({
  args: { organizationId: v.id("organizations") },
  returns: v.union(v.literal("linked"), v.literal("pending"), v.literal("none")),
  handler: async (ctx, args) => {
    const sub = await ctx.db
      .query("orgSubscriptions")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .first();
    if (sub?.pendingCheckout) return "pending" as const;
    return sub?.paymentMethod === "card" && sub.providerSubscriptionId !== undefined ? ("linked" as const) : ("none" as const);
  },
});

/** Autorização do `cancelCardRegistration` legado (`settings:manage` + conta com e-mail). Sem PII. */
export const internalCardRemovalContext = internalQuery({
  args: { organizationId: v.id("organizations") },
  returns: v.object({
    status: v.union(v.string(), v.null()),
    paymentMethod: v.union(v.literal("card"), v.literal("invoice"), v.null()),
    providerSubscriptionId: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, args) => {
    await requirePermission(ctx, args.organizationId, "settings", "manage");
    await requireAccountWithEmail(ctx);
    const org = await ctx.db.get(args.organizationId);
    const sub = await ctx.db
      .query("orgSubscriptions")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .first();
    return {
      status: org?.billing?.status ?? null,
      paymentMethod: sub?.paymentMethod ?? null,
      providerSubscriptionId: sub?.cancelAt !== undefined ? null : (sub?.providerSubscriptionId ?? null),
    };
  },
});

// ── Webhook: ingestão, releitura na API e aplicação ─────────────────────────

const DAY_MS = 24 * 60 * 60 * 1000;
/** Carência após o vencimento (a conta segue funcionando: `past_due` = `active` nos gates). */
const GRACE_DAYS = PAST_DUE_GRACE_DAYS;
const MAX_ATTEMPTS = 5;

const paymentEventValidator = v.object({
  ...paymentLiteValidator.fields,
  customer: v.optional(v.union(v.string(), v.null())),
  externalReference: v.optional(v.union(v.string(), v.null())),
});
const subscriptionEventValidator = v.object({
  id: v.string(),
  customer: v.optional(v.union(v.string(), v.null())),
  externalReference: v.optional(v.union(v.string(), v.null())),
  status: v.optional(v.string()),
  deleted: v.optional(v.boolean()),
  /** Relido na API (só nos eventos de pagamento confirmado): fim do ciclo e valor da cobrança. */
  nextDueDate: v.optional(v.string()),
  value: v.optional(v.number()),
  cycle: v.optional(v.string()),
});
type PaymentEvent = typeof paymentEventValidator.type;
type SubscriptionEvent = typeof subscriptionEventValidator.type;

function toPaymentEvent(p: AsaasPayment): PaymentEvent {
  return {
    id: p.id,
    status: p.status,
    value: p.value,
    dueDate: p.dueDate,
    invoiceUrl: p.invoiceUrl ?? null,
    billingType: p.billingType,
    paymentDate: p.paymentDate ?? p.confirmedDate ?? null,
    description: p.description ?? null,
    deleted: p.deleted === true,
    customer: p.customer ?? null,
    subscription: p.subscription ?? null,
    externalReference: p.externalReference ?? null,
  };
}
function toSubscriptionEvent(s: AsaasSubscription): SubscriptionEvent {
  return {
    id: s.id,
    customer: s.customer ?? null,
    externalReference: s.externalReference ?? null,
    status: s.status,
    deleted: s.deleted === true,
    nextDueDate: s.nextDueDate,
    value: s.value,
    cycle: s.cycle,
  };
}

/** Instante -> "05/12/2026" no fuso de Brasília (texto do aviso). */
function brDayOfMs(ms: number): string {
  return new Date(ms).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
}

/** "2026-12-05" -> "05/12/2026" (texto do aviso). */
function brDay(day: string | undefined): string | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day ?? "");
  return m ? `${m[3]}/${m[2]}/${m[1]}` : undefined;
}

/** Grava o evento (dedupe por `eventId`) e agenda o processamento. Repetido = no-op. */
export const internalIngestEvent = internalMutation({
  args: {
    eventId: v.string(),
    event: v.string(),
    paymentId: v.optional(v.string()),
    subscriptionId: v.optional(v.string()),
    /** Cartão recorrente: `checkout.id` ou `checkoutSession` do corpo (só chave de busca). */
    checkoutId: v.optional(v.string()),
  },
  returns: v.object({ inserted: v.boolean() }),
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("billingWebhookEvents")
      .withIndex("by_event_id", (q) => q.eq("eventId", args.eventId))
      .first();
    if (existing) return { inserted: false };
    const id = await ctx.db.insert("billingWebhookEvents", {
      provider: "asaas",
      eventId: args.eventId,
      event: args.event,
      ...(args.paymentId ? { providerPaymentId: args.paymentId } : {}),
      ...(args.subscriptionId ? { providerSubscriptionId: args.subscriptionId } : {}),
      ...(args.checkoutId ? { providerCheckoutId: args.checkoutId } : {}),
      receivedAt: Date.now(),
      status: "pending",
      attempts: 0,
    });
    await ctx.scheduler.runAfter(0, internal.billingAsaas.internalProcessEvent, { eventDocId: id });
    return { inserted: true };
  },
});

export const internalGetEvent = internalQuery({
  args: { eventDocId: v.id("billingWebhookEvents") },
  returns: v.union(
    v.null(),
    v.object({
      status: v.string(),
      event: v.string(),
      providerPaymentId: v.union(v.string(), v.null()),
      providerSubscriptionId: v.union(v.string(), v.null()),
      providerCheckoutId: v.union(v.string(), v.null()),
    })
  ),
  handler: async (ctx, args) => {
    const ev = await ctx.db.get(args.eventDocId);
    if (!ev) return null;
    return {
      status: ev.status,
      event: ev.event,
      providerPaymentId: ev.providerPaymentId ?? null,
      providerSubscriptionId: ev.providerSubscriptionId ?? null,
      providerCheckoutId: ev.providerCheckoutId ?? null,
    };
  },
});

/** Falha ao reler na API: tenta de novo com backoff (até 5); depois `failed`. */
export const internalMarkEventFailed = internalMutation({
  args: { eventDocId: v.id("billingWebhookEvents"), error: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const ev = await ctx.db.get(args.eventDocId);
    if (!ev || ev.status !== "pending") return null;
    const attempts = ev.attempts + 1;
    if (attempts >= MAX_ATTEMPTS) {
      await ctx.db.patch(ev._id, { status: "failed", attempts, error: args.error.slice(0, 200), processedAt: Date.now() });
      return null;
    }
    await ctx.db.patch(ev._id, { attempts, error: args.error.slice(0, 200) });
    await ctx.scheduler.runAfter(60_000 * 2 ** (attempts - 1), internal.billingAsaas.internalProcessEvent, { eventDocId: ev._id });
    return null;
  },
});

/**
 * Processa um evento: NÃO confia no corpo do webhook. Relê o pagamento (ou a assinatura) na API do
 * Asaas com a nossa chave e só então decide (um token vazado não consegue "pagar" uma fatura).
 */
export const internalProcessEvent = internalAction({
  args: { eventDocId: v.id("billingWebhookEvents") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const ev = await ctx.runQuery(internal.billingAsaas.internalGetEvent, { eventDocId: args.eventDocId });
    if (!ev || ev.status !== "pending") return null;
    if (!isAsaasEnabled()) return null; // chave removida: o evento fica pendente
    let payment: PaymentEvent | null = null;
    let subscription: SubscriptionEvent | null = null;
    // Cartão recorrente: `checkoutSession` RELIDO (o do corpo só serviu de chave na ingestão).
    let rereadCheckout: string | null = null;
    // Upgrade justo: `externalReference` RELIDO da cobrança avulsa (`upg:<org>:<nonce>`), sem assinatura.
    let rereadRef: string | null = null;
    try {
      if (ev.providerPaymentId) {
        try {
          const raw = await getPayment(ev.providerPaymentId);
          payment = toPaymentEvent(raw);
          rereadCheckout = raw.checkoutSession ?? null;
          rereadRef = raw.externalReference ?? null;
        } catch (e) {
          if (!(e instanceof AsaasError && e.status === 404)) throw e;
        }
        // Pagamento confirmado: relê a ASSINATURA para gravar o fim do ciclo (`nextDueDate`) e o valor.
        // Melhor esforço: sem isso a ativação segue, só sem a data do próximo ciclo.
        if (isPaymentReceivedEvent(ev.event) && payment?.subscription) {
          try {
            subscription = toSubscriptionEvent(await getSubscription(payment.subscription));
          } catch {
            subscription = null;
          }
        }
      } else if (ev.providerSubscriptionId) {
        try {
          const raw = await getSubscription(ev.providerSubscriptionId);
          subscription = toSubscriptionEvent(raw);
          rereadCheckout = raw.checkoutSession ?? null;
        } catch (e) {
          if (!(e instanceof AsaasError && e.status === 404)) throw e;
          subscription = { id: ev.providerSubscriptionId, deleted: true };
        }
      }
    } catch (e) {
      const status = e instanceof AsaasError ? e.status : 0;
      await ctx.runMutation(internal.billingAsaas.internalMarkEventFailed, {
        eventDocId: args.eventDocId,
        error: `falha ao reler no Asaas (HTTP ${status})`,
      });
      return null;
    }

    // ── Upgrade justo: cobrança avulsa do pró-rata (sem assinatura, ref `upg:`) ──
    // Reconhecida só pelo ref relido; conclui pela MESMA porta da action e da conciliação (relê de novo,
    // PUT do valor só depois do pago, idempotente pelo ref). Fora de ordem: o pedido ainda sem `paymentId`
    // acha a cobrança pelo ref; já concluído/encerrado = só a fatura (caminho comum abaixo).
    if (payment && !payment.subscription && isAdjustmentReference(rereadRef)) {
      const state = await ctx.runQuery(internal.billingAdjust.internalAdjustmentByRef, { ref: rereadRef });
      if (state) {
        try {
          const result = await finalizeAdjustment(ctx, { organizationId: state.organizationId, ref: rereadRef });
          await ctx.runMutation(internal.billingAsaas.internalFinishEvent, {
            eventDocId: args.eventDocId,
            status: "processed",
            error: `ajuste do upgrade: ${result}`,
            organizationId: state.organizationId,
          });
        } catch (e) {
          const status = e instanceof AsaasError ? e.status : 0;
          await ctx.runMutation(internal.billingAsaas.internalMarkEventFailed, {
            eventDocId: args.eventDocId,
            error: `falha ao concluir o ajuste do upgrade (HTTP ${status})`,
          });
        }
        return null;
      }
      const invoiceOrg = await ctx.runQuery(internal.billingAdjust.internalAdjustmentInvoiceOrg, { paymentId: payment.id });
      if (!invoiceOrg && isPaidStatus(payment.status)) {
        // Cobrança paga com o nosso ref e sem pedido nem fatura: nunca automático com dinheiro (Eric decide).
        // Audit high na org do ref + `upgOrphans` no `internalBillingReport`.
        await ctx.runMutation(internal.billingAsaas.internalMarkUpgOrphan, { eventDocId: args.eventDocId, ref: rereadRef });
        return null;
      }
      // Fatura já espelhada (ajuste concluído/encerrado): o caminho comum só atualiza a fatura.
    }

    // ── Cartão recorrente: evento de um checkout PENDENTE vincula antes de aplicar ──
    // A ordem dos eventos não é garantida (PAYMENT_CREATED pode vir antes de SUBSCRIPTION_CREATED):
    // sem a assinatura achável ainda, o evento fica em retry com backoff (nunca `ignored`, que o dedupe
    // por `eventId` perderia) e volta à fila quando o vínculo acontecer.
    // O `checkoutSession` RELIDO vale sobre o do corpo (que só serviu de chave na ingestão).
    const checkoutId = rereadCheckout ?? ev.providerCheckoutId;
    if (checkoutId) {
      const link = await ctx.runQuery(internal.billingAsaas.internalCheckoutLinkContext, { checkoutId });
      if (link) {
        if (ev.event === "CHECKOUT_EXPIRED") {
          await ctx.runMutation(internal.billingAsaas.internalClosePendingCheckout, {
            organizationId: link.organizationId,
            checkoutId,
            reason: "expired",
            eventDocId: args.eventDocId,
          });
          return null;
        }
        let outcome: LinkOutcome;
        try {
          outcome = await linkCheckoutSubscription(ctx, {
            organizationId: link.organizationId,
            pending: link.pending,
            subscriptionId: payment?.subscription ?? subscription?.id ?? ev.providerSubscriptionId ?? null,
            triggerEventDocId: args.eventDocId,
          });
        } catch (e) {
          const status = e instanceof AsaasError ? e.status : 0;
          await ctx.runMutation(internal.billingAsaas.internalMarkEventFailed, {
            eventDocId: args.eventDocId,
            error: `falha ao reler a assinatura do checkout (HTTP ${status})`,
          });
          return null;
        }
        if (outcome === "not_found") {
          await ctx.runMutation(internal.billingAsaas.internalMarkEventFailed, {
            eventDocId: args.eventDocId,
            error: "aguardando o vínculo do checkout",
          });
          return null;
        }
        if (outcome === "mismatch" || outcome === "ambiguous") {
          await ctx.runMutation(internal.billingAsaas.internalFinishEvent, {
            eventDocId: args.eventDocId,
            status: "failed",
            error: `${CHECKOUT_ORPHAN}: ${outcome}`,
            organizationId: link.organizationId,
          });
          return null;
        }
        if (ev.event.startsWith("CHECKOUT_")) {
          await ctx.runMutation(internal.billingAsaas.internalFinishEvent, {
            eventDocId: args.eventDocId,
            status: "processed",
            error: "vínculo do checkout",
            organizationId: link.organizationId,
          });
          return null;
        }
        // linked/already/stale: segue; a org agora resolve pela assinatura gravada.
      }
    }
    await ctx.runMutation(internal.billingAsaas.internalApplyEvent, { eventDocId: args.eventDocId, payment, subscription });
    return null;
  },
});


async function auditWebhook(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  event: string,
  reason: string,
  severity: "medium" | "high",
  now: number
): Promise<void> {
  await ctx.db.insert("auditLogs", {
    organizationId,
    entityType: "organization",
    entityId: organizationId,
    action: "update",
    actorType: "api",
    metadata: { kind: "billing_webhook", event, reason },
    description: `Cobrança (Asaas): ${reason}`,
    severity,
    createdAt: now,
  });
}

const isInvalidTransition = (e: unknown): e is ConvexError<{ from: string; to: string }> =>
  e instanceof ConvexError && typeof e.data === "object" && e.data !== null && (e.data as { code?: string }).code === "invalid_transition";

/**
 * Aplica o evento já RELIDO na API. A org vem da assinatura gravada no checkout (e do
 * `externalReference`, que precisa bater): nunca do corpo do webhook. Org sem assinatura no
 * gateway (legacy "pura") nunca é tocada. Nenhum evento coloca a org em `read_only`.
 */
export const internalApplyEvent = internalMutation({
  args: {
    eventDocId: v.id("billingWebhookEvents"),
    payment: v.optional(v.union(paymentEventValidator, v.null())),
    subscription: v.optional(v.union(subscriptionEventValidator, v.null())),
  },
  returns: v.object({ outcome: v.union(v.literal("processed"), v.literal("ignored"), v.literal("failed")) }),
  handler: async (ctx, args) => {
    const ev = await ctx.db.get(args.eventDocId);
    if (!ev || ev.status !== "pending") return { outcome: "ignored" as const };
    const now = Date.now();
    const finish = async (
      status: "processed" | "ignored" | "failed",
      error?: string,
      organizationId?: Id<"organizations">
    ) => {
      await ctx.db.patch(ev._id, {
        status,
        processedAt: now,
        ...(error ? { error: error.slice(0, 200) } : {}),
        ...(organizationId ? { organizationId } : {}),
      });
      return { outcome: status };
    };
    const payment = args.payment ?? null;
    const subscription = args.subscription ?? null;

    // ── Fatura primeiro: DELETED/REFUNDED corrigem a fatura mesmo quando a assinatura é antiga ──
    // (checkout refeito/troca de plano cancelam a assinatura anterior: o evento dela chega com um
    // id que já não é o da org, e antes a fatura ficava "Aguardando pagamento" para sempre).
    let invoiceOrgId: Id<"organizations"> | null = null;
    if (ev.providerPaymentId && (ev.event === "PAYMENT_DELETED" || ev.event === "PAYMENT_REFUNDED")) {
      const inv = await ctx.db
        .query("billingInvoices")
        .withIndex("by_provider_payment_id", (q) => q.eq("providerPaymentId", ev.providerPaymentId!))
        .first();
      if (inv) {
        invoiceOrgId = inv.organizationId;
        // Pagamento que sumiu da API (404) = removido. Senão vale o estado RELIDO.
        const next =
          ev.event === "PAYMENT_DELETED"
            ? payment === null
              ? ("canceled" as const)
              : invoiceStatusOf(payment)
            : payment && invoiceStatusOf(payment) === "refunded"
              ? ("refunded" as const)
              : null;
        if (next && next !== inv.status && !(inv.status === "paid" && next === "canceled")) {
          await ctx.db.patch(inv._id, { status: next, updatedAt: now });
        }
        if (ev.event === "PAYMENT_DELETED") return await finish("processed", undefined, inv.organizationId);
      }
    }

    // ── Resolve a org (assinatura gravada no checkout + externalReference que bate) ──
    const subId = payment?.subscription ?? subscription?.id ?? ev.providerSubscriptionId ?? null;
    let sub: Doc<"orgSubscriptions"> | null = subId
      ? await ctx.db
          .query("orgSubscriptions")
          .withIndex("by_provider_subscription", (q) => q.eq("providerSubscriptionId", subId))
          .first()
      : null;
    const ref = payment?.externalReference ?? subscription?.externalReference ?? null;
    // `externalReference` = id da org (fatura) ou "<org>:<nonce>" (checkout do cartão): só confere.
    const refOrgRaw = parseCheckoutExternalReference(ref)?.organizationId ?? ref;
    const refOrgId = refOrgRaw ? ctx.db.normalizeId("organizations", refOrgRaw) : null;
    let viaPending = false;
    let viaLast = false;
    if (!sub && refOrgId) {
      const byOrg = await ctx.db
        .query("orgSubscriptions")
        .withIndex("by_organization", (q) => q.eq("organizationId", refOrgId))
        .first();
      if (byOrg?.providerSubscriptionId && (!subId || byOrg.providerSubscriptionId === subId)) sub = byOrg;
    }
    // Assinatura NOVA de um upgrade ainda não pago: a org guarda o id em `pendingUpgrade`. Acha pela
    // org do `externalReference` ou, sem ele, pela fatura já gravada no momento do upgrade.
    if (!sub && subId) {
      let pendingOrgId = refOrgId;
      if (!pendingOrgId && ev.providerPaymentId) {
        const inv = await ctx.db
          .query("billingInvoices")
          .withIndex("by_provider_payment_id", (q) => q.eq("providerPaymentId", ev.providerPaymentId!))
          .first();
        pendingOrgId = inv?.organizationId ?? null;
      }
      if (pendingOrgId) {
        const byOrg = await ctx.db
          .query("orgSubscriptions")
          .withIndex("by_organization", (q) => q.eq("organizationId", pendingOrgId))
          .first();
        if (byOrg?.pendingUpgrade?.subscriptionId === subId) {
          sub = byOrg;
          viaPending = true;
        } else if (byOrg?.lastProviderSubscriptionId === subId) {
          // Assinatura que o app apagou (cancelamento/reembolso): só webhook tardio.
          sub = byOrg;
          viaLast = true;
        }
      }
    }
    // Cartão (PR 3): assinatura nova de troca/upgrade vinculada a um checkout (pode vir sem externalReference).
    if (!sub && subId) {
      const byMirror = await ctx.db
        .query("orgSubscriptions")
        .withIndex("by_pending_upgrade_subscription", (q) => q.eq("pendingUpgradeSubscriptionId", subId))
        .first();
      if (byMirror?.pendingUpgrade?.subscriptionId === subId) {
        sub = byMirror;
        viaPending = true;
      }
    }
    // Assinatura apagada/desvinculada (cancelamento do app ou VIP do /admin) sem `externalReference` (cartão):
    // casa pelo id guardado em `lastProviderSubscriptionId`. Cai no `viaLast`: só espelha a fatura.
    if (!sub && subId) {
      const byLast = await ctx.db
        .query("orgSubscriptions")
        .withIndex("by_last_provider_subscription", (q) => q.eq("lastProviderSubscriptionId", subId))
        .first();
      if (byLast) {
        sub = byLast;
        viaLast = true;
      }
    }
    if (!sub) {
      if (invoiceOrgId) return await finish("processed", "fatura atualizada; sem assinatura vinculada", invoiceOrgId);
      // Assinatura de um checkout nosso que não está pendente (substituído, pago numa aba antiga):
      // órfã. Nada muda; o relatório (`cardOrphans`) lista e o Eric decide (nunca automático com dinheiro).
      if (ev.providerCheckoutId && !ev.event.startsWith("CHECKOUT_")) {
        if (refOrgId) await auditWebhook(ctx, refOrgId, ev.event, "assinatura de checkout sem pendência (órfã)", "high", now);
        return await finish("failed", `${CHECKOUT_ORPHAN}: checkout sem pendência`, refOrgId ?? undefined);
      }
      return await finish("ignored", "sem assinatura vinculada");
    }
    const orgId = sub.organizationId;
    if (refOrgId && refOrgId !== orgId) {
      await auditWebhook(ctx, orgId, ev.event, "externalReference diverge da assinatura", "high", now);
      return await finish("failed", "organização divergente", orgId);
    }
    const customer = payment?.customer ?? subscription?.customer ?? null;
    // Assinatura antiga apagada pelo app (`viaLast`) pode ser de outro cliente: a fatura trocada por cartão
    // tinha o nosso cliente; o cartão, o cliente que o Asaas criou no checkout.
    const pendingCardCustomer = viaPending && sub.pendingUpgrade?.customerId !== undefined && customer === sub.pendingUpgrade.customerId;
    if (customer && sub.providerCustomerId && customer !== sub.providerCustomerId && !viaLast && !pendingCardCustomer) {
      await auditWebhook(ctx, orgId, ev.event, "cliente do pagamento diverge do cadastrado", "high", now);
      return await finish("failed", "cliente divergente", orgId);
    }
    if (subId && !viaPending && !viaLast && sub.providerSubscriptionId !== subId) {
      return invoiceOrgId
        ? await finish("processed", "fatura atualizada; assinatura antiga", orgId)
        : await finish("ignored", "assinatura antiga", orgId);
    }
    const org = await ctx.db.get(orgId);
    if (!org) return await finish("ignored", "organização removida");

    // ── Upgrade: a assinatura NOVA só troca o plano quando o 1º pagamento dela confirma ──
    if (viaPending && sub.pendingUpgrade) {
      if (!payment) return await finish("ignored", "pagamento não encontrado", orgId);
      await upsertInvoiceFromPayment(ctx, { organizationId: orgId, payment, now });
      const confirmed = isPaymentReceivedEvent(ev.event);
      // Vencida, estornada, criada...: só espelha a fatura. Nada muda na org até pagar.
      if (!confirmed || !isPaidStatus(payment.status)) return await finish("processed", "troca de plano aguardando pagamento", orgId);
      const up = sub.pendingUpgrade;
      const oldSubscriptionId = sub.providerSubscriptionId;
      const { updatedAt: _u, cardGraceUntil: _g, ...billingNoStamp } = org.billing ?? { status: "legacy" as const, updatedAt: 0 };
      void _u;
      void _g;
      const current: OrgBillingInput = billingNoStamp;
      const wasBlocked = !resolveEntitlements(org, now).outboundAllowed;
      const addons =
        up.plan === "essencial"
          ? { ...(current.addons ?? {}), groups: up.groupsAddon }
          : current.addons
            ? { ...current.addons, groups: undefined }
            : undefined;
      const priceLock = lockAfterPlanChange(current.priceLock, current.plan, up.plan);
      // Fim do ciclo = vencimento desta fatura paga + 1 ciclo (não o `nextDueDate` da assinatura).
      const paidDue = dayToMs(payment.dueDate);
      const nextDue = paidDue !== undefined ? periodEndAfter(paidDue, up.cycle) : undefined;
      try {
        await applySubscriptionChange(ctx, {
          organizationId: orgId,
          patch: {
            billing: { ...current, plan: up.plan, status: "active", ...(addons ? { addons } : {}), priceLock },
            subscription: {
              paymentStatus: "ok",
              graceUntil: undefined,
              providerSubscriptionId: up.subscriptionId,
              billingCycle: up.cycle,
              basePriceCents: up.monthlyCents,
              addons: { groupsAddon: up.groupsAddon, extraChannels: sub.addons?.extraChannels ?? current.extraChannels ?? 0 },
              chargeCents: subscription?.value !== undefined ? Math.round(subscription.value * 100) : up.chargeCents,
              currentPeriodStart: now,
              currentPeriodEnd: nextDue,
              pendingUpgrade: undefined,
              pendingUpgradeSubscriptionId: undefined,
              pendingPlanChange: undefined,
              scheduledChange: undefined,
              cancelAt: undefined,
              // Cartão (PR 3): a forma de pagamento, o cliente do Asaas e o cartão passam a ser os da nova; a
              // antiga fica só para casar webhook tardio (ela sai pelo `internalCancelReplacedSubscription`).
              ...(up.kind !== undefined
                ? {
                    paymentMethod: "card" as const,
                    ...(up.customerId ? { providerCustomerId: up.customerId } : {}),
                    cardBrand: up.cardBrand,
                    cardLast4: up.cardLast4,
                    cardIssue: undefined,
                    ...(oldSubscriptionId && oldSubscriptionId !== up.subscriptionId ? { lastProviderSubscriptionId: oldSubscriptionId } : {}),
                  }
                : {}),
            },
          },
          source: "webhook",
          reason: up.kind === "switch" ? "Troca para cartão concluída (1º pagamento confirmado)" : "Upgrade de plano pago (Asaas)",
        });
      } catch (e) {
        if (isInvalidTransition(e)) return await finish("ignored", `invalid_transition ${e.data.from}->${e.data.to}`, orgId);
        throw e;
      }
      if (wasBlocked) await rearmScheduledMessagesForOrg(ctx, orgId);
      // A assinatura nova (checkout do cartão nasce sem descrição) passa a ser a da org: best-effort.
      await ctx.scheduler.runAfter(0, internal.billingAsaas.internalSyncSubscriptionDescription, { organizationId: orgId, reason: "upgrade_link" });
      // A assinatura antiga e as faturas abertas dela saem: o cliente não pode pagar duas vezes.
      if (oldSubscriptionId && oldSubscriptionId !== up.subscriptionId) {
        await cancelOpenInvoicesForSubscription(ctx, orgId, oldSubscriptionId, now);
        await ctx.scheduler.runAfter(0, internal.billingAsaas.internalCancelReplacedSubscription, {
          organizationId: orgId,
          subscriptionId: oldSubscriptionId,
          // Cobrança da antiga paga DEPOIS do pedido de upgrade = duplicada: o action a estorna.
          refundPaidSince: up.at,
          attempt: 0,
        });
      }
      await notifyBillingAdmins(ctx, {
        organizationId: orgId,
        type: "plan_payment_received",
        data: {
          planLabel: PLANS[up.plan].label,
          ...(payment.value !== undefined ? { amountBrl: formatBrl(payment.value) } : {}),
          ...(up.kind === "switch" ? { cardSwitch: true } : {}),
          // Forma da assinatura NOVA (tabela do e-mail do #159): checkout de cartão (`kind`) = cartão.
          paymentMethod: up.kind !== undefined || sub.paymentMethod === "card" ? ("card" as const) : ("invoice" as const),
        },
        dedupeKey: `plan_payment_received:${payment.id}`,
      });
      // Troca de cartão/forma de pagamento não é troca de plano: sem `plan_changed` (seria mentira).
      if (up.kind !== "switch") {
        await notifyBillingAdmins(ctx, {
          organizationId: orgId,
          type: "plan_changed",
          data: { planLabel: PLANS[up.plan].label },
          dedupeKey: `plan_changed:${payment.id}`,
        });
      }
      return await finish("processed", undefined, orgId);
    }
    if (viaPending) return await finish("ignored", "assinatura de upgrade sem pendência", orgId);

    // ── Assinatura já apagada pelo app: só espelha a fatura; o estorno da 1ª fatura fecha o reembolso ──
    if (viaLast) {
      if (payment) await upsertInvoiceFromPayment(ctx, { organizationId: orgId, payment, now });
      // Só fecha o reembolso se a org NÃO tem assinatura viva: org que saiu do VIP e assinou de novo tem outra
      // assinatura (Y) e o estorno da fatura da antiga (X) não pode cancelá-la nem largar o id de Y.
      const hasLiveLink =
        sub.providerSubscriptionId !== undefined ||
        sub.pendingUpgrade !== undefined ||
        sub.pendingUpgradeSubscriptionId !== undefined ||
        sub.pendingCheckout !== undefined ||
        sub.pendingCheckoutId !== undefined ||
        sub.pendingAdjustment !== undefined ||
        sub.pendingAdjustmentRef !== undefined;
      if (ev.event === "PAYMENT_REFUNDED" && payment && !hasLiveLink && (await closeRefundIfFirstInvoice(ctx, { organizationId: orgId, sub, org, payment, now }))) {
        return await finish("processed", "reembolso concluído pelo estorno", orgId);
      }
      return await finish("processed", "assinatura encerrada pelo app", orgId);
    }

    switch (ev.event) {
      case "PAYMENT_CREATED":
      case "PAYMENT_UPDATED":
      case "PAYMENT_DELETED": {
        if (!payment) return await finish("ignored", "pagamento não encontrado", orgId);
        await upsertInvoiceFromPayment(ctx, { organizationId: orgId, payment, now });
        return await finish("processed", undefined, orgId);
      }

      case "PAYMENT_CONFIRMED":
      case "PAYMENT_RECEIVED":
      case "PAYMENT_RECEIVED_IN_CASH": {
        if (!payment) return await finish("ignored", "pagamento não encontrado", orgId);
        if (!isPaidStatus(payment.status)) return await finish("ignored", `pagamento ${payment.status ?? "sem status"}`, orgId);
        // Lê ANTES do upsert, só para o motivo gravado: fatura local `paid` NÃO prova que este pagamento já
        // renovou (Pix/boleto não têm CONFIRMED; PAYMENT_UPDATED/OVERDUE espelham a fatura como paga antes).
        // Quem decide é o período (`advancesPeriod`) e o que resta vencido.
        const prior = await ctx.db
          .query("billingInvoices")
          .withIndex("by_provider_payment_id", (q) => q.eq("providerPaymentId", payment.id))
          .first();
        const alreadyPaid = prior?.organizationId === orgId && prior.status === "paid";
        await upsertInvoiceFromPayment(ctx, { organizationId: orgId, payment, now });
        const billing = org.billing;
        const targetPlan = sub.pendingPlanChange?.plan ?? billing?.plan;
        // Fim do ciclo = vencimento desta fatura paga + 1 ciclo (não o `nextDueDate` da assinatura).
        const paidDue = dayToMs(payment.dueDate);
        // Downgrade de ciclo agendado (ex.: anual -> mensal): a fatura que vence a partir de `effectiveAt` já é
        // do ciclo novo, mesmo paga antes de o cron aplicar a troca.
        const cycle =
          sub.scheduledChange && paidDue !== undefined && paidDue >= sub.scheduledChange.effectiveAt ? sub.scheduledChange.cycle : sub.billingCycle;
        const nextDue = paidDue !== undefined ? periodEndAfter(paidDue, cycle) : undefined;
        // Pagamento que não faz o ciclo andar (RECEIVED tardio do cartão, 2º CONFIRMED, fim gravado adiantado).
        const advancesPeriod = sub.currentPeriodEnd === undefined || nextDue === undefined || nextDue > sub.currentPeriodEnd;
        const paidSub = {
          paymentStatus: "ok" as const,
          graceUntil: undefined,
          // Cartão: cobrança confirmada encerra a recusa anterior.
          cardIssue: undefined,
          ...nextPaidPeriod({ currentStart: sub.currentPeriodStart, currentEnd: sub.currentPeriodEnd, nextDue, now }),
          ...(subscription?.value !== undefined ? { chargeCents: Math.round(subscription.value * 100) } : {}),
        };
        const paidOnPlan = !!billing && (billing.status === "active" || billing.status === "past_due") && billing.plan === targetPlan;
        if (targetPlan && paidOnPlan && !advancesPeriod) {
          // Org já paga e o ciclo não anda: só a fatura (já espelhada), sem recibo. Mas o atraso só fica se
          // OUTRA fatura segue vencida; senão este pagamento quitou o atraso e cai na renovação abaixo
          // (`nextPaidPeriod` mantém o fim gravado).
          const needsClear = billing.status === "past_due" || sub.paymentStatus !== "ok";
          let stillOverdue = false;
          if (needsClear) {
            const recent = await ctx.db
              .query("billingInvoices")
              .withIndex("by_organization_and_due_date", (q) => q.eq("organizationId", orgId))
              .order("desc")
              .take(60);
            stillOverdue = recent.some((i) => i.status === "overdue" && i.providerPaymentId !== payment.id);
          }
          if (!needsClear || stillOverdue) {
            // Dinheiro real descartado (não é o RECEIVED de um pagamento já pago): fica o rastro.
            if (!alreadyPaid) await auditWebhook(ctx, orgId, ev.event, "pagamento de ciclo anterior", "medium", now);
            return await finish("processed", alreadyPaid ? "pagamento já registrado como pago" : "pagamento de ciclo anterior", orgId);
          }
        }
        let activated = false;
        try {
          if (!targetPlan) {
            // Sem plano pendente nem gravado (ex.: venda manual sem checkout): só registra o pagamento.
            await applySubscriptionChange(ctx, { organizationId: orgId, patch: { subscription: paidSub }, source: "webhook", reason: "Pagamento confirmado (Asaas)", audit: "none" });
          } else if (billing && paidOnPlan) {
            // Renovação: org já paga. past_due volta a active; active só carimba o pagamento.
            const { updatedAt: _u, ...current } = billing;
            void _u;
            await applySubscriptionChange(ctx, {
              organizationId: orgId,
              patch: { ...(billing.status === "past_due" ? { billing: { ...current, status: "active" as const } } : {}), subscription: paidSub },
              source: "webhook",
              reason: "Pagamento confirmado (Asaas)",
              ...(billing.status === "active" ? { audit: "none" as const } : {}),
            });
          } else {
            // Ativação (trial, read_only, canceled, legacy ou sem plano) ou troca de plano. A carência do
            // cartão no teste (`cardGraceUntil`) não serve mais a uma org paga.
            const { updatedAt: _u, cardGraceUntil: _g, ...billingNoStamp } = billing ?? { status: "legacy" as const, updatedAt: 0 };
            void _u;
            void _g;
            const current: OrgBillingInput = billingNoStamp;
            const wasBlocked = !resolveEntitlements(org, now).outboundAllowed;
            const groups = targetPlan === "essencial" && sub.addons?.groupsAddon === true;
            const addons = targetPlan === "essencial" ? { ...(current.addons ?? {}), groups } : current.addons ? { ...current.addons, groups: undefined } : undefined;
            // Canais extras escolhidos no checkout (C1) passam a valer com o pagamento.
            const extras = sub.addons?.extraChannels;
            await applySubscriptionChange(ctx, {
              organizationId: orgId,
              patch: {
                billing: {
                  ...current,
                  plan: targetPlan,
                  status: "active",
                  ...(addons ? { addons } : {}),
                  ...(extras !== undefined ? { extraChannels: extras } : {}),
                },
                subscription: { ...paidSub, pendingPlanChange: undefined },
              },
              source: "webhook",
              reason: "Pagamento confirmado (Asaas)",
            });
            // Saiu do modo leitura: as agendadas retidas voltam (campanhas pausadas: o cliente retoma).
            if (wasBlocked) await rearmScheduledMessagesForOrg(ctx, orgId);
            activated = true;
          }
        } catch (e) {
          if (isInvalidTransition(e)) return await finish("ignored", `invalid_transition ${e.data.from}->${e.data.to}`, orgId);
          throw e;
        }
        // A assinatura passou a refletir o plano (o checkout do Asaas a cria sem descrição): best-effort.
        if (activated) {
          await ctx.scheduler.runAfter(0, internal.billingAsaas.internalSyncSubscriptionDescription, { organizationId: orgId, reason: "activation" });
        }
        // Recibo: aviso aos admins (o Asaas já manda o e-mail dele ao cliente, então só admins).
        const nextEnd = paidSub.currentPeriodEnd;
        await notifyBillingAdmins(ctx, {
          organizationId: orgId,
          type: "plan_payment_received",
          data: {
            ...(targetPlan ? { planLabel: PLANS[targetPlan].label } : {}),
            ...(payment.value !== undefined ? { amountBrl: formatBrl(payment.value) } : {}),
            // Forma de pagamento: a da assinatura. Cartão recorrente (`paymentMethod:"card"`, checkout do
            // Asaas) ou fatura (`billingType: "UNDEFINED"`: Pix, boleto OU cartão avulso; o rótulo cobre os três).
            paymentMethod: sub.paymentMethod === "card" ? ("card" as const) : ("invoice" as const),
            // Próxima cobrança: o fim do ciclo gravado acima (`paidSub`, não o vencimento pago + 1 ciclo, que numa
            // fatura antiga paga com atraso seria uma data passada) e o valor dela. Fim já passado, ou cancelamento
            // agendado: sem a linha. Com troca agendada até essa data, vale o valor do plano novo.
            ...(nextEnd !== undefined && nextEnd > now && sub.cancelAt === undefined
              ? (() => {
                  const change = sub.scheduledChange && sub.scheduledChange.effectiveAt <= nextEnd ? sub.scheduledChange : undefined;
                  const cents = change?.chargeCents ?? paidSub.chargeCents ?? sub.chargeCents;
                  return {
                    nextChargeDate: formatDueDay(nextEnd),
                    ...(cents !== undefined ? { nextChargeBrl: formatBrl(cents / 100) } : {}),
                  };
                })()
              : {}),
          },
          dedupeKey: `plan_payment_received:${payment.id}`,
        });
        return await finish("processed", undefined, orgId);
      }

      case "PAYMENT_OVERDUE": {
        if (!payment) return await finish("ignored", "pagamento não encontrado", orgId);
        await upsertInvoiceFromPayment(ctx, { organizationId: orgId, payment, now });
        // Fora de ordem (ex.: RECEIVED chegou antes do OVERDUE atrasado): vale o estado RELIDO.
        if (payment.status !== "OVERDUE") return await finish("ignored", `pagamento ${payment.status ?? "sem status"}, não vencido`, orgId);
        const due = dayToMs(payment.dueDate);
        const graceUntil = (due ?? now) + GRACE_DAYS * DAY_MS;
        const status = org.billing?.status;
        try {
          if (status === "active") {
            // active -> past_due (libera igual; o aviso é o recurso). NUNCA read_only.
            await setBillingStatus(ctx, { organizationId: orgId, status: "past_due", paymentStatus: "overdue", graceUntil, source: "webhook", reason: "Fatura vencida (Asaas)" });
            await notifyBillingAdmins(ctx, {
              organizationId: orgId,
              type: "plan_payment_overdue",
              data: { dueDate: brDay(payment.dueDate) },
              dedupeKey: `plan_payment_overdue:${payment.id}`,
            });
          } else {
            // past_due já avisado; trial/read_only/canceled/legacy: só marca o pagamento, sem mudar status.
            await applySubscriptionChange(ctx, { organizationId: orgId, patch: { subscription: { paymentStatus: "overdue", ...(status === "past_due" ? { graceUntil } : {}) } }, source: "webhook", reason: "Fatura vencida (Asaas)", audit: "none" });
          }
        } catch (e) {
          if (isInvalidTransition(e)) return await finish("ignored", `invalid_transition ${e.data.from}->${e.data.to}`, orgId);
          throw e;
        }
        return await finish("processed", undefined, orgId);
      }

      case "PAYMENT_CREDIT_CARD_CAPTURE_REFUSED": {
        // D5/D6: cartão recusado. Relido pago (fora de ordem) = nada. Senão espelha a fatura, marca
        // `cardIssue` e avisa UMA vez por cobrança (mesma chave do PAYMENT_OVERDUE: no cartão a recusa JÁ é o
        // aviso de atraso, D5/D6; só chega aqui assinatura de cartão, ver abaixo). Status não muda: quem leva
        // `active` a `past_due` é o PAYMENT_OVERDUE relido; nunca `read_only` por evento.
        if (!payment) return await finish("ignored", "pagamento não encontrado", orgId);
        // Revisão final (M1): quem paga por FATURA (cartão avulso na página do Asaas recusado) não tem
        // cartão salvo para trocar: só espelha a fatura, sem `cardIssue` nem aviso.
        if (sub.paymentMethod !== "card") {
          await upsertInvoiceFromPayment(ctx, { organizationId: orgId, payment, now });
          return await finish("processed", "recusa de cartão em fatura", orgId);
        }
        if (isPaidStatus(payment.status)) {
          await upsertInvoiceFromPayment(ctx, { organizationId: orgId, payment, now });
          return await finish("ignored", "pagamento já confirmado (fora de ordem)", orgId);
        }
        await upsertInvoiceFromPayment(ctx, { organizationId: orgId, payment, now });
        if (sub.cardIssue?.paymentId !== payment.id) {
          await applySubscriptionChange(ctx, {
            organizationId: orgId,
            patch: { subscription: { cardIssue: { paymentId: payment.id, at: now } } },
            source: "webhook",
            reason: "Cartão recusado na cobrança (Asaas)",
          });
          // Alerta de plataforma ao dono NA HORA (1x por cobrança, pelo mesmo `if`). VIP (legacy/quiet)
          // fica fora. Best-effort: nunca derruba o processamento do webhook.
          if (!billingWatchExcluded(org.billing)) {
            try {
              await platformAlert(ctx, {
                kind: CARD_REFUSED_ALERT_KIND,
                severity: "warning",
                throttleMs: CARD_REFUSED_ALERT_THROTTLE_MS,
                ...cardRefusedAlertText({
                  orgName: org.name,
                  paymentId: payment.id,
                  ...(payment.value !== undefined ? { valueBrl: formatBrl(payment.value) } : {}),
                }),
              });
            } catch (e) {
              console.error(`[billingAsaas] alerta ${CARD_REFUSED_ALERT_KIND} falhou: ${e instanceof Error ? e.name : "erro"}`);
            }
          }
        }
        const due = brDay(payment.dueDate);
        const trialEnd = org.billing?.status === "trial" ? trialEndOf(org.billing) : undefined;
        await notifyBillingAdmins(ctx, {
          organizationId: orgId,
          type: "plan_payment_overdue",
          data: {
            reason: "card_refused",
            paymentMethod: "card",
            ...(trialEnd !== undefined ? { endsAt: brDayOfMs(trialEnd) } : {}),
            ...(payment.value !== undefined ? { amountBrl: formatBrl(payment.value) } : {}),
            ...(due ? { dueDate: due } : {}),
          },
          dedupeKey: `plan_payment_overdue:${payment.id}`,
        });
        return await finish("processed", undefined, orgId);
      }

      case "SUBSCRIPTION_CREATED":
        // Assinatura já vinculada (o vínculo do cartão roda antes, na action): nada a mudar.
        return await finish("processed", "assinatura criada", orgId);

      case "PAYMENT_REFUNDED": {
        if (payment) await upsertInvoiceFromPayment(ctx, { organizationId: orgId, payment, now });
        // Reembolso feito pelo app (`requestRefund`): já auditado lá; o estorno só confirma a fatura.
        if (sub.refundedAt !== undefined) return await finish("processed", "reembolso do app", orgId);
        // Estorno da 1ª fatura sem `refundedAt` (a ação caiu no meio): fecha o estado como o reembolso do app.
        if (payment && (await closeRefundIfFirstInvoice(ctx, { organizationId: orgId, sub, org, payment, now }))) {
          return await finish("processed", "reembolso concluído pelo estorno", orgId);
        }
        // Estorno: só o paymentStatus + audit high. Quem decide o que fazer com a conta é o Eric.
        await applySubscriptionChange(ctx, { organizationId: orgId, patch: { subscription: { paymentStatus: "pending" } }, source: "webhook", reason: "Pagamento estornado (Asaas)", severity: "high" });
        return await finish("processed", undefined, orgId);
      }

      case "SUBSCRIPTION_DELETED":
      case "SUBSCRIPTION_INACTIVATED": {
        // Encerrada por nós (cancelamento agendado, reembolso): o app já sabe, não é "problema".
        if (sub.cancelAt !== undefined) return await finish("ignored", "cancelamento pelo app", orgId);
        // Assinatura acabou: a carência legada do cartão (campo sem escritor desde 08/12) não vale mais.
        const graceClear = org.billing?.status === "trial" ? withoutCardGrace(org.billing) : null;
        await applySubscriptionChange(ctx, {
          organizationId: orgId,
          patch: { ...(graceClear ? { billing: graceClear } : {}), subscription: { paymentStatus: "pending" } },
          source: "webhook",
          reason: "Assinatura encerrada no Asaas",
          severity: "high",
        });
        return await finish("processed", undefined, orgId);
      }

      default:
        return await finish("ignored", "evento não tratado", orgId);
    }
  },
});

// ── Fim da trava de preço: reprecifica a assinatura para a tabela ───────────

/** Plano de repreço da org (ou null se não há o que fazer). `now` vem do chamador (action). */
export const internalRepriceContext = internalQuery({
  args: { organizationId: v.id("organizations"), now: v.number() },
  returns: v.union(
    v.null(),
    v.object({
      providerSubscriptionId: v.string(),
      chargeBrl: v.number(),
      monthlyCents: v.number(),
      lockUntil: v.number(),
    })
  ),
  handler: async (ctx, args) => {
    const org = await ctx.db.get(args.organizationId);
    const sub = await ctx.db
      .query("orgSubscriptions")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .first();
    const plan = repriceAfterLockExpiry(org, sub, args.now);
    if (!plan) return null;
    return {
      providerSubscriptionId: plan.providerSubscriptionId,
      chargeBrl: plan.chargeBrl,
      monthlyCents: Math.round(plan.monthlyBrl * 100),
      lockUntil: plan.lockUntil,
    };
  },
});

/** Carimba o repreço pela porta (audit high) e guarda o `until` já tratado. Revalida (idempotente). */
export const internalRecordReprice = internalMutation({
  args: { organizationId: v.id("organizations"), monthlyCents: v.number(), lockUntil: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const org = await ctx.db.get(args.organizationId);
    const sub = await ctx.db
      .query("orgSubscriptions")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .first();
    const plan = repriceAfterLockExpiry(org, sub, Date.now());
    if (!plan || plan.lockUntil !== args.lockUntil) return null;
    await applySubscriptionChange(ctx, {
      organizationId: args.organizationId,
      patch: { subscription: { basePriceCents: args.monthlyCents, priceLockedUntil: args.lockUntil } },
      source: "cron",
      reason: "Fim do desconto/trava: assinatura reprecificada para a tabela",
      severity: "high",
    });
    return null;
  },
});

/**
 * Chamada pelo cron diário (`internalBillingTick`) para cada org pagante cuja trava venceu:
 * PUT na assinatura do Asaas (só as próximas cobranças) e depois o carimbo. Falhou na API: nada é
 * carimbado, e o cron tenta de novo amanhã.
 */
export const internalRepriceExpiredLock = internalAction({
  args: { organizationId: v.id("organizations") },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (!isAsaasEnabled()) return null;
    const plan = await ctx.runQuery(internal.billingAsaas.internalRepriceContext, {
      organizationId: args.organizationId,
      now: Date.now(),
    });
    if (!plan) return null;
    try {
      await updateSubscriptionValue(plan.providerSubscriptionId, plan.chargeBrl);
    } catch {
      return null;
    }
    await ctx.runMutation(internal.billingAsaas.internalRecordReprice, {
      organizationId: args.organizationId,
      monthlyCents: plan.monthlyCents,
      lockUntil: plan.lockUntil,
    });
    return null;
  },
});

// ── Reconciliação de faturas (ops) ──────────────────────────────────────────

/** Página de faturas abertas (pending/overdue) com id de pagamento do provedor. Só leitura. */
export const internalOpenInvoicesPage = internalQuery({
  args: {
    organizationId: v.optional(v.id("organizations")),
    cursor: v.optional(v.union(v.string(), v.null())),
    pageSize: v.optional(v.number()),
  },
  returns: v.object({
    items: v.array(
      v.object({
        invoiceId: v.id("billingInvoices"),
        organizationId: v.id("organizations"),
        providerPaymentId: v.string(),
        status: v.string(),
      })
    ),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    const numItems = Math.min(Math.max(Math.floor(args.pageSize ?? 50), 1), 100);
    const orgId = args.organizationId;
    const page = orgId
      ? await ctx.db
          .query("billingInvoices")
          .withIndex("by_organization_and_due_date", (q) => q.eq("organizationId", orgId))
          .paginate({ numItems, cursor: args.cursor ?? null })
      : await ctx.db.query("billingInvoices").paginate({ numItems, cursor: args.cursor ?? null });
    const items = page.page
      .filter((r) => (r.status === "pending" || r.status === "overdue") && r.providerPaymentId !== undefined)
      .map((r) => ({
        invoiceId: r._id,
        organizationId: r.organizationId,
        providerPaymentId: r.providerPaymentId!,
        status: r.status as string,
      }));
    return { items, isDone: page.isDone, continueCursor: page.continueCursor };
  },
});

/** Corrige SÓ o status da fatura (nunca o estado da org). `paidAt` só para `paid`. */
export const internalSetInvoiceStatus = internalMutation({
  args: {
    invoiceId: v.id("billingInvoices"),
    status: v.union(v.literal("pending"), v.literal("paid"), v.literal("overdue"), v.literal("canceled"), v.literal("refunded")),
    paidAt: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const inv = await ctx.db.get(args.invoiceId);
    if (!inv) return null;
    const statsFields = await noteInvoiceStatusTransition(ctx, inv, args.status, inv.amountCents, args.status === "paid" ? (args.paidAt ?? Date.now()) : Date.now(), { organizationId: inv.organizationId, invoiceId: inv._id });
    await ctx.db.patch(inv._id, {
      ...statsFields,
      status: args.status,
      ...(args.status === "paid" ? { paidAt: inv.paidAt ?? args.paidAt ?? Date.now() } : {}),
      updatedAt: Date.now(),
    });
    return null;
  },
});

// ── Ciclo de vida self-service: troca de plano, cancelamento, reembolso, dados de cobrança ──

const cycleValidator = v.union(v.literal("monthly"), v.literal("yearly"));
const scheduledChangeValidator = v.object({
  plan: planKeyValidator,
  cycle: cycleValidator,
  effectiveAt: v.number(),
  chargeCents: v.number(),
  groupsAddon: v.optional(v.boolean()),
  extraChannels: v.optional(v.number()),
});
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/**
 * Contexto das ações de ciclo de vida (`settings:manage` + conta com e-mail). Sem documento nem
 * e-mail na saída. `firstPaid` é a primeira fatura de assinatura paga (regra do reembolso).
 */
export const lifecycleContextValidator = v.object({
    quiet: v.boolean(),
    status: v.union(v.string(), v.null()),
    plan: v.union(planKeyValidator, v.null()),
    groupsAddon: v.boolean(),
    extraChannels: v.number(),
    priceLock: v.union(
      v.null(),
      v.object({
        kind: v.union(v.literal("founder"), v.literal("frozen")),
        monthlyBrl: v.optional(v.number()),
        discountPct: v.optional(v.number()),
        until: v.optional(v.number()),
      })
    ),
    providerSubscriptionId: v.union(v.string(), v.null()),
    providerCustomerId: v.union(v.string(), v.null()),
    cycle: v.union(v.literal("monthly"), v.literal("yearly"), v.literal("quarterly"), v.null()),
    currentPeriodEnd: v.union(v.number(), v.null()),
    chargeCents: v.union(v.number(), v.null()),
    cancelAt: v.union(v.number(), v.null()),
    scheduledChange: v.union(v.null(), scheduledChangeValidator),
    pendingUpgradeSubscriptionId: v.union(v.string(), v.null()),
    /** Cartão recorrente: forma da assinatura atual (ausente = fatura). */
    paymentMethod: v.optional(v.union(v.literal("card"), v.literal("invoice"))),
    /** Checkout de cartão aberto (cancelar/reembolsar o encerram; substituir confere se já foi pago). */
    pendingCheckout: v.optional(pendingCheckoutValidator),
    /** Cobrança de cartão recusada em aberto (D12: a troca de cartão cobra hoje). */
    hasCardIssue: v.optional(v.boolean()),
    /** Tipo do `pendingUpgrade` (ausente = upgrade por fatura). */
    pendingUpgradeKind: v.optional(v.union(v.literal("upgrade"), v.literal("switch"))),
    /** Upgrade justo: ajuste (cobrança avulsa do pró-rata) em andamento e a forma dele. */
    pendingAdjustmentMethod: v.optional(v.union(v.literal("card"), v.literal("invoice"))),
    /** Celular do tomador gravado (P1): só presença; o número não sai daqui. */
    hasBillingPhone: v.optional(v.boolean()),
    refundedAt: v.union(v.number(), v.null()),
    openInvoices: v.array(v.object({ status: v.string(), dueDate: v.number() })),
    /** Faturas de assinatura pagas (ou estornadas) da org: o reembolso exige EXATAMENTE 1. */
    paidCount: v.number(),
    /** Vencimento da última fatura paga da assinatura atual: base do fim do ciclo (+ 1 ciclo). */
    lastPaidDue: v.union(v.number(), v.null()),
    firstPaid: v.union(
      v.null(),
      v.object({
        id: v.string(),
        status: v.string(),
        paidAt: v.number(),
        providerPaymentId: v.union(v.string(), v.null()),
        amountCents: v.number(),
      })
    ),
    /** Fim do ciclo pela MESMA regra da prévia (`resolvePeriod`): o gravado ou a última fatura paga + 1 ciclo. */
    resolvedPeriodEnd: v.optional(v.union(v.number(), v.null())),
    /** Upgrade justo: cobranças avulsas do pró-rata pagas (o reembolso devolve junto, ver `runRefund`). */
    paidAdjustments: v.optional(v.array(v.object({ providerPaymentId: v.string(), paidAt: v.number() }))),
    /** B1: assinatura apagada pelo cancelamento (fonte do cartão salvo na reativação). Só id. */
    lastProviderSubscriptionId: v.optional(v.union(v.string(), v.null())),
    /** B1: cobranças pagas dessa assinatura, da mais recente (outra fonte do cartão salvo). Até 3 ids. */
    lastPaidPaymentIds: v.optional(v.array(v.string())),
});

export const internalLifecycleContext = internalQuery({
  args: { organizationId: v.id("organizations") },
  returns: lifecycleContextValidator,
  handler: async (ctx, args) => {
    await requirePermission(ctx, args.organizationId, "settings", "manage");
    await requireAccountWithEmail(ctx);
    const org = await ctx.db.get(args.organizationId);
    if (!org) throw new ConvexError("Organização não encontrada");
    const sub = await ctx.db
      .query("orgSubscriptions")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .first();
    const invoices = await ctx.db
      .query("billingInvoices")
      .withIndex("by_organization_and_due_date", (q) => q.eq("organizationId", args.organizationId))
      .order("desc")
      .take(200);
    const pendingId = sub?.pendingUpgrade?.subscriptionId ?? null;
    const first = firstPaidInvoice(invoices);
    let lastPaidDue: number | null = null;
    for (const i of invoices) {
      if (i.kind !== "subscription" || i.status !== "paid") continue;
      // Só a assinatura atual (ou fatura antiga sem o id): depois de um upgrade, as da antiga não contam.
      if (i.providerSubscriptionId !== undefined && i.providerSubscriptionId !== sub?.providerSubscriptionId) continue;
      if (lastPaidDue === null || i.dueDate > lastPaidDue) lastPaidDue = i.dueDate;
    }
    return {
      quiet: org.billing?.quiet === true,
      status: org.billing?.status ?? null,
      plan: org.billing?.plan ?? null,
      ...currentPlanAddons(org.billing),
      priceLock: org.billing?.priceLock ? { ...org.billing.priceLock } : null,
      providerSubscriptionId: sub?.providerSubscriptionId ?? null,
      providerCustomerId: sub?.providerCustomerId ?? null,
      cycle: sub?.billingCycle ?? null,
      currentPeriodEnd: sub?.currentPeriodEnd ?? null,
      chargeCents: sub?.chargeCents ?? null,
      cancelAt: sub?.cancelAt ?? null,
      scheduledChange: sub?.scheduledChange ? { ...sub.scheduledChange } : null,
      pendingUpgradeSubscriptionId: pendingId,
      ...(sub?.paymentMethod ? { paymentMethod: sub.paymentMethod } : {}),
      ...(sub?.pendingCheckout ? { pendingCheckout: { ...sub.pendingCheckout } } : {}),
      ...(sub?.cardIssue ? { hasCardIssue: true } : {}),
      ...(sub?.pendingUpgrade?.kind ? { pendingUpgradeKind: sub.pendingUpgrade.kind } : {}),
      ...(sub?.pendingAdjustment ? { pendingAdjustmentMethod: sub.pendingAdjustment.method } : {}),
      ...(sub?.billingPhone ? { hasBillingPhone: true } : {}),
      refundedAt: sub?.refundedAt ?? null,
      // Faturas abertas da assinatura ATUAL (a do upgrade pendente não conta).
      openInvoices: invoices
        .filter((i) => (i.status === "pending" || i.status === "overdue") && i.providerSubscriptionId !== pendingId)
        .slice(0, 10)
        .map((i) => ({ status: i.status as string, dueDate: i.dueDate })),
      paidCount: paidSubscriptionCount(invoices),
      lastPaidDue,
      resolvedPeriodEnd: resolvePeriod({
        currentPeriodEnd: sub?.currentPeriodEnd,
        cycle: sub?.billingCycle,
        invoices,
        subscriptionIds: [sub?.providerSubscriptionId],
      }).periodEnd,
      lastProviderSubscriptionId: sub?.lastProviderSubscriptionId ?? null,
      lastPaidPaymentIds: invoices
        .filter(
          (i) =>
            i.kind === "subscription" &&
            i.status === "paid" &&
            i.providerPaymentId !== undefined &&
            i.providerSubscriptionId !== undefined &&
            i.providerSubscriptionId === (sub?.providerSubscriptionId ?? sub?.lastProviderSubscriptionId)
        )
        .slice(0, 3)
        .map((i) => i.providerPaymentId as string),
      paidAdjustments: invoices.flatMap((i) =>
        i.kind === "addon_proration" && i.status === "paid" && i.providerPaymentId && i.paidAt !== undefined
          ? [{ providerPaymentId: i.providerPaymentId, paidAt: i.paidAt }]
          : []
      ),
      firstPaid: first
        ? {
            id: first._id as string,
            status: first.status as string,
            paidAt: first.paidAt as number,
            providerPaymentId: first.providerPaymentId ?? null,
            amountCents: first.amountCents,
          }
        : null,
    };
  },
});

/** Upgrade: guarda a assinatura NOVA (aguardando o 1º pagamento) e a fatura dela. NÃO muda plano nem status. */
export const internalSaveUpgrade = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    subscriptionId: v.string(),
    plan: planKeyValidator,
    cycle: cycleValidator,
    groupsAddon: v.boolean(),
    monthlyCents: v.number(),
    chargeCents: v.number(),
    /** Upgrade pendente anterior (nunca pago) cancelado no Asaas por este. */
    canceledSubscriptionId: v.optional(v.string()),
    /** Vencimento da assinatura antiga estava a ≤ 3 dias: adiado 7 dias no Asaas (ok) ou não deu (failed). */
    oldDueDatePush: v.optional(v.union(v.literal("ok"), v.literal("failed"))),
    firstPayment: v.optional(paymentLiteValidator),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const now = Date.now();
    const member = await requirePermission(ctx, args.organizationId, "settings", "manage");
    await applySubscriptionChange(ctx, {
      organizationId: args.organizationId,
      patch: {
        subscription: {
          pendingUpgrade: {
            subscriptionId: args.subscriptionId,
            plan: args.plan,
            cycle: args.cycle,
            groupsAddon: args.groupsAddon,
            monthlyCents: args.monthlyCents,
            chargeCents: args.chargeCents,
            at: now,
          },
          // Espelho indexado sempre igual ao `pendingUpgrade` (PR 3).
          pendingUpgradeSubscriptionId: args.subscriptionId,
          checkoutStartedAt: undefined,
        },
      },
      source: "checkout",
      reason:
        `Upgrade de plano solicitado (${PLANS[args.plan].label}, aguardando pagamento)` +
        (args.oldDueDatePush === "ok"
          ? "; vencimento da assinatura anterior adiado 7 dias"
          : args.oldDueDatePush === "failed"
            ? "; NÃO foi possível adiar o vencimento da assinatura anterior (risco de cobrança dupla)"
            : ""),
      actor: member._id,
      severity: "high",
    });
    if (args.canceledSubscriptionId) {
      await cancelOpenInvoicesForSubscription(ctx, args.organizationId, args.canceledSubscriptionId, now);
    }
    if (args.firstPayment) {
      await upsertInvoiceFromPayment(ctx, { organizationId: args.organizationId, payment: args.firstPayment, now });
    }
    return null;
  },
});

/** Downgrade: agenda a troca para o fim do ciclo pago e avisa os admins. O plano atual segue até lá. */
export const internalSaveScheduledChange = internalMutation({
  args: { organizationId: v.id("organizations"), scheduledChange: scheduledChangeValidator, currentPeriodEnd: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const member = await requirePermission(ctx, args.organizationId, "settings", "manage");
    await applySubscriptionChange(ctx, {
      organizationId: args.organizationId,
      patch: { subscription: { scheduledChange: args.scheduledChange, currentPeriodEnd: args.currentPeriodEnd, checkoutStartedAt: undefined } },
      source: "checkout",
      reason: `Troca de plano agendada para o fim do ciclo (${PLANS[args.scheduledChange.plan].label})`,
      actor: member._id,
      severity: "high",
    });
    await notifyBillingAdmins(ctx, {
      organizationId: args.organizationId,
      type: "plan_change_scheduled",
      data: { planLabel: PLANS[args.scheduledChange.plan].label, effectiveAt: brDay(dayOf(args.scheduledChange.effectiveAt)) ?? "" },
      dedupeKey: `plan_change_scheduled:${args.organizationId}:${args.scheduledChange.effectiveAt}:${args.scheduledChange.plan}:${args.scheduledChange.cycle}`,
    });
    return null;
  },
});

/** Desfaz a troca agendada (o valor já foi restaurado no Asaas). */
export const internalClearScheduledChange = internalMutation({
  args: { organizationId: v.id("organizations") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const member = await requirePermission(ctx, args.organizationId, "settings", "manage");
    await applySubscriptionChange(ctx, {
      organizationId: args.organizationId,
      patch: { subscription: { scheduledChange: undefined, checkoutStartedAt: undefined } },
      source: "checkout",
      reason: "Troca de plano agendada desfeita",
      actor: member._id,
      severity: "high",
    });
    return null;
  },
});

/** Cancelamento agendado: a assinatura já foi apagada no Asaas; o acesso segue até `cancelAt`. */
export const internalSaveCancel = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    cancelAt: v.number(),
    /** Upgrade pendente que também foi cancelado no Asaas. */
    canceledPendingSubscriptionId: v.optional(v.string()),
  },
  /** B2: a troca agendada que o cancelamento descartou (o front avisa); `null` = não havia. */
  returns: v.object({ discardedScheduledChange: v.union(v.null(), scheduledChangeValidator) }),
  handler: async (ctx, args) => {
    const now = Date.now();
    const member = await requirePermission(ctx, args.organizationId, "settings", "manage");
    const sub = await ctx.db
      .query("orgSubscriptions")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .first();
    if (!sub?.providerSubscriptionId) throw new ConvexError("Sua conta não tem uma assinatura para cancelar.");
    // Regra: cancelar descarta a troca agendada (a assinatura sai do Asaas; reativar volta ao plano atual).
    // Não é mais silencioso: vai no motivo do audit e volta para a ação.
    const discarded = sub.scheduledChange ? { ...sub.scheduledChange } : null;
    await applySubscriptionChange(ctx, {
      organizationId: args.organizationId,
      patch: {
        subscription: {
          cancelAt: args.cancelAt,
          currentPeriodEnd: args.cancelAt,
          // A assinatura foi apagada no Asaas: o id sai de `providerSubscriptionId` (guardado só para
          // casar webhook tardio) e a org não aparece mais como "com assinatura em cobrança".
          providerSubscriptionId: undefined,
          lastProviderSubscriptionId: sub.providerSubscriptionId,
          scheduledChange: undefined,
          pendingUpgrade: undefined,
          pendingUpgradeSubscriptionId: undefined,
          checkoutStartedAt: undefined,
          // Checkout de cartão aberto (troca/upgrade): já cancelado no Asaas (melhor esforço) e sai daqui.
          pendingCheckout: undefined,
          pendingCheckoutId: undefined,
        },
      },
      source: "checkout",
      reason: discarded
        ? `Cancelamento agendado para o fim do ciclo; troca agendada descartada (${PLANS[discarded.plan].label}, ${discarded.cycle === "yearly" ? "anual" : "mensal"}, ${brDay(dayOf(discarded.effectiveAt)) ?? ""})`
        : "Cancelamento agendado para o fim do ciclo",
      actor: member._id,
      severity: "high",
    });
    await cancelOpenInvoicesForSubscription(ctx, args.organizationId, sub.providerSubscriptionId, now);
    if (args.canceledPendingSubscriptionId) {
      await cancelOpenInvoicesForSubscription(ctx, args.organizationId, args.canceledPendingSubscriptionId, now);
    }
    await notifyBillingAdmins(ctx, {
      organizationId: args.organizationId,
      type: "plan_cancel_scheduled",
      data: { endsAt: brDay(dayOf(args.cancelAt)) ?? "" },
      dedupeKey: `plan_cancel_scheduled:${args.organizationId}:${args.cancelAt}`,
    });
    return { discardedScheduledChange: discarded };
  },
});

/** Reativação antes do fim: assinatura nova com 1º vencimento em `cancelAt` (nada é cobrado agora). */
export const internalSaveReactivate = internalMutation({
  args: { organizationId: v.id("organizations"), subscriptionId: v.string(), firstPayment: v.optional(paymentLiteValidator) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const now = Date.now();
    const member = await requirePermission(ctx, args.organizationId, "settings", "manage");
    const sub = await ctx.db
      .query("orgSubscriptions")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .first();
    if (sub?.cancelAt === undefined) throw new ConvexError("Não há cancelamento agendado para desfazer.");
    await applySubscriptionChange(ctx, {
      organizationId: args.organizationId,
      patch: { subscription: { providerSubscriptionId: args.subscriptionId, cancelAt: undefined, checkoutStartedAt: undefined } },
      source: "checkout",
      reason: "Assinatura reativada antes do fim do ciclo",
      actor: member._id,
      severity: "high",
    });
    if (args.firstPayment) {
      await upsertInvoiceFromPayment(ctx, { organizationId: args.organizationId, payment: args.firstPayment, now });
    }
    return null;
  },
});

/**
 * Fecha o estado local de um reembolso JÁ feito no Asaas: a org vai a `canceled` (modo leitura,
 * exportação liberada), a assinatura fica marcada como reembolsada e apagada, a fatura estornada.
 * Única porta do fechamento: a ação `requestRefund` e o webhook PAYMENT_REFUNDED da 1ª fatura (se a
 * ação caiu no meio) passam por aqui. Audit high.
 */
async function finishRefundCore(
  ctx: MutationCtx,
  args: { organizationId: Id<"organizations">; providerPaymentId: string; source: "checkout" | "webhook"; actor?: Id<"teamMembers">; now: number }
): Promise<void> {
  const { now } = args;
  const org = await ctx.db.get(args.organizationId);
  const sub = await ctx.db
    .query("orgSubscriptions")
    .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
    .first();
  if (!org?.billing || !sub) throw new ConvexError("Organização sem assinatura.");
  const { updatedAt: _u, ...current } = org.billing;
  void _u;
  const paying = current.status === "active" || current.status === "past_due";
  const deletedId = sub.providerSubscriptionId ?? sub.lastProviderSubscriptionId;
  await applySubscriptionChange(ctx, {
    organizationId: args.organizationId,
    patch: {
      ...(paying ? { billing: { ...current, status: "canceled" as const } } : {}),
      subscription: {
        refundedAt: now,
        cancelAt: now,
        currentPeriodEnd: now,
        providerSubscriptionId: undefined,
        lastProviderSubscriptionId: deletedId,
        scheduledChange: undefined,
        pendingUpgrade: undefined,
        pendingUpgradeSubscriptionId: undefined,
        paymentStatus: "pending",
        checkoutStartedAt: undefined,
        pendingCheckout: undefined,
        pendingCheckoutId: undefined,
      },
    },
    source: args.source,
    reason: "Reembolso automático (primeiro pagamento, até 7 dias)",
    actor: args.actor,
    severity: "high",
  });
  const inv = await ctx.db
    .query("billingInvoices")
    .withIndex("by_provider_payment_id", (q) => q.eq("providerPaymentId", args.providerPaymentId))
    .first();
  if (inv && inv.organizationId === args.organizationId) {
    const statsFields = await noteInvoiceStatusTransition(ctx, inv, "refunded", inv.amountCents, now);
    await ctx.db.patch(inv._id, { ...statsFields, status: "refunded", updatedAt: now });
  }
  if (deletedId) await cancelOpenInvoicesForSubscription(ctx, args.organizationId, deletedId, now);
  if (sub.pendingUpgrade) await cancelOpenInvoicesForSubscription(ctx, args.organizationId, sub.pendingUpgrade.subscriptionId, now);
  await pauseCampaignsForReadOnly(ctx, args.organizationId, now);
  await notifyBillingAdmins(ctx, {
    organizationId: args.organizationId,
    type: "plan_refunded",
    data: inv ? { amountBrl: formatBrl(inv.amountCents / 100) } : {},
    dedupeKey: `plan_refunded:${args.organizationId}:${args.providerPaymentId}`,
  });
}

/**
 * Webhook PAYMENT_REFUNDED: se o pagamento estornado é a PRIMEIRA fatura paga da org, a org está paga e
 * ainda não há `refundedAt` (a ação `requestRefund` caiu depois do estorno), fecha o reembolso. Devolve
 * se fechou. Estorno de outra fatura (renovação, upgrade) segue o fluxo antigo (só paymentStatus + audit).
 */
async function closeRefundIfFirstInvoice(
  ctx: MutationCtx,
  args: { organizationId: Id<"organizations">; sub: Doc<"orgSubscriptions">; org: Doc<"organizations">; payment: PaymentEvent; now: number }
): Promise<boolean> {
  if (args.sub.refundedAt !== undefined) return false;
  const status = args.org.billing?.status;
  if (status !== "active" && status !== "past_due") return false;
  if (invoiceStatusOf(args.payment) !== "refunded") return false;
  const invoices = await ctx.db
    .query("billingInvoices")
    .withIndex("by_organization_and_due_date", (q) => q.eq("organizationId", args.organizationId))
    .order("desc")
    .take(200);
  const first = firstPaidInvoice(invoices);
  if (!first || first.providerPaymentId !== args.payment.id) return false;
  await finishRefundCore(ctx, { organizationId: args.organizationId, providerPaymentId: args.payment.id, source: "webhook", now: args.now });
  return true;
}

/** Reembolso automático concluído no Asaas pela ação `requestRefund`. */
export const internalFinishRefund = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    providerPaymentId: v.string(),
    /** Cobranças do ajuste do upgrade estornadas junto (faturas `addon_proration` viram `refunded`). */
    adjustmentPaymentIds: v.optional(v.array(v.string())),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const member = await requirePermission(ctx, args.organizationId, "settings", "manage");
    const { adjustmentPaymentIds, ...rest } = args;
    await finishRefundCore(ctx, { ...rest, source: "checkout", actor: member._id, now: Date.now() });
    const subAfter = await ctx.db
      .query("orgSubscriptions")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .first();
    if (subAfter?.adjustmentRefundIssue) {
      await applySubscriptionChange(ctx, {
        organizationId: args.organizationId,
        patch: { subscription: { adjustmentRefundIssue: undefined } },
        source: "checkout",
        reason: "Reembolso concluído: pendência de estorno do ajuste resolvida",
        audit: "none",
      });
    }
    for (const id of adjustmentPaymentIds ?? []) {
      const inv = await ctx.db
        .query("billingInvoices")
        .withIndex("by_provider_payment_id", (q) => q.eq("providerPaymentId", id))
        .first();
      if (inv && inv.organizationId === args.organizationId && inv.kind === "addon_proration") {
        const statsFields = await noteInvoiceStatusTransition(ctx, inv, "refunded", inv.amountCents, Date.now());
        await ctx.db.patch(inv._id, { ...statsFields, status: "refunded", updatedAt: Date.now() });
      }
    }
    return null;
  },
});

/** Dados de cobrança (nome, documento, e-mail): grava em `orgSubscriptions`; o audit só leva os nomes dos campos. */
export const internalSaveBillingDetails = internalMutation({
  args: { organizationId: v.id("organizations"), billingName: v.string(), billingDocument: v.string(), billingEmail: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const member = await requirePermission(ctx, args.organizationId, "settings", "manage");
    await requireAccountWithEmail(ctx);
    await applySubscriptionChange(ctx, {
      organizationId: args.organizationId,
      patch: { subscription: { billingName: args.billingName, billingDocument: args.billingDocument, billingEmail: args.billingEmail } },
      source: "checkout",
      reason: "Dados de cobrança atualizados",
      actor: member._id,
      severity: "high",
    });
    return null;
  },
});

/**
 * Depois de um upgrade pago: (1) estorna cobranças da assinatura ANTIGA pagas depois do pedido de
 * upgrade (cobrança duplicada: o cliente já pagou o plano novo) e (2) cancela a antiga no Asaas.
 * Melhor esforço, até 5 tentativas (backoff); idempotente (o que já foi estornado não está mais pago).
 * As faturas abertas da antiga já foram canceladas localmente.
 */
export const internalCancelReplacedSubscription = internalAction({
  args: {
    organizationId: v.id("organizations"),
    subscriptionId: v.string(),
    attempt: v.number(),
    /** Instante do pedido de upgrade: pagamentos da antiga a partir daí são duplicados. */
    refundPaidSince: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (!isAsaasEnabled()) return null;
    let failed = false;
    if (args.refundPaidSince !== undefined) {
      try {
        const payments = await listSubscriptionPayments(args.subscriptionId);
        for (const p of payments) {
          if (!isPaidStatus(p.status)) continue;
          const paidDay = dayToMs(p.paymentDate ?? p.confirmedDate ?? undefined);
          // `paidAt` local (instante processado) decide o mesmo dia; sem fatura local vale o dia do pagamento.
          const known = await ctx.runQuery(internal.billingAsaas.internalInvoicePaidAt, { providerPaymentId: p.id });
          const after = known !== null ? known >= args.refundPaidSince : paidDay !== undefined && paidDay >= dayStart(args.refundPaidSince);
          if (!after) continue;
          try {
            await refundPayment(p.id);
            await ctx.runMutation(internal.billingAsaas.internalRecordDuplicateRefund, {
              organizationId: args.organizationId,
              providerPaymentId: p.id,
              amountCents: Math.round((p.value ?? 0) * 100),
            });
          } catch {
            failed = true;
          }
        }
      } catch {
        failed = true;
      }
    }
    try {
      await cancelSubscription(args.subscriptionId);
    } catch (e) {
      if (!(e instanceof AsaasError && e.status === 404)) failed = true;
    }
    if (failed && args.attempt < 4) {
      await ctx.scheduler.runAfter(60_000 * 2 ** args.attempt, internal.billingAsaas.internalCancelReplacedSubscription, {
        organizationId: args.organizationId,
        subscriptionId: args.subscriptionId,
        attempt: args.attempt + 1,
        ...(args.refundPaidSince !== undefined ? { refundPaidSince: args.refundPaidSince } : {}),
      });
    }
    return null;
  },
});

const dayStart = (ms: number) => Math.floor(ms / DAY_MS) * DAY_MS;

/** `paidAt` (ms) da fatura local de um pagamento, ou null se não há fatura paga. */
export const internalInvoicePaidAt = internalQuery({
  args: { providerPaymentId: v.string() },
  returns: v.union(v.number(), v.null()),
  handler: async (ctx, args) => {
    const inv = await ctx.db
      .query("billingInvoices")
      .withIndex("by_provider_payment_id", (q) => q.eq("providerPaymentId", args.providerPaymentId))
      .first();
    return inv?.paidAt ?? null;
  },
});

/** Estorno automático de cobrança duplicada (troca de plano): fatura `refunded`, audit high e aviso. */
export const internalRecordDuplicateRefund = internalMutation({
  args: { organizationId: v.id("organizations"), providerPaymentId: v.string(), amountCents: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const now = Date.now();
    const inv = await ctx.db
      .query("billingInvoices")
      .withIndex("by_provider_payment_id", (q) => q.eq("providerPaymentId", args.providerPaymentId))
      .first();
    if (inv && inv.organizationId === args.organizationId) {
      const statsFields = await noteInvoiceStatusTransition(ctx, inv, "refunded", inv.amountCents, now);
      await ctx.db.patch(inv._id, { ...statsFields, status: "refunded", updatedAt: now });
    }
    await auditWebhook(ctx, args.organizationId, "PAYMENT_DUPLICATE_REFUND", "cobrança duplicada da assinatura anterior estornada após o upgrade", "high", now);
    await notifyBillingAdmins(ctx, {
      organizationId: args.organizationId,
      type: "plan_refunded",
      data: { amountBrl: formatBrl(args.amountCents / 100), duplicate: true },
      dedupeKey: `plan_refunded:${args.organizationId}:${args.providerPaymentId}`,
    });
    return null;
  },
});
