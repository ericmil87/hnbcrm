/// <reference types="vite/client" />
/**
 * Descrição da assinatura no Asaas (v0.84.1): a assinatura criada pelo Checkout do Asaas nasce sem descrição;
 * o app grava a do plano (best-effort) no vínculo pago, na troca agendada aplicada pelo cron e pela op de
 * backfill. Falha nunca desfaz a ativação. O PUT só de descrição nunca leva valor nem `nextDueDate`.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { internal } from "./_generated/api";
import { updateSubscription, updateSubscriptionValue } from "./lib/asaasApi";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { FakeAsaas, webhookBody, type Call } from "./lib/asaasCardFake.test-helper";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
let t: TestConvex<typeof schema>;
let asaas: FakeAsaas;
const NOW = Date.UTC(2026, 11, 7, 15);
const DAY = 86_400_000;
const TOKEN = "token-do-webhook-fake-com-mais-de-32-caracteres";
const NONCE = "a1b2c3d4e5f6a7b8c9d0e1f2";
type Billing = NonNullable<Doc<"organizations">["billing"]>;
let evtSeq = 0;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubEnv("ASAAS_API_KEY", "$aact_test_fake");
  vi.stubEnv("ASAAS_WEBHOOK_TOKEN", TOKEN);
  t = convexTest(schema, modules);
  asaas = new FakeAsaas("sandbox.asaas.com");
  asaas.install();
  evtSeq = 0;
});
afterEach(async () => {
  await t.run(async (ctx) => {
    for (const job of await ctx.db.system.query("_scheduled_functions").collect()) {
      if (job.state.kind === "pending") await ctx.scheduler.cancel(job._id);
    }
  });
  await t.finishInProgressScheduledFunctions();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function seedOrg(billing: Billing | undefined, sub: Partial<Doc<"orgSubscriptions">> | null) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org Descrição",
      slug: `org-desc-${Math.random().toString(36).slice(2, 8)}`,
      settings: { timezone: "UTC", currency: "BRL" },
      ...(billing ? { billing } : {}),
      createdAt: now,
      updatedAt: now,
    });
    const userId = await ctx.db.insert("users", { email: "dono@exemplo.invalid" });
    await ctx.db.insert("teamMembers", { organizationId, userId, name: "Dono", role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now });
    if (sub) await ctx.db.insert("orgSubscriptions", { organizationId, billingProvider: "asaas", createdAt: now, updatedAt: now, ...sub });
    return organizationId;
  });
}

async function post(body: unknown) {
  return await t.fetch("/webhooks/asaas", {
    method: "POST",
    headers: { "Content-Type": "application/json", "asaas-access-token": TOKEN },
    body: JSON.stringify(body),
  });
}
const orgOf = (id: Id<"organizations">) => t.run((ctx) => ctx.db.get(id));
const audits = (id: Id<"organizations">) =>
  t.run((ctx) => ctx.db.query("auditLogs").withIndex("by_organization", (q) => q.eq("organizationId", id)).collect());
/** PUTs só de descrição: o corpo é exatamente `{description, updatePendingPayments}`. */
const descriptionPuts = (subId: string): Call[] =>
  asaas.calls.filter((c) => c.method === "PUT" && c.path === `/subscriptions/${subId}` && c.body && "description" in c.body);

function expectNoMoneyFields(calls: Call[]) {
  for (const c of calls) {
    expect(Object.keys(c.body ?? {}).sort()).toEqual(["description", "updatePendingPayments"]);
    expect(c.body).not.toHaveProperty("nextDueDate");
    expect(c.body).not.toHaveProperty("value");
  }
}

