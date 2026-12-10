/// <reference types="vite/client" />
/**
 * P2.2: `opsBilling.internalAsaasAuditSubscriptions` (auditoria local × Asaas, só leitura) e
 * P2.3: `internalBillingReport.unpaidSubscriptionAfterTrial`/`unpaidSubscriptionInTrial` (só lista).
 * Prova: zero escrita (snapshot das tabelas + fetch que falha em qualquer método diferente de GET), caso
 * real de PROD de 10/12 apontado, falha de API vira `unknown` sem abortar, VIP (legacy/quiet) fora de tudo,
 * saída sem PII e retorno batendo com o validator.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import schema from "./schema";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { assertMatchesReturns } from "./lib/assertMatchesValidator.test-helper";
import * as opsBilling from "./opsBilling";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const DAY = 86_400_000;
/** 10/12/2026 (o dia em que o caso real foi visto em PROD). */
const T0 = Date.UTC(2026, 11, 10, 15);
const FEB06 = Date.UTC(2027, 1, 6);

let t: TestConvex<typeof schema>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  t = convexTest(schema, modules);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

type Remote = { subscription?: Record<string, unknown>; subscriptionStatus?: number; payments?: unknown[]; paymentsStatus?: number };

/** Asaas falso: só GET. Qualquer outro método falha o teste (a op nunca escreve no Asaas). */
function stubAsaas(remotes: Record<string, Remote>) {
  const calls: Array<{ method: string; url: string }> = [];
  vi.stubEnv("ASAAS_API_KEY", "fake-asaas-key-for-tests");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: { method?: string }) => {
      const method = init?.method ?? "GET";
      const u = String(url);
      calls.push({ method, url: u });
      if (method !== "GET") throw new Error(`escrita proibida no Asaas: ${method} ${u}`);
      const pay = /\/subscriptions\/([^/?]+)\/payments/.exec(u);
      if (pay) {
        const r = remotes[decodeURIComponent(pay[1]!)];
        if (r?.paymentsStatus) return json({}, r.paymentsStatus);
        return json({ data: r?.payments ?? [], hasMore: false });
      }
      const sub = /\/subscriptions\/([^/?]+)$/.exec(u);
      if (sub) {
        const id = decodeURIComponent(sub[1]!);
        const r = remotes[id];
        if (!r || r.subscriptionStatus) return json({}, r?.subscriptionStatus ?? 404);
        return json({
          id,
          customer: "cus_segredo",
          creditCard: { creditCardToken: "tok-fake-segredo", creditCardNumber: "4242", creditCardBrand: "VISA" },
          status: "ACTIVE",
          value: 497,
          cycle: "MONTHLY",
          billingType: "UNDEFINED",
          nextDueDate: "2027-03-06",
          ...r.subscription,
        });
      }
      return json({}, 404);
    })
  );
  return calls;
}

type SeedInput = { name: string; billing?: Record<string, unknown>; sub?: Record<string, unknown>; invoices?: Array<Record<string, unknown>> };

async function seed(input: SeedInput): Promise<Id<"organizations">> {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: input.name,
      slug: input.name.toLowerCase().replace(/\s+/g, "-"),
      settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
      ...(input.billing ? { billing: { updatedAt: now, ...input.billing } } : {}),
      createdAt: now,
      updatedAt: now,
    } as never);
    if (input.sub) {
      await ctx.db.insert("orgSubscriptions", {
        organizationId,
        billingProvider: "asaas",
        billingEmail: "financeiro@cliente-exemplo.com.br",
        billingDocument: "11122233344",
        providerCustomerId: "cus_segredo",
        createdAt: now,
        updatedAt: now,
        ...input.sub,
      } as never);
    }
    for (const inv of input.invoices ?? []) {
      await ctx.db.insert("billingInvoices", {
        organizationId,
        source: "asaas",
        kind: "subscription",
        description: "Plano",
        amountCents: 49700,
        createdBy: "system",
        createdAt: now,
        updatedAt: now,
        ...inv,
      } as never);
    }
    return organizationId;
  });
}

/** Tudo que a auditoria nunca pode escrever (inclusive agendar). */
async function snapshot() {
  return await t.run(async (ctx) => ({
    orgs: await ctx.db.query("organizations").collect(),
    subs: await ctx.db.query("orgSubscriptions").collect(),
    invoices: await ctx.db.query("billingInvoices").collect(),
    audits: await ctx.db.query("auditLogs").collect(),
    events: await ctx.db.query("billingWebhookEvents").collect(),
    scheduled: await ctx.db.system.query("_scheduled_functions").collect(),
  }));
}

const active = { plan: "profissional", status: "active" };
/** Espelho do caso real de PROD (10/12): ativa por fatura, 49700, ciclo até 06/02/2027. */
const prodSub = { chargeCents: 49700, billingCycle: "monthly", currentPeriodEnd: FEB06, paymentStatus: "ok" };

