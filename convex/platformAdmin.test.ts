/// <reference types="vite/client" />
/**
 * Painel /admin da plataforma: guarda (`requirePlatformAdmin`) em todas as queries, `me` que
 * nunca lança, e o que cada query devolve (sem documento/CPF/CNPJ, telefone, endereço, cartão
 * nem `changes` de audit).
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { PLATFORM_ADMIN_DENIED } from "./lib/platformAdmin";
import { hashEmailVerificationCode } from "./lib/emailVerification";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const NOW = Date.UTC(2026, 11, 10, 15, 0, 0);
const ADMIN_EMAIL = "dono@exemplo.test";
const PLANTED = { document: "12345678909", billingEmail: "financeiro@cliente.test", phone: "11987654321" };

let t: TestConvex<typeof schema>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubEnv("PLATFORM_ADMIN_EMAILS", `${ADMIN_EMAIL}, outro-admin@exemplo.test`);
  t = convexTest(schema, modules);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

async function seed() {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const adminId = await ctx.db.insert("users", { email: ADMIN_EMAIL, name: "Dono", emailVerificationTime: now - 1000 });
    const unverifiedAdminId = await ctx.db.insert("users", { email: "outro-admin@exemplo.test", name: "Sem confirmar" });
    const plainId = await ctx.db.insert("users", { email: "ana@cliente.test", name: "Ana", emailVerificationTime: now });

    const orgId = await ctx.db.insert("organizations", {
      name: "Pousada Sol",
      slug: "pousada-sol",
      settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
      billing: { status: "active", plan: "profissional", periodStart: now - 5 * 86_400_000, updatedAt: now },
      createdAt: now - 10 * 86_400_000,
      updatedAt: now,
    });
    const trialOrgId = await ctx.db.insert("organizations", {
      name: "Loja Teste",
      slug: "loja-teste",
      settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
      billing: { status: "trial", plan: "profissional", trialEndsAt: now + 20 * 86_400_000, updatedAt: now },
      createdAt: now - 86_400_000,
      updatedAt: now,
    });
    const memberId = await ctx.db.insert("teamMembers", {
      organizationId: orgId,
      userId: plainId,
      name: "Ana",
      email: "ana@cliente.test",
      role: "admin",
      type: "human",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.patch(orgId, { createdByMemberId: memberId });
    await ctx.db.insert("teamMembers", {
      organizationId: orgId,
      name: "Atendente IA",
      role: "ai",
      type: "ai",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("orgSubscriptions", {
      organizationId: orgId,
      billingCycle: "monthly",
      chargeCents: 49700,
      paymentStatus: "ok",
      billingProvider: "asaas",
      providerSubscriptionId: "sub_fake_1",
      billingDocument: PLANTED.document,
      billingEmail: PLANTED.billingEmail,
      billingPhone: PLANTED.phone,
      cardLast4: "4242",
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("billingInvoices", {
      organizationId: orgId,
      source: "asaas",
      kind: "subscription",
      description: "Assinatura HNBCRM",
      amountCents: 49700,
      dueDate: now - 86_400_000,
      status: "paid",
      paidAt: now - 86_400_000,
      paymentMethod: "pix",
      createdBy: "system",
      createdAt: now - 2 * 86_400_000,
      updatedAt: now,
    });
    await ctx.db.insert("billingInvoices", {
      organizationId: trialOrgId,
      source: "asaas",
      kind: "subscription",
      description: "Assinatura HNBCRM",
      amountCents: 19700,
      dueDate: now,
      status: "pending",
      createdBy: "system",
      createdAt: now - 1000,
      updatedAt: now,
    });
    await ctx.db.insert("auditLogs", {
      organizationId: orgId,
      entityType: "lead",
      entityId: "x",
      action: "update",
      actorId: memberId,
      actorType: "human",
      changes: { before: { phone: PLANTED.phone }, after: { phone: "11900000000" } },
      description: `Telefone trocado para ${PLANTED.phone} (cliente@x.test)`,
      severity: "low",
      createdAt: now - 1000,
    });
    await ctx.db.insert("userPresence", { userId: plainId, organizationId: orgId, area: "entrada", lastSeenAt: now - 30_000 });
    await ctx.db.insert("platformDailyStats", {
      day: "2026-12-09",
      signups: 2,
      orgsCreated: 1,
      trialsStarted: 1,
      subscriptionsActivated: 0,
      subscriptionsCanceled: 0,
      paymentsCount: 1,
      paymentsCents: 49700,
      refundsCents: 0,
      snapshot: {
        at: now - 86_400_000,
        totalUsers: 3,
        totalOrgs: 2,
        orgsByStatus: { trial: 1, active: 1, past_due: 0, read_only: 0, canceled: 0, legacy: 0 },
        payingOrgs: 1,
        mrrCents: 49700,
      },
      updatedAt: now,
    });
    await ctx.db.insert("platformDailyStats", {
      day: "2026-12-10",
      signups: 1,
      orgsCreated: 0,
      trialsStarted: 0,
      subscriptionsActivated: 1,
      subscriptionsCanceled: 0,
      paymentsCount: 0,
      paymentsCents: 0,
      refundsCents: 0,
      ticketsOpened: 2,
      updatedAt: now,
    });
    return { adminId, unverifiedAdminId, plainId, orgId, trialOrgId, memberId };
  });
}

const as = (userId: Id<"users">) => t.withIdentity({ subject: `${userId}|s1` });
const page = { numItems: 20, cursor: null };

describe("guarda", () => {
  test("me: anônimo, comum e e-mail não confirmado = false; super-admin = true; needsEmailVerification só p/ allowlist sem confirmação", async () => {
    const s = await seed();
    const no = { isAdmin: false, needsEmailVerification: false };
    expect(await t.query(api.platformAdmin.me, {})).toEqual(no);
    expect(await as(s.plainId).query(api.platformAdmin.me, {})).toEqual(no);
    expect(await as(s.unverifiedAdminId).query(api.platformAdmin.me, {})).toEqual({ isAdmin: false, needsEmailVerification: true });
    expect(await as(s.adminId).query(api.platformAdmin.me, {})).toEqual({ isAdmin: true, needsEmailVerification: false });
    // Comum sem confirmação continua false/false (não vaza quem está na allowlist).
    const plainUnverified = await t.run(async (ctx) => ctx.db.insert("users", { email: "bia@cliente.test", name: "Bia" }));
    expect(await as(plainUnverified).query(api.platformAdmin.me, {})).toEqual(no);
    // Usuário apagado com sessão ainda válida: não lança.
    await t.run(async (ctx) => ctx.db.delete(plainUnverified));
    expect(await as(plainUnverified).query(api.platformAdmin.me, {})).toEqual(no);
  });

  test("conta criada por terceiro p/ e-mail da allowlist não é admin; nenhuma op a promove; só o código do e-mail", async () => {
    vi.stubEnv("EMAIL_CODE_PEPPER", "fake-pepper-para-teste");
    const s = await seed();
    // Terceiro cadastra o endereço do dono antes dele (sem acesso à caixa de e-mail).
    const intruder = await t.run(async (ctx) => {
      await ctx.db.delete(s.unverifiedAdminId);
      const id = await ctx.db.insert("users", { email: "Outro-Admin@Exemplo.test", name: "Intruso" });
      await ctx.db.insert("authAccounts", { userId: id, provider: "password", providerAccountId: "outro-admin@exemplo.test" });
      return id;
    });
    const me = as(intruder);
    expect(await me.query(api.platformAdmin.me, {})).toEqual({ isAdmin: false, needsEmailVerification: true });
    await expect(me.query(api.platformAdmin.overview, { days: 30 })).rejects.toThrow(PLATFORM_ADMIN_DENIED);

    // As ops do módulo só diagnosticam/recontam: rodar todas não confirma o e-mail.
    const ops = await import("./opsPlatformAdmin");
    expect(Object.keys(ops).sort()).toEqual(["internalBackfillFirstAiAttendance", "internalBackfillPlatformStats", "internalPlatformAdminStatus", "internalRecomputeFeatureUsage"]);
    const status = await t.query(internal.opsPlatformAdmin.internalPlatformAdminStatus, {});
    expect(status.entries.find((e) => e.email === "***@exemplo.test" && e.accounts === 1 && !e.accountDetails[0].verified)).toBeDefined();
    await t.mutation(internal.opsPlatformAdmin.internalBackfillPlatformStats, { dryRun: false });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await t.run(async (ctx) => ctx.db.get(intruder)))?.emailVerificationTime).toBeUndefined();
    expect(await me.query(api.platformAdmin.me, {})).toEqual({ isAdmin: false, needsEmailVerification: true });

    // O código vai para a CAIXA do endereço: palpite errado não promove.
    await t.run(async (ctx) =>
      ctx.db.insert("emailVerificationCodes", {
        userId: intruder,
        codeHash: await hashEmailVerificationCode(intruder, "outro-admin@exemplo.test", "424242"),
        expiresAt: NOW + 60_000,
        attempts: 0,
        createdAt: NOW,
      }),
    );
    expect(await me.mutation(api.emailVerification.confirmEmailVerificationCode, { code: "111111" })).toMatchObject({ verified: false });
    expect((await me.query(api.platformAdmin.me, {})).isAdmin).toBe(false);
    // Só quem lê a caixa (o dono) confirma; aí sim vira admin.
    expect(await me.mutation(api.emailVerification.confirmEmailVerificationCode, { code: "424242" })).toEqual({ verified: true });
    expect(await me.query(api.platformAdmin.me, {})).toEqual({ isAdmin: true, needsEmailVerification: false });
  });

  test("sem a env ninguém é super-admin", async () => {
    const s = await seed();
    vi.stubEnv("PLATFORM_ADMIN_EMAILS", "");
    expect(await as(s.adminId).query(api.platformAdmin.me, {})).toEqual({ isAdmin: false, needsEmailVerification: false });
    await expect(as(s.adminId).query(api.platformAdmin.overview, { days: 30 })).rejects.toThrow(PLATFORM_ADMIN_DENIED);
  });

  test("toda query recusa anônimo, comum e não confirmado; aceita o super-admin", async () => {
    const s = await seed();
    const calls: Array<[string, (c: ReturnType<typeof as> | typeof t) => Promise<unknown>]> = [
      ["overview", (c) => c.query(api.platformAdmin.overview, { days: 30 })],
      ["listOrganizations", (c) => c.query(api.platformAdmin.listOrganizations, { paginationOpts: page })],
      ["getOrganization", (c) => c.query(api.platformAdmin.getOrganization, { organizationId: s.orgId })],
      ["listOrgActivity", (c) => c.query(api.platformAdmin.listOrgActivity, { organizationId: s.orgId, paginationOpts: page })],
      ["listUsers", (c) => c.query(api.platformAdmin.listUsers, { paginationOpts: page })],
      ["listPayments", (c) => c.query(api.platformAdmin.listPayments, { paginationOpts: page })],
      ["listWebhookFailures", (c) => c.query(api.platformAdmin.listWebhookFailures, {})],
      ["onlineNow", (c) => c.query(api.platformAdmin.onlineNow, { since: NOW - 300_000 })],
    ];
    for (const [name, call] of calls) {
      for (const who of [t, as(s.plainId), as(s.unverifiedAdminId)]) {
        await expect(call(who), name).rejects.toThrow(PLATFORM_ADMIN_DENIED);
      }
      await expect(call(as(s.adminId)), name).resolves.toBeDefined();
    }
  });
});

describe("queries", () => {
  test("overview: dias em ordem crescente, teto/piso de days, fotografia mais recente", async () => {
    const s = await seed();
    const r = await as(s.adminId).query(api.platformAdmin.overview, { days: 1 });
    expect(r.days.map((d) => d.day)).toEqual(["2026-12-09", "2026-12-10"]);
    expect(r.days[1]).toMatchObject({ signups: 1, subscriptionsActivated: 1, ticketsOpened: 2 });
    expect(r.days[0].ticketsOpened).toBe(0);
    expect(r.snapshot).toMatchObject({ day: "2026-12-09", mrrCents: 49700, payingOrgs: 1 });
    const big = await as(s.adminId).query(api.platformAdmin.overview, { days: 10_000 });
    expect(big.days).toHaveLength(2);
  });

  test("listOrganizations: mais nova primeiro, filtro por status, dono e membros humanos", async () => {
    const s = await seed();
    const all = await as(s.adminId).query(api.platformAdmin.listOrganizations, { paginationOpts: page });
    expect(all.page.map((o) => o.name)).toEqual(["Loja Teste", "Pousada Sol"]);
    const sol = all.page[1];
    expect(sol).toMatchObject({ status: "active", plan: "profissional", memberCount: 1, memberCountCapped: false, trialEndsAt: null });
    expect(sol.owner).toEqual({ name: "Ana", email: "ana@cliente.test" });
    expect(sol.lastActivityAt).toBe(NOW - 1000);
    expect(all.page[0].trialEndsAt).toBe(NOW + 20 * 86_400_000);
    const trials = await as(s.adminId).query(api.platformAdmin.listOrganizations, { paginationOpts: page, status: "trial" });
    expect(trials.page.map((o) => o._id)).toEqual([s.trialOrgId]);
    await expect(
      as(s.adminId).query(api.platformAdmin.listOrganizations, { paginationOpts: { numItems: 51, cursor: null } }),
    ).rejects.toThrow(/Tamanho de página/);
  });

  test("getOrganization: resumo sem documento, e-mail/telefone de cobrança, cartão nem ids do provedor", async () => {
    const s = await seed();
    const r = await as(s.adminId).query(api.platformAdmin.getOrganization, { organizationId: s.orgId });
    expect(r).not.toBeNull();
    expect(r!.subscription).toMatchObject({ billingCycle: "monthly", chargeCents: 49700, paymentStatus: "ok", hasProviderSubscription: true });
    expect(r!.members.find((m) => m.type === "human")).toMatchObject({ name: "Ana", lastSeenAt: NOW - 30_000, removed: false });
    expect(r!.invoices).toHaveLength(1);
    // Única exceção deliberada: o id da assinatura viva só dentro de `liveSubscriptionInfo.items[].providerId`
    // (o super-admin cancela à mão no Asaas ao ligar o VIP); em qualquer outro lugar do detalhe, nunca.
    expect(r!.billing.liveSubscriptionInfo?.items[0].providerId).toBe("sub_fake_1");
    const json = JSON.stringify({ ...r, billing: { ...r!.billing, liveSubscriptionInfo: null } });
    for (const secret of [PLANTED.document, PLANTED.billingEmail, PLANTED.phone, "4242", "sub_fake_1"]) {
      expect(json, secret).not.toContain(secret);
    }
    expect(JSON.stringify(r)).not.toMatch(/4242|financeiro@cliente/);
  });

  test("getOrganization: org inexistente = null", async () => {
    const s = await seed();
    await t.run(async (ctx) => ctx.db.delete(s.trialOrgId));
    expect(await as(s.adminId).query(api.platformAdmin.getOrganization, { organizationId: s.trialOrgId })).toBeNull();
  });

  test("listOrgActivity: sem changes nem descrição (sempre null), nome do ator", async () => {
    const s = await seed();
    const r = await as(s.adminId).query(api.platformAdmin.listOrgActivity, { organizationId: s.orgId, paginationOpts: page });
    expect(r.page).toHaveLength(1);
    expect(r.page[0].actorName).toBe("Ana");
    expect(r.page[0]).not.toHaveProperty("changes");
    expect(r.page[0].description).toBeNull();
    const json = JSON.stringify(r);
    expect(json).not.toContain(PLANTED.phone);
    expect(json).not.toContain("cliente@x.test");
  });

  test("listUsers: mais novo primeiro, confirmado, orgs e último acesso", async () => {
    const s = await seed();
    const r = await as(s.adminId).query(api.platformAdmin.listUsers, { paginationOpts: page });
    expect(r.page.map((u) => u.email)).toEqual(["ana@cliente.test", "outro-admin@exemplo.test", ADMIN_EMAIL]);
    expect(r.page[0]).toMatchObject({ verified: true, lastSeenAt: NOW - 30_000 });
    expect(r.page[0].organizations).toEqual([{ _id: s.orgId, name: "Pousada Sol", role: "admin", removed: false }]);
    expect(r.page[1].verified).toBe(false);
  });

  test("listPayments: todas as orgs, mais nova primeiro, filtro por status", async () => {
    const s = await seed();
    const r = await as(s.adminId).query(api.platformAdmin.listPayments, { paginationOpts: page });
    expect(r.page.map((p) => p.organizationName)).toEqual(["Loja Teste", "Pousada Sol"]);
    const paid = await as(s.adminId).query(api.platformAdmin.listPayments, { paginationOpts: page, status: "paid" });
    expect(paid.page).toHaveLength(1);
    expect(paid.page[0]).toMatchObject({ amountCents: 49700, paymentMethod: "pix", organizationId: s.orgId });
  });

  test("listWebhookFailures: só failed, mais novos primeiro", async () => {
    const s = await seed();
    await t.run(async (ctx) => {
      for (const [i, status] of (["failed", "processed", "failed"] as const).entries()) {
        await ctx.db.insert("billingWebhookEvents", {
          provider: "asaas",
          eventId: `evt_${i}`,
          event: "PAYMENT_CONFIRMED",
          organizationId: s.orgId,
          receivedAt: NOW - (10 - i) * 1000,
          status,
          attempts: 5,
          error: "falha ao reler",
        });
      }
    });
    const r = await as(s.adminId).query(api.platformAdmin.listWebhookFailures, { limit: 10 });
    expect(r).toHaveLength(2);
    expect(r[0].receivedAt).toBeGreaterThan(r[1].receivedAt);
    expect(r[0].organizationName).toBe("Pousada Sol");
  });

  test("onlineNow: desde `since`, com nomes; recusa janela > 24 h", async () => {
    const s = await seed();
    const r = await as(s.adminId).query(api.platformAdmin.onlineNow, { since: NOW - 60_000 });
    expect(r).toEqual([
      {
        userId: s.plainId,
        name: "Ana",
        email: "ana@cliente.test",
        organizationId: s.orgId,
        organizationName: "Pousada Sol",
        area: "entrada",
        lastSeenAt: NOW - 30_000,
      },
    ]);
    expect(await as(s.adminId).query(api.platformAdmin.onlineNow, { since: NOW })).toEqual([]);
    await expect(as(s.adminId).query(api.platformAdmin.onlineNow, { since: NOW - 25 * 3_600_000 })).rejects.toThrow(/24 horas/);
    await expect(as(s.adminId).query(api.platformAdmin.onlineNow, { since: Number.NaN })).rejects.toThrow();
  });
});
