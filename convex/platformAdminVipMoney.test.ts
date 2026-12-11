/// <reference types="vite/client" />
/**
 * VIP do /admin e dinheiro: o que o webhook do Asaas faz DEPOIS de `setVip` (a org nunca volta a
 * `active` sozinha, a fatura é espelhada, cartão sem `externalReference` também resolve), `unsetVip`
 * a partir de atraso/cancelamento agendado e a trava da purga.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { trackT } from "./lib/pendingJobs.test-helper";
import { serializeAdminDetails } from "./lib/platformAdmin";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const NOW = Date.UTC(2026, 11, 10, 15, 0, 0);
const DAY = 86_400_000;
const TOKEN = "token-do-webhook-fake-com-mais-de-32-caracteres";
const ADMIN_EMAIL = "dono@exemplo.test";
const DEPLOY = "test-deploy-123";
vi.setConfig({ testTimeout: 30_000 }); // 1º teste do arquivo estourava 5 s sob carga
let t: TestConvex<typeof schema>;
let payment: { status: string; value: number; dueDate: string; subscription: string | null; customer: string; externalReference: string | null };
let eventCounter = 0;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubEnv("PLATFORM_ADMIN_EMAILS", ADMIN_EMAIL);
  vi.stubEnv("ASAAS_API_KEY", "$aact_test_fake");
  vi.stubEnv("ASAAS_WEBHOOK_TOKEN", TOKEN);
  vi.stubEnv("CONVEX_SITE_URL", `https://${DEPLOY}.convex.site`);
  t = trackT(convexTest(schema, modules));
  eventCounter = 0;
  payment = { status: "RECEIVED", value: 497, dueDate: "2026-12-10", subscription: null, customer: "cus_1", externalReference: null };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const path = decodeURIComponent(new URL(url).pathname.replace("/v3", ""));
      if (path.startsWith("/payments/")) {
        return new Response(JSON.stringify({ id: path.split("/")[2], billingType: "PIX", invoiceUrl: "https://www.asaas.com/i/x", description: "HNBCRM · plano Profissional", ...payment }), { status: 200 });
      }
      if (path.startsWith("/subscriptions/")) {
        return new Response(JSON.stringify({ id: path.split("/")[2], customer: "cus_1", externalReference: payment.externalReference, status: "ACTIVE", nextDueDate: "2027-01-10", value: payment.value, cycle: "MONTHLY" }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const as = (userId: Id<"users">) => t.withIdentity({ subject: `${userId}|s1` });
const insertAdmin = () => t.run(async (ctx) => ctx.db.insert("users", { email: ADMIN_EMAIL, name: "Dono", emailVerificationTime: NOW - 1000 }));
type Billing = Doc<"organizations">["billing"];

async function seedOrg(billing: Billing, sub: Partial<Doc<"orgSubscriptions">>) {
  return await t.run(async (ctx) => {
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org VIP",
      slug: `org-vip-${Math.random().toString(36).slice(2, 8)}`,
      settings: { timezone: "UTC", currency: "BRL" },
      billing,
      createdAt: NOW,
      updatedAt: NOW,
    });
    const userId = await ctx.db.insert("users", { email: "cliente@acme.test" });
    await ctx.db.insert("teamMembers", { organizationId, userId, name: "Cli", role: "admin", type: "human", status: "active", createdAt: NOW, updatedAt: NOW });
    await ctx.db.insert("orgSubscriptions", { organizationId, billingProvider: "asaas", providerCustomerId: "cus_1", billingCycle: "monthly", createdAt: NOW, updatedAt: NOW, ...sub });
    return organizationId;
  });
}
const paid = (extra: Partial<NonNullable<Billing>> = {}): NonNullable<Billing> => ({ status: "active", plan: "profissional", periodStart: NOW - 5 * DAY, updatedAt: NOW, ...extra });
const orgOf = (id: Id<"organizations">) => t.run((ctx) => ctx.db.get(id));
const subOf = (id: Id<"organizations">) => t.run((ctx) => ctx.db.query("orgSubscriptions").withIndex("by_organization", (q) => q.eq("organizationId", id)).first());
const invoices = (id: Id<"organizations">) => t.run((ctx) => ctx.db.query("billingInvoices").withIndex("by_organization_and_due_date", (q) => q.eq("organizationId", id)).collect());
const webhookEvents = () => t.run((ctx) => ctx.db.query("billingWebhookEvents").collect());

async function vip(admin: Id<"users">, organizationId: Id<"organizations">) {
  await as(admin).mutation(api.platformAdmin.setVip, { organizationId, reason: "cliente especial", acknowledgeLiveSubscription: true });
}
async function confirm(subscription: string, paymentId = "pay_1") {
  payment.subscription = subscription;
  const res = await t.fetch("/webhooks/asaas", {
    method: "POST",
    headers: { "Content-Type": "application/json", "asaas-access-token": TOKEN },
    body: JSON.stringify({ id: `evt_${++eventCounter}`, event: "PAYMENT_CONFIRMED", payment: { id: paymentId, subscription } }),
  });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  return res;
}

describe("webhook depois do VIP", () => {
  test("assinatura por fatura (com externalReference): PAYMENT_CONFIRMED espelha a fatura e a org continua VIP", async () => {
    const admin = await insertAdmin();
    const org = await seedOrg(paid(), { providerSubscriptionId: "sub_inv", currentPeriodEnd: NOW + 5 * DAY });
    await vip(admin, org);
    payment.externalReference = org;
    await confirm("sub_inv");
    expect((await orgOf(org))?.billing).toMatchObject({ status: "legacy", quiet: true });
    expect((await orgOf(org))?.billing?.plan).toBeUndefined();
    const inv = await invoices(org);
    expect(inv).toHaveLength(1);
    expect(inv[0].status).toBe("paid");
    expect((await subOf(org))?.providerSubscriptionId).toBeUndefined();
  });

  test("assinatura de CARTÃO (sem externalReference): resolve pelo lastProviderSubscriptionId, espelha a fatura, segue legacy", async () => {
    const admin = await insertAdmin();
    const org = await seedOrg(paid(), { providerSubscriptionId: "sub_card", paymentMethod: "card" });
    await vip(admin, org);
    payment.externalReference = null;
    await confirm("sub_card");
    expect((await orgOf(org))?.billing?.status).toBe("legacy");
    expect(await invoices(org)).toHaveLength(1);
    const ev = await webhookEvents();
    expect(ev[0].status).toBe("processed");
  });

  test("legacy com venda pendente (id gravado): o 1º pagamento NÃO a leva a active depois do VIP", async () => {
    const admin = await insertAdmin();
    const org = await seedOrg({ status: "legacy", updatedAt: NOW }, { providerSubscriptionId: "sub_sale", pendingPlanChange: { plan: "profissional", at: NOW } });
    await vip(admin, org);
    payment.externalReference = org;
    await confirm("sub_sale");
    expect((await orgOf(org))?.billing).toMatchObject({ status: "legacy", quiet: true });
  });

  test("sem o desvínculo o risco é real (controle): legacy + id gravado + pagamento confirmado vira active", async () => {
    const org = await seedOrg({ status: "legacy", quiet: true, updatedAt: NOW }, { providerSubscriptionId: "sub_sale", pendingPlanChange: { plan: "profissional", at: NOW } });
    payment.externalReference = org;
    await confirm("sub_sale");
    expect((await orgOf(org))?.billing?.status).toBe("active");
  });

  test("assinatura NOVA de upgrade pendente: seu pagamento não muda a org (ignorado, sem fatura); o id ficou só no audit da plataforma", async () => {
    const admin = await insertAdmin();
    const org = await seedOrg(paid(), {
      providerSubscriptionId: "sub_old",
      pendingUpgrade: { subscriptionId: "sub_new", plan: "escala", cycle: "monthly", groupsAddon: false, monthlyCents: 100, chargeCents: 100, at: NOW },
      pendingUpgradeSubscriptionId: "sub_new",
    });
    await vip(admin, org);
    payment.externalReference = org;
    await confirm("sub_new");
    expect((await orgOf(org))?.billing).toMatchObject({ status: "legacy", quiet: true });
    expect((await orgOf(org))?.billing?.plan).toBeUndefined();
    expect(await invoices(org)).toHaveLength(0);
    expect((await webhookEvents())[0].status).toBe("ignored");
    const audit = await t.run((ctx) => ctx.db.query("platformAdminAudit").collect());
    expect(JSON.parse(audit[0].details!).providerIds.pendingUpgradeSubscription).toBe("sub_new");
  });
});

describe("sair do VIP depois de atraso e cancelamento agendado", () => {
  test("past_due + cancelAt -> VIP -> unsetVip: a assinatura não mostra atraso nem cancelamento", async () => {
    const admin = await insertAdmin();
    const org = await seedOrg(paid({ status: "past_due" }), {
      providerSubscriptionId: "sub_pd",
      paymentStatus: "overdue",
      graceUntil: NOW + DAY,
      cancelAt: NOW + 3 * DAY,
      cardIssue: { paymentId: "pay_r", at: NOW },
    });
    await vip(admin, org);
    await as(admin).mutation(api.platformAdmin.unsetVip, { organizationId: org, plan: "essencial", trialDays: 7, reason: "voltando a testar" });
    const sub = await subOf(org);
    expect(sub?.paymentStatus).toBeUndefined();
    expect(sub?.cancelAt).toBeUndefined();
    expect(sub?.cardIssue).toBeUndefined();
    expect(sub?.graceUntil).toBeUndefined();
    expect((await orgOf(org))?.billing?.status).toBe("trial");
  });
});

describe("purga", () => {
  test("org cancelada cuja assinatura foi desvinculada pelo VIP não é purgada (cancele no Asaas antes)", async () => {
    const admin = await insertAdmin();
    const org = await seedOrg(paid(), { providerSubscriptionId: "sub_p" });
    await vip(admin, org);
    await t.run(async (ctx) => {
      const o = await ctx.db.get(org);
      await ctx.db.patch(org, { billing: { status: "canceled", plan: "essencial", updatedAt: NOW }, slug: o!.slug });
    });
    const slug = (await orgOf(org))!.slug;
    await expect(
      t.mutation(internal.opsPurge.internalPurgeOneOrganization, { organizationId: org, confirmSlug: slug, confirmDeployment: DEPLOY }),
    ).rejects.toThrow(/desvinculada pelo VIP/);
  });
});

describe("confirmProviderCancelled", () => {
  const confirmCancel = (admin: Id<"users">, organizationId: Id<"organizations">, note?: string) =>
    as(admin).mutation(api.platformAdmin.confirmProviderCancelled, { organizationId, ...(note !== undefined ? { note } : {}) });
  const slugOf = async (org: Id<"organizations">) => (await orgOf(org))!.slug;
  const purgeCanceled = async (org: Id<"organizations">) => {
    await t.run(async (ctx) => ctx.db.patch(org, { billing: { status: "canceled", plan: "essencial", updatedAt: NOW } }));
    return t.mutation(internal.opsPurge.internalPurgeOneOrganization, { organizationId: org, confirmSlug: await slugOf(org), confirmDeployment: DEPLOY });
  };

  test("lembrete persistente com os ids, declaração limpa o marcador e libera a purga; auditoria dos dois lados", async () => {
    const admin = await insertAdmin();
    const org = await seedOrg(paid(), {
      providerSubscriptionId: "sub_main",
      pendingUpgrade: { subscriptionId: "sub_new", plan: "escala", cycle: "monthly", groupsAddon: false, monthlyCents: 100, chargeCents: 100, at: NOW },
      pendingUpgradeSubscriptionId: "sub_new",
    });
    await vip(admin, org);
    const row = (await as(admin).query(api.platformAdmin.listOrganizations, { paginationOpts: { numItems: 5, cursor: null } })).page[0];
    expect(row.pendingProviderCancel).toBe(true);
    const d = (await as(admin).query(api.platformAdmin.getOrganization, { organizationId: org }))!;
    expect(d.billing).toMatchObject({ pendingProviderCancel: true, detachedByVipAt: NOW });
    expect(d.billing.itemsToCancel.map((i) => [i.kind, i.providerId])).toEqual([
      ["subscription", "sub_main"],
      ["pending_upgrade", "sub_new"],
    ]);
    await expect(purgeCanceled(org)).rejects.toThrow(/desvinculada pelo VIP/);

    vi.setSystemTime(NOW + DAY);
    const r = await confirmCancel(admin, org, "cancelado no painel do Asaas 11987654321");
    expect(r).toEqual({ organizationId: org, detachedByVipAt: NOW, confirmedAt: NOW + DAY });
    const sub = await subOf(org);
    expect(sub?.detachedByVipAt).toBeUndefined();
    expect(sub?.lastProviderSubscriptionId).toBe("sub_main"); // webhook tardio continua casando
    const after = (await as(admin).query(api.platformAdmin.getOrganization, { organizationId: org }))!;
    expect(after.billing).toMatchObject({ pendingProviderCancel: false, detachedByVipAt: null, itemsToCancel: [] });
    const audit = await t.run((ctx) => ctx.db.query("platformAdminAudit").collect());
    const row2 = audit.find((a) => a.action === "vip.provider_cancel_confirmed")!;
    expect(row2).toMatchObject({ targetId: org, actorUserId: admin, createdAt: NOW + DAY });
    expect(row2.summary).not.toMatch(/11987654321/);
    expect(row2.details).toContain("sub_new");
    // Histórico da org: só a linha fixa da porta, ator system, sem ids nem nota
    const logs = await t.run((ctx) => ctx.db.query("auditLogs").withIndex("by_organization_and_created", (q) => q.eq("organizationId", org)).collect());
    const last = logs[logs.length - 1];
    expect(last).toMatchObject({ actorType: "system", metadata: { source: "ops" } });
    expect(JSON.stringify(last)).not.toMatch(/sub_main|sub_new|cancelado no painel/);
    // purga deixa de recusar por causa do VIP (outras travas seguem valendo)
    await expect(purgeCanceled(org)).resolves.toMatchObject({ dryRun: true });
  });

  test("sem marcador: recusa estruturada (e segunda declaração também)", async () => {
    const admin = await insertAdmin();
    const plain = await seedOrg(paid(), {}); // nunca teve cobrança viva
    await expect(confirmCancel(admin, plain)).rejects.toMatchObject({ data: expect.anything() });
    const org = await seedOrg(paid(), { providerSubscriptionId: "sub_z" });
    await vip(admin, org);
    await confirmCancel(admin, org);
    let code: string | undefined;
    try {
      await confirmCancel(admin, org);
    } catch (e) {
      const raw = (e as { data?: unknown }).data;
      code = (typeof raw === "string" ? JSON.parse(raw) : (raw as { code?: string })).code;
    }
    expect(code).toBe("no_pending_cancel");
  });

  test("não-admin e anônimo são recusados e nada muda", async () => {
    const admin = await insertAdmin();
    const org = await seedOrg(paid(), { providerSubscriptionId: "sub_z" });
    await vip(admin, org);
    const plain = await t.run((ctx) => ctx.db.insert("users", { email: "ana@cliente.test", name: "Ana", emailVerificationTime: NOW }));
    await expect(as(plain).mutation(api.platformAdmin.confirmProviderCancelled, { organizationId: org })).rejects.toThrow();
    await expect(t.mutation(api.platformAdmin.confirmProviderCancelled, { organizationId: org })).rejects.toThrow();
    expect((await subOf(org))?.detachedByVipAt).toBe(NOW);
  });
});


describe("estorno da fatura antiga depois de VIP -> teste -> nova assinatura", () => {
  test("PAYMENT_REFUNDED da 1ª fatura de X só espelha a fatura: a org continua active com Y", async () => {
    const admin = await insertAdmin();
    const org = await seedOrg(paid(), { providerSubscriptionId: "sub_X", currentPeriodEnd: NOW + 5 * DAY });
    await t.run(async (ctx) => {
      await ctx.db.insert("billingInvoices", {
        organizationId: org, source: "asaas", kind: "subscription", description: "1ª", amountCents: 49700, dueDate: NOW - 3 * DAY, status: "paid",
        paidAt: NOW - 3 * DAY, paymentMethod: "pix", providerPaymentId: "pay_I1", providerSubscriptionId: "sub_X", createdBy: "system", createdAt: NOW - 3 * DAY, updatedAt: NOW - 3 * DAY,
      });
    });
    await vip(admin, org);
    await as(admin).mutation(api.platformAdmin.unsetVip, { organizationId: org, plan: "profissional", trialDays: 7, reason: "voltando" });
    // assina de novo (Y) e fica active
    await t.run(async (ctx) => {
      const sub = await ctx.db.query("orgSubscriptions").withIndex("by_organization", (q) => q.eq("organizationId", org)).first();
      await ctx.db.patch(sub!._id, { providerSubscriptionId: "sub_Y", paymentStatus: "ok" });
      await ctx.db.patch(org, { billing: { status: "active", plan: "profissional", periodStart: NOW, updatedAt: NOW } });
    });
    payment = { ...payment, status: "REFUNDED", externalReference: org };
    const res = await t.fetch("/webhooks/asaas", {
      method: "POST",
      headers: { "Content-Type": "application/json", "asaas-access-token": TOKEN },
      body: JSON.stringify({ id: `evt_${++eventCounter}`, event: "PAYMENT_REFUNDED", payment: { id: "pay_I1", subscription: "sub_X" } }),
    });
    expect(res.status).toBe(200);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await orgOf(org))?.billing?.status).toBe("active");
    const sub = await subOf(org);
    expect(sub?.providerSubscriptionId).toBe("sub_Y"); // nada de largar o id de Y
    expect(sub?.refundedAt).toBeUndefined();
    const inv = await invoices(org);
    expect(inv.find((i) => i.providerPaymentId === "pay_I1")?.status).toBe("refunded");
  });
});

describe("lembrete de cancelamento entre idas e voltas", () => {
  const items = async (admin: Id<"users">, org: Id<"organizations">) =>
    (await as(admin).query(api.platformAdmin.getOrganization, { organizationId: org }))!.billing.itemsToCancel.map((i) => `${i.kind}:${i.providerId}`);

  test("(a) X + upgrade U -> unsetVip -> setVip sem nada vivo: o lembrete mantém X e U", async () => {
    const admin = await insertAdmin();
    const org = await seedOrg(paid(), {
      providerSubscriptionId: "sub_X",
      pendingUpgrade: { subscriptionId: "sub_U", plan: "escala", cycle: "monthly", groupsAddon: false, monthlyCents: 1, chargeCents: 1, at: NOW },
      pendingUpgradeSubscriptionId: "sub_U",
    });
    await vip(admin, org);
    await as(admin).mutation(api.platformAdmin.unsetVip, { organizationId: org, plan: "essencial", trialDays: 7, reason: "teste" });
    await as(admin).mutation(api.platformAdmin.setVip, { organizationId: org, reason: "de volta" });
    expect(await items(admin, org)).toEqual(["subscription:sub_X", "pending_upgrade:sub_U"]);
    expect((await subOf(org))?.detachedByVipAt).toBe(NOW);
  });

  test("(b) segundo setVip com item novo não sobrescreve o marcador e soma os itens; só a declaração zera", async () => {
    const admin = await insertAdmin();
    const org = await seedOrg(paid(), { providerSubscriptionId: "sub_X" });
    await vip(admin, org);
    await as(admin).mutation(api.platformAdmin.unsetVip, { organizationId: org, plan: "essencial", trialDays: 7, reason: "teste" });
    vi.setSystemTime(NOW + 2 * DAY);
    await t.run(async (ctx) => {
      const sub = await ctx.db.query("orgSubscriptions").withIndex("by_organization", (q) => q.eq("organizationId", org)).first();
      await ctx.db.patch(sub!._id, { providerSubscriptionId: "sub_Y" });
      await ctx.db.patch(org, { billing: { status: "active", plan: "essencial", periodStart: NOW, updatedAt: NOW } });
    });
    await vip(admin, org);
    expect((await subOf(org))?.detachedByVipAt).toBe(NOW); // o do 1º VIP
    expect(await items(admin, org)).toEqual(["subscription:sub_X", "subscription:sub_Y"]);
    await as(admin).mutation(api.platformAdmin.confirmProviderCancelled, { organizationId: org });
    expect(await items(admin, org)).toEqual([]);
  });
});

describe("aceite preso ao que foi mostrado (acknowledgedItems)", () => {
  test("conjunto igual segue; com item a mais/menos lança de novo com changed:true; omitido = comportamento antigo", async () => {
    const admin = await insertAdmin();
    const org = await seedOrg(paid(), {
      providerSubscriptionId: "sub_X",
      pendingCheckout: { checkoutId: "chk_9", kind: "switch", plan: "profissional", cycle: "monthly", groupsAddon: false, monthlyCents: 1, valueCents: 1, nextDueDate: "2026-12-20", nonce: "n", createdAt: NOW, expiresAt: NOW + DAY },
      pendingCheckoutId: "chk_9",
    });
    const call = (acknowledgedItems?: string[]) =>
      as(admin).mutation(api.platformAdmin.setVip, { organizationId: org, reason: "cliente", acknowledgeLiveSubscription: true, ...(acknowledgedItems ? { acknowledgedItems } : {}) });
    const errOf = async (p: Promise<unknown>) => {
      try { await p; } catch (e) { const raw = (e as { data?: unknown }).data; return (typeof raw === "string" ? JSON.parse(raw) : raw) as Record<string, unknown>; }
      throw new Error("esperava erro");
    };
    const missing = await errOf(call(["subscription:sub_X"])); // faltou o checkout
    expect(missing).toMatchObject({ code: "live_subscription", changed: true });
    const extra = await errOf(call(["subscription:sub_X", "open_checkout:chk_9", "pending_upgrade:sub_Z"]));
    expect(extra).toMatchObject({ code: "live_subscription", changed: true });
    expect((extra.live as { items: unknown[] }).items).toHaveLength(2);
    expect((await orgOf(org))?.billing?.status).toBe("active");
    await call(["open_checkout:chk_9", "subscription:sub_X"]); // ordem não importa
    expect((await orgOf(org))?.billing?.status).toBe("legacy");
    const org2 = await seedOrg(paid(), { providerSubscriptionId: "sub_W" });
    await as(admin).mutation(api.platformAdmin.setVip, { organizationId: org2, reason: "cliente", acknowledgeLiveSubscription: true });
    expect((await orgOf(org2))?.billing?.status).toBe("legacy");
  });
});

describe("unsetVip de legacy com venda pendente", () => {
  test("exige aceite, diz que plano o 1º pagamento ativa, mantém o vínculo e o pagamento ativa o plano da venda", async () => {
    const admin = await insertAdmin();
    const org = await seedOrg({ status: "legacy", updatedAt: NOW }, { providerSubscriptionId: "sub_sale", pendingPlanChange: { plan: "escala", at: NOW } });
    const run = (extra: Record<string, unknown> = {}) =>
      as(admin).mutation(api.platformAdmin.unsetVip, { organizationId: org, plan: "essencial", trialDays: 7, reason: "começar a cobrar", ...extra });
    let data: Record<string, unknown> | undefined;
    try { await run(); } catch (e) { const raw = (e as { data?: unknown }).data; data = (typeof raw === "string" ? JSON.parse(raw) : raw) as Record<string, unknown>; }
    expect(data).toMatchObject({ code: "live_subscription", activatesPlan: "escala", changed: false });
    const detail = await as(admin).query(api.platformAdmin.getOrganization, { organizationId: org });
    expect(detail?.billing.liveSubscriptionInfo).toMatchObject({ pendingPlan: "escala" });
    await expect(run({ acknowledgeLiveSubscription: true, acknowledgedItems: ["subscription:outro"] })).rejects.toThrow();
    await run({ acknowledgeLiveSubscription: true, acknowledgedItems: ["subscription:sub_sale"] });
    expect((await subOf(org))?.providerSubscriptionId).toBe("sub_sale"); // vínculo mantido
    expect((await subOf(org))?.detachedByVipAt).toBeUndefined();
    payment.externalReference = org;
    await confirm("sub_sale");
    expect((await orgOf(org))?.billing).toMatchObject({ status: "active", plan: "escala" });
  });
});

describe("details do audit sempre JSON válido", () => {
  test("ids do provedor vêm primeiro e sobrevivem; o resto encolhe, nunca corta a string", () => {
    const big = { filler: "x".repeat(10_000), other: { a: "y".repeat(5000) } };
    const json = serializeAdminDetails({ before: big, liveItems: [{ kind: "subscription", providerId: "sub_1" }], providerIds: { subscription: "sub_1" }, note: "ok" });
    expect(json.length).toBeLessThanOrEqual(3000);
    const parsed = JSON.parse(json);
    expect(Object.keys(parsed)[0]).toBe("liveItems");
    expect(parsed.providerIds).toEqual({ subscription: "sub_1" });
    expect(parsed.before).toEqual({ truncated: true });
    expect(parsed.note).toBe("ok");
    // os próprios itens enormes encolhem em vez de quebrar o JSON
    const many = Array.from({ length: 200 }, (_, i) => ({ kind: "subscription", providerId: `sub_${i}`.padEnd(40, "z") }));
    const j2 = serializeAdminDetails({ liveItems: many, providerIds: { a: "b" } });
    expect(j2.length).toBeLessThanOrEqual(3000);
    expect(JSON.parse(j2).liveItems.length).toBeGreaterThan(10);
  });
});

describe("purga em lote recusa org com assinatura desvinculada pelo VIP", () => {
  test("dry run lista, execução real lança", async () => {
    const admin = await insertAdmin();
    const org = await seedOrg(paid(), { providerSubscriptionId: "sub_p" });
    await vip(admin, org);
    const keep = await seedOrg(paid(), {});
    const keepSlug = (await orgOf(keep))!.slug;
    const dry = await t.mutation(internal.opsPurge.internalPurgeOrganizations, { keepSlugs: [keepSlug], confirmDeployment: DEPLOY, dryRun: true });
    expect((dry as { refused?: string[] }).refused).toEqual([(await orgOf(org))!.slug]);
    await expect(t.mutation(internal.opsPurge.internalPurgeOrganizations, { keepSlugs: [keepSlug], confirmDeployment: DEPLOY, dryRun: false })).rejects.toThrow(/desvinculada pelo VIP/);
  });
});
