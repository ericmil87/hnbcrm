// Rollups da plataforma (painel /admin): fotografia diária (medidores) e recontagem de
// cadastros. Tudo interno; o painel só lê `platformDailyStats` (`platformAdmin.overview`).
// Decisões e definição do MRR: docs/architecture/platform-admin.md e `lib/platformStats.ts`.
import { v } from "convex/values";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { cronsDisabled } from "./lib/cronGuard";
import {
  applyPlatformStat,
  DAY_MS,
  getOrCreateDayDoc,
  monthlyRecurringCents,
  previousSpDay,
  spDayKey,
  spDayStart,
  statusBucket,
} from "./lib/platformStats";
import { orgsByStatusValidator } from "./schemaPlatform";
import { trialEndOf } from "./lib/entitlements";
import { isChannelConnectedNow } from "./lib/platformActivation";
import { monthKeyUtc } from "./lib/aiSpend";

/** Teto de cadastros lidos por dia na recontagem (acima disso o dia fica no teto e loga). */
export const SIGNUP_SCAN_MAX = 5000;
const ORG_PAGE = 150;
const USER_PAGE = 2000;

/** Validador das métricas da porta (mesma lista de `PLATFORM_METRICS`, teste de paridade). */
export const platformMetricValidator = v.union(
  v.literal("signups"),
  v.literal("orgsCreated"),
  v.literal("trialsStarted"),
  v.literal("subscriptionsActivated"),
  v.literal("subscriptionsCanceled"),
  v.literal("paymentsCount"),
  v.literal("paymentsCents"),
  v.literal("refundsCents"),
  v.literal("ticketsOpened"),
  v.literal("channelsConnected"),
  v.literal("orgsActivated"),
  v.literal("firstPayments"),
  v.literal("activeUsers"),
  v.literal("activeOrgs"),
);

/**
 * Escrita agendada pela porta `bumpPlatformStat` (transação própria: um conflito no doc quente do
 * dia é repetido aqui, nunca na mutation de cobrança/cadastro que originou o evento).
 */
export const internalBump = internalMutation({
  args: { metric: platformMetricValidator, amount: v.number(), at: v.number() },
  returns: v.boolean(),
  handler: async (ctx, args) => await applyPlatformStat(ctx, args.metric, args.amount, args.at),
});

/** Cadastros (linhas de `users`) criados no dia de SP `day`, pelo índice de criação. */
export async function countSignupsOfDay(ctx: MutationCtx, day: string): Promise<number> {
  const start = spDayStart(day);
  if (start === null) return 0;
  const rows = await ctx.db
    .query("users")
    .withIndex("by_creation_time", (q) => q.gte("_creationTime", start).lt("_creationTime", start + DAY_MS))
    .take(SIGNUP_SCAN_MAX);
  if (rows.length === SIGNUP_SCAN_MAX) console.warn(`[platformStats] cadastros do dia ${day} no teto de ${SIGNUP_SCAN_MAX}`);
  return rows.length;
}

/** Recalcula e GRAVA `signups` do dia (idempotente: conta e substitui). */
export async function refreshSignupsOfDay(ctx: MutationCtx, day: string, now: number): Promise<number> {
  const count = await countSignupsOfDay(ctx, day);
  const doc = await getOrCreateDayDoc(ctx, day, now);
  if (doc.signups !== count) await ctx.db.patch(doc._id, { signups: count, updatedAt: now });
  return count;
}

/**
 * Orgs (não demo) cujo 1º atendimento da IA de sempre caiu no dia (SP), pelo índice
 * `organizations.by_first_ai_attendance_at`. Recontado (nunca incrementado no caminho quente do
 * atendimento): idempotente e sem agendar nada na transação de cobrança.
 */
export async function countFirstAiAttendanceOfDay(ctx: MutationCtx, day: string): Promise<number> {
  const start = spDayStart(day);
  if (start === null) return 0;
  const rows = await ctx.db
    .query("organizations")
    .withIndex("by_first_ai_attendance_at", (q) => q.gte("firstAiAttendanceAt", start).lt("firstAiAttendanceAt", start + DAY_MS))
    .take(SIGNUP_SCAN_MAX);
  return rows.filter((o) => o.settings?.demoMode !== true).length;
}

/** Recalcula e GRAVA `orgsFirstAiAttendance` do dia (idempotente: conta e substitui). */
export async function refreshFirstAiAttendanceOfDay(ctx: MutationCtx, day: string, now: number): Promise<number> {
  const count = await countFirstAiAttendanceOfDay(ctx, day);
  const doc = await getOrCreateDayDoc(ctx, day, now);
  if ((doc.orgsFirstAiAttendance ?? 0) !== count) await ctx.db.patch(doc._id, { orgsFirstAiAttendance: count, updatedAt: now });
  return count;
}

