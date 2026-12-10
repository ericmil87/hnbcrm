/// <reference types="vite/client" />
/**
 * Cartão recorrente, PR 2: vínculo checkout -> assinatura pelo webhook e pela conciliação, com o Asaas
 * falso reproduzindo o spike de 07/12 (inclusive PAYMENT_CREATED ANTES de SUBSCRIPTION_CREATED e
 * `GET /checkouts/{id}` = 404). A org nunca vem do corpo: o vínculo relê a assinatura na API.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { FakeAsaas, webhookBody, type FakeSub } from "./lib/asaasCardFake.test-helper";
import { checkoutExternalReference } from "./lib/checkoutLink";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
let t: TestConvex<typeof schema>;
let asaas: FakeAsaas;
const NOW = Date.UTC(2026, 11, 7, 15);
const DAY = 86_400_000;
const TOKEN = "token-do-webhook-fake-com-mais-de-32-caracteres";
const NONCE = "a1b2c3d4e5f6a7b8c9d0e1f2";
type Billing = Doc<"organizations">["billing"];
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
  await cancelPendingJobs();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function cancelPendingJobs() {
  await t.run(async (ctx) => {
    for (const job of await ctx.db.system.query("_scheduled_functions").collect()) {
      if (job.state.kind === "pending") await ctx.scheduler.cancel(job._id);
    }
  });
  await t.finishInProgressScheduledFunctions();
}
/** Roda só o que está agendado para "agora" (o backoff de 1 min e a cadeia de 5 min ficam de fora). */
async function runImmediate() {
  for (let i = 0; i < 10; i++) {
    vi.advanceTimersByTime(1);
    await t.finishInProgressScheduledFunctions();
  }
}

const trialBilling = (endsInDays = 20): Billing => ({ status: "trial", plan: "profissional", trialEndsAt: NOW + endsInDays * DAY, updatedAt: NOW });

async function seedPending(b: Billing, opts: { checkoutId?: string; valueCents?: number; nextDueDate?: string; withInvoiceSub?: string } = {}) {
  const checkoutId = opts.checkoutId ?? `3bd00821-a87f-4a05-8010-${String(Math.floor(Math.random() * 1e12)).padStart(12, "0")}`;
  const ids = await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org Vínculo",
      slug: `org-link-${Math.random().toString(36).slice(2, 8)}`,
      settings: { timezone: "UTC", currency: "BRL" },
      ...(b ? { billing: b } : {}),
      createdAt: now,
      updatedAt: now,
    });
    const userId = await ctx.db.insert("users", { email: "dono@acme.com.br" });
    const memberId = await ctx.db.insert("teamMembers", { organizationId, userId, name: "Dono", role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now });
    await ctx.db.insert("orgSubscriptions", {
      organizationId,
      billingProvider: "asaas",
      ...(opts.withInvoiceSub ? { providerSubscriptionId: opts.withInvoiceSub, providerCustomerId: "cus_fake_invoice", pendingPlanChange: { plan: "profissional" as const, at: now } } : {}),
      pendingCheckout: {
        checkoutId,
        kind: "new",
        plan: "profissional",
        cycle: "monthly",
        groupsAddon: false,
        monthlyCents: opts.valueCents ?? 49_700,
        valueCents: opts.valueCents ?? 49_700,
        nextDueDate: opts.nextDueDate ?? "2026-12-27",
        nonce: NONCE,
        createdAt: now,
        expiresAt: now + 60 * 60_000,
      },
      pendingCheckoutId: checkoutId,
      createdAt: now,
      updatedAt: now,
    });
    return { organizationId, userId, memberId };
  });
  return { ...ids, checkoutId };
}

async function post(body: unknown) {
  return await t.fetch("/webhooks/asaas", {
    method: "POST",
    headers: { "Content-Type": "application/json", "asaas-access-token": TOKEN },
    body: JSON.stringify(body),
  });
}
const sendPayment = (event: string, p: { id: string; subscription: string; checkoutSession: string | null }) =>
  post(webhookBody(event, { payment: { object: "payment", ...p, status: "PENDING", billingType: "CREDIT_CARD" } }, `evt_${++evtSeq}&1`));
