/// <reference types="vite/client" />
/**
 * Cartão recorrente, PR 2: `PAYMENT_CREDIT_CARD_CAPTURE_REFUSED` (D5/D6). Relê o pagamento; não pago =
 * `cardIssue` + UM aviso `plan_payment_overdue` (reason `card_refused`) por cobrança, sem mudar status.
 * O PAYMENT_OVERDUE relido segue como hoje (active -> past_due) sem segundo aviso; confirmado limpa.
 * Nunca `read_only` por evento. VIP (legacy + quiet) intocado.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { FakeAsaas, webhookBody, type FakePayment, type FakeSub } from "./lib/asaasCardFake.test-helper";
import { MANDATORY_FLAGS, PREFERENCE_FLAG } from "./lib/notificationPolicy";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
let t: TestConvex<typeof schema>;
let asaas: FakeAsaas;
const NOW = Date.UTC(2026, 11, 7, 15);
const DAY = 86_400_000;
const TOKEN = "token-do-webhook-fake-com-mais-de-32-caracteres";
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
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** Org com cartão JÁ vinculado (como o vínculo deixa) e a cobrança do ciclo no Asaas falso. */
async function seedCard(b: Billing, opts: { linked?: boolean } = {}) {
  const sub = asaas.addCardSubscription({ checkoutSession: "chk-fake", value: 497, nextDueDate: "2027-01-07" });
  const pay = asaas.addPayment(sub, { dueDate: "2026-12-07" });
  const ids = await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org Recusa",
      slug: `org-ref-${Math.random().toString(36).slice(2, 8)}`,
      settings: { timezone: "UTC", currency: "BRL" },
      ...(b ? { billing: b } : {}),
      createdAt: now,
      updatedAt: now,
    });
    const userId = await ctx.db.insert("users", { email: "dono@acme.com.br" });
    await ctx.db.insert("teamMembers", { organizationId, userId, name: "Dono", role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now });
    if (opts.linked !== false) {
      await ctx.db.insert("orgSubscriptions", {
        organizationId,
        billingProvider: "asaas",
        providerCustomerId: sub.customer,
        providerSubscriptionId: sub.id,
        paymentMethod: "card",
        billingCycle: "monthly",
        paymentStatus: "ok",
        chargeCents: 49_700,
        createdAt: now,
        updatedAt: now,
      });
    }
    return { organizationId };
  });
  return { ...ids, sub, pay };
}

async function send(event: string, sub: FakeSub, pay: FakePayment) {
  await t.fetch("/webhooks/asaas", {
    method: "POST",
    headers: { "Content-Type": "application/json", "asaas-access-token": TOKEN },
    body: JSON.stringify(webhookBody(event, { payment: { id: pay.id, subscription: sub.id, checkoutSession: sub.checkoutSession } }, `evt_${++evtSeq}&1`)),
  });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
}
const subOf = (id: Id<"organizations">) => t.run((ctx) => ctx.db.query("orgSubscriptions").withIndex("by_organization", (q) => q.eq("organizationId", id)).first());
const orgOf = (id: Id<"organizations">) => t.run((ctx) => ctx.db.get(id));
const overdueNotices = (id: Id<"organizations">) =>
  t.run(async (ctx) => (await ctx.db.query("notifications").withIndex("by_organization", (q) => q.eq("organizationId", id)).collect()).filter((n) => n.type === "plan_payment_overdue"));
const events = () => t.run((ctx) => ctx.db.query("billingWebhookEvents").collect());

const active: Billing = { status: "active", plan: "profissional", updatedAt: NOW };