describe("internalAsaasAuditSubscriptions", () => {
  test("caso real de PROD: aponta valor e vencimento da próxima cobrança; zero escrita; só GET; sem PII", async () => {
    const org = await seed({ name: "Loja 11 98765-4321", billing: active, sub: { ...prodSub, providerSubscriptionId: "sub_prod" } });
    const calls = stubAsaas({
      sub_prod: {
        payments: [
          { id: "pay_1", status: "RECEIVED", dueDate: "2027-01-06", paymentDate: "2026-12-07", value: 497, invoiceUrl: "https://x/i/1" },
          { id: "pay_2", status: "PENDING", dueDate: "2027-01-07", value: 734, invoiceUrl: "https://x/i/2" },
        ],
      },
    });
    const before = await snapshot();
    const res = await t.action(internal.opsBilling.internalAsaasAuditSubscriptions, {});
    expect(await snapshot()).toEqual(before);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((c) => c.method === "GET")).toBe(true);

    expect(res).toMatchObject({ scanned: 1, skipped: 0, divergent: 1, unknown: 0, isDone: true });
    const row = res.rows[0]!;
    expect(row).toMatchObject({ organizationId: org, status: "active", result: "divergent", httpStatus: null });
    expect(row.findings).toContainEqual({ code: "open_charge_value_mismatch", local: 49700, remote: 73400, dueDay: "2027-01-07" });
    expect(row.findings).toContainEqual({ code: "next_due_mismatch", local: "2027-02-06", remote: "2027-01-07", dueDay: null });
    expect(row.name).not.toContain("98765");
    const text = JSON.stringify(res);
    expect(text).not.toMatch(/sub_|pay_|cus_|tok-|@|11122233344|https?:|4242/);
    assertMatchesReturns(res, opsBilling.internalAsaasAuditSubscriptions);
  });

  test("falha da API numa org = linha unknown com o status HTTP; 404 = subscription_missing; a rodada segue", async () => {
    const broken = await seed({ name: "Org Falha", billing: active, sub: { ...prodSub, providerSubscriptionId: "sub_500" } });
    const gone = await seed({ name: "Org Sumiu", billing: active, sub: { ...prodSub, providerSubscriptionId: "sub_gone" } });
    const fine = await seed({ name: "Org Ok", billing: active, sub: { ...prodSub, providerSubscriptionId: "sub_ok" } });
    const listFails = await seed({ name: "Org Lista", billing: active, sub: { ...prodSub, providerSubscriptionId: "sub_list" } });
    stubAsaas({
      sub_500: { subscriptionStatus: 500 },
      sub_ok: { payments: [{ id: "p", status: "PENDING", dueDate: "2027-02-06", value: 497 }] },
      sub_list: { paymentsStatus: 404 },
    });
    const res = await t.action(internal.opsBilling.internalAsaasAuditSubscriptions, {});
    const row = (id: Id<"organizations">) => res.rows.find((r) => r.organizationId === id)!;
    expect(row(broken)).toMatchObject({ result: "unknown", httpStatus: 500, findings: [] });
    expect(row(gone)).toMatchObject({ result: "divergent" });
    expect(row(gone).findings).toEqual([{ code: "subscription_missing", local: "active", remote: "not_found", dueDay: null }]);
    expect(row(fine)).toMatchObject({ result: "ok", findings: [] });
    // 404 na lista de cobranças (assinatura existe) não é "sumiu": é desconhecido.
    expect(row(listFails)).toMatchObject({ result: "unknown", httpStatus: 404 });
    expect(res).toMatchObject({ scanned: 4, divergent: 1, unknown: 2 });
    assertMatchesReturns(res, opsBilling.internalAsaasAuditSubscriptions);
  });

  test("VIP (legacy e quiet) e org sem billing ficam fora: nenhuma chamada ao Asaas, nenhuma linha", async () => {
    await seed({ name: "Org Legacy", billing: { status: "legacy" }, sub: { ...prodSub, providerSubscriptionId: "sub_legacy" } });
    await seed({ name: "Org Quieta", billing: { ...active, quiet: true }, sub: { ...prodSub, providerSubscriptionId: "sub_quiet" } });
    await seed({ name: "Org Sem Billing", sub: { ...prodSub, providerSubscriptionId: "sub_nobilling" } });
    const audited = await seed({ name: "Org Normal", billing: active, sub: { ...prodSub, providerSubscriptionId: "sub_normal" } });
    const calls = stubAsaas({ sub_normal: { payments: [{ id: "p", status: "PENDING", dueDate: "2027-02-06", value: 497 }] } });
    const res = await t.action(internal.opsBilling.internalAsaasAuditSubscriptions, {});
    expect(res.skipped).toBe(3);
    expect(res.rows.map((r) => r.organizationId)).toEqual([audited]);
    expect(calls.some((c) => /sub_(legacy|quiet|nobilling)/.test(c.url))).toBe(false);
    // Por organizationId também: VIP nunca é auditada.
    const vip = await seed({ name: "Org VIP", billing: { status: "legacy", quiet: true }, sub: { ...prodSub, providerSubscriptionId: "sub_vip" } });
    const one = await t.action(internal.opsBilling.internalAsaasAuditSubscriptions, { organizationId: vip });
    expect(one).toMatchObject({ scanned: 0, skipped: 1, rows: [] });
    expect(calls.some((c) => c.url.includes("sub_vip"))).toBe(false);
  });

  test("pagina por cursor com teto de chamadas por execução; sem chave = erro claro", async () => {
    for (let i = 0; i < 3; i++) {
      await seed({ name: `Org ${i}`, billing: active, sub: { ...prodSub, providerSubscriptionId: `sub_${i}` } });
    }
    await expect(t.action(internal.opsBilling.internalAsaasAuditSubscriptions, {})).rejects.toThrow(/Asaas não configurada/);
    stubAsaas({ sub_0: {}, sub_1: {}, sub_2: {} });
    const first = await t.action(internal.opsBilling.internalAsaasAuditSubscriptions, { pageSize: 2 });
    expect(first).toMatchObject({ scanned: 2, isDone: false });
    const second = await t.action(internal.opsBilling.internalAsaasAuditSubscriptions, { pageSize: 2, cursor: first.continueCursor });
    expect(second).toMatchObject({ scanned: 1, isDone: true });
    // pageSize enorme é cortado: no máximo 80 chamadas ao Asaas por execução.
    const big = await t.action(internal.opsBilling.internalAsaasAuditSubscriptions, { pageSize: 10_000 });
    expect(big.apiCalls).toBeLessThanOrEqual(80);
    expect(big.scanned).toBe(3);
  });
});