/** Checkout de cartão pago (cobrança imediata) de uma org em teste vencido: vínculo + ativação. */
async function payCardCheckout(opts: { groupsAddon?: boolean; extraChannels?: number } = {}) {
  const checkoutId = `3bd00821-a87f-4a05-8010-${String(Math.floor(Math.random() * 1e12)).padStart(12, "0")}`;
  const organizationId = await seedOrg(
    { status: "read_only", plan: "essencial", trialEndsAt: NOW - DAY, updatedAt: NOW },
    {
      ...(opts.extraChannels !== undefined ? { addons: { extraChannels: opts.extraChannels } } : {}),
      pendingCheckout: {
        checkoutId,
        kind: "new",
        plan: "essencial",
        cycle: "monthly",
        groupsAddon: opts.groupsAddon === true,
        monthlyCents: 19_700,
        valueCents: 19_700,
        nextDueDate: "2026-12-07",
        nonce: NONCE,
        createdAt: NOW,
        expiresAt: NOW + 60 * 60_000,
      },
      pendingCheckoutId: checkoutId,
    }
  );
  const sub = asaas.addCardSubscription({ checkoutSession: checkoutId, value: 197, nextDueDate: "2027-01-07" });
  const pay = asaas.addPayment(sub, { status: "CONFIRMED", dueDate: "2026-12-07" });
  const next = asaas.addPayment(sub, { dueDate: "2027-01-07" }); // cobrança do próximo ciclo já gerada
  await post(webhookBody("SUBSCRIPTION_CREATED", { subscription: { ...sub } }, `evt_${++evtSeq}&1`));
  await post(
    webhookBody(
      "PAYMENT_CONFIRMED",
      { payment: { object: "payment", id: pay.id, subscription: sub.id, checkoutSession: checkoutId, status: "CONFIRMED", billingType: "CREDIT_CARD" } },
      `evt_${++evtSeq}&1`
    )
  );
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  return { organizationId, sub, next };
}

describe("vínculo checkout -> assinatura grava a descrição", () => {
  test("pagamento confirmado relido: PUT só da descrição (com add-ons), a assinatura passa a mostrá-la e a cobrança gerada não muda", async () => {
    const { organizationId, sub, next } = await payCardCheckout({ groupsAddon: true, extraChannels: 2 });
    expect((await orgOf(organizationId))?.billing).toMatchObject({ status: "active", plan: "essencial" });
    const puts = descriptionPuts(sub.id);
    expect(puts).toHaveLength(1);
    expect(puts[0].body).toEqual({ description: "HNBCRM Essencial mensal + 2 canais extras + Grupos com IA", updatePendingPayments: false });
    expectNoMoneyFields(puts);
    expect(asaas.subs.get(sub.id)?.description).toBe("HNBCRM Essencial mensal + 2 canais extras + Grupos com IA");
    // `updatePendingPayments:false`: a cobrança já gerada não muda (nem valor nem descrição); as próximas herdam.
    expect(asaas.payments.get(next.id)).toMatchObject({ description: "", value: 197 });
    expect(asaas.subs.get(sub.id)?.value).toBe(197);
  });

  test("falha do PUT não desfaz a ativação nem lança: só audit com o status", async () => {
    asaas.fail.set("PUT /subscriptions/:id", 500);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { organizationId, sub } = await payCardCheckout();
      expect((await orgOf(organizationId))?.billing).toMatchObject({ status: "active", plan: "essencial" });
      expect(descriptionPuts(sub.id)).toHaveLength(1);
      const failed = (await audits(organizationId)).filter((a) => (a.metadata as { kind?: string } | undefined)?.kind === "billing_subscription_description");
      expect(failed).toHaveLength(1);
      expect(failed[0]).toMatchObject({ severity: "medium" });
      expect(failed[0].metadata).toMatchObject({ status: 500, reason: "activation" });
      expect(warn.mock.calls.some((c) => /HTTP 500/.test(String(c[0])))).toBe(true);
    } finally {
      warn.mockRestore();
    }
  });
});

