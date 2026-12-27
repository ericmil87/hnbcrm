/// <reference types="vite/client" />
/**
 * "Pago até" manual (`orgSubscriptions.manualPaid`): op do dono, aviso `billing_manual_renewal_due`, auditoria,
 * relatório e vigia de renovação. Prova: só GET no Asaas, 1 audit high, cada recusa sem escrever, um e-mail por
 * marco por org, VIP fora, e que vencer não muda status, entitlements nem avisa o cliente.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import schema from "./schema";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { applySubscriptionChange, type BillingSource } from "./lib/entitlementsOps";
import { resolveEntitlements } from "./lib/entitlements";
import { assertMatchesReturns } from "./lib/assertMatchesValidator.test-helper";
import { manualPaidMarkDue, manualRenewalAlertText } from "./lib/manualPaid";
import * as opsBilling from "./opsBilling";

const sent: Array<{ subject: string; html: string; kind: string }> = [];
/** Nome de org cujo envio lança (prova do isolamento por org). */
let throwFor: string | null = null;
let deliver = true;

vi.mock("./email", async (importOriginal) => {
  const orig = await importOriginal<typeof import("./email")>();
  return {
    ...orig,
    sendTransactionalEmail: vi.fn(async (_ctx: unknown, a: { subject: string; html: string; kind: string }) => {
      if (throwFor && a.html.includes(throwFor)) throw new Error("falha simulada");
      if (!deliver) return false;
      sent.push({ subject: a.subject, html: a.html, kind: a.kind });
      return true;
    }),
  };
});

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const DAY = 86_400_000;
/** 10/12/2026 12:05 UTC (hora da checagem diária). */
const T0 = Date.UTC(2026, 11, 10, 12, 5);
const DEC10 = Date.UTC(2026, 11, 10);
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

let t: TestConvex<typeof schema>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  sent.length = 0;
  throwFor = null;
  deliver = true;
  payments = {};
  vi.stubEnv("PLATFORM_ALERT_EMAIL", "alertas@acme.com.br");
  vi.stubEnv("RESEND_TEST_MODE", "false");
  vi.stubEnv("CRONS_DISABLED", "");
  t = convexTest(schema, modules);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
type Remote = Record<string, unknown> | number;
/** Cobranças por assinatura: lista, status HTTP da lista ou "truncated" (sempre há mais uma página). */
let payments: Record<string, unknown[] | number | "truncated"> = {};

/** Asaas falso: só GET. Id ausente = 404; número = status HTTP. `onRead` roda entre a leitura e a gravação. */
function stubAsaas(remotes: Record<string, Remote> = {}, onRead?: () => Promise<void>) {
  const calls: string[] = [];
  vi.stubEnv("ASAAS_API_KEY", "fake-asaas-key-for-tests");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: { method?: string }) => {
      const u = String(url);
      if ((init?.method ?? "GET") !== "GET") throw new Error(`escrita proibida no Asaas: ${u}`);
      calls.push(u);
      const m = /\/subscriptions\/([^/?]+)(\/payments)?/.exec(u);
      const r = m ? remotes[decodeURIComponent(m[1]!)] : undefined;
      if (m?.[2]) {
        const list = payments[decodeURIComponent(m[1]!)] ?? [];
        if (typeof list === "number") return json({}, list);
        return list === "truncated" ? json({ data: [{ id: "p", status: "RECEIVED" }], hasMore: true }) : json({ data: list, hasMore: false });
      }
      if (onRead) await onRead();
      if (r === undefined || typeof r === "number") return json({}, r ?? 404);
      return json({ id: m![1], status: "ACTIVE", value: 4970, cycle: "YEARLY", billingType: "UNDEFINED", nextDueDate: "2027-12-01", ...r });
    })
  );
  return calls;
}

const active = { plan: "profissional", status: "active" };
type SeedInput = { name?: string; billing?: Record<string, unknown> | null; sub?: Record<string, unknown> | null };