describe("internalBillingReport: teste com assinatura nunca paga (P2.3)", () => {
  test("marca teste vencido e teste em vigor com assinatura sem fatura paga; nunca legacy/quiet; retorno bate", async () => {
    const now = T0;
    const linked = (id: string) => ({ providerSubscriptionId: id, paymentStatus: "pending" });
    const readOnly = await seed({
      name: "Org Venceu",
      billing: { plan: "profissional", status: "read_only", trialEndsAt: now - 5 * DAY },
      sub: linked("sub_ro"),
      invoices: [{ dueDate: now - 20 * DAY, status: "canceled", providerSubscriptionId: "sub_ro" }],
    });
    const trialExpired = await seed({
      name: "Org Teste Vencido",
      billing: { plan: "profissional", status: "trial", trialEndsAt: now - DAY },
      sub: linked("sub_te"),
    });
    const trialValid = await seed({
      name: "Org Em Teste",
      billing: { plan: "profissional", status: "trial", trialEndsAt: now + 10 * DAY },
      sub: linked("sub_tv"),
      invoices: [{ dueDate: now - 2 * DAY, status: "canceled" }],
    });
    const paid = await seed({
      name: "Org Pagou",
      billing: { plan: "profissional", status: "read_only", trialEndsAt: now - 40 * DAY },
      sub: linked("sub_pd"),
      invoices: [{ dueDate: now - 35 * DAY, status: "paid" }],
    });
    const refunded = await seed({
      name: "Org Estornada",
      billing: { plan: "profissional", status: "trial", trialEndsAt: now - DAY },
      sub: linked("sub_rf"),
      invoices: [{ dueDate: now - 3 * DAY, status: "refunded" }],
    });
    const noSub = await seed({ name: "Org Sem Assinatura", billing: { plan: "profissional", status: "read_only", trialEndsAt: now - DAY } });
    const legacy = await seed({ name: "Org Legacy", billing: { status: "legacy", trialEndsAt: now - DAY }, sub: linked("sub_lg") });
    const quiet = await seed({
      name: "Org Quieta",
      billing: { plan: "profissional", status: "trial", quiet: true, trialEndsAt: now - DAY },
      sub: linked("sub_qt"),
    });
    const activeOrg = await seed({ name: "Org Ativa", billing: { ...active, trialEndsAt: now - 60 * DAY }, sub: linked("sub_ac") });

    const before = await snapshot();
    const res = await t.query(internal.opsBilling.internalBillingReport, { now });
    expect(await snapshot()).toEqual(before);
    const row = (id: Id<"organizations">) => res.rows.find((r) => r.organizationId === id)!;
    const flags = (id: Id<"organizations">) => ({
      after: row(id).unpaidSubscriptionAfterTrial,
      during: row(id).unpaidSubscriptionInTrial,
    });
    expect(flags(readOnly)).toEqual({ after: true, during: false });
    expect(flags(trialExpired)).toEqual({ after: true, during: false });
    expect(flags(trialValid)).toEqual({ after: false, during: true });
    expect(flags(paid)).toEqual({ after: false, during: false });
    expect(flags(refunded)).toEqual({ after: false, during: false });
    expect(flags(noSub)).toEqual({ after: false, during: false });
    expect(flags(legacy)).toEqual({ after: false, during: false });
    expect(flags(quiet)).toEqual({ after: false, during: false });
    expect(flags(activeOrg)).toEqual({ after: false, during: false });
    assertMatchesReturns(res, opsBilling.internalBillingReport);
    expect(JSON.stringify(res)).not.toMatch(/@|sub_/);
  });
});
