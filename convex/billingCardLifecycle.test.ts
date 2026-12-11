/// <reference types="vite/client" />
/**
 * Cartão recorrente, PR 3: ciclo de vida da assinatura no cartão (troca para cartão / trocar cartão,
 * upgrade, reativação, downgrade, cancelar e reembolsar com checkout aberto). Asaas falso com a forma
 * dos payloads do spike de 07/12. Regras: a antiga só cai depois do 1º pagamento CONFIRMADO da nova;
 * nunca PUT de data em assinatura de cartão; cartão -> fatura não é self-service; VIP intocado.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import * as billing from "./billing";
import { itemsTotal } from "./lib/checkoutItems.test-helper";
import { FakeAsaas, webhookBody, type FakePayment, type FakeSub } from "./lib/asaasCardFake.test-helper";
import { assertMatchesReturns } from "./lib/assertMatchesValidator.test-helper";
import { periodEndAfter } from "./lib/billingPeriod";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
// Cada caso drena o webhook + a cadeia de conciliação inteira (24 h simuladas): sob carga passa dos 5 s padrão.
vi.setConfig({ testTimeout: 30_000 });
let t: TestConvex<typeof schema>;
let asaas: FakeAsaas;
const NOW = Date.UTC(2026, 11, 7, 15);
const DAY = 86_400_000;
const TOKEN = "token-do-webhook-fake-com-mais-de-32-caracteres";
const PAID_DUE = Date.UTC(2026, 10, 27); // fatura do ciclo atual (paga), vence 27/11
const PERIOD_END = periodEndAfter(PAID_DUE, "monthly"); // 27/12
// Datas do Asaas escritas à mão (não pela mesma função do código): o ciclo pago acaba em 27/12 (meia-noite UTC).
// Reativar cobra NO dia 27 (sem sobreposição nem buraco); a troca D12 cobra 1 dia antes, 26/12.
const REACTIVATE_DUE = "2026-12-27";
const SWITCH_DUE = "2026-12-26";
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

/**
 * Org pagante com a assinatura `old` no Asaas falso (cartão por padrão) e a fatura do ciclo atual paga
 * em 27/11 (`pay_old_cur`). `method: "invoice"` = assinatura por fatura (UNDEFINED, sem cartão).
 */
async function seedPaying(opts: { method?: "card" | "invoice"; plan?: "essencial" | "profissional"; b?: Partial<NonNullable<Billing>>; sub?: Record<string, unknown> } = {}) {
  const method = opts.method ?? "card";
  const old = asaas.addCardSubscription({
    checkoutSession: method === "card" ? "chk-fake-antigo" : null,
    value: 197,
    nextDueDate: "2026-12-27",
    billingType: method === "card" ? "CREDIT_CARD" : "UNDEFINED",
    customer: "cus_fake_org",
  });
  const cur = asaas.addPayment(old, { id: "pay_old_cur", status: "CONFIRMED", dueDate: "2026-11-27" });
  cur.paymentDate = "2026-11-27";
  const ids = await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org Ciclo",
      slug: `org-ciclo-${Math.random().toString(36).slice(2, 8)}`,
      settings: { timezone: "UTC", currency: "BRL" },
      billing: { status: "active", plan: opts.plan ?? "essencial", updatedAt: now, ...(opts.b ?? {}) } as NonNullable<Billing>,
      createdAt: now,
      updatedAt: now,
    });
    const userId = await ctx.db.insert("users", { email: "dono@acme.com.br" });
    await ctx.db.insert("teamMembers", { organizationId, userId, name: "Dono", role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now });
    await ctx.db.insert("orgSubscriptions", {
      organizationId,
      billingProvider: "asaas",
      providerSubscriptionId: old.id,
      providerCustomerId: "cus_fake_org",
      ...(method === "card" ? { paymentMethod: "card" as const, cardBrand: "VISA", cardLast4: "2220" } : {}),
      billingCycle: "monthly",
      paymentStatus: "ok",
      chargeCents: 19_700,
      basePriceCents: 19_700,
      currentPeriodStart: PAID_DUE,
      currentPeriodEnd: PERIOD_END,
      createdAt: now,
      updatedAt: now,
      ...(opts.sub ?? {}),
    });
    await ctx.db.insert("billingInvoices", {
      organizationId, source: "asaas", kind: "subscription", description: "ciclo atual", amountCents: 19_700, dueDate: PAID_DUE,
      status: "paid", paidAt: PAID_DUE, providerPaymentId: "pay_old_cur", providerSubscriptionId: old.id, createdBy: "system", createdAt: now, updatedAt: now,
    });
    return { organizationId, userId };
  });
  return { ...ids, old };
}
type Seed = Awaited<ReturnType<typeof seedPaying>>;
const as = (s: Seed) => t.withIdentity({ subject: `${s.userId}|s1` });
const subOf = (id: Id<"organizations">) => t.run((ctx) => ctx.db.query("orgSubscriptions").withIndex("by_organization", (q) => q.eq("organizationId", id)).first());
const orgOf = (id: Id<"organizations">) => t.run((ctx) => ctx.db.get(id));
const invoices = (id: Id<"organizations">) => t.run((ctx) => ctx.db.query("billingInvoices").withIndex("by_organization_and_due_date", (q) => q.eq("organizationId", id)).collect());
const notices = (id: Id<"organizations">) => t.run((ctx) => ctx.db.query("notifications").withIndex("by_organization", (q) => q.eq("organizationId", id)).collect());

async function post(event: string, entity: { payment?: object; subscription?: object }) {
  await t.fetch("/webhooks/asaas", {
    method: "POST",
    headers: { "Content-Type": "application/json", "asaas-access-token": TOKEN },
    body: JSON.stringify(webhookBody(event, entity, `evt_${++evtSeq}&1`)),
  });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
}
/** A pessoa paga o checkout: o Asaas cria a assinatura (cliente NOVO, criado por ele) e a 1ª cobrança. */
function payCheckout(opts: { status?: string; dueDate: string }): { sub: FakeSub; pay: FakePayment } {
  const c = asaas.checkouts[asaas.checkouts.length - 1];
  const value = itemsTotal(c.body);
  const cycle = (c.body.subscription as { cycle: "MONTHLY" | "YEARLY" }).cycle;
  const sub = asaas.addCardSubscription({ checkoutSession: c.id, value, cycle, nextDueDate: opts.dueDate, customer: "cus_fake_novo" });
  sub.creditCard = { creditCardNumber: "****8275", creditCardBrand: "MASTERCARD", creditCardToken: "<mascarado>" };
  const pay = asaas.addPayment(sub, { status: opts.status ?? "PENDING", dueDate: opts.dueDate });
  pay.creditCard = sub.creditCard;
  return { sub, pay };
}
const confirm = async (sub: FakeSub, pay: FakePayment) => {
  pay.status = "CONFIRMED";
  pay.confirmedDate = pay.dueDate;
  pay.paymentDate = pay.dueDate;
  await post("PAYMENT_CONFIRMED", { payment: { id: pay.id, subscription: sub.id, checkoutSession: sub.checkoutSession } });
};
const noDatePut = () => asaas.calls.filter((c) => c.method === "PUT" && c.path.startsWith("/subscriptions/") && c.body && "nextDueDate" in c.body);

