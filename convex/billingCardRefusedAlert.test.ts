/// <reference types="vite/client" />
/**
 * Alerta de plataforma `asaas_card_refused`: quando o webhook grava `cardIssue` para uma cobrança NOVA, o
 * dono recebe um e-mail na hora (porta `platformAlert`, sem janela de dedupe: a repetição já é barrada pelo
 * `cardIssue.paymentId`). Reentrega não repete; duas orgs seguidas geram dois e-mails; legacy, quiet e
 * quem paga por fatura ficam fora; sem `PLATFORM_ALERT_EMAIL` ou com falha no alerta o webhook segue.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { FakeAsaas, webhookBody, type FakePayment, type FakeSub } from "./lib/asaasCardFake.test-helper";
import { cardRefusedAlertText } from "./lib/platformSentinel";

const sent: Array<{ subject: string; html: string; kind: string }> = [];
let failAlerts = false;

vi.mock("./email", async (importOriginal) => {
  const orig = await importOriginal<typeof import("./email")>();
  return {
    ...orig,
    sendTransactionalEmail: vi.fn(async (_ctx: unknown, args: { subject: string; html: string; kind: string }) => {
      if (failAlerts && args.kind.startsWith("platform_alert:")) throw new Error("falha simulada");
      sent.push({ subject: args.subject, html: args.html, kind: args.kind });
      return true;
    }),
  };
});

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
let t: TestConvex<typeof schema>;
let asaas: FakeAsaas;
const NOW = Date.UTC(2026, 11, 7, 15);
const TOKEN = "token-do-webhook-fake-com-mais-de-32-caracteres";
type Billing = Doc<"organizations">["billing"];
let evtSeq = 0;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubEnv("ASAAS_API_KEY", "$aact_test_fake");
  vi.stubEnv("ASAAS_WEBHOOK_TOKEN", TOKEN);
  vi.stubEnv("PLATFORM_ALERT_EMAIL", "alertas@acme.com.br");
  t = convexTest(schema, modules);
  asaas = new FakeAsaas("sandbox.asaas.com");
  asaas.install();
  evtSeq = 0;
  sent.length = 0;
  failAlerts = false;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function seedCard(name: string, b: Billing, opts: { paymentMethod?: "card" | "invoice" } = {}) {
  const sub = asaas.addCardSubscription({ checkoutSession: `chk-${name}`, value: 497, nextDueDate: "2027-01-07" });
  const pay = asaas.addPayment(sub, { dueDate: "2026-12-07" });
  const organizationId = await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name,
      slug: `org-${Math.random().toString(36).slice(2, 8)}`,
      settings: { timezone: "UTC", currency: "BRL" },
      ...(b ? { billing: b } : {}),
      createdAt: now,
      updatedAt: now,
    });
    const userId = await ctx.db.insert("users", { email: "dono@acme.com.br" });
    await ctx.db.insert("teamMembers", { organizationId, userId, name: "Dono", role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now });
    await ctx.db.insert("orgSubscriptions", {
      organizationId,
      billingProvider: "asaas",
      providerCustomerId: sub.customer,
      providerSubscriptionId: sub.id,
      paymentMethod: opts.paymentMethod ?? "card",
      billingCycle: "monthly",
      paymentStatus: "ok",
      chargeCents: 49_700,
      createdAt: now,
      updatedAt: now,
    });
    return organizationId;
  });
  return { organizationId, sub, pay };
}

async function refuse(sub: FakeSub, pay: FakePayment) {
  await t.fetch("/webhooks/asaas", {
    method: "POST",
    headers: { "Content-Type": "application/json", "asaas-access-token": TOKEN },
    body: JSON.stringify(
      webhookBody("PAYMENT_CREDIT_CARD_CAPTURE_REFUSED", { payment: { id: pay.id, subscription: sub.id, checkoutSession: sub.checkoutSession } }, `evt_${++evtSeq}&1`)
    ),
  });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
}

const alerts = () => sent.filter((s) => s.kind === "platform_alert:asaas_card_refused");
const cardIssueOf = (id: Id<"organizations">) =>
  t.run(async (ctx) => (await ctx.db.query("orgSubscriptions").withIndex("by_organization", (q) => q.eq("organizationId", id)).first())?.cardIssue);
const events = () => t.run((ctx) => ctx.db.query("billingWebhookEvents").collect());
const overdueNotices = (id: Id<"organizations">) =>
  t.run(async (ctx) => (await ctx.db.query("notifications").withIndex("by_organization", (q) => q.eq("organizationId", id)).collect()).filter((n) => n.type === "plan_payment_overdue"));

const active: Billing = { status: "active", plan: "profissional", updatedAt: NOW };

describe("alerta ao dono: cartão recusado", () => {
  test("recusa nova = 1 alerta com nome da org, valor e id da cobrança; sem dado pessoal", async () => {
    const s = await seedCard("Padaria Fake", active);
    await refuse(s.sub, s.pay);
    const a = alerts();
    expect(a).toHaveLength(1);
    expect(a[0].subject).toBe("[HNBCRM] Cartão recusado numa cobrança");
    expect(a[0].html).toContain("Padaria Fake");
    expect(a[0].html).toContain("R$ 497,00");
    expect(a[0].html).toContain(s.pay.id);
    expect(a[0].html).toContain("Uso e fatura");
    expect(a[0].html).toContain("opsBilling:internalBillingReport");
    expect(a[0].html).toContain("48 h");
    expect(a[0].html).toContain("Um aviso por ocorrência.");
    // Nada de e-mail, id de cliente do Asaas nem link de fatura.
    expect(a[0].html).not.toContain("@");
    expect(a[0].html).not.toContain(s.sub.customer);
    expect(a[0].html).not.toContain(s.pay.invoiceUrl);
    // O resto do caminho segue igual.
    expect(await cardIssueOf(s.organizationId)).toEqual({ paymentId: s.pay.id, at: NOW });
    expect(await overdueNotices(s.organizationId)).toHaveLength(1);
  });

  test("reentrega da mesma recusa não alerta de novo", async () => {
    const s = await seedCard("Org Reentrega", active);
    await refuse(s.sub, s.pay);
    await refuse(s.sub, s.pay);
    await refuse(s.sub, s.pay);
    expect(alerts()).toHaveLength(1);
    expect((await events()).every((e) => e.status === "processed")).toBe(true);
  });

  test("duas orgs recusadas em seguida: os dois e-mails chegam (sem janela de dedupe)", async () => {
    const a = await seedCard("Org Alfa", active);
    const b = await seedCard("Org Beta", active);
    await refuse(a.sub, a.pay);
    await refuse(b.sub, b.pay);
    const got = alerts();
    expect(got).toHaveLength(2);
    expect(got[0].html).toContain("Org Alfa");
    expect(got[1].html).toContain("Org Beta");
    // Mesma org, cobrança nova (ex.: ciclo seguinte): também avisa.
    const pay2 = asaas.addPayment(a.sub, { dueDate: "2027-01-07" });
    await refuse(a.sub, pay2);
    expect(alerts()).toHaveLength(3);
    expect(alerts()[2].html).toContain(pay2.id);
    // Sem janela, a porta não toca `platformAlerts` (nenhuma linha disputada entre recusas de orgs diferentes).
    expect(await t.run((ctx) => ctx.db.query("platformAlerts").collect())).toEqual([]);
  });

  test("nome da org com CPF/CNPJ sai mascarado", async () => {
    const s = await seedCard("Org 12345678901", active);
    await refuse(s.sub, s.pay);
    const [a] = alerts();
    expect(a.html).toContain("Org ");
    expect(a.html).not.toContain("12345678901");
  });

  test("org com assinatura de cartão e sem billing: sem alerta (billingWatchExcluded(undefined))", async () => {
    const s = await seedCard("Org Sem Billing", undefined);
    await refuse(s.sub, s.pay);
    expect(alerts()).toHaveLength(0);
  });

  test("legacy com assinatura de cartão: cardIssue gravado como hoje, sem alerta", async () => {
    const s = await seedCard("Org Legacy", { status: "legacy", updatedAt: NOW });
    await refuse(s.sub, s.pay);
    expect(await cardIssueOf(s.organizationId)).toEqual({ paymentId: s.pay.id, at: NOW });
    expect(alerts()).toHaveLength(0);
  });

  test("quiet: cardIssue gravado como hoje, sem alerta", async () => {
    const s = await seedCard("Org Quiet", { status: "active", plan: "profissional", quiet: true, updatedAt: NOW });
    await refuse(s.sub, s.pay);
    expect(await cardIssueOf(s.organizationId)).toEqual({ paymentId: s.pay.id, at: NOW });
    expect(alerts()).toHaveLength(0);
  });

  test("quem paga por fatura (sem cartão salvo): só espelha a fatura, sem alerta", async () => {
    const s = await seedCard("Org Fatura", active, { paymentMethod: "invoice" });
    await refuse(s.sub, s.pay);
    expect(await cardIssueOf(s.organizationId)).toBeNull(); // undefined vira null ao sair do t.run
    expect(alerts()).toHaveLength(0);
  });

  test("sem PLATFORM_ALERT_EMAIL: webhook processa normal e nada é enviado nem carimbado", async () => {
    vi.stubEnv("PLATFORM_ALERT_EMAIL", "");
    const s = await seedCard("Org Sem Env", active);
    await refuse(s.sub, s.pay);
    expect(alerts()).toHaveLength(0);
    expect(await cardIssueOf(s.organizationId)).toEqual({ paymentId: s.pay.id, at: NOW });
    expect((await events())[0].status).toBe("processed");
    const rows = await t.run((ctx) => ctx.db.query("platformAlerts").withIndex("by_kind", (q) => q.eq("kind", "asaas_card_refused")).collect());
    expect(rows).toHaveLength(0);
  });

  test("falha dentro do alerta não derruba o webhook", async () => {
    failAlerts = true;
    const s = await seedCard("Org Falha", active);
    await refuse(s.sub, s.pay);
    expect((await events())[0].status).toBe("processed");
    expect(await cardIssueOf(s.organizationId)).toEqual({ paymentId: s.pay.id, at: NOW });
    expect(await overdueNotices(s.organizationId)).toHaveLength(1);
  });

  test("texto sem valor: omite o valor", () => {
    const txt = cardRefusedAlertText({ orgName: "X", paymentId: "pay_1" });
    expect(txt.detail).toBe('O cartão da org "X" foi recusado na cobrança (cobrança pay_1).');
  });
});
