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
    // Espelho sem chargeCents e sem fim de ciclo: os achados só locais saem mesmo sem ler o Asaas.
    const brokenLocal = await seed({ name: "Org Falha Local", billing: active, sub: { providerSubscriptionId: "sub_503", paymentStatus: "ok" } });
    stubAsaas({
      sub_500: { subscriptionStatus: 500 },
      sub_503: { subscriptionStatus: 503 },
      sub_ok: { payments: [{ id: "p", status: "PENDING", dueDate: "2027-02-06", value: 497 }] },
      sub_list: { paymentsStatus: 404 },
    });
    const res = await t.action(internal.opsBilling.internalAsaasAuditSubscriptions, {});
    const row = (id: Id<"organizations">) => res.rows.find((r) => r.organizationId === id)!;
    expect(row(broken)).toMatchObject({ result: "unknown", reason: "api_error", httpStatus: 500, findings: [] });
    expect(row(brokenLocal)).toMatchObject({ result: "unknown", reason: "api_error", httpStatus: 503 });
    expect(row(brokenLocal).findings.map((f) => f.code)).toEqual(["charge_cents_missing", "period_end_missing"]);
    expect(row(gone)).toMatchObject({ result: "divergent", reason: null });
    expect(row(gone).findings).toEqual([{ code: "subscription_missing", local: "active", remote: "not_found", dueDay: null }]);
    expect(row(fine)).toMatchObject({ result: "ok", findings: [] });
    // 404 na lista de cobranças (assinatura existe) não é "sumiu": é desconhecido.
    expect(row(listFails)).toMatchObject({ result: "unknown", reason: "api_error", httpStatus: 404 });
    expect(res).toMatchObject({ scanned: 5, divergent: 1, unknown: 3 });
    assertMatchesReturns(res, opsBilling.internalAsaasAuditSubscriptions);
  });

  test("orçamento de relógio: passou de ~8 min, as orgs restantes da página saem unknown (time_budget) e o cursor é o da página", async () => {
    for (let i = 0; i < 3; i++) await seed({ name: `Org Lenta ${i}`, billing: active, sub: { ...prodSub, providerSubscriptionId: `sub_slow${i}` } });
    stubAsaas({ sub_slow0: {}, sub_slow1: {}, sub_slow2: {} });
    const realFetch = globalThis.fetch;
    let first = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: { method?: string }) => {
        // A 1ª org leva 9 minutos (relógio falso).
        if (first) {
          first = false;
          vi.setSystemTime(Date.now() + 9 * 60 * 1000);
        }
        return await realFetch(url, init as never);
      })
    );
    const res = await t.action(internal.opsBilling.internalAsaasAuditSubscriptions, { pageSize: 3 });
    expect(res.rows.map((r) => r.reason)).toEqual([null, "time_budget", "time_budget"]);
    expect(res.rows.slice(1).every((r) => r.result === "unknown" && r.httpStatus === null)).toBe(true);
    expect(res).toMatchObject({ scanned: 3, unknown: 2, apiCalls: 2 });
    // O cursor devolvido é o da página (a próxima rodada segue dela; as `time_budget` se refazem por organizationId).
    expect(res.continueCursor).not.toBe("");
    assertMatchesReturns(res, opsBilling.internalAsaasAuditSubscriptions);
  });

  test("repreço do fim da trava em vigor: valor de tabela aceito e context.repriced só enquanto chargeCents não acompanhou", async () => {
    const until = Date.UTC(2026, 10, 1);
    const lockBilling = { ...active, priceLock: { kind: "founder", monthlyBrl: 297, until } };
    const repriced = await seed({
      name: "Org Reprecificada",
      billing: lockBilling,
      sub: { ...prodSub, chargeCents: 29700, priceLockedUntil: until, providerSubscriptionId: "sub_rp" },
    });
    const caughtUp = await seed({
      name: "Org Acompanhou",
      billing: lockBilling,
      sub: { ...prodSub, chargeCents: 49700, priceLockedUntil: until, providerSubscriptionId: "sub_cu" },
    });
    // Profissional mensal de tabela (o mesmo cálculo do repreço).
    const tableBrl = 497;
    stubAsaas({
      sub_rp: { subscription: { value: tableBrl }, payments: [{ id: "p1", status: "PENDING", dueDate: "2027-02-06", value: 297 }] },
      sub_cu: { subscription: { value: tableBrl }, payments: [{ id: "p2", status: "PENDING", dueDate: "2027-02-06", value: tableBrl }] },
    });
    const res = await t.action(internal.opsBilling.internalAsaasAuditSubscriptions, {});
    const row = (id: Id<"organizations">) => res.rows.find((r) => r.organizationId === id)!;
    expect(row(repriced)).toMatchObject({ result: "ok", findings: [], context: { repriced: true } });
    expect(row(caughtUp)).toMatchObject({ result: "ok", findings: [], context: { repriced: false } });
  });

  test("subscription_unlinked: org pagante com provedor Asaas, sem cancelAt e sem assinatura vinculada; VIP e demais fora", async () => {
    const unlinked = await seed({ name: "Org Solta 11 91234-5678", billing: active, sub: { ...prodSub } });
    const pastDue = await seed({ name: "Org Solta Atrasada", billing: { ...active, status: "past_due" }, sub: { ...prodSub } });
    await seed({ name: "Org Cancelando", billing: active, sub: { ...prodSub, cancelAt: FEB06 } });
    await seed({ name: "Org Manual", billing: active, sub: { ...prodSub, billingProvider: "manual" } });
    await seed({ name: "Org Teste Solta", billing: { plan: "profissional", status: "trial", trialEndsAt: T0 + DAY }, sub: {} });
    await seed({ name: "Org Legacy Solta", billing: { status: "legacy" }, sub: { ...prodSub } });
    await seed({ name: "Org Quieta Solta", billing: { ...active, quiet: true }, sub: { ...prodSub } });
    await seed({ name: "Org Vinculada", billing: active, sub: { ...prodSub, providerSubscriptionId: "sub_v" } });
    stubAsaas({ sub_v: { payments: [{ id: "p", status: "PENDING", dueDate: "2027-02-06", value: 497 }] } });

    const res = await t.action(internal.opsBilling.internalAsaasAuditSubscriptions, { pageSize: 1 });
    expect(res.unlinked.map((u) => u.organizationId).sort()).toEqual([unlinked, pastDue].sort());
    expect(res.unlinked.every((u) => u.code === "subscription_unlinked")).toBe(true);
    expect(res.unlinked.find((u) => u.organizationId === unlinked)!.name).not.toContain("91234");
    expect(res.unlinkedTruncated).toBe(false);
    assertMatchesReturns(res, opsBilling.internalAsaasAuditSubscriptions);
    // Só na 1ª página.
    if (!res.isDone) {
      const next = await t.action(internal.opsBilling.internalAsaasAuditSubscriptions, { pageSize: 1, cursor: res.continueCursor });
      expect(next.unlinked).toEqual([]);
    }
    // Por organizationId também aponta (sem chamar o Asaas).
    const one = await t.action(internal.opsBilling.internalAsaasAuditSubscriptions, { organizationId: unlinked });
    expect(one).toMatchObject({ scanned: 0, apiCalls: 0, rows: [] });
    expect(one.unlinked).toEqual([{ organizationId: unlinked, name: expect.any(String), status: "active", code: "subscription_unlinked" }]);
  });

  test("pendingUpgrade vai ao contexto e a data da antiga não é comparada", async () => {
    const org = await seed({
      name: "Org Upgrade",
      billing: active,
      sub: {
        ...prodSub,
        providerSubscriptionId: "sub_old",
        pendingUpgrade: { subscriptionId: "sub_new", plan: "escala", cycle: "monthly", groupsAddon: false, monthlyCents: 99700, chargeCents: 99700, at: T0 },
      },
    });
    stubAsaas({ sub_old: { payments: [{ id: "p", status: "PENDING", dueDate: "2027-02-13", value: 497 }] } });
    const res = await t.action(internal.opsBilling.internalAsaasAuditSubscriptions, { organizationId: org });
    expect(res.rows[0]).toMatchObject({ result: "ok", findings: [], context: { pendingUpgrade: true } });
    expect(JSON.stringify(res)).not.toContain("sub_");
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

  test("teto por execução: 25 orgs = 20 na 1ª página (isDone false) e 5 na 2ª pelo cursor; sem chave = erro claro", async () => {
    const remotes: Record<string, Remote> = {};
    for (let i = 0; i < 25; i++) {
      await seed({ name: `Org ${i}`, billing: active, sub: { ...prodSub, providerSubscriptionId: `sub_${i}` } });
      remotes[`sub_${i}`] = {};
    }
    await expect(t.action(internal.opsBilling.internalAsaasAuditSubscriptions, {})).rejects.toThrow(/Asaas não configurada/);
    stubAsaas(remotes);
    // pageSize enorme é cortado no teto (20 orgs × até 4 chamadas = 80).
    const first = await t.action(internal.opsBilling.internalAsaasAuditSubscriptions, { pageSize: 10_000 });
    expect(first).toMatchObject({ scanned: 20, isDone: false });
    expect(first.apiCalls).toBeLessThanOrEqual(80);
    const second = await t.action(internal.opsBilling.internalAsaasAuditSubscriptions, { cursor: first.continueCursor });
    expect(second).toMatchObject({ scanned: 5, isDone: true });
    const seen = new Set([...first.rows, ...second.rows].map((r) => r.organizationId));
    expect(seen.size).toBe(25);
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