const sendSubscription = (event: string, s: FakeSub) => post(webhookBody(event, { subscription: { ...s } }, `evt_${++evtSeq}&1`));
const sendCheckout = (event: string, checkoutId: string, externalReference: string | null = null) =>
  post(webhookBody(event, { checkout: { id: checkoutId, status: event === "CHECKOUT_PAID" ? "PAID" : "EXPIRED", externalReference, customer: null } }, `evt_${++evtSeq}&1`));

const subOf = (id: Id<"organizations">) => t.run((ctx) => ctx.db.query("orgSubscriptions").withIndex("by_organization", (q) => q.eq("organizationId", id)).first());
const orgOf = (id: Id<"organizations">) => t.run((ctx) => ctx.db.get(id));
const events = () => t.run((ctx) => ctx.db.query("billingWebhookEvents").collect());
const invoices = (id: Id<"organizations">) => t.run((ctx) => ctx.db.query("billingInvoices").withIndex("by_organization_and_due_date", (q) => q.eq("organizationId", id)).collect());
const audits = (id: Id<"organizations">) => t.run((ctx) => ctx.db.query("auditLogs").withIndex("by_organization", (q) => q.eq("organizationId", id)).collect());
const notices = (id: Id<"organizations">, type: string) =>
  t.run(async (ctx) => (await ctx.db.query("notifications").withIndex("by_organization", (q) => q.eq("organizationId", id)).collect()).filter((n) => n.type === type));

