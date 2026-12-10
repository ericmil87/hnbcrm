/**
 * Queries e mutation da tela "Uso e fatura" (billing B3). Fino: a lógica está em
 * `lib/billingViews.ts`, `lib/billingMath.ts` e `lib/entitlements.ts`.
 *
 *  - `getMyEntitlements`: qualquer membro, lê SÓ o doc da org (barata: o banner e os
 *    gates assinam). Preço/priceLock/teto só para quem tem `settings:view`.
 *  - Resto das queries: `settings:view`; a escrita (`setOverage`) é `settings:manage`
 *    + conta com e-mail. Nenhuma query lê o relógio.
 *  - Nunca devolve telefone nem e-mail; nome do contato só com `contacts:view`.
 */
import { ConvexError, v, type Infer } from "convex/values";
import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { action, mutation, query, type ActionCtx, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { getAuthUserId } from "@convex-dev/auth/server";
import { firstPaidInvoice, paidSubscriptionCount, REFUND_WINDOW_MS } from "./lib/refund";
import { billingDayNotBefore, billingDayOf, resolvePeriod } from "./lib/billingPeriod";
import { getActiveMembership, requireAccountWithEmail, requirePermission } from "./lib/auth";
import { hasPermission, resolvePermissions, type Role } from "./lib/permissions";
import { applySubscriptionChange } from "./lib/entitlementsOps";
import { attendanceBillingValidator } from "./schema";
import { isValidMonthKey, monthStartUtcMs, nextMonthStartUtcMs } from "./lib/aiSpend";
import { totalAttendances } from "./lib/attendanceLedger";

import { buildMyEntitlements, initialsOf, isValidOverageCap, resolvePlanView, safeContactName } from "./lib/billingViews";
import { estimateInvoice } from "./lib/billingMath";
import { cancelCheckout, isAsaasEnabled } from "./lib/asaasApi";
import { isValidCpfCnpj } from "./lib/brDocument";
import { isDeliverableEmail } from "./lib/emailAddress";
import { FALE_COM_A_GENTE_EMPRESA, brazilDay, evaluateCheckout, selfCheckoutRefusalFor, type CheckoutPrice } from "./lib/checkoutPricing";
import {
  CHANGE_NEEDS_SUBSCRIPTION,
  CHANGE_OPEN_INVOICE,
  CHANGE_SAME,
  evaluatePlanChange,
  type ChangeOrgInfo,
  type PlanChangeKind,
} from "./lib/planChange";
import {
  runCancel,
  runCancelScheduledChange,
  runDowngrade,
  runReactivate,
  runRefund,
  runUpdateBillingDetails,
  runUpgrade,
  CARD_TO_INVOICE_REFUSAL,
  REACTIVATE_QUIET_REFUSAL,
  runCardLifecycleCheckout,
  runCardReactivate,
  switchDueDate,
  type DiscardedScheduledChange,
  type LifecycleInfo,
} from "./lib/asaasLifecycle";
import { runAsaasCheckout } from "./lib/asaasCheckout";
import { withCheckoutLock } from "./lib/checkoutLock";
import {
  lookupCep,
  normalizeBillingAddressInput,
  normalizeCep,
  resolveBillingAddress,
  type CepLookupResult,
  type StoredBillingAddress,
} from "./lib/cepLookup";
import { abandonOpenAdjustment, runProrataAdjustment } from "./lib/asaasAdjust";
import { ADJUSTMENT_INVOICE_OPEN, ADJUSTMENT_PENDING, CHANGE_QUIET_UPGRADE } from "./lib/prorata";
import {
  CARD_CHECKOUT_OFF,
  isCardCheckoutEnabled,
  BILLING_PHONE_INVALID,
  BILLING_PHONE_REQUIRED,
  MANUAL_PAYMENT_ACK_REQUIRED,
  normalizeBrMobile,
  assertPendingNotPaid,
  cardRefusalFor,
  linkCheckoutSubscription,
  runAsaasCardCheckout,
} from "./lib/cardCheckout";
import { PLANS, type PlanKey } from "./lib/plans";

const planKeyValidator = v.union(
  v.literal("essencial"),
  v.literal("profissional"),
  v.literal("escala"),
  v.literal("empresa")
);
const modeValidator = v.union(
  v.literal("legacy"),
  v.literal("trial"),
  v.literal("active"),
  v.literal("past_due"),
  v.literal("read_only"),
  v.literal("canceled")
);
const priceLockValidator = v.object({
  kind: v.union(v.literal("founder"), v.literal("frozen")),
  monthlyBrl: v.optional(v.number()),
  discountPct: v.optional(v.number()),
  until: v.optional(v.number()),
});
export const gatedFeaturesValidator = v.object({
  groups: v.boolean(),
  departments: v.boolean(),
  translation: v.boolean(),
  api: v.boolean(),
  central: v.boolean(),
  units: v.boolean(),
  attribution: v.boolean(),
  scheduling: v.boolean(),
});
export const minPlanForValidator = v.object({
  groups: planKeyValidator,
  departments: planKeyValidator,
  translation: planKeyValidator,
  api: planKeyValidator,
  central: planKeyValidator,
  units: planKeyValidator,
  attribution: planKeyValidator,
  scheduling: planKeyValidator,
});
/** Assinatura vista pelo cliente: nunca documento, e-mail nem ids do provedor. */
const subscriptionViewValidator = v.object({
  billingCycle: v.union(v.literal("monthly"), v.literal("yearly"), v.literal("quarterly"), v.null()),
  paymentStatus: v.union(v.literal("ok"), v.literal("pending"), v.literal("overdue"), v.null()),
  provider: v.union(v.literal("manual"), v.literal("asaas"), v.null()),
  hasSubscription: v.boolean(),
  /** Fim do ciclo atual (ms) e a próxima cobrança; `null` com cancelamento agendado ou sem ciclo. */
  // Opcionais no tipo (fixtures antigas do front compilam); a query sempre os devolve (null = sem dado).
  currentPeriodEnd: v.optional(v.union(v.number(), v.null())),
  nextChargeBrl: v.optional(v.union(v.number(), v.null())),
  nextChargeAt: v.optional(v.union(v.number(), v.null())),
  cancelAt: v.optional(v.number()),
  scheduledChange: v.optional(
    v.object({
      plan: planKeyValidator,
      cycle: v.union(v.literal("monthly"), v.literal("yearly")),
      effectiveAt: v.number(),
      /** Canais extras depois da mudança (sempre devolvido; opcional no tipo para fixtures antigas). */
      extraChannels: v.optional(v.number()),
      /** Valor da próxima cobrança depois da mudança (R$). */
      chargeBrl: v.optional(v.number()),
    })
  ),
  refundEligibleUntil: v.optional(v.number()),
  /**
   * B3 (E2E 09/12): o que o reembolso dos 7 dias estorna, junto com `refundEligibleUntil`: a 1ª fatura da
   * assinatura MAIS os ajustes proporcionais pagos na janela (mesma regra do `requestRefund`). `totalBrl` = soma.
   */
  refundBreakdown: v.optional(
    v.object({ totalBrl: v.number(), lines: v.array(v.object({ label: v.string(), amountBrl: v.number() })) })
  ),
  /**
   * Cartão recorrente (PR 2). `paymentMethod`: forma da assinatura atual (ausente sem assinatura;
   * ausente no doc = fatura). `pendingCheckout`: checkout de cartão aberto (sem id nem link; o front
   * compara `expiresAt` com o próprio relógio). `cardIssueAt`: cobrança recusada ainda não resolvida.
   * `card`: bandeira e final, se a releitura os trouxe. `cardGraceUntil`: teste vale até aqui.
   */
  paymentMethod: v.optional(v.union(v.literal("card"), v.literal("invoice"), v.null())),
  pendingCheckout: v.optional(
    v.object({
      plan: planKeyValidator,
      cycle: v.union(v.literal("monthly"), v.literal("yearly")),
      createdAt: v.number(),
      expiresAt: v.number(),
      /** PR 3: o que o checkout aberto faz (`new` = 1ª assinatura). */
      kind: v.optional(v.union(v.literal("new"), v.literal("switch"), v.literal("upgrade"), v.literal("reactivate"))),
    })
  ),
  /**
   * PR 3: assinatura nova aguardando o 1º pagamento (upgrade ou troca para cartão). `firstChargeOn` não sai
   * (a fatura dela aparece em `listInvoices`). Sem ids.
   */
  pendingChange: v.optional(
    v.object({
      kind: v.union(v.literal("upgrade"), v.literal("switch")),
      plan: planKeyValidator,
      cycle: v.union(v.literal("monthly"), v.literal("yearly")),
      paymentMethod: v.union(v.literal("card"), v.literal("invoice")),
    })
  ),
  /** PR 3: o painel pode oferecer "Passar para cartão"/"Trocar cartão" (flag, Asaas ligado, fora de `quiet`). */
  cardAvailable: v.optional(v.boolean()),
  cardIssueAt: v.optional(v.number()),
  card: v.optional(v.object({ brand: v.union(v.string(), v.null()), last4: v.union(v.string(), v.null()) })),
  cardGraceUntil: v.optional(v.number()),
});

/** O cartão pode ser oferecido a esta org (flag + Asaas ligado + fora de `quiet`)? Sem relógio. */
function cardAvailableFor(organizationId: Id<"organizations">, org: Doc<"organizations"> | null): boolean {
  return cardRefusalFor({ organizationId, quiet: org?.billing?.quiet === true, asaasEnabled: isAsaasEnabled() }) === null;
}

async function loadSubscription(ctx: QueryCtx, organizationId: Id<"organizations">) {
  return await ctx.db
    .query("orgSubscriptions")
    .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
    .first();
}

type RefundBreakdown = { totalBrl: number; lines: Array<{ label: string; amountBrl: number }> };

/** B3: 1ª fatura + ajustes proporcionais pagos até `until` (o que `runRefund` estorna), por data de pagamento. Puro. */
function refundBreakdownOf(first: Doc<"billingInvoices">, invoices: Doc<"billingInvoices">[], until: number): RefundBreakdown {
  const rows = [{ label: first.description, cents: first.amountCents, paidAt: first.paidAt as number }];
  for (const i of invoices) {
    if (i.kind !== "addon_proration" || i.status !== "paid" || !i.providerPaymentId || i.paidAt === undefined || i.paidAt > until) continue;
    rows.push({ label: i.description, cents: i.amountCents, paidAt: i.paidAt });
  }
  rows.sort((a, b) => a.paidAt - b.paidAt);
  const totalCents = rows.reduce((sum, r) => sum + r.cents, 0);
  return { totalBrl: totalCents / 100, lines: rows.map((r) => ({ label: r.label, amountBrl: r.cents / 100 })) };
}

/**
 * Visão da assinatura (sem documento, e-mail nem ids). Lê as faturas para a janela de reembolso e para
 * o fim do ciclo quando `currentPeriodEnd` não foi gravado (org que pagou antes do app gravá-lo).
 */
async function subscriptionView(
  ctx: QueryCtx,
  organizationId: Id<"organizations">,
  orgStatus: string | undefined,
  cardGraceUntil?: number,
  cardAvailable?: boolean,
  orgExtraChannels?: number
) {
  const sub = await loadSubscription(ctx, organizationId);
  let refundEligibleUntil: number | undefined;
  let refundBreakdown: RefundBreakdown | undefined;
  let invoices: Doc<"billingInvoices">[] = [];
  if (sub?.providerSubscriptionId !== undefined || sub?.cancelAt !== undefined) {
    invoices = await ctx.db
      .query("billingInvoices")
      .withIndex("by_organization_and_due_date", (q) => q.eq("organizationId", organizationId))
      .order("desc")
      .take(60);
  }
  // Reembolsável também com cancelamento agendado (a assinatura já saiu do Asaas, o pagamento não).
  if (sub && sub.refundedAt === undefined && invoices.length > 0) {
    const first = firstPaidInvoice(invoices);
    // Só com EXATAMENTE 1 pagamento de assinatura (upgrade pago ou renovação tornam o caso manual).
    if (first && first.status === "paid" && paidSubscriptionCount(invoices) === 1 && (orgStatus === "active" || orgStatus === "past_due")) {
      refundEligibleUntil = (first.paidAt as number) + REFUND_WINDOW_MS;
      refundBreakdown = refundBreakdownOf(first, invoices, refundEligibleUntil);
    }
  }
  const period = resolvePeriod({
    currentPeriodEnd: sub?.currentPeriodEnd,
    cycle: sub?.billingCycle,
    invoices,
    subscriptionIds: [sub?.providerSubscriptionId, sub?.lastProviderSubscriptionId],
  });
  // Valor da próxima cobrança: o agendado (downgrade), o gravado, o da última fatura paga ou o preço base.
  const baseCents = sub?.basePriceCents !== undefined ? sub.basePriceCents * (sub.billingCycle === "yearly" ? 10 : 1) : undefined;
  const nextCents = sub?.scheduledChange?.chargeCents ?? sub?.chargeCents ?? period.lastPaid?.amountCents ?? baseCents;
  const canceling = sub?.cancelAt !== undefined;
  return {
    billingCycle: sub?.billingCycle ?? null,
    paymentStatus: sub?.paymentStatus ?? null,
    provider: sub?.billingProvider ?? null,
    // Cancelamento agendado: o id já saiu de `providerSubscriptionId`, mas a org ainda é assinante.
    hasSubscription: sub?.providerSubscriptionId !== undefined || sub?.cancelAt !== undefined,
    currentPeriodEnd: period.periodEnd,
    nextChargeBrl: !canceling && nextCents !== undefined ? nextCents / 100 : null,
    nextChargeAt: !canceling ? period.periodEnd : null,
    ...(sub?.cancelAt !== undefined ? { cancelAt: sub.cancelAt } : {}),
    ...(sub?.scheduledChange
      ? {
          scheduledChange: {
            plan: sub.scheduledChange.plan,
            cycle: sub.scheduledChange.cycle,
            effectiveAt: sub.scheduledChange.effectiveAt,
            // Mesma regra do cron que aplica a troca (`billingCron`): ausente = mantém os extras atuais.
            extraChannels: sub.scheduledChange.extraChannels ?? sub.addons?.extraChannels ?? orgExtraChannels ?? 0,
            chargeBrl: sub.scheduledChange.chargeCents / 100,
          },
        }
      : {}),
    ...(refundEligibleUntil !== undefined ? { refundEligibleUntil } : {}),
    ...(refundBreakdown ? { refundBreakdown } : {}),
    ...cardView(sub, orgStatus, cardGraceUntil, cardAvailable === true),
  };
}

/** Campos do cartão na visão (sem `checkoutId`, link, cliente nem assinatura do provedor). */
type CardView = {
  paymentMethod?: "card" | "invoice" | null;
  pendingCheckout?: {
    plan: "essencial" | "profissional" | "escala" | "empresa";
    cycle: "monthly" | "yearly";
    createdAt: number;
    expiresAt: number;
    kind?: "new" | "switch" | "upgrade" | "reactivate";
  };
  pendingChange?: { kind: "upgrade" | "switch"; plan: "essencial" | "profissional" | "escala" | "empresa"; cycle: "monthly" | "yearly"; paymentMethod: "card" | "invoice" };
  cardAvailable?: boolean;
  cardIssueAt?: number;
  card?: { brand: string | null; last4: string | null };
  cardGraceUntil?: number;
};

// Tudo opcional: sem assinatura nem checkout a visão sai idêntica à de antes do cartão.
function cardView(
  sub: Doc<"orgSubscriptions"> | null,
  orgStatus: string | undefined,
  cardGraceUntil: number | undefined,
  cardAvailable: boolean
): CardView {
  const linked = sub?.providerSubscriptionId !== undefined;
  const isCard = linked && sub?.paymentMethod === "card";
  const p = sub?.pendingCheckout;
  return {
    ...(linked ? { paymentMethod: isCard ? ("card" as const) : ("invoice" as const) } : {}),
    ...(p ? { pendingCheckout: { plan: p.plan, cycle: p.cycle, createdAt: p.createdAt, expiresAt: p.expiresAt, kind: p.kind } } : {}),
    ...(sub?.pendingUpgrade
      ? {
          pendingChange: {
            kind: sub.pendingUpgrade.kind ?? ("upgrade" as const),
            plan: sub.pendingUpgrade.plan,
            cycle: sub.pendingUpgrade.cycle,
            paymentMethod: sub.pendingUpgrade.kind !== undefined ? ("card" as const) : ("invoice" as const),
          },
        }
      : {}),
    ...(cardAvailable ? { cardAvailable: true } : {}),
    ...(isCard && sub?.cardIssue ? { cardIssueAt: sub.cardIssue.at } : {}),
    ...(isCard && (sub?.cardBrand || sub?.cardLast4) ? { card: { brand: sub?.cardBrand ?? null, last4: sub?.cardLast4 ?? null } } : {}),
    ...(orgStatus === "trial" && cardGraceUntil !== undefined ? { cardGraceUntil } : {}),
  };
}

const byKindValidator = v.record(v.string(), v.object({ runs: v.number(), costUsdMicros: v.number() }));
const MAX_PAGE = 100;
const SCAN_CAP = 1000;

// ── getMyEntitlements ───────────────────────────────────────────────────────

export const getMyEntitlements = query({
  args: { organizationId: v.id("organizations") },
  // `null` para quem não é membro ativo (o front depende disso em deep links entre orgs).
  returns: v.union(v.null(), v.object({
    mode: modeValidator,
    planId: v.union(planKeyValidator, v.null()),
    planLabel: v.union(v.string(), v.null()),
    trialEndsAt: v.optional(v.number()),
    /** Campo legado, sem escritor desde 08/12 (cobrança imediata): só documentos antigos; teste vale até o max. */
    cardGraceUntil: v.optional(v.number()),
    readOnly: v.boolean(),
    limits: v.union(
      v.null(),
      v.object({
        channels: v.union(v.number(), v.null()),
        attendances: v.union(v.number(), v.null()),
        campaignSends: v.union(v.number(), v.null()),
        aiGroups: v.union(v.number(), v.null()),
      })
    ),
    features: gatedFeaturesValidator,
    minPlanFor: minPlanForValidator,
    overage: v.object({ enabled: v.boolean(), capBrl: v.union(v.number(), v.null()) }),
    usageLevel: v.union(v.literal("ok"), v.literal("warn80"), v.literal("limit100")),
    usageAlertMonth: v.optional(v.string()),
    pricing: v.optional(
      v.object({
        listMonthlyBrl: v.union(v.number(), v.null()),
        priceLock: v.union(priceLockValidator, v.null()),
      })
    ),
    /** Só para quem tem `settings:view` (lê a assinatura: 1 documento a mais). */
    subscription: v.optional(subscriptionViewValidator),
  })),
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    const member = await getActiveMembership(ctx, args.organizationId, userId);
    if (!member) return null;
    const perms = resolvePermissions(member.role as Role, member.permissions as never);
    const org = await ctx.db.get(args.organizationId);
    const canView = hasPermission(perms, "settings", "view");
    const view = buildMyEntitlements(org, canView);
    if (canView) view.subscription = await subscriptionView(ctx, args.organizationId, org?.billing?.status, org?.billing?.cardGraceUntil, cardAvailableFor(args.organizationId, org), org?.billing?.extraChannels);
    return view;
  },
});