/**
 * Cron (30 min): `signups` de hoje e de ontem (SP) recontados de `users._creationTime`. Não há
 * gancho seguro na criação do usuário: o cadastro por senha nasce dentro do Convex Auth (o único
 * gancho, `afterUserCreatedOrUpdated`, foi removido de propósito em `convex/auth.ts`) e o convite
 * cria a conta em `authHelpers`. Recontar cobre os dois caminhos e nunca conta em dobro.
 */
export const internalRefreshTodayCounters = internalMutation({
  args: {},
  returns: v.object({ today: v.number(), yesterday: v.number() }),
  handler: async (ctx) => {
    if (cronsDisabled()) return { today: 0, yesterday: 0 };
    const now = Date.now();
    const day = spDayKey(now);
    const today = await refreshSignupsOfDay(ctx, day, now);
    const yesterday = await refreshSignupsOfDay(ctx, previousSpDay(day), now);
    // 1º atendimento da IA: mesma recontagem (hoje e ontem), a partir do carimbo da org.
    await refreshFirstAiAttendanceOfDay(ctx, day, now);
    await refreshFirstAiAttendanceOfDay(ctx, previousSpDay(day), now);
    return { today, yesterday };
  },
});

const accValidator = v.object({
  totalOrgs: v.number(),
  payingOrgs: v.number(),
  mrrCents: v.number(),
  orgsByStatus: orgsByStatusValidator,
  totalUsers: v.number(),
  // Aditivos (opcionais: um acc de uma rodada em voo antes do deploy não os traz).
  trialsActive: v.optional(v.number()),
  trialsExpiring7d: v.optional(v.number()),
  connectedChannels: v.optional(v.number()),
  activatedOrgs: v.optional(v.number()),
  aiAttendancesMonth: v.optional(v.number()),
  trialExtendedOrgs: v.optional(v.number()),
  payingAnnual: v.optional(v.number()),
  payingCard: v.optional(v.number()),
  activeOrgs7d: v.optional(v.number()),
  activeOrgs30d: v.optional(v.number()),
});
type SnapshotAcc = typeof accValidator.type;

const emptyAcc = (): SnapshotAcc => ({
  totalOrgs: 0,
  payingOrgs: 0,
  mrrCents: 0,
  orgsByStatus: { trial: 0, active: 0, past_due: 0, read_only: 0, canceled: 0, legacy: 0 },
  totalUsers: 0,
  trialsActive: 0,
  trialsExpiring7d: 0,
  connectedChannels: 0,
  activatedOrgs: 0,
  aiAttendancesMonth: 0,
  trialExtendedOrgs: 0,
  payingAnnual: 0,
  payingCard: 0,
  activeOrgs7d: 0,
  activeOrgs30d: 0,
});

const CHANNELS_PER_ORG_CAP = 20;
const ACTIVITY_PAGE = 2000;

/**
 * Fotografia do dia (medidores): pagina `organizations` (+ a assinatura de cada uma, por índice)
 * e depois `users`, em lotes, se reagendando com o cursor; ao fim grava `snapshot` no doc do dia
 * (o dia é fixado na 1ª página). Cron diário + manual (`npx convex run
 * platformStats:internalRefreshPlatformSnapshot '{}'`). Sem PII na saída.
 */