describe("ordem dos eventos do spike", () => {
  test("PAYMENT_CREATED antes de SUBSCRIPTION_CREATED: fica em retry (não ignored), vincula no 2º e reprocessa o 1º", async () => {
    const s = await seedPending(trialBilling(20));
    const sub = asaas.addCardSubscription({ checkoutSession: s.checkoutId, value: 497, nextDueDate: "2027-01-27", hidden: true });
    const pay = asaas.addPayment(sub, { dueDate: "2026-12-27" });

    expect((await sendPayment("PAYMENT_CREATED", { id: pay.id, subscription: sub.id, checkoutSession: s.checkoutId })).status).toBe(200);
    await runImmediate();
    let evs = await events();
    expect(evs).toHaveLength(1);
    expect(evs[0]).toMatchObject({ status: "pending", attempts: 1, error: "aguardando o vínculo do checkout", providerCheckoutId: s.checkoutId });
    expect((await subOf(s.organizationId))?.providerSubscriptionId).toBeUndefined();

    asaas.hidden.delete(sub.id);
    await sendSubscription("SUBSCRIPTION_CREATED", sub);
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const linked = await subOf(s.organizationId);
    expect(linked).toMatchObject({
      providerSubscriptionId: sub.id,
      providerCustomerId: "cus_fake000001", // o cliente que o ASAAS criou (checkout sem customer)
      paymentMethod: "card",
      billingCycle: "monthly",
      chargeCents: 49_700,
      paymentStatus: "pending",
      pendingPlanChange: { plan: "profissional" },
      cardBrand: "VISA",
      cardLast4: "2220",
    });
    expect(linked?.pendingCheckout).toBeUndefined();
    expect(linked?.pendingCheckoutId).toBeUndefined();
    const org = await orgOf(s.organizationId);
    expect(org?.billing?.status).toBe("trial"); // nada é ativado sem pagamento confirmado
    // Cobrança imediata (08/12): o vínculo não grava mais carência; o teste acaba quando o pagamento confirmar.
    expect(org?.billing?.cardGraceUntil).toBeUndefined();
    evs = await events();
    expect(evs.every((e) => e.status === "processed")).toBe(true);
    expect(evs.map((e) => e.event).sort()).toEqual(["PAYMENT_CREATED", "PAYMENT_CREATED", "SUBSCRIPTION_CREATED"]); // real + sintético
    const inv = await invoices(s.organizationId);
    expect(inv).toHaveLength(1);
    expect(inv[0]).toMatchObject({ providerPaymentId: pay.id, status: "pending", paymentMethod: "card" });
    // Notificações do cliente que o Asaas criou: só e-mail (desliga SMS/robô).
    const notif = asaas.calls.filter((c) => c.method === "PUT" && c.path.startsWith("/notifications/"));
    expect(notif[0]?.body).toMatchObject({ emailEnabledForCustomer: true, smsEnabledForCustomer: false, phoneCallEnabledForCustomer: false });
    expect(asaas.calls.some((c) => c.method === "GET" && c.path.startsWith("/checkouts"))).toBe(false);
  });

  test("assinatura com DUAS cobranças PENDING (ciclo seguinte gerado antes, E2E 08/12): as duas espelhadas pela própria dueDate", async () => {
    const s = await seedPending(trialBilling(20));
    const sub = asaas.addCardSubscription({ checkoutSession: s.checkoutId, value: 497, nextDueDate: "2027-02-27" });
    const next = asaas.addPayment(sub, { dueDate: "2027-01-27" }); // gerada antes, aparece primeiro na lista
    const first = asaas.addPayment(sub, { dueDate: "2026-12-27" });
    await sendSubscription("SUBSCRIPTION_CREATED", sub);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const inv = await invoices(s.organizationId);
    expect(inv.map((i) => [i.providerPaymentId, i.status]).sort()).toEqual([[first.id, "pending"], [next.id, "pending"]].sort());
    expect(inv.find((i) => i.providerPaymentId === first.id)?.dueDate).toBe(Date.UTC(2026, 11, 27));
    expect((await orgOf(s.organizationId))?.billing?.status).toBe("trial");
  });

  test("PAYMENT_CONFIRMED antes do vínculo + CHECKOUT_PAID: ativa UMA vez (real e sintético), recibo único", async () => {
    const s = await seedPending({ status: "read_only", plan: "profissional", trialEndsAt: NOW - DAY, updatedAt: NOW }, { nextDueDate: "2026-12-07" });
    const sub = asaas.addCardSubscription({ checkoutSession: s.checkoutId, value: 497, nextDueDate: "2027-01-07", hidden: true });
    const pay = asaas.addPayment(sub, { status: "CONFIRMED", dueDate: "2026-12-07" });

    await sendPayment("PAYMENT_CONFIRMED", { id: pay.id, subscription: sub.id, checkoutSession: s.checkoutId });
    await runImmediate();
    expect((await orgOf(s.organizationId))?.billing?.status).toBe("read_only");

    asaas.hidden.delete(sub.id);
    // CHECKOUT_PAID não traz a assinatura: a action acha pela lista (checkoutSession), sem GET /checkouts.
    await sendCheckout("CHECKOUT_PAID", s.checkoutId);
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const org = await orgOf(s.organizationId);
    expect(org?.billing).toMatchObject({ status: "active", plan: "profissional" });
    expect(org?.billing?.cardGraceUntil).toBeUndefined();
    const linked = await subOf(s.organizationId);
    expect(linked).toMatchObject({ providerSubscriptionId: sub.id, paymentMethod: "card", paymentStatus: "ok" });
    expect(linked?.pendingPlanChange).toBeUndefined();
    expect(await notices(s.organizationId, "plan_payment_received")).toHaveLength(1);
    const activations = (await audits(s.organizationId)).filter((a) => /para profissional\/active/.test(a.description ?? ""));
    expect(activations).toHaveLength(1);
    expect(await invoices(s.organizationId)).toHaveLength(1);
    const evs = await events();
    expect(evs.filter((e) => e.event === "PAYMENT_CONFIRMED")).toHaveLength(2);
    expect(evs.every((e) => e.status === "processed")).toBe(true);
  });
});

describe("cobrança imediata (decisão de 08/12)", () => {
  test("org em teste: o 1º pagamento confirmado do cartão encerra o teste e abre o período pago agora (porta, baseline)", async () => {
    const s = await seedPending(trialBilling(20), { nextDueDate: "2026-12-07" });
    const sub = asaas.addCardSubscription({ checkoutSession: s.checkoutId, value: 497, nextDueDate: "2027-01-07" });
    const pay = asaas.addPayment(sub, { status: "CONFIRMED", dueDate: "2026-12-07" });
    pay.confirmedDate = "2026-12-07";
    vi.setSystemTime(NOW + 60_000);
    await sendSubscription("SUBSCRIPTION_CREATED", sub);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const org = await orgOf(s.organizationId);
    expect(org?.billing).toMatchObject({ status: "active", plan: "profissional", periodBaseline: { month: "2026-12" } });
    expect(org?.billing?.periodStart).toBeGreaterThanOrEqual(NOW + 60_000);
    expect(org?.billing?.cardGraceUntil).toBeUndefined();
    const row = await subOf(s.organizationId);
    expect(row).toMatchObject({ paymentMethod: "card", paymentStatus: "ok", currentPeriodEnd: Date.UTC(2027, 0, 7) });
    expect(row?.pendingPlanChange).toBeUndefined();
    const activation = (await audits(s.organizationId)).find((a) => /trial para profissional\/active/.test(a.description ?? ""));
    expect(activation?.severity).toBe("high");
  });
});