// ── getUsageSummary ─────────────────────────────────────────────────────────

export const getUsageSummary = query({
  args: {
    organizationId: v.id("organizations"),
    month: v.string(),
    /**
     * Relógio do CLIENTE (arredondado). Só decide se um `priceLock.until` já venceu na
     * estimativa; ausente = a trava vale. A query nunca lê `Date.now()`.
     */
    now: v.optional(v.number()),
  },
  returns: v.object({
    month: v.string(),
    periodStart: v.number(),
    periodEnd: v.number(),
    mode: modeValidator,
    planId: v.union(planKeyValidator, v.null()),
    attendances: v.object({
      total: v.number(),
      included: v.number(),
      credit: v.number(),
      overage: v.number(),
      suggestOnly: v.number(),
      overageBrlCents: v.number(),
      limit: v.union(v.number(), v.null()),
    }),
    campaignSends: v.object({ used: v.number(), limit: v.union(v.number(), v.null()) }),
    credits: v.array(
      v.object({
        granted: v.number(),
        consumed: v.number(),
        remaining: v.number(),
        expiresAt: v.number(),
        source: v.union(v.literal("pack"), v.literal("courtesy"), v.literal("migration")),
      })
    ),
    packBalance: v.number(),
    overage: v.object({
      enabled: v.boolean(),
      capBrl: v.union(v.number(), v.null()),
      unitBrlCents: v.union(v.number(), v.null()),
    }),
    byo: v.boolean(),
    costUsdMicros: v.number(),
    byKind: byKindValidator,
    subscription: subscriptionViewValidator,
    estimate: v.union(
      v.null(),
      v.object({
        planBrl: v.number(),
        extraChannelsBrl: v.number(),
        groupsAddonBrl: v.number(),
        listBrl: v.number(),
        recurringBrl: v.number(),
        overageBrl: v.number(),
        totalBrl: v.number(),
      })
    ),
  }),
  handler: async (ctx, args) => {
    await requirePermission(ctx, args.organizationId, "settings", "view");
    if (!isValidMonthKey(args.month)) throw new ConvexError("Informe o mês no formato AAAA-MM");
    const org = await ctx.db.get(args.organizationId);
    if (!org) throw new ConvexError("Organização não encontrada");
    const periodStart = monthStartUtcMs(args.month);
    const periodEnd = nextMonthStartUtcMs(args.month);
    const ent = resolvePlanView(org);

    const usage = await ctx.db
      .query("aiUsageMonthly")
      .withIndex("by_organization_and_month", (q) => q.eq("organizationId", args.organizationId).eq("month", args.month))
      .unique();
    const meter = await ctx.db
      .query("orgUsageMonthly")
      .withIndex("by_organization_and_month", (q) => q.eq("organizationId", args.organizationId).eq("month", args.month))
      .unique();
    const creditDocs = await ctx.db
      .query("usageCredits")
      .withIndex("by_organization_and_expires", (q) => q.eq("organizationId", args.organizationId).gt("expiresAt", periodStart))
      .take(10);
    const credits = creditDocs.map((c) => ({
      granted: c.granted,
      consumed: c.consumed,
      remaining: Math.max(0, c.granted - c.consumed),
      expiresAt: c.expiresAt,
      source: c.source,
    }));

    const billing = org.billing;
    const byo = org.settings.aiConfig?.providerConfig?.mode === "byo";
    const overageUnits = meter?.attendancesOverage ?? 0;
    const estimate =
      // B4: conta encerrada (cancelada/reembolsada) não tem próxima fatura a estimar.
      ent.gated && ent.plan && billing?.status !== "trial" && billing?.status !== "canceled"
        ? estimateInvoice({
            plan: ent.plan,
            units: billing?.units,
            extraChannels: billing?.extraChannels,
            groupsAddon: billing?.addons?.groups === true,
            overageAttendances: overageUnits,
            byo,
            priceLock: billing?.priceLock ?? null,
            now: args.now ?? 0,
          })
        : null;

    return {
      month: args.month,
      periodStart,
      periodEnd,
      mode: billing ? billing.status : ("legacy" as const),
      planId: ent.gated ? ent.plan : null,
      attendances: {
        // Congelado (código antigo) + contatos do livro (B2).
        total: totalAttendances(usage, meter),
        included: meter?.attendancesIncluded ?? 0,
        credit: meter?.attendancesCredit ?? 0,
        overage: overageUnits,
        suggestOnly: meter?.attendancesSuggestOnly ?? 0,
        overageBrlCents: meter?.overageBrlCents ?? 0,
        limit: Number.isFinite(ent.limits.aiAttendances) ? ent.limits.aiAttendances : null,
      },
      campaignSends: {
        used: meter?.campaignSends ?? 0,
        limit: Number.isFinite(ent.limits.campaignSends) ? ent.limits.campaignSends : null,
      },
      credits,
      packBalance: credits.reduce((sum, c) => sum + c.remaining, 0),
      overage: {
        enabled: ent.overage.enabled,
        capBrl: ent.overage.enabled ? ent.overage.capBrlCents / 100 : null,
        unitBrlCents: ent.gated ? ent.overage.unitBrlCents : null,
      },
      byo,
      costUsdMicros: usage?.costUsdMicros ?? 0,
      byKind: usage?.byKind ?? {},
      subscription: await subscriptionView(ctx, args.organizationId, org?.billing?.status, org?.billing?.cardGraceUntil, cardAvailableFor(args.organizationId, org), org?.billing?.extraChannels),
      estimate,
    };
  },
});