describe("upgrade justo com cartão (U1): cobrança avulsa no cartão salvo, sem checkout", () => {
  beforeEach(() => vi.stubEnv("BILLING_CARD_CHECKOUT", "on"));
  // 07/12 -> 27/12: 20 dias de um ciclo de 30. Essencial (197) -> Profissional (497): 300 × 20/30 = R$ 200,00.
  test("cobra o pró-rata no cartão da assinatura (token + customer dela), PUT do valor depois do pagamento, plano já vale", async () => {
    const s = await seedPaying({ plan: "essencial" });
    const preview = await as(s).query(api.billing.previewCheckout, { organizationId: s.organizationId, plan: "profissional", cycle: "monthly", mode: "change", now: NOW });
    expect(preview.quote).toMatchObject({ method: "card", timing: "now", prorataBrl: 200, daysRemaining: 20, nextChargeAt: "2026-12-27", newChargeBrl: 497 });
    const out = await as(s).action(api.billing.changePlan, { organizationId: s.organizationId, plan: "profissional", cycle: "monthly" });
    assertMatchesReturns(out, billing.changePlan);
    expect(out).toMatchObject({ kind: "upgrade", status: "paid", invoiceUrl: null, effectiveAt: null, chargedCents: 20_000 });
    expect(out.checkoutUrl).toBeUndefined();
    expect(asaas.checkouts).toHaveLength(0);
    const charge = asaas.posted("POST", "/payments").filter((c) => c.path === "/payments");
    expect(charge).toHaveLength(1);
    expect(charge[0].body).toMatchObject({ customer: "cus_fake_org", billingType: "CREDIT_CARD", value: preview.quote?.prorataBrl, creditCardToken: "<mascarado>" });
    const put = asaas.posted("PUT", `/subscriptions/${s.old.id}`);
    expect(put.map((c) => c.body)).toEqual([{ value: 497, cycle: "MONTHLY", description: "HNBCRM Profissional mensal", updatePendingPayments: true }]);
    expect(asaas.calls.indexOf(put[0])).toBeGreaterThan(asaas.calls.indexOf(charge[0]));
    expect(noDatePut()).toEqual([]);
    expect((await orgOf(s.organizationId))?.billing).toMatchObject({ status: "active", plan: "profissional" });
    expect(await subOf(s.organizationId)).toMatchObject({ providerSubscriptionId: s.old.id, chargeCents: 49_700, currentPeriodEnd: PERIOD_END });
  });

  test("depois da troca de cartão (cliente novo criado pelo checkout), o token usado é o do cliente novo", async () => {
    vi.stubEnv("BILLING_CARD_CHECKOUT", "on");
    const s = await seedPaying({ method: "invoice", plan: "essencial" });
    await as(s).action(api.billing.startPaymentMethodSwitch, { organizationId: s.organizationId, to: "card" });
    const { sub, pay } = payCheckout({ dueDate: SWITCH_DUE });
    await post("SUBSCRIPTION_CREATED", { subscription: { ...sub } });
    vi.setSystemTime(PERIOD_END - DAY + 3_600_000);
    await confirm(sub, pay);
    expect(await subOf(s.organizationId)).toMatchObject({ providerSubscriptionId: sub.id, providerCustomerId: "cus_fake_novo", paymentMethod: "card" });
    const out = await as(s).action(api.billing.changePlan, { organizationId: s.organizationId, plan: "profissional", cycle: "monthly" });
    expect(out.status).toBe("paid");
    const charge = asaas.posted("POST", "/payments").filter((c) => c.path === "/payments");
    expect(charge[0].body).toMatchObject({ customer: "cus_fake_novo", billingType: "CREDIT_CARD" });
    // v0.84.1: a assinatura nova da troca de cartão ganha a descrição (só descrição) e o PUT do upgrade leva a do plano novo.
    expect(asaas.posted("PUT", `/subscriptions/${sub.id}`).map((c) => c.body)).toEqual([
      { description: "HNBCRM Essencial mensal", updatePendingPayments: false },
      { value: 497, cycle: "MONTHLY", description: "HNBCRM Profissional mensal", updatePendingPayments: true },
    ]);
  });

  test("por fatura: cobrança avulsa UNDEFINED (sem checkout, sem assinatura nova) e o link da fatura", async () => {
    const s = await seedPaying({ method: "invoice", plan: "essencial" });
    const out = await as(s).action(api.billing.changePlan, { organizationId: s.organizationId, plan: "profissional", cycle: "monthly" });
    expect(out).toMatchObject({ status: "invoice", chargedCents: 20_000, invoiceUrl: expect.stringMatching(/^https:\/\/sandbox\.asaas\.com\//) });
    expect(asaas.checkouts).toHaveLength(0);
    expect(asaas.posted("POST", "/subscriptions")).toHaveLength(0);
    expect(asaas.posted("POST", "/payments").filter((c) => c.path === "/payments")[0].body).toMatchObject({ billingType: "UNDEFINED", customer: "cus_fake_org" });
    expect((await orgOf(s.organizationId))?.billing?.plan).toBe("essencial");
  });

  test("checkout de troca de cartão aberto: o upgrade espera (nada é cobrado)", async () => {
    vi.stubEnv("BILLING_CARD_CHECKOUT", "on");
    const s = await seedPaying({ plan: "essencial" });
    await as(s).action(api.billing.startPaymentMethodSwitch, { organizationId: s.organizationId, to: "card" });
    vi.setSystemTime(NOW + 61_000);
    await expect(as(s).action(api.billing.changePlan, { organizationId: s.organizationId, plan: "profissional", cycle: "monthly" })).rejects.toThrow();
    expect(asaas.posted("POST", "/payments").filter((c) => c.path === "/payments")).toHaveLength(0);
  });
});

describe("flag desligada (main/PR 3 antigo): upgrade com cartão por checkout, fatura por assinatura nova", () => {
  test("checkout com valor cheio e 1ª cobrança hoje; plano só troca no 1º pagamento; antiga cai depois; a paga depois do pedido é estornada, a do ciclo corrente nunca", async () => {
    const s = await seedPaying({ plan: "essencial" });
    const preview = await as(s).query(api.billing.previewCheckout, { organizationId: s.organizationId, plan: "profissional", cycle: "monthly", mode: "change", now: NOW });
    const out = await as(s).action(api.billing.changePlan, { organizationId: s.organizationId, plan: "profissional", cycle: "monthly" });
    assertMatchesReturns(out, billing.changePlan);
    expect(out).toMatchObject({ kind: "upgrade", invoiceUrl: null, effectiveAt: null, checkoutUrl: expect.stringMatching(/^https:\/\/sandbox\.asaas\.com\//) });
    const body = asaas.checkouts[0].body;
    expect(body.subscription).toEqual({ cycle: "MONTHLY", nextDueDate: "2026-12-07" });
    expect(itemsTotal(body)).toBe(preview.chargeBrl);
    // T4: sem endereço gravado, rota B (o cliente que a org já tem no Asaas), nunca junto com customerData.
    expect(body.customer).toBe("cus_fake_org");
    expect(body).not.toHaveProperty("customerData");
    expect(asaas.posted("POST", "/subscriptions")).toHaveLength(0); // nada de assinatura por fatura
    expect((await subOf(s.organizationId))?.pendingCheckout?.kind).toBe("upgrade");

    // Pagou o checkout: vincula como pendingUpgrade; o plano NÃO muda.
    const { sub, pay } = payCheckout({ dueDate: "2026-12-07" });
    await post("SUBSCRIPTION_CREATED", { subscription: { ...sub } });
    let row = await subOf(s.organizationId);
    expect(row?.pendingUpgrade).toMatchObject({ subscriptionId: sub.id, plan: "profissional", kind: "upgrade", customerId: "cus_fake_novo", at: NOW });
    expect(row?.providerSubscriptionId).toBe(s.old.id);
    expect((await orgOf(s.organizationId))?.billing?.plan).toBe("essencial");

    // Na antiga: uma cobrança paga DEPOIS do pedido (duplicada) e a do ciclo corrente (paga antes).
    const dup = asaas.addPayment(s.old, { id: "pay_old_dup", status: "CONFIRMED", dueDate: "2026-12-27" });
    dup.paymentDate = "2026-12-07";
    vi.setSystemTime(NOW + 60_000);
    await confirm(sub, pay);
    const org = await orgOf(s.organizationId);
    expect(org?.billing).toMatchObject({ status: "active", plan: "profissional" });
    row = await subOf(s.organizationId);
    expect(row).toMatchObject({
      providerSubscriptionId: sub.id,
      providerCustomerId: "cus_fake_novo",
      paymentMethod: "card",
      cardBrand: "MASTERCARD",
      cardLast4: "8275",
      lastProviderSubscriptionId: s.old.id,
    });
    expect(row?.pendingUpgrade).toBeUndefined();
    expect(row?.pendingUpgradeSubscriptionId).toBeUndefined();
    const refunds = asaas.calls.filter((c) => c.method === "POST" && c.path.endsWith("/refund")).map((c) => c.path);
    expect(refunds).toEqual(["/payments/pay_old_dup/refund"]);
    expect(asaas.calls.some((c) => c.method === "DELETE" && c.path === `/subscriptions/${s.old.id}`)).toBe(true);
    expect(noDatePut()).toEqual([]);
    const types = (await notices(s.organizationId)).map((n) => n.type);
    expect(types).toContain("plan_changed");
  });

  test("upgrade por fatura (assinatura sem cartão) segue como antes: assinatura UNDEFINED, sem checkout", async () => {
    const s = await seedPaying({ method: "invoice", plan: "essencial" });
    const out = await as(s).action(api.billing.changePlan, { organizationId: s.organizationId, plan: "profissional", cycle: "monthly" });
    expect(out.checkoutUrl).toBeUndefined();
    expect(asaas.checkouts).toHaveLength(0);
    expect(asaas.posted("POST", "/subscriptions")[0].body?.billingType).toBe("UNDEFINED");
  });
  test("cancelamento agendado depois do pedido de upgrade com cartão: o vínculo não age", async () => {
    const s = await seedPaying({ plan: "essencial" });
    await as(s).action(api.billing.changePlan, { organizationId: s.organizationId, plan: "profissional", cycle: "monthly" });
    await t.run(async (ctx) => {
      const row = await ctx.db.query("orgSubscriptions").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).first();
      await ctx.db.patch(row!._id, { cancelAt: PERIOD_END });
    });
    const { sub } = payCheckout({ dueDate: "2026-12-07" });
    await post("SUBSCRIPTION_CREATED", { subscription: { ...sub } });
    expect((await subOf(s.organizationId))?.pendingUpgrade).toBeUndefined();
  });

  test("upgrade por fatura grava o espelho indexado do pendingUpgrade", async () => {
    const s = await seedPaying({ method: "invoice", plan: "essencial" });
    await as(s).action(api.billing.changePlan, { organizationId: s.organizationId, plan: "profissional", cycle: "monthly" });
    const row = await subOf(s.organizationId);
    expect(row?.pendingUpgradeSubscriptionId).toBe(row?.pendingUpgrade?.subscriptionId);
    expect(row?.pendingUpgradeSubscriptionId).toBeDefined();
  });
});

describe("trocar a forma de pagamento (switch) — datas D12", () => {
  test("fatura -> cartão: 1ª cobrança no fim do ciclo − 1 dia; a fatura antiga cai só depois do 1º pagamento; aviso de troca sem plan_changed", async () => {
    vi.stubEnv("BILLING_CARD_CHECKOUT", "on");
    const s = await seedPaying({ method: "invoice" });
    // Fatura do próximo ciclo já gerada na antiga (aberta).
    await t.run(async (ctx) => {
      await ctx.db.insert("billingInvoices", { organizationId: s.organizationId, source: "asaas", kind: "subscription", description: "próximo ciclo", amountCents: 19_700, dueDate: PERIOD_END, status: "pending", providerPaymentId: "pay_old_next", providerSubscriptionId: s.old.id, createdBy: "system", createdAt: NOW, updatedAt: NOW });
    });
    const out = await as(s).action(api.billing.startPaymentMethodSwitch, { organizationId: s.organizationId, to: "card" });
    assertMatchesReturns(out, billing.startPaymentMethodSwitch);
    const due = SWITCH_DUE;
    expect(out.firstChargeOn).toBe(due);
    expect(asaas.checkouts[0].body.subscription).toEqual({ cycle: "MONTHLY", nextDueDate: due });
    expect(itemsTotal(asaas.checkouts[0].body)).toBe(197); // mesmo valor (trava respeitada)
    // T4: sem endereço de cobrança gravado, rota B (cliente atual no Asaas); o GET /customers não é mais fonte.
    expect(asaas.checkouts[0].body.customer).toBe("cus_fake_org");
    expect(asaas.checkouts[0].body).not.toHaveProperty("customerData");
    expect(asaas.calls.some((c) => c.method === "GET" && c.path.startsWith("/customers/"))).toBe(false);
    expect((await subOf(s.organizationId))?.pendingCheckout?.kind).toBe("switch");

    const { sub, pay } = payCheckout({ dueDate: due });
    await post("SUBSCRIPTION_CREATED", { subscription: { ...sub } });
    // Vinculado, mas a antiga continua sendo a da org até o 1º pagamento da nova.
    let row = await subOf(s.organizationId);
    expect(row?.providerSubscriptionId).toBe(s.old.id);
    expect(row?.paymentMethod).toBeUndefined();
    expect(row?.pendingUpgrade?.kind).toBe("switch");
    expect((await invoices(s.organizationId)).find((i) => i.providerPaymentId === "pay_old_next")?.status).toBe("pending");
    expect(asaas.calls.some((c) => c.method === "DELETE")).toBe(false);

    vi.setSystemTime(PERIOD_END - DAY + 3_600_000);
    await confirm(sub, pay);
    row = await subOf(s.organizationId);
    expect(row).toMatchObject({ providerSubscriptionId: sub.id, paymentMethod: "card", providerCustomerId: "cus_fake_novo" });
    expect((await orgOf(s.organizationId))?.billing).toMatchObject({ status: "active", plan: "essencial" });
    expect((await invoices(s.organizationId)).find((i) => i.providerPaymentId === "pay_old_next")?.status).toBe("canceled");
    expect(asaas.calls.some((c) => c.method === "DELETE" && c.path === `/subscriptions/${s.old.id}`)).toBe(true);
    // A do ciclo corrente (paga antes do pedido) nunca é estornada.
    expect(asaas.calls.filter((c) => c.path.endsWith("/refund"))).toEqual([]);
    const ns = await notices(s.organizationId);
    expect(ns.map((n) => n.type)).not.toContain("plan_changed");
    expect(ns.find((n) => n.type === "plan_payment_received")?.title).toBe("Cartão cadastrado: cobrança automática ativa");
    expect(ns.find((n) => n.type === "plan_payment_received")?.data).toMatchObject({ paymentMethod: "card" });
    expect(noDatePut()).toEqual([]);
  });

  test("fatura da antiga paga DEPOIS do pedido de troca é estornada quando o cartão confirma", async () => {
    vi.stubEnv("BILLING_CARD_CHECKOUT", "on");
    const s = await seedPaying({ method: "invoice" });
    await as(s).action(api.billing.startPaymentMethodSwitch, { organizationId: s.organizationId, to: "card" });
    const { sub, pay } = payCheckout({ dueDate: SWITCH_DUE });
    await post("SUBSCRIPTION_CREATED", { subscription: { ...sub } });
    const late = asaas.addPayment(s.old, { id: "pay_old_late", status: "RECEIVED", dueDate: "2026-12-27" });
    late.paymentDate = "2026-12-08";
    vi.setSystemTime(NOW + 2 * DAY);
    await confirm(sub, pay);
    expect(asaas.calls.filter((c) => c.path.endsWith("/refund")).map((c) => c.path)).toEqual(["/payments/pay_old_late/refund"]);
  });

  test("trocar cartão com cobrança recusada em aberto: 1ª cobrança HOJE (quita o atraso); vale com a flag desligada", async () => {
    const s = await seedPaying({ sub: { cardIssue: { paymentId: "pay_fake_refused", at: NOW - DAY } } });
    const out = await as(s).action(api.billing.startPaymentMethodSwitch, { organizationId: s.organizationId, to: "card" });
    expect(out.firstChargeOn).toBe("2026-12-07");
  });

  test("passar para cartão segue a flag; cartão -> fatura não é self-service (D10); pendências bloqueiam", async () => {
    const s = await seedPaying({ method: "invoice" });
    await expect(as(s).action(api.billing.startPaymentMethodSwitch, { organizationId: s.organizationId, to: "card" })).rejects.toThrow(/cartão ainda não está disponível/);
    const c = await seedPaying();
    await expect(as(c).action(api.billing.startPaymentMethodSwitch, { organizationId: c.organizationId, to: "invoice" })).rejects.toThrow(/voltar a pagar por fatura/);
    const canceling = await seedPaying({ sub: { cancelAt: PERIOD_END } });
    await expect(as(canceling).action(api.billing.startPaymentMethodSwitch, { organizationId: canceling.organizationId, to: "card" })).rejects.toThrow();
    const upgrading = await seedPaying({ sub: { pendingUpgrade: { subscriptionId: "sub_fake_up", plan: "profissional", cycle: "monthly", groupsAddon: false, monthlyCents: 1, chargeCents: 1, at: NOW } } });
    // `pendingUpgradeSubscriptionId` vem do contexto pelo pendingUpgrade.
    await expect(as(upgrading).action(api.billing.startPaymentMethodSwitch, { organizationId: upgrading.organizationId, to: "card" })).rejects.toThrow(/troca de plano aguardando/);
    expect(asaas.checkouts).toHaveLength(0);
  });
});

describe("pré-preenchimento da troca de cartão e da reativação (T2/T4)", () => {
  const SAVED = {
    billingName: "Acme Ltda",
    billingDocument: "11222333000181",
    billingEmail: "financeiro@acme.com.br",
    billingPhone: "11900000000",
    billingAddress: { postalCode: "01001000", street: "Rua Falsa", addressNumber: "100", province: "Centro", city: "São Paulo", state: "SP", cityCode: "3550308" },
  };
  const FULL = {
    name: "Acme Ltda", cpfCnpj: "11222333000181", email: "financeiro@acme.com.br", phone: "11900000000",
    address: "Rua Falsa", addressNumber: 100, postalCode: "01001000", province: "Centro", city: 3550308,
  };

  test("dados e endereço gravados: rota A com o IBGE da busca de CEP (nunca o city do GET /customers)", async () => {
    const s = await seedPaying({ sub: SAVED });
    await as(s).action(api.billing.startPaymentMethodSwitch, { organizationId: s.organizationId, to: "card" });
    const body = asaas.checkouts[0].body;
    expect(body.customerData).toEqual(FULL);
    expect(body).not.toHaveProperty("customer");
  });

  test("troca de cartão: Asaas recusa o bloco (400) -> UMA nova tentativa sem ele; a página abre; log só com nomes de campo", async () => {
    const s = await seedPaying({ sub: SAVED });
    asaas.failIf = (c) =>
      c.method === "POST" && c.path === "/checkouts" && c.body && "customerData" in c.body
        ? { status: 400, descriptions: ["O campo cpfCnpj 11222333000181 é inválido para Acme Ltda (financeiro@acme.com.br)."] }
        : null;
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const out = await as(s).action(api.billing.startPaymentMethodSwitch, { organizationId: s.organizationId, to: "card" });
      expect(out.checkoutUrl).toMatch(/^https:\/\/sandbox\.asaas\.com\//);
      const logged = spy.mock.calls.map((c) => c.map(String).join(" ")).join("\n");
      expect(logged).toContain("campos: cpfCnpj; nova tentativa sem os dados do pagador");
      for (const leak of ["11222333000181", "Acme", "financeiro@", "é inválido"]) expect(logged).not.toContain(leak);
    } finally {
      spy.mockRestore();
    }
    const posts = asaas.posted("POST", "/checkouts").filter((c) => c.path === "/checkouts");
    expect(posts).toHaveLength(2);
    expect(posts[1].body).not.toHaveProperty("customerData");
    expect(posts[1].body).not.toHaveProperty("customer");
    expect((await subOf(s.organizationId))?.pendingCheckout?.kind).toBe("switch");
  });

  test("reativação: rota B recusada (cliente sem endereço no Asaas) -> tenta sem o customer e abre", async () => {
    const s = await seedPaying({ sub: { cancelAt: PERIOD_END } });
    await t.run(async (ctx) => {
      const row = await ctx.db.query("orgSubscriptions").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).first();
      await ctx.db.patch(row!._id, { providerSubscriptionId: undefined, lastProviderSubscriptionId: s.old.id });
    });
    // Sem cartão salvo (B1 não se aplica): segue pelo checkout.
    s.old.creditCard = null;
    asaas.payments.get("pay_old_cur")!.creditCard = null;
    asaas.failIf = (c) =>
      c.method === "POST" && c.path === "/checkouts" && c.body && "customer" in c.body
        ? { status: 400, descriptions: ["O campo address deve existir para o customer informado.", "O campo postalCode deve existir para o customer informado."] }
        : null;
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const out = await as(s).action(api.billing.reactivateSubscription, { organizationId: s.organizationId });
      expect(out).toMatchObject({ firstChargeOn: REACTIVATE_DUE });
      const logged = spy.mock.calls.map((c) => c.map(String).join(" ")).join("\n");
      expect(logged).toContain("campos: address,postalCode; nova tentativa sem o cliente");
    } finally {
      spy.mockRestore();
    }
    const posts = asaas.posted("POST", "/checkouts").filter((c) => c.path === "/checkouts");
    expect(posts.map((p) => "customer" in (p.body ?? {}))).toEqual([true, false]);
  });

  test("400 também sem o bloco: falha com a mensagem genérica e a trava sai (nova tentativa na hora)", async () => {
    const s = await seedPaying({ sub: SAVED });
    asaas.failIf = (c) => (c.method === "POST" && c.path === "/checkouts" ? { status: 400, codes: ["invalid_object"] } : null);
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(as(s).action(api.billing.startPaymentMethodSwitch, { organizationId: s.organizationId, to: "card" })).rejects.toThrow(/Não conseguimos abrir o pagamento agora/);
    } finally {
      spy.mockRestore();
    }
    expect(asaas.posted("POST", "/checkouts").filter((c) => c.path === "/checkouts")).toHaveLength(2);
    asaas.failIf = null;
    expect((await as(s).action(api.billing.startPaymentMethodSwitch, { organizationId: s.organizationId, to: "card" })).checkoutUrl).toBeTruthy();
  });
});

describe("reativação com cartão", () => {
  /** Cancelamento agendado como o `runCancel` deixa: a assinatura sai do Asaas e o id vai para `lastProviderSubscriptionId`. */
  const scheduleCancel = async (s: Seed) => {
    s.old.deleted = true;
    s.old.status = "INACTIVE";
    await t.run(async (ctx) => {
      const row = await ctx.db.query("orgSubscriptions").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).first();
      await ctx.db.patch(row!._id, { providerSubscriptionId: undefined, lastProviderSubscriptionId: s.old.id });
    });
  };

  test("B1: reativa no cartão SALVO, sem página e sem cobrança hoje: mesmo cliente, valor atual, 1ª cobrança no fim do ciclo", async () => {
    const s = await seedPaying({ sub: { cancelAt: PERIOD_END } });
    await scheduleCancel(s);
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    let out: unknown;
    try {
      out = await as(s).action(api.billing.reactivateSubscription, { organizationId: s.organizationId });
    } finally {
      spy.mockRestore();
    }
    assertMatchesReturns(out, billing.reactivateSubscription);
    expect(out).toBeNull();
    expect(asaas.checkouts).toHaveLength(0);
    const post = asaas.posted("POST", "/subscriptions");
    expect(post).toHaveLength(1);
    expect(post[0].body).toMatchObject({
      customer: "cus_fake_org", billingType: "CREDIT_CARD", value: 197, cycle: "MONTHLY", nextDueDate: REACTIVATE_DUE, creditCardToken: "<mascarado>",
    });
    // Nada cobrado hoje: nenhuma cobrança avulsa e a 1ª da nova vence no fim do ciclo pago.
    expect(asaas.posted("POST", "/payments")).toHaveLength(0);
    const row = await subOf(s.organizationId);
    expect(row?.cancelAt).toBeUndefined();
    expect(row?.providerSubscriptionId).toBeTruthy();
    expect(row?.providerSubscriptionId).not.toBe(s.old.id);
    expect(row).toMatchObject({ paymentMethod: "card", providerCustomerId: "cus_fake_org" });
    expect(row?.checkoutStartedAt).toBeUndefined();
    expect((await orgOf(s.organizationId))?.billing).toMatchObject({ status: "active", plan: "essencial" });
    // O token nunca sai do adaptador: nem no banco, nem no retorno.
    expect(JSON.stringify(row)).not.toContain("mascarado");
  });

  test("B1: token só da assinatura anterior não disponível: usa o da cobrança paga; de outro cliente não serve", async () => {
    const s = await seedPaying({ sub: { cancelAt: PERIOD_END } });
    await scheduleCancel(s);
    s.old.creditCard = null;
    await as(s).action(api.billing.reactivateSubscription, { organizationId: s.organizationId });
    expect(asaas.calls.some((c) => c.method === "GET" && c.path === "/payments/pay_old_cur")).toBe(true);
    expect(asaas.posted("POST", "/subscriptions")[0].body).toMatchObject({ creditCardToken: "<mascarado>", customer: "cus_fake_org" });
    expect(asaas.checkouts).toHaveLength(0);
  });

  test("B1: Asaas recusa o cartão salvo (400): nada criado, cai no checkout como antes", async () => {
    const s = await seedPaying({ sub: { cancelAt: PERIOD_END } });
    await scheduleCancel(s);
    asaas.failIf = (c) => (c.method === "POST" && c.path === "/subscriptions" ? { status: 400, codes: ["invalid_creditCard"] } : null);
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const out = await as(s).action(api.billing.reactivateSubscription, { organizationId: s.organizationId });
      expect(out).toMatchObject({ firstChargeOn: REACTIVATE_DUE, checkoutUrl: expect.any(String) });
    } finally {
      spy.mockRestore();
    }
    expect(asaas.checkouts).toHaveLength(1);
    expect((await subOf(s.organizationId))?.cancelAt).toBe(PERIOD_END);
  });

  test("sem cartão salvo: checkout com 1ª cobrança no cancelAt; o cancelAt só sai no vínculo (desistiu = continua cancelado)", async () => {
    const s = await seedPaying({ sub: { cancelAt: PERIOD_END } });
    await scheduleCancel(s);
    s.old.creditCard = null;
    asaas.payments.get("pay_old_cur")!.creditCard = null;
    const out = await as(s).action(api.billing.reactivateSubscription, { organizationId: s.organizationId });
    assertMatchesReturns(out, billing.reactivateSubscription);
    expect(out).toMatchObject({ firstChargeOn: REACTIVATE_DUE });
    expect(asaas.checkouts[0].body.subscription).toEqual({ cycle: "MONTHLY", nextDueDate: REACTIVATE_DUE });
    expect((await subOf(s.organizationId))?.cancelAt).toBe(PERIOD_END);
    const { sub } = payCheckout({ dueDate: REACTIVATE_DUE });
    await post("SUBSCRIPTION_CREATED", { subscription: { ...sub } });
    const row = await subOf(s.organizationId);
    expect(row?.cancelAt).toBeUndefined();
    expect(row).toMatchObject({ providerSubscriptionId: sub.id, paymentMethod: "card", providerCustomerId: "cus_fake_novo" });
    expect(asaas.posted("POST", "/subscriptions")).toHaveLength(0);
  });
});