export const internalRefreshPlatformSnapshot = internalMutation({
  args: {
    day: v.optional(v.string()),
    phase: v.optional(v.union(v.literal("orgs"), v.literal("users"), v.literal("activity"))),
    cursor: v.optional(v.union(v.string(), v.null())),
    acc: v.optional(accValidator),
    fromCron: v.optional(v.boolean()),
  },
  returns: v.object({
    day: v.string(),
    phase: v.union(v.literal("orgs"), v.literal("users"), v.literal("activity"), v.literal("done")),
    acc: accValidator,
  }),
  handler: async (ctx, args) => {
    const now = Date.now();
    const day = args.day && spDayStart(args.day) !== null ? args.day : spDayKey(now);
    if (args.fromCron && cronsDisabled()) return { day, phase: "done" as const, acc: emptyAcc() };
    const phase = args.phase ?? "orgs";
    const acc: SnapshotAcc = args.acc ?? emptyAcc();
    const cursor = args.cursor ?? null;

    if (phase === "orgs") {
      const page = await ctx.db.query("organizations").paginate({ cursor, numItems: ORG_PAGE });
      const month = monthKeyUtc(now);
      for (const org of page.page) {
        acc.totalOrgs++;
        acc.orgsByStatus[statusBucket(org)]++;
        if (org.activatedAt !== undefined && org.settings?.demoMode !== true) acc.activatedOrgs = (acc.activatedOrgs ?? 0) + 1;
        if (org.billing?.trialExtensions) acc.trialExtendedOrgs = (acc.trialExtendedOrgs ?? 0) + 1;
        if (org.billing?.status === "trial") {
          acc.trialsActive = (acc.trialsActive ?? 0) + 1;
          const end = trialEndOf(org.billing);
          if (end !== undefined && end <= now + 7 * DAY_MS) acc.trialsExpiring7d = (acc.trialsExpiring7d ?? 0) + 1;
        }
        if (org.settings?.demoMode !== true) {
          const channels = await ctx.db
            .query("channelConfigs")
            .withIndex("by_organization", (q) => q.eq("organizationId", org._id))
            .take(CHANNELS_PER_ORG_CAP);
          acc.connectedChannels = (acc.connectedChannels ?? 0) + channels.filter(isChannelConnectedNow).length;
        }
        const usage = await ctx.db
          .query("orgUsageMonthly")
          .withIndex("by_organization_and_month", (q) => q.eq("organizationId", org._id).eq("month", month))
          .unique();
        // Total do cliente = `orgUsageMonthly.aiAttendances` + `aiUsageMonthly.conversations` (o 2º está congelado).
        const aiMonth = await ctx.db
          .query("aiUsageMonthly")
          .withIndex("by_organization_and_month", (q) => q.eq("organizationId", org._id).eq("month", month))
          .first();
        acc.aiAttendancesMonth = (acc.aiAttendancesMonth ?? 0) + (usage?.aiAttendances ?? 0) + (aiMonth?.conversations ?? 0);
        if (!org.billing || (org.billing.status !== "active" && org.billing.status !== "past_due")) continue;
        const sub = await ctx.db
          .query("orgSubscriptions")
          .withIndex("by_organization", (q) => q.eq("organizationId", org._id))
          .first();
        const mrr = monthlyRecurringCents(org, sub, now);
        if (mrr > 0) {
          acc.payingOrgs++;
          acc.mrrCents += mrr;
          if (sub?.billingCycle === "yearly") acc.payingAnnual = (acc.payingAnnual ?? 0) + 1;
          if (sub?.paymentMethod === "card") acc.payingCard = (acc.payingCard ?? 0) + 1;
        }
      }
      const next = page.isDone
        ? { day, phase: "users" as const, cursor: null, acc }
        : { day, phase: "orgs" as const, cursor: page.continueCursor, acc };
      await ctx.scheduler.runAfter(0, internal.platformStats.internalRefreshPlatformSnapshot, next);
      return { day, phase: next.phase, acc };
    }

    if (phase === "users") {
      const page = await ctx.db.query("users").paginate({ cursor, numItems: USER_PAGE });
      acc.totalUsers += page.page.length;
      const next = page.isDone
        ? { day, phase: "activity" as const, cursor: null, acc }
        : { day, phase: "users" as const, cursor: page.continueCursor, acc };
      await ctx.scheduler.runAfter(0, internal.platformStats.internalRefreshPlatformSnapshot, next);
      return { day, phase: next.phase, acc };
    }

    // activity: orgs com usuário visto nos últimos 7/30 dias (hoje incluído), por faixa de índice.
    const since30 = spDayKey(spDayStart(day)! - 29 * DAY_MS);
    const since7 = spDayKey(spDayStart(day)! - 6 * DAY_MS);
    const page = await ctx.db
      .query("platformOrgActivity")
      .withIndex("by_last_active_day", (q) => q.gte("lastActiveDay", since30).lte("lastActiveDay", day))
      .paginate({ cursor, numItems: ACTIVITY_PAGE });
    for (const row of page.page) {
      acc.activeOrgs30d = (acc.activeOrgs30d ?? 0) + 1;
      if (row.lastActiveDay >= since7) acc.activeOrgs7d = (acc.activeOrgs7d ?? 0) + 1;
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.platformStats.internalRefreshPlatformSnapshot, {
        day,
        phase: "activity",
        cursor: page.continueCursor,
        acc,
      });
      return { day, phase: "activity" as const, acc };
    }

    const doc = await getOrCreateDayDoc(ctx, day, now);
    await ctx.db.patch(doc._id, {
      snapshot: {
        at: now,
        totalUsers: acc.totalUsers,
        totalOrgs: acc.totalOrgs,
        orgsByStatus: acc.orgsByStatus,
        payingOrgs: acc.payingOrgs,
        mrrCents: acc.mrrCents,
        trialsActive: acc.trialsActive ?? 0,
        trialsExpiring7d: acc.trialsExpiring7d ?? 0,
        connectedChannels: acc.connectedChannels ?? 0,
        activatedOrgs: acc.activatedOrgs ?? 0,
        activeOrgs7d: acc.activeOrgs7d ?? 0,
        activeOrgs30d: acc.activeOrgs30d ?? 0,
        aiAttendancesMonth: acc.aiAttendancesMonth ?? 0,
        trialExtendedOrgs: acc.trialExtendedOrgs ?? 0,
        payingAnnual: acc.payingAnnual ?? 0,
        payingCard: acc.payingCard ?? 0,
      },
      updatedAt: now,
    });
    await refreshSignupsOfDay(ctx, day, now);
    return { day, phase: "done" as const, acc };
  },
});