// ── getChannelAndGroupUsage (só o painel assina) ────────────────────────────

export const getChannelAndGroupUsage = query({
  args: { organizationId: v.id("organizations") },
  returns: v.object({
    channels: v.object({ active: v.number(), limit: v.union(v.number(), v.null()), truncated: v.boolean() }),
    aiGroups: v.object({ used: v.number(), limit: v.union(v.number(), v.null()), truncated: v.boolean() }),
  }),
  handler: async (ctx, args) => {
    await requirePermission(ctx, args.organizationId, "settings", "view");
    const org = await ctx.db.get(args.organizationId);
    const ent = resolvePlanView(org);

    // Itera o índice (sem take + filtro): conta tudo até a trava de leitura.
    let active = 0;
    let seen = 0;
    let channelsTruncated = false;
    for await (const c of ctx.db
      .query("channelConfigs")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))) {
      if (c.status !== "disabled") active++;
      if (++seen >= SCAN_CAP) {
        channelsTruncated = true;
        break;
      }
    }
    let groups = 0;
    let groupsSeen = 0;
    let groupsTruncated = false;
    for await (const g of ctx.db
      .query("groupChats")
      .withIndex("by_organization_and_monitored", (q) => q.eq("organizationId", args.organizationId).eq("monitored", true))) {
      if (g.ai?.mode === "mention") groups++;
      if (++groupsSeen >= SCAN_CAP) {
        groupsTruncated = true;
        break;
      }
    }
    return {
      channels: {
        active,
        limit: Number.isFinite(ent.limits.channels) ? ent.limits.channels : null,
        truncated: channelsTruncated,
      },
      aiGroups: {
        used: groups,
        limit: Number.isFinite(ent.limits.groupsWithAi) ? ent.limits.groupsWithAi : null,
        truncated: groupsTruncated,
      },
    };
  },
});

// ── getUsageHistory ─────────────────────────────────────────────────────────

export const getUsageHistory = query({
  args: { organizationId: v.id("organizations"), months: v.optional(v.number()) },
  returns: v.array(
    v.object({
      month: v.string(),
      attendances: v.number(),
      included: v.number(),
      credit: v.number(),
      overage: v.number(),
      suggestOnly: v.number(),
      overageBrlCents: v.number(),
      campaignSends: v.number(),
      runs: v.number(),
      costUsdMicros: v.number(),
    })
  ),
  handler: async (ctx, args) => {
    await requirePermission(ctx, args.organizationId, "settings", "view");
    const months = args.months ?? 6;
    if (!Number.isInteger(months) || months < 1 || months > 12) {
      throw new ConvexError("months deve ser um inteiro entre 1 e 12");
    }
    const ai = await ctx.db
      .query("aiUsageMonthly")
      .withIndex("by_organization_and_month", (q) => q.eq("organizationId", args.organizationId))
      .order("desc")
      .take(months);
    const meters = await ctx.db
      .query("orgUsageMonthly")
      .withIndex("by_organization_and_month", (q) => q.eq("organizationId", args.organizationId))
      .order("desc")
      .take(months);
    const byMonth = new Map(meters.map((m) => [m.month, m]));
    const aiMonths = new Set(ai.map((a) => a.month));
    const rowFor = (month: string, a: Doc<"aiUsageMonthly"> | null, m: Doc<"orgUsageMonthly"> | undefined) => ({
      month,
      attendances: totalAttendances(a, m),
      included: m?.attendancesIncluded ?? 0,
      credit: m?.attendancesCredit ?? 0,
      overage: m?.attendancesOverage ?? 0,
      suggestOnly: m?.attendancesSuggestOnly ?? 0,
      overageBrlCents: m?.overageBrlCents ?? 0,
      campaignSends: m?.campaignSends ?? 0,
      runs: a?.runs ?? 0,
      costUsdMicros: a?.costUsdMicros ?? 0,
    });
    const rows = ai.map((a) => rowFor(a.month, a, byMonth.get(a.month)));
    for (const m of meters) {
      if (!aiMonths.has(m.month)) rows.push(rowFor(m.month, null, m));
    }
    rows.sort((a, b) => (a.month < b.month ? 1 : -1));
    return rows.slice(0, months);
  },
});

// ── listAttendances ─────────────────────────────────────────────────────────

export const listAttendances = query({
  args: {
    organizationId: v.id("organizations"),
    month: v.string(),
    billing: v.optional(attendanceBillingValidator),
    paginationOpts: paginationOptsValidator,
  },
  returns: paginationResultValidator(
    v.object({
      id: v.id("aiAttendances"),
      contactLabel: v.string(),
      billing: attendanceBillingValidator,
      firstAt: v.number(),
      unitPriceBrlCents: v.union(v.number(), v.null()),
    })
  ),
  handler: async (ctx, args) => {
    const member = await requirePermission(ctx, args.organizationId, "settings", "view");
    if (!isValidMonthKey(args.month)) throw new ConvexError("Informe o mês no formato AAAA-MM");
    if (args.paginationOpts.numItems > MAX_PAGE) throw new ConvexError(`Peça no máximo ${MAX_PAGE} itens por página`);
    const perms = resolvePermissions(member.role as Role, member.permissions as never);
    const canSeeNames = hasPermission(perms, "contacts", "view");

    const billingFilter = args.billing;
    const result = billingFilter
      ? await ctx.db
          .query("aiAttendances")
          .withIndex("by_organization_and_month_and_billing", (q) =>
            q.eq("organizationId", args.organizationId).eq("month", args.month).eq("billing", billingFilter)
          )
          .order("desc")
          .paginate(args.paginationOpts)
      : await ctx.db
          .query("aiAttendances")
          .withIndex("by_organization_and_month_and_firstAt", (q) =>
            q.eq("organizationId", args.organizationId).eq("month", args.month)
          )
          .order("desc")
          .paginate(args.paginationOpts);

    const page = await Promise.all(
      result.page.map(async (row) => {
        let name: string | undefined;
        const contactId = ctx.db.normalizeId("contacts", row.contactKey);
        if (contactId) {
          const contact = await ctx.db.get(contactId);
          if (contact && contact.organizationId === args.organizationId) {
            name = [contact.firstName, contact.lastName].filter(Boolean).join(" ") || undefined;
          }
        } else {
          const leadId = ctx.db.normalizeId("leads", row.contactKey);
          const lead = leadId ? await ctx.db.get(leadId) : null;
          // O título do lead sem contato pode ser telefone/e-mail: passa pelo filtro abaixo.
          if (lead && lead.organizationId === args.organizationId) name = lead.title;
        }
        return {
          id: row._id,
          contactLabel: canSeeNames ? safeContactName(name) : initialsOf(name),
          billing: row.billing,
          firstAt: row.firstAt,
          unitPriceBrlCents: row.unitPriceBrlCents ?? null,
        };
      })
    );
    return { ...result, page };
  },
});

// ── setOverage ──────────────────────────────────────────────────────────────

const FALE_COM_A_GENTE =
  "O excedente só está disponível em planos contratados e ativos. Fale com a gente para ativar o seu plano.";

export const setOverage = mutation({
  args: {
    organizationId: v.id("organizations"),
    enabled: v.boolean(),
    /** R$ inteiro, 1 a 100.000. Ao desligar pode ser omitido (mantém o teto anterior). */
    capBrl: v.optional(v.number()),
  },
  returns: v.object({ enabled: v.boolean(), capBrl: v.number() }),
  handler: async (ctx, args) => {
    const member = await requirePermission(ctx, args.organizationId, "settings", "manage");
    await requireAccountWithEmail(ctx, member.userId);
    const org = await ctx.db.get(args.organizationId);
    if (!org) throw new ConvexError("Organização não encontrada");
    const billing = org.billing;
    // Sem plano/legacy nunca. Teste, só leitura e cancelada não LIGAM o excedente, mas
    // DESLIGAR é permitido em qualquer status com plano (é a saída a favor do cliente).
    if (!billing || !billing.plan || billing.status === "legacy") {
      throw new ConvexError(FALE_COM_A_GENTE);
    }
    if (args.enabled && billing.status !== "active" && billing.status !== "past_due") {
      throw new ConvexError(FALE_COM_A_GENTE);
    }
    const capBrl = args.capBrl ?? (args.enabled ? undefined : billing.overage?.capBrl ?? 1);
    if (capBrl === undefined || !isValidOverageCap(capBrl)) {
      throw new ConvexError("O teto do excedente deve ser um valor inteiro entre R$ 1 e R$ 100.000");
    }
    const now = Date.now();
    const { updatedAt: _ignored, ...current } = billing;
    void _ignored;
    await applySubscriptionChange(ctx, {
      organizationId: args.organizationId,
      patch: {
        billing: {
          ...current,
          overage: { enabled: args.enabled, capBrl, updatedAt: now, updatedBy: member._id },
        },
      },
      source: "customer",
      reason: args.enabled ? `Excedente ligado com teto de R$ ${capBrl}` : "Excedente desligado",
      actor: member._id,
      severity: "high",
    });
    return { enabled: args.enabled, capBrl };
  },
});