describe("cartão recusado", () => {
  test("1 aviso por cobrança (as retentativas não reavisam), cardIssue gravado, status não muda", async () => {
    const s = await seedCard(active);
    await send("PAYMENT_CREDIT_CARD_CAPTURE_REFUSED", s.sub, s.pay);
    await send("PAYMENT_CREDIT_CARD_CAPTURE_REFUSED", s.sub, s.pay);
    const n = await overdueNotices(s.organizationId);
    expect(n).toHaveLength(1);
    expect(n[0].title).toBe("Não conseguimos cobrar o seu cartão");
    expect(n[0].body).toContain("R$");
    expect(n[0].body).not.toMatch(/fatura com vencimento/);
    // Troca de cartão é self-service (PR 3): a cópia aponta a tela, não "fale com a gente".
    expect(n[0].body).toContain("Para trocar o cartão, vá em Configurações › Uso e fatura.");
    expect(n[0].body).not.toMatch(/fale com a gente/);
    expect((await subOf(s.organizationId))?.cardIssue).toEqual({ paymentId: s.pay.id, at: NOW });
    expect((await orgOf(s.organizationId))?.billing?.status).toBe("active");
    expect((await events()).every((e) => e.status === "processed")).toBe(true);
  });

  test("recusa é aviso crítico (#159): classe billingCritical, forma cartão no e-mail, recibo do cartão diz cartão", async () => {
    // A recusa usa o tipo `plan_payment_overdue`: obrigatório no sino e no e-mail, sem link de desativar.
    expect(PREFERENCE_FLAG.plan_payment_overdue).toBe("billingCritical");
    expect(MANDATORY_FLAGS.has(PREFERENCE_FLAG.plan_payment_overdue)).toBe(true);
    const s = await seedCard(active);
    await send("PAYMENT_CREDIT_CARD_CAPTURE_REFUSED", s.sub, s.pay);
    const [n] = await overdueNotices(s.organizationId);
    expect(n.data).toMatchObject({ reason: "card_refused", paymentMethod: "card" });
    // Pagou depois: o recibo leva a forma da assinatura (cartão), não "fatura".
    s.pay.status = "CONFIRMED";
    s.pay.confirmedDate = "2026-12-09";
    await send("PAYMENT_CONFIRMED", s.sub, s.pay);
    const receipts = await t.run(async (ctx) => (await ctx.db.query("notifications").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).collect()).filter((x) => x.type === "plan_payment_received"));
    expect(receipts).toHaveLength(1);
    expect(receipts[0].data).toMatchObject({ paymentMethod: "card" });
  });

  test("PAYMENT_OVERDUE relido depois: active -> past_due como hoje, sem segundo aviso; CONFIRMED limpa", async () => {
    const s = await seedCard(active);
    await send("PAYMENT_CREDIT_CARD_CAPTURE_REFUSED", s.sub, s.pay);
    s.pay.status = "OVERDUE";
    await send("PAYMENT_OVERDUE", s.sub, s.pay);
    expect((await orgOf(s.organizationId))?.billing?.status).toBe("past_due");
    expect(await overdueNotices(s.organizationId)).toHaveLength(1);
    s.pay.status = "CONFIRMED";
    s.pay.confirmedDate = "2026-12-09";
    await send("PAYMENT_CONFIRMED", s.sub, s.pay);
    expect((await orgOf(s.organizationId))?.billing?.status).toBe("active");
    expect((await subOf(s.organizationId))?.cardIssue).toBeUndefined();
  });

  test("M1: quem paga por FATURA (cartão avulso recusado na página): só espelha a fatura; o aviso de atraso sai depois", async () => {
    const s = await seedCard(active);
    await t.run(async (ctx) => {
      const row = await ctx.db.query("orgSubscriptions").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).first();
      await ctx.db.patch(row!._id, { paymentMethod: "invoice" });
    });
    await send("PAYMENT_CREDIT_CARD_CAPTURE_REFUSED", s.sub, s.pay);
    expect((await subOf(s.organizationId))?.cardIssue).toBeUndefined();
    expect(await overdueNotices(s.organizationId)).toHaveLength(0);
    expect((await events())[0]).toMatchObject({ status: "processed", error: "recusa de cartão em fatura" });
    const inv = await t.run((ctx) => ctx.db.query("billingInvoices").withIndex("by_organization_and_due_date", (q) => q.eq("organizationId", s.organizationId)).collect());
    expect(inv).toHaveLength(1);
    // O PAYMENT_OVERDUE dessa cobrança ainda avisa (a chave não foi gasta pela recusa).
    s.pay.status = "OVERDUE";
    await send("PAYMENT_OVERDUE", s.sub, s.pay);
    const n = await overdueNotices(s.organizationId);
    expect(n).toHaveLength(1);
    expect(n[0].data).not.toMatchObject({ reason: "card_refused" });
    expect((await orgOf(s.organizationId))?.billing?.status).toBe("past_due");
  });

  test("recusa fora de ordem (a API já diz pago): ignorado, sem aviso e sem cardIssue", async () => {
    const s = await seedCard(active);
    s.pay.status = "CONFIRMED";
    await send("PAYMENT_CREDIT_CARD_CAPTURE_REFUSED", s.sub, s.pay);
    expect(await overdueNotices(s.organizationId)).toHaveLength(0);
    expect((await subOf(s.organizationId))?.cardIssue).toBeUndefined();
    expect((await events())[0].status).toBe("ignored");
  });

  test("no teste com cartão: recusa avisa mas a org segue em trial (nunca read_only por evento)", async () => {
    const trialEndsAt = NOW - DAY;
    const s = await seedCard({ status: "trial", plan: "profissional", trialEndsAt, cardGraceUntil: trialEndsAt + 3 * DAY, updatedAt: NOW });
    await send("PAYMENT_CREDIT_CARD_CAPTURE_REFUSED", s.sub, s.pay);
    s.pay.status = "OVERDUE";
    await send("PAYMENT_OVERDUE", s.sub, s.pay);
    const org = await orgOf(s.organizationId);
    expect(org?.billing).toMatchObject({ status: "trial", cardGraceUntil: trialEndsAt + 3 * DAY });
    const n = await overdueNotices(s.organizationId);
    expect(n).toHaveLength(1);
    // Cópia do teste: até quando funciona e como cadastrar outro cartão (não "atualize o cartão").
    const until = new Date(trialEndsAt + 3 * DAY).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
    expect(n[0].body).toContain(`funciona até ${until}`);
    expect(n[0].body).toMatch(/modo só leitura/);
    expect(n[0].body).toMatch(/assine de novo/);
    expect(n[0].body).not.toMatch(/[Aa]tualize o cartão/);
  });

  test("assinatura de cartão encerrada no Asaas durante o teste: a carência sai", async () => {
    const trialEndsAt = NOW + 5 * DAY;
    const s = await seedCard({ status: "trial", plan: "profissional", trialEndsAt, cardGraceUntil: trialEndsAt + 3 * DAY, updatedAt: NOW });
    s.sub.deleted = true;
    s.sub.status = "INACTIVE";
    await t.fetch("/webhooks/asaas", {
      method: "POST",
      headers: { "Content-Type": "application/json", "asaas-access-token": TOKEN },
      body: JSON.stringify(webhookBody("SUBSCRIPTION_DELETED", { subscription: { ...s.sub } }, "evt_sub_del&1")),
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const org = await orgOf(s.organizationId);
    expect(org?.billing).toMatchObject({ status: "trial", trialEndsAt });
    expect(org?.billing?.cardGraceUntil).toBeUndefined();
  });

  test("VIP (legacy + quiet, sem assinatura gravada): recusa de qualquer cobrança não toca a org", async () => {
    const vip = await seedCard({ status: "legacy", quiet: true, updatedAt: NOW }, { linked: false });
    await send("PAYMENT_CREDIT_CARD_CAPTURE_REFUSED", vip.sub, vip.pay);
    expect((await orgOf(vip.organizationId))?.billing).toEqual({ status: "legacy", quiet: true, updatedAt: NOW });
    expect(await subOf(vip.organizationId)).toBeNull();
    expect(await overdueNotices(vip.organizationId)).toHaveLength(0);
  });
});
