/// <reference types="vite/client" />
/**
 * `opsBilling.internalAsaasResyncSubscriptionMirror`: corrige SÓ `chargeCents`/`currentPeriodEnd` de UMA org a
 * partir da assinatura e das cobranças relidas no Asaas. Prova: caso real de 10/12 (dry run, real com 1 audit
 * high, idempotente), cada recusa sem escrever, só GET no Asaas, saída sem PII e retorno batendo com o validator.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import schema from "./schema";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { assertMatchesReturns } from "./lib/assertMatchesValidator.test-helper";
import { chargeNoticeDue } from "./billingCron";
import * as opsBilling from "./opsBilling";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const DAY = 86_400_000;
/** 10/12/2026 (o dia em que o caso real foi visto em PROD). */
const T0 = Date.UTC(2026, 11, 10, 15);
const FEB06 = Date.UTC(2027, 1, 6);
const JAN07 = Date.UTC(2027, 0, 7);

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

/** Asaas falso: só GET (qualquer outro método falha o teste). `onPayments` roda entre a leitura e a gravação. */
function stubAsaas(remotes: Record<string, Remote>, onPayments?: () => Promise<void>) {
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
        if (onPayments) await onPayments();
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
          value: 734,
          cycle: "MONTHLY",
          billingType: "UNDEFINED",
          nextDueDate: "2027-02-07",
          ...r.subscription,
        });
      }
      return json({}, 404);
    })
  );
  return calls;
}

type SeedInput = { billing?: Record<string, unknown> | null; sub?: Record<string, unknown> };

const active = { plan: "profissional", status: "active" };
/** Espelho do caso real de PROD (10/12): ativa por fatura, 49700, ciclo até 06/02/2027. */
const prodSub = {
  providerSubscriptionId: "sub_prod",
  chargeCents: 49700,
  basePriceCents: 49700,
  billingCycle: "monthly",
  currentPeriodStart: T0 - 3 * DAY,
  currentPeriodEnd: FEB06,
  paymentStatus: "ok",
  addons: { extraChannels: 3 },
};
/** Asaas do caso real: assinatura em 734 (ajustada no painel) e a próxima PENDING em 07/01/2027. */
const prodRemote: Remote = {
  payments: [
    { id: "pay_1", status: "RECEIVED", dueDate: "2027-01-06", paymentDate: "2026-12-07", value: 497, invoiceUrl: "https://x/i/1" },
    { id: "pay_2", status: "PENDING", dueDate: "2027-01-07", value: 734, invoiceUrl: "https://x/i/2" },
  ],
};