// ── startCheckout (self-service de assinatura pelo Asaas) ───────────────────

/**
 * Cria cliente + assinatura no Asaas e devolve o link da 1ª fatura (hospedada: o cliente escolhe
 * Pix, boleto ou cartão lá; nenhum dado de cartão passa por aqui). `settings:manage` + conta com
 * e-mail. O preço é SEMPRE calculado no servidor pelo catálogo (o `priceLock` da org vence); o
 * cliente não envia valor. O status da org NÃO muda aqui: só o pagamento confirmado libera o plano.
 */
// ── Busca de CEP (T3) ──────────────────────────────────────────────────────

const cepLookupResultValidator = v.union(
  v.object({
    status: v.literal("found"),
    postalCode: v.string(),
    /** `null` = CEP geral (sem rua): o formulário abre Rua e Bairro. */
    street: v.union(v.string(), v.null()),
    province: v.union(v.string(), v.null()),
    city: v.string(),
    state: v.string(),
    /** Código IBGE do município (7 dígitos). */
    cityCode: v.union(v.string(), v.null()),
  }),
  v.object({ status: v.literal("invalid") }),
  v.object({ status: v.literal("not_found") }),
  v.object({ status: v.literal("unavailable") }),
  v.object({ status: v.literal("rate_limited") })
);

/**
 * Busca o endereço de um CEP no servidor (ViaCEP, timeout curto), para o modal do cartão. `settings:manage` +
 * conta com e-mail + limite de taxa por pessoa e por org. Nunca lança por falha do provedor: `unavailable`
 * (o modal abre Rua e Bairro para digitar). Nada é gravado nem logado.
 */
export const lookupPostalCode = action({
  args: { organizationId: v.id("organizations"), postalCode: v.string() },
  returns: cepLookupResultValidator,
  handler: async (ctx, args): Promise<Infer<typeof cepLookupResultValidator>> => {
    if (args.postalCode.length > 20) return { status: "invalid" };
    // M5: flag/Asaas e o formato do CEP são vistos ANTES da cota; a autorização vem sempre primeiro.
    // Endereço só serve ao cartão: Asaas desligado ou flag do cartão desligada para a org = sem chamada externa.
    const available = isAsaasEnabled() && isCardCheckoutEnabled(args.organizationId);
    const cep = normalizeCep(args.postalCode);
    if (!available || !cep) {
      await ctx.runMutation(internal.billingAsaas.internalBeginCepLookup, { organizationId: args.organizationId, authOnly: true });
      return { status: available ? "invalid" : "unavailable" };
    }
    const gate: { allowed: boolean; reason?: "quiet" | "rate_limited" } = await ctx.runMutation(internal.billingAsaas.internalBeginCepLookup, {
      organizationId: args.organizationId,
    });
    // VIP/`quiet`: sem chamada externa (o cartão não é oferecido a ela).
    if (!gate.allowed) return { status: gate.reason === "rate_limited" ? "rate_limited" : "unavailable" };
    return await lookupCep(cep);
  },
});

type StartCheckoutResult = {
  invoiceUrl: string | null;
  priceSource: "price_lock" | "table";
  method?: "card" | "invoice";
  firstChargeOn?: string;
  checkoutUrl?: string;
};

export const startCheckout = action({
  args: {
    organizationId: v.id("organizations"),
    plan: planKeyValidator,
    cycle: v.union(v.literal("monthly"), v.literal("yearly")),
    groupsAddon: v.optional(v.boolean()),
    billingName: v.string(),
    document: v.string(),
    billingEmail: v.string(),
    /**
     * Cartão recorrente (PR 2, flag `BILLING_CARD_CHECKOUT`). Ausente = fatura, como sempre (D18; o
     * PWA antigo não manda). `card` = checkout hospedado do Asaas (devolve `checkoutUrl`).
     */
    method: v.optional(v.union(v.literal("card"), v.literal("invoice"))),
    /** Só com `method:"invoice"` no mensal (D9): "entendi que pago a fatura todo mês". */
    manualPaymentAck: v.optional(v.boolean()),
    /** Canais extras (C1; número de EXTRAS, não o total), validados no teto do plano. Ausente = os da org. */
    extraChannels: v.optional(v.number()),
    /** Celular (WhatsApp) do tomador (P1): obrigatório no cartão; gravado em `orgSubscriptions.billingPhone`. */
    billingPhone: v.optional(v.string()),
    /**
     * Endereço de cobrança (T3), só no cartão (ignorado na fatura). O servidor busca o CEP e completa cidade,
     * UF e código IBGE (e rua/bairro, se não vierem); grava em `orgSubscriptions.billingAddress` e pré-preenche
     * a página do Asaas. Ausente = como antes (PWA antigo). `addressNumber` só dígitos; vazio ou "S/N" = sem número.
     */
    billingAddress: v.optional(
      v.object({
        postalCode: v.string(),
        addressNumber: v.optional(v.string()),
        complement: v.optional(v.string()),
        street: v.optional(v.string()),
        province: v.optional(v.string()),
      })
    ),
  },
  returns: v.object({
    invoiceUrl: v.union(v.string(), v.null()),
    priceSource: v.union(v.literal("price_lock"), v.literal("table")),
    /** Só com `method`: o caminho seguido e a 1ª cobrança (AAAA-MM-DD, fuso de Brasília). */
    method: v.optional(v.union(v.literal("card"), v.literal("invoice"))),
    firstChargeOn: v.optional(v.string()),
    /** Só no cartão: página segura do Asaas (link devolvido por ele; não é gravado). */
    checkoutUrl: v.optional(v.string()),
  }),
  handler: async (
    ctx,
    args
  ): Promise<StartCheckoutResult> => {
    if (!isAsaasEnabled()) {
      throw new ConvexError("A assinatura online ainda não está disponível. Fale com a gente para contratar.");
    }
    if (args.plan === "empresa") throw new ConvexError(FALE_COM_A_GENTE_EMPRESA);
    // D9: o mensal por fatura exige o aceite SÓ quando o front novo manda `method`.
    if (args.method === "invoice" && args.cycle === "monthly" && args.manualPaymentAck !== true) {
      throw new ConvexError(MANUAL_PAYMENT_ACK_REQUIRED);
    }
    const billingName = args.billingName.trim();
    if (billingName.length < 2 || billingName.length > 120) {
      throw new ConvexError("Informe o nome ou a razão social para a nota fiscal (2 a 120 caracteres).");
    }
    if (!isValidCpfCnpj(args.document)) throw new ConvexError("CPF ou CNPJ inválido. Confira os números e tente de novo.");
    const billingEmail = args.billingEmail.trim().toLowerCase();
    if (!isDeliverableEmail(billingEmail)) throw new ConvexError("Informe um e-mail financeiro válido.");
    const billingPhone = normalizeBrMobile(args.billingPhone);
    if (args.billingPhone !== undefined && args.billingPhone.trim() !== "" && billingPhone === null) throw new ConvexError(BILLING_PHONE_INVALID);
    // Endereço só vale no cartão (a fatura segue idêntica à main).
    const addressInput = args.method === "card" && args.billingAddress ? normalizeBillingAddressInput(args.billingAddress) : null;
    if (addressInput && !addressInput.ok) throw new ConvexError(addressInput.error);

    // Autoriza (settings:manage + conta com e-mail) e lê o necessário.
    const info = await ctx.runQuery(internal.billingAsaas.internalCheckoutContext, { organizationId: args.organizationId });
    // `legacy` e `quiet` (VIP) não assinam sozinhas, em nenhuma forma (inclusive sem `method` = fatura do PWA
    // antigo): recusa ANTES da busca de CEP, da trava e do Asaas. Mesma regra da prévia (`evaluateCheckout`).
    const selfRefusal = selfCheckoutRefusalFor({ status: info.status, quiet: info.quiet });
    if (selfRefusal) throw new ConvexError(selfRefusal);
    if (args.method === "card") {
      const refusal = cardRefusalFor({ organizationId: args.organizationId, quiet: info.quiet, asaasEnabled: true });
      if (refusal) throw new ConvexError(refusal);
      // P1: o celular vai no `customerData` (a página do Asaas exige) e fica para o contato do financeiro.
      if (billingPhone === null) throw new ConvexError(BILLING_PHONE_REQUIRED);
    }
    // Endereço completado pelo servidor (busca de CEP com limite de taxa). Busca fora do ar ou limite
    // estourado: segue sem endereço (a página do Asaas pede); CEP inexistente ou sem rua: recusa.
    let billingAddress: StoredBillingAddress | null = null;
    if (addressInput?.ok) {
      const gate: { allowed: boolean } = await ctx.runMutation(internal.billingAsaas.internalBeginCepLookup, { organizationId: args.organizationId });
      const lookup: CepLookupResult = gate.allowed ? await lookupCep(addressInput.value.postalCode) : { status: "unavailable" };
      const resolved = resolveBillingAddress(addressInput.value, lookup);
      if (!resolved.ok) throw new ConvexError(resolved.error);
      billingAddress = resolved.value;
    }
    const now = Date.now();
    // Mesma decisão da prévia (`previewCheckout`): plano ativo recusa, senão o preço do servidor.
    const evaluation = evaluateCheckout({
      plan: args.plan,
      cycle: args.cycle,
      groupsAddon: args.groupsAddon === true,
      org: { status: info.status, quiet: info.quiet, plan: info.plan, extraChannels: info.extraChannels, priceLock: info.priceLock },
      ...(isCardCheckoutEnabled(args.organizationId) ? { extraChannels: args.extraChannels } : {}),
      now,
    });
    if (!evaluation.ok) throw new ConvexError(evaluation.refusal);
    const extraChannels = evaluation.extraChannels;
    const priced = { price: evaluation.price };

    // Trava de 60 s; falha sem efeito no Asaas solta na hora (`lib/checkoutLock.ts`).
    return await withCheckoutLock(ctx, args.organizationId, async (): Promise<StartCheckoutResult> => {
      // Decisão de 08/12 (Eric): cobrança IMEDIATA, também durante o teste (cartão ou fatura). O teste segue
      // valendo até o pagamento confirmar (webhook relido) e aí vira o plano pago (`active`, período novo).
      const nextDueDate = brazilDay(now);
      if (args.method === "card") {
        const card = await runAsaasCardCheckout(ctx, {
          organizationId: args.organizationId,
          plan: args.plan,
          cycle: args.cycle,
          groupsAddon: args.groupsAddon === true,
          extraChannels,
          billingName,
          document: args.document,
          billingEmail,
          ...(billingPhone ? { billingPhone } : {}),
          ...(billingAddress ? { billingAddress } : {}),
          monthlyBrl: priced.price.monthlyBrl,
          chargeBrl: priced.price.chargeBrl,
          nextDueDate,
          previousSubscriptionId: info.providerSubscriptionId,
          previousPending: info.pendingCheckout,
          now,
        });
        return { invoiceUrl: null, priceSource: priced.price.priceSource, method: "card", firstChargeOn: nextDueDate, checkoutUrl: card.checkoutUrl };
      }
      // Fatura com checkout de cartão pendente: se ele já foi pago, a fatura cobraria em duplicidade.
      await assertPendingNotPaid(ctx, args.organizationId, info.pendingCheckout);
      const out = await runAsaasCheckout(ctx, {
        organizationId: args.organizationId,
        plan: args.plan,
        cycle: args.cycle,
        groupsAddon: args.groupsAddon === true,
        extraChannels,
        billingName,
        document: args.document,
        billingEmail,
        ...(billingPhone ? { billingPhone } : {}),
        monthlyBrl: priced.price.monthlyBrl,
        chargeBrl: priced.price.chargeBrl,
        nextDueDate,
        // Defensivo: `quiet` já foi recusado acima (`selfCheckoutRefusalFor`), então aqui é sempre false.
        quiet: info.quiet,
        previousSubscriptionId: info.providerSubscriptionId,
      });
      // Escolheu fatura com um checkout de cartão aberto: o pendente já saiu da porta; o checkout é cancelado.
      if (info.pendingCheckoutId) {
        try {
          await cancelCheckout(info.pendingCheckoutId);
        } catch {
          // melhor esforço
        }
      }
      return {
        invoiceUrl: out.invoiceUrl,
        priceSource: priced.price.priceSource,
        ...(args.method ? { method: "invoice" as const, firstChargeOn: nextDueDate } : {}),
      };
    });
  },
});

