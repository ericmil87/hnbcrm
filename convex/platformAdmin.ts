// Painel /admin da PLATAFORMA (acima das organizações). Toda função pública daqui chama
// `requirePlatformAdmin` antes de ler qualquer coisa (guard de build: platformAdminPort.test.ts;
// única exceção: `me`). Só leitura na v1. Devolve nome/e-mail de usuários e membros (PII de
// administração); nunca documento/CPF/CNPJ, telefone, endereço, cartão, conteúdo de mensagem
// nem nada de leads/contatos/conversas das orgs. Decisões: docs/architecture/platform-admin.md.
import { ConvexError, v } from "convex/values";
import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { mutation, query, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { getAuthUserId } from "@convex-dev/auth/server";
import {
  isPlatformAdminUser,
  logPlatformAdminAction,
  needsPlatformAdminEmailVerification,
  requirePlatformAdmin,
} from "./lib/platformAdmin";
import { applySubscriptionChange } from "./lib/entitlementsOps";
import { currentPlanAddons } from "./lib/subscriptionDescription";
import { DAY_MS, spDayKey } from "./lib/platformStats";
import { isChannelConnectedNow } from "./lib/platformActivation";
import {
  evaluateTrialExtension,
  noticesAfterExtension,
  TRIAL_EXTENSION_MAX_TOTAL_DAYS,
  TRIAL_EXTENSION_REASON_MAX,
  trialDaysLeft,
  trialExtensionSummary,
} from "./lib/trialExtension";
import { trialEndOf } from "./lib/entitlements";
import { isMembershipRevoked } from "./lib/auth";
import { ONLINE_MAX_ROWS, ONLINE_MAX_WINDOW_MS } from "./lib/platformPresence";
import { maskDigitRuns } from "./lib/telegramFormat";
import { platformSnapshotValidator } from "./schemaPlatform";

/** Teto de itens por página das listas (cada linha faz leituras extras por índice). */
export const ADMIN_PAGE_MAX = 50;
export const OVERVIEW_DAYS_MIN = 7;
export const OVERVIEW_DAYS_MAX = 120;
const MEMBER_COUNT_CAP = 50;

function assertPageSize(opts: { numItems: number }) {
  if (!Number.isInteger(opts.numItems) || opts.numItems < 1 || opts.numItems > ADMIN_PAGE_MAX) {
    throw new ConvexError(`Tamanho de página inválido (1 a ${ADMIN_PAGE_MAX}).`);
  }
}

const billingStatusValidator = v.union(
  v.literal("trial"),
  v.literal("active"),
  v.literal("past_due"),
  v.literal("read_only"),
  v.literal("canceled"),
  v.literal("legacy"),
);
const planValidator = v.union(v.literal("essencial"), v.literal("profissional"), v.literal("escala"), v.literal("empresa"));

/** Mascarar e-mail/telefone que um texto livre de audit possa trazer, e cortar. */
function scrubText(raw: string | undefined, max = 200): string | null {
  if (!raw) return null;
  const masked = maskDigitRuns(raw.replace(/[^\s@<>()"',;:]+@[^\s@<>()"',;:]+\.[A-Za-z]{2,}/g, "[e-mail]"));
  return masked.length > max ? masked.slice(0, max - 1) + "…" : masked;
}

async function lastSeenOf(ctx: QueryCtx, userId: Id<"users"> | undefined): Promise<number | null> {
  if (!userId) return null;
  const row = await ctx.db
    .query("userPresence")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .first();
  return row?.lastSeenAt ?? null;
}

/**
 * A org já teve alguma fatura com pagamento (`paidAt`)? Anda pelo índice da org, mais nova primeiro, e
 * para na 1ª que achar (teto `cap` faturas lidas); sem índice por `paidAt`.
 */
async function everPaidOf(ctx: QueryCtx, organizationId: Id<"organizations">, cap = 50): Promise<boolean> {
  let seen = 0;
  for await (const inv of ctx.db
    .query("billingInvoices")
    .withIndex("by_organization_and_due_date", (q) => q.eq("organizationId", organizationId))
    .order("desc")) {
    if (inv.paidAt !== undefined) return true;
    if (++seen >= cap) break;
  }
  return false;
}

// ── Identidade ──────────────────────────────────────────────────────────────────

/**
 * Estado do usuário logado diante do painel. Nunca lança (anônimo = tudo false).
 * `needsEmailVerification` só é true quando o e-mail da conta está em `PLATFORM_ADMIN_EMAILS` e
 * ainda não foi confirmado: o front mostra o cartão de confirmação (código de 6 dígitos).
 */
export const me = query({
  args: {},
  returns: v.object({ isAdmin: v.boolean(), needsEmailVerification: v.boolean() }),
  handler: async (ctx) => {
    try {
      const userId = await getAuthUserId(ctx);
      if (!userId) return { isAdmin: false, needsEmailVerification: false };
      const user = await ctx.db.get(userId);
      return { isAdmin: isPlatformAdminUser(user), needsEmailVerification: needsPlatformAdminEmailVerification(user) };
    } catch {
      return { isAdmin: false, needsEmailVerification: false };
    }
  },
});

// ── Painel ──────────────────────────────────────────────────────────────────────

const dayRowValidator = v.object({
  day: v.string(),
  signups: v.number(),
  orgsCreated: v.number(),
  trialsStarted: v.number(),
  subscriptionsActivated: v.number(),
  subscriptionsCanceled: v.number(),
  paymentsCount: v.number(),
  paymentsCents: v.number(),
  refundsCents: v.number(),
  ticketsOpened: v.number(),
  // Aditivos: 0 em dia antigo (sem histórico confiável antes do deploy dos ganchos/backfill).
  channelsConnected: v.number(),
  orgsActivated: v.number(),
  firstPayments: v.number(),
  /** `null` = o dia não tem medição (antes do heartbeat novo); `0` = medido e ninguém apareceu. */
  activeUsers: v.union(v.null(), v.number()),
  activeOrgs: v.union(v.null(), v.number()),
});

function dayRowOf(d: Doc<"platformDailyStats">) {
  return {
    day: d.day,
    signups: d.signups,
    orgsCreated: d.orgsCreated,
    trialsStarted: d.trialsStarted,
    subscriptionsActivated: d.subscriptionsActivated,
    subscriptionsCanceled: d.subscriptionsCanceled,
    paymentsCount: d.paymentsCount,
    paymentsCents: d.paymentsCents,
    refundsCents: d.refundsCents,
    ticketsOpened: d.ticketsOpened ?? 0,
    channelsConnected: d.channelsConnected ?? 0,
    orgsActivated: d.orgsActivated ?? 0,
    firstPayments: d.firstPayments ?? 0,
    activeUsers: d.activeUsers ?? null,
    activeOrgs: d.activeOrgs ?? null,
  };
}

/**
 * Painel ao vivo: os últimos `days` dias (7–120, mais antigos primeiro) e a fotografia mais
 * recente. Lê SÓ `platformDailyStats` (`by_day`, até 120 docs). Dias sem doc não aparecem
 * (o front preenche com zero).
 */
export const overview = query({
  args: { days: v.number() },
  returns: v.object({
    days: v.array(dayRowValidator),
    snapshot: v.union(v.null(), v.object({ day: v.string(), ...platformSnapshotValidator.fields })),
  }),
  handler: async (ctx, args) => {
    await requirePlatformAdmin(ctx);
    const n = Number.isFinite(args.days) ? Math.min(OVERVIEW_DAYS_MAX, Math.max(OVERVIEW_DAYS_MIN, Math.floor(args.days))) : 30;
    const docs = await ctx.db.query("platformDailyStats").withIndex("by_day").order("desc").take(n);
    const latest = docs.find((d) => d.snapshot !== undefined) ?? null;
    return {
      days: docs.map(dayRowOf).reverse(),
      snapshot: latest && latest.snapshot ? { day: latest.day, ...latest.snapshot } : null,
    };
  },
});

// ── Organizações ────────────────────────────────────────────────────────────────

const orgRowValidator = v.object({
  _id: v.id("organizations"),
  name: v.string(),
  slug: v.string(),
  createdAt: v.number(),
  status: billingStatusValidator,
  plan: v.union(v.null(), planValidator),
  /** Fim EFETIVO do teste (`trialEndOf`) quando em `trial`; `null` fora do teste. */
  trialEndsAt: v.union(v.null(), v.number()),
  /** Instante da ativação (1º canal conectado); `null` = ainda não. */
  activatedAt: v.union(v.null(), v.number()),
  quiet: v.boolean(),
  memberCount: v.number(),
  memberCountCapped: v.boolean(),
  owner: v.union(v.null(), v.object({ name: v.string(), email: v.union(v.null(), v.string()) })),
  lastActivityAt: v.union(v.null(), v.number()),
});

async function ownerOf(ctx: QueryCtx, org: Doc<"organizations">): Promise<{ name: string; email: string | null } | null> {
  let member: Doc<"teamMembers"> | null = org.createdByMemberId ? await ctx.db.get(org.createdByMemberId) : null;
  if (!member || member.organizationId !== org._id) {
    const admins = await ctx.db
      .query("teamMembers")
      .withIndex("by_organization_and_type", (q) => q.eq("organizationId", org._id).eq("type", "human"))
      .take(20);
    member = admins.find((m) => m.role === "admin" && !isMembershipRevoked(m)) ?? null;
  }
  if (!member) return null;
  let email = member.email ?? null;
  if (!email && member.userId) email = (await ctx.db.get(member.userId))?.email ?? null;
  return { name: member.name, email };
}

/** Orgs mais novas primeiro, opcionalmente por status do plano (`legacy` = só as com billing legacy gravado). */
export const listOrganizations = query({
  args: { paginationOpts: paginationOptsValidator, status: v.optional(billingStatusValidator) },
  returns: paginationResultValidator(orgRowValidator),
  handler: async (ctx, args) => {
    await requirePlatformAdmin(ctx);
    assertPageSize(args.paginationOpts);
    const status = args.status;
    const base = status
      ? ctx.db.query("organizations").withIndex("by_billing_status", (q) => q.eq("billing.status", status))
      : ctx.db.query("organizations");
    const result = await base.order("desc").paginate(args.paginationOpts);
    const page = await Promise.all(
      result.page.map(async (org) => {
        const members = await ctx.db
          .query("teamMembers")
          .withIndex("by_organization_and_type", (q) => q.eq("organizationId", org._id).eq("type", "human"))
          .take(MEMBER_COUNT_CAP + 1);
        const active = members.filter((m) => !isMembershipRevoked(m));
        const last = await ctx.db
          .query("auditLogs")
          .withIndex("by_organization_and_created", (q) => q.eq("organizationId", org._id))
          .order("desc")
          .first();
        return {
          _id: org._id,
          name: org.name,
          slug: org.slug,
          createdAt: org.createdAt,
          status: org.billing?.status ?? ("legacy" as const),
          plan: org.billing?.plan ?? null,
          trialEndsAt: org.billing?.status === "trial" ? (trialEndOf(org.billing) ?? null) : null,
          activatedAt: org.activatedAt ?? null,
          quiet: org.billing?.quiet === true,
          memberCount: Math.min(active.length, MEMBER_COUNT_CAP),
          memberCountCapped: members.length > MEMBER_COUNT_CAP,
          owner: await ownerOf(ctx, org),
          lastActivityAt: last?.createdAt ?? null,
        };
      }),
    );
    return { ...result, page };
  },
});

const memberValidator = v.object({
  _id: v.id("teamMembers"),
  name: v.string(),
  email: v.union(v.null(), v.string()),
  role: v.union(v.literal("admin"), v.literal("manager"), v.literal("agent"), v.literal("ai")),
  type: v.union(v.literal("human"), v.literal("ai")),
  removed: v.boolean(),
  lastSeenAt: v.union(v.null(), v.number()),
});

const invoiceRowValidator = v.object({
  _id: v.id("billingInvoices"),
  kind: v.string(),
  description: v.string(),
  amountCents: v.number(),
  status: v.union(v.literal("pending"), v.literal("paid"), v.literal("overdue"), v.literal("canceled"), v.literal("refunded")),
  dueDate: v.number(),
  paidAt: v.union(v.null(), v.number()),
  paymentMethod: v.union(v.null(), v.string()),
  source: v.union(v.literal("manual"), v.literal("asaas")),
});

const usageMonthValidator = v.object({
  month: v.string(),
  aiAttendances: v.number(),
  campaignSends: v.number(),
  overageBrlCents: v.number(),
  aiCostUsdMicros: v.number(),
  aiRuns: v.number(),
});

/**
 * Detalhe de uma org: membros (com último acesso), resumo da assinatura (sem documento, e-mail,
 * telefone, endereço, cartão nem ids do provedor), últimas 12 faturas, uso dos últimos 3 meses,
 * nº de canais e onboarding. `null` se a org não existe.
 */
export const getOrganization = query({
  // `now` (ms, arredondado ao minuto pelo cliente) só serve para `billing.canExtend`; sem ele `canExtend` = false.
  args: { organizationId: v.id("organizations"), now: v.optional(v.number()) },
  returns: v.union(
    v.null(),
    v.object({
      _id: v.id("organizations"),
      name: v.string(),
      slug: v.string(),
      createdAt: v.number(),
      timezone: v.string(),
      demoMode: v.boolean(),
      billing: v.object({
        status: billingStatusValidator,
        plan: v.union(v.null(), planValidator),
        trialEndsAt: v.union(v.null(), v.number()),
        periodStart: v.union(v.null(), v.number()),
        extraChannels: v.number(),
        units: v.number(),
        groupsAddon: v.boolean(),
        quiet: v.boolean(),
        priceLockKind: v.union(v.null(), v.literal("founder"), v.literal("frozen")),
        /** Fim efetivo do teste (`trialEndOf`); `null` fora de trial/read_only ou sem teste registrado. */
        trialEnd: v.union(v.null(), v.number()),
        trialExtensions: v.union(v.null(), v.object({ count: v.number(), totalDays: v.number(), lastAt: v.number() })),
        /** Mesma regra de `listTrials`/`extendTrial` (`lib/trialExtension.ts`); `false` sem `now`. */
        canExtend: v.boolean(),
        extensionCount: v.number(),
        extensionRemainingDays: v.number(),
      }),
      activatedAt: v.union(v.null(), v.number()),
      lastActiveDay: v.union(v.null(), v.string()),
      subscription: v.union(
        v.null(),
        v.object({
          billingCycle: v.union(v.null(), v.literal("monthly"), v.literal("yearly"), v.literal("quarterly")),
          chargeCents: v.union(v.null(), v.number()),
          basePriceCents: v.union(v.null(), v.number()),
          discountPct: v.union(v.null(), v.number()),
          paymentStatus: v.union(v.null(), v.literal("ok"), v.literal("pending"), v.literal("overdue")),
          paymentMethod: v.union(v.null(), v.literal("card"), v.literal("invoice")),
          provider: v.union(v.null(), v.literal("manual"), v.literal("asaas")),
          hasProviderSubscription: v.boolean(),
          currentPeriodEnd: v.union(v.null(), v.number()),
          cancelAt: v.union(v.null(), v.number()),
          refundedAt: v.union(v.null(), v.number()),
          scheduledChange: v.union(v.null(), v.object({ plan: planValidator, cycle: v.string(), effectiveAt: v.number() })),
        }),
      ),
      members: v.array(memberValidator),
      membersCapped: v.boolean(),
      invoices: v.array(invoiceRowValidator),
      usage: v.array(usageMonthValidator),
      channelCount: v.number(),
      onboarding: v.object({
        wizardCompletedAt: v.union(v.null(), v.number()),
        wizardVersion: v.union(v.null(), v.number()),
        industry: v.union(v.null(), v.string()),
      }),
    }),
  ),
  handler: async (ctx, args) => {
    await requirePlatformAdmin(ctx);
    const org = await ctx.db.get(args.organizationId);
    if (!org) return null;
    const b = org.billing;

    const memberRows = await ctx.db
      .query("teamMembers")
      .withIndex("by_organization", (q) => q.eq("organizationId", org._id))
      .take(201);
    const members = await Promise.all(
      memberRows.slice(0, 200).map(async (m) => {
        const user = m.userId ? await ctx.db.get(m.userId) : null;
        return {
          _id: m._id,
          name: m.name,
          email: m.email ?? user?.email ?? null,
          role: m.role,
          type: m.type,
          removed: isMembershipRevoked(m),
          lastSeenAt: m.type === "human" ? await lastSeenOf(ctx, m.userId) : null,
        };
      }),
    );

    const sub = await ctx.db
      .query("orgSubscriptions")
      .withIndex("by_organization", (q) => q.eq("organizationId", org._id))
      .first();

    const invoices = await ctx.db
      .query("billingInvoices")
      .withIndex("by_organization_and_due_date", (q) => q.eq("organizationId", org._id))
      .order("desc")
      .take(12);

    const usageRows = await ctx.db
      .query("orgUsageMonthly")
      .withIndex("by_organization_and_month", (q) => q.eq("organizationId", org._id))
      .order("desc")
      .take(3);
    const aiRows = await ctx.db
      .query("aiUsageMonthly")
      .withIndex("by_organization_and_month", (q) => q.eq("organizationId", org._id))
      .order("desc")
      .take(3);
    const months = [...new Set([...usageRows.map((r) => r.month), ...aiRows.map((r) => r.month)])].sort().reverse().slice(0, 3);
    const usage = months.map((month) => {
      const u = usageRows.find((r) => r.month === month);
      const a = aiRows.find((r) => r.month === month);
      return {
        month,
        aiAttendances: (u?.aiAttendances ?? 0) + (a?.conversations ?? 0),
        campaignSends: u?.campaignSends ?? 0,
        overageBrlCents: u?.overageBrlCents ?? 0,
        aiCostUsdMicros: a?.costUsdMicros ?? 0,
        aiRuns: a?.runs ?? 0,
      };
    });

    const channels = await ctx.db
      .query("channelConfigs")
      .withIndex("by_organization", (q) => q.eq("organizationId", org._id))
      .take(100);
    const ext = trialExtensionSummary(b, {
      now: args.now,
      everPaid: b?.status === "read_only" ? await everPaidOf(ctx, org._id, 200) : false,
    });

    return {
      _id: org._id,
      name: org.name,
      slug: org.slug,
      createdAt: org.createdAt,
      timezone: org.settings.timezone,
      demoMode: org.settings.demoMode === true,
      billing: {
        status: b?.status ?? ("legacy" as const),
        plan: b?.plan ?? null,
        trialEndsAt: b?.status === "trial" ? (b.trialEndsAt ?? null) : null,
        periodStart: b?.periodStart ?? null,
        extraChannels: b?.extraChannels ?? 0,
        units: b?.units ?? 1,
        groupsAddon: b?.addons?.groups === true,
        quiet: b?.quiet === true,
        priceLockKind: b?.priceLock?.kind ?? null,
        trialEnd: trialDaysLeft(b, 0).end,
        trialExtensions: b?.trialExtensions ?? null,
        canExtend: ext.canExtend,
        extensionCount: ext.extensionCount,
        extensionRemainingDays: ext.extensionRemainingDays,
      },
      activatedAt: org.activatedAt ?? null,
      lastActiveDay: (await orgActivity(ctx, org._id))?.lastActiveDay ?? null,
      subscription: sub
        ? {
            billingCycle: sub.billingCycle ?? null,
            chargeCents: sub.chargeCents ?? null,
            basePriceCents: sub.basePriceCents ?? null,
            discountPct: sub.discount?.pct ?? null,
            paymentStatus: sub.paymentStatus ?? null,
            paymentMethod: sub.paymentMethod ?? null,
            provider: sub.billingProvider ?? null,
            hasProviderSubscription: sub.providerSubscriptionId !== undefined,
            currentPeriodEnd: sub.currentPeriodEnd ?? null,
            cancelAt: sub.cancelAt ?? null,
            refundedAt: sub.refundedAt ?? null,
            scheduledChange: sub.scheduledChange
              ? { plan: sub.scheduledChange.plan, cycle: sub.scheduledChange.cycle, effectiveAt: sub.scheduledChange.effectiveAt }
              : null,
          }
        : null,
      members,
      membersCapped: memberRows.length > 200,
      invoices: invoices.map(invoiceRow),
      usage,
      channelCount: channels.length,
      onboarding: {
        wizardCompletedAt: org.onboardingMeta?.wizardCompletedAt ?? null,
        wizardVersion: org.onboardingMeta?.wizardVersion ?? null,
        industry: org.onboardingMeta?.industry ?? null,
      },
    };
  },
});

function invoiceRow(inv: Doc<"billingInvoices">) {
  return {
    _id: inv._id,
    kind: inv.kind,
    description: inv.description,
    amountCents: inv.amountCents,
    status: inv.status,
    dueDate: inv.dueDate,
    paidAt: inv.paidAt ?? null,
    paymentMethod: inv.paymentMethod ?? null,
    source: inv.source,
  };
}

const activityRowValidator = v.object({
  _id: v.id("auditLogs"),
  createdAt: v.number(),
  action: v.string(),
  entityType: v.string(),
  actorType: v.string(),
  actorName: v.union(v.null(), v.string()),
  description: v.union(v.null(), v.string()),
  severity: v.union(v.literal("low"), v.literal("medium"), v.literal("high"), v.literal("critical")),
});

/**
 * Histórico (auditLogs) da org, mais novo primeiro. Sem `changes`/`metadata` (podem ter dado de
 * cliente). `description` sai sempre `null`: o texto livre do audit cita nomes de leads/contatos
 * (clientes do cliente), e mascarar e-mail/número não cobre nome. O campo fica no validator só
 * para não quebrar o contrato; ação + tipo + ator + horário bastam para o painel.
 */
export const listOrgActivity = query({
  args: { organizationId: v.id("organizations"), paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(activityRowValidator),
  handler: async (ctx, args) => {
    await requirePlatformAdmin(ctx);
    assertPageSize(args.paginationOpts);
    const result = await ctx.db
      .query("auditLogs")
      .withIndex("by_organization_and_created", (q) => q.eq("organizationId", args.organizationId))
      .order("desc")
      .paginate(args.paginationOpts);
    const names = new Map<string, string | null>();
    const page = [];
    for (const row of result.page) {
      let actorName: string | null = null;
      if (row.actorId) {
        if (!names.has(row.actorId)) {
          const m = await ctx.db.get(row.actorId);
          names.set(row.actorId, m && m.organizationId === row.organizationId ? m.name : null);
        }
        actorName = names.get(row.actorId) ?? null;
      }
      page.push({
        _id: row._id,
        createdAt: row.createdAt,
        action: row.action,
        entityType: row.entityType,
        actorType: row.actorType,
        actorName,
        description: null,
        severity: row.severity,
      });
    }
    return { ...result, page };
  },
});

// ── Usuários ────────────────────────────────────────────────────────────────────

const userRowValidator = v.object({
  _id: v.id("users"),
  name: v.union(v.null(), v.string()),
  email: v.union(v.null(), v.string()),
  createdAt: v.number(),
  verified: v.boolean(),
  organizations: v.array(v.object({ _id: v.id("organizations"), name: v.string(), role: v.string(), removed: v.boolean() })),
  organizationsCapped: v.boolean(),
  lastSeenAt: v.union(v.null(), v.number()),
});

/** Usuários mais novos primeiro, com até 5 orgs e o último acesso. */
export const listUsers = query({
  args: { paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(userRowValidator),
  handler: async (ctx, args) => {
    await requirePlatformAdmin(ctx);
    assertPageSize(args.paginationOpts);
    const result = await ctx.db.query("users").order("desc").paginate(args.paginationOpts);
    const page = await Promise.all(
      result.page.map(async (u) => {
        const memberships = await ctx.db
          .query("teamMembers")
          .withIndex("by_user", (q) => q.eq("userId", u._id))
          .take(6);
        const organizations = [];
        for (const m of memberships.slice(0, 5)) {
          const org = await ctx.db.get(m.organizationId);
          if (org) organizations.push({ _id: org._id, name: org.name, role: m.role, removed: isMembershipRevoked(m) });
        }
        return {
          _id: u._id,
          name: u.name ?? null,
          email: u.email ?? null,
          createdAt: u._creationTime,
          verified: typeof u.emailVerificationTime === "number",
          organizations,
          organizationsCapped: memberships.length > 5,
          lastSeenAt: await lastSeenOf(ctx, u._id),
        };
      }),
    );
    return { ...result, page };
  },
});

// ── Pagamentos ──────────────────────────────────────────────────────────────────

const paymentRowValidator = v.object({
  ...invoiceRowValidator.fields,
  organizationId: v.id("organizations"),
  organizationName: v.union(v.null(), v.string()),
  createdAt: v.number(),
  /** Estado ATUAL da org (não o do dia da fatura): plano, status, ciclo, forma da assinatura e extras. */
  orgStatus: v.union(v.null(), billingStatusValidator),
  plan: v.union(v.null(), planValidator),
  billingCycle: v.union(v.null(), v.literal("monthly"), v.literal("yearly"), v.literal("quarterly")),
  /** Forma da ASSINATURA (`invoice` quando ausente); `paymentMethod` acima é o da fatura (pix/boleto/card/transfer). */
  subscriptionMethod: v.union(v.literal("invoice"), v.literal("card")),
  /** Valor recorrente da assinatura por cobrança (centavos), já com extras e desconto; `null` sem assinatura. */
  chargeCents: v.union(v.null(), v.number()),
  discountPct: v.union(v.null(), v.number()),
  addons: v.object({ groupsAddon: v.boolean(), extraChannels: v.number(), units: v.number() }),
});

/** Faturas de todas as orgs, mais novas (por criação) primeiro; `status` usa o índice `by_status`. */
export const listPayments = query({
  args: {
    paginationOpts: paginationOptsValidator,
    status: v.optional(v.union(v.literal("pending"), v.literal("paid"), v.literal("overdue"), v.literal("canceled"), v.literal("refunded"))),
  },
  returns: paginationResultValidator(paymentRowValidator),
  handler: async (ctx, args) => {
    await requirePlatformAdmin(ctx);
    assertPageSize(args.paginationOpts);
    const status = args.status;
    const base = status
      ? ctx.db.query("billingInvoices").withIndex("by_status", (q) => q.eq("status", status))
      : ctx.db.query("billingInvoices");
    const result = await base.order("desc").paginate(args.paginationOpts);
    const orgs = new Map<string, Doc<"organizations"> | null>();
    const subs = new Map<string, Doc<"orgSubscriptions"> | null>();
    const page = [];
    for (const inv of result.page) {
      if (!orgs.has(inv.organizationId)) {
        orgs.set(inv.organizationId, await ctx.db.get(inv.organizationId));
        subs.set(
          inv.organizationId,
          await ctx.db
            .query("orgSubscriptions")
            .withIndex("by_organization", (q) => q.eq("organizationId", inv.organizationId))
            .first(),
        );
      }
      const org = orgs.get(inv.organizationId) ?? null;
      const sub = subs.get(inv.organizationId) ?? null;
      const extras = currentPlanAddons(org?.billing);
      page.push({
        ...invoiceRow(inv),
        organizationId: inv.organizationId,
        organizationName: org?.name ?? null,
        createdAt: inv.createdAt,
        orgStatus: org ? (org.billing?.status ?? ("legacy" as const)) : null,
        plan: org?.billing?.plan ?? null,
        billingCycle: sub?.billingCycle ?? null,
        subscriptionMethod: sub?.paymentMethod ?? ("invoice" as const),
        chargeCents: sub?.chargeCents ?? null,
        discountPct: sub?.discount?.pct ?? null,
        addons: { ...extras, units: org?.billing?.units ?? 1 },
      });
    }
    return { ...result, page };
  },
});

/** Eventos de webhook do Asaas que falharam, mais novos primeiro (até 50). Sem corpo do evento. */
export const listWebhookFailures = query({
  args: { limit: v.optional(v.number()) },
  returns: v.array(
    v.object({
      _id: v.id("billingWebhookEvents"),
      event: v.string(),
      receivedAt: v.number(),
      attempts: v.number(),
      error: v.union(v.null(), v.string()),
      organizationId: v.union(v.null(), v.id("organizations")),
      organizationName: v.union(v.null(), v.string()),
    }),
  ),
  handler: async (ctx, args) => {
    await requirePlatformAdmin(ctx);
    const limit = Number.isFinite(args.limit) ? Math.min(50, Math.max(1, Math.floor(args.limit as number))) : 20;
    const rows = await ctx.db
      .query("billingWebhookEvents")
      .withIndex("by_status_and_received_at", (q) => q.eq("status", "failed"))
      .order("desc")
      .take(limit);
    const out = [];
    for (const r of rows) {
      const org = r.organizationId ? await ctx.db.get(r.organizationId) : null;
      out.push({
        _id: r._id,
        event: r.event,
        receivedAt: r.receivedAt,
        attempts: r.attempts,
        error: scrubText(r.error, 300),
        organizationId: r.organizationId ?? null,
        organizationName: org?.name ?? null,
      });
    }
    return out;
  },
});

// ── Online agora ────────────────────────────────────────────────────────────────

/**
 * Quem deu sinal desde `since` (o cliente manda arredondado ao minuto; a query não lê o relógio).
 * `since` não pode recuar mais de 24 h em relação ao sinal mais recente gravado. Até 100 linhas,
 * mais recentes primeiro. Separada de `overview` para os heartbeats não reexecutarem o painel.
 */
export const onlineNow = query({
  args: { since: v.number() },
  returns: v.array(
    v.object({
      userId: v.id("users"),
      name: v.union(v.null(), v.string()),
      email: v.union(v.null(), v.string()),
      organizationId: v.union(v.null(), v.id("organizations")),
      organizationName: v.union(v.null(), v.string()),
      area: v.string(),
      lastSeenAt: v.number(),
    }),
  ),
  handler: async (ctx, args) => {
    await requirePlatformAdmin(ctx);
    if (!Number.isFinite(args.since) || args.since <= 0) throw new ConvexError("Intervalo inválido.");
    const newest = await ctx.db.query("userPresence").withIndex("by_last_seen").order("desc").first();
    if (!newest) return [];
    if (args.since < newest.lastSeenAt - ONLINE_MAX_WINDOW_MS) throw new ConvexError("Intervalo maior que 24 horas.");
    const rows = await ctx.db
      .query("userPresence")
      .withIndex("by_last_seen", (q) => q.gte("lastSeenAt", args.since))
      .order("desc")
      .take(ONLINE_MAX_ROWS);
    const orgNames = new Map<string, string | null>();
    const out = [];
    for (const r of rows) {
      const user = await ctx.db.get(r.userId);
      let organizationName: string | null = null;
      if (r.organizationId) {
        if (!orgNames.has(r.organizationId)) orgNames.set(r.organizationId, (await ctx.db.get(r.organizationId))?.name ?? null);
        organizationName = orgNames.get(r.organizationId) ?? null;
      }
      out.push({
        userId: r.userId,
        name: user?.name ?? null,
        email: user?.email ?? null,
        organizationId: r.organizationId ?? null,
        organizationName,
        area: r.area,
        lastSeenAt: r.lastSeenAt,
      });
    }
    return out;
  },
});


// ── Testes, funil e KPIs ────────────────────────────────────────────────────────

async function orgActivity(ctx: QueryCtx, organizationId: Id<"organizations">) {
  return await ctx.db
    .query("platformOrgActivity")
    .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
    .first();
}

/** Razão segura (nunca NaN/Infinity): `null` quando o denominador é 0. */
function ratio(num: number, den: number): number | null {
  return den > 0 && Number.isFinite(num / den) ? num / den : null;
}

const funnelStepValidator = v.object({
  key: v.union(v.literal("signups"), v.literal("orgsCreated"), v.literal("orgsActivated"), v.literal("firstPayments")),
  count: v.number(),
  /** Passo / passo anterior (`null` no 1º passo ou com denominador 0). Pode passar de 1 (período, não coorte). */
  rateFromPrevious: v.union(v.null(), v.number()),
  /** Passo / cadastros. */
  rateFromSignups: v.union(v.null(), v.number()),
});

const nullableRate = v.union(v.null(), v.number());

/**
 * KPIs derivados do período (`days`, 7–120, terminando no dia de `now`) e da fotografia mais recente.
 * Lê só `platformDailyStats` por faixa de `day` (nenhuma tabela grande). Razões são de PERÍODO (eventos
 * do período sobre eventos do período), não de coorte. `now` vem do cliente arredondado ao minuto.
 */
export const kpis = query({
  args: { now: v.number(), days: v.number() },
  returns: v.object({
    from: v.string(),
    to: v.string(),
    days: v.number(),
    totals: v.object({
      signups: v.number(),
      orgsCreated: v.number(),
      trialsStarted: v.number(),
      channelsConnected: v.number(),
      orgsActivated: v.number(),
      firstPayments: v.number(),
      subscriptionsActivated: v.number(),
      subscriptionsCanceled: v.number(),
      paymentsCents: v.number(),
      refundsCents: v.number(),
    }),
    funnel: v.array(funnelStepValidator),
    rates: v.object({
      /** orgsActivated / orgsCreated no período. */
      activation: nullableRate,
      /** firstPayments / trialsStarted no período (aprox. teste -> pago; 0 teste = `null`). */
      trialToPaid: nullableRate,
      /** firstPayments / orgsActivated no período. */
      activatedToPaid: nullableRate,
      /** subscriptionsCanceled / payingOrgs da fotografia. */
      churn: nullableRate,
    }),
    snapshot: v.union(
      v.null(),
      v.object({
        day: v.string(),
        totalOrgs: v.number(),
        payingOrgs: v.number(),
        mrrCents: v.number(),
        /** MRR / pagantes (centavos). */
        arpaCents: nullableRate,
        /** activatedOrgs / totalOrgs. */
        activatedShare: nullableRate,
        /** activeOrgs7d / totalOrgs e activeOrgs30d / totalOrgs. */
        activeShare7d: nullableRate,
        activeShare30d: nullableRate,
        /** Média de `activeOrgs` dos dias medidos nos últimos 7 / `activeOrgs30d` (0 a 1; `null` sem medição). */
        orgStickiness: nullableRate,
        /** payingAnnual / payingOrgs e payingCard / payingOrgs. */
        annualShare: nullableRate,
        cardShare: nullableRate,
        /** aiAttendancesMonth / orgs ativadas (uso médio de IA por org ativada, mês corrente). */
        aiPerActivatedOrg: nullableRate,
        /** trialsExpiring7d / trialsActive (pressão de conversão). */
        trialsExpiringShare: nullableRate,
        trialsActive: v.number(),
        trialsExpiring7d: v.number(),
        connectedChannels: v.number(),
        activatedOrgs: v.number(),
        activeOrgs7d: v.number(),
        activeOrgs30d: v.number(),
        aiAttendancesMonth: v.number(),
        trialExtendedOrgs: v.number(),
        /** Canais conectados por org ativada. */
        channelsPerActivatedOrg: nullableRate,
      }),
    ),
  }),
  handler: async (ctx, args) => {
    await requirePlatformAdmin(ctx);
    if (!Number.isFinite(args.now) || args.now <= 0) throw new ConvexError("Data inválida.");
    const n = Number.isFinite(args.days) ? Math.min(OVERVIEW_DAYS_MAX, Math.max(OVERVIEW_DAYS_MIN, Math.floor(args.days))) : 30;
    const to = spDayKey(args.now);
    const from = spDayKey(args.now - (n - 1) * DAY_MS);
    const docs = await ctx.db
      .query("platformDailyStats")
      .withIndex("by_day", (q) => q.gte("day", from).lte("day", to))
      .take(OVERVIEW_DAYS_MAX + 1);
    const sum = (f: (d: Doc<"platformDailyStats">) => number | undefined) => docs.reduce((a, d) => a + (f(d) ?? 0), 0);
    const totals = {
      signups: sum((d) => d.signups),
      orgsCreated: sum((d) => d.orgsCreated),
      trialsStarted: sum((d) => d.trialsStarted),
      channelsConnected: sum((d) => d.channelsConnected),
      orgsActivated: sum((d) => d.orgsActivated),
      firstPayments: sum((d) => d.firstPayments),
      subscriptionsActivated: sum((d) => d.subscriptionsActivated),
      subscriptionsCanceled: sum((d) => d.subscriptionsCanceled),
      paymentsCents: sum((d) => d.paymentsCents),
      refundsCents: sum((d) => d.refundsCents),
    };
    const steps: Array<{ key: "signups" | "orgsCreated" | "orgsActivated" | "firstPayments"; count: number }> = [
      { key: "signups", count: totals.signups },
      { key: "orgsCreated", count: totals.orgsCreated },
      { key: "orgsActivated", count: totals.orgsActivated },
      { key: "firstPayments", count: totals.firstPayments },
    ];
    const funnel = steps.map((st, i) => ({
      key: st.key,
      count: st.count,
      rateFromPrevious: i === 0 ? null : ratio(st.count, steps[i - 1].count),
      rateFromSignups: i === 0 ? null : ratio(st.count, totals.signups),
    }));

    // Fotografia mais recente (a de hoje sai às 06:20 UTC; vale a anterior até lá).
    const recent = await ctx.db.query("platformDailyStats").withIndex("by_day").order("desc").take(OVERVIEW_DAYS_MIN);
    const latest = recent.find((d) => d.snapshot !== undefined) ?? null;
    const snap = latest?.snapshot;
    let snapshot = null;
    if (latest && snap) {
      const last7 = docs.filter((d) => d.day >= spDayKey(args.now - 6 * DAY_MS) && d.activeOrgs !== undefined);
      const avgActive = last7.length > 0 ? last7.reduce((a, d) => a + (d.activeOrgs ?? 0), 0) / last7.length : null;
      const activeOrgs30d = snap.activeOrgs30d ?? 0;
      const activated = snap.activatedOrgs ?? 0;
      snapshot = {
        day: latest.day,
        totalOrgs: snap.totalOrgs,
        payingOrgs: snap.payingOrgs,
        mrrCents: snap.mrrCents,
        arpaCents: ratio(snap.mrrCents, snap.payingOrgs),
        activatedShare: ratio(activated, snap.totalOrgs),
        activeShare7d: ratio(snap.activeOrgs7d ?? 0, snap.totalOrgs),
        activeShare30d: ratio(activeOrgs30d, snap.totalOrgs),
        orgStickiness: avgActive === null ? null : ratio(avgActive, activeOrgs30d),
        annualShare: ratio(snap.payingAnnual ?? 0, snap.payingOrgs),
        cardShare: ratio(snap.payingCard ?? 0, snap.payingOrgs),
        aiPerActivatedOrg: ratio(snap.aiAttendancesMonth ?? 0, activated),
        trialsExpiringShare: ratio(snap.trialsExpiring7d ?? 0, snap.trialsActive ?? 0),
        trialsActive: snap.trialsActive ?? 0,
        trialsExpiring7d: snap.trialsExpiring7d ?? 0,
        connectedChannels: snap.connectedChannels ?? 0,
        activatedOrgs: activated,
        activeOrgs7d: snap.activeOrgs7d ?? 0,
        activeOrgs30d,
        aiAttendancesMonth: snap.aiAttendancesMonth ?? 0,
        trialExtendedOrgs: snap.trialExtendedOrgs ?? 0,
        channelsPerActivatedOrg: ratio(snap.connectedChannels ?? 0, activated),
      };
    }
    return {
      from,
      to,
      days: n,
      totals,
      funnel,
      rates: {
        activation: ratio(totals.orgsActivated, totals.orgsCreated),
        trialToPaid: ratio(totals.firstPayments, totals.trialsStarted),
        activatedToPaid: ratio(totals.firstPayments, totals.orgsActivated),
        churn: snap ? ratio(totals.subscriptionsCanceled, snap.payingOrgs) : null,
      },
      snapshot,
    };
  },
});

const trialBucketValidator = v.union(
  v.literal("active"),
  v.literal("expiring"),
  v.literal("expired"),
  v.literal("past_due"),
  v.literal("canceled"),
);
/** "Acabando": o fim efetivo cai nesta janela (ou já passou e o cron ainda não moveu a org). */
export const TRIAL_EXPIRING_DAYS = 7;
const CHANNEL_COUNT_CAP = 20;

const trialRowValidator = v.object({
  _id: v.id("organizations"),
  name: v.string(),
  status: billingStatusValidator,
  plan: v.union(v.null(), planValidator),
  createdAt: v.number(),
  createdDay: v.string(),
  /** Fim efetivo do teste (`trialEndOf`, ms); `null` se a org nunca teve teste. */
  trialEnd: v.union(v.null(), v.number()),
  /** Dias restantes arredondados para cima, calculado de `now` (≤ 0 = vencido); `null` sem teste. */
  daysLeft: v.union(v.null(), v.number()),
  everPaid: v.boolean(),
  activated: v.boolean(),
  activatedAt: v.union(v.null(), v.number()),
  connectedChannels: v.number(),
  memberCount: v.number(),
  memberCountCapped: v.boolean(),
  lastActiveDay: v.union(v.null(), v.string()),
  extensionCount: v.number(),
  extensionDays: v.number(),
  extensionRemainingDays: v.number(),
  /** O botão "prorrogar" pode aparecer (a mutation revalida e escolhe o prazo). */
  canExtend: v.boolean(),
  quiet: v.boolean(),
  owner: v.union(v.null(), v.object({ name: v.string(), email: v.union(v.null(), v.string()) })),
});

/**
 * Orgs por situação do teste/assinatura. `bucket`: `active` (em teste, fim mais próximo primeiro),
 * `expiring` (fim em até 7 dias ou já passou sem o cron mover), `expired` (modo leitura após o teste;
 * `everPaid` distingue quem nunca pagou), `past_due` (pagamento atrasado) e `canceled` (cancelou).
 * "Não renovou" = `past_due` + `canceled`. Páginas por índice, sem filtro em memória.
 * `now` do cliente (arredondado ao minuto).
 */
export const listTrials = query({
  args: { now: v.number(), bucket: trialBucketValidator, paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(trialRowValidator),
  handler: async (ctx, args) => {
    await requirePlatformAdmin(ctx);
    assertPageSize(args.paginationOpts);
    if (!Number.isFinite(args.now) || args.now <= 0) throw new ConvexError("Data inválida.");
    const now = args.now;
    let q;
    switch (args.bucket) {
      case "active":
        q = ctx.db.query("organizations").withIndex("by_billing_status_and_trial_end", (r) => r.eq("billing.status", "trial")).order("asc");
        break;
      case "expiring":
        q = ctx.db
          .query("organizations")
          .withIndex("by_billing_status_and_trial_end", (r) =>
            r.eq("billing.status", "trial").lte("billing.trialEndsAt", now + TRIAL_EXPIRING_DAYS * DAY_MS),
          )
          .order("asc");
        break;
      case "expired":
        q = ctx.db.query("organizations").withIndex("by_billing_status_and_trial_end", (r) => r.eq("billing.status", "read_only")).order("desc");
        break;
      case "past_due":
        q = ctx.db.query("organizations").withIndex("by_billing_status", (r) => r.eq("billing.status", "past_due")).order("desc");
        break;
      default:
        q = ctx.db.query("organizations").withIndex("by_billing_status", (r) => r.eq("billing.status", "canceled")).order("desc");
    }
    const result = await q.paginate(args.paginationOpts);
    const page = [];
    for (const org of result.page) {
      const b = org.billing;
      const members = await ctx.db
        .query("teamMembers")
        .withIndex("by_organization_and_type", (r) => r.eq("organizationId", org._id).eq("type", "human"))
        .take(MEMBER_COUNT_CAP + 1);
      const channels = await ctx.db
        .query("channelConfigs")
        .withIndex("by_organization", (r) => r.eq("organizationId", org._id))
        .take(CHANNEL_COUNT_CAP);
      // Quem está em teste não pagou (virar pagante troca o status): só os demais precisam da leitura.
      const everPaid = args.bucket === "active" || args.bucket === "expiring" ? false : await everPaidOf(ctx, org._id);
      const { end, daysLeft } = trialDaysLeft(b, now);
      const ext = trialExtensionSummary(b, { now, everPaid });
      page.push({
        _id: org._id,
        name: org.name,
        status: b?.status ?? ("legacy" as const),
        plan: b?.plan ?? null,
        createdAt: org.createdAt,
        createdDay: spDayKey(org.createdAt),
        trialEnd: end,
        daysLeft,
        everPaid,
        activated: org.activatedAt !== undefined,
        activatedAt: org.activatedAt ?? null,
        connectedChannels: channels.filter(isChannelConnectedNow).length,
        memberCount: Math.min(members.filter((m) => !isMembershipRevoked(m)).length, MEMBER_COUNT_CAP),
        memberCountCapped: members.length > MEMBER_COUNT_CAP,
        lastActiveDay: (await orgActivity(ctx, org._id))?.lastActiveDay ?? null,
        extensionCount: ext.extensionCount,
        extensionDays: ext.extensionDays,
        extensionRemainingDays: ext.extensionRemainingDays,
        canExtend: ext.canExtend,
        quiet: b?.quiet === true,
        owner: await ownerOf(ctx, org),
      });
    }
    return { ...result, page };
  },
});

// ── Prorrogar teste (única escrita deste módulo) ─────────────────────────────────

/** Mensagem curta, sem e-mail/telefone (o texto vai para `platformAdminAudit`, nunca para a org). */
function cleanReason(raw: string): string {
  return (scrubText(raw.replace(/\s+/g, " ").trim(), TRIAL_EXTENSION_REASON_MAX) ?? "").trim();
}

/**
 * Prorroga o teste de uma org por 3, 7, 14 ou 30 dias (teto de 60 no total por org). Só `trial`
 * (rodando ou vencido) e `read_only` de quem nunca pagou (o cron põe o teste vencido em leitura; a
 * prorrogação o reabre como `trial`). Recusa legacy, sem billing, VIP (`quiet`), assinante e cancelada.
 * Grava só por `applySubscriptionChange` (`source:"ops"`), com motivo FIXO (os admins da org leem o
 * Histórico: a justificativa livre fica só em `platformAdminAudit`). Sem e-mail, sem webhook.
 */
export const extendTrial = mutation({
  args: {
    organizationId: v.id("organizations"),
    days: v.number(),
    reason: v.string(),
    /**
     * Anti duplo clique: o `extensionCount` que a tela mostrava. Se informado e diferente do atual, a
     * mutation recusa (a org já recebeu outra prorrogação). Sem ele, cada chamada prorroga de novo.
     */
    expectedCount: v.optional(v.number()),
  },
  returns: v.object({
    organizationId: v.id("organizations"),
    previousEnd: v.union(v.null(), v.number()),
    newEnd: v.number(),
    reopened: v.boolean(),
    extensionCount: v.number(),
    extensionDays: v.number(),
    extensionRemainingDays: v.number(),
  }),
  handler: async (ctx, args) => {
    const admin = await requirePlatformAdmin(ctx);
    const reason = cleanReason(args.reason);
    if (reason.length < 3) throw new ConvexError("Informe o motivo da prorrogação (mínimo 3 caracteres).");
    const org = await ctx.db.get(args.organizationId);
    if (!org) throw new ConvexError("Organização não encontrada.");
    const b = org.billing;
    if (args.expectedCount !== undefined && args.expectedCount !== (b?.trialExtensions?.count ?? 0)) {
      throw new ConvexError("Esta empresa já recebeu outra prorrogação. Atualize a tela e confira antes de estender de novo.");
    }
    const everPaid = b?.status === "read_only" ? await everPaidOf(ctx, org._id, 200) : false;
    const now = Date.now();
    const verdict = evaluateTrialExtension(b, { days: args.days, now, everPaid });
    if (!verdict.ok) throw new ConvexError(verdict.message);
    const { updatedAt: _u, ...current } = b!;
    void _u;
    await applySubscriptionChange(ctx, {
      organizationId: org._id,
      patch: {
        billing: {
          ...current,
          status: "trial",
          trialEndsAt: verdict.newEnd,
          trialNotices: noticesAfterExtension(verdict.newEnd, now),
          trialExtensions: { count: verdict.count, totalDays: verdict.totalDays, lastAt: now },
        },
      },
      source: "ops",
      reason: "Teste prorrogado pela equipe da plataforma",
      severity: "high",
    });
    await logPlatformAdminAction(ctx, {
      actorUserId: admin._id,
      action: "trial.extend",
      targetType: "organization",
      targetId: org._id,
      summary: `Teste prorrogado em ${args.days} dias (total ${verdict.totalDays}); fim ${spDayKey(verdict.newEnd)}${verdict.reopen ? "; reaberto do modo leitura (abre período novo: nova franquia de IA do teste)" : ""}. Motivo: ${reason}`,
      at: now,
    });
    return {
      organizationId: org._id,
      previousEnd: verdict.previousEnd,
      newEnd: verdict.newEnd,
      reopened: verdict.reopen,
      extensionCount: verdict.count,
      extensionDays: verdict.totalDays,
      extensionRemainingDays: Math.max(0, TRIAL_EXTENSION_MAX_TOTAL_DAYS - verdict.totalDays),
    };
  },
});