describe("vínculo confere tudo na releitura", () => {
  test("externalReference de OUTRA org na assinatura relida: não vincula, órfã + audit high", async () => {
    const s = await seedPending(trialBilling());
    const other = await seedPending(trialBilling());
    const sub = asaas.addCardSubscription({
      checkoutSession: s.checkoutId,
      value: 497,
      nextDueDate: "2027-01-27",
      externalReference: checkoutExternalReference(other.organizationId, NONCE),
    });
    await sendSubscription("SUBSCRIPTION_CREATED", sub);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await subOf(s.organizationId))?.providerSubscriptionId).toBeUndefined();
    expect((await subOf(other.organizationId))?.providerSubscriptionId).toBeUndefined();
    const ev = (await events()).find((e) => e.event === "SUBSCRIPTION_CREATED");
    expect(ev).toMatchObject({ status: "failed", error: "checkout_orphan: mismatch" });
    expect((await audits(s.organizationId)).some((a) => a.severity === "high" && /external_reference/.test(a.description ?? ""))).toBe(true);
  });

  test("a forma de pagamento vem da RELEITURA: corpo diz cartão, API diz fatura = não vincula", async () => {
    const s = await seedPending(trialBilling());
    const sub = asaas.addCardSubscription({ checkoutSession: s.checkoutId, value: 497, nextDueDate: "2027-01-27", billingType: "UNDEFINED" });
    await post(webhookBody("SUBSCRIPTION_CREATED", { subscription: { ...sub, billingType: "CREDIT_CARD" } }, "evt_body_lies"));
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const after = await subOf(s.organizationId);
    expect(after?.providerSubscriptionId).toBeUndefined();
    expect(after?.paymentMethod).toBeUndefined();
    expect((await audits(s.organizationId)).some((a) => /billing_type/.test(a.description ?? ""))).toBe(true);
  });

  test("o checkoutSession RELIDO vale sobre o do corpo (corpo com checkout errado ainda vincula)", async () => {
    const s = await seedPending(trialBilling());
    const sub = asaas.addCardSubscription({ checkoutSession: s.checkoutId, value: 497, nextDueDate: "2027-01-27" });
    const pay = asaas.addPayment(sub, { dueDate: "2026-12-27" });
    await sendPayment("PAYMENT_CREATED", { id: pay.id, subscription: sub.id, checkoutSession: "corpo-adulterado" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await subOf(s.organizationId))?.providerSubscriptionId).toBe(sub.id);
    expect((await invoices(s.organizationId)).map((i) => i.providerPaymentId)).toEqual([pay.id]);
  });

  test("assinatura criada antes do checkout (dateCreated < createdAt − 5 min, §3.3) não vincula", async () => {
    const s = await seedPending(trialBilling());
    const sub = asaas.addCardSubscription({ checkoutSession: s.checkoutId, value: 497, nextDueDate: "2027-01-27" });
    sub.dateCreated = "2026-12-06";
    await sendSubscription("SUBSCRIPTION_CREATED", sub);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await subOf(s.organizationId))?.providerSubscriptionId).toBeUndefined();
    expect((await audits(s.organizationId)).some((a) => /too_old/.test(a.description ?? ""))).toBe(true);
  });

  test("regressão com a flag desligada: fatura com checkoutSession null segue o caminho de sempre", async () => {
    const ids = await t.run(async (ctx) => {
      const now = Date.now();
      const organizationId = await ctx.db.insert("organizations", { name: "Org Fatura", slug: "org-fatura", settings: { timezone: "UTC", currency: "BRL" }, billing: trialBilling(), createdAt: now, updatedAt: now });
      await ctx.db.insert("orgSubscriptions", { organizationId, billingProvider: "asaas", providerCustomerId: "cus_fake_invoice", providerSubscriptionId: "sub_fake_inv", billingCycle: "monthly", paymentStatus: "pending", pendingPlanChange: { plan: "profissional", at: now }, createdAt: now, updatedAt: now });
      return { organizationId };
    });
    const sub = asaas.addCardSubscription({ id: "sub_fake_inv", checkoutSession: null, value: 497, nextDueDate: "2027-01-07", billingType: "UNDEFINED", customer: "cus_fake_invoice", externalReference: ids.organizationId });
    const pay = asaas.addPayment(sub, { status: "RECEIVED", dueDate: "2026-12-07" });
    await sendPayment("PAYMENT_RECEIVED", { id: pay.id, subscription: sub.id, checkoutSession: null });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await orgOf(ids.organizationId))?.billing?.status).toBe("active");
    const ev = (await events())[0];
    expect(ev.status).toBe("processed");
    expect(ev.providerCheckoutId).toBeUndefined();
    expect((await subOf(ids.organizationId))?.paymentMethod).toBeUndefined();
    expect(asaas.calls.some((c) => c.path.startsWith("/checkouts") || (c.path === "/subscriptions" && c.method === "GET"))).toBe(false);
  });

  test("valor diferente do gravado (centavos) não vincula", async () => {
    const s = await seedPending(trialBilling());
    const sub = asaas.addCardSubscription({ checkoutSession: s.checkoutId, value: 397, nextDueDate: "2027-01-27" });
    await sendSubscription("SUBSCRIPTION_CREATED", sub);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await subOf(s.organizationId))?.providerSubscriptionId).toBeUndefined();
  });

  test("checkout desconhecido (sem pendência): assinatura órfã, nada muda, aparece no relatório", async () => {
    const s = await seedPending(trialBilling());
    const sub = asaas.addCardSubscription({ checkoutSession: "checkout-desconhecido", value: 497, nextDueDate: "2027-01-27" });
    await sendSubscription("SUBSCRIPTION_CREATED", sub);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await subOf(s.organizationId))?.providerSubscriptionId).toBeUndefined();
    const ev = (await events())[0];
    expect(ev.status).toBe("failed");
    expect(ev.error).toMatch(/^checkout_orphan/);
    const report = await t.query(internal.opsBilling.internalBillingReport, { now: NOW });
    expect(report.cardOrphans).toEqual([expect.objectContaining({ event: "SUBSCRIPTION_CREATED", reason: expect.stringMatching(/^checkout_orphan/) })]);
    expect(JSON.stringify(report.cardOrphans)).not.toContain("checkout-desconhecido");
  });

  test("dois candidatos para o mesmo checkout: ambíguo, não vincula", async () => {
    const s = await seedPending(trialBilling());
    asaas.addCardSubscription({ checkoutSession: s.checkoutId, value: 497, nextDueDate: "2027-01-27" });
    asaas.addCardSubscription({ checkoutSession: s.checkoutId, value: 497, nextDueDate: "2027-01-27" });
    await sendCheckout("CHECKOUT_PAID", s.checkoutId);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await subOf(s.organizationId))?.providerSubscriptionId).toBeUndefined();
    expect((await events())[0]).toMatchObject({ status: "failed", error: "checkout_orphan: ambiguous" });
    expect((await audits(s.organizationId)).some((a) => a.severity === "high" && /2 assinaturas candidatas/.test(a.description ?? ""))).toBe(true);
  });

  test("idempotente em corrida: o 2º vínculo da mesma assinatura é `already`, um audit só", async () => {
    const s = await seedPending(trialBilling());
    const sub = asaas.addCardSubscription({ checkoutSession: s.checkoutId, value: 497, nextDueDate: "2027-01-27" });
    const cand = { id: sub.id, customer: sub.customer, value: sub.value, cycle: sub.cycle, billingType: sub.billingType, checkoutSession: sub.checkoutSession, externalReference: null, status: "ACTIVE", deleted: false };
    const a = await t.mutation(internal.billingAsaas.internalLinkCheckoutSubscription, { organizationId: s.organizationId, checkoutId: s.checkoutId, subscription: cand });
    const b = await t.mutation(internal.billingAsaas.internalLinkCheckoutSubscription, { organizationId: s.organizationId, checkoutId: s.checkoutId, subscription: cand });
    expect([a.outcome, b.outcome]).toEqual(["linked", "already"]);
    expect((await audits(s.organizationId)).filter((x) => /Cartão cadastrado/.test(JSON.stringify(x.metadata ?? {})))).toHaveLength(1);
  });

  test("assinatura por fatura anterior (nunca paga) sai no vínculo: faturas abertas canceladas e DELETE agendado", async () => {
    const s = await seedPending(trialBilling(), { withInvoiceSub: "sub_fake_invoice_old" });
    await t.run(async (ctx) => {
      await ctx.db.insert("billingInvoices", { organizationId: s.organizationId, source: "asaas", kind: "subscription", description: "fatura", amountCents: 49_700, dueDate: NOW + 20 * DAY, status: "pending", providerPaymentId: "pay_fake_old", providerSubscriptionId: "sub_fake_invoice_old", createdBy: "system", createdAt: NOW, updatedAt: NOW });
    });
    const sub = asaas.addCardSubscription({ checkoutSession: s.checkoutId, value: 497, nextDueDate: "2027-01-27" });
    await sendSubscription("SUBSCRIPTION_CREATED", sub);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const after = await subOf(s.organizationId);
    expect(after).toMatchObject({ providerSubscriptionId: sub.id, lastProviderSubscriptionId: "sub_fake_invoice_old", paymentMethod: "card" });
    expect((await invoices(s.organizationId)).find((i) => i.providerPaymentId === "pay_fake_old")?.status).toBe("canceled");
    expect(asaas.calls.some((c) => c.method === "DELETE" && c.path === "/subscriptions/sub_fake_invoice_old")).toBe(true);
    // O SUBSCRIPTION_DELETED tardio da antiga (outro cliente: o nosso da fatura) só registra, sem "cliente divergente".
    const old = asaas.addCardSubscription({ id: "sub_fake_invoice_old", checkoutSession: null, value: 497, nextDueDate: "2026-12-27", billingType: "UNDEFINED", customer: "cus_fake_invoice", externalReference: s.organizationId });
    old.deleted = true;
    old.status = "INACTIVE";
    await sendSubscription("SUBSCRIPTION_DELETED", old);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const ev = (await events()).find((e) => e.event === "SUBSCRIPTION_DELETED");
    expect(ev).toMatchObject({ status: "processed", error: "assinatura encerrada pelo app" });
    expect((await audits(s.organizationId)).some((a) => /cliente do pagamento diverge/.test(a.description ?? ""))).toBe(false);
    expect((await subOf(s.organizationId))?.providerSubscriptionId).toBe(sub.id);
  });
});