// ── listInvoices ────────────────────────────────────────────────────────────

const INVOICES_LIMIT = 24;

/**
 * Faturas da org (as 24 mais recentes por vencimento). `settings:view`. Sem PII: o link da fatura
 * é a página hospedada do Asaas; documento, e-mail e ids do provedor nunca saem daqui.
 */
export const listInvoices = query({
  args: { organizationId: v.id("organizations") },
  returns: v.array(
    v.object({
      id: v.id("billingInvoices"),
      kind: v.string(),
      description: v.string(),
      amountCents: v.number(),
      dueDate: v.number(),
      status: v.union(v.literal("pending"), v.literal("paid"), v.literal("overdue"), v.literal("canceled"), v.literal("refunded")),
      paidAt: v.union(v.number(), v.null()),
      paymentMethod: v.union(v.literal("pix"), v.literal("boleto"), v.literal("card"), v.literal("transfer"), v.null()),
      invoiceUrl: v.union(v.string(), v.null()),
      nfseNumber: v.union(v.string(), v.null()),
      nfseUrl: v.union(v.string(), v.null()),
    })
  ),
  handler: async (ctx, args) => {
    await requirePermission(ctx, args.organizationId, "settings", "view");
    const rows = await ctx.db
      .query("billingInvoices")
      .withIndex("by_organization_and_due_date", (q) => q.eq("organizationId", args.organizationId))
      .order("desc")
      .take(INVOICES_LIMIT);
    return rows.map((r) => ({
      id: r._id,
      kind: r.kind,
      description: r.description,
      amountCents: r.amountCents,
      dueDate: r.dueDate,
      status: r.status,
      paidAt: r.paidAt ?? null,
      paymentMethod: r.paymentMethod ?? null,
      invoiceUrl: r.invoiceUrl ?? null,
      nfseNumber: r.nfseNumber ?? null,
      nfseUrl: r.nfseUrl ?? null,
    }));
  },
});

// ── previewCheckout (prévia do preço antes de assinar) ──────────────────────

/**
 * Prévia do que o `startCheckout` vai cobrar: roda EXATAMENTE a mesma `evaluateCheckout` com o
 * billing real da org (plano, canais extras, trava). `settings:view`. Sem relógio: `now` (do
 * cliente, arredondado) só decide se a trava já venceu, como em `getUsageSummary`; ausente = a
 * trava vale. Devolve `refusal` (Empresa, `legacy`/`quiet`, plano ativo, add-on inválido) em vez de lançar.
 */
/**
 * Cotação do upgrade justo para o modal (o front lê em `src/lib/upgradeQuote.ts`). Mesmos números de
 * `changePlan`: `prorataBrl` é o que será cobrado hoje (0 com `belowMinimum`); `nextChargeAt` é a data da
 * próxima cobrança, que não muda; `newChargeBrl` é o valor de cada cobrança a partir dela.
 */
const upgradeQuoteValidator = v.object({
  kind: v.union(v.literal("upgrade"), v.literal("downgrade"), v.literal("same")),
  method: v.union(v.literal("card"), v.literal("invoice")),
  /** `now` = cobra a diferença hoje e vale já; `next_cycle` = vale em `effectiveAt`, sem cobrança agora. */
  timing: v.union(v.literal("now"), v.literal("next_cycle")),
  prorataBrl: v.number(),
  daysRemaining: v.number(),
  cycleDays: v.number(),
  belowMinimum: v.boolean(),
  nextChargeAt: v.union(v.string(), v.null()),
  newChargeBrl: v.number(),
  effectiveAt: v.union(v.number(), v.null()),
});
type UpgradeQuote = Infer<typeof upgradeQuoteValidator>;

function upgradeQuoteOf(
  change: Extract<ReturnType<typeof evaluatePlanChange>, { ok: true }>,
  method: "card" | "invoice",
  periodEnd: number | null
): UpgradeQuote {
  const p = change.prorata;
  return {
    kind: change.kind,
    method,
    timing: change.timing,
    prorataBrl: p && p.chargeNow ? p.amountCents / 100 : 0,
    daysRemaining: p?.daysLeft ?? 0,
    cycleDays: p?.cycleDays ?? 0,
    belowMinimum: p !== undefined && !p.chargeNow,
    nextChargeAt: periodEnd !== null ? billingDayOf(periodEnd) : null,
    newChargeBrl: change.price.chargeBrl,
    effectiveAt: change.timing === "next_cycle" ? (change.effectiveAt ?? null) : null,
  };
}

