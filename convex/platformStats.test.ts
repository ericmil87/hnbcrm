/// <reference types="vite/client" />
/**
 * Rollups do painel /admin: ganchos (org, teste, ativação/cancelamento, pagamento, estorno) sem
 * contagem dupla em reprocessamento, recontagem de cadastros, fotografia (MRR com legacy/VIP
 * fora e anual ÷ 12), backfill (dry run × real, idempotente, nunca escreve hoje) e o diagnóstico
 * do bootstrap. `bumpPlatformStat` AGENDA `internalBump`: drenar o scheduler antes de conferir.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { applySubscriptionChange } from "./lib/entitlementsOps";
import { upsertInvoiceFromPayment } from "./lib/billingInvoices";
import { bumpPlatformStat, PLATFORM_METRICS } from "./lib/platformStats";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const NOW = Date.UTC(2026, 11, 10, 15, 0, 0); // 12:00 em SP, dia 2026-12-10
const DAY = 86_400_000;
let t: TestConvex<typeof schema>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  t = convexTest(schema, modules);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

/** Roda só os `internalBump` agendados (o cadastro agenda outros jobs que não interessam aqui). */
async function runBumpsOnly() {
  const jobs = await t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).filter(
      (j) => j.state.kind === "pending" && j.name.includes("platformStats") && j.name.includes("internalBump"),
    ),
  );
  for (const j of jobs) {
    await t.mutation(internal.platformStats.internalBump, j.args[0] as { metric: "signups"; amount: number; at: number });
    await t.run(async (ctx) => ctx.scheduler.cancel(j._id));
  }
}

async function cancelPendingJobs() {
  await t.run(async (ctx) => {
    for (const job of await ctx.db.system.query("_scheduled_functions").collect()) {
      if (job.state.kind === "pending") await ctx.scheduler.cancel(job._id);
    }
  });
  await t.finishInProgressScheduledFunctions();
}

const drain = () => t.finishAllScheduledFunctions(vi.runAllTimers);

const dayDoc = (day: string) =>
  t.run(async (ctx) => ctx.db.query("platformDailyStats").withIndex("by_day", (q) => q.eq("day", day)).first());

