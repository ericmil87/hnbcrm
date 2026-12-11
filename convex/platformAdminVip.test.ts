/// <reference types="vite/client" />
/**
 * Painel /admin: conta VIP (`setVip`/`unsetVip`), "visto recentemente" e as listas com ordem/filtro/busca
 * por índice (Empresas, Usuários, Pagamentos, Testes).
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { PLATFORM_ADMIN_DENIED } from "./lib/platformAdmin";
import { trackT } from "./lib/pendingJobs.test-helper";
import { assertMatchesReturns } from "./lib/assertMatchesValidator.test-helper";
import * as platformAdmin from "./platformAdmin";
import { UNSET_VIP_TRIAL_DAYS, vipBilling, trialAfterVip } from "./lib/vipAccount";
import { TRIAL_EXTENSION_DAYS } from "./lib/trialExtension";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const NOW = Date.UTC(2026, 11, 10, 15, 0, 0);
const DAY = 86_400_000;
const ADMIN_EMAIL = "dono@exemplo.test";
let t: TestConvex<typeof schema>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubEnv("PLATFORM_ADMIN_EMAILS", ADMIN_EMAIL);
  t = trackT(convexTest(schema, modules));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const as = (userId: Id<"users">) => t.withIdentity({ subject: `${userId}|s1` });
const page = (numItems = 20) => ({ numItems, cursor: null as string | null });
type Billing = Doc<"organizations">["billing"];

async function insertOrg(billing: Billing, opts: { name?: string; activatedAt?: number } = {}) {
  return await t.run(async (ctx) =>
    ctx.db.insert("organizations", {
      name: opts.name ?? "Org",
      slug: `org-${Math.random().toString(36).slice(2, 8)}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
      ...(billing ? { billing } : {}),
      ...(opts.activatedAt !== undefined ? { activatedAt: opts.activatedAt } : {}),
      createdAt: NOW,
      updatedAt: NOW,
    }),
  );
}
const insertAdmin = () => t.run(async (ctx) => ctx.db.insert("users", { email: ADMIN_EMAIL, name: "Dono", emailVerificationTime: NOW - 1000 }));
const insertUser = (name: string, email: string) => t.run(async (ctx) => ctx.db.insert("users", { name, email, emailVerificationTime: NOW }));
const billingOf = (id: Id<"organizations">) => t.run(async (ctx) => (await ctx.db.get(id))?.billing);
const subOf = (id: Id<"organizations">) =>
  t.run(async (ctx) => ctx.db.query("orgSubscriptions").withIndex("by_organization", (q) => q.eq("organizationId", id)).first());
const orgAudit = (id: Id<"organizations">) =>
  t.run(async (ctx) => ctx.db.query("auditLogs").withIndex("by_organization_and_created", (q) => q.eq("organizationId", id)).collect());
const adminAudit = () => t.run(async (ctx) => ctx.db.query("platformAdminAudit").collect());
const insertSub = (organizationId: Id<"organizations">, extra: Partial<Doc<"orgSubscriptions">> = {}) =>
  t.run(async (ctx) => ctx.db.insert("orgSubscriptions", { organizationId, createdAt: NOW, updatedAt: NOW, ...extra }));

async function errorOf(p: Promise<unknown>): Promise<{ code?: string; message?: string; raw: unknown; data: Record<string, unknown> }> {
  try {
    await p;
  } catch (e) {
    const raw = (e as { data?: unknown }).data;
    const data = typeof raw === "string" ? (() => { try { return JSON.parse(raw); } catch { return { message: raw }; } })() : ((raw ?? {}) as Record<string, unknown>);
    return { code: data.code as string | undefined, message: data.message as string | undefined, raw, data };
  }
  throw new Error("esperava erro");
}

const paying = (extra: Partial<NonNullable<Billing>> = {}): Billing => ({ status: "active", plan: "profissional", periodStart: NOW - 5 * DAY, updatedAt: NOW, ...extra });

describe("guarda", () => {
  test("anônimo e usuário comum são recusados em tudo que é novo", async () => {
    const org = await insertOrg(paying());
    const plain = await insertUser("Ana", "ana@cliente.test");
    for (const who of [t, as(plain)]) {
      const calls: Array<(c: typeof t) => Promise<unknown>> = [
        (c) => c.mutation(api.platformAdmin.setVip, { organizationId: org, reason: "teste" }),
        (c) => c.mutation(api.platformAdmin.unsetVip, { organizationId: org, plan: "essencial", trialDays: 7, reason: "teste" }),
        (c) => c.query(api.platformAdmin.recentlyOnline, { before: NOW, since: NOW - DAY, paginationOpts: page() }),
        (c) => c.query(api.platformAdmin.listAdminActions, { organizationId: org, paginationOpts: page() }),
        (c) => c.query(api.platformAdmin.listOrganizations, { paginationOpts: page(), search: "ab" }),
        (c) => c.query(api.platformAdmin.listUsers, { paginationOpts: page(), search: "ab" }),
      ];
      for (const call of calls) await expect(call(who as typeof t)).rejects.toThrow(PLATFORM_ADMIN_DENIED);
    }
    expect((await billingOf(org))?.status).toBe("active");
    expect(await adminAudit()).toHaveLength(0);
  });
});

describe("setVip", () => {
  const set = (admin: Id<"users">, organizationId: Id<"organizations">, extra: { acknowledgeLiveSubscription?: boolean; reason?: string } = {}) =>
    as(admin).mutation(api.platformAdmin.setVip, { organizationId, reason: extra.reason ?? "cliente parceiro 11987654321", ...(extra.acknowledgeLiveSubscription !== undefined ? { acknowledgeLiveSubscription: extra.acknowledgeLiveSubscription } : {}) });

  test("org paga sem assinatura no gateway vira legacy + quiet, com audit da org (system) e da plataforma (retrato)", async () => {
    const admin = await insertAdmin();
    const org = await insertOrg(paying({ units: 3, trialExtensions: { count: 1, totalDays: 7, lastAt: NOW - DAY } }));
    const r = await set(admin, org);
    expect(r).toEqual({ organizationId: org, previousStatus: "active", liveSubscription: false, providerLinkDetached: false });
    assertMatchesReturns(r, platformAdmin.setVip);
    const b = await billingOf(org);
    expect(b).toMatchObject({ status: "legacy", quiet: true });
    expect(b?.plan).toBeUndefined();
    expect(b?.units).toBeUndefined();
    const logs = await orgAudit(org);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ severity: "high", actorType: "system", metadata: { kind: "billing", source: "ops" } });
    expect(String(logs[0].metadata?.reason)).not.toContain("parceiro");
    expect((logs[0].changes as { before: { plan: string } }).before.plan).toBe("profissional");
    const pa = await adminAudit();
    expect(pa).toHaveLength(1);
    expect(pa[0]).toMatchObject({ action: "vip.set", targetId: org, actorUserId: admin });
    expect(pa[0].summary).toContain("parceiro");
    expect(pa[0].summary).not.toMatch(/11987654321/);
    const details = JSON.parse(pa[0].details!);
    expect(details.before.billing).toMatchObject({ status: "active", plan: "profissional", units: 3, trialExtensions: { count: 1 } });
  });

  test("já é VIP (legacy + quiet): recusa (duplo clique) sem gravar nada", async () => {
    const admin = await insertAdmin();
    const org = await insertOrg({ status: "legacy", quiet: true, updatedAt: NOW });
    expect((await errorOf(set(admin, org))).code).toBe("already_vip");
    expect(await adminAudit()).toHaveLength(0);
    expect(await orgAudit(org)).toHaveLength(0);
  });

  test("legacy pura (sem quiet ou sem billing) NÃO é VIP: setVip só acrescenta quiet e mantém as datas legadas", async () => {
    const admin = await insertAdmin();
    const plain = await insertOrg({ status: "legacy", legacyNoticeAt: NOW - DAY, legacyUntil: NOW + DAY, updatedAt: NOW });
    const noBilling = await insertOrg(undefined);
    const d1 = await as(admin).query(api.platformAdmin.getOrganization, { organizationId: plain });
    expect(d1?.billing).toMatchObject({ vip: false, legacyPlain: true, canSetVip: true, canUnsetVip: true });
    const d2 = await as(admin).query(api.platformAdmin.getOrganization, { organizationId: noBilling });
    expect(d2?.billing).toMatchObject({ vip: false, legacyPlain: true, canSetVip: true, canUnsetVip: true });
    expect(await set(admin, plain)).toMatchObject({ previousStatus: "legacy", liveSubscription: false });
    expect(await billingOf(plain)).toMatchObject({ status: "legacy", quiet: true, legacyUntil: NOW + DAY });
    expect(await set(admin, noBilling)).toMatchObject({ previousStatus: "none" });
    expect((await as(admin).query(api.platformAdmin.getOrganization, { organizationId: plain }))?.billing).toMatchObject({ vip: true, legacyPlain: false, canSetVip: false, canUnsetVip: true });
  });

  test("legacy com assinatura no gateway (venda pendente): setVip exige o aceite e desvincula", async () => {
    const admin = await insertAdmin();
    const org = await insertOrg({ status: "legacy", updatedAt: NOW });
    await insertSub(org, { providerSubscriptionId: "sub_sale", paymentStatus: "pending", billingProvider: "asaas" });
    expect((await errorOf(set(admin, org))).code).toBe("live_subscription");
    await set(admin, org, { acknowledgeLiveSubscription: true });
    const sub = await subOf(org);
    expect(sub).toMatchObject({ lastProviderSubscriptionId: "sub_sale" });
    expect(sub?.providerSubscriptionId).toBeUndefined();
    expect(sub?.paymentStatus).toBeUndefined();
  });

  test("ida e volta preserva priceLock, overrides e trialExtensions (o teto de 60 dias não se burla)", async () => {
    const admin = await insertAdmin();
    const org = await insertOrg(paying({ priceLock: { kind: "founder", monthlyBrl: 99 }, overrides: { channels: 4 }, trialExtensions: { count: 2, totalDays: 50, lastAt: NOW - DAY } }));
    await set(admin, org);
    expect(await billingOf(org)).toMatchObject({ status: "legacy", quiet: true, priceLock: { kind: "founder" }, overrides: { channels: 4 }, trialExtensions: { totalDays: 50 } });
    await as(admin).mutation(api.platformAdmin.unsetVip, { organizationId: org, plan: "profissional", trialDays: 30, reason: "teste longo" });
    const b = await billingOf(org);
    expect(b).toMatchObject({ status: "trial", priceLock: { kind: "founder" }, overrides: { channels: 4 }, trialExtensions: { totalDays: 50 } });
    // só restam 10 dias de prorrogação: 14 estoura o teto
    await expect(as(admin).mutation(api.platformAdmin.extendTrial, { organizationId: org, days: 14, reason: "tentando burlar" })).rejects.toThrow();
  });

  test("past_due com carência, recusa de cartão e cancelamento agendado: nada disso sobra para depois do VIP", async () => {
    const admin = await insertAdmin();
    const org = await insertOrg(paying({ status: "past_due" }));
    await insertSub(org, {
      providerSubscriptionId: "sub_pd",
      paymentStatus: "overdue",
      graceUntil: NOW + DAY,
      cardIssue: { paymentId: "pay_x", at: NOW },
      cancelAt: NOW + 5 * DAY,
      refundedAt: NOW - 10 * DAY,
    });
    await set(admin, org, { acknowledgeLiveSubscription: true });
    const sub = await subOf(org);
    expect(sub?.paymentStatus).toBeUndefined();
    expect(sub?.graceUntil).toBeUndefined();
    expect(sub?.cardIssue).toBeUndefined();
    expect(sub?.cancelAt).toBeUndefined();
    expect(sub?.refundedAt).toBe(NOW - 10 * DAY); // fica
    expect(sub?.detachedByVipAt).toBe(NOW);
  });

  test("itens pendentes (upgrade, checkout, ajuste) entram no aviso, com ids só para o admin, e os ids vão ao audit da plataforma (nunca ao da org)", async () => {
    const admin = await insertAdmin();
    const org = await insertOrg(paying());
    await insertSub(org, {
      providerSubscriptionId: "sub_main",
      lastProviderSubscriptionId: "sub_older",
      pendingUpgrade: { subscriptionId: "sub_up", plan: "escala", cycle: "monthly", groupsAddon: false, monthlyCents: 100, chargeCents: 100, at: NOW },
      pendingUpgradeSubscriptionId: "sub_up",
      pendingCheckout: { checkoutId: "chk_1", kind: "switch", plan: "profissional", cycle: "monthly", groupsAddon: false, monthlyCents: 100, valueCents: 100, nextDueDate: "2026-12-20", nonce: "n", createdAt: NOW, expiresAt: NOW + DAY },
      pendingCheckoutId: "chk_1",
      pendingAdjustment: { ref: "upg:o:n", method: "invoice", plan: "escala", cycle: "monthly", groupsAddon: false, extraChannels: 0, monthlyCents: 1, chargeCents: 1, amountCents: 500, daysLeft: 3, cycleDays: 30, createdAt: NOW, paymentId: "pay_adj" },
      pendingAdjustmentRef: "upg:o:n",
    });
    const err = await errorOf(set(admin, org));
    expect(err.code).toBe("live_subscription");
    const live = err.data.live as { items: Array<{ kind: string; providerId: string }> };
    expect(live.items.map((i) => [i.kind, i.providerId])).toEqual([
      ["subscription", "sub_main"],
      ["pending_upgrade", "sub_up"],
      ["open_checkout", "chk_1"],
      ["open_adjustment", "pay_adj"],
    ]);
    expect(err.data.manualSteps).toHaveLength(4);
    const info = (await as(admin).query(api.platformAdmin.getOrganization, { organizationId: org }))?.billing.liveSubscriptionInfo;
    expect(info?.items).toHaveLength(4);
    expect(info?.hasPendingPayment).toBe(true);
    await set(admin, org, { acknowledgeLiveSubscription: true });
    const sub = await subOf(org);
    expect(sub).toMatchObject({ lastProviderSubscriptionId: "sub_main" });
    for (const k of ["providerSubscriptionId", "pendingUpgrade", "pendingUpgradeSubscriptionId", "pendingCheckout", "pendingCheckoutId", "pendingAdjustment", "pendingAdjustmentRef"] as const) {
      expect(sub?.[k]).toBeUndefined();
    }
    const details = JSON.parse((await adminAudit())[0].details!);
    expect(details.providerIds).toEqual({ subscription: "sub_main", previousLastSubscription: "sub_older", pendingUpgradeSubscription: "sub_up", checkout: "chk_1", adjustmentRef: "upg:o:n", adjustmentPayment: "pay_adj" });
    const logs = JSON.stringify(await orgAudit(org));
    expect(logs).not.toMatch(/sub_main|sub_up|chk_1|pay_adj|sub_older/);
  });

  test("motivo curto e org inexistente", async () => {
    const admin = await insertAdmin();
    const org = await insertOrg(paying());
    expect((await errorOf(set(admin, org, { reason: " a " }))).code).toBe("reason_required");
    await t.run(async (ctx) => ctx.db.delete(org));
    expect((await errorOf(set(admin, org))).code).toBe("not_found");
  });

  test("assinatura viva: sem aceite lança live_subscription (nada muda); com aceite segue, desfaz o vínculo local e grava o aceite", async () => {
    const admin = await insertAdmin();
    const org = await insertOrg(paying());
    await insertSub(org, {
      billingProvider: "asaas",
      providerCustomerId: "cus_fake1",
      providerSubscriptionId: "sub_fake1",
      billingCycle: "monthly",
      chargeCents: 19900,
      paymentMethod: "card",
      currentPeriodEnd: NOW + 10 * DAY,
      scheduledChange: { plan: "essencial", cycle: "monthly", effectiveAt: NOW + 10 * DAY, chargeCents: 9900 },
    });
    const err = await errorOf(set(admin, org));
    expect(err.code).toBe("live_subscription");
    expect(err.data.live).toMatchObject({ billingStatus: "active", plan: "profissional", billingCycle: "monthly", chargeCents: 19900, paymentMethod: "card", hasPendingPayment: false });
    expect(JSON.stringify(err.data)).not.toMatch(/cus_fake1/);
    expect(JSON.stringify(err.data)).toContain("sub_fake1"); // id do provedor para o super-admin achar no Asaas
    expect((await errorOf(set(admin, org, { acknowledgeLiveSubscription: false }))).code).toBe("live_subscription");
    expect((await billingOf(org))?.status).toBe("active");
    expect(await adminAudit()).toHaveLength(0);

    const r = await set(admin, org, { acknowledgeLiveSubscription: true });
    expect(r).toMatchObject({ liveSubscription: true, providerLinkDetached: true, previousStatus: "active" });
    expect((await billingOf(org))?.status).toBe("legacy");
    const sub = await subOf(org);
    expect(sub?.providerSubscriptionId).toBeUndefined();
    expect(sub?.lastProviderSubscriptionId).toBe("sub_fake1"); // só para casar webhook tardio (viaLast: espelha fatura, nunca muda o status)
    expect(sub?.scheduledChange).toBeUndefined();
    expect(sub?.providerCustomerId).toBe("cus_fake1");
    const pa = await adminAudit();
    expect(pa[0].summary).toContain("aviso aceito");
    const details = JSON.parse(pa[0].details!);
    expect(details).toMatchObject({ liveSubscription: true, acknowledgedLiveSubscription: true, providerLinkDetached: true });
    expect(pa[0].details).not.toMatch(/cus_fake1/);
    expect(details.providerIds.subscription).toBe("sub_fake1");
    // org VIP agora: sem vínculo vivo, as ações trocam
    const detail = await as(admin).query(api.platformAdmin.getOrganization, { organizationId: org });
    expect(detail?.billing).toMatchObject({ vip: true, canSetVip: false, canUnsetVip: true, liveSubscription: false, liveSubscriptionInfo: null });
  });

  test("assinatura apagada pelo app (só lastProviderSubscriptionId) não é viva", async () => {
    const admin = await insertAdmin();
    const org = await insertOrg(paying({ status: "canceled" }));
    await insertSub(org, { lastProviderSubscriptionId: "sub_old" });
    const r = await set(admin, org);
    expect(r).toMatchObject({ liveSubscription: false, providerLinkDetached: false });
    expect((await subOf(org))?.lastProviderSubscriptionId).toBe("sub_old");
  });

  test("modo leitura vira VIP sem travar nada: mensagens agendadas voltam", async () => {
    const admin = await insertAdmin();
    const org = await insertOrg({ status: "read_only", plan: "essencial", trialEndsAt: NOW - 5 * DAY, updatedAt: NOW });
    await set(admin, org);
    expect((await billingOf(org))?.status).toBe("legacy");
  });
});

describe("unsetVip", () => {
  const unset = (admin: Id<"users">, organizationId: Id<"organizations">, plan: "essencial" | "profissional" | "escala" | "empresa" = "profissional", trialDays = 14) =>
    as(admin).mutation(api.platformAdmin.unsetVip, { organizationId, plan, trialDays, reason: "virou cliente pagante em breve" });

  test("legacy vira trial do plano por N dias: período aberto pela porta, quiet some, audit da org e da plataforma", async () => {
    const admin = await insertAdmin();
    const org = await insertOrg({ status: "legacy", quiet: true, legacyNoticeAt: NOW - 30 * DAY, legacyUntil: NOW + 30 * DAY, updatedAt: NOW });
    const r = await unset(admin, org, "escala", 14);
    expect(r).toEqual({ organizationId: org, plan: "escala", trialEndsAt: NOW + 14 * DAY, trialDays: 14 });
    assertMatchesReturns(r, platformAdmin.unsetVip);
    const b = await billingOf(org);
    expect(b).toMatchObject({ status: "trial", plan: "escala", trialEndsAt: NOW + 14 * DAY, periodStart: NOW, trialNotices: [] });
    expect(b?.periodBaseline).toBeDefined();
    expect(b?.quiet).toBeUndefined();
    expect(b?.legacyUntil).toBeUndefined();
    const logs = await orgAudit(org);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ severity: "high", actorType: "system", metadata: { kind: "billing", source: "ops" } });
    const pa = await adminAudit();
    expect(pa[0]).toMatchObject({ action: "vip.unset", targetId: org });
    expect(JSON.parse(pa[0].details!).after).toMatchObject({ status: "trial", plan: "escala", trialDays: 14 });
    // não é cadastro: não entra em trialGrants nem no funil `trialsStarted`
    const grants = await t.run(async (ctx) => ctx.db.query("trialGrants").collect());
    expect(grants).toHaveLength(0);
    // o trial é um trial de verdade: a prorrogação o enxerga e o ciclo VIP pode recomeçar
    const detail = await as(admin).query(api.platformAdmin.getOrganization, { organizationId: org, now: NOW });
    expect(detail?.billing).toMatchObject({ vip: false, canSetVip: true, canUnsetVip: false, canExtend: true });
  });

  test("legacy pura também pode começar um teste (como o dono passa a cobrar uma conta antiga)", async () => {
    const admin = await insertAdmin();
    const org = await insertOrg({ status: "legacy", updatedAt: NOW });
    await unset(admin, org, "essencial", 7);
    expect((await billingOf(org))?.status).toBe("trial");
  });

  test("trial curto já cruza os limiares de aviso (não avisa na hora); empresa leva units", async () => {
    const admin = await insertAdmin();
    const org = await insertOrg({ status: "legacy", updatedAt: NOW });
    await unset(admin, org, "empresa", 3);
    expect(await billingOf(org)).toMatchObject({ plan: "empresa", units: 1, trialNotices: [7, 3] });
  });

  test("preserva só decisões comerciais explícitas (priceLock, overrides)", () => {
    const next = trialAfterVip(
      { status: "legacy", quiet: true, priceLock: { kind: "founder", monthlyBrl: 99 }, overrides: { channels: 4 }, extraChannels: 2, updatedAt: NOW },
      { plan: "essencial", trialDays: 7, now: NOW },
    );
    expect(next).toMatchObject({ priceLock: { kind: "founder" }, overrides: { channels: 4 }, status: "trial" });
    expect(next.extraChannels).toBeUndefined();
    expect(next.quiet).toBeUndefined();
  });

  test("recusas: não é VIP, dias fora da lista, motivo curto, inexistente; sem gravar nada", async () => {
    const admin = await insertAdmin();
    const paid = await insertOrg(paying());
    const vip = await insertOrg({ status: "legacy", quiet: true, updatedAt: NOW });
    expect((await errorOf(unset(admin, paid))).code).toBe("not_legacy");
    expect((await errorOf(unset(admin, vip, "essencial", 10))).code).toBe("bad_days");
    expect((await errorOf(as(admin).mutation(api.platformAdmin.unsetVip, { organizationId: vip, plan: "essencial", trialDays: 7, reason: "" }))).code).toBe("reason_required");
    await unset(admin, vip, "essencial", 7);
    expect((await errorOf(unset(admin, vip, "essencial", 7))).code).toBe("not_legacy"); // duplo clique
    expect(await adminAudit()).toHaveLength(1);
    expect([...UNSET_VIP_TRIAL_DAYS]).toEqual([...TRIAL_EXTENSION_DAYS]);
  });

  test("ida e volta: VIP -> trial -> VIP, e o histórico fica listável por org", async () => {
    const admin = await insertAdmin();
    const org = await insertOrg({ status: "legacy", updatedAt: NOW });
    await unset(admin, org);
    await as(admin).mutation(api.platformAdmin.setVip, { organizationId: org, reason: "voltou a ser VIP" });
    expect(await billingOf(org)).toMatchObject({ status: "legacy", quiet: true });
    const list = await as(admin).query(api.platformAdmin.listAdminActions, { organizationId: org, paginationOpts: page() });
    assertMatchesReturns(list, platformAdmin.listAdminActions);
    expect(list.page.map((r) => r.action).sort()).toEqual(["vip.set", "vip.unset"]);
    expect(list.page[0].actorName).toBe("Dono");
  });

  test("vipBilling é legacy + quiet", () => {
    expect(vipBilling()).toEqual({ status: "legacy", quiet: true });
    expect(vipBilling({ status: "active", plan: "escala", priceLock: { kind: "frozen" }, updatedAt: NOW })).toEqual({ status: "legacy", quiet: true, priceLock: { kind: "frozen" } });
  });
});

describe("recentlyOnline", () => {
  test("janela [since, before) paginada, mais recente primeiro; valida intervalo", async () => {
    const admin = await insertAdmin();
    const ids: Id<"users">[] = [];
    for (let i = 0; i < 4; i++) ids.push(await insertUser(`U${i}`, `u${i}@x.test`));
    const seen = [NOW - 60_000, NOW - 2 * 3600_000, NOW - 30 * 3600_000, NOW - 5 * DAY];
    await t.run(async (ctx) => {
      for (let i = 0; i < 4; i++) await ctx.db.insert("userPresence", { userId: ids[i], area: "painel", lastSeenAt: seen[i] });
    });
    const before = NOW - 3 * 60_000;
    const p1 = await as(admin).query(api.platformAdmin.recentlyOnline, { before, since: NOW - 7 * DAY, paginationOpts: page(2) });
    expect(p1.page.map((r) => r.lastSeenAt)).toEqual([seen[1], seen[2]]); // o de 1 min atrás ainda está "online" (>= before)
    assertMatchesReturns(p1, platformAdmin.recentlyOnline);
    const p2 = await as(admin).query(api.platformAdmin.recentlyOnline, { before, since: NOW - 7 * DAY, paginationOpts: { numItems: 2, cursor: p1.continueCursor } });
    expect(p2.page.map((r) => r.lastSeenAt)).toEqual([seen[3]]);
    expect(p2.isDone).toBe(true);
    const day = await as(admin).query(api.platformAdmin.recentlyOnline, { before, since: NOW - DAY, paginationOpts: page() });
    expect(day.page).toHaveLength(1);
    expect(day.page[0]).toMatchObject({ name: "U1", area: "painel", organizationName: null });
    for (const bad of [{ before, since: before }, { before, since: NOW - 31 * DAY }, { before: NaN, since: 1 }]) {
      await expect(as(admin).query(api.platformAdmin.recentlyOnline, { ...bad, paginationOpts: page() })).rejects.toThrow();
    }
  });
});

describe("listOrganizations: ordem, recortes e busca", () => {
  const list = (admin: Id<"users">, args: Record<string, unknown> = {}) =>
    as(admin).query(api.platformAdmin.listOrganizations, { paginationOpts: page(), ...args } as never);

  test("newest/oldest, VIP, ativação, status e busca por nome", async () => {
    const admin = await insertAdmin();
    const a = await insertOrg({ status: "legacy", quiet: true, updatedAt: NOW }, { name: "Pousada Sol" });
    const plainLegacy = await insertOrg({ status: "legacy", updatedAt: NOW }, { name: "Antiga" });
    const b = await insertOrg(paying(), { name: "Clínica Lua", activatedAt: NOW - 2 * DAY });
    const c = await insertOrg({ status: "trial", plan: "essencial", trialEndsAt: NOW + DAY, updatedAt: NOW }, { name: "Loja Mar", activatedAt: NOW - DAY });
    const ids = (r: { page: { _id: Id<"organizations"> }[] }) => r.page.map((x) => x._id);
    expect(ids(await list(admin))).toEqual([c, b, plainLegacy, a]);
    expect(ids(await list(admin, { sort: "oldest" }))).toEqual([a, plainLegacy, b, c]);
    expect(ids(await list(admin, { vip: true }))).toEqual([a]); // só legacy + quiet
    expect(ids(await list(admin, { status: "legacy" }))).toEqual([plainLegacy, a]); // toda legacy
    expect((await list(admin, { status: "legacy" })).page[0]).toMatchObject({ vip: false, legacyPlain: true, canSetVip: true, canUnsetVip: true });
    expect(ids(await list(admin, { status: "trial" }))).toEqual([c]);
    expect(ids(await list(admin, { activated: true }))).toEqual([c, b]); // ativação mais recente primeiro
    expect(ids(await list(admin, { activated: true, sort: "oldest" }))).toEqual([b, c]);
    expect(ids(await list(admin, { activated: false }))).toEqual([plainLegacy, a]);
    expect(ids(await list(admin, { search: "lua" }))).toEqual([b]);
    const vipList = await list(admin, { vip: true });
    assertMatchesReturns(vipList, platformAdmin.listOrganizations);
    const row = vipList.page[0];
    expect(row).toMatchObject({ vip: true, legacyPlain: false, canSetVip: false, canUnsetVip: true, liveSubscription: false });
    expect((await list(admin, { status: "active" })).page[0]).toMatchObject({ vip: false, legacyPlain: false, canSetVip: true, canUnsetVip: false });
  });

  test("ordem por atividade usa platformOrgActivity; recortes combinados e busca curta são recusados", async () => {
    const admin = await insertAdmin();
    const a = await insertOrg(paying(), { name: "A" });
    const b = await insertOrg(paying(), { name: "B" });
    await insertOrg(paying(), { name: "C" }); // nunca ativa: fora da ordem por atividade
    await t.run(async (ctx) => {
      await ctx.db.insert("platformOrgActivity", { organizationId: a, lastActiveAt: NOW - 3 * DAY, lastActiveDay: "2026-12-07" });
      await ctx.db.insert("platformOrgActivity", { organizationId: b, lastActiveAt: NOW - 1000, lastActiveDay: "2026-12-10" });
    });
    expect((await list(admin, { sort: "activity" })).page.map((x) => x._id)).toEqual([b, a]);
    expect((await errorOf(list(admin, { sort: "activity", vip: true }))).code).toBe("unsupported_combo");
    expect((await errorOf(list(admin, { status: "active", activated: true }))).code).toBe("unsupported_combo");
    expect((await errorOf(list(admin, { search: "x" }))).code).toBe("bad_search");
  });

  test("lista mostra liveSubscription da org com vínculo", async () => {
    const admin = await insertAdmin();
    const org = await insertOrg(paying());
    await insertSub(org, { providerSubscriptionId: "sub_x" });
    expect((await list(admin)).page[0]).toMatchObject({ liveSubscription: true, canSetVip: true });
  });
});

describe("listUsers: ordem e busca", () => {
  test("oldest/newest, busca por nome e e-mail, último acesso por presença", async () => {
    const admin = await insertAdmin();
    const ana = await insertUser("Ana Souza", "ana@cliente.test");
    const bia = await insertUser("Beatriz Lima", "bia@loja.test");
    await t.run(async (ctx) => {
      await ctx.db.insert("userPresence", { userId: bia, area: "painel", lastSeenAt: NOW - 1000 });
      await ctx.db.insert("userPresence", { userId: ana, area: "painel", lastSeenAt: NOW - 3600_000 });
    });
    const q = (args: Record<string, unknown>) => as(admin).query(api.platformAdmin.listUsers, { paginationOpts: page(), ...args } as never);
    expect((await q({ sort: "oldest" })).page[0]._id).toBe(admin);
    expect((await q({})).page[0]._id).toBe(bia);
    expect((await q({ sort: "last_seen" })).page.map((u) => u._id)).toEqual([bia, ana]);
    expect((await q({ search: "beatriz" })).page.map((u) => u._id)).toEqual([bia]);
    const byMail = await q({ search: "ana@cli" }); // prefixo do e-mail
    assertMatchesReturns(byMail, platformAdmin.listUsers);
    expect(byMail.page.map((u) => u._id)).toEqual([ana]);
    expect(byMail.isDone).toBe(true);
    expect((await errorOf(q({ search: "ana", sort: "last_seen" }))).code).toBe("unsupported_combo");
  });
});

describe("listPayments: recortes por índice", () => {
  test("status, forma, status+forma, org, ordem por pagamento e combinações recusadas", async () => {
    const admin = await insertAdmin();
    const o1 = await insertOrg(paying(), { name: "Um" });
    const o2 = await insertOrg(paying(), { name: "Dois" });
    const inv = (organizationId: Id<"organizations">, status: Doc<"billingInvoices">["status"], paymentMethod: "pix" | "card", paidAt?: number, dueDate = NOW) =>
      t.run(async (ctx) =>
        ctx.db.insert("billingInvoices", {
          organizationId, source: "asaas", kind: "subscription", description: "x", amountCents: 100, dueDate, status, paymentMethod,
          ...(paidAt !== undefined ? { paidAt } : {}), createdBy: "system", createdAt: NOW, updatedAt: NOW,
        }),
      );
    const i1 = await inv(o1, "paid", "pix", NOW - 5 * DAY, NOW - 6 * DAY);
    const i2 = await inv(o1, "paid", "card", NOW - DAY, NOW - 2 * DAY);
    const i3 = await inv(o2, "pending", "pix");
    const q = (args: Record<string, unknown>) => as(admin).query(api.platformAdmin.listPayments, { paginationOpts: page(), ...args } as never);
    const ids = (r: { page: { _id: Id<"billingInvoices"> }[] }) => r.page.map((x) => x._id);
    expect(ids(await q({}))).toEqual([i3, i2, i1]);
    expect(ids(await q({ status: "paid" }))).toEqual([i2, i1]);
    expect(ids(await q({ method: "pix" }))).toEqual([i3, i1]);
    expect(ids(await q({ status: "paid", method: "pix" }))).toEqual([i1]);
    expect(ids(await q({ organizationId: o2 }))).toEqual([i3]);
    expect(ids(await q({ organizationId: o1 }))).toEqual([i2, i1]); // por vencimento, mais novo primeiro
    expect(ids(await q({ status: "paid", sort: "paid" }))).toEqual([i2, i1]);
    expect((await errorOf(q({ organizationId: o1, status: "paid" }))).code).toBe("unsupported_combo");
    expect((await errorOf(q({ sort: "paid" }))).code).toBe("unsupported_combo");
  });
});

describe("listTrials: ordem pelo fim do teste", () => {
  test("end_asc / end_desc em todos os baldes, sem mudar o padrão", async () => {
    const admin = await insertAdmin();
    const trial = (d: number) => insertOrg({ status: "trial", plan: "profissional", trialEndsAt: NOW + d * DAY, updatedAt: NOW }, { name: `T${d}` });
    const t2 = await trial(2);
    const t20 = await trial(20);
    const t5 = await trial(5);
    const q = (args: Record<string, unknown>) => as(admin).query(api.platformAdmin.listTrials, { now: NOW, paginationOpts: page(), ...args } as never);
    const ids = (r: { page: { _id: Id<"organizations"> }[] }) => r.page.map((x) => x._id);
    expect(ids(await q({ bucket: "active" }))).toEqual([t2, t5, t20]);
    expect(ids(await q({ bucket: "active", sort: "end_desc" }))).toEqual([t20, t5, t2]);
    expect(ids(await q({ bucket: "expiring", sort: "end_desc" }))).toEqual([t5, t2]);
    expect(ids(await q({ bucket: "expiring", sort: "end_asc" }))).toEqual([t2, t5]);
    const e1 = await insertOrg({ status: "read_only", plan: "profissional", trialEndsAt: NOW - 9 * DAY, updatedAt: NOW });
    const e2 = await insertOrg({ status: "read_only", plan: "profissional", trialEndsAt: NOW - 2 * DAY, updatedAt: NOW });
    expect(ids(await q({ bucket: "expired", sort: "end_asc" }))).toEqual([e1, e2]);
    expect(ids(await q({ bucket: "past_due", sort: "end_desc" }))).toEqual([]);
  });
});