export const previewCheckout = query({
  args: {
    organizationId: v.id("organizations"),
    plan: planKeyValidator,
    cycle: v.union(v.literal("monthly"), v.literal("yearly")),
    groupsAddon: v.optional(v.boolean()),
    now: v.optional(v.number()),
    /** `checkout` (padrão): quem ainda não paga. `change`: quem já paga e quer trocar de plano/ciclo. */
    mode: v.optional(v.union(v.literal("checkout"), v.literal("change"))),
    /** Cartão recorrente: `card` sem o cartão disponível para a org volta em `refusal` (como o `startCheckout`). */
    method: v.optional(v.union(v.literal("card"), v.literal("invoice"))),
    /** Canais extras escolhidos (C1; número de EXTRAS, não o total). Ausente = os atuais da org. */
    extraChannels: v.optional(v.number()),
  },
  returns: v.object({
    chargeBrl: v.union(v.number(), v.null()),
    listBrl: v.union(v.number(), v.null()),
    monthlyBrl: v.union(v.number(), v.null()),
    priceSource: v.union(v.literal("price_lock"), v.literal("table"), v.null()),
    lines: v.array(v.object({ id: v.string(), label: v.string(), amountBrl: v.number() })),
    cycleMonths: v.number(),
    refusal: v.optional(v.string()),
    /** Só no modo `change`: upgrade vale agora; downgrade só no fim do ciclo (`effectiveAt`). */
    changeKind: v.optional(v.union(v.literal("upgrade"), v.literal("downgrade"), v.literal("same"))),
    effectiveAt: v.optional(v.number()),
    /**
     * Formas de pagamento oferecidas (opcional no tipo; a query sempre devolve). `card` = flag
     * `BILLING_CARD_CHECKOUT` ligada para a org, Asaas ligado e org fora de `quiet`. Flag desligada =
     * o modal fica idêntico ao de hoje.
     */
    methods: v.optional(v.object({ card: v.boolean(), invoice: v.boolean() })),
    /** 1ª cobrança (AAAA-MM-DD): fim do teste se ainda vale, senão hoje. `null` sem o `now` do cliente. */
    firstChargeOn: v.optional(v.union(v.string(), v.null())),
    /** Canais extras considerados no preço (o pedido validado, ou os atuais). */
    extraChannels: v.optional(v.number()),
    /** Só no modo `change` (e sem recusa): a cotação do upgrade justo, igual à que `changePlan` cobra. */
    quote: v.optional(upgradeQuoteValidator),
  }),
  handler: async (ctx, args) => {
    await requirePermission(ctx, args.organizationId, "settings", "view");
    const org = await ctx.db.get(args.organizationId);
    if (!org) throw new ConvexError("Organização não encontrada");
    const now = args.now ?? 0;
    const cardRefusal =
      args.mode === "change"
        ? CARD_CHECKOUT_OFF
        : cardRefusalFor({ organizationId: args.organizationId, quiet: org.billing?.quiet === true, asaasEnabled: isAsaasEnabled() });
    // `legacy`/`quiet`/sem `billing` não assinam sozinhas (mesma regra do `evaluateCheckout`): nenhuma forma é
    // oferecida. O modo `change` (quem já paga) não passa por essa regra.
    const selfRefusal =
      args.mode === "change" ? null : selfCheckoutRefusalFor({ status: org.billing?.status ?? null, quiet: org.billing?.quiet === true });
    const methods = selfRefusal !== null ? { card: false, invoice: false } : { card: cardRefusal === null, invoice: true };
    // Cobrança imediata (08/12): a 1ª cobrança é hoje, com ou sem teste.
    const firstChargeOn = args.now !== undefined ? brazilDay(args.now) : null;
    const groupsAddon = args.groupsAddon === true;
    let changeKind: PlanChangeKind | undefined;
    let effectiveAt: number | undefined;
    let quote: UpgradeQuote | undefined;
    // Upgrade justo e canais pedidos atrás da flag do cartão (desligada = a prévia da main).
    const fair = isCardCheckoutEnabled(args.organizationId);
    let evaluation: { ok: true; price: CheckoutPrice; extraChannels: number } | { ok: false; refusal: string };
    if (args.mode === "change") {
      // A MESMA decisão de `changePlan` (`evaluatePlanChange`): a prévia = o valor enviado ao Asaas.
      const sub = await loadSubscription(ctx, args.organizationId);
      // Fim do ciclo: o gravado ou, se faltar (pagou antes de o app gravá-lo), o calculado das faturas.
      const invoices = await ctx.db
        .query("billingInvoices")
        .withIndex("by_organization_and_due_date", (q) => q.eq("organizationId", args.organizationId))
        .order("desc")
        .take(60);
      const period = resolvePeriod({
        currentPeriodEnd: sub?.currentPeriodEnd,
        cycle: sub?.billingCycle,
        invoices,
        subscriptionIds: [sub?.providerSubscriptionId],
      });
      const change = evaluatePlanChange({
        plan: args.plan,
        cycle: args.cycle,
        groupsAddon,
        ...(fair ? { extraChannels: args.extraChannels } : {}),
        fair,
        org: changeOrgInfo(org, sub, period.periodEnd),
        now,
      });
      if (change.ok) {
        evaluation = { ok: true, price: change.price, extraChannels: change.extraChannels };
        changeKind = change.kind;
        if (typeof change.effectiveAt === "number") effectiveAt = change.effectiveAt;
        // Só pagante (`evaluatePlanChange` recusa teste/sem assinatura/cancelada) e com a flag ligada.
        if (fair) quote = upgradeQuoteOf(change, sub?.paymentMethod === "card" ? "card" : "invoice", period.periodEnd);
      } else {
        evaluation = change;
      }
    } else {
      evaluation = evaluateCheckout({
        plan: args.plan,
        cycle: args.cycle,
        groupsAddon,
        org: {
          status: org.billing?.status ?? null,
          quiet: org.billing?.quiet === true,
          plan: org.billing?.plan ?? null,
          extraChannels: org.billing?.extraChannels ?? 0,
          priceLock: org.billing?.priceLock ?? null,
        },
        ...(fair ? { extraChannels: args.extraChannels } : {}),
        now,
      });
    }
    const cycleMonths = args.cycle === "yearly" ? 10 : 1;
    if (evaluation.ok && args.method === "card" && cardRefusal !== null) evaluation = { ok: false, refusal: cardRefusal };
    if (!evaluation.ok) {
      // `undefined` some na serialização; só deixa o tipo com `quote`/`extraChannels` nos dois ramos (o front não estreita).
      return {
        chargeBrl: null, listBrl: null, monthlyBrl: null, priceSource: null, lines: [], cycleMonths, refusal: evaluation.refusal, methods, firstChargeOn,
        quote: undefined, extraChannels: undefined,
      };
    }
    const { price } = evaluation;
    // Linhas mensais (a cobrança do ciclo é `monthly × cycleMonths`): plano, canais extras, add-on e
    // o ajuste da trava (valor combinado ou desconto) como diferença para a tabela.
    const est = estimateInvoice({
      plan: args.plan,
      extraChannels: evaluation.extraChannels,
      groupsAddon,
      now,
    });
    const lines: Array<{ id: string; label: string; amountBrl: number }> = [
      { id: "plan", label: `Plano ${PLANS[args.plan].label}`, amountBrl: est.planBrl },
    ];
    if (est.extraChannelsBrl > 0) lines.push({ id: "extra_channels", label: "Canais extras", amountBrl: est.extraChannelsBrl });
    if (est.groupsAddonBrl > 0) lines.push({ id: "groups_addon", label: "Add-on Grupos", amountBrl: est.groupsAddonBrl });
    const adjustment = Math.round((price.monthlyBrl - est.listBrl) * 100) / 100;
    if (adjustment !== 0) lines.push({ id: "price_lock", label: adjustment < 0 ? "Desconto combinado" : "Preço combinado", amountBrl: adjustment });
    return {
      chargeBrl: price.chargeBrl,
      listBrl: Math.round(price.listMonthlyBrl * cycleMonths * 100) / 100,
      monthlyBrl: price.monthlyBrl,
      priceSource: price.priceSource,
      lines,
      cycleMonths,
      ...(changeKind ? { changeKind } : {}),
      ...(effectiveAt !== undefined ? { effectiveAt } : {}),
      methods,
      firstChargeOn,
      ...(fair ? { extraChannels: evaluation.extraChannels } : {}),
      ...(quote ? { quote } : {}),
    };
  },
});

/** Dados da org para decidir a troca de plano (puro de ctx: serve à prévia e à ação). */
function changeOrgInfo(org: Doc<"organizations">, sub: Doc<"orgSubscriptions"> | null, periodEnd: number | null): ChangeOrgInfo {
  return {
    status: org.billing?.status ?? null,
    plan: org.billing?.plan ?? null,
    cycle: sub?.billingCycle ?? null,
    groupsAddon: org.billing?.addons?.groups === true,
    extraChannels: org.billing?.extraChannels ?? 0,
    priceLock: org.billing?.priceLock ?? null,
    hasSubscription: sub?.providerSubscriptionId !== undefined,
    canceling: sub?.cancelAt !== undefined,
    currentPeriodEnd: periodEnd,
    paymentSwitchPending: sub?.pendingUpgrade?.kind === "switch" || sub?.pendingCheckout !== undefined,
  };
}

// ── getCheckoutPrefill (pré-preenche o formulário do checkout) ──────────────

/**
 * Dados de cobrança que a própria org já informou num checkout anterior (razão social, e-mail
 * financeiro, CPF/CNPJ), para o formulário vir preenchido. É dado de cobrança (PII): só
 * `settings:manage`. Quem não pode (ou não é membro) recebe `null`, sem erro: o front apenas não
 * pré-preenche. Nunca devolve ids do provedor.
 */
const prefillAddressValidator = v.object({
  postalCode: v.string(),
  street: v.string(),
  /** `null` = sem número. */
  addressNumber: v.union(v.string(), v.null()),
  complement: v.union(v.string(), v.null()),
  province: v.string(),
  city: v.string(),
  state: v.string(),
});

export const getCheckoutPrefill = query({
  args: { organizationId: v.id("organizations") },
  returns: v.union(
    v.null(),
    v.object({
      billingName: v.union(v.string(), v.null()),
      billingEmail: v.union(v.string(), v.null()),
      document: v.union(v.string(), v.null()),
      /** Celular gravado (só dígitos, DDD + número). T3. */
      billingPhone: v.union(v.string(), v.null()),
      /** Endereço de cobrança gravado pelo checkout de cartão (sem o código IBGE). T3. */
      billingAddress: v.union(v.null(), prefillAddressValidator),
    })
  ),
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    const member = await getActiveMembership(ctx, args.organizationId, userId);
    if (!member) return null;
    const perms = resolvePermissions(member.role as Role, member.permissions as never);
    if (!hasPermission(perms, "settings", "manage")) return null;
    const sub = await loadSubscription(ctx, args.organizationId);
    if (!sub) return null;
    const a = sub.billingAddress;
    const out = {
      billingName: sub.billingName ?? null,
      billingEmail: sub.billingEmail ?? null,
      document: sub.billingDocument ?? null,
      billingPhone: sub.billingPhone ?? null,
      billingAddress: a
        ? {
            postalCode: a.postalCode,
            street: a.street,
            addressNumber: a.addressNumber ?? null,
            complement: a.complement ?? null,
            province: a.province,
            city: a.city,
            state: a.state,
          }
        : null,
    };
    return out.billingName || out.billingEmail || out.document || out.billingPhone || out.billingAddress ? out : null;
  },
});

// ── Ciclo de vida da assinatura (self-service, sem pro-rata, sem e-mail manual) ─────────────

const LIFECYCLE_OFF = "A assinatura online ainda não está disponível. Fale com a gente.";
const cycleArg = v.union(v.literal("monthly"), v.literal("yearly"));

/** Autoriza (settings:manage + conta com e-mail) e lê o contexto do ciclo de vida. */
async function lifecycleContext(ctx: ActionCtx, organizationId: Id<"organizations">): Promise<LifecycleInfo> {
  if (!isAsaasEnabled()) throw new ConvexError(LIFECYCLE_OFF);
  return await ctx.runQuery(internal.billingAsaas.internalLifecycleContext, { organizationId });
}

function changeInfoOf(info: LifecycleInfo): ChangeOrgInfo {
  return {
    status: info.status,
    plan: info.plan,
    cycle: info.cycle,
    groupsAddon: info.groupsAddon,
    extraChannels: info.extraChannels,
    priceLock: info.priceLock,
    hasSubscription: info.providerSubscriptionId !== null,
    canceling: info.cancelAt !== null,
    // Mesma fonte da prévia (`resolvePeriod`: o fim gravado ou, sem ele, a última fatura paga + 1 ciclo).
    currentPeriodEnd: info.resolvedPeriodEnd ?? info.currentPeriodEnd,
    paymentSwitchPending: info.pendingUpgradeKind === "switch" || info.pendingCheckout !== undefined,
  };
}

const isPaying = (info: LifecycleInfo) => info.status === "active" || info.status === "past_due";

/**
 * `changePlan` com o upgrade justo DESLIGADO para a org (flag `BILLING_CARD_CHECKOUT`): o fluxo da main,
 * sem mudança. Upgrade = assinatura nova a valor cheio (fatura) ou checkout de cartão; downgrade agendado.
 */
async function legacyChangePlan(
  ctx: ActionCtx,
  args: {
    organizationId: Id<"organizations">;
    info: LifecycleInfo;
    plan: PlanKey;
    cycle: "monthly" | "yearly";
    groupsAddon: boolean;
    change: Extract<ReturnType<typeof evaluatePlanChange>, { ok: true }>;
    now: number;
  }
): Promise<{ kind: "upgrade" | "downgrade"; invoiceUrl: string | null; effectiveAt: number | null; checkoutUrl?: string }> {
  const { info, change, now } = args;
  if (info.openInvoices.some((i) => i.status === "overdue" || i.dueDate <= now)) throw new ConvexError(CHANGE_OPEN_INVOICE);
  return await withCheckoutLock(ctx, args.organizationId, async (): Promise<{ kind: "upgrade" | "downgrade"; invoiceUrl: string | null; effectiveAt: number | null; checkoutUrl?: string }> => {
    if (change.kind === "upgrade" && info.paymentMethod === "card") {
      const out = await runCardLifecycleCheckout(ctx, {
        organizationId: args.organizationId,
        info,
        kind: "upgrade",
        plan: args.plan,
        cycle: args.cycle,
        groupsAddon: args.groupsAddon,
        monthlyBrl: change.price.monthlyBrl,
        chargeBrl: change.price.chargeBrl,
        nextDueDate: brazilDay(now),
        now,
      });
      return { kind: "upgrade", invoiceUrl: null, effectiveAt: null, checkoutUrl: out.checkoutUrl };
    }
    if (change.kind === "upgrade") {
      const out = await runUpgrade(ctx, {
        organizationId: args.organizationId,
        info,
        plan: args.plan,
        cycle: args.cycle,
        groupsAddon: args.groupsAddon,
        price: change.price,
        now,
      });
      return { kind: "upgrade", invoiceUrl: out.invoiceUrl, effectiveAt: null };
    }
    const out = await runDowngrade(ctx, {
      organizationId: args.organizationId,
      info,
      plan: args.plan,
      cycle: args.cycle,
      groupsAddon: args.groupsAddon,
      price: change.price,
      currentChargeBrl: change.currentChargeBrl,
    });
    return { kind: "downgrade", invoiceUrl: null, effectiveAt: out.effectiveAt };
  });
}