describe("troca agendada aplicada pelo cron", () => {
  test("cron aplica o downgrade e confere a descrição: PUT só da descrição do plano novo", async () => {
    const sub = asaas.addCardSubscription({ checkoutSession: null, value: 197, nextDueDate: "2026-12-10" });
    const organizationId = await seedOrg(
      { status: "active", plan: "profissional", updatedAt: NOW },
      {
        providerSubscriptionId: sub.id,
        providerCustomerId: sub.customer,
        paymentMethod: "card",
        billingCycle: "monthly",
        chargeCents: 49_700,
        currentPeriodEnd: NOW - DAY,
        scheduledChange: { plan: "essencial", cycle: "monthly", effectiveAt: NOW - DAY, chargeCents: 19_700, groupsAddon: true },
      }
    );
    await t.mutation(internal.billingCron.internalBillingTick, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await orgOf(organizationId))?.billing?.plan).toBe("essencial");
    const puts = descriptionPuts(sub.id);
    expect(puts.map((c) => c.body)).toEqual([{ description: "HNBCRM Essencial mensal + Grupos com IA", updatePendingPayments: false }]);
    expectNoMoneyFields(puts);
  });

  test("descrição já certa: relê e não faz PUT", async () => {
    const sub = asaas.addCardSubscription({ checkoutSession: null, value: 197, nextDueDate: "2026-12-10" });
    sub.description = "HNBCRM Essencial mensal";
    await seedOrg(
      { status: "active", plan: "profissional", updatedAt: NOW },
      {
        providerSubscriptionId: sub.id,
        paymentMethod: "card",
        billingCycle: "monthly",
        scheduledChange: { plan: "essencial", cycle: "monthly", effectiveAt: NOW - DAY, chargeCents: 19_700 },
      }
    );
    await t.mutation(internal.billingCron.internalBillingTick, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(asaas.calls.some((c) => c.method === "GET" && c.path === `/subscriptions/${sub.id}`)).toBe(true);
    expect(descriptionPuts(sub.id)).toHaveLength(0);
  });
});

describe("op internalAsaasBackfillSubscriptionDescriptions", () => {
  async function seedMix() {
    const empty = asaas.addCardSubscription({ checkoutSession: "chk", value: 497, nextDueDate: "2027-01-07" });
    const right = asaas.addCardSubscription({ checkoutSession: null, value: 997, nextDueDate: "2027-01-07" });
    right.description = "HNBCRM Escala mensal";
    const gone = asaas.addCardSubscription({ checkoutSession: null, value: 497, nextDueDate: "2027-01-07" });
    gone.deleted = true;
    gone.status = "INACTIVE";
    const a = await seedOrg({ status: "active", plan: "profissional", extraChannels: 1, updatedAt: NOW }, { providerSubscriptionId: empty.id, billingCycle: "monthly", addons: { extraChannels: 1 } });
    const b = await seedOrg({ status: "active", plan: "escala", updatedAt: NOW }, { providerSubscriptionId: right.id, billingCycle: "monthly" });
    const c = await seedOrg({ status: "active", plan: "profissional", updatedAt: NOW }, { providerSubscriptionId: gone.id, billingCycle: "monthly" });
    const legacy = await seedOrg({ status: "legacy", updatedAt: NOW }, null);
    const canceling = await seedOrg(
      { status: "active", plan: "profissional", updatedAt: NOW },
      { providerSubscriptionId: "sub_apagada", billingCycle: "monthly", cancelAt: NOW + DAY }
    );
    return { empty, right, gone, a, b, c, legacy, canceling };
  }

  test("dry run (padrão) não faz PUT; real grava só onde falta; de novo = nada a fazer", async () => {
    const s = await seedMix();
    const dry = await t.action(internal.opsBilling.internalAsaasBackfillSubscriptionDescriptions, {});
    expect(dry).toMatchObject({ dryRun: true, scanned: 4, skipped: 1, inactive: 1, unchanged: 1, toUpdate: 1, updated: 0, errors: 0, isDone: true });
    expect(dry.organizationIds).toEqual([s.a]);
    expect(asaas.calls.some((c) => c.method === "PUT")).toBe(false);
    expect(asaas.calls.some((c) => c.path === "/subscriptions/sub_apagada")).toBe(false);

    const real = await t.action(internal.opsBilling.internalAsaasBackfillSubscriptionDescriptions, { dryRun: false });
    expect(real).toMatchObject({ dryRun: false, toUpdate: 1, updated: 1, errors: 0 });
    expect(real.organizationIds).toEqual([s.a]);
    const puts = asaas.calls.filter((c) => c.method === "PUT");
    expect(puts.map((c) => [c.path, c.body])).toEqual([[`/subscriptions/${s.empty.id}`, { description: "HNBCRM Profissional mensal + 1 canal extra", updatePendingPayments: false }]]);
    expectNoMoneyFields(puts);

    const again = await t.action(internal.opsBilling.internalAsaasBackfillSubscriptionDescriptions, { dryRun: false });
    expect(again).toMatchObject({ toUpdate: 0, updated: 0, unchanged: 2 });
    expect(asaas.calls.filter((c) => c.method === "PUT")).toHaveLength(1);
  });

  test("pagina por cursor e conta falhas sem lançar", async () => {
    const s = await seedMix();
    asaas.fail.set(`GET /subscriptions/${s.empty.id}`, 503);
    let cursor: string | null = null;
    let errors = 0;
    let scanned = 0;
    const failed: string[] = [];
    for (let i = 0; i < 10; i++) {
      const page: { errors: number; scanned: number; isDone: boolean; continueCursor: string; failedOrganizationIds: string[] } = await t.action(
        internal.opsBilling.internalAsaasBackfillSubscriptionDescriptions,
        { pageSize: 1, cursor, dryRun: false }
      );
      errors += page.errors;
      scanned += page.scanned;
      failed.push(...page.failedOrganizationIds);
      if (page.isDone) break;
      cursor = page.continueCursor;
    }
    expect(scanned).toBe(4);
    expect(errors).toBe(1);
    expect(failed).toEqual([s.a]);
    expect(asaas.calls.some((c) => c.method === "PUT")).toBe(false);
  });

  test("formato antigo é trocado; formato novo diferente nunca é sobrescrito (o PUT de valor é a fonte mais nova)", async () => {
    const old = asaas.addCardSubscription({ checkoutSession: null, value: 997, nextDueDate: "2027-01-07", billingType: "UNDEFINED" });
    old.description = "HNBCRM · plano Escala";
    const other = asaas.addCardSubscription({ checkoutSession: null, value: 497, nextDueDate: "2027-01-07" });
    other.description = "HNBCRM Escala mensal";
    const a = await seedOrg({ status: "active", plan: "escala", updatedAt: NOW }, { providerSubscriptionId: old.id, billingCycle: "monthly" });
    await seedOrg({ status: "active", plan: "profissional", updatedAt: NOW }, { providerSubscriptionId: other.id, billingCycle: "monthly" });
    const real = await t.action(internal.opsBilling.internalAsaasBackfillSubscriptionDescriptions, { dryRun: false });
    expect(real).toMatchObject({ scanned: 2, toUpdate: 1, updated: 1, unchanged: 1 });
    expect(real.organizationIds).toEqual([a]);
    expect(old.description).toBe("HNBCRM Escala mensal");
    expect(other.description).toBe("HNBCRM Escala mensal");
    expect(descriptionPuts(other.id)).toHaveLength(0);
  });
});