describe("expiração e conciliação (D13)", () => {
  test("CHECKOUT_EXPIRED limpa o pendente; evento de checkout já vinculado/desconhecido é ignorado", async () => {
    const s = await seedPending(trialBilling());
    await sendCheckout("CHECKOUT_EXPIRED", s.checkoutId);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const after = await subOf(s.organizationId);
    expect(after?.pendingCheckout).toBeUndefined();
    expect(after?.pendingCheckoutId).toBeUndefined();
    await sendCheckout("CHECKOUT_PAID", s.checkoutId);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const evs = await events();
    expect(evs.map((e) => e.status).sort()).toEqual(["ignored", "processed"]);
  });

  test("cadeia agendada acha a assinatura sem webhook nenhum (lista com checkoutSession)", async () => {
    const s = await seedPending(trialBilling());
    asaas.addCardSubscription({ checkoutSession: s.checkoutId, value: 497, nextDueDate: "2027-01-27" });
    await t.action(internal.billingAsaas.internalReconcileCheckout, { organizationId: s.organizationId, checkoutId: s.checkoutId, step: 0 });
    expect((await subOf(s.organizationId))?.paymentMethod).toBe("card");
    // Uma busca só: as de cartão mais recentes (`order=desc`), filtradas pelo checkoutSession (o Asaas não
    // copia o externalReference do checkout, E2E 08/12).
    const lists = asaas.calls.filter((c) => c.method === "GET" && c.path === "/subscriptions");
    expect(lists).toHaveLength(1);
    expect(lists[0].query.get("billingType")).toBe("CREDIT_CARD");
    expect(lists[0].query.get("order")).toBe("desc");
    expect(lists[0].query.get("externalReference")).toBeNull();
  });

  test("sem assinatura: agenda o próximo passo; depois de vencido há 1 h, limpa (abandonado); zumbi para", async () => {
    const s = await seedPending(trialBilling());
    await t.action(internal.billingAsaas.internalReconcileCheckout, { organizationId: s.organizationId, checkoutId: s.checkoutId, step: 0 });
    const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(jobs.some((j) => j.name.includes("internalReconcileCheckout") && j.state.kind === "pending" && (j.args[0] as { step: number }).step === 1)).toBe(true);
    // Token anti-zumbi: outro checkout id não faz nada.
    const before = asaas.calls.length;
    await t.action(internal.billingAsaas.internalReconcileCheckout, { organizationId: s.organizationId, checkoutId: "outro", step: 0 });
    expect(asaas.calls.length).toBe(before);
    vi.setSystemTime(NOW + 2 * 60 * 60_000 + 1);
    await t.action(internal.billingAsaas.internalReconcileCheckout, { organizationId: s.organizationId, checkoutId: s.checkoutId, step: 2 });
    expect((await subOf(s.organizationId))?.pendingCheckout).toBeUndefined();
  });

  test("vencido + 1 h com assinatura divergente: pendente limpo, audit high UMA vez; o órfão segue no relatório", async () => {
    const s = await seedPending(trialBilling());
    const sub = asaas.addCardSubscription({ checkoutSession: s.checkoutId, value: 1, nextDueDate: "2027-01-27" });
    await sendSubscription("SUBSCRIPTION_CREATED", sub);
    await runImmediate();
    expect((await subOf(s.organizationId))?.pendingCheckout).toBeDefined(); // antes de vencer: fica
    vi.setSystemTime(NOW + 2 * 60 * 60_000 + 1);
    await t.action(internal.billingAsaas.internalReconcileCheckout, { organizationId: s.organizationId, checkoutId: s.checkoutId, step: 2 });
    await t.action(internal.billingAsaas.internalReconcileCheckout, { organizationId: s.organizationId, checkoutId: s.checkoutId, step: 3 });
    expect((await subOf(s.organizationId))?.pendingCheckout).toBeUndefined();
    const cleared = (await audits(s.organizationId)).filter((a) => /checkout vencido com assinatura divergente/.test(a.description ?? ""));
    expect(cleared).toHaveLength(1);
    expect(cleared[0].severity).toBe("high");
    const report = await t.query(internal.opsBilling.internalBillingReport, { now: Date.now() });
    expect(report.cardOrphans.length).toBeGreaterThanOrEqual(1);
  });

  test("varredura diária do cron: pendente com mais de 1 h ganha uma conciliação", async () => {
    const s = await seedPending(trialBilling());
    vi.setSystemTime(NOW + 2 * 60 * 60_000);
    await t.mutation(internal.billingCron.internalBillingTick, {});
    const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    const sweep = jobs.filter((j) => j.name.includes("internalReconcileCheckout") && j.state.kind === "pending");
    expect(sweep.map((j) => j.args[0])).toEqual([{ organizationId: s.organizationId, checkoutId: s.checkoutId, step: 4 }]);
  });

  test("retorno ?checkout=ok: uma conciliação, no máximo 1 a cada 15 s por org; settings:manage", async () => {
    const s = await seedPending(trialBilling());
    const as = t.withIdentity({ subject: `${s.userId}|s1` });
    expect(await as.action(api.billing.confirmCheckout, { organizationId: s.organizationId })).toEqual({ state: "pending" });
    asaas.addCardSubscription({ checkoutSession: s.checkoutId, value: 497, nextDueDate: "2027-01-27" });
    const before = asaas.calls.length;
    expect(await as.action(api.billing.confirmCheckout, { organizationId: s.organizationId })).toEqual({ state: "pending" });
    expect(asaas.calls.length).toBe(before); // limitado (15 s)
    vi.setSystemTime(NOW + 16_000);
    expect(await as.action(api.billing.confirmCheckout, { organizationId: s.organizationId })).toEqual({ state: "linked" });
    const stranger = await t.run(async (ctx) => ctx.db.insert("users", { email: "x@acme.com.br" }));
    await expect(t.withIdentity({ subject: `${stranger}|s1` }).action(api.billing.confirmCheckout, { organizationId: s.organizationId })).rejects.toThrow();
    // M4: só `settings:view` (gerente) não concilia: a função escreve.
    const viewer = await t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", { email: "gerente@acme.com.br" });
      await ctx.db.insert("teamMembers", { organizationId: s.organizationId, userId, name: "Gerente", role: "manager", type: "human", status: "active", createdAt: NOW, updatedAt: NOW });
      return userId;
    });
    await expect(t.withIdentity({ subject: `${viewer}|s1` }).action(api.billing.confirmCheckout, { organizationId: s.organizationId })).rejects.toThrow();
  });
});

