// Painel /admin da PLATAFORMA (acima das organizações). Toda função pública daqui chama
// `requirePlatformAdmin` antes de ler qualquer coisa (guard de build: platformAdminPort.test.ts;
// única exceção: `me`). Só leitura na v1. Devolve nome/e-mail de usuários e membros (PII de
// administração); nunca documento/CPF/CNPJ, telefone, endereço, cartão, conteúdo de mensagem
// nem nada de leads/contatos/conversas das orgs. Decisões: docs/architecture/platform-admin.md.
import { ConvexError, v } from "convex/values";
import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { query, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { getAuthUserId } from "@convex-dev/auth/server";
import { isPlatformAdminUser, needsPlatformAdminEmailVerification, requirePlatformAdmin } from "./lib/platformAdmin";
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
});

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
      days: docs
        .map((d) => ({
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
        }))
        .reverse(),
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
  trialEndsAt: v.union(v.null(), v.number()),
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
          trialEndsAt: org.billing?.status === "trial" ? (org.billing.trialEndsAt ?? null) : null,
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
  args: { organizationId: v.id("organizations") },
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
      }),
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
      },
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
    const names = new Map<string, string | null>();
    const page = [];
    for (const inv of result.page) {
      if (!names.has(inv.organizationId)) names.set(inv.organizationId, (await ctx.db.get(inv.organizationId))?.name ?? null);
      page.push({ ...invoiceRow(inv), organizationId: inv.organizationId, organizationName: names.get(inv.organizationId) ?? null, createdAt: inv.createdAt });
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
