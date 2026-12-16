/// <reference types="vite/client" />
/**
 * Painel /admin, rodada de crescimento e engajamento: ganchos de canal conectado / org ativada /
 * 1º pagamento / usuários e orgs ativos, fotografia, backfill, `kpis`, `listTrials`, `listPayments`
 * enriquecido e `extendTrial` (porta do plano, auditoria, cron, teto).
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { PLATFORM_ADMIN_DENIED } from "./lib/platformAdmin";
import { upsertInvoiceFromPayment } from "./lib/billingInvoices";
import { channelConnectedAtOf, noteChannelConnected, isChannelConnectedNow, priorConnectionAt } from "./lib/platformActivation";
import { recordAttendance } from "./lib/attendanceLedger";
import {
  evaluateTrialExtension,
  isValidExtensionDays,
  noticesAfterExtension,
  remainingExtensionDays,
  TRIAL_EXTENSION_MAX_TOTAL_DAYS,
  TRIAL_NOTICE_THRESHOLDS,
  trialExtensionSummary,
} from "./lib/trialExtension";
import { TRIAL_NOTICE_DAYS } from "./billingCron";
import { assertMatchesReturns } from "./lib/assertMatchesValidator.test-helper";
import * as platformAdmin from "./platformAdmin";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const NOW = Date.UTC(2026, 11, 10, 15, 0, 0); // 12:00 em SP, 2026-12-10
const DAY = 86_400_000;
const ADMIN_EMAIL = "dono@exemplo.test";
let t: TestConvex<typeof schema>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubEnv("PLATFORM_ADMIN_EMAILS", ADMIN_EMAIL);
  t = convexTest(schema, modules);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const drain = () => t.finishAllScheduledFunctions(vi.runAllTimers);
const dayDoc = (day = "2026-12-10") =>
  t.run(async (ctx) => ctx.db.query("platformDailyStats").withIndex("by_day", (q) => q.eq("day", day)).first());
const as = (userId: Id<"users">) => t.withIdentity({ subject: `${userId}|s1` });
const page = { numItems: 20, cursor: null };

type Billing = Doc<"organizations">["billing"];
async function insertOrg(billing: Billing, opts: { name?: string; createdAt?: number; demoMode?: boolean } = {}) {
  return await t.run(async (ctx) =>
    ctx.db.insert("organizations", {
      name: opts.name ?? "Org",
      slug: `org-${Math.random().toString(36).slice(2, 8)}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", ...(opts.demoMode ? { demoMode: true } : {}) },
      ...(billing ? { billing } : {}),
      createdAt: opts.createdAt ?? NOW,
      updatedAt: NOW,
    }),
  );
}
async function insertAdmin() {
  return await t.run(async (ctx) => ctx.db.insert("users", { email: ADMIN_EMAIL, name: "Dono", emailVerificationTime: NOW - 1000 }));
}
async function insertBridge(orgId: Id<"organizations">, extra: Partial<Doc<"channelConfigs">> = {}) {
  return await t.run(async (ctx) =>
    ctx.db.insert("channelConfigs", {
      organizationId: orgId,
      channel: "whatsapp",
      provider: "bridge",
      displayName: "Zap",
      bridgeInstanceId: `inst-${Math.random().toString(36).slice(2, 8)}`,
      status: "active",
      createdAt: NOW - DAY,
      updatedAt: NOW - DAY,
      ...extra,
    }),
  );
}
const billingOf = (orgId: Id<"organizations">) => t.run(async (ctx) => (await ctx.db.get(orgId))?.billing);
const trialBilling = (endsInDays: number, extra: Partial<NonNullable<Billing>> = {}): Billing => ({
  status: "trial",
  plan: "profissional",
  trialEndsAt: NOW + endsInDays * DAY,
  updatedAt: NOW,
  ...extra,
});

describe("canal conectado e org ativada", () => {
  test("bridge: 1ª sessão conectada conta canal e org; oscilar e reconectar não contam de novo", async () => {
    const orgId = await insertOrg(undefined);
    const cfg = await insertBridge(orgId);
    const connect = (state: "connected" | "disconnected") =>
      t.mutation(internal.channelConfigs.internalRecordHealthCheck, {
        configId: cfg,
        ok: state === "connected",
        healthDetail: state,
        bridgeSessionState: state,
      });
    await connect("connected");
    await connect("disconnected");
    await connect("connected");
    await connect("connected");
    await drain();
    const doc = await dayDoc();
    expect(doc).toMatchObject({ channelsConnected: 1, orgsActivated: 1 });
    const stored = await t.run(async (ctx) => ({ c: await ctx.db.get(cfg), o: await ctx.db.get(orgId) }));
    expect(stored.c?.firstConnectedAt).toBe(NOW);
    expect(stored.c?.bridgeConnectedAt).toBe(NOW);
    expect(stored.o?.activatedAt).toBe(NOW);
  });

  test("2º canal da mesma org conta o canal, não a org; org demo não conta nada", async () => {
    const orgId = await insertOrg(undefined);
    const a = await insertBridge(orgId);
    const b = await insertBridge(orgId);
    const demo = await insertOrg(undefined, { demoMode: true });
    const d = await insertBridge(demo);
    await t.run(async (ctx) => {
      await noteChannelConnected(ctx, a, NOW);
      await noteChannelConnected(ctx, b, NOW + 1000);
      await noteChannelConnected(ctx, b, NOW + 2000);
      await noteChannelConnected(ctx, d, NOW);
    });
    await drain();
    expect(await dayDoc()).toMatchObject({ channelsConnected: 2, orgsActivated: 1 });
  });

  test("dado antigo: bridge com bridgeConnectedAt e canal Meta de org já ativada são carimbados em silêncio", async () => {
    const orgId = await insertOrg(undefined);
    const old = await insertBridge(orgId, { bridgeConnectedAt: NOW - 30 * DAY });
    const fresh = await t.run(async (ctx) =>
      ctx.db.insert("channelConfigs", {
        organizationId: orgId,
        channel: "instagram",
        displayName: "@loja",
        status: "active",
        createdAt: NOW,
        updatedAt: NOW,
      }),
    );
    await t.run(async (ctx) => {
      expect(await noteChannelConnected(ctx, old, NOW)).toBe(false);
      // A org já tinha conexão anterior: o IG novo conta como canal, a org não é "ativada" hoje.
      expect(await noteChannelConnected(ctx, fresh, NOW)).toBe(true);
    });
    await drain();
    expect(await dayDoc()).toMatchObject({ channelsConnected: 1 });
    expect((await dayDoc())?.orgsActivated ?? 0).toBe(0);
    const org = await t.run(async (ctx) => ctx.db.get(orgId));
    expect(org?.activatedAt).toBe(NOW - 30 * DAY);
  });

  test("bridge conecta numa org com Instagram antigo SEM carimbo: org não vira ativada hoje, ativada = criação do IG", async () => {
    const orgId = await insertOrg(undefined);
    await t.run(async (ctx) => {
      await ctx.db.insert("channelConfigs", { organizationId: orgId, channel: "instagram", displayName: "@velho", status: "active", createdAt: NOW - 90 * DAY, updatedAt: NOW });
    });
    const cfg = await insertBridge(orgId);
    await t.mutation(internal.channelConfigs.internalRecordHealthCheck, { configId: cfg, ok: true, healthDetail: "ok", bridgeSessionState: "connected" });
    await drain();
    expect(await dayDoc()).toMatchObject({ channelsConnected: 1 });
    expect((await dayDoc())?.orgsActivated ?? 0).toBe(0);
    expect((await t.run(async (ctx) => ctx.db.get(orgId)))?.activatedAt).toBe(NOW - 90 * DAY);
  });

  test("puros: isChannelConnectedNow, priorConnectionAt, channelConnectedAtOf", () => {
    expect(isChannelConnectedNow({ channel: "whatsapp", provider: "bridge", status: "active", bridgeSessionState: "qr" })).toBe(false);
    expect(isChannelConnectedNow({ channel: "whatsapp", provider: "bridge", status: "active", bridgeSessionState: "connected" })).toBe(true);
    expect(isChannelConnectedNow({ channel: "whatsapp", provider: "meta", status: "active" })).toBe(true);
    expect(isChannelConnectedNow({ channel: "messenger", status: "disabled" })).toBe(false);
    const sib = { channel: "whatsapp" as const, provider: "bridge" as const, createdAt: 50 };
    expect(priorConnectionAt([sib, { ...sib, bridgeConnectedAt: 5 }, { ...sib, firstConnectedAt: 3 }])).toBe(3);
    expect(priorConnectionAt([sib])).toBeNull();
    // Meta/Instagram/Messenger sem carimbo contam pela criação (mesma regra do backfill).
    expect(priorConnectionAt([{ channel: "instagram", createdAt: 40 }])).toBe(40);
    const base = { createdAt: 9 };
    expect(channelConnectedAtOf({ ...base, channel: "whatsapp", provider: "bridge" })).toBeNull();
    expect(channelConnectedAtOf({ ...base, channel: "whatsapp", provider: "bridge", bridgeConnectedAt: 4 })).toBe(4);
    expect(channelConnectedAtOf({ ...base, channel: "instagram" })).toBe(9);
    expect(channelConnectedAtOf({ ...base, channel: "whatsapp", provider: "meta", firstConnectedAt: 2 })).toBe(2);
  });
});

describe("orgsFirstAiAttendance (1º atendimento da IA)", () => {
  async function conversationOf(organizationId: Id<"organizations">) {
    return await t.run(async (ctx) => {
      const configId = await ctx.db.insert("channelConfigs", {
        organizationId, channel: "whatsapp", provider: "meta", displayName: "Número", phoneNumberId: "555000111", status: "active", createdAt: NOW, updatedAt: NOW,
      });
      const boardId = await ctx.db.insert("boards", { organizationId, name: "Vendas", color: "#6366f1", isDefault: true, order: 0, createdAt: NOW, updatedAt: NOW });
      const stageId = await ctx.db.insert("stages", {
        organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false, createdAt: NOW, updatedAt: NOW,
      });
      const contactId = await ctx.db.insert("contacts", { organizationId, firstName: "Cliente", phone: "+5581999990000", tags: [], createdAt: NOW, updatedAt: NOW });
      const leadId = await ctx.db.insert("leads", {
        organizationId, title: "Lead", contactId, boardId, stageId, value: 0, currency: "BRL", priority: "medium", temperature: "warm",
        tags: [], customFields: {}, conversationStatus: "active", lastActivityAt: NOW, createdAt: NOW, updatedAt: NOW,
      });
      return await ctx.db.insert("conversations", {
        organizationId, leadId, channel: "whatsapp", channelConfigId: configId, status: "active", lastInboundAt: NOW, messageCount: 0, createdAt: NOW, updatedAt: NOW,
      });
    });
  }
  const attend = (organizationId: Id<"organizations">, conversationId: Id<"conversations">, contactKey: string, opts: { at?: number; month?: string; mode?: "live" | "backfill" } = {}) =>
    t.run((ctx) =>
      recordAttendance(ctx, {
        organizationId, month: opts.month ?? "2026-12", contactKey, conversationId, firstAt: opts.at ?? NOW, billing: "legacy", mode: opts.mode ?? "live",
      }),
    );

  test("conta uma vez por org: o 1º atendimento carimba e soma; os seguintes não", async () => {
    const org = await insertOrg(undefined);
    const conv = await conversationOf(org);
    await attend(org, conv, "c-1");
    await attend(org, conv, "c-2", { at: NOW + 1000 });
    await attend(org, conv, "c-3", { at: NOW + 2000, month: "2027-01" });
    await t.mutation(internal.platformStats.internalRefreshTodayCounters, {});
    expect((await t.run((ctx) => ctx.db.get(org)))?.firstAiAttendanceAt).toBe(NOW);
    expect((await dayDoc())?.orgsFirstAiAttendance).toBe(1);
  });

  test("org com atendimento anterior (antes do carimbo) é carimbada em silêncio com a data real", async () => {
    const org = await insertOrg(undefined);
    const conv = await conversationOf(org);
    await attend(org, conv, "c-old", { at: NOW - 40 * DAY, month: "2026-10", mode: "backfill" });
    await attend(org, conv, "c-new");
    await t.mutation(internal.platformStats.internalRefreshTodayCounters, {});
    expect((await t.run((ctx) => ctx.db.get(org)))?.firstAiAttendanceAt).toBe(NOW - 40 * DAY);
    expect((await dayDoc())?.orgsFirstAiAttendance ?? 0).toBe(0);
  });

  test("org de demonstração e modo backfill não contam", async () => {
    const demo = await insertOrg(undefined, { demoMode: true });
    await attend(demo, await conversationOf(demo), "c-1");
    const other = await insertOrg(undefined);
    await attend(other, await conversationOf(other), "c-1", { mode: "backfill" });
    await t.mutation(internal.platformStats.internalRefreshTodayCounters, {});
    expect((await t.run((ctx) => ctx.db.get(demo)))?.firstAiAttendanceAt).toBeUndefined();
    expect((await t.run((ctx) => ctx.db.get(other)))?.firstAiAttendanceAt).toBeUndefined();
    expect((await dayDoc())?.orgsFirstAiAttendance ?? 0).toBe(0);
  });
});

describe("firstPayments", () => {
  test("conta uma vez por org (2ª fatura paga não conta), por org distinta e sem dobrar em reprocesso", async () => {
    const a = await insertOrg({ status: "active", plan: "profissional", updatedAt: NOW });
    const b = await insertOrg({ status: "active", plan: "profissional", updatedAt: NOW });
    const pay = (id: string, status: string) => ({ id, status, value: 197, dueDate: "2026-12-10", billingType: "PIX" });
    const step = (org: Id<"organizations">, p: ReturnType<typeof pay>) =>
      t.run(async (ctx) => void (await upsertInvoiceFromPayment(ctx, { organizationId: org, payment: p, now: Date.now() })));
    await step(a, pay("pay_a1", "PENDING"));
    await step(a, pay("pay_a1", "CONFIRMED"));
    await step(a, pay("pay_a1", "CONFIRMED"));
    await step(a, pay("pay_a2", "CONFIRMED"));
    await step(b, pay("pay_b1", "CONFIRMED"));
    await drain();
    expect(await dayDoc()).toMatchObject({ paymentsCount: 3, firstPayments: 2 });
  });
});

describe("usuários e orgs ativos (heartbeat)", () => {
  async function seedUsers() {
    return await t.run(async (ctx) => {
      const orgId = await ctx.db.insert("organizations", {
        name: "A",
        slug: "a",
        settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
        createdAt: NOW,
        updatedAt: NOW,
      });
      const mk = async (n: string) => {
        const userId = await ctx.db.insert("users", { email: `${n}@x.test`, name: n });
        await ctx.db.insert("teamMembers", { organizationId: orgId, userId, name: n, role: "agent", type: "human", status: "active", createdAt: NOW, updatedAt: NOW });
        return userId;
      };
      return { orgId, u1: await mk("u1"), u2: await mk("u2") };
    });
  }

  test("conta 1x por usuário e por org no dia; dia seguinte conta de novo; escrita de 45 s não conta", async () => {
    const s = await seedUsers();
    const hb = (u: Id<"users">) => as(u).mutation(api.platformPresence.heartbeat, { organizationId: s.orgId, area: "entrada" });
    await hb(s.u1);
    vi.setSystemTime(NOW + 60_000);
    await hb(s.u1);
    await hb(s.u2);
    await drain();
    expect(await dayDoc()).toMatchObject({ activeUsers: 2, activeOrgs: 1 });
    vi.setSystemTime(NOW + DAY);
    await hb(s.u1);
    await drain();
    expect(await dayDoc("2026-12-11")).toMatchObject({ activeUsers: 1, activeOrgs: 1 });
    const act = await t.run(async (ctx) => ctx.db.query("platformOrgActivity").collect());
    expect(act).toHaveLength(1);
    expect(act[0].lastActiveDay).toBe("2026-12-11");
  });
});

describe("org demo fora dos ativos", () => {
  test("heartbeat de org demo conta o usuário, mas não a org nem grava atividade", async () => {
    const demo = await insertOrg(undefined, { demoMode: true });
    const u = await t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", { email: "d@x.test", name: "d" });
      await ctx.db.insert("teamMembers", { organizationId: demo, userId, name: "d", role: "agent", type: "human", status: "active", createdAt: NOW, updatedAt: NOW });
      return userId;
    });
    await as(u).mutation(api.platformPresence.heartbeat, { organizationId: demo, area: "entrada" });
    await drain();
    expect(await dayDoc()).toMatchObject({ activeUsers: 1 });
    expect((await dayDoc())?.activeOrgs ?? 0).toBe(0);
    expect(await t.run(async (ctx) => ctx.db.query("platformOrgActivity").collect())).toHaveLength(0);
  });
});

describe("snapshot", () => {
  test("grava os campos novos (testes, canais, ativadas, ativas 7/30 d, IA do mês, ciclo/cartão)", async () => {
    const orgTrial = await insertOrg(trialBilling(3));
    await insertOrg(trialBilling(20, { trialExtensions: { count: 1, totalDays: 7, lastAt: NOW } }));
    const paying = await insertOrg({ status: "active", plan: "profissional", updatedAt: NOW });
    await insertOrg({ status: "read_only", plan: "profissional", trialEndsAt: NOW - DAY, updatedAt: NOW });
    await insertBridge(paying, { bridgeSessionState: "connected", firstConnectedAt: NOW });
    await insertBridge(paying, { bridgeSessionState: "qr" });
    await t.run(async (ctx) => {
      await ctx.db.patch(paying, { activatedAt: NOW });
      await ctx.db.insert("orgSubscriptions", {
        organizationId: paying,
        billingCycle: "yearly",
        paymentMethod: "card",
        chargeCents: 120000,
        createdAt: NOW,
        updatedAt: NOW,
      });
      await ctx.db.insert("orgUsageMonthly", { organizationId: paying, month: "2026-12", campaignSends: 0, aiAttendances: 40, updatedAt: NOW });
      await ctx.db.insert("aiUsageMonthly", { organizationId: paying, month: "2026-12", conversations: 5, runs: 0, costUsdMicros: 0, byKind: {}, updatedAt: NOW });
      await ctx.db.insert("platformOrgActivity", { organizationId: paying, lastActiveAt: NOW, lastActiveDay: "2026-12-08" });
      await ctx.db.insert("platformOrgActivity", { organizationId: orgTrial, lastActiveAt: NOW, lastActiveDay: "2026-11-20" });
      await ctx.db.insert("platformOrgActivity", { organizationId: orgTrial, lastActiveAt: NOW, lastActiveDay: "2026-10-01" });
    });
    await t.mutation(internal.platformStats.internalRefreshPlatformSnapshot, {});
    await drain();
    const snap = (await dayDoc())?.snapshot;
    expect(snap).toMatchObject({
      totalOrgs: 4,
      trialsActive: 2,
      trialsExpiring7d: 1,
      trialExtendedOrgs: 1,
      connectedChannels: 1,
      activatedOrgs: 1,
      activeOrgs7d: 1,
      activeOrgs30d: 2,
      aiAttendancesMonth: 45,
      payingOrgs: 1,
      payingAnnual: 1,
      payingCard: 1,
      mrrCents: 10000,
    });
  });
});

describe("backfill dos marcos", () => {
  test("dry run só conta; real carimba, reconstrói e a 2ª rodada não muda nada", async () => {
    const o1 = await insertOrg(undefined, { createdAt: NOW - 20 * DAY });
    const o2 = await insertOrg(undefined, { createdAt: NOW - 20 * DAY });
    const demo = await insertOrg(undefined, { demoMode: true });
    await insertBridge(o1, { bridgeConnectedAt: NOW - 5 * DAY });
    await insertBridge(o1); // nunca conectou: não conta
    await t.run(async (ctx) => {
      await ctx.db.insert("channelConfigs", { organizationId: o2, channel: "messenger", displayName: "P", status: "active", createdAt: NOW - 3 * DAY, updatedAt: NOW });
      await ctx.db.insert("channelConfigs", { organizationId: demo, channel: "messenger", displayName: "D", status: "active", createdAt: NOW - 3 * DAY, updatedAt: NOW });
      await ctx.db.insert("billingInvoices", { organizationId: o1, source: "asaas", kind: "subscription", description: "x", amountCents: 100, dueDate: NOW - 4 * DAY, status: "paid", paidAt: NOW - 4 * DAY, createdBy: "system", createdAt: NOW, updatedAt: NOW });
      await ctx.db.insert("billingInvoices", { organizationId: o1, source: "asaas", kind: "subscription", description: "x", amountCents: 100, dueDate: NOW - 2 * DAY, status: "paid", paidAt: NOW - 2 * DAY, createdBy: "system", createdAt: NOW, updatedAt: NOW });
    });
    // Contestada que voltou a pendente mas já teve `paidAt`: o gancho ao vivo contou; o backfill também.
    const o3 = await insertOrg(undefined, { createdAt: NOW - 20 * DAY });
    await t.run(async (ctx) => {
      await ctx.db.insert("billingInvoices", { organizationId: o3, source: "asaas", kind: "subscription", description: "x", amountCents: 100, dueDate: NOW - DAY, status: "pending", paidAt: NOW - DAY, createdBy: "system", createdAt: NOW, updatedAt: NOW });
    });
    const run = async (dryRun: boolean) => {
      let args: Record<string, unknown> = { dryRun };
      let last: Awaited<ReturnType<typeof runOnce>> | null = null;
      for (let i = 0; i < 40; i++) {
        last = await runOnce(args);
        if (!last.next) break;
        args = { dryRun, phase: last.next.phase, cursor: last.next.cursor, acc: last.next.acc, firstPaid: last.next.firstPaid };
      }
      return last!;
    };
    const runOnce = (args: Record<string, unknown>) => t.mutation(internal.opsPlatformAdmin.internalBackfillPlatformStats, args as never);
    // Dias com doc para o patch/insert enxergarem.
    const dry = await run(true);
    expect(dry.dryRun).toBe(true);
    expect(await t.run(async (ctx) => (await ctx.db.get(o1))?.activatedAt ?? null)).toBeNull();
    const real = await run(false);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(real.done).toBe(true);
    const stamped = await t.run(async (ctx) => ({ o1: (await ctx.db.get(o1))?.activatedAt, o2: (await ctx.db.get(o2))?.activatedAt }));
    expect(stamped.o1).toBe(NOW - 5 * DAY);
    expect(stamped.o2).toBe(NOW - 3 * DAY);
    const days = await t.run(async (ctx) => ctx.db.query("platformDailyStats").collect());
    const sum = (k: "channelsConnected" | "orgsActivated" | "firstPayments") => days.reduce((a, d) => a + (d[k] ?? 0), 0);
    expect(sum("channelsConnected")).toBe(2); // demo fora, bridge nunca conectada fora
    expect(sum("orgsActivated")).toBe(2);
    expect(sum("firstPayments")).toBe(2); // o1 (2 faturas, 1 org) + o3 (pendente com paidAt)
    expect(days.reduce((a, d) => a + d.paymentsCount, 0)).toBe(3);
    const before = JSON.stringify(days.map((d) => [d.day, d.channelsConnected, d.orgsActivated, d.firstPayments]));
    await run(false);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const after = await t.run(async (ctx) => ctx.db.query("platformDailyStats").collect());
    expect(JSON.stringify(after.map((d) => [d.day, d.channelsConnected, d.orgsActivated, d.firstPayments]))).toBe(before);
  });
});

describe("queries novas", () => {
  test("guarda: kpis, listTrials e extendTrial recusam anônimo e comum", async () => {
    const admin = await insertAdmin();
    const plain = await t.run(async (ctx) => ctx.db.insert("users", { email: "ana@x.test", emailVerificationTime: NOW }));
    const org = await insertOrg(trialBilling(5));
    const calls: Array<(c: typeof t) => Promise<unknown>> = [
      (c) => c.query(api.platformAdmin.kpis, { now: NOW, days: 30 }),
      (c) => c.query(api.platformAdmin.listTrials, { now: NOW, bucket: "active", paginationOpts: page }),
      (c) => c.mutation(api.platformAdmin.extendTrial, { organizationId: org, days: 7, reason: "teste" }),
    ];
    for (const call of calls) {
      await expect(call(t)).rejects.toThrow(PLATFORM_ADMIN_DENIED);
      await expect(call(as(plain) as unknown as typeof t)).rejects.toThrow(PLATFORM_ADMIN_DENIED);
    }
    await expect(calls[0](as(admin) as unknown as typeof t)).resolves.toBeDefined();
  });

  test("kpis: soma o período, funil e taxas; fotografia derivada; nulos sem denominador", async () => {
    const admin = await insertAdmin();
    await t.run(async (ctx) => {
      const base = { subscriptionsActivated: 0, subscriptionsCanceled: 1, paymentsCount: 1, paymentsCents: 100, refundsCents: 0, updatedAt: NOW };
      await ctx.db.insert("platformDailyStats", { day: "2026-12-09", signups: 10, orgsCreated: 8, trialsStarted: 4, channelsConnected: 3, orgsActivated: 4, orgsFirstAiAttendance: 4, firstPayments: 2, activeOrgs: 6, ...base });
      await ctx.db.insert("platformDailyStats", {
        day: "2026-12-10",
        signups: 10,
        orgsCreated: 2,
        trialsStarted: 0,
        ...base,
        activeOrgs: 4,
        snapshot: {
          at: NOW, totalUsers: 20, totalOrgs: 10,
          orgsByStatus: { trial: 2, active: 2, past_due: 0, read_only: 0, canceled: 0, legacy: 6 },
          payingOrgs: 4, mrrCents: 40000, trialsActive: 2, trialsExpiring7d: 1, connectedChannels: 5, activatedOrgs: 5,
          activeOrgs7d: 5, activeOrgs30d: 8, aiAttendancesMonth: 50, trialExtendedOrgs: 1, payingAnnual: 1, payingCard: 2,
        },
      });
      await ctx.db.insert("platformDailyStats", { day: "2026-10-01", signups: 99, orgsCreated: 99, trialsStarted: 0, ...base });
    });
    const r = await as(admin).query(api.platformAdmin.kpis, { now: NOW, days: 7 });
    assertMatchesReturns(r, platformAdmin.kpis);
    expect(r.from).toBe("2026-12-04");
    expect(r.totals).toMatchObject({ signups: 20, orgsCreated: 10, orgsActivated: 4, firstPayments: 2, channelsConnected: 3 });
    expect(r.funnel.map((f) => f.key)).toEqual(["signups", "orgsCreated", "orgsActivated", "orgsFirstAiAttendance", "firstPayments"]);
    expect(r.funnel[1]).toMatchObject({ count: 10, rateFromPrevious: 0.5, rateFromSignups: 0.5 });
    expect(r.funnel[3]).toMatchObject({ count: 4, rateFromPrevious: 1 });
    expect(r.funnel[4].rateFromPrevious).toBe(0.5);
    expect(r.rates).toMatchObject({ activation: 0.4, trialToPaid: 0.5, activatedToPaid: 0.5, churn: 0.5 });
    expect(r.snapshot).toMatchObject({
      arpaCents: 10000, activatedShare: 0.5, activeShare7d: 0.5, annualShare: 0.25, cardShare: 0.5,
      aiPerActivatedOrg: 10, trialsExpiringShare: 0.5, channelsPerActivatedOrg: 1,
    });
    expect(r.snapshot?.orgStickiness).toBeCloseTo(5 / 8);
    const empty = await as(admin).query(api.platformAdmin.kpis, { now: NOW - 100 * DAY, days: 7 });
    expect(empty.funnel.every((f) => f.rateFromPrevious === null || f.count === 0)).toBe(true);
    expect(empty.rates.trialToPaid).toBeNull();
    await expect(as(admin).query(api.platformAdmin.kpis, { now: Number.NaN, days: 7 })).rejects.toThrow("Data inválida.");
  });

  test("overview: dias antigos trazem 0 nos contadores novos e null em ativos; paridade com o validator", async () => {
    const admin = await insertAdmin();
    await t.run(async (ctx) => {
      await ctx.db.insert("platformDailyStats", { day: "2026-12-09", signups: 1, orgsCreated: 0, trialsStarted: 0, subscriptionsActivated: 0, subscriptionsCanceled: 0, paymentsCount: 0, paymentsCents: 0, refundsCents: 0, updatedAt: NOW });
    });
    const r = await as(admin).query(api.platformAdmin.overview, { days: 7 });
    assertMatchesReturns(r, platformAdmin.overview);
    expect(r.days[0]).toMatchObject({ channelsConnected: 0, orgsActivated: 0, orgsFirstAiAttendance: 0, firstPayments: 0, activeUsers: null, activeOrgs: null });
  });

  test("listTrials: buckets por índice, dias restantes, ativada, canais, atividade e extensão", async () => {
    const admin = await insertAdmin();
    const soon = await insertOrg(trialBilling(2), { name: "Acabando" });
    const later = await insertOrg(trialBilling(20, { trialExtensions: { count: 2, totalDays: 14, lastAt: NOW } }), { name: "Folga" });
    const lapsed = await insertOrg(trialBilling(-1), { name: "Venceu sem cron" });
    const expired = await insertOrg({ status: "read_only", plan: "profissional", trialEndsAt: NOW - 5 * DAY, updatedAt: NOW }, { name: "Vencido" });
    const pastDue = await insertOrg({ status: "past_due", plan: "escala", updatedAt: NOW }, { name: "Atrasado" });
    const canceled = await insertOrg({ status: "canceled", plan: "escala", updatedAt: NOW }, { name: "Cancelou" });
    await insertOrg({ status: "legacy", updatedAt: NOW }, { name: "Legado" });
    await insertBridge(soon, { bridgeSessionState: "connected" });
    await t.run(async (ctx) => {
      await ctx.db.patch(soon, { activatedAt: NOW - DAY });
      await ctx.db.insert("platformOrgActivity", { organizationId: soon, lastActiveAt: NOW, lastActiveDay: "2026-12-10" });
      await ctx.db.insert("billingInvoices", { organizationId: expired, source: "asaas", kind: "subscription", description: "x", amountCents: 1, dueDate: NOW, status: "paid", paidAt: NOW, createdBy: "system", createdAt: NOW, updatedAt: NOW });
    });
    const list = (bucket: "active" | "expiring" | "expired" | "past_due" | "canceled") =>
      as(admin).query(api.platformAdmin.listTrials, { now: NOW, bucket, paginationOpts: page });

    const active = await list("active");
    assertMatchesReturns(active, platformAdmin.listTrials);
    expect(active.page.map((r) => r.name)).toEqual(["Venceu sem cron", "Acabando", "Folga"]);
    expect(active.page[1]).toMatchObject({
      daysLeft: 2, activated: true, connectedChannels: 1, lastActiveDay: "2026-12-10", extensionCount: 0, extensionRemainingDays: 60, canExtend: true, createdDay: "2026-12-10",
    });
    expect(active.page[0].daysLeft).toBeLessThanOrEqual(0);
    expect(active.page[2]).toMatchObject({ extensionCount: 2, extensionDays: 14, extensionRemainingDays: 46 });

    const expiring = await list("expiring");
    expect(expiring.page.map((r) => r.name)).toEqual(["Venceu sem cron", "Acabando"]);
    expect(expiring.page.map((r) => r._id)).toEqual([lapsed, soon]);

    const exp = await list("expired");
    expect(exp.page).toHaveLength(1);
    expect(exp.page[0]).toMatchObject({ _id: expired, status: "read_only", everPaid: true, canExtend: false });
    expect((await list("past_due")).page.map((r) => r._id)).toEqual([pastDue]);
    expect((await list("canceled")).page.map((r) => r._id)).toEqual([canceled]);
    expect((await list("past_due")).page[0].canExtend).toBe(false);
    await expect(as(admin).query(api.platformAdmin.listTrials, { now: NOW, bucket: "active", paginationOpts: { numItems: 500, cursor: null } })).rejects.toThrow();
    void later;
  });

  test("listPayments: plano, ciclo, forma da assinatura, extras e valor; org sem assinatura = fatura", async () => {
    const admin = await insertAdmin();
    const org = await insertOrg({ status: "active", plan: "profissional", units: 2, extraChannels: 2, addons: { groups: true }, updatedAt: NOW }, { name: "Paga" });
    const bare = await insertOrg({ status: "trial", plan: "profissional", trialEndsAt: NOW + DAY, updatedAt: NOW }, { name: "Sem assinatura" });
    await t.run(async (ctx) => {
      await ctx.db.insert("orgSubscriptions", { organizationId: org, billingCycle: "yearly", paymentMethod: "card", chargeCents: 99000, discount: { kind: "commercial", pct: 10 }, createdAt: NOW, updatedAt: NOW });
      for (const [o, ms] of [[org, 2], [bare, 1]] as const) {
        await ctx.db.insert("billingInvoices", { organizationId: o, source: "asaas", kind: "subscription", description: "x", amountCents: 100, dueDate: NOW, status: "paid", paidAt: NOW, paymentMethod: "card", createdBy: "system", createdAt: NOW - ms, updatedAt: NOW });
      }
    });
    const r = await as(admin).query(api.platformAdmin.listPayments, { paginationOpts: page });
    assertMatchesReturns(r, platformAdmin.listPayments);
    const paid = r.page.find((p) => p.organizationId === org)!;
    expect(paid).toMatchObject({
      plan: "profissional", orgStatus: "active", billingCycle: "yearly", subscriptionMethod: "card", chargeCents: 99000, discountPct: 10,
      addons: { groupsAddon: true, extraChannels: 2, units: 2 }, paymentMethod: "card",
    });
    expect(r.page.find((p) => p.organizationId === bare)).toMatchObject({ billingCycle: null, subscriptionMethod: "invoice", chargeCents: null, addons: { groupsAddon: false, extraChannels: 0, units: 1 } });
  });

  test("getOrganization: fim efetivo, prorrogações, ativada e última atividade; paridade", async () => {
    const admin = await insertAdmin();
    const org = await insertOrg(trialBilling(4, { cardGraceUntil: NOW + 9 * DAY, trialExtensions: { count: 1, totalDays: 7, lastAt: NOW } }));
    await t.run(async (ctx) => {
      await ctx.db.patch(org, { activatedAt: NOW });
      await ctx.db.insert("platformOrgActivity", { organizationId: org, lastActiveAt: NOW, lastActiveDay: "2026-12-10" });
    });
    const r = await as(admin).query(api.platformAdmin.getOrganization, { organizationId: org });
    assertMatchesReturns(r, platformAdmin.getOrganization);
    expect(r?.billing).toMatchObject({ trialEnd: NOW + 9 * DAY, trialExtensions: { count: 1, totalDays: 7, lastAt: NOW }, units: 1 });
    expect(r).toMatchObject({ activatedAt: NOW, lastActiveDay: "2026-12-10" });
    // Sem `now`: canExtend false; com `now`: mesma regra do listTrials.
    expect(r?.billing).toMatchObject({ canExtend: false, extensionCount: 1, extensionRemainingDays: 53 });
    const withNow = await as(admin).query(api.platformAdmin.getOrganization, { organizationId: org, now: NOW });
    assertMatchesReturns(withNow, platformAdmin.getOrganization);
    expect(withNow?.billing).toMatchObject({ canExtend: true, extensionCount: 1, extensionRemainingDays: 53 });
    const active = await insertOrg({ status: "active", plan: "profissional", updatedAt: NOW });
    expect((await as(admin).query(api.platformAdmin.getOrganization, { organizationId: active, now: NOW }))?.billing.canExtend).toBe(false);
  });

  test("listOrganizations: activatedAt e fim efetivo do teste (trialEndOf), null fora do teste", async () => {
    const admin = await insertAdmin();
    const trial = await insertOrg(trialBilling(4, { cardGraceUntil: NOW + 9 * DAY }), { name: "T" });
    const paying = await insertOrg({ status: "active", plan: "profissional", trialEndsAt: NOW + DAY, updatedAt: NOW }, { name: "P" });
    await t.run(async (ctx) => void (await ctx.db.patch(trial, { activatedAt: NOW - DAY })));
    const r = await as(admin).query(api.platformAdmin.listOrganizations, { paginationOpts: page });
    assertMatchesReturns(r, platformAdmin.listOrganizations);
    expect(r.page.find((o) => o._id === trial)).toMatchObject({ trialEndsAt: NOW + 9 * DAY, activatedAt: NOW - DAY });
    expect(r.page.find((o) => o._id === paying)).toMatchObject({ trialEndsAt: null, activatedAt: null });
  });
});

describe("extendTrial", () => {
  const ext = (admin: Id<"users">, organizationId: Id<"organizations">, days = 7, reason = "cliente pediu mais tempo") =>
    as(admin).mutation(api.platformAdmin.extendTrial, { organizationId, days, reason });
  const auditOf = (org: Id<"organizations">) => t.run(async (ctx) => ctx.db.query("auditLogs").withIndex("by_organization_and_created", (q) => q.eq("organizationId", org)).collect());
  const adminAudit = () => t.run(async (ctx) => ctx.db.query("platformAdminAudit").collect());

  test("teste rodando: soma ao fim atual, grava contagem, carimbos de aviso, audit da org e da plataforma", async () => {
    const admin = await insertAdmin();
    const org = await insertOrg(trialBilling(2, { trialNotices: [7, 3] }));
    const r = await ext(admin, org, 14, "negociando com o dono 11987654321 a@b.co");
    expect(r).toMatchObject({ reopened: false, extensionCount: 1, extensionDays: 14, extensionRemainingDays: 46, previousEnd: NOW + 2 * DAY, newEnd: NOW + 16 * DAY });
    assertMatchesReturns(r, platformAdmin.extendTrial);
    const b = await billingOf(org);
    expect(b).toMatchObject({ status: "trial", trialEndsAt: NOW + 16 * DAY, trialExtensions: { count: 1, totalDays: 14, lastAt: NOW } });
    expect(b?.trialNotices).toEqual([]); // 16 dias à frente: nenhum limiar cruzado, todos voltam a valer
    const logs = await auditOf(org);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ severity: "high", actorType: "system", metadata: { kind: "billing", source: "ops", reason: "Teste prorrogado pela equipe da plataforma" } });
    const pa = await adminAudit();
    expect(pa).toHaveLength(1);
    expect(pa[0]).toMatchObject({ action: "trial.extend", targetType: "organization", targetId: org, actorUserId: admin });
    expect(pa[0].summary).toContain("negociando");
    expect(pa[0].summary).not.toMatch(/11987654321|a@b\.co/);
    expect(logs[0].metadata?.reason).not.toContain("negociando"); // texto livre nunca vai para o Histórico da org
  });

  test("teste já vencido (ainda trial) parte de agora; fim = agora + dias", async () => {
    const admin = await insertAdmin();
    const org = await insertOrg(trialBilling(-3));
    const r = await ext(admin, org, 3);
    expect(r.newEnd).toBe(NOW + 3 * DAY);
  });

  test("avisos: limiar já cruzado pelo prazo novo não dispara na hora; os de futuro voltam", () => {
    expect(noticesAfterExtension(NOW + 2 * DAY, NOW)).toEqual([7, 3]);
    expect(noticesAfterExtension(NOW + 10 * DAY, NOW)).toEqual([]);
    expect([...TRIAL_NOTICE_THRESHOLDS]).toEqual([...TRIAL_NOTICE_DAYS]);
  });

  test("modo leitura que nunca pagou volta a trial e o cron não o vence antes do fim novo", async () => {
    const admin = await insertAdmin();
    const org = await insertOrg(trialBilling(-1));
    await t.mutation(internal.billingCron.internalBillingTick, {});
    expect((await billingOf(org))?.status).toBe("read_only");
    const r = await ext(admin, org, 7);
    expect(r.reopened).toBe(true);
    expect((await billingOf(org))?.status).toBe("trial");
    vi.setSystemTime(NOW + 6 * DAY);
    await t.mutation(internal.billingCron.internalBillingTick, {});
    expect((await billingOf(org))?.status).toBe("trial");
    vi.setSystemTime(NOW + 8 * DAY);
    await t.mutation(internal.billingCron.internalBillingTick, {});
    expect((await billingOf(org))?.status).toBe("read_only");
    await t.run(async (ctx) => {
      for (const j of await ctx.db.system.query("_scheduled_functions").collect()) if (j.state.kind === "pending") await ctx.scheduler.cancel(j._id);
    });
  });

  test("recusas: não-admin, sem billing, legacy, quiet, ativo, past_due, cancelado, leitura que já pagou, dias/motivo inválidos, inexistente", async () => {
    const admin = await insertAdmin();
    const plain = await t.run(async (ctx) => ctx.db.insert("users", { email: "ana@x.test", emailVerificationTime: NOW }));
    const trial = await insertOrg(trialBilling(5));
    await expect(as(plain).mutation(api.platformAdmin.extendTrial, { organizationId: trial, days: 7, reason: "x y z" })).rejects.toThrow(PLATFORM_ADMIN_DENIED);
    await expect(t.mutation(api.platformAdmin.extendTrial, { organizationId: trial, days: 7, reason: "x y z" })).rejects.toThrow(PLATFORM_ADMIN_DENIED);

    const cases: Array<[string, Billing, RegExp]> = [
      ["sem billing", undefined, /não tem plano cadastrado/],
      ["legacy", { status: "legacy", updatedAt: NOW }, /legada/],
      ["quiet", trialBilling(5, { quiet: true }), /VIP/],
      ["active", { status: "active", plan: "profissional", updatedAt: NOW }, /já é assinante/],
      ["past_due", { status: "past_due", plan: "profissional", updatedAt: NOW }, /já é assinante/],
      ["canceled", { status: "canceled", plan: "profissional", updatedAt: NOW }, /cancelada/],
    ];
    for (const [name, billing, msg] of cases) {
      const org = await insertOrg(billing);
      const before = await billingOf(org);
      await expect(ext(admin, org), name).rejects.toThrow(msg);
      expect(await billingOf(org), name).toEqual(before);
    }
    const paidRo = await insertOrg({ status: "read_only", plan: "profissional", trialEndsAt: NOW - DAY, updatedAt: NOW });
    await t.run(async (ctx) => {
      await ctx.db.insert("billingInvoices", { organizationId: paidRo, source: "asaas", kind: "subscription", description: "x", amountCents: 1, dueDate: NOW, status: "refunded", paidAt: NOW, createdBy: "system", createdAt: NOW, updatedAt: NOW });
    });
    await expect(ext(admin, paidRo)).rejects.toThrow(/já pagou/);
    await expect(ext(admin, trial, 5)).rejects.toThrow(/3, 7, 14 ou 30/);
    await expect(ext(admin, trial, 7, "  ")).rejects.toThrow(/motivo/);
    const gone = await t.run(async (ctx) => {
      const id = await ctx.db.insert("organizations", { name: "x", slug: "gone", settings: { timezone: "America/Sao_Paulo", currency: "BRL" }, createdAt: NOW, updatedAt: NOW });
      await ctx.db.delete(id);
      return id;
    });
    await expect(ext(admin, gone)).rejects.toThrow(/não encontrada/);
    expect(await adminAudit()).toHaveLength(0);
    expect(await auditOf(trial)).toHaveLength(0);
  });

  test("expectedCount: o 2º clique com a contagem antiga é recusado; sem expectedCount cada chamada prorroga", async () => {
    const admin = await insertAdmin();
    const org = await insertOrg(trialBilling(1));
    const call = (expectedCount?: number) =>
      as(admin).mutation(api.platformAdmin.extendTrial, { organizationId: org, days: 30, reason: "cliente pediu", ...(expectedCount === undefined ? {} : { expectedCount }) });
    await call(0);
    await expect(call(0)).rejects.toThrow(/já recebeu outra prorrogação\. Atualize a tela/);
    expect((await billingOf(org))?.trialExtensions).toMatchObject({ count: 1, totalDays: 30 });
    await call(1);
    expect((await billingOf(org))?.trialExtensions).toMatchObject({ count: 2, totalDays: 60 });
    expect(await adminAudit()).toHaveLength(2);
  });

  test("leitura posta à mão com o teste ainda no prazo não é reaberta", async () => {
    const admin = await insertAdmin();
    const org = await insertOrg({ status: "read_only", plan: "profissional", trialEndsAt: NOW + 5 * DAY, updatedAt: NOW });
    await expect(ext(admin, org)).rejects.toThrow(/definido manualmente/);
    expect((await billingOf(org))?.status).toBe("read_only");
  });

  test("reabertura avisa no registro da plataforma que abre período novo (nova franquia de IA)", async () => {
    const admin = await insertAdmin();
    const org = await insertOrg({ status: "read_only", plan: "profissional", trialEndsAt: NOW - DAY, updatedAt: NOW });
    await ext(admin, org, 7);
    expect((await adminAudit())[0].summary).toContain("abre período novo: nova franquia de IA");
    expect((await billingOf(org))?.periodStart).toBe(NOW);
  });

  test("teto de 60 dias: duplo clique vale duas prorrogações, a que estoura é recusada e nada muda", async () => {
    const admin = await insertAdmin();
    const org = await insertOrg(trialBilling(1));
    await ext(admin, org, 30);
    await ext(admin, org, 30);
    expect((await billingOf(org))?.trialExtensions).toMatchObject({ count: 2, totalDays: 60 });
    const end = (await billingOf(org))?.trialEndsAt;
    await expect(ext(admin, org, 3)).rejects.toThrow(/já atingido/);
    expect((await billingOf(org))?.trialEndsAt).toBe(end);
    expect(await adminAudit()).toHaveLength(2);
    const org2 = await insertOrg(trialBilling(1, { trialExtensions: { count: 1, totalDays: 50, lastAt: NOW } }));
    await expect(ext(admin, org2, 14)).rejects.toThrow(/restam 10/);
  });

  test("preserva o resto do billing (add-ons, trava, usageAlert) e não toca assinatura", async () => {
    const admin = await insertAdmin();
    const org = await insertOrg(trialBilling(1, { extraChannels: 2, addons: { groups: true }, units: 3 }));
    await ext(admin, org, 7);
    expect(await billingOf(org)).toMatchObject({ extraChannels: 2, addons: { groups: true }, units: 3, plan: "profissional" });
    expect(await t.run(async (ctx) => ctx.db.query("orgSubscriptions").collect())).toHaveLength(0);
    expect(await t.run(async (ctx) => ctx.db.query("trialGrants").collect())).toHaveLength(0);
  });

  test("não conta ativação nem agenda e-mail/webhook (só a prorrogação)", async () => {
    const admin = await insertAdmin();
    const org = await insertOrg(trialBilling(1));
    await ext(admin, org, 7);
    const jobs = await t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).map((j) => j.name));
    expect(jobs.filter((n) => /email|webhook|notif/i.test(n))).toEqual([]);
    await drain();
    expect((await dayDoc())?.subscriptionsActivated ?? 0).toBe(0);
  });
});

describe("trialExtension (puro)", () => {
  const b = (over: Partial<NonNullable<Billing>> = {}) => ({ status: "trial" as const, plan: "profissional" as const, trialEndsAt: NOW + DAY, updatedAt: NOW, ...over });
  test("allowlist de dias e teto", () => {
    expect([3, 7, 14, 30].every(isValidExtensionDays)).toBe(true);
    expect([0, 1, 5, 60, -7, Number.NaN].some(isValidExtensionDays)).toBe(false);
    expect(remainingExtensionDays(b())).toBe(TRIAL_EXTENSION_MAX_TOTAL_DAYS);
    expect(remainingExtensionDays(b({ trialExtensions: { count: 3, totalDays: 80, lastAt: 1 } }))).toBe(0);
  });
  test("fim novo usa o maior entre agora, trialEndsAt e cardGraceUntil legado", () => {
    const v1 = evaluateTrialExtension(b({ cardGraceUntil: NOW + 5 * DAY }), { days: 7, now: NOW, everPaid: false });
    expect(v1).toMatchObject({ ok: true, newEnd: NOW + 12 * DAY, previousEnd: NOW + 5 * DAY });
    const v2 = evaluateTrialExtension(b({ trialEndsAt: NOW - 9 * DAY }), { days: 3, now: NOW, everPaid: false });
    expect(v2).toMatchObject({ ok: true, newEnd: NOW + 3 * DAY });
  });
  test("trialExtensionSummary: mesma regra do veredito; sem now = false", () => {
    expect(trialExtensionSummary(b(), { now: NOW, everPaid: false })).toMatchObject({ canExtend: true, extensionRemainingDays: 60 });
    expect(trialExtensionSummary(b(), { now: undefined, everPaid: false }).canExtend).toBe(false);
    expect(trialExtensionSummary(b({ trialExtensions: { count: 2, totalDays: 58, lastAt: 1 } }), { now: NOW, everPaid: false })).toMatchObject({ canExtend: false, extensionRemainingDays: 2, extensionCount: 2 });
    expect(trialExtensionSummary(b({ status: "read_only", trialEndsAt: NOW - DAY }), { now: NOW, everPaid: true }).canExtend).toBe(false);
  });
  test("read_only sem trialEndsAt (nunca teve teste) é recusado", () => {
    const v = evaluateTrialExtension({ status: "read_only", plan: "profissional", updatedAt: NOW }, { days: 7, now: NOW, everPaid: false });
    expect(v).toMatchObject({ ok: false, code: "no_plan" });
  });
});