describe("cobrança PENDING com valor divergente (trava de preço vencida) nunca é reprecificada", () => {
  test("reprice com updatePendingPayments:false + sync e backfill da descrição: a PENDING mantém o valor", async () => {
    const sub = asaas.addCardSubscription({ checkoutSession: null, value: 497, nextDueDate: "2027-01-07" });
    const pending = asaas.addPayment(sub, { dueDate: "2027-01-07" });
    const organizationId = await seedOrg(
      { status: "active", plan: "profissional", updatedAt: NOW },
      { providerSubscriptionId: sub.id, paymentMethod: "card", billingCycle: "monthly", chargeCents: 54_700 }
    );
    // Como `internalRepriceExpiredLock`: sobe a assinatura e deixa a cobrança emitida no valor antigo.
    await updateSubscriptionValue(sub.id, 547);
    expect(sub.value).toBe(547);
    expect(pending.value).toBe(497);

    expect(await t.action(internal.billingAsaas.internalSyncSubscriptionDescription, { organizationId, reason: "test" })).toBe("updated");
    expect(sub.description).toBe("HNBCRM Profissional mensal");
    expect(pending).toMatchObject({ value: 497, description: "" });

    sub.description = "";
    const real = await t.action(internal.opsBilling.internalAsaasBackfillSubscriptionDescriptions, { dryRun: false });
    expect(real).toMatchObject({ updated: 1 });
    expect(pending.value).toBe(497);
    expectNoMoneyFields(descriptionPuts(sub.id));

    // O fake modela o risco medido: `updatePendingPayments:true` reaplicaria o valor atual na PENDING.
    await updateSubscription(sub.id, { updatePendingPayments: true });
    expect(pending.value).toBe(547);
  });
});