describe("downgrade com cartão", () => {
  test("PUT de VALOR (e ciclo) nas próximas cobranças + troca agendada; nunca PUT de data", async () => {
    const s = await seedPaying({ plan: "profissional", sub: { chargeCents: 49_700, basePriceCents: 49_700 } });
    const out = await as(s).action(api.billing.changePlan, { organizationId: s.organizationId, plan: "essencial", cycle: "monthly" });
    expect(out).toMatchObject({ kind: "downgrade", effectiveAt: PERIOD_END });
    const put = asaas.calls.find((c) => c.method === "PUT" && c.path === `/subscriptions/${s.old.id}`);
    expect(put?.body).toMatchObject({ cycle: "MONTHLY", updatePendingPayments: true });
    expect(put?.body).not.toHaveProperty("nextDueDate");
    expect((await subOf(s.organizationId))?.scheduledChange).toMatchObject({ plan: "essencial", effectiveAt: PERIOD_END });
  });

  test("Asaas recusa (ex.: tokenização desligada): recusa com 'fale com a gente' e nada é gravado", async () => {
    const s = await seedPaying({ plan: "profissional", sub: { chargeCents: 49_700, basePriceCents: 49_700 } });
    asaas.fail.set(`PUT /subscriptions/${s.old.id}`, 400);
    await expect(as(s).action(api.billing.changePlan, { organizationId: s.organizationId, plan: "essencial", cycle: "monthly" })).rejects.toThrow(/assinatura no cartão, fale com a gente/);
    expect((await subOf(s.organizationId))?.scheduledChange).toBeUndefined();
    // 400 prova que nada mudou: a trava sai e dá para tentar de novo na hora.
    expect((await subOf(s.organizationId))?.checkoutStartedAt).toBeUndefined();
  });

  test("PUT respondeu 2xx ilegível (pode ter valido): não diz 'fale com a gente'; mensagem genérica e a trava fica", async () => {
    const s = await seedPaying({ plan: "profissional", sub: { chargeCents: 49_700, basePriceCents: 49_700 } });
    asaas.badJson.add(`PUT /subscriptions/${s.old.id}`);
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(as(s).action(api.billing.changePlan, { organizationId: s.organizationId, plan: "essencial", cycle: "monthly" })).rejects.toThrow(/Não foi possível iniciar a cobrança agora/);
    } finally {
      spy.mockRestore();
    }
    expect((await subOf(s.organizationId))?.checkoutStartedAt).toBe(NOW);
    await expect(as(s).action(api.billing.changePlan, { organizationId: s.organizationId, plan: "essencial", cycle: "monthly" })).rejects.toThrow(/Já estamos criando/);
  });
});

