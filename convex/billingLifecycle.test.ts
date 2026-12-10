/// <reference types="vite/client" />
/**
 * Ciclo de vida self-service da assinatura (Asaas): troca de plano (upgrade/downgrade), cancelamento,
 * reativação, reembolso de 7 dias e dados de cobrança. Asaas simulado com estado (fetch mockado).
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import * as billingModule from "./billing";
import { assertMatchesReturns } from "./lib/assertMatchesValidator.test-helper";
import { resolveEntitlements } from "./lib/entitlements";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
let t: TestConvex<typeof schema>;
const NOW = Date.UTC(2026, 10, 10, 15);
const DAY = 86_400_000;
const PERIOD_END = Date.UTC(2026, 11, 5); // 05/12/2026
const TOKEN = "token-do-webhook-fake-com-mais-de-32-caracteres";
type Billing = Doc<"organizations">["billing"];

type Call = { method: string; path: string; body: Record<string, unknown> | undefined };
type FakeSub = {
  id: string;
  customer: string;
  value: number;
  cycle: string;
  nextDueDate: string;
  externalReference: string;
  deleted: boolean;
  /** Cartão salvo (upgrade justo U1): o token só vale para o `customer` desta assinatura. */
  creditCardToken?: string;
};
type FakePay = {
  id: string;
  subscription: string | null;
  customer: string;
  externalReference: string;
  status: string;
  value: number;
  dueDate: string;
  paymentDate?: string;
  billingType?: string;
  deleted?: boolean;
};
let calls: Call[] = [];
let subs: Record<string, FakeSub> = {};
let pays: Record<string, FakePay> = {};
let counter = 0;
let failOn: ((c: Call) => number | null) | null = null;
let eventCounter = 0;
/** Simula a resposta perdida: o Asaas cria a cobrança avulsa, mas a ação recebe 502. */
let loseNextPaymentResponse = false;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubEnv("ASAAS_API_KEY", "$aact_test_fake");
  vi.stubEnv("ASAAS_WEBHOOK_TOKEN", TOKEN);
  t = convexTest(schema, modules);
  calls = [];
  subs = {};
  pays = {};
  counter = 0;
  eventCounter = 0;
  failOn = null;
  loseNextPaymentResponse = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      const u = new URL(url);
      const path = decodeURIComponent(u.pathname.replace("/v3", ""));
      const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
      const call: Call = { method: String(init.method), path, body };
      calls.push(call);
      const fail = failOn?.(call);
      if (fail) return new Response("{}", { status: fail });
      const ok = (out: unknown) => new Response(JSON.stringify(out), { status: 200, headers: { "Content-Type": "application/json" } });
      const seg = path.split("/");
      if (path === "/customers" && call.method === "GET") return ok({ data: [{ id: "cus_1" }] });
      if (seg[1] === "customers") return ok({ id: "cus_1" });
      if (path === "/subscriptions" && call.method === "POST") {
        const id = `sub_new${++counter}`;
        subs[id] = {
          id,
          customer: String(body?.customer),
          value: Number(body?.value),
          cycle: String(body?.cycle),
          nextDueDate: String(body?.nextDueDate),
          externalReference: String(body?.externalReference),
          deleted: false,
        };
        pays[`pay_${id}`] = {
          id: `pay_${id}`,
          subscription: id,
          customer: String(body?.customer),
          externalReference: String(body?.externalReference),
          status: "PENDING",
          value: Number(body?.value),
          dueDate: String(body?.nextDueDate),
        };
        return ok({ id });
      }
      if (seg[1] === "subscriptions" && seg[3] === "payments") {
        return ok({ data: Object.values(pays).filter((p) => p.subscription === seg[2]).map((p) => ({ ...p, billingType: "UNDEFINED", invoiceUrl: `https://www.asaas.com/i/${p.id}` })) });
      }
      if (seg[1] === "subscriptions") {
        const s = subs[seg[2]];
        if (!s) return new Response("{}", { status: 404 });
        if (call.method === "DELETE") {
          s.deleted = true;
          return ok({ deleted: true });
        }
        if (call.method === "PUT") {
          if (typeof body?.value === "number") s.value = body.value;
          if (typeof body?.cycle === "string") s.cycle = body.cycle;
          return ok({ id: s.id });
        }
        const { creditCardToken, ...rest } = s;
        return ok({ ...rest, status: s.deleted ? "INACTIVE" : "ACTIVE", ...(creditCardToken ? { creditCard: { creditCardToken, creditCardNumber: "4242" } } : {}) });
      }
      // Cobrança avulsa (upgrade justo): cartão salvo confirma na hora; fatura fica pendente.
      if (path === "/payments" && call.method === "POST") {
        const id = `pay_adj${++counter}`;
        const card = body?.billingType === "CREDIT_CARD";
        pays[id] = {
          id,
          subscription: null,
          customer: String(body?.customer),
          externalReference: String(body?.externalReference),
          status: card ? "CONFIRMED" : "PENDING",
          value: Number(body?.value),
          dueDate: String(body?.dueDate),
          billingType: String(body?.billingType),
          ...(card ? { paymentDate: String(body?.dueDate) } : {}),
        };
        if (loseNextPaymentResponse) {
          loseNextPaymentResponse = false;
          return new Response("{}", { status: 502 });
        }
        return ok({ ...pays[id], invoiceUrl: `https://www.asaas.com/i/${id}` });
      }
      if (path === "/payments" && call.method === "GET") {
        const ref = u.searchParams.get("externalReference");
        return ok({ data: Object.values(pays).filter((p) => p.externalReference === ref).map((p) => ({ ...p, billingType: p.billingType ?? "PIX" })) });
      }
      if (seg[1] === "payments" && seg[2] && !seg[3] && call.method === "DELETE") {
        const p = pays[seg[2]];
        if (!p) return new Response("{}", { status: 404 });
        p.deleted = true;
        return ok({ deleted: true, id: p.id });
      }
      if (seg[1] === "payments" && seg[3] === "refund") {
        const p = pays[seg[2]];
        if (p) p.status = "REFUNDED";
        return ok({ id: seg[2], status: "REFUNDED" });
      }
      if (seg[1] === "payments") {
        const p = pays[seg[2]];
        if (!p) return new Response("{}", { status: 404 });
        return ok({ ...p, billingType: p.billingType ?? "PIX", invoiceUrl: `https://www.asaas.com/i/${p.id}`, description: "HNBCRM · plano" });
      }
      return ok({});
    })
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

type SeedOpts = {
  plan?: "essencial" | "profissional" | "escala";
  cycle?: "monthly" | "yearly";
  status?: "active" | "past_due" | "trial" | "legacy";
  quiet?: boolean;
  noSubscription?: boolean;
  paidDaysAgo?: number | null;
  /** Vencimento da 1ª fatura paga (padrão 05/11/2026: + 1 ciclo = PERIOD_END). */
  paidDue?: number;
  periodEnd?: number | null;
  billingExtra?: Partial<NonNullable<Billing>>;
};