/** Ajuste do upgrade em andamento (cobrança avulsa ainda sem desfecho): cancelar, reembolsar ou trocar a forma esperam. */
function assertNoPendingAdjustment(info: LifecycleInfo): void {
  if (info.pendingAdjustmentMethod) throw new ConvexError(info.pendingAdjustmentMethod === "invoice" ? ADJUSTMENT_INVOICE_OPEN : ADJUSTMENT_PENDING);
}

/** Detalhe do pró-rata para o modal ("Você paga hoje R$ X (diferença proporcional a N dias)"). */
const prorataViewValidator = v.object({
  /** Valor exato a cobrar hoje (centavos). 0 = abaixo do mínimo de R$ 5,00: aplica sem cobrar. */
  amountCents: v.number(),
  daysLeft: v.number(),
  cycleDays: v.number(),
  chargeNow: v.boolean(),
});

/**
 * Troca de plano, ciclo, canais extras ou add-on de quem já paga (`settings:manage` + conta com e-mail).
 * Preço SEMPRE do servidor (`evaluatePlanChange`, a mesma decisão da prévia). Upgrade justo (08/12/2026):
 * no mesmo ciclo, cobra hoje só a diferença proporcional aos dias restantes na MESMA assinatura (cartão
 * salvo, ou fatura avulsa para quem paga por fatura) e o plano vale quando o pagamento relido confirma;
 * abaixo de R$ 5,00 aplica sem cobrar. Downgrade, redução de canais e troca de ciclo: no fim do ciclo pago
 * (`effectiveAt`), sem devolução; o cron aplica. "Adicionar canal" = esta ação com o plano e o ciclo atuais.
 */
type ChangePlanResult = {
  kind: "upgrade" | "downgrade";
  invoiceUrl: string | null;
  effectiveAt: number | null;
  checkoutUrl?: string;
  status?: "paid" | "applied" | "declined" | "invoice" | "processing" | "scheduled";
  message?: string;
  chargedCents?: number;
  prorata?: { amountCents: number; daysLeft: number; cycleDays: number; chargeNow: boolean };
};

export const changePlan = action({
  args: {
    organizationId: v.id("organizations"),
    plan: planKeyValidator,
    cycle: cycleArg,
    groupsAddon: v.optional(v.boolean()),
    /** Canais extras do plano (C1). Ausente = os atuais (no teto do plano novo). */
    extraChannels: v.optional(v.number()),
  },
  returns: v.object({
    kind: v.union(v.literal("upgrade"), v.literal("downgrade")),
    invoiceUrl: v.union(v.string(), v.null()),
    effectiveAt: v.union(v.number(), v.null()),
    /** Legado (PWA antigo): o upgrade não abre mais página do Asaas; nunca vem preenchido. */
    checkoutUrl: v.optional(v.string()),
    /**
     * `paid` = diferença cobrada e confirmada, plano novo já vale; `applied` = plano novo já vale sem cobrança
     * (pró-rata abaixo de R$ 5,00); `declined` = cartão recusou, nada mudou (`message`); `invoice` = fatura
     * avulsa do ajuste (link em `invoiceUrl`), vale ao pagar; `processing` = cobrança no cartão ainda
     * confirmando (o painel atualiza sozinho); `scheduled` = vale no próximo ciclo (`effectiveAt`).
     */
    status: v.optional(
      v.union(v.literal("paid"), v.literal("applied"), v.literal("declined"), v.literal("invoice"), v.literal("processing"), v.literal("scheduled"))
    ),
    /** Só com `status: "declined"`: "O cartão recusou a cobrança de R$ X. Troque o cartão em …". */
    message: v.optional(v.string()),
    /** Valor cobrado (ou a cobrar) agora, em centavos (0 sem cobrança). */
    chargedCents: v.optional(v.number()),
    prorata: v.optional(prorataViewValidator),
  }),
  handler: async (ctx, args): Promise<ChangePlanResult> => {
    const info = await lifecycleContext(ctx, args.organizationId);
    const now = Date.now();
    const groupsAddon = args.groupsAddon === true;
    assertNoPendingAdjustment(info);
    // Upgrade justo atrás da MESMA flag do cartão: desligada para a org = exatamente o fluxo da main.
    const fair = isCardCheckoutEnabled(args.organizationId);
    const change = evaluatePlanChange({
      plan: args.plan,
      cycle: args.cycle,
      groupsAddon,
      ...(fair ? { extraChannels: args.extraChannels } : {}),
      fair,
      org: changeInfoOf(info),
      now,
    });
    if (!change.ok) throw new ConvexError(change.refusal);
    if (change.kind === "same") throw new ConvexError(CHANGE_SAME);
    if (!fair) return await legacyChangePlan(ctx, { organizationId: args.organizationId, info, plan: args.plan, cycle: args.cycle, groupsAddon, change, now });
    // Fatura vencida ou vencendo hoje bloqueia: no próximo ciclo o PUT com `updatePendingPayments` a
    // reprecificaria; no upgrade, pagar o ajuste + a atrasada confunde o cliente.
    if (info.openInvoices.some((i) => i.status === "overdue" || i.dueDate <= now)) throw new ConvexError(CHANGE_OPEN_INVOICE);
    return await withCheckoutLock(ctx, args.organizationId, async (): Promise<ChangePlanResult> => {
      if (change.timing === "now" && change.prorata) {
        // VIP (`quiet`) fica fora do caminho novo (cobrança avulsa): upgrade é com a gente. Downgrade segue igual.
        if (info.quiet) throw new ConvexError(CHANGE_QUIET_UPGRADE);
        if (!info.providerSubscriptionId || !info.providerCustomerId) throw new ConvexError(CHANGE_NEEDS_SUBSCRIPTION);
        const out = await runProrataAdjustment(ctx, {
          organizationId: args.organizationId,
          providerSubscriptionId: info.providerSubscriptionId,
          providerCustomerId: info.providerCustomerId,
          method: info.paymentMethod === "card" ? "card" : "invoice",
          plan: args.plan,
          cycle: args.cycle,
          groupsAddon,
          extraChannels: change.extraChannels,
          monthlyBrl: change.price.monthlyBrl,
          chargeBrl: change.price.chargeBrl,
          prorata: change.prorata,
          ...(info.chargeCents !== null ? { fromChargeCents: info.chargeCents } : {}),
          now,
        });
        const prorata = { ...change.prorata, amountCents: change.prorata.chargeNow ? change.prorata.amountCents : 0 };
        const status = out.outcome === "applied" ? (out.chargedCents > 0 ? ("paid" as const) : ("applied" as const)) : out.outcome;
        return {
          kind: "upgrade",
          invoiceUrl: out.outcome === "invoice" ? out.invoiceUrl : null,
          effectiveAt: null,
          status,
          ...(out.outcome === "declined" ? { message: out.message } : {}),
          chargedCents: out.chargedCents,
          prorata,
        };
      }
      const out = await runDowngrade(ctx, {
        organizationId: args.organizationId,
        info,
        plan: args.plan,
        cycle: args.cycle,
        groupsAddon,
        price: change.price,
        currentChargeBrl: change.currentChargeBrl,
        extraChannels: change.extraChannels,
      });
      return { kind: change.kind === "upgrade" ? "upgrade" : "downgrade", invoiceUrl: null, effectiveAt: out.effectiveAt, status: "scheduled", chargedCents: 0 };
    });
  },
});

/** Desfaz a troca (downgrade) agendada: o Asaas volta ao valor/ciclo atuais. `settings:manage`. */
export const cancelScheduledChange = action({
  args: { organizationId: v.id("organizations") },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const info = await lifecycleContext(ctx, args.organizationId);
    if (!isPaying(info) || info.scheduledChange === null) throw new ConvexError("Não há troca de plano agendada para desfazer.");
    const same = info.plan
      ? evaluatePlanChange({
          plan: info.plan,
          cycle: info.cycle === "yearly" ? "yearly" : "monthly",
          groupsAddon: info.groupsAddon,
          org: { ...changeInfoOf(info), canceling: false, paymentSwitchPending: false },
          now: Date.now(),
        })
      : null;
    return await withCheckoutLock(ctx, args.organizationId, async (): Promise<null> => {
      await runCancelScheduledChange(ctx, {
        organizationId: args.organizationId,
        info,
        currentChargeBrl: same?.ok ? same.currentChargeBrl : 0,
      });
      return null;
    });
  },
});

/**
 * Cancela a assinatura: apaga no Asaas agora (nenhuma cobrança nova) e agenda o fim do acesso para o
 * fim do ciclo já pago. O status segue `active` até lá; depois vira `canceled` (só leitura, exporta).
 */
export const cancelSubscription = action({
  args: { organizationId: v.id("organizations") },
  returns: v.object({
    cancelAt: v.number(),
    /**
     * B2 (E2E 09/12): a troca agendada (downgrade/redução de canais) que o cancelamento DESCARTOU. Ausente = não
     * havia. Reativar volta ao plano atual (`chargeCents` da assinatura), não à troca descartada.
     */
    discardedScheduledChange: v.optional(
      v.object({
        plan: planKeyValidator,
        cycle: cycleArg,
        effectiveAt: v.number(),
        chargeCents: v.number(),
        extraChannels: v.optional(v.number()),
        groupsAddon: v.optional(v.boolean()),
      })
    ),
  }),
  handler: async (ctx, args): Promise<{ cancelAt: number; discardedScheduledChange?: DiscardedScheduledChange }> => {
    const info = await lifecycleContext(ctx, args.organizationId);
    if (isPaying(info) && info.cancelAt !== null) {
      throw new ConvexError("O cancelamento já está agendado. Dá para reativar antes do fim do ciclo.");
    }
    if (!isPaying(info) || info.providerSubscriptionId === null) {
      throw new ConvexError("Sua conta não tem uma assinatura ativa para cancelar.");
    }
    return await withCheckoutLock(ctx, args.organizationId, async (): Promise<{ cancelAt: number; discardedScheduledChange?: DiscardedScheduledChange }> => {
      // Fatura do ajuste aberta: apagada e encerrada antes (só cobrança de cartão do ajuste em andamento bloqueia).
      const fresh = info.pendingAdjustmentMethod ? (await abandonOpenAdjustment(ctx, args.organizationId), await lifecycleContext(ctx, args.organizationId)) : info;
      return await runCancel(ctx, { organizationId: args.organizationId, info: fresh, now: Date.now() });
    });
  },
});