async function insertOrg(
  billing: Doc<"organizations">["billing"],
  opts: { createdAt?: number; demoMode?: boolean } = {},
): Promise<Id<"organizations">> {
  return await t.run(async (ctx) =>
    ctx.db.insert("organizations", {
      name: "Org",
      slug: `org-${Math.random().toString(36).slice(2, 8)}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", ...(opts.demoMode ? { demoMode: true } : {}) },
      ...(billing ? { billing } : {}),
      createdAt: opts.createdAt ?? Date.now(),
      updatedAt: Date.now(),
    }),
  );
}

describe("bumpPlatformStat", () => {
  test("soma no dia de SP do instante; 23:59 SP e 00:00 SP caem em dias diferentes", async () => {
    await t.run(async (ctx) => {
      await bumpPlatformStat(ctx, "paymentsCents", 100, Date.UTC(2026, 11, 10, 2, 59)); // 23:59 de 09/12 em SP
      await bumpPlatformStat(ctx, "paymentsCents", 50, Date.UTC(2026, 11, 10, 3, 0)); // 00:00 de 10/12 em SP
      await bumpPlatformStat(ctx, "paymentsCents", 25, Date.UTC(2026, 11, 10, 20, 0));
    });
    // Agendado, não escrito na transação de quem chamou.
    expect(await dayDoc("2026-12-10")).toBeNull();
    await drain();
    expect((await dayDoc("2026-12-09"))?.paymentsCents).toBe(100);
    expect((await dayDoc("2026-12-10"))?.paymentsCents).toBe(75);
  });

  test("nunca lança: valor inválido ou métrica desconhecida = false, sem escrever", async () => {
    const results = await t.run(async (ctx) => [
      await bumpPlatformStat(ctx, "signups", Number.NaN),
      await bumpPlatformStat(ctx, "signups", -3),
      await bumpPlatformStat(ctx, "nope" as never, 1),
      await bumpPlatformStat(ctx, "ticketsOpened", 1),
    ]);
    expect(results).toEqual([false, false, false, true]);
    await drain();
    const doc = await dayDoc("2026-12-10");
    expect(doc).toMatchObject({ signups: 0, ticketsOpened: 1 });
  });

  test("bumps concorrentes no mesmo dia somam todos (cada um na sua transação)", async () => {
    for (let i = 0; i < 5; i++) await t.run(async (ctx) => void (await bumpPlatformStat(ctx, "signups", 1)));
    await drain();
    expect((await dayDoc("2026-12-10"))?.signups).toBe(5);
  });

  test("validator de internalBump cobre exatamente PLATFORM_METRICS", async () => {
    for (const metric of PLATFORM_METRICS) {
      expect(await t.mutation(internal.platformStats.internalBump, { metric, amount: 1, at: NOW })).toBe(true);
    }
    const doc = await dayDoc("2026-12-10");
    for (const metric of PLATFORM_METRICS) expect(doc?.[metric], metric).toBe(1);
    await expect(t.mutation(internal.platformStats.internalBump, { metric: "nope" as never, amount: 1, at: NOW })).rejects.toThrow();
  });
});

describe("ganchos", () => {
  test("createOrganization conta org criada e, com o teste ligado, o teste iniciado", async () => {
    vi.stubEnv("BILLING_TRIAL_ON_SIGNUP", "true");
    const userId = await t.run(async (ctx) => ctx.db.insert("users", { email: "nova@cliente.test", name: "Nova" }));
    await t.withIdentity({ subject: `${userId}|s1` }).mutation(api.organizations.createOrganization, { name: "Nova Org" });
    vi.stubEnv("BILLING_TRIAL_ON_SIGNUP", "");
    await t.withIdentity({ subject: `${userId}|s1` }).mutation(api.organizations.createOrganization, { name: "Outra Org" });
    await runBumpsOnly();
    expect(await dayDoc("2026-12-10")).toMatchObject({ orgsCreated: 2, trialsStarted: 1 });
    await cancelPendingJobs();
  });

  test("ativação e cancelamento contam na transição; repetir o mesmo estado não conta", async () => {
    const orgId = await insertOrg({ status: "trial", plan: "profissional", trialEndsAt: NOW + DAY, updatedAt: NOW });
    const toActive = { status: "active" as const, plan: "profissional" as const };
    await t.run(async (ctx) => {
      await applySubscriptionChange(ctx, { organizationId: orgId, patch: { billing: toActive }, source: "ops", reason: "teste" });
      // Webhook reprocessado: a org já está ativa.
      await applySubscriptionChange(ctx, { organizationId: orgId, patch: { billing: toActive }, source: "ops", reason: "teste" });
      await applySubscriptionChange(ctx, { organizationId: orgId, patch: { billing: { ...toActive, status: "past_due" } }, source: "ops", reason: "teste" });
      await applySubscriptionChange(ctx, { organizationId: orgId, patch: { billing: toActive }, source: "ops", reason: "teste" });
    });
    await runBumpsOnly();
    expect(await dayDoc("2026-12-10")).toMatchObject({ subscriptionsActivated: 1, subscriptionsCanceled: 0 });
    await t.run(async (ctx) => {
      await applySubscriptionChange(ctx, { organizationId: orgId, patch: { billing: { ...toActive, status: "canceled" } }, source: "ops", reason: "teste" });
      await applySubscriptionChange(ctx, { organizationId: orgId, patch: { billing: { ...toActive, status: "canceled" } }, source: "ops", reason: "teste" });
    });
    await runBumpsOnly();
    expect(await dayDoc("2026-12-10")).toMatchObject({ subscriptionsActivated: 1, subscriptionsCanceled: 1 });
    await cancelPendingJobs();
  });

  test("pagamento confirmado conta uma vez mesmo com o evento reprocessado; estorno soma refundsCents", async () => {
    const orgId = await insertOrg({ status: "active", plan: "profissional", updatedAt: NOW });
    const payment = { id: "pay_fake_1", status: "PENDING", value: 497, dueDate: "2026-12-10", billingType: "PIX" };
    await t.run(async (ctx) => {
      await upsertInvoiceFromPayment(ctx, { organizationId: orgId, payment, now: Date.now() });
      await upsertInvoiceFromPayment(ctx, { organizationId: orgId, payment: { ...payment, status: "CONFIRMED" }, now: Date.now() });
      await upsertInvoiceFromPayment(ctx, { organizationId: orgId, payment: { ...payment, status: "CONFIRMED" }, now: Date.now() });
      await upsertInvoiceFromPayment(ctx, { organizationId: orgId, payment: { ...payment, status: "RECEIVED" }, now: Date.now() });
    });
    await runBumpsOnly();
    expect(await dayDoc("2026-12-10")).toMatchObject({ paymentsCount: 1, paymentsCents: 49700, refundsCents: 0 });
    await t.run(async (ctx) => {
      await upsertInvoiceFromPayment(ctx, { organizationId: orgId, payment: { ...payment, status: "REFUNDED" }, now: Date.now() });
      await upsertInvoiceFromPayment(ctx, { organizationId: orgId, payment: { ...payment, status: "REFUNDED" }, now: Date.now() });
    });
    await runBumpsOnly();
    expect(await dayDoc("2026-12-10")).toMatchObject({ paymentsCount: 1, refundsCents: 49700 });
    await cancelPendingJobs();
  });

  test("upsert: paid → pending → paid conta 1 pagamento; refunded → paid → refunded conta 1 estorno", async () => {
    const orgId = await insertOrg({ status: "active", plan: "profissional", updatedAt: NOW });
    const payment = { id: "pay_fake_2", status: "CONFIRMED", value: 197, dueDate: "2026-12-10", billingType: "PIX" };
    const step = (status: string) =>
      t.run(async (ctx) => void (await upsertInvoiceFromPayment(ctx, { organizationId: orgId, payment: { ...payment, status }, now: Date.now() })));
    await step("CONFIRMED");
    await step("PENDING");
    await step("RECEIVED");
    await runBumpsOnly();
    expect(await dayDoc("2026-12-10")).toMatchObject({ paymentsCount: 1, paymentsCents: 19700, refundsCents: 0 });
    await step("REFUNDED");
    await step("RECEIVED");
    await step("REFUNDED");
    await runBumpsOnly();
    expect(await dayDoc("2026-12-10")).toMatchObject({ paymentsCount: 1, paymentsCents: 19700, refundsCents: 19700 });
    const inv = await t.run(async (ctx) => ctx.db.query("billingInvoices").first());
    expect(inv).toMatchObject({ status: "refunded", refundedAt: NOW });
    await cancelPendingJobs();
  });

  test("fatura marcada paga por op (internalSetInvoiceStatus) conta uma vez", async () => {
    const orgId = await insertOrg({ status: "active", plan: "essencial", updatedAt: NOW });
    const invoiceId = await t.run(async (ctx) =>
      ctx.db.insert("billingInvoices", {
        organizationId: orgId,
        source: "manual",
        kind: "subscription",
        description: "Manual",
        amountCents: 19700,
        dueDate: NOW,
        status: "pending",
        createdBy: "ops",
        createdAt: NOW,
        updatedAt: NOW,
      }),
    );
    await t.mutation(internal.billingAsaas.internalSetInvoiceStatus, { invoiceId, status: "paid" });
    await t.mutation(internal.billingAsaas.internalSetInvoiceStatus, { invoiceId, status: "paid" });
    // paid → pending → paid: o `paidAt` já carimbado não conta de novo.
    await t.mutation(internal.billingAsaas.internalSetInvoiceStatus, { invoiceId, status: "pending" });
    await t.mutation(internal.billingAsaas.internalSetInvoiceStatus, { invoiceId, status: "paid" });
    await runBumpsOnly();
    expect(await dayDoc("2026-12-10")).toMatchObject({ paymentsCount: 1, paymentsCents: 19700 });
    // refunded → paid → refunded: um estorno só.
    await t.mutation(internal.billingAsaas.internalSetInvoiceStatus, { invoiceId, status: "refunded" });
    await t.mutation(internal.billingAsaas.internalSetInvoiceStatus, { invoiceId, status: "paid" });
    await t.mutation(internal.billingAsaas.internalSetInvoiceStatus, { invoiceId, status: "refunded" });
    await runBumpsOnly();
    expect(await dayDoc("2026-12-10")).toMatchObject({ paymentsCount: 1, paymentsCents: 19700, refundsCents: 19700 });
    await cancelPendingJobs();
  });

  test("cadastros recontados de users._creationTime (hoje e ontem, SP); idempotente", async () => {
    vi.setSystemTime(Date.UTC(2026, 11, 10, 2, 0)); // 23:00 de 09/12 em SP
    await t.run(async (ctx) => ctx.db.insert("users", { email: "a@x.test" }));
    vi.setSystemTime(NOW);
    await t.run(async (ctx) => {
      await ctx.db.insert("users", { email: "b@x.test" });
      await ctx.db.insert("users", { email: "c@x.test" });
    });
    expect(await t.mutation(internal.platformStats.internalRefreshTodayCounters, {})).toEqual({ today: 2, yesterday: 1 });
    expect(await t.mutation(internal.platformStats.internalRefreshTodayCounters, {})).toEqual({ today: 2, yesterday: 1 });
    expect((await dayDoc("2026-12-10"))?.signups).toBe(2);
    expect((await dayDoc("2026-12-09"))?.signups).toBe(1);
  });
});

describe("fotografia diária", () => {
  test("orgs por status, pagantes e MRR (anual ÷ 12; legacy, VIP, demo e trial fora)", async () => {
    const monthly = await insertOrg({ status: "active", plan: "profissional", updatedAt: NOW });
    const yearly = await insertOrg({ status: "past_due", plan: "escala", updatedAt: NOW });
    const vip = await insertOrg({ status: "active", plan: "escala", quiet: true, updatedAt: NOW });
    const demo = await insertOrg({ status: "active", plan: "essencial", updatedAt: NOW }, { demoMode: true });
    await insertOrg({ status: "legacy", updatedAt: NOW });
    await insertOrg(undefined);
    await insertOrg({ status: "trial", plan: "profissional", trialEndsAt: NOW + DAY, updatedAt: NOW });
    await insertOrg({ status: "canceled", plan: "essencial", updatedAt: NOW });
    await t.run(async (ctx) => {
      const sub = (organizationId: Id<"organizations">, billingCycle: "monthly" | "yearly", chargeCents: number) =>
        ctx.db.insert("orgSubscriptions", { organizationId, billingCycle, chargeCents, createdAt: NOW, updatedAt: NOW });
      await sub(monthly, "monthly", 49700);
      await sub(yearly, "yearly", 997000);
      await sub(vip, "monthly", 99700);
      await sub(demo, "monthly", 19700);
      for (const e of ["u1@x.test", "u2@x.test", "u3@x.test"]) await ctx.db.insert("users", { email: e });
    });
    await t.mutation(internal.platformStats.internalRefreshPlatformSnapshot, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const doc = await dayDoc("2026-12-10");
    expect(doc?.snapshot).toMatchObject({
      totalOrgs: 8,
      totalUsers: 3,
      orgsByStatus: { trial: 1, active: 3, past_due: 1, read_only: 0, canceled: 1, legacy: 2 },
      payingOrgs: 2,
      mrrCents: 49700 + Math.round(997000 / 12),
    });
    expect(doc?.signups).toBe(3);
  });

  test("CRONS_DISABLED: o cron sai sem I/O", async () => {
    vi.stubEnv("CRONS_DISABLED", "1");
    await t.mutation(internal.platformStats.internalRefreshPlatformSnapshot, { fromCron: true });
    expect(await dayDoc("2026-12-10")).toBeNull();
  });
});

describe("ops", () => {
  async function seedHistory() {
    const d1 = NOW - 3 * DAY; // 2026-12-07
    const d2 = NOW - DAY; // 2026-12-09
    vi.setSystemTime(d1);
    const u1 = await t.run(async (ctx) => ctx.db.insert("users", { email: "h1@x.test" }));
    vi.setSystemTime(d2);
    await t.run(async (ctx) => ctx.db.insert("users", { email: "h2@x.test" }));
    vi.setSystemTime(NOW);
    const orgId = await insertOrg({ status: "active", plan: "essencial", updatedAt: NOW }, { createdAt: d1 });
    await t.run(async (ctx) => {
      await ctx.db.insert("trialGrants", { userId: u1, organizationId: orgId, startedAt: d1, endsAt: d1 + 30 * DAY });
      const inv = (
        status: "paid" | "refunded" | "pending",
        paidAt: number | undefined,
        amountCents: number,
        updatedAt = NOW,
        refundedAt?: number,
      ) =>
        ctx.db.insert("billingInvoices", {
          organizationId: orgId,
          source: "asaas",
          kind: "subscription",
          description: "x",
          amountCents,
          dueDate: d1,
          status,
          ...(paidAt !== undefined ? { paidAt } : {}),
          ...(refundedAt !== undefined ? { refundedAt } : {}),
          createdBy: "system",
          createdAt: d1,
          updatedAt,
        });
      await inv("paid", d1, 19700);
      await inv("refunded", d2, 10000, NOW, d2); // estornada no mesmo dia (refundedAt manda, não o updatedAt)
      await inv("refunded", d1, 3000, NOW); // legada sem refundedAt: cai no updatedAt (hoje) e hoje não é escrito
      await inv("pending", undefined, 5000);
      await inv("paid", NOW, 7000); // pago HOJE: fica com os ganchos ao vivo
      // Hoje (SP) já tem contadores ao vivo: o backfill não pode sobrescrever.
      await ctx.db.insert("platformDailyStats", {
        day: "2026-12-10",
        signups: 5,
        orgsCreated: 0,
        trialsStarted: 0,
        subscriptionsActivated: 0,
        subscriptionsCanceled: 0,
        paymentsCount: 2,
        paymentsCents: 123,
        refundsCents: 0,
        updatedAt: NOW - 1,
      });
      // Valor velho num dia sem evento: o backfill zera.
      await ctx.db.insert("platformDailyStats", {
        day: "2026-12-08",
        signups: 9,
        orgsCreated: 9,
        trialsStarted: 0,
        subscriptionsActivated: 4,
        subscriptionsCanceled: 0,
        paymentsCount: 0,
        paymentsCents: 0,
        refundsCents: 0,
        updatedAt: NOW,
      });
    });
  }

  test("backfill: sem doc de hoje, a fase insert não cria o dia corrente", async () => {
    await t.run(async (ctx) => {
      await ctx.db.insert("users", { email: "hoje@x.test" });
    });
    await t.mutation(internal.opsPlatformAdmin.internalBackfillPlatformStats, { dryRun: false });
    await drain();
    expect(await dayDoc("2026-12-10")).toBeNull();
  });

  test("backfill: dry run não grava; real reconstrói; segunda rodada dá o mesmo", async () => {
    await seedHistory();
    const dry = await t.mutation(internal.opsPlatformAdmin.internalBackfillPlatformStats, {});
    expect(dry.dryRun).toBe(true);
    expect(dry.written).toBe(0);
    expect(dry.next?.phase).toBe("orgs");
    expect(await dayDoc("2026-12-07")).toBeNull();

    const run = async () => {
      await t.mutation(internal.opsPlatformAdmin.internalBackfillPlatformStats, { dryRun: false });
      await t.finishAllScheduledFunctions(vi.runAllTimers);
    };
    await run();
    const snap = async () => ({
      d7: await dayDoc("2026-12-07"),
      d8: await dayDoc("2026-12-08"),
      d9: await dayDoc("2026-12-09"),
      d10: await dayDoc("2026-12-10"),
    });
    const first = await snap();
    expect(first.d7).toMatchObject({ signups: 1, orgsCreated: 1, trialsStarted: 1, paymentsCount: 2, paymentsCents: 22700 });
    expect(first.d8).toMatchObject({ signups: 0, orgsCreated: 0, subscriptionsActivated: 4 }); // não reconstruído: intacto
    expect(first.d9).toMatchObject({ signups: 1, paymentsCount: 1, paymentsCents: 10000, refundsCents: 10000 });
    // Hoje intacto (patch e insert pulam o dia corrente de SP).
    expect(first.d10).toMatchObject({ signups: 5, paymentsCount: 2, paymentsCents: 123, refundsCents: 0, updatedAt: NOW - 1 });
    await run();
    const second = await snap();
    for (const k of ["d7", "d8", "d9", "d10"] as const) {
      const { updatedAt: _a, ...a } = first[k]!;
      const { updatedAt: _b, ...b } = second[k]!;
      expect(b, k).toEqual(a);
    }
  });

  test("bootstrap: diagnóstico mascarado por e-mail e por conta; 2 contas = problema; nada é escrito", async () => {
    vi.stubEnv("PLATFORM_ADMIN_EMAILS", "Dono@Exemplo.test, sem-conta@exemplo.test");
    const d1 = NOW - 3 * DAY;
    vi.setSystemTime(d1);
    const legacy = await t.run(async (ctx) => {
      const id = await ctx.db.insert("users", { email: "Dono@Exemplo.test", name: "Variante" });
      await ctx.db.insert("authAccounts", { userId: id, provider: "password", providerAccountId: "Dono@Exemplo.test", secret: "hash-fake" });
      return id;
    });
    vi.setSystemTime(NOW);
    const owner = await t.run(async (ctx) => {
      const id = await ctx.db.insert("users", { email: "dono@exemplo.test", name: "Dono", emailVerificationTime: NOW });
      await ctx.db.insert("authAccounts", { userId: id, provider: "password", providerAccountId: "dono@exemplo.test", secret: "hash-fake" });
      const other = await ctx.db.insert("users", { email: "ana@cliente.test", name: "Ana" });
      await ctx.db.insert("authAccounts", { userId: other, provider: "password", providerAccountId: "ana@cliente.test", secret: "hash-fake" });
      return id;
    });
    const orgId = await insertOrg(undefined);
    await t.run(async (ctx) => {
      const member = (userId: Id<"users">, extra: Partial<Doc<"teamMembers">> = {}) =>
        ctx.db.insert("teamMembers", {
          organizationId: orgId,
          userId,
          name: "X",
          role: "admin",
          type: "human",
          status: "active",
          createdAt: NOW,
          updatedAt: NOW,
          ...extra,
        });
      await member(legacy, { mustChangePassword: true }); // convidado por alguém, nunca trocou a senha
      await member(owner);
    });
    const before = await t.run(async (ctx) => ctx.db.get(legacy));

    const status = await t.query(internal.opsPlatformAdmin.internalPlatformAdminStatus, {});
    expect(status.envConfigured).toBe(true);
    expect(status.entries).toHaveLength(2);
    const [dono, semConta] = status.entries;
    expect(semConta).toEqual({ email: "***@exemplo.test", accounts: 0, problem: false, accountDetails: [] });
    expect(dono).toMatchObject({ email: "***@exemplo.test", accounts: 2, problem: true });
    expect(dono.accountDetails).toEqual(
      expect.arrayContaining([
        { verified: false, createdDay: "2026-12-07", mustChangePassword: true, orgs: 1, isAdminNow: false },
        { verified: true, createdDay: "2026-12-10", mustChangePassword: false, orgs: 1, isAdminNow: true },
      ]),
    );
    const json = JSON.stringify(status);
    expect(json).not.toMatch(/dono@|Dono@|ana@/);
    expect(await t.run(async (ctx) => ctx.db.get(legacy))).toEqual(before);
    expect(await t.run(async (ctx) => ctx.db.query("platformAdminAudit").collect())).toHaveLength(0);
  });
});