describe("cancelar e reembolsar com checkout aberto", () => {
  test("cancelar encerra o checkout de cartão aberto e limpa o pendente", async () => {
    const s = await seedPaying();
    await as(s).action(api.billing.startPaymentMethodSwitch, { organizationId: s.organizationId, to: "card" });
    const checkoutId = asaas.checkouts[0].id;
    vi.setSystemTime(NOW + 61_000);
    const out = await as(s).action(api.billing.cancelSubscription, { organizationId: s.organizationId });
    expect(out.cancelAt).toBe(PERIOD_END);
    expect(asaas.canceledCheckouts).toContain(checkoutId);
    const row = await subOf(s.organizationId);
    expect(row?.pendingCheckout).toBeUndefined();
    expect(row?.pendingCheckoutId).toBeUndefined();
    expect(row?.cancelAt).toBe(PERIOD_END);
  });

  test("cancelar com o checkout aberto JÁ pago: recusa (aguarde) e não apaga nada", async () => {
    const s = await seedPaying();
    await as(s).action(api.billing.startPaymentMethodSwitch, { organizationId: s.organizationId, to: "card" });
    payCheckout({ dueDate: SWITCH_DUE });
    vi.setSystemTime(NOW + 61_000);
    await expect(as(s).action(api.billing.cancelSubscription, { organizationId: s.organizationId })).rejects.toThrow(/sendo processado/);
    expect(asaas.calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  test("reembolso dos 7 dias limpa o checkout aberto e a troca pendente", async () => {
    const s = await seedPaying();
    // 1ª fatura paga há 2 dias (dentro dos 7 dias), única paga.
    await t.run(async (ctx) => {
      const inv = await ctx.db.query("billingInvoices").withIndex("by_organization_and_due_date", (q) => q.eq("organizationId", s.organizationId)).first();
      await ctx.db.patch(inv!._id, { paidAt: NOW - 2 * DAY });
    });
    await as(s).action(api.billing.startPaymentMethodSwitch, { organizationId: s.organizationId, to: "card" });
    const checkoutId = asaas.checkouts[0].id;
    vi.setSystemTime(NOW + 61_000);
    await as(s).action(api.billing.requestRefund, { organizationId: s.organizationId });
    const row = await subOf(s.organizationId);
    expect(row?.refundedAt).toBeDefined();
    expect(row?.pendingCheckout).toBeUndefined();
    expect(row?.pendingCheckoutId).toBeUndefined();
    expect(asaas.canceledCheckouts).toContain(checkoutId);
    expect((await orgOf(s.organizationId))?.billing?.status).toBe("canceled");
  });
});

describe("revisão do #225: corridas entre troca de cartão, troca de plano e reembolso", () => {
  test("troca de plano recusa com troca de cartão pendente (vinculada) e com checkout de cartão aberto", async () => {
    const s = await seedPaying({ plan: "profissional", sub: { chargeCents: 49_700, basePriceCents: 49_700 } });
    await as(s).action(api.billing.startPaymentMethodSwitch, { organizationId: s.organizationId, to: "card" });
    vi.setSystemTime(NOW + 61_000);
    // Checkout aberto + downgrade: recusa (a prévia diz o mesmo).
    await expect(as(s).action(api.billing.changePlan, { organizationId: s.organizationId, plan: "essencial", cycle: "monthly" })).rejects.toThrow(/Conclua ou cancele a troca da forma de pagamento/);
    const p = await as(s).query(api.billing.previewCheckout, { organizationId: s.organizationId, plan: "essencial", cycle: "monthly", mode: "change", now: NOW });
    expect(p.refusal).toMatch(/Conclua ou cancele a troca/);
    // Pagou: vira troca pendente (vinculada); downgrade continua recusado.
    const { sub } = payCheckout({ dueDate: SWITCH_DUE });
    await post("SUBSCRIPTION_CREATED", { subscription: { ...sub } });
    expect((await subOf(s.organizationId))?.pendingUpgrade?.kind).toBe("switch");
    vi.setSystemTime(NOW + 122_000);
    await expect(as(s).action(api.billing.changePlan, { organizationId: s.organizationId, plan: "essencial", cycle: "monthly" })).rejects.toThrow(/Conclua ou cancele a troca da forma de pagamento/);
    expect(asaas.calls.some((c) => c.method === "PUT" && c.path.startsWith("/subscriptions/"))).toBe(false);
    expect((await subOf(s.organizationId))?.scheduledChange).toBeUndefined();
  });

  test("switch aberto + upgrade por fatura pendente + paga a aba do switch: não sobrescreve, órfã + audit high", async () => {
    vi.stubEnv("BILLING_CARD_CHECKOUT", "on");
    const s = await seedPaying({ method: "invoice" });
    await as(s).action(api.billing.startPaymentMethodSwitch, { organizationId: s.organizationId, to: "card" });
    // Upgrade por fatura gravado depois do pedido de troca (ex.: aba antiga, ou op).
    await t.run(async (ctx) => {
      const row = await ctx.db.query("orgSubscriptions").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).first();
      await ctx.db.patch(row!._id, {
        pendingUpgrade: { subscriptionId: "sub_fake_upgrade_fatura", plan: "profissional", cycle: "monthly", groupsAddon: false, monthlyCents: 49_700, chargeCents: 49_700, at: NOW + 1 },
        pendingUpgradeSubscriptionId: "sub_fake_upgrade_fatura",
      });
    });
    const { sub } = payCheckout({ dueDate: SWITCH_DUE });
    await post("SUBSCRIPTION_CREATED", { subscription: { ...sub } });
    const row = await subOf(s.organizationId);
    expect(row?.pendingUpgrade?.subscriptionId).toBe("sub_fake_upgrade_fatura");
    // (A conciliação depois limpa o pendente vencido como órfão; a troca pendente de outra assinatura fica intacta.)
    const ev = (await t.run((ctx) => ctx.db.query("billingWebhookEvents").collect())).find((e) => e.event === "SUBSCRIPTION_CREATED");
    expect(ev).toMatchObject({ status: "failed", error: "checkout_orphan: mismatch" });
    const audits = await t.run((ctx) => ctx.db.query("auditLogs").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).collect());
    expect(audits.some((a) => a.severity === "high" && /outra troca pendente/.test(a.description ?? ""))).toBe(true);
  });

  test("reembolso com o checkout aberto JÁ pago: recusa (aguarde) e não estorna nada", async () => {
    const s = await seedPaying();
    await t.run(async (ctx) => {
      const inv = await ctx.db.query("billingInvoices").withIndex("by_organization_and_due_date", (q) => q.eq("organizationId", s.organizationId)).first();
      await ctx.db.patch(inv!._id, { paidAt: NOW - 2 * DAY });
    });
    await as(s).action(api.billing.startPaymentMethodSwitch, { organizationId: s.organizationId, to: "card" });
    payCheckout({ dueDate: SWITCH_DUE });
    vi.setSystemTime(NOW + 61_000);
    await expect(as(s).action(api.billing.requestRefund, { organizationId: s.organizationId })).rejects.toThrow(/sendo processado/);
    expect(asaas.calls.some((c) => c.path.endsWith("/refund"))).toBe(false);
    expect((await subOf(s.organizationId))?.refundedAt).toBeUndefined();
  });

  test("org quiet com cartão: upgrade e reativação também recusam (nenhum checkout)", async () => {
    const s = await seedPaying({ plan: "essencial", b: { quiet: true } });
    await expect(as(s).action(api.billing.changePlan, { organizationId: s.organizationId, plan: "profissional", cycle: "monthly" })).rejects.toThrow(/fale com a gente/);
    const r = await seedPaying({ b: { quiet: true }, sub: { cancelAt: PERIOD_END } });
    await t.run(async (ctx) => {
      const row = await ctx.db.query("orgSubscriptions").withIndex("by_organization", (q) => q.eq("organizationId", r.organizationId)).first();
      await ctx.db.patch(row!._id, { providerSubscriptionId: undefined, lastProviderSubscriptionId: r.old.id });
    });
    const callsBefore = asaas.calls.length;
    await expect(as(r).action(api.billing.reactivateSubscription, { organizationId: r.organizationId })).rejects.toThrow(/fale com a gente/);
    expect(asaas.checkouts).toHaveLength(0);
    // B1: nem a reativação no cartão salvo chega ao Asaas (nenhuma leitura de token, nenhuma assinatura).
    expect(asaas.calls.slice(callsBefore)).toEqual([]);
    expect((await subOf(r.organizationId))?.cancelAt).toBe(PERIOD_END);
  });

});

describe("visão e VIP", () => {
  test("a visão mostra a troca pendente e se o cartão pode ser oferecido, sem ids", async () => {
    vi.stubEnv("BILLING_CARD_CHECKOUT", "on");
    const s = await seedPaying({ method: "invoice" });
    await as(s).action(api.billing.startPaymentMethodSwitch, { organizationId: s.organizationId, to: "card" });
    const { sub } = payCheckout({ dueDate: SWITCH_DUE });
    await post("SUBSCRIPTION_CREATED", { subscription: { ...sub } });
    const view = await as(s).query(api.billing.getMyEntitlements, { organizationId: s.organizationId });
    assertMatchesReturns(view, billing.getMyEntitlements);
    expect(view?.subscription).toMatchObject({ paymentMethod: "invoice", cardAvailable: true, pendingChange: { kind: "switch", plan: "essencial", cycle: "monthly", paymentMethod: "card" } });
    expect(JSON.stringify(view)).not.toMatch(new RegExp(`${sub.id}|${s.old.id}|cus_fake`));
  });

  test("VIP (legacy + quiet) e quiet pagante: nenhuma ação de cartão, nenhuma chamada", async () => {
    vi.stubEnv("BILLING_CARD_CHECKOUT", "on");
    const vip = await t.run(async (ctx) => {
      const now = Date.now();
      const organizationId = await ctx.db.insert("organizations", { name: "VIP", slug: "vip-ciclo", settings: { timezone: "UTC", currency: "BRL" }, billing: { status: "legacy", quiet: true, updatedAt: now }, createdAt: now, updatedAt: now });
      const userId = await ctx.db.insert("users", { email: "vip@acme.com.br" });
      await ctx.db.insert("teamMembers", { organizationId, userId, name: "VIP", role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now });
      return { organizationId, userId };
    });
    const asVip = t.withIdentity({ subject: `${vip.userId}|s1` });
    await expect(asVip.action(api.billing.startPaymentMethodSwitch, { organizationId: vip.organizationId, to: "card" })).rejects.toThrow(/fale com a gente/);
    const quietPaying = await seedPaying({ method: "invoice", b: { quiet: true } });
    await expect(as(quietPaying).action(api.billing.startPaymentMethodSwitch, { organizationId: quietPaying.organizationId, to: "card" })).rejects.toThrow(/fale com a gente/);
    expect(asaas.checkouts).toHaveLength(0);
    expect((await orgOf(vip.organizationId))?.billing).toEqual({ status: "legacy", quiet: true, updatedAt: NOW });
  });

  test.each([
    ["legacy sem assinatura", { status: "legacy", updatedAt: NOW }],
    ["legacy + quiet sem assinatura (VIP)", { status: "legacy", quiet: true, updatedAt: NOW }],
    ["quiet em teste sem assinatura", { plan: "profissional", status: "trial", trialEndsAt: NOW + 5 * DAY, quiet: true, updatedAt: NOW }],
  ] as const)("%s (10/12/2026): nenhum caminho self-service abre cobrança, nenhuma chamada ao Asaas nem ao ViaCEP", async (_n, b) => {
    vi.stubEnv("BILLING_CARD_CHECKOUT", "on");
    const org = await t.run(async (ctx) => {
      const now = Date.now();
      const organizationId = await ctx.db.insert("organizations", { name: "Legacy", slug: `legacy-${Math.random().toString(36).slice(2, 8)}`, settings: { timezone: "UTC", currency: "BRL" }, billing: { ...b } as Doc<"organizations">["billing"], createdAt: now, updatedAt: now });
      const userId = await ctx.db.insert("users", { email: "legacy@acme.com.br" });
      await ctx.db.insert("teamMembers", { organizationId, userId, name: "Admin", role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now });
      return { organizationId, userId };
    });
    const asOrg = t.withIdentity({ subject: `${org.userId}|s1` });
    const id = { organizationId: org.organizationId };
    const callsBefore = asaas.calls.length;
    await expect(asOrg.action(api.billing.startPaymentMethodSwitch, { ...id, to: "card" })).rejects.toThrow();
    await expect(asOrg.action(api.billing.changePlan, { ...id, plan: "escala", cycle: "monthly" })).rejects.toThrow();
    await expect(asOrg.action(api.billing.changePlan, { ...id, plan: "essencial", cycle: "monthly" })).rejects.toThrow();
    await expect(asOrg.action(api.billing.reactivateSubscription, id)).rejects.toThrow();
    expect(await asOrg.action(api.billing.lookupPostalCode, { ...id, postalCode: "01001-000" })).toEqual({ status: "unavailable" });
    expect(asaas.calls.slice(callsBefore)).toEqual([]);
    expect(asaas.cepCalls).toEqual([]);
    expect(asaas.checkouts).toHaveLength(0);
    expect(await subOf(org.organizationId)).toBeNull();
    expect((await orgOf(org.organizationId))?.billing).toEqual(b);
  });
});