/** Org paga (active) com assinatura `sub_old` no Asaas simulado e a 1ª fatura paga. */
async function seed(opts: SeedOpts = {}) {
  const plan = opts.plan ?? "profissional";
  const cycle = opts.cycle ?? "monthly";
  const charge = { essencial: 197, profissional: 497, escala: 997 }[plan] * (cycle === "yearly" ? 10 : 1);
  const out = await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org Ciclo",
      slug: `org-ciclo-${Math.random().toString(36).slice(2, 8)}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
      billing: {
        plan,
        status: opts.status ?? "active",
        ...(opts.quiet ? { quiet: true } : {}),
        updatedAt: 1,
        ...opts.billingExtra,
      },
      createdAt: now,
      updatedAt: now,
    });
    const mk = async (role: "admin" | "agent", email: string) => {
      const userId = await ctx.db.insert("users", { email });
      const memberId = await ctx.db.insert("teamMembers", { organizationId, userId, name: role, role, type: "human", status: "active", createdAt: now, updatedAt: now });
      return { userId, memberId };
    };
    const admin = await mk("admin", `dono-${Math.random().toString(36).slice(2, 6)}@acme.com.br`);
    const agent = await mk("agent", `ag-${Math.random().toString(36).slice(2, 6)}@acme.com.br`);
    if (!opts.noSubscription) {
      await ctx.db.insert("orgSubscriptions", {
        organizationId,
        billingProvider: "asaas",
        providerCustomerId: "cus_1",
        providerSubscriptionId: "sub_old",
        billingCycle: cycle,
        billingEmail: "financeiro@acme.com.br",
        billingDocument: "11222333000181",
        billingName: "Acme Ltda",
        paymentStatus: "ok",
        chargeCents: charge * 100,
        currentPeriodStart: now - 25 * DAY,
        ...(opts.periodEnd === null ? {} : { currentPeriodEnd: opts.periodEnd ?? PERIOD_END }),
        createdAt: now,
        updatedAt: now,
      });
      if (opts.paidDaysAgo !== null) {
        await ctx.db.insert("billingInvoices", {
          organizationId,
          source: "asaas",
          kind: "subscription",
          description: "Assinatura",
          amountCents: charge * 100,
          dueDate: opts.paidDue ?? Date.UTC(2026, 10, 5), // + 1 ciclo = PERIOD_END (05/12)
          status: "paid",
          paidAt: now - (opts.paidDaysAgo ?? 1) * DAY,
          providerPaymentId: "pay_first",
          providerSubscriptionId: "sub_old",
          createdBy: "system",
          createdAt: now,
          updatedAt: now,
        });
      }
    }
    return { organizationId, admin, agent };
  });
  subs.sub_old = { id: "sub_old", customer: "cus_1", value: charge, cycle: cycle === "yearly" ? "YEARLY" : "MONTHLY", nextDueDate: "2026-12-05", externalReference: out.organizationId, deleted: false };
  pays.pay_first = { id: "pay_first", subscription: "sub_old", customer: "cus_1", externalReference: out.organizationId, status: "RECEIVED", value: charge, dueDate: "2026-11-05" };
  return out;
}
type Seed = Awaited<ReturnType<typeof seed>>;

const as = (userId: Id<"users">) => t.withIdentity({ subject: `${userId}|s1` });
const orgOf = (id: Id<"organizations">) => t.run((ctx) => ctx.db.get(id));
const subOf = (id: Id<"organizations">) =>
  t.run((ctx) => ctx.db.query("orgSubscriptions").withIndex("by_organization", (q) => q.eq("organizationId", id)).first());
const invoices = (id: Id<"organizations">) =>
  t.run((ctx) => ctx.db.query("billingInvoices").withIndex("by_organization_and_due_date", (q) => q.eq("organizationId", id)).collect());
const notices = async (id: Id<"organizations">, type: string) =>
  (await t.run((ctx) => ctx.db.query("notifications").withIndex("by_organization", (q) => q.eq("organizationId", id)).collect())).filter((n) => n.type === type);
const webhookAudits = async (id: Id<"organizations">, reason: string) =>
  (await t.run((ctx) => ctx.db.query("auditLogs").withIndex("by_organization_and_created", (q) => q.eq("organizationId", id)).collect())).filter(
    (a) => (a.metadata as { kind?: string; reason?: string } | undefined)?.kind === "billing_webhook" && (a.metadata as { reason?: string }).reason === reason
  );
const callsTo = (method: string, prefix: string) => calls.filter((c) => c.method === method && c.path.startsWith(prefix));
const drain = () => t.finishAllScheduledFunctions(vi.runAllTimers);
const tick = async () => {
  const res = await t.mutation(internal.billingCron.internalBillingTick, {});
  await drain();
  return res;
};

async function deliver(event: string, paymentId: string) {
  const res = await t.fetch("/webhooks/asaas", {
    method: "POST",
    headers: { "Content-Type": "application/json", "asaas-access-token": TOKEN },
    body: JSON.stringify({ id: `evt_${++eventCounter}`, event, payment: { id: paymentId, subscription: pays[paymentId]?.subscription } }),
  });
  await drain();
  return res;
}
const act = {
  changePlan: (
    s: Seed,
    plan: "essencial" | "profissional" | "escala" | "empresa",
    cycle: "monthly" | "yearly" = "monthly",
    who = s.admin,
    extra: { extraChannels?: number; groupsAddon?: boolean } = {}
  ) => as(who.userId).action(api.billing.changePlan, { organizationId: s.organizationId, plan, cycle, ...extra }),
  cancel: (s: Seed, who = s.admin) => as(who.userId).action(api.billing.cancelSubscription, { organizationId: s.organizationId }),
  reactivate: (s: Seed, who = s.admin) => as(who.userId).action(api.billing.reactivateSubscription, { organizationId: s.organizationId }),
  refund: (s: Seed, who = s.admin) => as(who.userId).action(api.billing.requestRefund, { organizationId: s.organizationId }),
  undo: (s: Seed, who = s.admin) => as(who.userId).action(api.billing.cancelScheduledChange, { organizationId: s.organizationId }),
};
/** Anti duplo clique de 60 s entre ações do mesmo cliente. */
const wait = () => vi.setSystemTime(Date.now() + 61_000);

/** Assinatura paga no cartão salvo (token no Asaas simulado). */
async function asCard(s: Seed, token = "tok_fake_1") {
  await t.run(async (ctx) => {
    const sub = await ctx.db.query("orgSubscriptions").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).first();
    await ctx.db.patch(sub!._id, { paymentMethod: "card" });
  });
  subs.sub_old.creditCardToken = token;
}

/**
 * Upgrade por assinatura NOVA em voo (pedido feito antes do upgrade justo, 08/12/2026): o webhook ainda
 * precisa concluí-lo. Grava o `pendingUpgrade` como o fluxo antigo gravava.
 */
async function legacyUpgrade(s: Seed, plan: "profissional" | "escala") {
  const charge = { profissional: 497, escala: 997 }[plan];
  const id = `sub_new${++counter}`;
  subs[id] = { id, customer: "cus_1", value: charge, cycle: "MONTHLY", nextDueDate: "2026-11-10", externalReference: s.organizationId, deleted: false };
  pays[`pay_${id}`] = { id: `pay_${id}`, subscription: id, customer: "cus_1", externalReference: s.organizationId, status: "PENDING", value: charge, dueDate: "2026-11-10" };
  await as(s.admin.userId).mutation(internal.billingAsaas.internalSaveUpgrade, {
    organizationId: s.organizationId,
    subscriptionId: id,
    plan,
    cycle: "monthly",
    groupsAddon: false,
    monthlyCents: charge * 100,
    chargeCents: charge * 100,
    firstPayment: { id: `pay_${id}`, subscription: id, status: "PENDING", value: charge, dueDate: "2026-11-10", invoiceUrl: null, billingType: "UNDEFINED", description: null },
  });
  return id;
}
const auditsOfOrg = (id: Id<"organizations">) =>
  t.run((ctx) => ctx.db.query("auditLogs").withIndex("by_organization", (q) => q.eq("organizationId", id)).collect());
const reasonOfAudit = (a: { metadata?: unknown }) => String((a.metadata as { reason?: string } | undefined)?.reason);
const adjustmentInvoices = async (id: Id<"organizations">) => (await invoices(id)).filter((i) => i.kind === "addon_proration");
const webhookAuditsHigh = async (id: Id<"organizations">) =>
  (await auditsOfOrg(id)).filter((a) => a.severity === "high" && (a.metadata as { kind?: string } | undefined)?.kind === "billing_webhook");
const eventsOf = () => t.run((ctx) => ctx.db.query("billingWebhookEvents").collect());

// Hoje (10/11, Brasília) até o próximo vencimento (05/12): 25 dias de um ciclo de 30 (05/11 -> 05/12).
// Profissional (R$ 497) -> Escala (R$ 997): (997 - 497) × 25/30 = R$ 416,67.
const PRORATA_PRO_ESCALA = 41667;

describe("upgrade justo por fatura (U2): fatura avulsa do pró-rata; o plano troca quando ela é paga", () => {
  beforeEach(() => vi.stubEnv("BILLING_CARD_CHECKOUT", "on"));
  test("cria só a cobrança avulsa (hoje, valor proporcional, ref upg:); nada muda até pagar; pago = PUT do valor e plano novo", async () => {
    const s = await seed({ plan: "profissional" });
    const res = await act.changePlan(s, "escala");
    expect(res).toMatchObject({
      kind: "upgrade",
      status: "invoice",
      effectiveAt: null,
      chargedCents: PRORATA_PRO_ESCALA,
      prorata: { amountCents: PRORATA_PRO_ESCALA, daysLeft: 25, cycleDays: 30, chargeNow: true },
    });
    expect(res.invoiceUrl).toMatch(/^https:\/\/www\.asaas\.com\/i\/pay_adj/);
    const post = callsTo("POST", "/payments");
    expect(post).toHaveLength(1);
    expect(post[0].body).toMatchObject({ customer: "cus_1", billingType: "UNDEFINED", value: 416.67, dueDate: "2026-11-10" });
    expect(String(post[0].body?.externalReference)).toMatch(new RegExp(`^upg:${s.organizationId}:[a-f0-9]{24}$`));
    // Mesma assinatura: nada de assinatura nova, nada de PUT antes do pagamento.
    expect(callsTo("POST", "/subscriptions")).toHaveLength(0);
    expect(callsTo("PUT", "/subscriptions")).toHaveLength(0);
    expect((await orgOf(s.organizationId))?.billing).toMatchObject({ plan: "profissional", status: "active" });
    const pending = (await subOf(s.organizationId))?.pendingAdjustment;
    expect(pending).toMatchObject({ method: "invoice", plan: "escala", amountCents: PRORATA_PRO_ESCALA, chargeCents: 99700 });
    const adj = await adjustmentInvoices(s.organizationId);
    expect(adj).toHaveLength(1);
    expect(adj[0]).toMatchObject({ status: "pending", description: "Ajuste proporcional do upgrade", amountCents: PRORATA_PRO_ESCALA });

    const payId = pending!.paymentId!;
    pays[payId].status = "RECEIVED";
    pays[payId].paymentDate = "2026-11-10";
    await deliver("PAYMENT_RECEIVED", payId);
    expect((await orgOf(s.organizationId))?.billing).toMatchObject({ plan: "escala", status: "active" });
    const put = callsTo("PUT", "/subscriptions/sub_old");
    expect(put).toHaveLength(1);
    expect(put[0].body).toEqual({ value: 997, cycle: "MONTHLY", description: "HNBCRM Escala mensal", updatePendingPayments: true });
    const sub = await subOf(s.organizationId);
    // A data da próxima cobrança não muda; a assinatura é a mesma.
    expect(sub).toMatchObject({ providerSubscriptionId: "sub_old", chargeCents: 99700, currentPeriodEnd: PERIOD_END });
    expect(sub?.pendingAdjustment).toBeUndefined();
    expect(sub?.pendingAdjustmentRef).toBeUndefined();
    expect((await adjustmentInvoices(s.organizationId))[0].status).toBe("paid");
    expect(await notices(s.organizationId, "plan_changed")).toHaveLength(1);
    // Evento repetido: nada duplica.
    await deliver("PAYMENT_RECEIVED", payId);
    expect(callsTo("PUT", "/subscriptions/sub_old")).toHaveLength(1);
    expect(await notices(s.organizationId, "plan_changed")).toHaveLength(1);
  });

  test("fatura do ajuste aberta: 2º pedido espera (uma cobrança só)", async () => {
    const s = await seed({ plan: "profissional", paidDaysAgo: 1 });
    await act.changePlan(s, "escala");
    wait();
    await expect(act.changePlan(s, "escala")).rejects.toThrow(/fatura do ajuste de plano em aberto/);
    expect(callsTo("POST", "/payments")).toHaveLength(1);
  });

  test("fatura do ajuste não paga em 3 dias: a conciliação apaga a cobrança e nada muda", async () => {
    const s = await seed({ plan: "profissional" });
    await act.changePlan(s, "escala");
    const pending = (await subOf(s.organizationId))!.pendingAdjustment!;
    vi.setSystemTime(NOW + 4 * DAY);
    await t.action(internal.billingAdjust.internalReconcileAdjustment, { organizationId: s.organizationId, ref: pending.ref, step: 5 });
    expect(callsTo("DELETE", `/payments/${pending.paymentId}`)).toHaveLength(1);
    expect((await subOf(s.organizationId))?.pendingAdjustment).toBeUndefined();
    expect((await adjustmentInvoices(s.organizationId))[0].status).toBe("canceled");
    expect((await orgOf(s.organizationId))?.billing?.plan).toBe("profissional");
    expect(callsTo("PUT", "/subscriptions")).toHaveLength(0);
  });

  test("resposta da criação perdida + webhook antes do vínculo (fora de ordem): o ref acha a cobrança e conclui", async () => {
    const s = await seed({ plan: "profissional" });
    loseNextPaymentResponse = true;
    const res = await act.changePlan(s, "escala");
    expect(res).toMatchObject({ status: "processing", chargedCents: PRORATA_PRO_ESCALA });
    const pending = (await subOf(s.organizationId))!.pendingAdjustment!;
    expect(pending.paymentId).toBeUndefined();
    const payId = Object.keys(pays).find((k) => pays[k].externalReference === pending.ref)!;
    pays[payId].status = "RECEIVED";
    pays[payId].paymentDate = "2026-11-10";
    await deliver("PAYMENT_RECEIVED", payId);
    expect((await orgOf(s.organizationId))?.billing?.plan).toBe("escala");
    expect(callsTo("POST", "/payments")).toHaveLength(1);
    // Webhook e conciliação podem concluir juntos: o PUT é idempotente (mesmo valor); a conclusão, uma só.
    const puts = callsTo("PUT", "/subscriptions/sub_old");
    expect(puts.length).toBeGreaterThanOrEqual(1);
    for (const put of puts) expect(put.body).toEqual({ value: 997, cycle: "MONTHLY", description: "HNBCRM Escala mensal", updatePendingPayments: true });
    expect(await notices(s.organizationId, "plan_changed")).toHaveLength(1);
    const adj = await adjustmentInvoices(s.organizationId);
    expect(adj).toHaveLength(1);
    expect(adj[0].status).toBe("paid");
    expect((await eventsOf()).find((e) => e.providerPaymentId === payId)?.status).toBe("processed");
  });

  test("cobrança paga com ref upg: sem pedido nem fatura: evento falha (upg_orphan) e nada muda", async () => {
    const s = await seed({ plan: "profissional" });
    pays.pay_orphan = {
      id: "pay_orphan", subscription: null, customer: "cus_1", externalReference: `upg:${s.organizationId}:abcdef0123456789abcdef01`,
      status: "RECEIVED", value: 100, dueDate: "2026-11-10", paymentDate: "2026-11-10",
    };
    await deliver("PAYMENT_RECEIVED", "pay_orphan");
    const ev = (await eventsOf()).find((e) => e.providerPaymentId === "pay_orphan");
    expect(ev).toMatchObject({ status: "failed" });
    expect(ev?.error).toMatch(/upg_orphan/);
    expect((await orgOf(s.organizationId))?.billing?.plan).toBe("profissional");
  });

  test("o cron diário agenda a conciliação de ajuste parado há mais de 1 h", async () => {
    const s = await seed({ plan: "profissional" });
    await act.changePlan(s, "escala");
    const ref = (await subOf(s.organizationId))!.pendingAdjustment!.ref;
    vi.setSystemTime(NOW + 2 * 3_600_000);
    await t.mutation(internal.billingCron.internalBillingTick, {});
    const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    const sweep = jobs.filter(
      (j) => j.name.includes("internalReconcileAdjustment") && j.state.kind === "pending" && (j.args[0] as { step: number; ref: string }).step === 5
    );
    expect(sweep.map((j) => (j.args[0] as { ref: string }).ref)).toContain(ref);
  });
});

describe("upgrade justo no cartão (U1): cobra o pró-rata no cartão salvo da MESMA assinatura", () => {
  beforeEach(() => vi.stubEnv("BILLING_CARD_CHECKOUT", "on"));
  test("cobra com o token do cliente da assinatura, PUT do valor só depois do pagamento, plano novo na hora", async () => {
    const s = await seed({ plan: "profissional" });
    await asCard(s);
    const res = await act.changePlan(s, "escala");
    expect(res).toMatchObject({ kind: "upgrade", status: "paid", invoiceUrl: null, chargedCents: PRORATA_PRO_ESCALA });
    const post = callsTo("POST", "/payments");
    expect(post).toHaveLength(1);
    expect(post[0].body).toMatchObject({ customer: "cus_1", billingType: "CREDIT_CARD", value: 416.67, creditCardToken: "tok_fake_1" });
    const postIdx = calls.indexOf(post[0]);
    const putIdx = calls.findIndex((c) => c.method === "PUT" && c.path === "/subscriptions/sub_old");
    expect(putIdx).toBeGreaterThan(postIdx);
    expect(calls[putIdx].body).toEqual({ value: 997, cycle: "MONTHLY", description: "HNBCRM Escala mensal", updatePendingPayments: true });
    expect((await orgOf(s.organizationId))?.billing).toMatchObject({ plan: "escala", status: "active" });
    expect(await subOf(s.organizationId)).toMatchObject({ chargeCents: 99700, currentPeriodEnd: PERIOD_END, paymentMethod: "card" });
    const adj = await adjustmentInvoices(s.organizationId);
    expect(adj).toHaveLength(1);
    expect(adj[0]).toMatchObject({ status: "paid", description: "Ajuste proporcional do upgrade" });
    const receipt = await notices(s.organizationId, "plan_payment_received");
    expect(receipt).toHaveLength(1);
    expect((receipt[0].data as { paymentMethod?: string } | undefined)?.paymentMethod).toBe("card");
    // O webhook do mesmo pagamento chega depois: nada repete.
    await deliver("PAYMENT_CONFIRMED", adj[0].providerPaymentId!);
    expect(callsTo("PUT", "/subscriptions/sub_old")).toHaveLength(1);
    expect(await notices(s.organizationId, "plan_changed")).toHaveLength(1);
  });

  test("cartão recusou (400): devolve declined com o valor, nada muda nem fica pendente; dá para tentar de novo", async () => {
    const s = await seed({ plan: "profissional" });
    await asCard(s);
    failOn = (c) => (c.method === "POST" && c.path === "/payments" ? 400 : null);
    const res = await act.changePlan(s, "escala");
    expect(res).toMatchObject({ kind: "upgrade", status: "declined", chargedCents: 0 });
    expect(res.message).toBe("O cartão recusou a cobrança de R$ 416,67. Troque o cartão em Configurações › Uso e fatura e tente de novo.");
    expect(callsTo("PUT", "/subscriptions")).toHaveLength(0);
    expect((await orgOf(s.organizationId))?.billing?.plan).toBe("profissional");
    const sub = await subOf(s.organizationId);
    expect(sub?.pendingAdjustment).toBeUndefined();
    expect(sub?.chargeCents).toBe(49700);
    expect(await adjustmentInvoices(s.organizationId)).toHaveLength(0);
    failOn = null;
    wait();
    expect((await act.changePlan(s, "escala")).status).toBe("paid");
  });

  test("token de outro cliente (assinatura relida com customer diferente): nada é cobrado", async () => {
    const s = await seed({ plan: "profissional" });
    await asCard(s);
    subs.sub_old.customer = "cus_outro";
    await expect(act.changePlan(s, "escala")).rejects.toThrow(/Não conseguimos usar o cartão salvo/);
    expect(callsTo("POST", "/payments")).toHaveLength(0);
    expect((await subOf(s.organizationId))?.pendingAdjustment).toBeUndefined();
  });

  test("a ação caiu depois de cobrar (resposta perdida): processing; a conciliação acha pelo ref e conclui sem 2ª cobrança", async () => {
    const s = await seed({ plan: "profissional" });
    await asCard(s);
    loseNextPaymentResponse = true;
    const res = await act.changePlan(s, "escala");
    expect(res.status).toBe("processing");
    expect((await orgOf(s.organizationId))?.billing?.plan).toBe("profissional");
    await drain();
    expect((await orgOf(s.organizationId))?.billing?.plan).toBe("escala");
    expect(callsTo("POST", "/payments")).toHaveLength(1);
    expect(callsTo("PUT", "/subscriptions/sub_old")).toHaveLength(1);
    expect((await subOf(s.organizationId))?.pendingAdjustment).toBeUndefined();
  });

  test("dois upgrades no ciclo (2 cobranças avulsas) e reembolso na janela devolve as três", async () => {
    const s = await seed({ plan: "essencial", paidDaysAgo: 1 });
    await asCard(s);
    // Essencial (197) -> Profissional (497): 300 × 25/30 = R$ 250,00.
    expect(await act.changePlan(s, "profissional")).toMatchObject({ status: "paid", chargedCents: 25000 });
    wait();
    expect(await act.changePlan(s, "escala")).toMatchObject({ status: "paid", chargedCents: PRORATA_PRO_ESCALA });
    const adj = await adjustmentInvoices(s.organizationId);
    expect(adj.map((i) => i.status)).toEqual(["paid", "paid"]);
    expect(callsTo("POST", "/payments").map((c) => c.body?.value)).toEqual([250, 416.67]);
    wait();
    await act.refund(s);
    expect(callsTo("POST", "/payments/pay_first/refund")).toHaveLength(1);
    for (const inv of adj) expect(callsTo("POST", `/payments/${inv.providerPaymentId}/refund`)).toHaveLength(1);
    expect((await adjustmentInvoices(s.organizationId)).map((i) => i.status)).toEqual(["refunded", "refunded"]);
    expect((await orgOf(s.organizationId))?.billing?.status).toBe("canceled");
  });

  test("pró-rata abaixo de R$ 5 (1 canal extra no último dia): aplica já, sem cobrança, com PUT do valor novo", async () => {
    const s = await seed({ plan: "profissional", paidDue: Date.UTC(2026, 9, 11), periodEnd: Date.UTC(2026, 10, 11) });
    await asCard(s);
    const res = await act.changePlan(s, "profissional", "monthly", s.admin, { extraChannels: 1 });
    expect(res).toMatchObject({ kind: "upgrade", status: "applied", chargedCents: 0, prorata: { amountCents: 0, daysLeft: 1, chargeNow: false } });
    expect(callsTo("POST", "/payments")).toHaveLength(0);
    expect(callsTo("PUT", "/subscriptions/sub_old")[0].body).toEqual({ value: 576, cycle: "MONTHLY", description: "HNBCRM Profissional mensal + 1 canal extra", updatePendingPayments: true });
    expect((await orgOf(s.organizationId))?.billing).toMatchObject({ plan: "profissional", extraChannels: 1 });
    expect(await subOf(s.organizationId)).toMatchObject({ chargeCents: 57600 });
  });

  test("canais extras acima do teto do plano: recusa sem tocar no Asaas", async () => {
    const s = await seed({ plan: "essencial" });
    await asCard(s);
    await expect(act.changePlan(s, "essencial", "monthly", s.admin, { extraChannels: 3 })).rejects.toThrow(/Quantidade de canais inválida/);
    await expect(act.changePlan(s, "essencial", "monthly", s.admin, { extraChannels: -1 })).rejects.toThrow(/Quantidade de canais inválida/);
    expect(calls).toHaveLength(0);
  });

  test("reduzir canais vale no próximo ciclo, sem devolução (U3)", async () => {
    const s = await seed({ plan: "profissional", billingExtra: { extraChannels: 2 } });
    await t.run(async (ctx) => {
      const sub = await ctx.db.query("orgSubscriptions").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).first();
      await ctx.db.patch(sub!._id, { chargeCents: (497 + 2 * 79) * 100 });
    });
    subs.sub_old.value = 497 + 2 * 79;
    const res = await act.changePlan(s, "profissional", "monthly", s.admin, { extraChannels: 0 });
    expect(res).toMatchObject({ kind: "downgrade", status: "scheduled", effectiveAt: PERIOD_END, chargedCents: 0 });
    expect(callsTo("POST", "/payments")).toHaveLength(0);
    expect((await subOf(s.organizationId))?.scheduledChange).toMatchObject({ plan: "profissional", extraChannels: 0, effectiveAt: PERIOD_END });
    expect((await orgOf(s.organizationId))?.billing?.extraChannels).toBe(2);
    vi.setSystemTime(PERIOD_END + 12 * 3_600_000);
    await tick();
    expect((await orgOf(s.organizationId))?.billing?.extraChannels).toBe(0);
  });

  test("org em silêncio (VIP) e legacy ficam fora: upgrade recusado sem nenhuma chamada", async () => {
    const quiet = await seed({ plan: "profissional", quiet: true });
    await asCard(quiet);
    await expect(act.changePlan(quiet, "escala")).rejects.toThrow(/fale com a gente/);
    const legacy = await seed({ plan: "profissional", status: "legacy" });
    await expect(act.changePlan(legacy, "escala")).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });

  test("mensal -> anual no mesmo plano: vale no próximo ciclo (sem pró-rata)", async () => {
    const s = await seed({ plan: "profissional" });
    const res = await act.changePlan(s, "profissional", "yearly");
    expect(res).toMatchObject({ kind: "upgrade", status: "scheduled", effectiveAt: PERIOD_END });
    expect(callsTo("PUT", "/subscriptions/sub_old")[0].body).toEqual({ value: 4970, cycle: "YEARLY", description: "HNBCRM Profissional anual", updatePendingPayments: true });
    expect(callsTo("POST", "/payments")).toHaveLength(0);
  });
});

describe("flag desligada (main): upgrade = assinatura nova; o plano só troca quando o pagamento confirma", () => {
  test("cria assinatura NOVA a valor cheio com vencimento hoje e não troca nada até pagar", async () => {
    const s = await seed({ plan: "profissional" });
    const res = await act.changePlan(s, "escala");
    expect(res).toMatchObject({ kind: "upgrade", effectiveAt: null });
    expect(res.invoiceUrl).toMatch(/^https:\/\/www\.asaas\.com\/i\/pay_sub_new/);
    const create = callsTo("POST", "/subscriptions")[0].body!;
    expect(create).toMatchObject({ value: 997, cycle: "MONTHLY", nextDueDate: "2026-11-10", customer: "cus_1", externalReference: s.organizationId });
    // Nada de pro-rata: nenhum crédito, a assinatura antiga segue intacta ate a confirmação.
    expect(callsTo("DELETE", "/subscriptions")).toHaveLength(0);
    expect((await orgOf(s.organizationId))?.billing).toMatchObject({ plan: "profissional", status: "active" });
    const sub = await subOf(s.organizationId);
    expect(sub).toMatchObject({ providerSubscriptionId: "sub_old", pendingUpgrade: { plan: "escala", cycle: "monthly", chargeCents: 99700 } });
    const open = (await invoices(s.organizationId)).filter((i) => i.status === "pending");
    expect(open).toHaveLength(1);
    expect(open[0].providerSubscriptionId).toBe(sub?.pendingUpgrade?.subscriptionId);
  });

  test("pagamento confirmado: ativa o plano novo, troca a assinatura, cancela a antiga e as faturas dela", async () => {
    const s = await seed({ plan: "profissional" });
    // Fatura aberta da assinatura antiga (próximo ciclo ja gerado).
    await t.run((ctx) =>
      ctx.db.insert("billingInvoices", {
        organizationId: s.organizationId, source: "asaas", kind: "subscription", description: "Próximo ciclo", amountCents: 49700,
        dueDate: PERIOD_END, status: "pending", providerPaymentId: "pay_old_next", providerSubscriptionId: "sub_old",
        createdBy: "system", createdAt: NOW, updatedAt: NOW,
      })
    );
    await act.changePlan(s, "escala");
    const pendingId = (await subOf(s.organizationId))!.pendingUpgrade!.subscriptionId;
    subs[pendingId].nextDueDate = "2026-12-10"; // o Asaas avança a próxima cobrança
    pays[`pay_${pendingId}`].status = "RECEIVED";
    await deliver("PAYMENT_RECEIVED", `pay_${pendingId}`);
    expect((await orgOf(s.organizationId))?.billing).toMatchObject({ plan: "escala", status: "active" });
    const sub = await subOf(s.organizationId);
    expect(sub).toMatchObject({ providerSubscriptionId: pendingId, billingCycle: "monthly", chargeCents: 99700, currentPeriodEnd: Date.UTC(2026, 11, 10), paymentStatus: "ok" });
    expect(sub?.pendingUpgrade).toBeUndefined();
    expect(callsTo("DELETE", "/subscriptions/sub_old")).toHaveLength(1);
    const old = (await invoices(s.organizationId)).find((i) => i.providerPaymentId === "pay_old_next");
    expect(old?.status).toBe("canceled");
    expect(await notices(s.organizationId, "plan_changed")).toHaveLength(1);
    expect(await notices(s.organizationId, "plan_payment_received")).toHaveLength(1);
    // Evento repetido não duplica avisos.
    await deliver("PAYMENT_RECEIVED", `pay_${pendingId}`);
    expect(await notices(s.organizationId, "plan_changed")).toHaveLength(1);
  });

  test("fatura do upgrade vencida sem pagar: a org NÃO muda (nada de past_due)", async () => {
    const s = await seed({ plan: "profissional" });
    await act.changePlan(s, "escala");
    const pendingId = (await subOf(s.organizationId))!.pendingUpgrade!.subscriptionId;
    pays[`pay_${pendingId}`].status = "OVERDUE";
    await deliver("PAYMENT_OVERDUE", `pay_${pendingId}`);
    expect((await orgOf(s.organizationId))?.billing).toMatchObject({ plan: "profissional", status: "active" });
    expect((await invoices(s.organizationId)).find((i) => i.providerPaymentId === `pay_${pendingId}`)?.status).toBe("overdue");
    expect(await notices(s.organizationId, "plan_payment_overdue")).toHaveLength(0);
  });

  test("segundo pedido de upgrade cancela o primeiro (nunca pago) antes de criar o novo", async () => {
    const s = await seed({ plan: "essencial" });
    await act.changePlan(s, "profissional");
    const first = (await subOf(s.organizationId))!.pendingUpgrade!.subscriptionId;
    wait();
    await act.changePlan(s, "escala");
    expect(callsTo("DELETE", `/subscriptions/${first}`)).toHaveLength(1);
    const sub = await subOf(s.organizationId);
    expect(sub?.pendingUpgrade?.plan).toBe("escala");
    expect((await invoices(s.organizationId)).find((i) => i.providerSubscriptionId === first)?.status).toBe("canceled");
  });

  test("mensal -> anual no mesmo plano também é upgrade (valor cheio do ano)", async () => {
    const s = await seed({ plan: "profissional" });
    const res = await act.changePlan(s, "profissional", "yearly");
    expect(res.kind).toBe("upgrade");
    expect(callsTo("POST", "/subscriptions")[0].body).toMatchObject({ value: 4970, cycle: "YEARLY" });
  });
  test("MÉDIO 3: próxima cobrança da antiga em ≤ 3 dias -> nextDueDate adiado 7 dias", async () => {
    const near = await seed({ plan: "profissional", paidDue: Date.UTC(2026, 9, 12) }); // fim do ciclo = 12/11
    await act.changePlan(near, "escala");
    expect(callsTo("PUT", "/subscriptions/sub_old")).toHaveLength(1);
    expect(callsTo("PUT", "/subscriptions/sub_old")[0].body).toEqual({ nextDueDate: "2026-11-19", updatePendingPayments: true });
    expect((await auditsOfOrg(near.organizationId)).some((a) => /adiado 7 dias/.test(reasonOfAudit(a)))).toBe(true);
  });

  test("MÉDIO 3: cobrança da antiga longe (> 3 dias) não é adiada", async () => {
    const far = await seed({ plan: "profissional" }); // 05/12
    await act.changePlan(far, "escala");
    expect(callsTo("PUT", "/subscriptions/sub_old")).toHaveLength(0);
  });

  test("MÉDIO 3: se o adiamento falhar, só audit e o upgrade segue", async () => {
    failOn = (c) => (c.method === "PUT" ? 500 : null);
    const failing = await seed({ plan: "profissional", paidDue: Date.UTC(2026, 9, 12) });
    const res = await act.changePlan(failing, "escala");
    expect(res.kind).toBe("upgrade");
    expect((await subOf(failing.organizationId))?.pendingUpgrade?.plan).toBe("escala");
    expect((await auditsOfOrg(failing.organizationId)).some((a) => /NÃO foi possível adiar/.test(reasonOfAudit(a)))).toBe(true);
  });


  test("prévia sem cotação nem canais pedidos; changePlan ignora extraChannels e devolve o formato antigo", async () => {
    const s = await seed({ plan: "profissional" });
    const up = await as(s.admin.userId).query(api.billing.previewCheckout, {
      organizationId: s.organizationId, plan: "escala", cycle: "monthly", mode: "change", now: NOW, extraChannels: 3,
    });
    expect(up).toMatchObject({ changeKind: "upgrade", chargeBrl: 997 });
    expect(up).not.toHaveProperty("quote");
    expect(up).not.toHaveProperty("extraChannels");
    const res = await act.changePlan(s, "escala", "monthly", s.admin, { extraChannels: 3 });
    expect(Object.keys(res).sort()).toEqual(["effectiveAt", "invoiceUrl", "kind"]);
    expect(callsTo("POST", "/payments")).toHaveLength(0);
    expect(callsTo("POST", "/subscriptions")[0].body).toMatchObject({ value: 997 });
  });
});

describe("upgrade por assinatura nova em voo (pedido de antes do upgrade justo): o webhook ainda conclui", () => {
  test("pagamento confirmado: ativa o plano novo, troca a assinatura, cancela a antiga e as faturas dela", async () => {
    const s = await seed({ plan: "profissional" });
    await t.run((ctx) =>
      ctx.db.insert("billingInvoices", {
        organizationId: s.organizationId, source: "asaas", kind: "subscription", description: "Próximo ciclo", amountCents: 49700,
        dueDate: PERIOD_END, status: "pending", providerPaymentId: "pay_old_next", providerSubscriptionId: "sub_old",
        createdBy: "system", createdAt: NOW, updatedAt: NOW,
      })
    );
    const pendingId = await legacyUpgrade(s, "escala");
    subs[pendingId].nextDueDate = "2026-12-10";
    pays[`pay_${pendingId}`].status = "RECEIVED";
    await deliver("PAYMENT_RECEIVED", `pay_${pendingId}`);
    expect((await orgOf(s.organizationId))?.billing).toMatchObject({ plan: "escala", status: "active" });
    const sub = await subOf(s.organizationId);
    expect(sub).toMatchObject({ providerSubscriptionId: pendingId, billingCycle: "monthly", chargeCents: 99700, currentPeriodEnd: Date.UTC(2026, 11, 10), paymentStatus: "ok" });
    expect(sub?.pendingUpgrade).toBeUndefined();
    expect(callsTo("DELETE", "/subscriptions/sub_old")).toHaveLength(1);
    expect((await invoices(s.organizationId)).find((i) => i.providerPaymentId === "pay_old_next")?.status).toBe("canceled");
    expect(await notices(s.organizationId, "plan_changed")).toHaveLength(1);
    await deliver("PAYMENT_RECEIVED", `pay_${pendingId}`);
    expect(await notices(s.organizationId, "plan_changed")).toHaveLength(1);
  });

  test("fatura do upgrade vencida sem pagar: a org NÃO muda (nada de past_due)", async () => {
    const s = await seed({ plan: "profissional" });
    const pendingId = await legacyUpgrade(s, "escala");
    pays[`pay_${pendingId}`].status = "OVERDUE";
    await deliver("PAYMENT_OVERDUE", `pay_${pendingId}`);
    expect((await orgOf(s.organizationId))?.billing).toMatchObject({ plan: "profissional", status: "active" });
    expect(await notices(s.organizationId, "plan_payment_overdue")).toHaveLength(0);
  });

  test("upgrade em voo segura o upgrade justo (uma troca por vez)", async () => {
    vi.stubEnv("BILLING_CARD_CHECKOUT", "on");
    const s = await seed({ plan: "essencial" });
    await legacyUpgrade(s, "profissional");
    await expect(act.changePlan(s, "escala")).rejects.toThrow();
    expect(callsTo("POST", "/payments")).toHaveLength(0);
  });
});

describe("downgrade: agendado para o fim do ciclo e aplicado pelo cron", () => {
  test("PUT no Asaas (próximas cobranças), agenda, avisa; o plano atual segue até o fim do ciclo", async () => {
    const s = await seed({ plan: "profissional" });
    const res = await act.changePlan(s, "essencial");
    expect(res).toEqual({ kind: "downgrade", invoiceUrl: null, effectiveAt: PERIOD_END });
    const put = callsTo("PUT", "/subscriptions/sub_old");
    expect(put).toHaveLength(1);
    expect(put[0].body).toEqual({ value: 197, cycle: "MONTHLY", description: "HNBCRM Essencial mensal", updatePendingPayments: true });
    expect(callsTo("POST", "/subscriptions")).toHaveLength(0);
    const sub = await subOf(s.organizationId);
    expect(sub?.scheduledChange).toMatchObject({ plan: "essencial", cycle: "monthly", effectiveAt: PERIOD_END, chargeCents: 19700 });
    expect((await orgOf(s.organizationId))?.billing).toMatchObject({ plan: "profissional", status: "active" });
    expect(await notices(s.organizationId, "plan_change_scheduled")).toHaveLength(1);
    // Visão do cliente.
    const ent = await as(s.admin.userId).query(api.billing.getMyEntitlements, { organizationId: s.organizationId });
    expect(ent?.subscription).toMatchObject({ scheduledChange: { plan: "essencial", cycle: "monthly", effectiveAt: PERIOD_END, extraChannels: 0, chargeBrl: 197 }, nextChargeBrl: 197, nextChargeAt: PERIOD_END });
  });

  test("o cron só aplica a partir de effectiveAt; antes disso nada muda", async () => {
    const s = await seed({ plan: "profissional" });
    await act.changePlan(s, "essencial");
    const before = await tick();
    expect(before.lifecycle).toBe(0);
    expect((await orgOf(s.organizationId))?.billing?.plan).toBe("profissional");
    vi.setSystemTime(PERIOD_END + 12 * 3_600_000);
    const after = await tick();
    expect(after.lifecycle).toBe(1);
    expect((await orgOf(s.organizationId))?.billing).toMatchObject({ plan: "essencial", status: "active" });
    const sub = await subOf(s.organizationId);
    expect(sub).toMatchObject({ billingCycle: "monthly", chargeCents: 19700 });
    expect(sub?.scheduledChange).toBeUndefined();
    expect(await notices(s.organizationId, "plan_changed")).toHaveLength(1);
    // Idempotente: outra rodada não repete.
    expect((await tick()).lifecycle).toBe(0);
    expect(await notices(s.organizationId, "plan_changed")).toHaveLength(1);
  });

  test("anual -> mensal no mesmo plano é downgrade (vale no fim do ano pago)", async () => {
    const s = await seed({ plan: "profissional", cycle: "yearly" });
    const res = await act.changePlan(s, "profissional", "monthly");
    expect(res.kind).toBe("downgrade");
    expect(callsTo("PUT", "/subscriptions/sub_old")[0].body).toEqual({ value: 497, cycle: "MONTHLY", description: "HNBCRM Profissional mensal", updatePendingPayments: true });
  });

  test("cancelScheduledChange restaura o valor no Asaas e limpa a agenda", async () => {
    const s = await seed({ plan: "profissional" });
    await act.changePlan(s, "essencial");
    wait();
    await act.undo(s);
    const puts = callsTo("PUT", "/subscriptions/sub_old");
    expect(puts[1].body).toEqual({ value: 497, cycle: "MONTHLY", description: "HNBCRM Profissional mensal", updatePendingPayments: true });
    expect((await subOf(s.organizationId))?.scheduledChange).toBeUndefined();
    await expect(act.undo(s)).rejects.toThrow(/Não há troca/);
  });

  test("fatura vencida bloqueia o downgrade; mesmo plano e ciclo é recusado; Empresa é fale com a gente", async () => {
    const s = await seed({ plan: "profissional" });
    await t.run((ctx) =>
      ctx.db.insert("billingInvoices", {
        organizationId: s.organizationId, source: "asaas", kind: "subscription", description: "Atrasada", amountCents: 49700,
        dueDate: NOW - 3 * DAY, status: "overdue", providerPaymentId: "pay_late", providerSubscriptionId: "sub_old",
        createdBy: "system", createdAt: NOW, updatedAt: NOW,
      })
    );
    await expect(act.changePlan(s, "essencial")).rejects.toThrow(/Pague antes/);
    await expect(act.changePlan(s, "profissional")).rejects.toThrow(/já está nesse plano/);
    await expect(act.changePlan(s, "empresa")).rejects.toThrow(/Empresa é por contrato/);
    expect(callsTo("PUT", "/subscriptions")).toHaveLength(0);
    expect(callsTo("POST", "/subscriptions")).toHaveLength(0);
  });
});

describe("prévia no modo change = valor enviado ao Asaas", () => {
  beforeEach(() => vi.stubEnv("BILLING_CARD_CHECKOUT", "on"));
  test("upgrade, downgrade e igual", async () => {
    const s = await seed({ plan: "profissional" });
    const preview = (plan: "essencial" | "profissional" | "escala" | "empresa", cycle: "monthly" | "yearly" = "monthly") =>
      as(s.admin.userId).query(api.billing.previewCheckout, { organizationId: s.organizationId, plan, cycle, mode: "change", now: NOW });
    const up = await preview("escala");
    expect(up).toMatchObject({ changeKind: "upgrade", chargeBrl: 997 });
    expect(up).not.toHaveProperty("effectiveAt");
    // Cotação do upgrade justo (modal "Você paga hoje R$ X (diferença proporcional a N dias)").
    expect(up.quote).toEqual({
      kind: "upgrade", method: "invoice", timing: "now", prorataBrl: 416.67, daysRemaining: 25, cycleDays: 30,
      belowMinimum: false, nextChargeAt: "2026-12-05", newChargeBrl: 997, effectiveAt: null,
    });
    const down = await preview("essencial");
    expect(down).toMatchObject({ changeKind: "downgrade", chargeBrl: 197, effectiveAt: PERIOD_END });
    expect(down.quote).toMatchObject({ kind: "downgrade", timing: "next_cycle", prorataBrl: 0, effectiveAt: PERIOD_END, newChargeBrl: 197 });
    const extra = await as(s.admin.userId).query(api.billing.previewCheckout, {
      organizationId: s.organizationId, plan: "profissional", cycle: "monthly", mode: "change", now: NOW, extraChannels: 1,
    });
    expect(extra).toMatchObject({ changeKind: "upgrade", chargeBrl: 576, extraChannels: 1, quote: { prorataBrl: 65.83, daysRemaining: 25 } });
    const tooMany = await as(s.admin.userId).query(api.billing.previewCheckout, {
      organizationId: s.organizationId, plan: "profissional", cycle: "monthly", mode: "change", now: NOW, extraChannels: 99,
    });
    expect(tooMany.refusal).toMatch(/Quantidade de canais inválida/);
    expect(await preview("profissional")).toMatchObject({ changeKind: "same" });
    expect(await preview("empresa")).toMatchObject({ chargeBrl: null, refusal: expect.stringMatching(/Empresa/) });
    // A ação cobra exatamente isso.
    await act.changePlan(s, "escala");
    expect(callsTo("POST", "/payments")[0].body?.value).toBe(up.quote?.prorataBrl);
    // Cancelar com a fatura do ajuste aberta espera: apaga o pedido para seguir o roteiro.
    vi.setSystemTime(NOW + 4 * DAY);
    const ref = (await subOf(s.organizationId))!.pendingAdjustment!.ref;
    await t.action(internal.billingAdjust.internalReconcileAdjustment, { organizationId: s.organizationId, ref, step: 5 });
    wait();
    await act.cancel(s); // limpa para usar o downgrade em seguida em outra org
    const s2 = await seed({ plan: "profissional" });
    const d2 = await as(s2.admin.userId).query(api.billing.previewCheckout, { organizationId: s2.organizationId, plan: "essencial", cycle: "monthly", mode: "change", now: NOW });
    await act.changePlan(s2, "essencial");
    expect(callsTo("PUT", "/subscriptions/sub_old").at(-1)?.body?.value).toBe(d2.chargeBrl);
  });

  test("no modo padrão uma org ativa segue recusada; org sem assinatura recusa a troca", async () => {
    const s = await seed({ plan: "profissional" });
    const normal = await as(s.admin.userId).query(api.billing.previewCheckout, { organizationId: s.organizationId, plan: "escala", cycle: "monthly", now: NOW });
    expect(normal.refusal).toMatch(/já tem um plano ativo/);
    const trial = await seed({ status: "trial", noSubscription: true });
    const change = await as(trial.admin.userId).query(api.billing.previewCheckout, { organizationId: trial.organizationId, plan: "escala", cycle: "monthly", mode: "change", now: NOW });
    expect(change.refusal).toMatch(/assinatura ativa/);
  });
});

describe("cancelamento e reativação", () => {
  test("apaga a assinatura no Asaas, mantém active até cancelAt e o cron encerra com aviso", async () => {
    const s = await seed({ plan: "profissional" });
    const res = await act.cancel(s);
    expect(res).toEqual({ cancelAt: PERIOD_END });
    expect(callsTo("DELETE", "/subscriptions/sub_old")).toHaveLength(1);
    expect((await orgOf(s.organizationId))?.billing).toMatchObject({ plan: "profissional", status: "active" });
    expect(await subOf(s.organizationId)).toMatchObject({ cancelAt: PERIOD_END });
    expect(await notices(s.organizationId, "plan_cancel_scheduled")).toHaveLength(1);
    const ent = await as(s.admin.userId).query(api.billing.getMyEntitlements, { organizationId: s.organizationId });
    expect(ent).toMatchObject({ readOnly: false, subscription: { cancelAt: PERIOD_END, nextChargeBrl: null, nextChargeAt: null } });
    // O DELETED que o Asaas devolve não vira "problema de pagamento".
    await t.fetch("/webhooks/asaas", {
      method: "POST",
      headers: { "Content-Type": "application/json", "asaas-access-token": TOKEN },
      body: JSON.stringify({ id: "evt_sub_del", event: "SUBSCRIPTION_DELETED", subscription: { id: "sub_old" } }),
    });
    await drain();
    expect((await subOf(s.organizationId))?.paymentStatus).toBe("ok");
    expect((await tick()).lifecycle).toBe(0);
    vi.setSystemTime(PERIOD_END + 12 * 3_600_000);
    expect((await tick()).lifecycle).toBe(1);
    const after = await as(s.admin.userId).query(api.billing.getMyEntitlements, { organizationId: s.organizationId });
    expect(after).toMatchObject({ mode: "canceled", readOnly: true });
    expect(await notices(s.organizationId, "plan_canceled")).toHaveLength(1);
    expect((await tick()).lifecycle).toBe(0);
  });

  test("B2: cancelar com troca agendada descarta a troca, devolve e registra no audit", async () => {
    const s = await seed({ plan: "profissional" });
    await act.changePlan(s, "essencial");
    wait();
    const res = await act.cancel(s);
    expect(res).toEqual({
      cancelAt: PERIOD_END,
      discardedScheduledChange: expect.objectContaining({ plan: "essencial", cycle: "monthly", effectiveAt: PERIOD_END, chargeCents: 19700 }),
    });
    assertMatchesReturns(res, billingModule.cancelSubscription);
    expect((await subOf(s.organizationId))?.scheduledChange).toBeUndefined();
    const audits = await t.run((ctx) => ctx.db.query("auditLogs").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).collect());
    expect(audits.some((a) => /troca agendada descartada \(Essencial, mensal/.test(String((a.metadata as { reason?: string })?.reason)))).toBe(true);
  });

  test("não cancela duas vezes; agente é recusado", async () => {
    const s = await seed();
    await expect(act.cancel(s, s.agent)).rejects.toThrow();
    await act.cancel(s);
    wait();
    await expect(act.cancel(s)).rejects.toThrow(/já está agendado/);
  });

  test("reativar antes do fim cria assinatura nova com 1º vencimento em cancelAt e limpa o cancelamento", async () => {
    const s = await seed({ plan: "profissional" });
    await act.cancel(s);
    wait();
    await act.reactivate(s);
    const create = callsTo("POST", "/subscriptions")[0].body!;
    expect(create).toMatchObject({ value: 497, nextDueDate: "2026-12-05", cycle: "MONTHLY" });
    const sub = await subOf(s.organizationId);
    expect(sub?.cancelAt).toBeUndefined();
    expect(sub?.providerSubscriptionId).toMatch(/^sub_new/);
    // Nada é cobrado agora: a 1ª fatura da nova só vence no fim do ciclo.
    expect(pays[`pay_${sub!.providerSubscriptionId}`].dueDate).toBe("2026-12-05");
    wait();
    await expect(act.reactivate(s)).rejects.toThrow(/Não há cancelamento/);
    vi.setSystemTime(PERIOD_END + 12 * 3_600_000);
    expect((await tick()).lifecycle).toBe(0);
    expect((await orgOf(s.organizationId))?.billing?.status).toBe("active");
  });

  test("org quiet (VIP) pagante por fatura com cancelamento agendado: reativar recusa sem tocar no Asaas nem gravar", async () => {
    const s = await seed({ plan: "profissional", quiet: true });
    await t.run(async (ctx) => {
      const row = await ctx.db.query("orgSubscriptions").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).first();
      // Estado depois do cancelamento: assinatura apagada no Asaas, `cancelAt` no fim do ciclo, status `active`.
      await ctx.db.patch(row!._id, { cancelAt: PERIOD_END, providerSubscriptionId: undefined, lastProviderSubscriptionId: "sub_old" });
    });
    subs.sub_old.deleted = true;
    const subBefore = await subOf(s.organizationId);
    const orgBefore = await orgOf(s.organizationId);
    const auditsBefore = await t.run((ctx) => ctx.db.query("auditLogs").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).collect());
    calls = [];
    await expect(act.reactivate(s)).rejects.toThrow("Para reativar nesta conta, fale com a gente: contato@hnbcrm.com");
    expect(calls).toEqual([]);
    // Nada gravado: nem a trava de duplo clique (`checkoutStartedAt`), nem audit, nem `billing`.
    expect(await subOf(s.organizationId)).toEqual(subBefore);
    expect(await orgOf(s.organizationId)).toEqual(orgBefore);
    const auditsAfter = await t.run((ctx) => ctx.db.query("auditLogs").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).collect());
    expect(auditsAfter).toHaveLength(auditsBefore.length);
    // Cancelar segue como hoje para a VIP (a recusa é só da reativação).
    const other = await seed({ plan: "profissional", quiet: true });
    await act.cancel(other);
    expect((await subOf(other.organizationId))?.cancelAt).toBe(PERIOD_END);
  });
});

describe("reembolso de 7 dias", () => {
  test("dentro de 168 h: estorna o valor total, cancela a assinatura e a org vira canceled", async () => {
    const s = await seed({ paidDaysAgo: 3 });
    const ent = await as(s.admin.userId).query(api.billing.getMyEntitlements, { organizationId: s.organizationId });
    expect(ent?.subscription?.refundEligibleUntil).toBe(NOW - 3 * DAY + 7 * DAY);
    await act.refund(s);
    expect(callsTo("POST", "/payments/pay_first/refund")).toHaveLength(1);
    expect(callsTo("DELETE", "/subscriptions/sub_old")).toHaveLength(1);
    expect((await orgOf(s.organizationId))?.billing).toMatchObject({ status: "canceled", plan: "profissional" });
    expect(await subOf(s.organizationId)).toMatchObject({ refundedAt: NOW });
    expect((await invoices(s.organizationId))[0].status).toBe("refunded");
    expect(await notices(s.organizationId, "plan_refunded")).toHaveLength(1);
    const audits = await t.run((ctx) => ctx.db.query("auditLogs").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).collect());
    expect(audits.some((a) => a.severity === "high" && /Reembolso/.test(String((a.metadata as { reason?: string })?.reason)))).toBe(true);
    const after = await as(s.admin.userId).query(api.billing.getMyEntitlements, { organizationId: s.organizationId });
    expect(after).toMatchObject({ mode: "canceled", readOnly: true });
    expect(after?.subscription).not.toHaveProperty("refundEligibleUntil");
    expect(after?.subscription).not.toHaveProperty("refundBreakdown");
    // B4: conta encerrada não mostra preço de tabela nem estimativa de próxima fatura; os gates reais param.
    expect(after?.pricing?.listMonthlyBrl).toBeNull();
    const usage = await as(s.admin.userId).query(api.billing.getUsageSummary, { organizationId: s.organizationId, month: "2026-12" });
    expect(usage).toMatchObject({ mode: "canceled", estimate: null });
    const gate = await t.run(async (ctx) => resolveEntitlements(await ctx.db.get(s.organizationId), NOW));
    expect(gate).toMatchObject({ aiAllowed: false, outboundAllowed: false });
    expect(Object.values(gate.modules).every((m) => m === false)).toBe(true);
    // O PAYMENT_REFUNDED que o Asaas manda depois só confirma a fatura (sem audit extra).
    const auditsBefore = audits.length;
    await deliver("PAYMENT_REFUNDED", "pay_first");
    const auditsAfter = await t.run((ctx) => ctx.db.query("auditLogs").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).collect());
    expect(auditsAfter.length).toBe(auditsBefore);
    expect((await orgOf(s.organizationId))?.billing?.status).toBe("canceled");
  });

  test("B3: a visão traz o total que será estornado (assinatura + ajustes pagos na janela) e as linhas", async () => {
    const s = await seed({ paidDaysAgo: 3 });
    let ent = await as(s.admin.userId).query(api.billing.getMyEntitlements, { organizationId: s.organizationId });
    expect(ent?.subscription?.refundBreakdown).toEqual({ totalBrl: 497, lines: [{ label: expect.any(String), amountBrl: 497 }] });
    await t.run((ctx) =>
      ctx.db.insert("billingInvoices", {
        organizationId: s.organizationId, source: "asaas", kind: "addon_proration", description: "Ajuste proporcional do upgrade", amountCents: 14200,
        dueDate: NOW - DAY, status: "paid", paidAt: NOW - DAY, providerPaymentId: "pay_adj",
        createdBy: "system", createdAt: NOW, updatedAt: NOW,
      })
    );
    ent = await as(s.admin.userId).query(api.billing.getMyEntitlements, { organizationId: s.organizationId });
    expect(ent?.subscription?.refundBreakdown).toEqual({
      totalBrl: 639,
      lines: [
        { label: expect.any(String), amountBrl: 497 },
        { label: "Ajuste proporcional do upgrade", amountBrl: 142 },
      ],
    });
  });

  test("passou de 7 dias: recusa com a mensagem e não estorna nada", async () => {
    const s = await seed({ paidDaysAgo: 8 });
    await expect(act.refund(s)).rejects.toThrow(/O reembolso automático vale até 7 dias após o primeiro pagamento\. Fale com a gente: contato@hnbcrm\.com/);
    expect(callsTo("POST", "/payments")).toHaveLength(0);
    expect((await orgOf(s.organizationId))?.billing?.status).toBe("active");
    // A visão leva só o prazo (a query não lê o relógio): ele já passou e o front esconde o botão.
    const ent = await as(s.admin.userId).query(api.billing.getMyEntitlements, { organizationId: s.organizationId });
    expect(ent?.subscription?.refundEligibleUntil).toBeLessThan(NOW);
  });

  test("segundo pagamento não é reembolsável (só o primeiro conta)", async () => {
    const s = await seed({ paidDaysAgo: 40 });
    await t.run((ctx) =>
      ctx.db.insert("billingInvoices", {
        organizationId: s.organizationId, source: "asaas", kind: "subscription", description: "2o", amountCents: 49700,
        dueDate: NOW - DAY, status: "paid", paidAt: NOW - DAY, providerPaymentId: "pay_second", providerSubscriptionId: "sub_old",
        createdBy: "system", createdAt: NOW, updatedAt: NOW,
      })
    );
    await expect(act.refund(s)).rejects.toThrow(/Para este caso, fale com a gente: contato@hnbcrm\.com/);
    expect(callsTo("POST", "/payments")).toHaveLength(0);
  });

  test("segundo reembolso é recusado mesmo com nova assinatura dentro do prazo", async () => {
    const s = await seed({ paidDaysAgo: 1 });
    await act.refund(s);
    // A org assina de novo e paga: a nova fatura é recente, mas a org já foi reembolsada uma vez.
    await t.run(async (ctx) => {
      const org = await ctx.db.get(s.organizationId);
      await ctx.db.patch(s.organizationId, { billing: { ...org!.billing!, status: "active" } });
      const sub = await ctx.db.query("orgSubscriptions").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).first();
      await ctx.db.patch(sub!._id, { providerSubscriptionId: "sub_again", cancelAt: undefined });
    });
    wait();
    await expect(act.refund(s)).rejects.toThrow(/O reembolso automático/);
    expect(callsTo("POST", "/payments/pay_first/refund")).toHaveLength(1);
  });

  test("o Asaas diz que o pagamento não está pago: recusa antes de estornar", async () => {
    const s = await seed({ paidDaysAgo: 1 });
    pays.pay_first.status = "PENDING";
    await expect(act.refund(s)).rejects.toThrow(/O reembolso automático/);
    expect(callsTo("POST", "/payments/pay_first/refund")).toHaveLength(0);
  });

  test("agente e org de outro tenant são recusados", async () => {
    const a = await seed({ paidDaysAgo: 1 });
    const b = await seed({ paidDaysAgo: 1 });
    await expect(act.refund(a, a.agent)).rejects.toThrow();
    await expect(as(b.admin.userId).action(api.billing.requestRefund, { organizationId: a.organizationId })).rejects.toThrow();
    expect(callsTo("POST", "/payments")).toHaveLength(0);
  });
});

describe("dados de cobrança", () => {
  test("atualiza o cliente no Asaas e o app; o audit não leva documento nem e-mail", async () => {
    const s = await seed();
    await as(s.admin.userId).action(api.billing.updateBillingDetails, {
      organizationId: s.organizationId,
      billingName: "Nova Razão Ltda",
      document: "111.444.777-35",
      billingEmail: "Novo@Acme.com.br",
    });
    const put = callsTo("PUT", "/customers/cus_1").at(-1)?.body;
    expect(put).toMatchObject({ name: "Nova Razão Ltda", cpfCnpj: "11144477735", email: "novo@acme.com.br", externalReference: s.organizationId });
    expect(await subOf(s.organizationId)).toMatchObject({ billingName: "Nova Razão Ltda", billingDocument: "11144477735", billingEmail: "novo@acme.com.br" });
    const audits = await t.run((ctx) => ctx.db.query("auditLogs").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).collect());
    expect(JSON.stringify(audits)).not.toMatch(/11144477735|novo@acme|Nova Razão/);
  });

  test("validação e RBAC", async () => {
    const s = await seed();
    const base = { organizationId: s.organizationId, billingName: "Acme", document: "11.222.333/0001-81", billingEmail: "a@acme.com.br" };
    await expect(as(s.admin.userId).action(api.billing.updateBillingDetails, { ...base, document: "123" })).rejects.toThrow(/CPF ou CNPJ/);
    await expect(as(s.admin.userId).action(api.billing.updateBillingDetails, { ...base, billingEmail: "x" })).rejects.toThrow(/e-mail/);
    await expect(as(s.agent.userId).action(api.billing.updateBillingDetails, base)).rejects.toThrow();
    expect(callsTo("PUT", "/customers")).toHaveLength(0);
  });
});

describe("legacy, silêncio e isolamento", () => {
  test("org sem assinatura no gateway (legacy/trial) não troca nem cancela nem reembolsa", async () => {
    const s = await seed({ status: "trial", noSubscription: true });
    await expect(act.changePlan(s, "escala")).rejects.toThrow(/assinatura ativa/);
    await expect(act.cancel(s)).rejects.toThrow(/assinatura ativa/);
    await expect(act.refund(s)).rejects.toThrow(/O reembolso automático/);
    expect(calls).toHaveLength(0);
    expect((await tick()).lifecycle).toBe(0);
  });

  test("org em silêncio (quiet): o ciclo vai igual, mas nenhum aviso é criado", async () => {
    const s = await seed({ quiet: true });
    await act.changePlan(s, "essencial");
    vi.setSystemTime(PERIOD_END + 12 * 3_600_000);
    await tick();
    expect((await orgOf(s.organizationId))?.billing?.plan).toBe("essencial");
    for (const type of ["plan_change_scheduled", "plan_changed"]) expect(await notices(s.organizationId, type)).toHaveLength(0);
  });

  test("o cron não toca org de outro tenant nem sem agendamento", async () => {
    const a = await seed();
    const b = await seed();
    await act.cancel(a);
    vi.setSystemTime(PERIOD_END + 12 * 3_600_000);
    const res = await tick();
    expect(res.lifecycle).toBe(1);
    expect((await orgOf(a.organizationId))?.billing?.status).toBe("canceled");
    expect((await orgOf(b.organizationId))?.billing?.status).toBe("active");
  });

  test("falha do Asaas no PUT do downgrade: nada fica agendado", async () => {
    const s = await seed();
    failOn = (c) => (c.method === "PUT" ? 500 : null);
    await expect(act.changePlan(s, "essencial")).rejects.toThrow(/Não foi possível/);
    expect((await subOf(s.organizationId))?.scheduledChange).toBeUndefined();
  });
});

describe("revisão: reprecificação, reembolso, duplicidade, fim do ciclo", () => {
  const lock = { kind: "founder" as const, discountPct: 20, until: NOW + 5 * DAY };
  const putsToOld = () => callsTo("PUT", "/subscriptions/sub_old");
  const auditsOf = (id: Id<"organizations">) =>
    t.run((ctx) => ctx.db.query("auditLogs").withIndex("by_organization", (q) => q.eq("organizationId", id)).collect());
  const reasonOf = (a: { metadata?: unknown }) => String((a.metadata as { reason?: string } | undefined)?.reason);

  test("ALTO 1: fim do desconto de fundador NÃO reprecifica org com troca agendada (o valor do Asaas segue o do plano novo)", async () => {
    const s = await seed({ plan: "escala", billingExtra: { priceLock: lock } });
    await act.changePlan(s, "profissional");
    const scheduled = putsToOld().at(-1)?.body?.value;
    expect(putsToOld()).toHaveLength(1);
    vi.setSystemTime(NOW + 6 * DAY); // a trava venceu, o ciclo ainda não
    const res = await tick();
    expect(res.repricing).toBe(0);
    expect(putsToOld()).toHaveLength(1);
    expect(putsToOld().at(-1)?.body?.value).toBe(scheduled);
  });

  test("ALTO 1 (controle): sem agendamento a mesma org reprecifica", async () => {
    await seed({ plan: "escala", billingExtra: { priceLock: lock } });
    vi.setSystemTime(NOW + 6 * DAY);
    expect((await tick()).repricing).toBe(1);
  });

  test("ALTO 1: upgrade pendente e cancelamento agendado também seguram o repreço", async () => {
    const up = await seed({ plan: "essencial", billingExtra: { priceLock: lock } });
    await legacyUpgrade(up, "profissional");
    const adj = await seed({ plan: "essencial", billingExtra: { priceLock: lock } });
    vi.stubEnv("BILLING_CARD_CHECKOUT", `orgs:${adj.organizationId}`);
    await act.changePlan(adj, "profissional"); // ajuste (fatura avulsa) em aberto
    const canceled = await seed({ plan: "escala", billingExtra: { priceLock: lock } });
    await act.cancel(canceled);
    const before = calls.length;
    vi.setSystemTime(NOW + 6 * DAY);
    expect((await tick()).repricing).toBe(0);
    expect(calls.slice(before).filter((c) => c.method === "PUT")).toHaveLength(0);
  });

  test("ALTO 2: Essencial pago + upgrade para Escala pago -> reembolso recusado (caso manual), nada é estornado", async () => {
    const s = await seed({ plan: "essencial", paidDaysAgo: 1 });
    const pendingId = await legacyUpgrade(s, "escala");
    pays[`pay_${pendingId}`].status = "RECEIVED";
    await deliver("PAYMENT_RECEIVED", `pay_${pendingId}`);
    expect((await orgOf(s.organizationId))?.billing?.plan).toBe("escala");
    const ent = await as(s.admin.userId).query(api.billing.getMyEntitlements, { organizationId: s.organizationId });
    expect(ent?.subscription).not.toHaveProperty("refundEligibleUntil");
    await expect(act.refund(s)).rejects.toThrow(/Para este caso, fale com a gente: contato@hnbcrm\.com/);
    expect(callsTo("POST", "/payments")).toHaveLength(0);
    expect((await orgOf(s.organizationId))?.billing?.status).toBe("active");
  });

  test("MÉDIO 3: cobrança da assinatura antiga paga depois do pedido de upgrade é estornada (audit high + aviso); a anterior não", async () => {
    const s = await seed({ plan: "profissional" });
    const pendingId = await legacyUpgrade(s, "escala");
    // A antiga renovou no mesmo dia, depois do pedido (webhook ainda não processado).
    pays.pay_old_renew = { id: "pay_old_renew", subscription: "sub_old", customer: "cus_1", externalReference: s.organizationId, status: "RECEIVED", value: 497, dueDate: "2026-11-10", paymentDate: "2026-11-10" };
    pays[`pay_${pendingId}`].status = "RECEIVED";
    await deliver("PAYMENT_RECEIVED", `pay_${pendingId}`);
    expect(callsTo("POST", "/payments/pay_old_renew/refund")).toHaveLength(1);
    expect(callsTo("POST", "/payments/pay_first/refund")).toHaveLength(0); // paga ANTES do pedido
    expect(callsTo("DELETE", "/subscriptions/sub_old")).toHaveLength(1);
    const audits = await auditsOf(s.organizationId);
    expect(audits.some((a) => a.severity === "high" && /duplicada/.test(reasonOf(a)))).toBe(true);
    const notes = await notices(s.organizationId, "plan_refunded");
    expect(notes).toHaveLength(1);
    expect(notes[0].title).toMatch(/duplicada/i);
  });

  test("MÉDIO 4: upgrade exige não ter fatura vencida (mesma regra do downgrade)", async () => {
    const s = await seed({ plan: "profissional" });
    await t.run((ctx) =>
      ctx.db.insert("billingInvoices", {
        organizationId: s.organizationId, source: "asaas", kind: "subscription", description: "Atrasada", amountCents: 49700,
        dueDate: NOW - 3 * DAY, status: "overdue", providerPaymentId: "pay_late", providerSubscriptionId: "sub_old",
        createdBy: "system", createdAt: NOW, updatedAt: NOW,
      })
    );
    await expect(act.changePlan(s, "escala")).rejects.toThrow(/Pague antes/);
    expect(callsTo("POST", "/subscriptions")).toHaveLength(0);
    expect(callsTo("POST", "/payments")).toHaveLength(0);
  });

  test("BAIXO a: o fim do ciclo é a última fatura paga + 1 ciclo, não o nextDueDate da assinatura", async () => {
    const s = await seed({ plan: "profissional" });
    subs.sub_old.nextDueDate = "2027-01-05"; // o Asaas já aponta para o ciclo seguinte
    const res = await act.cancel(s);
    expect(res.cancelAt).toBe(PERIOD_END);
    const s2 = await seed({ plan: "profissional", cycle: "yearly", paidDue: Date.UTC(2026, 0, 31) });
    subs.sub_old.nextDueDate = "2028-01-31";
    const down = await act.changePlan(s2, "profissional", "monthly");
    expect(down.effectiveAt).toBe(Date.UTC(2027, 0, 31));
  });

  test("BAIXO b: cancelar limpa providerSubscriptionId (guarda a última); a visão segue 'com assinatura'; evento tardio só espelha a fatura", async () => {
    const s = await seed({ plan: "profissional" });
    await act.cancel(s);
    const sub = await subOf(s.organizationId);
    expect(sub?.providerSubscriptionId).toBeUndefined();
    expect(sub?.lastProviderSubscriptionId).toBe("sub_old");
    const ent = await as(s.admin.userId).query(api.billing.getMyEntitlements, { organizationId: s.organizationId });
    expect(ent?.subscription).toMatchObject({ hasSubscription: true, cancelAt: PERIOD_END });
    await expect(act.cancel(s)).rejects.toThrow(/já está agendado/);
    pays.pay_late_ok = { id: "pay_late_ok", subscription: "sub_old", customer: "cus_1", externalReference: s.organizationId, status: "RECEIVED", value: 497, dueDate: "2026-12-05" };
    await deliver("PAYMENT_RECEIVED", "pay_late_ok");
    expect(await subOf(s.organizationId)).toMatchObject({ cancelAt: PERIOD_END, currentPeriodEnd: PERIOD_END });
    expect((await orgOf(s.organizationId))?.billing).toMatchObject({ plan: "profissional", status: "active" });
  });

  test("BAIXO b: o reembolso segue possível com cancelamento agendado e guarda a última assinatura", async () => {
    const s = await seed({ plan: "profissional", paidDaysAgo: 2 });
    await act.cancel(s);
    wait();
    await act.refund(s);
    expect(callsTo("POST", "/payments/pay_first/refund")).toHaveLength(1);
    expect((await orgOf(s.organizationId))?.billing?.status).toBe("canceled");
    const sub = await subOf(s.organizationId);
    expect(sub).toMatchObject({ refundedAt: NOW + 61_000, lastProviderSubscriptionId: "sub_old" });
    expect(sub?.providerSubscriptionId).toBeUndefined();
  });

  test("BAIXO c: PAYMENT_REFUNDED da 1ª fatura sem refundedAt fecha o reembolso (a ação caiu no meio)", async () => {
    const s = await seed({ plan: "profissional", paidDaysAgo: 2 });
    pays.pay_first.status = "REFUNDED"; // estorno feito no Asaas, o app não fechou
    await deliver("PAYMENT_REFUNDED", "pay_first");
    expect((await orgOf(s.organizationId))?.billing).toMatchObject({ status: "canceled", plan: "profissional" });
    expect(await subOf(s.organizationId)).toMatchObject({ refundedAt: NOW });
    expect(await notices(s.organizationId, "plan_refunded")).toHaveLength(1);
    expect((await invoices(s.organizationId))[0].status).toBe("refunded");
    await deliver("PAYMENT_REFUNDED", "pay_first");
    expect(await notices(s.organizationId, "plan_refunded")).toHaveLength(1);
  });

  test("BAIXO c: também fecha quando a assinatura já tinha sido cancelada (id só em lastProviderSubscriptionId)", async () => {
    const s = await seed({ plan: "profissional", paidDaysAgo: 2 });
    await act.cancel(s);
    pays.pay_first.status = "REFUNDED";
    await deliver("PAYMENT_REFUNDED", "pay_first");
    expect((await orgOf(s.organizationId))?.billing?.status).toBe("canceled");
    expect(await subOf(s.organizationId)).toMatchObject({ refundedAt: NOW });
  });

  test("BAIXO c: estorno de OUTRA fatura (renovação) não fecha a conta: segue o fluxo antigo", async () => {
    const s = await seed({ plan: "profissional", paidDaysAgo: 40 });
    await t.run((ctx) =>
      ctx.db.insert("billingInvoices", {
        organizationId: s.organizationId, source: "asaas", kind: "subscription", description: "2o", amountCents: 49700,
        dueDate: NOW - DAY, status: "paid", paidAt: NOW - DAY, providerPaymentId: "pay_second", providerSubscriptionId: "sub_old",
        createdBy: "system", createdAt: NOW, updatedAt: NOW,
      })
    );
    pays.pay_second = { id: "pay_second", subscription: "sub_old", customer: "cus_1", externalReference: s.organizationId, status: "REFUNDED", value: 497, dueDate: "2026-11-09" };
    await deliver("PAYMENT_REFUNDED", "pay_second");
    expect((await orgOf(s.organizationId))?.billing?.status).toBe("active");
    expect((await subOf(s.organizationId))?.refundedAt).toBeUndefined();
    expect((await subOf(s.organizationId))?.paymentStatus).toBe("pending");
  });
});

describe("fim do ciclo ausente (org que pagou antes de o app gravar currentPeriodEnd)", () => {
  const PAID_DUE = Date.UTC(2026, 11, 10); // venc. 10/12/2026 -> fim 10/01/2027
  const END = Date.UTC(2027, 0, 10);
  /** Org que pagou antes do #103: sem início nem fim do ciclo gravados. */
  const legacySeed = async (extra: SeedOpts = {}) => {
    const s = await seed({ plan: "profissional", periodEnd: null, paidDue: PAID_DUE, ...extra });
    await t.run(async (ctx) => {
      const sub = await ctx.db.query("orgSubscriptions").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).first();
      if (sub) await ctx.db.patch(sub._id, { currentPeriodStart: undefined });
    });
    return s;
  };
  const clearCharge = (id: Id<"organizations">) =>
    t.run(async (ctx) => {
      const sub = await ctx.db.query("orgSubscriptions").withIndex("by_organization", (q) => q.eq("organizationId", id)).first();
      await ctx.db.patch(sub!._id, { chargeCents: undefined });
    });

  test("a visão calcula fim, próxima cobrança e valor pela última fatura paga + 1 ciclo", async () => {
    const s = await legacySeed();
    await clearCharge(s.organizationId);
    expect((await subOf(s.organizationId))?.currentPeriodEnd).toBeUndefined();
    const ent = await as(s.admin.userId).query(api.billing.getMyEntitlements, { organizationId: s.organizationId });
    expect(ent?.subscription).toMatchObject({ currentPeriodEnd: END, nextChargeAt: END, nextChargeBrl: 497 });
    const summary = await as(s.admin.userId).query(api.billing.getUsageSummary, { organizationId: s.organizationId, month: "2026-11" });
    expect(summary.subscription).toMatchObject({ currentPeriodEnd: END, nextChargeAt: END, nextChargeBrl: 497 });
  });

  test("sem fatura paga nem fim gravado: continua null (nada a inferir)", async () => {
    const s = await legacySeed({ paidDaysAgo: null });
    const ent = await as(s.admin.userId).query(api.billing.getMyEntitlements, { organizationId: s.organizationId });
    expect(ent?.subscription).toMatchObject({ currentPeriodEnd: null, nextChargeAt: null });
  });

  test("cancelar agenda para o vencimento + 1 ciclo e grava o valor", async () => {
    const s = await legacySeed();
    const res = await act.cancel(s);
    expect(res.cancelAt).toBe(END);
    expect(await subOf(s.organizationId)).toMatchObject({ cancelAt: END, currentPeriodEnd: END });
  });

  test("downgrade: effectiveAt = fim calculado, igual na prévia e na ação, e grava currentPeriodEnd", async () => {
    const s = await legacySeed();
    const preview = await as(s.admin.userId).query(api.billing.previewCheckout, { organizationId: s.organizationId, plan: "essencial", cycle: "monthly", mode: "change", now: NOW });
    expect(preview).toMatchObject({ changeKind: "downgrade", effectiveAt: END });
    const res = await act.changePlan(s, "essencial");
    expect(res.effectiveAt).toBe(END);
    expect(await subOf(s.organizationId)).toMatchObject({ currentPeriodEnd: END, scheduledChange: { effectiveAt: END } });
  });

  test("internalBackfillPeriodEnd: dry run lista sem gravar; real grava início e fim; idempotente", async () => {
    const s = await legacySeed();
    const other = await seed({ plan: "profissional" }); // já tem fim gravado: pulada
    const trial = await seed({ status: "trial", periodEnd: null, paidDue: PAID_DUE }); // não paga: pulada
    const dry = await t.mutation(internal.opsBilling.internalBackfillPeriodEnd, {});
    expect(dry.dryRun).toBe(true);
    expect(dry.changes).toEqual([{ organizationId: s.organizationId, periodStart: PAID_DUE, periodEnd: END, applied: false }]);
    expect(dry.skipped).toBe(2);
    expect((await subOf(s.organizationId))?.currentPeriodEnd).toBeUndefined();
    const real = await t.mutation(internal.opsBilling.internalBackfillPeriodEnd, { dryRun: false });
    expect(real.changes).toHaveLength(1);
    expect(await subOf(s.organizationId)).toMatchObject({ currentPeriodStart: PAID_DUE, currentPeriodEnd: END });
    expect((await subOf(other.organizationId))?.currentPeriodEnd).toBe(PERIOD_END);
    expect((await subOf(trial.organizationId))?.currentPeriodEnd).toBeUndefined();
    const again = await t.mutation(internal.opsBilling.internalBackfillPeriodEnd, { dryRun: false });
    expect(again.changes).toHaveLength(0);
    // Sem PII na saída.
    expect(JSON.stringify([dry, real])).not.toMatch(/@|cpf|document|sub_old/i);
  });

  test("internalBackfillPeriodEnd por organizationId e org sem fatura paga", async () => {
    const a = await legacySeed();
    const b = await legacySeed({ paidDaysAgo: null });
    const onlyB = await t.mutation(internal.opsBilling.internalBackfillPeriodEnd, { organizationId: b.organizationId, dryRun: false });
    expect(onlyB).toMatchObject({ changes: [], noPaidInvoice: 1 });
    const onlyA = await t.mutation(internal.opsBilling.internalBackfillPeriodEnd, { organizationId: a.organizationId, dryRun: false });
    expect(onlyA.changes).toHaveLength(1);
    expect((await subOf(b.organizationId))?.currentPeriodEnd).toBeUndefined();
  });
});

describe("período monotônico: RECEIVED tardio do cartão não recua o ciclo", () => {
  const NEXT_END = Date.UTC(2027, 0, 5); // CONFIRMED do ciclo 05/12 já aplicado: fim 05/01/2027

  test("RECEIVED tardio do ciclo anterior não recua currentPeriodEnd", async () => {
    const s = await seed({ plan: "profissional", periodEnd: NEXT_END });
    const before = await subOf(s.organizationId);
    // Ciclo anterior (venc. 05/11 -> fim 05/12) sem fatura paga local: o RECEIVED chega depois do CONFIRMED do atual.
    pays.pay_prev = { id: "pay_prev", subscription: "sub_old", customer: "cus_1", externalReference: s.organizationId, status: "RECEIVED", value: 497, dueDate: "2026-11-05" };
    await deliver("PAYMENT_RECEIVED", "pay_prev");
    const after = await subOf(s.organizationId);
    expect(after?.currentPeriodEnd).toBe(NEXT_END);
    expect(after?.currentPeriodStart).toBe(before?.currentPeriodStart);
    expect(after?.paymentStatus).toBe("ok");
    expect((await invoices(s.organizationId)).find((i) => i.providerPaymentId === "pay_prev")?.status).toBe("paid");
    // Dinheiro recebido sem recibo: fica o rastro no audit.
    expect(await webhookAudits(s.organizationId, "pagamento de ciclo anterior")).toMatchObject([{ severity: "medium" }]);
  });

  test("RECEIVED de fatura já paga não reabre período nem reavisa", async () => {
    const s = await seed({ plan: "profissional" });
    pays.pay_card = { id: "pay_card", subscription: "sub_old", customer: "cus_1", externalReference: s.organizationId, status: "CONFIRMED", value: 497, dueDate: "2026-12-05" };
    await deliver("PAYMENT_CONFIRMED", "pay_card");
    const confirmed = await subOf(s.organizationId);
    expect(confirmed).toMatchObject({ currentPeriodStart: NOW, currentPeriodEnd: Date.UTC(2027, 0, 5) });
    expect(await notices(s.organizationId, "plan_payment_received")).toHaveLength(1);

    vi.setSystemTime(NOW + 20 * DAY); // semanas depois o cartão é recebido
    pays.pay_card.status = "RECEIVED";
    await deliver("PAYMENT_RECEIVED", "pay_card");
    const received = await subOf(s.organizationId);
    expect(received?.currentPeriodStart).toBe(NOW);
    expect(received?.currentPeriodEnd).toBe(Date.UTC(2027, 0, 5));
    expect(await notices(s.organizationId, "plan_payment_received")).toHaveLength(1);
    const inv = (await invoices(s.organizationId)).find((i) => i.providerPaymentId === "pay_card");
    expect(inv?.status).toBe("paid");
    const evs = await t.run((ctx) => ctx.db.query("billingWebhookEvents").collect());
    expect(evs.at(-1)).toMatchObject({ status: "processed", error: "pagamento já registrado como pago" });
  });

  test("past_due por fatura nova: RECEIVED tardio do ciclo anterior não apaga o atraso", async () => {
    const s = await seed({ plan: "profissional", status: "past_due", periodEnd: NEXT_END });
    await t.run(async (ctx) => {
      const sub = await ctx.db.query("orgSubscriptions").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).first();
      await ctx.db.patch(sub!._id, { paymentStatus: "overdue", graceUntil: NOW + 5 * DAY });
      // Em produção o PAYMENT_OVERDUE sempre grava a fatura vencida local.
      await ctx.db.insert("billingInvoices", {
        organizationId: s.organizationId, source: "asaas", kind: "subscription", description: "Ciclo atual", amountCents: 49700,
        dueDate: NEXT_END, status: "overdue", providerPaymentId: "pay_cur", providerSubscriptionId: "sub_old",
        createdBy: "system", createdAt: NOW, updatedAt: NOW,
      });
    });
    pays.pay_prev = { id: "pay_prev", subscription: "sub_old", customer: "cus_1", externalReference: s.organizationId, status: "RECEIVED", value: 497, dueDate: "2026-11-05" };
    await deliver("PAYMENT_RECEIVED", "pay_prev");
    expect((await orgOf(s.organizationId))?.billing?.status).toBe("past_due");
    expect(await subOf(s.organizationId)).toMatchObject({ paymentStatus: "overdue", graceUntil: NOW + 5 * DAY, currentPeriodEnd: NEXT_END });
    expect(await notices(s.organizationId, "plan_payment_received")).toHaveLength(0);
    const evs = await t.run((ctx) => ctx.db.query("billingWebhookEvents").collect());
    expect(evs.at(-1)).toMatchObject({ status: "processed", error: "pagamento de ciclo anterior" });
  });

  test("past_due com o RECEIVED de fatura já paga (do CONFIRMED anterior): continua past_due", async () => {
    const s = await seed({ plan: "profissional" });
    pays.pay_card = { id: "pay_card", subscription: "sub_old", customer: "cus_1", externalReference: s.organizationId, status: "CONFIRMED", value: 497, dueDate: "2026-12-05" };
    await deliver("PAYMENT_CONFIRMED", "pay_card");
    // Ciclo seguinte recusado: OVERDUE leva a past_due.
    pays.pay_next = { id: "pay_next", subscription: "sub_old", customer: "cus_1", externalReference: s.organizationId, status: "OVERDUE", value: 497, dueDate: "2027-01-05" };
    vi.setSystemTime(NOW + 32 * DAY);
    await deliver("PAYMENT_OVERDUE", "pay_next");
    expect((await orgOf(s.organizationId))?.billing?.status).toBe("past_due");
    pays.pay_card.status = "RECEIVED";
    await deliver("PAYMENT_RECEIVED", "pay_card");
    expect((await orgOf(s.organizationId))?.billing?.status).toBe("past_due");
    expect((await subOf(s.organizationId))?.paymentStatus).toBe("overdue");
  });

  test("anual: RECEIVED tardio do ano anterior não recua o fim", async () => {
    const YEAR_END = Date.UTC(2027, 11, 5);
    const s = await seed({ plan: "profissional", cycle: "yearly", periodEnd: YEAR_END });
    pays.pay_prev = { id: "pay_prev", subscription: "sub_old", customer: "cus_1", externalReference: s.organizationId, status: "RECEIVED", value: 4970, dueDate: "2025-12-05" };
    await deliver("PAYMENT_RECEIVED", "pay_prev");
    expect((await subOf(s.organizationId))?.currentPeriodEnd).toBe(YEAR_END);
  });

  test("org quiet: pagamento que avança o ciclo não avisa; o tardio não recua", async () => {
    const s = await seed({ plan: "profissional", quiet: true });
    // Avança (venc. 05/12 -> fim 05/01): sem `quiet` aqui sairia o recibo.
    pays.pay_ren = { id: "pay_ren", subscription: "sub_old", customer: "cus_1", externalReference: s.organizationId, status: "RECEIVED", value: 497, dueDate: "2026-12-05" };
    await deliver("PAYMENT_RECEIVED", "pay_ren");
    expect((await subOf(s.organizationId))?.currentPeriodEnd).toBe(NEXT_END);
    pays.pay_prev = { id: "pay_prev", subscription: "sub_old", customer: "cus_1", externalReference: s.organizationId, status: "RECEIVED", value: 497, dueDate: "2026-11-05" };
    await deliver("PAYMENT_RECEIVED", "pay_prev");
    expect((await subOf(s.organizationId))?.currentPeriodEnd).toBe(NEXT_END);
    expect(await notices(s.organizationId, "plan_payment_received")).toHaveLength(0);
  });

  test("Pix: PAYMENT_UPDATED (RECEIVED) antes do PAYMENT_RECEIVED numa org active ainda renova", async () => {
    const s = await seed({ plan: "profissional" });
    pays.pay_ren = { id: "pay_ren", subscription: "sub_old", customer: "cus_1", externalReference: s.organizationId, status: "RECEIVED", value: 497, dueDate: "2026-12-05" };
    await deliver("PAYMENT_UPDATED", "pay_ren"); // espelha a fatura como paga antes
    expect((await invoices(s.organizationId)).find((i) => i.providerPaymentId === "pay_ren")?.status).toBe("paid");
    await deliver("PAYMENT_RECEIVED", "pay_ren");
    expect(await subOf(s.organizationId)).toMatchObject({ currentPeriodStart: NOW, currentPeriodEnd: NEXT_END, paymentStatus: "ok" });
    expect(await notices(s.organizationId, "plan_payment_received")).toHaveLength(1);
  });

  test("OVERDUE real, depois PAYMENT_UPDATED + PAYMENT_RECEIVED: volta a active", async () => {
    const s = await seed({ plan: "profissional" });
    pays.pay_ren = { id: "pay_ren", subscription: "sub_old", customer: "cus_1", externalReference: s.organizationId, status: "OVERDUE", value: 497, dueDate: "2026-12-05" };
    vi.setSystemTime(PERIOD_END + 2 * DAY);
    await deliver("PAYMENT_OVERDUE", "pay_ren");
    expect((await orgOf(s.organizationId))?.billing?.status).toBe("past_due");
    pays.pay_ren.status = "RECEIVED";
    await deliver("PAYMENT_UPDATED", "pay_ren");
    await deliver("PAYMENT_RECEIVED", "pay_ren");
    expect((await orgOf(s.organizationId))?.billing?.status).toBe("active");
    const sub = await subOf(s.organizationId);
    expect(sub).toMatchObject({ paymentStatus: "ok", currentPeriodEnd: NEXT_END });
    expect(sub?.graceUntil).toBeUndefined();
    expect(await notices(s.organizationId, "plan_payment_received")).toHaveLength(1);
  });

  test("fim gravado adiantado: pagar a fatura vencida tira de past_due e mantém o fim", async () => {
    const s = await seed({ plan: "profissional", periodEnd: NEXT_END });
    pays.pay_ren = { id: "pay_ren", subscription: "sub_old", customer: "cus_1", externalReference: s.organizationId, status: "OVERDUE", value: 497, dueDate: "2026-12-05" };
    vi.setSystemTime(PERIOD_END + 2 * DAY);
    await deliver("PAYMENT_OVERDUE", "pay_ren");
    expect((await orgOf(s.organizationId))?.billing?.status).toBe("past_due");
    pays.pay_ren.status = "CONFIRMED";
    await deliver("PAYMENT_CONFIRMED", "pay_ren");
    expect((await orgOf(s.organizationId))?.billing?.status).toBe("active");
    const sub = await subOf(s.organizationId);
    expect(sub).toMatchObject({ paymentStatus: "ok", currentPeriodEnd: NEXT_END });
    expect(sub?.graceUntil).toBeUndefined();
  });

  test("dois PAYMENT_CONFIRMED do mesmo pagamento: 1 recibo e o início não muda", async () => {
    const s = await seed({ plan: "profissional" });
    pays.pay_card = { id: "pay_card", subscription: "sub_old", customer: "cus_1", externalReference: s.organizationId, status: "CONFIRMED", value: 497, dueDate: "2026-12-05" };
    await deliver("PAYMENT_CONFIRMED", "pay_card");
    vi.setSystemTime(NOW + DAY);
    await deliver("PAYMENT_CONFIRMED", "pay_card");
    expect(await subOf(s.organizationId)).toMatchObject({ currentPeriodStart: NOW, currentPeriodEnd: NEXT_END });
    expect(await notices(s.organizationId, "plan_payment_received")).toHaveLength(1);
    const evs = await t.run((ctx) => ctx.db.query("billingWebhookEvents").collect());
    expect(evs.at(-1)).toMatchObject({ status: "processed", error: "pagamento já registrado como pago" });
    expect(await webhookAudits(s.organizationId, "pagamento de ciclo anterior")).toHaveLength(0);
  });

  test("downgrade anual -> mensal: fatura mensal paga antes do cron fecha o ciclo em 1 mês", async () => {
    const s = await seed({ plan: "profissional", cycle: "yearly", paidDue: Date.UTC(2025, 11, 5) });
    const res = await act.changePlan(s, "profissional", "monthly");
    expect(res).toMatchObject({ kind: "downgrade", effectiveAt: PERIOD_END });
    // 1ª fatura mensal (venc. 05/12) paga adiantada, antes do tick que aplica a troca.
    pays.pay_m1 = { id: "pay_m1", subscription: "sub_old", customer: "cus_1", externalReference: s.organizationId, status: "RECEIVED", value: 497, dueDate: "2026-12-05" };
    await deliver("PAYMENT_RECEIVED", "pay_m1");
    expect(await subOf(s.organizationId)).toMatchObject({ billingCycle: "yearly", currentPeriodEnd: NEXT_END });
    vi.setSystemTime(PERIOD_END + 12 * 3_600_000);
    await tick();
    expect(await subOf(s.organizationId)).toMatchObject({ billingCycle: "monthly", currentPeriodEnd: NEXT_END });
    // A 2ª mensal anda o ciclo normalmente.
    pays.pay_m2 = { id: "pay_m2", subscription: "sub_old", customer: "cus_1", externalReference: s.organizationId, status: "RECEIVED", value: 497, dueDate: "2027-01-05" };
    await deliver("PAYMENT_RECEIVED", "pay_m2");
    expect((await subOf(s.organizationId))?.currentPeriodEnd).toBe(Date.UTC(2027, 1, 5));
  });

  test("fatura já paga por outro caminho com org ainda em teste: o RECEIVED ativa", async () => {
    const s = await seed({ status: "trial", paidDaysAgo: null, billingExtra: { trialEndsAt: NOW - DAY } });
    pays.pay_card = { id: "pay_card", subscription: "sub_old", customer: "cus_1", externalReference: s.organizationId, status: "RECEIVED", value: 497, dueDate: "2026-12-05" };
    await deliver("PAYMENT_UPDATED", "pay_card"); // espelha a fatura como paga, sem ativar
    expect((await orgOf(s.organizationId))?.billing?.status).toBe("trial");
    await deliver("PAYMENT_RECEIVED", "pay_card");
    expect((await orgOf(s.organizationId))?.billing?.status).toBe("active");
    expect(await notices(s.organizationId, "plan_payment_received")).toHaveLength(1);
  });

  test("org legacy sem assinatura vinculada: o RECEIVED não escreve nada", async () => {
    const s = await seed({ status: "legacy", noSubscription: true });
    pays.pay_vip = { id: "pay_vip", subscription: "sub_x", customer: "cus_1", externalReference: s.organizationId, status: "RECEIVED", value: 497, dueDate: "2026-12-05" };
    await deliver("PAYMENT_RECEIVED", "pay_vip");
    expect(await subOf(s.organizationId)).toBeNull();
    expect((await orgOf(s.organizationId))?.billing).toMatchObject({ status: "legacy", updatedAt: 1 });
    expect(await invoices(s.organizationId)).toHaveLength(0);
    expect(await notices(s.organizationId, "plan_payment_received")).toHaveLength(0);
  });
});

describe("revisão do upgrade justo (B1, B2, M1, M2, baixos)", () => {
  beforeEach(() => vi.stubEnv("BILLING_CARD_CHECKOUT", "on"));

  test("B1: estorno de ajuste falha -> nada é estornado nem cancelado, audit high, relatório marca; 2ª tentativa conclui", async () => {
    const s = await seed({ plan: "essencial", paidDaysAgo: 1 });
    await asCard(s);
    await act.changePlan(s, "profissional");
    const adj = (await adjustmentInvoices(s.organizationId))[0];
    wait();
    failOn = (c) => (c.method === "POST" && c.path === `/payments/${adj.providerPaymentId}/refund` ? 500 : null);
    await expect(act.refund(s)).rejects.toThrow(/Não foi possível estornar agora/);
    expect(callsTo("POST", "/payments/pay_first/refund")).toHaveLength(0);
    expect((await orgOf(s.organizationId))?.billing?.status).toBe("active");
    expect(callsTo("DELETE", "/subscriptions/sub_old")).toHaveLength(0);
    expect((await subOf(s.organizationId))?.adjustmentRefundIssue?.paymentIds).toEqual([adj.providerPaymentId]);
    expect((await auditsOfOrg(s.organizationId)).some((a) => a.severity === "high" && /Reembolso NÃO concluído/.test(reasonOfAudit(a)))).toBe(true);
    const report = await t.query(internal.opsBilling.internalBillingReport, { now: Date.now() });
    expect(report.rows.find((r) => r.organizationId === s.organizationId)?.adjustmentRefundIssue).toBe(true);
    failOn = null;
    wait();
    await act.refund(s);
    expect(callsTo("POST", "/payments/pay_first/refund")).toHaveLength(1);
    expect((await orgOf(s.organizationId))?.billing?.status).toBe("canceled");
    expect((await subOf(s.organizationId))?.adjustmentRefundIssue).toBeUndefined();
  });

  test("B2: upg_orphan entra no relatório e gera audit high na org do ref", async () => {
    const s = await seed({ plan: "profissional" });
    pays.pay_orphan2 = {
      id: "pay_orphan2", subscription: null, customer: "cus_1", externalReference: `upg:${s.organizationId}:abcdef0123456789abcdef02`,
      status: "CONFIRMED", value: 50, dueDate: "2026-11-10", paymentDate: "2026-11-10",
    };
    await deliver("PAYMENT_CONFIRMED", "pay_orphan2");
    const report = await t.query(internal.opsBilling.internalBillingReport, { now: Date.now() });
    expect(report.upgOrphans).toHaveLength(1);
    expect(report.upgOrphans[0]).toMatchObject({ organizationId: s.organizationId, event: "PAYMENT_CONFIRMED" });
    expect(report.cardOrphans).toHaveLength(0);
    expect((await webhookAuditsHigh(s.organizationId)).some((a) => /paga sem pedido/.test(a.description ?? ""))).toBe(true);
    expect((await orgOf(s.organizationId))?.billing?.plan).toBe("profissional");
  });

  test("M1: abaixo de R$ 5 com PUT perdido (5xx): fica processing e a conciliação refaz o PUT e conclui", async () => {
    const s = await seed({ plan: "profissional", paidDue: Date.UTC(2026, 9, 11), periodEnd: Date.UTC(2026, 10, 11) });
    let puts = 0;
    failOn = (c) => (c.method === "PUT" && ++puts === 1 ? 502 : null);
    const res = await act.changePlan(s, "profissional", "monthly", s.admin, { extraChannels: 1 });
    expect(res).toMatchObject({ status: "processing", chargedCents: 0 });
    expect((await subOf(s.organizationId))?.pendingAdjustment?.amountCents).toBe(0);
    await drain();
    expect((await orgOf(s.organizationId))?.billing?.extraChannels).toBe(1);
    expect((await subOf(s.organizationId))?.pendingAdjustment).toBeUndefined();
    expect(callsTo("POST", "/payments")).toHaveLength(0);
    expect(callsTo("PUT", "/subscriptions/sub_old").length).toBeGreaterThanOrEqual(2);
  });

  test("M2: cancelar com a fatura do ajuste aberta apaga a fatura, encerra o pedido e cancela", async () => {
    const s = await seed({ plan: "profissional" });
    await act.changePlan(s, "escala");
    const pending = (await subOf(s.organizationId))!.pendingAdjustment!;
    wait();
    const res = await act.cancel(s);
    expect(res.cancelAt).toBe(PERIOD_END);
    expect(callsTo("DELETE", `/payments/${pending.paymentId}`)).toHaveLength(1);
    expect((await subOf(s.organizationId))?.pendingAdjustment).toBeUndefined();
    expect((await adjustmentInvoices(s.organizationId))[0].status).toBe("canceled");
    expect((await orgOf(s.organizationId))?.billing?.plan).toBe("profissional");
  });

  test("M2: reembolso com a fatura do ajuste aberta apaga a fatura e reembolsa; recusado (fora do prazo) não apaga", async () => {
    const late = await seed({ plan: "profissional", paidDaysAgo: 10 });
    await act.changePlan(late, "escala");
    wait();
    await expect(act.refund(late)).rejects.toThrow(/O reembolso automático/);
    expect(callsTo("DELETE", "/payments/")).toHaveLength(0);
    expect((await subOf(late.organizationId))?.pendingAdjustment).toBeDefined();

    const s = await seed({ plan: "profissional", paidDaysAgo: 1 });
    await act.changePlan(s, "escala");
    const pending = (await subOf(s.organizationId))!.pendingAdjustment!;
    wait();
    await act.refund(s);
    expect(callsTo("DELETE", `/payments/${pending.paymentId}`)).toHaveLength(1);
    expect((await orgOf(s.organizationId))?.billing?.status).toBe("canceled");
  });

  test("M2: cobrança de CARTÃO do ajuste em andamento segue bloqueando cancelar e reembolsar", async () => {
    const s = await seed({ plan: "profissional", paidDaysAgo: 1 });
    await asCard(s);
    loseNextPaymentResponse = true;
    await act.changePlan(s, "escala");
    wait();
    await expect(act.cancel(s)).rejects.toThrow(/ajuste de plano sendo processado/);
    wait();
    await expect(act.refund(s)).rejects.toThrow(/ajuste de plano sendo processado/);
    expect(callsTo("DELETE", "/subscriptions")).toHaveLength(0);
  });

  test("baixo: a base mudou entre a leitura e o pedido (chargeCents diferente) -> recusa sem cobrar", async () => {
    const s = await seed({ plan: "profissional" });
    await expect(
      as(s.admin.userId).mutation(internal.billingAdjust.internalSaveAdjustment, {
        organizationId: s.organizationId,
        fromChargeCents: 1,
        pending: {
          ref: `upg:${s.organizationId}:abcdef0123456789abcdef03`, method: "invoice", plan: "escala", cycle: "monthly", groupsAddon: false,
          extraChannels: 0, monthlyCents: 99700, chargeCents: 99700, amountCents: 41667, daysLeft: 25, cycleDays: 30, createdAt: NOW,
        },
      })
    ).rejects.toThrow(/O valor da sua assinatura mudou/);
    expect((await subOf(s.organizationId))?.pendingAdjustment).toBeUndefined();
  });

  test("baixo: 0 dias restantes (ciclo vencido sem renovação) recusa com CHANGE_NO_PERIOD_END, igual na prévia", async () => {
    const s = await seed({ plan: "profissional", paidDue: Date.UTC(2026, 9, 10), periodEnd: Date.UTC(2026, 10, 10) });
    const p = await as(s.admin.userId).query(api.billing.previewCheckout, { organizationId: s.organizationId, plan: "escala", cycle: "monthly", mode: "change", now: NOW });
    expect(p.refusal).toMatch(/fim do seu ciclo/);
    await expect(act.changePlan(s, "escala")).rejects.toThrow(/fim do seu ciclo/);
    expect(calls).toHaveLength(0);
  });

  test("baixo: sem currentPeriodEnd gravado, prévia e ação usam o mesmo fim (última fatura paga + 1 ciclo)", async () => {
    const s = await seed({ plan: "profissional", periodEnd: null });
    const p = await as(s.admin.userId).query(api.billing.previewCheckout, { organizationId: s.organizationId, plan: "escala", cycle: "monthly", mode: "change", now: NOW });
    expect(p.quote).toMatchObject({ prorataBrl: 416.67, daysRemaining: 25, nextChargeAt: "2026-12-05" });
    const res = await act.changePlan(s, "escala");
    expect(res.chargedCents).toBe(Math.round((p.quote?.prorataBrl ?? 0) * 100));
  });

  test("baixo: cartão em análise de risco não é encerrado como recusa", async () => {
    const s = await seed({ plan: "profissional" });
    await asCard(s);
    loseNextPaymentResponse = true;
    await act.changePlan(s, "escala");
    const pending = (await subOf(s.organizationId))!.pendingAdjustment!;
    const payId = Object.keys(pays).find((k) => pays[k].externalReference === pending.ref)!;
    pays[payId].status = "AWAITING_RISK_ANALYSIS";
    vi.setSystemTime(NOW + 3 * 3_600_000);
    await t.action(internal.billingAdjust.internalReconcileAdjustment, { organizationId: s.organizationId, ref: pending.ref, step: 5 });
    expect(callsTo("DELETE", `/payments/${payId}`)).toHaveLength(0);
    expect((await subOf(s.organizationId))?.pendingAdjustment?.ref).toBe(pending.ref);
    pays[payId].status = "CONFIRMED";
    await t.action(internal.billingAdjust.internalReconcileAdjustment, { organizationId: s.organizationId, ref: pending.ref, step: 5 });
    expect((await orgOf(s.organizationId))?.billing?.plan).toBe("escala");
  });

  test("baixo: extraChannels ausente preserva canais extras acima do teto dados por op", async () => {
    const s = await seed({ plan: "profissional", billingExtra: { extraChannels: 6 } });
    const p = await as(s.admin.userId).query(api.billing.previewCheckout, { organizationId: s.organizationId, plan: "escala", cycle: "monthly", mode: "change", now: NOW });
    expect(p.extraChannels).toBe(6);
    expect(p.chargeBrl).toBe(997 + 6 * 79);
  });

  test("org não pagante (teste, sem assinatura, cancelada): modo change sem cotação e changePlan recusa", async () => {
    const trial = await seed({ status: "trial", noSubscription: true });
    const withSub = await seed({ status: "trial" });
    const canceled = await seed({ plan: "profissional", billingExtra: { status: "canceled" } });
    for (const o of [trial, withSub, canceled]) {
      const p = await as(o.admin.userId).query(api.billing.previewCheckout, { organizationId: o.organizationId, plan: "escala", cycle: "monthly", mode: "change", now: NOW });
      expect(p.refusal).toMatch(/assinatura ativa/);
      expect(p.quote).toBeUndefined();
      await expect(act.changePlan(o, "escala")).rejects.toThrow(/assinatura ativa/);
    }
    expect(callsTo("POST", "/payments")).toHaveLength(0);
  });
});