describe("op internalAsaasUpdateWebhookEvents", () => {
  test("dry run mostra o que falta; real faz PUT só da lista; depois fica up_to_date; sem webhook = missing", async () => {
    vi.stubEnv("CONVEX_SITE_URL", "https://fake-deploy.convex.site");
    expect((await t.action(internal.opsBilling.internalAsaasUpdateWebhookEvents, {})).action).toBe("missing");
    asaas.webhooks.push({ id: "wh_fake", url: "https://fake-deploy.convex.site/webhooks/asaas", events: ["PAYMENT_CREATED", "PAYMENT_RECEIVED", "PAYMENT_AUTHORIZED"] });
    const dry = await t.action(internal.opsBilling.internalAsaasUpdateWebhookEvents, { email: "ops@acme.com.br" });
    expect(dry).toMatchObject({ dryRun: true, action: "would_update" });
    expect(dry.missingEvents).toEqual(expect.arrayContaining(["CHECKOUT_PAID", "CHECKOUT_EXPIRED", "SUBSCRIPTION_CREATED", "PAYMENT_CREDIT_CARD_CAPTURE_REFUSED"]));
    expect(dry.missingEvents).not.toContain("PAYMENT_RECEIVED_IN_CASH");
    expect(dry.email).not.toBe("ops@acme.com.br");
    expect(asaas.calls.some((c) => c.method === "PUT")).toBe(false);
    const real = await t.action(internal.opsBilling.internalAsaasUpdateWebhookEvents, { dryRun: false });
    expect(real.action).toBe("updated");
    const put = asaas.calls.find((c) => c.method === "PUT" && c.path === "/webhooks/wh_fake");
    expect(Object.keys(put!.body!)).toEqual(["events"]);
    // UNIÃO: o evento que já estava ligado (e o app não lista) continua.
    expect(put!.body!.events).toEqual(expect.arrayContaining(["PAYMENT_AUTHORIZED", "PAYMENT_CREATED", "CHECKOUT_PAID", "SUBSCRIPTION_CREATED"]));
    expect(new Set(put!.body!.events as string[]).size).toBe((put!.body!.events as string[]).length);
    expect((await t.action(internal.opsBilling.internalAsaasUpdateWebhookEvents, {})).action).toBe("up_to_date");
  });
});

describe("relatório do operador", () => {
  test("paymentMethod, cardIssue e repriceBlocked por org", async () => {
    const s = await seedPending(trialBilling());
    const sub = asaas.addCardSubscription({ checkoutSession: s.checkoutId, value: 497, nextDueDate: "2027-01-27" });
    await t.action(internal.billingAsaas.internalReconcileCheckout, { organizationId: s.organizationId, checkoutId: s.checkoutId, step: 0 });
    await t.run(async (ctx) => {
      const row = await ctx.db.query("orgSubscriptions").withIndex("by_provider_subscription", (q) => q.eq("providerSubscriptionId", sub.id)).first();
      await ctx.db.patch(row!._id, { cardIssue: { paymentId: "pay_fake", at: NOW } });
    });
    const report = await t.query(internal.opsBilling.internalBillingReport, { now: NOW });
    const row = report.rows.find((r) => r.organizationId === s.organizationId)!;
    expect(row).toMatchObject({ paymentMethod: "card", cardIssue: true, repriceBlocked: false });
  });
});