/** Padrão = o caso real: ativa, assinatura apagada no Asaas, sem valor nem fim de ciclo no espelho. */
async function seed(input: SeedInput = {}): Promise<Id<"organizations">> {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const billing = input.billing === null ? undefined : (input.billing ?? active);
    const organizationId = await ctx.db.insert("organizations", {
      name: input.name ?? "Imobiliária Exemplo",
      slug: `org-${Math.random().toString(36).slice(2, 8)}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
      ...(billing ? { billing: { updatedAt: now, ...billing } } : {}),
      createdAt: now,
      updatedAt: now,
    } as never);
    if (input.sub !== null) {
      await ctx.db.insert("orgSubscriptions", {
        organizationId,
        billingProvider: "asaas",
        billingCycle: "yearly",
        billingEmail: "financeiro@cliente-exemplo.com.br",
        billingDocument: "11122233344",
        providerCustomerId: "cus_segredo",
        providerSubscriptionId: "sub_apagada",
        createdAt: now,
        updatedAt: now,
        ...input.sub,
      } as never);
    }
    return organizationId;
  });
}
const paidUntil = (until: number, extra: Record<string, unknown> = {}) => ({ manualPaid: { until, setAt: T0, ...extra } });

const snapshot = () =>
  t.run(async (ctx) => ({
    orgs: await ctx.db.query("organizations").collect(),
    subs: await ctx.db.query("orgSubscriptions").collect(),
    audits: await ctx.db.query("auditLogs").collect(),
    notifications: await ctx.db.query("notifications").collect(),
    scheduled: await ctx.db.system.query("_scheduled_functions").collect(),
  }));
const subOf = (organizationId: Id<"organizations">) =>
  t.run((ctx) => ctx.db.query("orgSubscriptions").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).first());

type OpArgs = { until?: string; amountCents?: number; note?: string; clear?: boolean; dryRun?: boolean };
async function op(organizationId: Id<"organizations">, args: OpArgs) {
  const res = await t.action(internal.opsBilling.internalSetManualPaidUntil, { organizationId, ...args });
  assertMatchesReturns(res, opsBilling.internalSetManualPaidUntil);
  return res;
}
const check = () => t.mutation(internal.billingCron.internalManualPaidCheck, {});

describe("op internalSetManualPaidUntil", () => {
  test("dry run é o padrão e não escreve; real grava só o campo, com 1 audit high; repetir não muda nada", async () => {
    const calls = stubAsaas();
    const org = await seed();
    const before = await snapshot();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const args = { until: "2027-12-10", amountCents: 497000, note: " anual em 10x, tel 11 98765-4321 " };
    const dry = await op(org, args);
    expect(dry).toMatchObject({ dryRun: true, applied: false, reason: null, wouldChange: true, before: null, openCharges: 0 });
    expect(dry.after).toMatchObject({ until: "2027-12-10", amountCents: 497000 });
    expect(JSON.stringify(dry)).not.toMatch(/98765|sub_apagada|cus_segredo|11122233344/);
    expect(await snapshot()).toEqual(before);

    expect(await op(org, { ...args, dryRun: false })).toMatchObject({ applied: true, reason: null });
    const after = await snapshot();
    expect(after.orgs).toEqual(before.orgs);
    const { manualPaid, updatedAt: _u, ...rest } = after.subs[0]!;
    const { updatedAt: _b, ...restBefore } = before.subs[0]!;
    expect(rest).toEqual(restBefore);
    expect(manualPaid).toEqual({
      until: Date.UTC(2027, 11, 10),
      amountCents: 497000,
      note: "anual em 10x, tel 11 98765-4321",
      setAt: T0,
      endedSubscriptionId: "sub_apagada",
    });
    expect(after.audits).toHaveLength(1);
    expect(after.audits[0]!.severity).toBe("high");
    expect(after.audits[0]!.metadata?.reason).toBe("Registro interno de renovação atualizado");
    // O Histórico (e a REST) devolve o documento inteiro aos admins da org: nada de data, valor ou nota.
    expect(JSON.stringify(after.audits)).not.toMatch(/2027|497000|10x/);
    expect(JSON.stringify(after.audits)).not.toContain(String(Date.UTC(2027, 11, 10)));
    expect(log.mock.calls.map((c) => JSON.parse(String(c[0])))).toEqual([
      { event: "manual_paid_updated", organizationId: org, before: null, after: { until: "2027-12-10", amountCents: 497000 } },
    ]);
    expect(after.scheduled).toHaveLength(0);

    expect(await op(org, { ...args, dryRun: false })).toMatchObject({ applied: false, reason: null, wouldChange: false });
    expect((await snapshot()).audits).toHaveLength(1);
    expect(calls.every((u) => /\/subscriptions\/sub_apagada(\/payments\?.*)?$/.test(u))).toBe(true);
  });

  test("nova data zera o carimbo dos avisos; mudar só o valor o mantém", async () => {
    stubAsaas();
    const notified = { mark: "d30", at: T0 - DAY };
    const org = await seed({ sub: paidUntil(DEC10 + 20 * DAY, { notified }) });
    await op(org, { until: iso(DEC10 + 20 * DAY), amountCents: 100, dryRun: false });
    expect((await subOf(org))?.manualPaid?.notified).toEqual(notified);
    await op(org, { until: iso(DEC10 + 380 * DAY), dryRun: false });
    expect((await subOf(org))?.manualPaid?.notified).toBeUndefined();
  });

  test("clear remove sem falar com o Asaas, mesmo com assinatura viva ou org cancelada; sem campo não grava", async () => {
    const calls = stubAsaas({ sub_apagada: {} });
    const org = await seed({ billing: { ...active, status: "canceled" }, sub: { currentPeriodEnd: DEC10, ...paidUntil(DEC10) } });
    expect(await op(org, { clear: true })).toMatchObject({ applied: false, wouldChange: true, before: { until: "2026-12-10" }, after: null });
    expect((await subOf(org))?.manualPaid).toBeDefined();
    expect(await op(org, { clear: true, dryRun: false })).toMatchObject({ applied: true });
    expect((await subOf(org))?.manualPaid).toBeUndefined();
    expect(await op(org, { clear: true, dryRun: false })).toMatchObject({ applied: false, reason: null, wouldChange: false });
    expect((await snapshot()).audits).toHaveLength(1);
    expect(calls).toEqual([]);
  });

  const ok = { until: "2027-12-10" };
  const cases: Array<[label: string, seed: SeedInput, args: OpArgs, reason: string, remotes?: Record<string, Remote>]> = [
    ["legacy", { billing: { status: "legacy" } }, ok, "excluded"],
    ["quiet", { billing: { ...active, quiet: true } }, ok, "excluded"],
    ["sem billing", { billing: null }, ok, "excluded"],
    ["clear em VIP", { billing: { status: "legacy", quiet: true }, sub: paidUntil(DEC10) }, { clear: true }, "excluded"],
    ["teste", { billing: { ...active, status: "trial", trialEndsAt: T0 + DAY } }, ok, "not_paying"],
    ["cancelada", { billing: { ...active, status: "canceled" } }, ok, "not_paying"],
    ["sem data", {}, {}, "invalid_date"],
    ["formato", {}, { until: "10/12/2027" }, "invalid_date"],
    ["31/02", {}, { until: "2027-02-31" }, "invalid_date"],
    ["ontem", {}, { until: "2026-12-09" }, "date_in_past"],
    ["ano errado", {}, { until: "2207-12-10" }, "date_too_far"],
    ["valor zero", {}, { ...ok, amountCents: 0 }, "invalid_amount"],
    ["valor quebrado", {}, { ...ok, amountCents: 10.5 }, "invalid_amount"],
    ["nota longa", {}, { ...ok, note: "x".repeat(201) }, "note_too_long"],
    ["clear com data", {}, { ...ok, clear: true }, "clear_with_values"],
    ["fim de ciclo no espelho", { sub: { currentPeriodEnd: DEC10 + DAY } }, ok, "period_end_set"],
    ["cancelamento agendado", { sub: { cancelAt: DEC10 + DAY } }, ok, "pending_change"],
    ["assinatura viva", {}, ok, "live_subscription", { sub_apagada: {} }],
    ["Asaas fora do ar", {}, ok, "api_error", { sub_apagada: 503 }],
  ];
  test.each(cases)("recusa sem escrever: %s", async (_label, input, args, reason, remotes) => {
    stubAsaas(remotes);
    const org = await seed(input);
    const before = await snapshot();
    expect(await op(org, { ...args, dryRun: false })).toMatchObject({ applied: false, reason, wouldChange: false });
    expect(await snapshot()).toEqual(before);
  });

  test("aceita: hoje, past_due, assinatura apagada/inativa no Asaas, org sem assinatura vinculada e sem espelho", async () => {
    const calls = stubAsaas({ sub_del: { deleted: true }, sub_ina: { status: "INACTIVE" } });
    const orgs = [
      await seed({ billing: { ...active, status: "past_due" }, sub: { providerSubscriptionId: "sub_del" } }),
      await seed({ sub: { providerSubscriptionId: "sub_ina" } }),
      await seed({ sub: { providerSubscriptionId: undefined } }),
      await seed({ sub: null }),
    ];
    for (const org of orgs) {
      expect(await op(org, { until: "2026-12-10", dryRun: false })).toMatchObject({ applied: true });
      expect((await subOf(org))?.manualPaid?.until).toBe(DEC10);
    }
    expect(calls).toHaveLength(4);
  });

  const row = (status: string, extra: Record<string, unknown> = {}) => ({ id: "pay_x", status, value: 497, dueDate: "2027-01-10", ...extra });
  test.each<[string, unknown[] | number | "truncated", string, number | null]>([
    ["PENDING", [row("PENDING"), row("RECEIVED")], "open_charges", 1],
    ["OVERDUE", [row("OVERDUE"), row("PENDING")], "open_charges", 2],
    ["cartão em análise", [row("AWAITING_RISK_ANALYSIS")], "open_charges", 1],
    ["lista truncada", "truncated", "payments_truncated", 0],
    ["lista fora do ar", 503, "api_error", null],
    ["lista 404 com a assinatura existindo", 404, "api_error", null],
  ])("assinatura INACTIVE com cobranças: %s recusa, no dry run e de verdade", async (_label, list, reason, openCharges) => {
    stubAsaas({ sub_apagada: { status: "INACTIVE" } });
    payments = { sub_apagada: list };
    const org = await seed();
    const before = await snapshot();
    for (const dryRun of [true, false]) {
      expect(await op(org, { ...ok, dryRun })).toMatchObject({ dryRun, applied: false, reason, openCharges, wouldChange: false });
    }
    expect(await snapshot()).toEqual(before);
  });

  test("passa: cobranças só pagas, estornadas ou apagadas; assinatura e lista 404", async () => {
    stubAsaas({ sub_apagada: { status: "INACTIVE" } });
    payments = { sub_apagada: [row("RECEIVED"), row("REFUNDED"), row("PENDING", { deleted: true })], sub_404: 404 };
    for (const providerSubscriptionId of ["sub_apagada", "sub_404"]) {
      expect(await op(await seed({ sub: { providerSubscriptionId } }), { ...ok, dryRun: false })).toMatchObject({ applied: true, openCharges: 0 });
    }
  });

  test("past_due continua em atraso depois da op", async () => {
    stubAsaas();
    const org = await seed({ billing: { ...active, status: "past_due" }, sub: { paymentStatus: "overdue", graceUntil: DEC10 } });
    await op(org, { ...ok, dryRun: false });
    expect((await snapshot()).orgs[0]!.billing?.status).toBe("past_due");
    expect(await subOf(org)).toMatchObject({ paymentStatus: "overdue", graceUntil: DEC10 });
  });

  test("assinatura nova entre a leitura e a gravação: não grava", async () => {
    const org = await seed();
    stubAsaas({}, async () => {
      await t.run(async (ctx) => {
        const s = await ctx.db.query("orgSubscriptions").first();
        await ctx.db.patch(s!._id, { providerSubscriptionId: "sub_nova" });
      });
    });
    expect(await op(org, { ...ok, dryRun: false })).toMatchObject({ applied: false, reason: "changed" });
    expect((await subOf(org))?.manualPaid).toBeUndefined();
  });
});

describe("porta: quem pode gravar manualPaid", () => {
  test("checkout, customer e webhook recusam pela recusa própria do campo; o cron só carimba notified", async () => {
    const org = await seed({ sub: paidUntil(DEC10) });
    const apply = (source: BillingSource, manualPaid: { until: number; setAt: number; notified?: { mark: "due"; at: number } } | undefined) =>
      t.run((ctx) => applySubscriptionChange(ctx as never, { organizationId: org, patch: { subscription: { manualPaid } }, source, reason: "teste" }));
    const same = { until: DEC10, setAt: T0 };
    for (const source of ["checkout", "customer", "webhook"] as const) {
      await expect(apply(source, same)).rejects.toThrow(/manual_paid_forbidden/);
      await expect(apply(source, undefined)).rejects.toThrow(/manual_paid_forbidden/);
    }
    expect((await subOf(org))?.manualPaid).toEqual(same);
    await expect(apply("cron", { ...same, until: DEC10 + DAY })).rejects.toThrow(/manual_paid_forbidden/);
    await expect(apply("cron", undefined)).rejects.toThrow(/manual_paid_forbidden/);
    await apply("cron", { ...same, notified: { mark: "due", at: T0 } });
    expect((await subOf(org))?.manualPaid?.notified?.mark).toBe("due");
  });
});

describe("aviso ao dono (billing_manual_renewal_due)", () => {
  test("cron diário: 30 d, 7 d, no dia e depois 1 por semana; nada muda na conta nem avisa o cliente", async () => {
    const until = DEC10 + 32 * DAY;
    const org = await seed({ sub: paidUntil(until, { amountCents: 497000, endedSubscriptionId: "sub_apagada" }) });
    const orgBefore = (await snapshot()).orgs[0]!;
    const days: number[] = [];
    for (let d = 0; d <= 55; d++) {
      // Fase do cron varia alguns minutos de um dia para o outro.
      vi.setSystemTime(T0 + d * DAY - (d % 3) * 60_000);
      const n = sent.length;
      await check();
      await check(); // 2ª rodada no mesmo dia não repete
      if (sent.length > n) days.push(32 - d);
      expect(sent.length - n).toBeLessThanOrEqual(1);
    }
    expect(days).toEqual([30, 7, 0, -7, -14, -21]);
    expect(sent.every((s) => s.kind === "platform_alert:billing_manual_renewal_due")).toBe(true);
    expect(sent[0]!.subject).toContain("Renovação manual chegando");
    expect(sent[0]!.html).toContain("vence em 30 dias, em 11/01/2027");
    expect(sent[0]!.html).toContain("R$ 4970,00");
    expect(sent[2]!.html).toContain("vence hoje, 11/01/2027");
    expect(sent[3]!.subject).toContain("Renovação manual vencida");

    const after = await snapshot();
    expect(after.orgs[0]).toEqual(orgBefore);
    expect(after.notifications).toHaveLength(0);
    expect(after.audits).toHaveLength(0);
    // Vencido: o plano continua liberado igual.
    expect(resolveEntitlements(after.orgs[0]!, Date.now())).toEqual(resolveEntitlements(orgBefore, T0));
    await t.mutation(internal.billingCron.internalBillingTick, {});
    expect((await snapshot()).orgs[0]).toEqual(orgBefore);
    expect((await subOf(org))?.paymentStatus).toBeUndefined();
  });

  test("dia perdido não perde o marco; vários marcos perdidos viram só o mais recente", () => {
    const until = DEC10;
    const at = (daysBefore: number) => T0 - daysBefore * DAY;
    expect(manualPaidMarkDue({ until }, at(31))).toBeNull();
    expect(manualPaidMarkDue({ until }, at(28))).toBe("d30");
    expect(manualPaidMarkDue({ until, notified: { mark: "d30", at: at(28) } }, at(5))).toBe("d7");
    expect(manualPaidMarkDue({ until }, at(3))).toBe("d7");
    expect(manualPaidMarkDue({ until, notified: { mark: "d7", at: at(3) } }, at(-1))).toBe("overdue");
    expect(manualPaidMarkDue({ until, notified: { mark: "overdue", at: at(-1) } }, at(-7))).toBeNull();
    expect(manualPaidMarkDue({ until, notified: { mark: "overdue", at: at(-1) } }, at(-8))).toBe("overdue");
  });

  test("duas orgs no mesmo dia = dois e-mails; falha numa não cala a outra e é tentada de novo", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await seed({ name: "Imobiliária Exemplo A", sub: paidUntil(DEC10 + 7 * DAY) });
    await seed({ name: "Imobiliária Exemplo B", sub: paidUntil(DEC10 + 7 * DAY) });
    throwFor = "Exemplo A";
    expect(await check()).toEqual({ skipped: false, sent: 1, failed: 1 });
    expect(sent[0]!.html).toContain("Exemplo B");
    throwFor = null;
    expect(await check()).toEqual({ skipped: false, sent: 1, failed: 0 });
    expect(sent[1]!.html).toContain("Exemplo A");
  });

  test("org que voltou a assinar pelo Asaas: manda limpar o campo, não cobrar", async () => {
    const mp = paidUntil(DEC10, { endedSubscriptionId: "sub_apagada" });
    await seed({ name: "Exemplo Nova", sub: { ...mp, providerSubscriptionId: "sub_nova" } });
    await seed({ name: "Exemplo Ciclo", sub: { ...mp, currentPeriodEnd: DEC10 + 30 * DAY } });
    await seed({ name: "Exemplo Sem Vinculo", sub: { ...mp, providerSubscriptionId: undefined } });
    await seed({ name: "Exemplo Por Fora", sub: mp });
    await check();
    const mail = (name: string) => sent.find((s) => s.html.includes(name))!;
    for (const name of ["Exemplo Nova", "Exemplo Ciclo"]) {
      expect(mail(name).subject).toContain("Conta já assina pelo Asaas");
      expect(mail(name).html).toMatch(/clear(&quot;|"):true/);
      expect(mail(name).html).toContain("Não cobre por fora");
      expect(mail(name).html).not.toContain("Cobre o cliente");
      expect(mail(name).html).not.toMatch(/sub_nova/);
    }
    for (const name of ["Exemplo Sem Vinculo", "Exemplo Por Fora"]) expect(mail(name).html).toContain("Cobre o cliente por fora");
  });

  test("legacy, quiet, sem billing e org que não paga mais nunca avisam", async () => {
    const sub = paidUntil(DEC10);
    await seed({ billing: { status: "legacy" }, sub });
    await seed({ billing: { ...active, quiet: true }, sub });
    await seed({ billing: null, sub });
    await seed({ billing: { ...active, status: "canceled" }, sub });
    expect(await check()).toEqual({ skipped: false, sent: 0, failed: 0 });
    expect(sent).toHaveLength(0);
  });

  test("sem PLATFORM_ALERT_EMAIL não quebra nem carimba; envio recusado também não carimba", async () => {
    const org = await seed({ sub: paidUntil(DEC10) });
    vi.stubEnv("PLATFORM_ALERT_EMAIL", "");
    expect(await check()).toEqual({ skipped: true, sent: 0, failed: 0 });
    vi.stubEnv("PLATFORM_ALERT_EMAIL", "alertas@acme.com.br");
    deliver = false;
    expect(await check()).toEqual({ skipped: false, sent: 0, failed: 1 });
    expect((await subOf(org))?.manualPaid?.notified).toBeUndefined();
  });

  test("e-mail: nome mascarado, sem nota, documento, e-mail ou id do Asaas", async () => {
    await seed({ name: "Corretor Exemplo 11 98765-4321", sub: paidUntil(DEC10, { note: "nota interna", endedSubscriptionId: "sub_apagada" }) });
    await check();
    expect(sent).toHaveLength(1);
    expect(JSON.stringify(sent)).not.toMatch(/98765|nota interna|11122233344|cliente-exemplo|cus_segredo|sub_apagada/);
    expect(manualRenewalAlertText({ orgName: "X", organizationId: "o", until: DEC10 + DAY, now: T0 }).detail).toContain("vence amanhã, 11/12/2026");
  });

  test("a página cheia continua na seguinte", async () => {
    for (let i = 0; i < 51; i++) await seed({ name: `Exemplo ${i}`, sub: paidUntil(DEC10) });
    await check();
    expect(sent).toHaveLength(50);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(sent).toHaveLength(51);
  });

  test("o carimbo diário da sentinela agenda a checagem uma vez por dia", async () => {
    const claim = () => t.mutation(internal.platformSentinel.internalClaimAsaasSlots, { now: Date.now() });
    await claim();
    await claim();
    expect((await snapshot()).scheduled.filter((j) => j.name.includes("internalManualPaidCheck"))).toHaveLength(1);
  });
});

describe("auditoria", () => {
  const audit = async (organizationId?: Id<"organizations">) => {
    const res = await t.action(internal.opsBilling.internalAsaasAuditSubscriptions, organizationId ? { organizationId } : {});
    assertMatchesReturns(res, opsBilling.internalAsaasAuditSubscriptions);
    return res;
  };

  test("assinatura apagada: os três códigos sem o campo; com ele, ok e context.manualPaid", async () => {
    stubAsaas({ sub_del: { deleted: true } });
    const without = await audit(await seed());
    expect(without.rows[0]!.findings.map((f) => f.code).sort()).toEqual(["charge_cents_missing", "period_end_missing", "subscription_missing"]);
    expect(without.rows[0]!.context).toMatchObject({ manualPaid: false, manualPaidUntil: null });
    for (const providerSubscriptionId of ["sub_404", "sub_del"]) {
      const res = await audit(await seed({ sub: { providerSubscriptionId, ...paidUntil(DEC10 + 90 * DAY) } }));
      expect(res.divergent).toBe(0);
      expect(res.rows[0]).toMatchObject({ result: "ok", findings: [], context: { manualPaid: true, manualPaidUntil: iso(DEC10 + 90 * DAY) } });
    }
  });

  test("assinatura viva + manualPaid diverge", async () => {
    stubAsaas({ sub_viva: {} });
    const res = await audit(await seed({ sub: { providerSubscriptionId: "sub_viva", ...paidUntil(DEC10 + DAY) } }));
    expect(res.divergent).toBe(1);
    expect(res.rows[0]!.findings).toEqual([
      { code: "manual_paid_with_live_subscription", local: "2026-12-11", remote: "ACTIVE", dueDay: null },
    ]);
  });

  test("vencido só informa (não diverge); no próprio dia ainda não venceu", async () => {
    stubAsaas();
    expect((await audit(await seed({ sub: paidUntil(DEC10) }))).rows[0]!.findings).toEqual([]);
    const res = await audit(await seed({ sub: paidUntil(DEC10 - DAY) }));
    expect(res.divergent).toBe(0);
    expect(res.rows[0]).toMatchObject({ result: "ok", findings: [{ code: "manual_paid_expired", local: "2026-12-09" }] });
  });

  test("sem assinatura vinculada: sai de unlinked; vencido aparece lá como informativo", async () => {
    stubAsaas();
    await seed({ sub: { providerSubscriptionId: undefined, ...paidUntil(DEC10 + DAY) } });
    const expired = await seed({ sub: { providerSubscriptionId: undefined, ...paidUntil(DEC10 - DAY) } });
    expect((await audit()).unlinked).toEqual([
      { organizationId: expired, name: "Imobiliária Exemplo", status: "active", code: "manual_paid_expired" },
    ]);
  });
});

describe("relatório e vigia de renovação", () => {
  test("internalBillingReport traz manualPaidUntil e manualPaidExpired", async () => {
    const none = await seed();
    const valid = await seed({ sub: paidUntil(DEC10) });
    const expired = await seed({ sub: paidUntil(DEC10 - DAY) });
    const res = await t.query(internal.opsBilling.internalBillingReport, { now: T0 });
    assertMatchesReturns(res, opsBilling.internalBillingReport);
    const row = (id: Id<"organizations">) => res.rows.find((r) => r.organizationId === id);
    expect(row(none)).toMatchObject({ manualPaidUntil: null, manualPaidExpired: false });
    expect(row(valid)).toMatchObject({ manualPaidUntil: "2026-12-10", manualPaidExpired: false, status: "active" });
    expect(row(expired)).toMatchObject({ manualPaidUntil: "2026-12-09", manualPaidExpired: true, status: "active" });
  });

  test("vencido não abre asaas_renewal_missed nem asaas_past_due_grace_expired e não relê o Asaas; assinatura nova volta à vigia", async () => {
    const calls = stubAsaas();
    const org = await seed({ sub: { paymentStatus: "pending", ...paidUntil(DEC10 - 10 * DAY, { endedSubscriptionId: "sub_apagada" }) } });
    // Fatura antiga em aberto da assinatura apagada: sem o campo, poria a org na fila de releitura.
    await t.run((ctx) =>
      ctx.db.insert("billingInvoices", {
        organizationId: org,
        source: "asaas",
        kind: "subscription",
        description: "Plano",
        amountCents: 497000,
        status: "pending",
        providerPaymentId: "pay_velha",
        dueDate: DEC10 - 5 * DAY,
        createdBy: "system",
        createdAt: T0,
        updatedAt: T0,
      } as never)
    );
    const r = await t.action(internal.platformSentinel.internalRenewalCheck, {});
    expect(r).toMatchObject({ skipped: false, missed: 0, noDate: 0, checked: 0, notChecked: 0 });
    expect(calls).toEqual([]);
    await t.mutation(internal.platformSentinel.internalScanTick, {});
    expect(sent).toHaveLength(0);

    await t.run(async (ctx) => {
      const s = await ctx.db.query("orgSubscriptions").first();
      await ctx.db.patch(s!._id, { providerSubscriptionId: "sub_nova" });
    });
    expect(await t.action(internal.platformSentinel.internalRenewalCheck, {})).toMatchObject({ checked: 1, noDate: 1 });
  });
});