async function seed(input: SeedInput = {}): Promise<Id<"organizations">> {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const billing = input.billing === null ? undefined : (input.billing ?? active);
    const organizationId = await ctx.db.insert("organizations", {
      name: "Loja 11 98765-4321",
      slug: `loja-${Math.random().toString(36).slice(2, 8)}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
      ...(billing ? { billing: { updatedAt: now, ...billing } } : {}),
      createdAt: now,
      updatedAt: now,
    } as never);
    await ctx.db.insert("orgSubscriptions", {
      organizationId,
      billingProvider: "asaas",
      billingEmail: "financeiro@cliente-exemplo.com.br",
      billingDocument: "11122233344",
      providerCustomerId: "cus_segredo",
      createdAt: now,
      updatedAt: now,
      ...prodSub,
      ...input.sub,
    } as never);
    return organizationId;
  });
}

async function snapshot() {
  return await t.run(async (ctx) => ({
    orgs: await ctx.db.query("organizations").collect(),
    subs: await ctx.db.query("orgSubscriptions").collect(),
    invoices: await ctx.db.query("billingInvoices").collect(),
    audits: await ctx.db.query("auditLogs").collect(),
    scheduled: await ctx.db.system.query("_scheduled_functions").collect(),
  }));
}
const subOf = (organizationId: Id<"organizations">) =>
  t.run((ctx) => ctx.db.query("orgSubscriptions").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).first());
const auditsOf = (organizationId: Id<"organizations">) =>
  t.run((ctx) => ctx.db.query("auditLogs").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).collect());
const resync = (organizationId: Id<"organizations">, dryRun?: boolean) =>
  t.action(internal.opsBilling.internalAsaasResyncSubscriptionMirror, { organizationId, ...(dryRun === undefined ? {} : { dryRun }) });

describe("internalAsaasResyncSubscriptionMirror", () => {
  test("caso real: dry run (padrão) mostra 49700 -> 73400 e 06/02 -> 07/01 sem escrever; só GET; sem PII", async () => {
    const org = await seed();
    const calls = stubAsaas({ sub_prod: prodRemote });
    const before = await snapshot();
    const res = await resync(org);
    expect(await snapshot()).toEqual(before);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((c) => c.method === "GET")).toBe(true);
    expect(res).toEqual({
      dryRun: true,
      applied: false,
      reason: null,
      httpStatus: null,
      before: { chargeCents: 49700, currentPeriodEnd: "2027-02-06" },
      after: { chargeCents: 73400, currentPeriodEnd: "2027-01-07" },
      wouldChange: true,
      openChargeCents: 73400,
      openChargeDue: "2027-01-07",
    });
    expect(JSON.stringify(res)).not.toMatch(/sub_|pay_|cus_|tok-|@|11122233344|98765|https?:|4242/);
    assertMatchesReturns(res, opsBilling.internalAsaasResyncSubscriptionMirror);
  });

  test("caso real: execução real grava só chargeCents/currentPeriodEnd pela porta, 1 audit high; 2ª vez é no-op", async () => {
    const org = await seed();
    const calls = stubAsaas({ sub_prod: prodRemote });
    const orgBefore = await t.run((ctx) => ctx.db.get(org));
    const subBefore = (await subOf(org))!;
    const auditsBefore = (await auditsOf(org)).length;

    const res = await resync(org, false);
    expect(res).toMatchObject({ dryRun: false, applied: true, reason: null, wouldChange: true });
    assertMatchesReturns(res, opsBilling.internalAsaasResyncSubscriptionMirror);

    const subAfter = (await subOf(org))!;
    expect(subAfter.chargeCents).toBe(73400);
    expect(subAfter.currentPeriodEnd).toBe(JAN07);
    // Nada além dos dois campos (e o `updatedAt` da porta).
    const { chargeCents: _a, currentPeriodEnd: _b, updatedAt: _c, ...restAfter } = subAfter;
    const { chargeCents: _d, currentPeriodEnd: _e, updatedAt: _f, ...restBefore } = subBefore;
    expect(restAfter).toEqual(restBefore);
    expect(subAfter.chargeNoticeFor).toBeUndefined();
    // `organizations.billing` (status, plano, extraChannels) intacto.
    expect((await t.run((ctx) => ctx.db.get(org)))?.billing).toEqual(orgBefore?.billing);

    const audits = await auditsOf(org);
    expect(audits).toHaveLength(auditsBefore + 1);
    const audit = audits[audits.length - 1]!;
    expect(audit.severity).toBe("high");
    const meta = audit.metadata as { source?: string; reason?: string; subscriptionFields?: string[] };
    expect(meta.source).toBe("ops");
    expect(meta.reason).toContain("chargeCents 49700 -> 73400");
    expect(meta.reason).toContain("currentPeriodEnd 2027-02-06 -> 2027-01-07");
    expect(meta.subscriptionFields?.sort()).toEqual(["chargeCents", "currentPeriodEnd"]);
    expect(JSON.stringify(audit)).not.toMatch(/sub_|pay_|cus_|tok-|@|11122233344|https?:/);

    // Idempotente: a 2ª rodada (real) não muda nada nem audita de novo.
    const snap = await snapshot();
    const again = await resync(org, false);
    expect(again).toMatchObject({ applied: false, reason: null, wouldChange: false });
    expect(again.before).toEqual({ chargeCents: 73400, currentPeriodEnd: "2027-01-07" });
    expect(await snapshot()).toEqual(snap);
    expect(calls.every((c) => c.method === "GET")).toBe(true);

    // "Cobrança a caminho": sai 1x para a nova data (D-3 de 07/01), mesmo se a antiga já tivesse sido carimbada.
    expect(chargeNoticeDue(subAfter, JAN07 - 2 * DAY)).toBe(true);
    expect(chargeNoticeDue({ ...subAfter, chargeNoticeFor: FEB06 }, JAN07 - 2 * DAY)).toBe(true);
    expect(chargeNoticeDue({ ...subAfter, chargeNoticeFor: JAN07 }, JAN07 - 2 * DAY)).toBe(false);
  });

  test("VIP e status: legacy, quiet, sem billing, past_due e trial recusam sem chamar o Asaas", async () => {
    const cases: Array<[SeedInput, string]> = [
      [{ billing: { status: "legacy" } }, "excluded"],
      [{ billing: { ...active, quiet: true } }, "excluded"],
      [{ billing: null }, "excluded"],
      [{ billing: { ...active, status: "past_due" } }, "past_due"],
      [{ billing: { ...active, status: "trial", trialEndsAt: T0 + 5 * DAY } }, "not_active"],
      [{ sub: { billingProvider: "manual" } }, "no_subscription"],
      [{ sub: { providerSubscriptionId: undefined } }, "no_subscription"],
      [{ sub: { cardIssue: { paymentId: "pay_recusado", at: T0 - DAY } } }, "card_issue"],
      [{ sub: { paymentStatus: "pending" } }, "payment_status"],
      [{ sub: { paymentStatus: undefined } }, "payment_status"],
    ];
    const calls = stubAsaas({ sub_prod: prodRemote });
    for (const [input, reason] of cases) {
      const org = await seed(input);
      const before = await snapshot();
      const res = await resync(org, false);
      expect(res, reason).toEqual({ dryRun: false, applied: false, reason, httpStatus: null, before: null, after: null, wouldChange: false, openChargeCents: null, openChargeDue: null });
      assertMatchesReturns(res, opsBilling.internalAsaasResyncSubscriptionMirror);
      expect(await snapshot()).toEqual(before);
    }
    expect(calls).toEqual([]);
  });

  test("pendentes (cancelAt, troca agendada, upgrade, ajuste, checkout) recusam sem chamar o Asaas", async () => {
    const plan = { plan: "profissional", cycle: "monthly" } as const;
    const pendings: Array<Record<string, unknown>> = [
      { cancelAt: FEB06 },
      { scheduledChange: { ...plan, effectiveAt: FEB06, chargeCents: 19700 } },
      { pendingUpgrade: { ...plan, subscriptionId: "sub_up", groupsAddon: false, monthlyCents: 99700, chargeCents: 99700, at: T0 } },
      {
        pendingAdjustment: {
          ...plan,
          ref: "upg:x",
          method: "invoice",
          groupsAddon: false,
          extraChannels: 4,
          monthlyCents: 81300,
          chargeCents: 81300,
          amountCents: 1000,
          daysLeft: 20,
          cycleDays: 31,
          createdAt: T0,
        },
      },
      {
        pendingCheckout: {
          ...plan,
          checkoutId: "chk_x",
          kind: "switch",
          groupsAddon: false,
          monthlyCents: 73400,
          valueCents: 73400,
          nextDueDate: "2027-01-06",
          nonce: "n",
          createdAt: T0,
          expiresAt: T0 + DAY,
        },
      },
    ];
    const calls = stubAsaas({ sub_prod: prodRemote });
    for (const sub of pendings) {
      const org = await seed({ sub });
      const before = await snapshot();
      const res = await resync(org, false);
      expect(res).toMatchObject({ applied: false, reason: "pending_change" });
      expect(await snapshot()).toEqual(before);
    }
    expect(calls).toEqual([]);
  });

  test("Asaas: cobrança vencida, assinatura apagada/inativa/404, falha de API e lista truncada recusam sem escrever", async () => {
    const cases: Array<[string, Remote | undefined, string, number | null]> = [
      ["sub_overdue", { payments: [{ id: "p", status: "OVERDUE", dueDate: "2026-12-06", value: 497 }] }, "overdue_open", null],
      ["sub_deleted", { subscription: { deleted: true } }, "subscription_gone", null],
      ["sub_inactive", { subscription: { status: "INACTIVE" } }, "subscription_gone", null],
      ["sub_404", undefined, "subscription_gone", null],
      ["sub_500", { subscriptionStatus: 500 }, "api_error", 500],
      ["sub_list", { ...prodRemote, paymentsStatus: 503 }, "api_error", 503],
      ["sub_cycle", { ...prodRemote, subscription: { cycle: "YEARLY" } }, "cycle_mismatch", null],
      ["sub_card", { ...prodRemote, subscription: { billingType: "CREDIT_CARD" } }, "payment_method_mismatch", null],
      ["sub_past", { subscription: { nextDueDate: "2026-12-01" } }, "target_in_past", null],
    ];
    const remotes: Record<string, Remote> = {};
    for (const [id, r] of cases) if (r) remotes[id] = r;
    const calls = stubAsaas(remotes);
    for (const [id, , reason, httpStatus] of cases) {
      const org = await seed({ sub: { providerSubscriptionId: id } });
      const before = await snapshot();
      const res = await resync(org, false);
      expect(res, id).toEqual({ dryRun: false, applied: false, reason, httpStatus, before: null, after: null, wouldChange: false, openChargeCents: null, openChargeDue: null });
      assertMatchesReturns(res, opsBilling.internalAsaasResyncSubscriptionMirror);
      expect(await snapshot()).toEqual(before);
    }
    expect(calls.every((c) => c.method === "GET")).toBe(true);
  });

  test("lista de cobranças maior do que o teto lido = payments_truncated (fail-closed)", async () => {
    const org = await seed();
    stubAsaas({ sub_prod: prodRemote });
    const realFetch = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: { method?: string }) =>
        /\/payments/.test(String(url)) ? json({ data: [], hasMore: true }) : realFetch(url, init as RequestInit)
      )
    );
    const before = await snapshot();
    expect(await resync(org, false)).toMatchObject({ applied: false, reason: "payments_truncated" });
    expect(await snapshot()).toEqual(before);
  });

  test("mudança entre a leitura e a gravação (valor, data, pendente novo ou assinatura trocada) = changed, nada gravado", async () => {
    const mutations: Array<Record<string, unknown>> = [
      { chargeCents: 50000 },
      { currentPeriodEnd: FEB06 + DAY },
      { cancelAt: FEB06 },
      { providerSubscriptionId: "sub_outra" },
    ];
    for (const change of mutations) {
      const org = await seed();
      stubAsaas({ sub_prod: prodRemote }, async () => {
        await t.run(async (ctx) => {
          const row = await ctx.db.query("orgSubscriptions").withIndex("by_organization", (q) => q.eq("organizationId", org)).first();
          await ctx.db.patch(row!._id, change);
        });
      });
      const auditsBefore = (await auditsOf(org)).length;
      const res = await resync(org, false);
      expect(res, JSON.stringify(change)).toMatchObject({ applied: false, reason: "changed", wouldChange: true });
      assertMatchesReturns(res, opsBilling.internalAsaasResyncSubscriptionMirror);
      const sub = (await subOf(org))!;
      expect(sub.chargeCents).not.toBe(73400);
      expect(sub.currentPeriodEnd).not.toBe(JAN07);
      expect((await auditsOf(org)).length).toBe(auditsBefore);
    }
  });

  test("cobrança aberta com valor diferente da assinatura: recusa e mostra a cobrança ao operador", async () => {
    const org = await seed();
    stubAsaas({
      sub_prod: {
        payments: [
          { id: "pay_1", status: "RECEIVED", dueDate: "2027-01-06", value: 497 },
          { id: "pay_2", status: "PENDING", dueDate: "2027-01-07", value: 497 },
        ],
      },
    });
    const before = await snapshot();
    const res = await resync(org, false);
    expect(res).toEqual({
      dryRun: false,
      applied: false,
      reason: "open_value_mismatch",
      httpStatus: null,
      before: null,
      after: null,
      wouldChange: false,
      openChargeCents: 49700,
      openChargeDue: "2027-01-07",
    });
    assertMatchesReturns(res, opsBilling.internalAsaasResyncSubscriptionMirror);
    expect(await snapshot()).toEqual(before);
  });

  test("vencimento movido e pago (o webhook ainda faria o ciclo andar): paid_unprocessed, nada gravado", async () => {
    const org = await seed();
    stubAsaas({ sub_prod: { subscription: { value: 497, nextDueDate: "2027-02-20" }, payments: [{ id: "p", status: "RECEIVED", dueDate: "2027-01-20", value: 497 }] } });
    const before = await snapshot();
    expect(await resync(org, false)).toMatchObject({ applied: false, reason: "paid_unprocessed" });
    expect(await snapshot()).toEqual(before);
  });

  test("troca de plano entre a leitura e a gravação = changed", async () => {
    const org = await seed();
    stubAsaas({ sub_prod: prodRemote }, async () => {
      await t.run(async (ctx) => {
        const o = await ctx.db.get(org);
        await ctx.db.patch(org, { billing: { ...o!.billing!, plan: "escala" } });
      });
    });
    expect(await resync(org, false)).toMatchObject({ applied: false, reason: "changed" });
    expect((await subOf(org))?.chargeCents).toBe(49700);
  });

  test("mutation valida o alvo: valor fora de faixa, data fora da meia-noite UTC ou no passado = invalid_target", async () => {
    const org = await seed();
    const before = await snapshot();
    const read = { chargeCents: 49700, currentPeriodEnd: FEB06, plan: "profissional" };
    for (const after of [
      { chargeCents: 0, currentPeriodEnd: JAN07 },
      { chargeCents: 734.5, currentPeriodEnd: JAN07 },
      { chargeCents: 1_000_000_000, currentPeriodEnd: JAN07 },
      { chargeCents: 73400, currentPeriodEnd: JAN07 + 3_600_000 },
      { chargeCents: 73400, currentPeriodEnd: Date.UTC(2026, 11, 1) },
    ]) {
      const res = await t.mutation(internal.opsBilling.internalApplyResyncMirror, {
        organizationId: org,
        providerSubscriptionId: "sub_prod",
        before: read,
        after,
      });
      expect(res, JSON.stringify(after)).toEqual({ applied: false, reason: "invalid_target" });
      assertMatchesReturns(res, opsBilling.internalApplyResyncMirror);
    }
    expect(await snapshot()).toEqual(before);
    // Com alvo válido e a mesma leitura, grava.
    const ok = await t.mutation(internal.opsBilling.internalApplyResyncMirror, {
      organizationId: org,
      providerSubscriptionId: "sub_prod",
      before: read,
      after: { chargeCents: 73400, currentPeriodEnd: JAN07 },
    });
    expect(ok).toEqual({ applied: true, reason: null });
  });

  test("org que virou past_due entre a leitura e a gravação também não grava", async () => {
    const org = await seed();
    stubAsaas({ sub_prod: prodRemote }, async () => {
      await t.run(async (ctx) => {
        const o = await ctx.db.get(org);
        await ctx.db.patch(org, { billing: { ...o!.billing!, status: "past_due" } });
      });
    });
    expect(await resync(org, false)).toMatchObject({ applied: false, reason: "changed" });
    expect((await subOf(org))?.chargeCents).toBe(49700);
  });
});