/** Desfaz o cancelamento agendado (antes do fim do ciclo): nada é cobrado agora, a próxima cobrança é no fim do ciclo. */
export const reactivateSubscription = action({
  args: { organizationId: v.id("organizations") },
  // `null` = reativada sem página (fatura, ou cartão salvo: B1). `{checkoutUrl}` só no cartão sem token/recusado:
  // checkout recorrente com 1ª cobrança em `cancelAt`.
  returns: v.union(v.null(), v.object({ checkoutUrl: v.string(), firstChargeOn: v.string() })),
  handler: async (ctx, args): Promise<null | { checkoutUrl: string; firstChargeOn: string }> => {
    const info = await lifecycleContext(ctx, args.organizationId);
    // VIP (`quiet`) nunca reabre cobrança sozinho, em nenhuma forma de pagamento: recusa antes da trava e de
    // qualquer chamada ao Asaas (a fatura criaria assinatura nova; o cartão, assinatura ou checkout).
    if (info.quiet) throw new ConvexError(REACTIVATE_QUIET_REFUSAL);
    const now = Date.now();
    if (!isPaying(info) || info.cancelAt === null || info.cancelAt <= now || !info.plan) {
      throw new ConvexError("Não há cancelamento agendado para desfazer.");
    }
    const cycle = info.cycle === "yearly" ? "yearly" : "monthly";
    const current = evaluatePlanChange({
      plan: info.plan,
      cycle,
      groupsAddon: info.groupsAddon,
      org: { ...changeInfoOf(info), canceling: false, hasSubscription: true, paymentSwitchPending: false },
      now,
    });
    const chargeBrl = info.chargeCents !== null ? info.chargeCents / 100 : current.ok ? current.currentChargeBrl : null;
    if (chargeBrl === null) throw new ConvexError(FALE_COM_A_GENTE_EMPRESA);
    const plan = info.plan;
    const cancelAt = info.cancelAt;
    return await withCheckoutLock(ctx, args.organizationId, async (): Promise<null | { checkoutUrl: string; firstChargeOn: string }> => {
      if (info.paymentMethod === "card") {
        // B1 (E2E 09/12): primeiro reativa direto no cartão salvo (sem página, nada cobrado hoje, 1ª cobrança no
        // fim do ciclo pago). Sem token ou recusa: checkout recorrente com a mesma data (o `cancelAt` só sai no vínculo).
        const nextDueDate = billingDayNotBefore(cancelAt, now);
        const direct = await runCardReactivate(ctx, { organizationId: args.organizationId, info, plan, cycle, chargeBrl, nextDueDate });
        if (direct === "done") return null;
        return await runCardLifecycleCheckout(ctx, {
          organizationId: args.organizationId,
          info,
          kind: "reactivate",
          plan,
          cycle,
          groupsAddon: info.groupsAddon,
          monthlyBrl: Math.round((chargeBrl / (cycle === "yearly" ? 10 : 1)) * 100) / 100,
          chargeBrl,
          nextDueDate,
          now,
        });
      }
      await runReactivate(ctx, { organizationId: args.organizationId, info, plan, cycle, chargeBrl, cancelAt });
      return null;
    });
  },
});

/**
 * Cartão recorrente (PR 3): fatura -> cartão e trocar cartão. NOVO checkout recorrente (`kind:"switch"`) com o
 * MESMO plano/ciclo/valor (trava respeitada); a assinatura atual só cai depois do 1º pagamento confirmado da
 * nova (máquina do `pendingUpgrade`), e o que for pago nela depois do pedido é estornado. Datas (D12): cobrança
 * recusada ou fatura vencida = hoje; senão fim do ciclo − 1 dia (no mínimo hoje). Cartão -> fatura (D10) não é
 * self-service. `settings:manage` + conta com e-mail. Fatura -> cartão exige a flag `BILLING_CARD_CHECKOUT`.
 */
export const startPaymentMethodSwitch = action({
  args: { organizationId: v.id("organizations"), to: v.union(v.literal("card"), v.literal("invoice")) },
  returns: v.object({ checkoutUrl: v.string(), firstChargeOn: v.string() }),
  handler: async (ctx, args): Promise<{ checkoutUrl: string; firstChargeOn: string }> => {
    const info = await lifecycleContext(ctx, args.organizationId);
    if (args.to === "invoice") throw new ConvexError(CARD_TO_INVOICE_REFUSAL);
    const isCard = info.paymentMethod === "card";
    // Quem já tem cartão troca de cartão mesmo com a flag desligada (rollback não prende cliente); passar
    // para cartão é adoção nova e segue a flag. `quiet` nunca (D11).
    const refusal = cardRefusalFor({ organizationId: args.organizationId, quiet: info.quiet, asaasEnabled: true });
    if (refusal && !(isCard && !info.quiet)) throw new ConvexError(refusal);
    if (!isPaying(info) || info.providerSubscriptionId === null || !info.plan) {
      throw new ConvexError("Sua conta não tem uma assinatura ativa para trocar a forma de pagamento.");
    }
    if (info.cancelAt !== null) throw new ConvexError("O cancelamento está agendado: reative a assinatura antes de trocar a forma de pagamento.");
    if (info.scheduledChange !== null) throw new ConvexError("Há uma troca de plano agendada: desfaça-a antes de trocar a forma de pagamento.");
    // Upgrade aguardando pagamento: não é cancelado por uma troca de cartão (uma troca de cartão pendente é substituída).
    if (info.pendingUpgradeSubscriptionId !== null && info.pendingUpgradeKind !== "switch") {
      throw new ConvexError("Há uma troca de plano aguardando o pagamento. Conclua-a antes de trocar a forma de pagamento.");
    }
    if (info.cycle !== "monthly" && info.cycle !== "yearly") throw new ConvexError(FALE_COM_A_GENTE_EMPRESA);
    assertNoPendingAdjustment(info);
    const now = Date.now();
    const current = evaluatePlanChange({
      plan: info.plan,
      cycle: info.cycle,
      groupsAddon: info.groupsAddon,
      org: { ...changeInfoOf(info), canceling: false, paymentSwitchPending: false },
      now,
    });
    const chargeBrl = info.chargeCents !== null ? info.chargeCents / 100 : current.ok ? current.currentChargeBrl : null;
    if (chargeBrl === null) throw new ConvexError(FALE_COM_A_GENTE_EMPRESA);
    const plan = info.plan;
    const cycle = info.cycle;
    return await withCheckoutLock(ctx, args.organizationId, async (): Promise<{ checkoutUrl: string; firstChargeOn: string }> => {
      return await runCardLifecycleCheckout(ctx, {
        organizationId: args.organizationId,
        info,
        kind: "switch",
        plan,
        cycle,
        groupsAddon: info.groupsAddon,
        monthlyBrl: Math.round((chargeBrl / (cycle === "yearly" ? 10 : 1)) * 100) / 100,
        chargeBrl,
        nextDueDate: switchDueDate(info, now),
        now,
      });
    });
  },
});

/**
 * Reembolso automático (direito de arrependimento): só a primeira fatura paga da org, até 7 dias
 * depois do pagamento, uma única vez. Estorna o valor total, cancela a assinatura e leva a org a
 * `canceled` na hora (só leitura, exportação liberada). Fora da regra: orienta a falar com a gente.
 */
export const requestRefund = action({
  args: { organizationId: v.id("organizations") },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const info = await lifecycleContext(ctx, args.organizationId);
    // O prazo e a unicidade são decididos em `runRefund` (a mesma função `checkRefund` da visão).
    return await withCheckoutLock(ctx, args.organizationId, async (): Promise<null> => {
      // Fatura do ajuste aberta: apagada só DEPOIS de o reembolso se mostrar elegível (dentro de `runRefund`).
      await runRefund(ctx, { organizationId: args.organizationId, info, now: Date.now() });
      return null;
    });
  },
});

/** Atualiza razão social, CPF/CNPJ e e-mail financeiro no Asaas e no app. `settings:manage` + e-mail. */
export const updateBillingDetails = action({
  args: { organizationId: v.id("organizations"), billingName: v.string(), document: v.string(), billingEmail: v.string() },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const billingName = args.billingName.trim();
    if (billingName.length < 2 || billingName.length > 120) {
      throw new ConvexError("Informe o nome ou a razão social para a nota fiscal (2 a 120 caracteres).");
    }
    if (!isValidCpfCnpj(args.document)) throw new ConvexError("CPF ou CNPJ inválido. Confira os números e tente de novo.");
    const billingEmail = args.billingEmail.trim().toLowerCase();
    if (!isDeliverableEmail(billingEmail)) throw new ConvexError("Informe um e-mail financeiro válido.");
    const info = await lifecycleContext(ctx, args.organizationId);
    if (info.providerCustomerId === null) throw new ConvexError("Você ainda não tem assinatura: informe os dados ao assinar um plano.");
    await runUpdateBillingDetails(ctx, { organizationId: args.organizationId, billingName, document: args.document, billingEmail });
    return null;
  },
});

// ── Cartão recorrente (PR 2): retorno do checkout e remoção do cartão no teste ──

/**
 * Retorno `?checkout=ok` da página do Asaas (D13): UMA conciliação, no máximo 1 a cada 15 s por org.
 * `settings:manage` (escreve; só quem gerencia abre o checkout). Devolve só o estado (`linked` = cartão cadastrado; `pending` = ainda confirmando;
 * `none` = nenhum checkout de cartão). O front acompanha pela query reativa da assinatura, sem polling.
 */
export const confirmCheckout = action({
  args: { organizationId: v.id("organizations") },
  returns: v.object({ state: v.union(v.literal("linked"), v.literal("pending"), v.literal("none")) }),
  handler: async (ctx, args): Promise<{ state: "linked" | "pending" | "none" }> => {
    const begin = await ctx.runMutation(internal.billingAsaas.internalConfirmCheckoutBegin, { organizationId: args.organizationId });
    if (!begin.pending || !isAsaasEnabled()) return { state: begin.state };
    try {
      await linkCheckoutSubscription(ctx, { organizationId: args.organizationId, pending: begin.pending, subscriptionId: null });
    } catch {
      // a cadeia agendada e o webhook cobrem
    }
    const state: "linked" | "pending" | "none" = await ctx.runQuery(internal.billingAsaas.internalCheckoutState, {
      organizationId: args.organizationId,
    });
    return { state };
  },
});

/**
 * Mantida só para bundles antigos do PWA (nunca remover função pública no mesmo deploy). Desde 08/12 a
 * cobrança é imediata: não existe mais "cartão cadastrado no teste sem cobrança" para remover. Autoriza
 * (`settings:manage` + conta com e-mail) e recusa, sem tocar no Asaas nem no banco.
 */
export const CARD_REGISTRATION_GONE = "Para cancelar, use Cancelar assinatura ou peça reembolso em até 7 dias.";
export const cancelCardRegistration = action({
  args: { organizationId: v.id("organizations") },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    await ctx.runQuery(internal.billingAsaas.internalCardRemovalContext, { organizationId: args.organizationId });
    throw new ConvexError(CARD_REGISTRATION_GONE);
  },
});
