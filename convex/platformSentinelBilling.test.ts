/// <reference types="vite/client" />
/**
 * Sentinela de cobrança (P0.1 + P1.1): webhook do Asaas parado (sonda horária), renovação perdida e
 * pagamento do Asaas não processado (verificação diária) e atraso com carência vencida (varredura).
 * Prova: abre, não repete, fecha; nenhuma escrita em org/assinatura/fatura; legacy e quiet fora; o
 * e-mail leva só nome de org e contagens.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import schema from "./schema";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  billingWatchExcluded,
  evaluateAsaasWebhook,
  paidLongAgo,
  pastDueSettledInAsaas,
  pickRotating,
  renewalVerdict,
  RENEWAL_CHECK_HOUR_UTC,
} from "./lib/platformSentinel";
import { asaasWebhookUrl, isWebhookInterrupted } from "./lib/asaasApi";
import { pastDueGraceExpired } from "./lib/billingPeriod";

const sent: Array<{ subject: string; html: string; kind: string }> = [];

vi.mock("./email", async (importOriginal) => {
  const orig = await importOriginal<typeof import("./email")>();
  return {
    ...orig,
    sendTransactionalEmail: vi.fn(async (_ctx: unknown, args: { subject: string; html: string; kind: string }) => {
      sent.push({ subject: args.subject, html: args.html, kind: args.kind });
      return true;
    }),
  };
});

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const SITE = "https://exemplo-teste.convex.site";
const MY_URL = `${SITE}/webhooks/asaas`;
/** 09/01/2027 10:05 UTC (fora da hora da verificação diária). */
const T0 = Date.UTC(2027, 0, 9, 10, 5);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  sent.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function enable() {
  vi.stubEnv("PLATFORM_ALERT_EMAIL", "alertas@acme.com.br");
  vi.stubEnv("RESEND_TEST_MODE", "false");
  vi.stubEnv("CRONS_DISABLED", "");
  vi.stubEnv("ASAAS_API_KEY", "fake-asaas-key-for-tests");
  vi.stubEnv("CONVEX_SITE_URL", SITE);
}

const alerts = (kind: string) => sent.filter((s) => s.kind === `platform_alert:${kind}`);
const resolved = (kind: string) => sent.filter((s) => s.kind === `platform_alert:${kind}:resolved`);

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

type AsaasStub = {
  webhooks?: unknown[];
  webhooksStatus?: number;
  payments?: Record<string, unknown[]>;
  paymentsStatus?: number;
  accountStatus?: number;
};

function stubAsaas(stub: AsaasStub): string[] {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const u = String(url);
      calls.push(u);
      if (u.includes("/myAccount/commercialInfo")) return stub.accountStatus ? json({}, stub.accountStatus) : json({ companyName: "Conta" });
      if (u.includes("/webhooks")) return stub.webhooksStatus ? json({}, stub.webhooksStatus) : json({ data: stub.webhooks ?? [] });
      const m = /\/subscriptions\/([^/?]+)\/payments/.exec(u);
      if (m) {
        if (stub.paymentsStatus) return json({}, stub.paymentsStatus);
        return json({ data: stub.payments?.[decodeURIComponent(m[1]!)] ?? [], hasMore: false });
      }
      return json({}, 404);
    })
  );
  return calls;
}

async function alertRow(t: TestConvex<typeof schema>, kind: string) {
  return await t.run((ctx) => ctx.db.query("platformAlerts").withIndex("by_kind", (q) => q.eq("kind", kind)).unique());
}

type SeedInput = {
  name: string;
  billing: Record<string, unknown>;
  sub?: Record<string, unknown>;
  invoices?: Array<Record<string, unknown>>;
};

async function seed(t: TestConvex<typeof schema>, input: SeedInput): Promise<Id<"organizations">> {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: input.name,
      slug: input.name.toLowerCase().replace(/\s+/g, "-"),
      settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
      billing: { updatedAt: now, ...input.billing },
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

/** Tudo que a sentinela nunca pode escrever. */
async function billingSnapshot(t: TestConvex<typeof schema>) {
  return await t.run(async (ctx) => ({
    orgs: await ctx.db.query("organizations").collect(),
    subs: await ctx.db.query("orgSubscriptions").collect(),
    invoices: await ctx.db.query("billingInvoices").collect(),
  }));
}

const active = { plan: "profissional", status: "active" };
const dayStr = (ms: number) => new Date(ms).toISOString().slice(0, 10);

describe("vereditos puros", () => {
  test("webhook: ausente, desligado, interrompido, ok", () => {
    expect(asaasWebhookUrl(`${SITE}/`)).toBe(MY_URL);
    expect(isWebhookInterrupted({ interrupted: true })).toBe(true);
    expect(isWebhookInterrupted({})).toBe(false);
    expect(evaluateAsaasWebhook([], MY_URL)).toBe("missing");
    expect(evaluateAsaasWebhook([{ url: "https://outro.convex.site/webhooks/asaas", enabled: true }], MY_URL)).toBe("missing");
    expect(evaluateAsaasWebhook([{ url: MY_URL, enabled: false }], MY_URL)).toBe("disabled");
    expect(evaluateAsaasWebhook([{ url: MY_URL, enabled: true, interrupted: true }], MY_URL)).toBe("interrupted");
    expect(evaluateAsaasWebhook([{ url: MY_URL, enabled: true, interrupted: false }], MY_URL)).toBe("ok");
    // Dois com a mesma URL: basta um funcionando.
    expect(evaluateAsaasWebhook([{ url: MY_URL, enabled: false }, { url: MY_URL, enabled: true }], MY_URL)).toBe("ok");
  });

  test("renovação: só active vinculada sem cancelAt; 48 h depois do fim do ciclo; sem data = não julga", () => {
    const end = Date.UTC(2027, 0, 9);
    const base = { status: "active", linked: true, cancelAt: undefined, currentPeriodEnd: end };
    expect(renewalVerdict({ ...base, now: end + 47 * HOUR })).toBe("ok");
    expect(renewalVerdict({ ...base, now: end + 49 * HOUR })).toBe("missed");
    expect(renewalVerdict({ ...base, currentPeriodEnd: undefined, now: end })).toBe("no_date");
    expect(renewalVerdict({ ...base, status: "past_due", now: end + 10 * DAY })).toBe("skip");
    expect(renewalVerdict({ ...base, cancelAt: end, now: end + 10 * DAY })).toBe("skip");
    expect(renewalVerdict({ ...base, linked: false, now: end + 10 * DAY })).toBe("skip");
  });

  test("pago no Asaas: CONFIRMED/RECEIVED entre 45 dias e 48 h atrás", () => {
    const now = T0;
    expect(paidLongAgo({ id: "p", status: "CONFIRMED", confirmedDate: dayStr(now - 3 * DAY) }, now)).toBe(true);
    expect(paidLongAgo({ id: "p", status: "RECEIVED", paymentDate: dayStr(now - DAY) }, now)).toBe(false);
    expect(paidLongAgo({ id: "p", status: "RECEIVED", paymentDate: dayStr(now - 60 * DAY) }, now)).toBe(false);
    expect(paidLongAgo({ id: "p", status: "PENDING", dueDate: dayStr(now - 5 * DAY) }, now)).toBe(false);
    expect(paidLongAgo({ id: "p", status: "CONFIRMED", confirmedDate: dayStr(now - 5 * DAY), deleted: true }, now)).toBe(false);
    // Cartão: o RECEIVED sai ~30 dias depois; vale o dia mais cedo (confirmação).
    expect(paidLongAgo({ id: "p", status: "RECEIVED", confirmedDate: dayStr(now - 5 * DAY), paymentDate: dayStr(now) }, now)).toBe(true);
  });

  test("VIP fora e carência", () => {
    expect(billingWatchExcluded(undefined)).toBe(true);
    expect(billingWatchExcluded({ status: "legacy" })).toBe(true);
    expect(billingWatchExcluded({ status: "active", quiet: true })).toBe(true);
    expect(billingWatchExcluded({ status: "active" })).toBe(false);
    expect(pastDueGraceExpired("past_due", T0 - 1, T0)).toBe(true);
    expect(pastDueGraceExpired("past_due", T0 + 1, T0)).toBe(false);
    expect(pastDueGraceExpired("past_due", undefined, T0)).toBe(false);
    expect(pastDueGraceExpired("active", T0 - 1, T0)).toBe(false);
  });
});

describe("webhook do Asaas (sonda horária)", () => {
  test("interrompido abre (crítico), não repete, leitura falhada não fecha, volta = resolvido", async () => {
    enable();
    const t = convexTest(schema, modules);
    stubAsaas({ webhooks: [{ id: "wh_1", url: MY_URL, enabled: true, interrupted: true }] });
    await t.action(internal.platformSentinel.internalProbeTick, {});
    expect(alerts("asaas_webhook_interrupted")).toHaveLength(1);
    expect(alerts("asaas_webhook_interrupted")[0]!.subject).toContain("[CRÍTICO]");
    expect(alerts("asaas_webhook_interrupted")[0]!.html).toContain("Integrações › Webhooks");

    vi.setSystemTime(T0 + HOUR);
    await t.action(internal.platformSentinel.internalProbeTick, {});
    expect(alerts("asaas_webhook_interrupted")).toHaveLength(1);

    // 5xx ao listar: desconhecido, nada muda.
    const before = await alertRow(t, "asaas_webhook_interrupted");
    vi.setSystemTime(T0 + 2 * HOUR);
    stubAsaas({ webhooksStatus: 503 });
    await t.action(internal.platformSentinel.internalProbeTick, {});
    const after = await alertRow(t, "asaas_webhook_interrupted");
    expect(after?.failStreak).toBe(before?.failStreak);
    expect(after?.okStreak ?? 0).toBe(0);
    expect(after?.activeSince).toBe(before?.activeSince);

    stubAsaas({ webhooks: [{ id: "wh_1", url: MY_URL, enabled: true, interrupted: false }] });
    for (const h of [3, 4]) {
      vi.setSystemTime(T0 + h * HOUR);
      await t.action(internal.platformSentinel.internalProbeTick, {});
    }
    expect(resolved("asaas_webhook_interrupted")).toHaveLength(1);
  });

  test("webhook ausente ou desligado também abre; chave recusada não vira alerta de webhook", async () => {
    enable();
    const t = convexTest(schema, modules);
    stubAsaas({ webhooks: [{ url: "https://outro.convex.site/webhooks/asaas", enabled: true }] });
    await t.action(internal.platformSentinel.internalProbeTick, {});
    expect(alerts("asaas_webhook_interrupted")).toHaveLength(1);
    expect(alerts("asaas_webhook_interrupted")[0]!.html).toContain("internalAsaasConfigureWebhook");

    const t2 = convexTest(schema, modules);
    sent.length = 0;
    stubAsaas({ accountStatus: 401, webhooksStatus: 401 });
    await t2.action(internal.platformSentinel.internalProbeTick, {});
    expect(alerts("asaas_key_invalid")).toHaveLength(1);
    expect(alerts("asaas_webhook_interrupted")).toHaveLength(0);
    expect(await alertRow(t2, "asaas_webhook_interrupted")).toBeNull();
  });

});

describe("carimbos da sonda do Asaas (cron de 15 min com fase fixa)", () => {
  const renewalJobs = (t: TestConvex<typeof schema>) =>
    t.run(async (ctx) =>
      (await ctx.db.system.query("_scheduled_functions").collect()).filter((j) => j.name.includes("internalRenewalCheck"))
    );
  const cancelAll = (t: TestConvex<typeof schema>) =>
    t.run(async (ctx) => {
      for (const j of await ctx.db.system.query("_scheduled_functions").collect()) {
        if (j.state.kind === "pending") await ctx.scheduler.cancel(j._id);
      }
    });

  test("antes das 12h UTC não agenda; tick às 12:14:59 com sondas lentas ainda agenda (relógio lido no início)", async () => {
    enable();
    vi.stubEnv("OPENROUTER_API_KEY", "sk-test-lento");
    vi.stubEnv("WHISPER_SERVICE_URL", "https://whisper.exemplo.com");
    const t = convexTest(schema, modules);
    // Cada chamada externa "leva" 10 s: no fim da rodada o relógio já passou de 12:15.
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        calls.push(String(url));
        vi.setSystemTime(Date.now() + 10_000);
        if (String(url).includes("/webhooks")) return json({ data: [{ url: MY_URL, enabled: true }] });
        return json({ companyName: "Conta", data: {} });
      })
    );
    await t.action(internal.platformSentinel.internalProbeTick, {});
    expect(await renewalJobs(t)).toHaveLength(0);

    vi.setSystemTime(Date.UTC(2027, 0, 9, RENEWAL_CHECK_HOUR_UTC, 14, 59));
    await t.action(internal.platformSentinel.internalProbeTick, {});
    expect(calls.filter((u) => u.includes("openrouter.ai")).length).toBeGreaterThanOrEqual(2);
    expect(await renewalJobs(t)).toHaveLength(1);
    await cancelAll(t);
  });

  test("tick das 13h roda se o das 12h não rodou; nunca 2× no mesmo dia; volta no dia seguinte", async () => {
    enable();
    const t = convexTest(schema, modules);
    stubAsaas({ webhooks: [{ url: MY_URL, enabled: true }] });
    vi.setSystemTime(Date.UTC(2027, 0, 9, 13, 7));
    await t.action(internal.platformSentinel.internalProbeTick, {});
    expect(await renewalJobs(t)).toHaveLength(1);
    for (const [h, m] of [[13, 22], [17, 7], [23, 52]] as const) {
      vi.setSystemTime(Date.UTC(2027, 0, 9, h, m));
      await t.action(internal.platformSentinel.internalProbeTick, {});
    }
    expect(await renewalJobs(t)).toHaveLength(1);
    vi.setSystemTime(Date.UTC(2027, 0, 10, 12, 1));
    await t.action(internal.platformSentinel.internalProbeTick, {});
    expect(await renewalJobs(t)).toHaveLength(2);
    await cancelAll(t);
  });

  test("sonda horária: 1º tick de cada hora (qualquer minuto) lê o webhook; o 2º da mesma hora, não", async () => {
    enable();
    const t = convexTest(schema, modules);
    const calls = stubAsaas({ webhooks: [{ url: MY_URL, enabled: true }] });
    const webhookReads = () => calls.filter((u) => u.includes("/webhooks")).length;
    vi.setSystemTime(Date.UTC(2027, 0, 9, 10, 44));
    await t.action(internal.platformSentinel.internalProbeTick, {});
    vi.setSystemTime(Date.UTC(2027, 0, 9, 10, 59));
    await t.action(internal.platformSentinel.internalProbeTick, {});
    expect(webhookReads()).toBe(1);
    vi.setSystemTime(Date.UTC(2027, 0, 9, 11, 14));
    await t.action(internal.platformSentinel.internalProbeTick, {});
    expect(webhookReads()).toBe(2);
  });
});

describe("renovação no Asaas (verificação diária)", () => {
  async function seedScenario(t: TestConvex<typeof schema>) {
    const now = Date.now();
    const stale = Date.UTC(2027, 0, 6); // fim de ciclo há 3 dias e 10 h
    const ids = {
      missed: await seed(t, { name: "Org Silenciosa", billing: active, sub: { providerSubscriptionId: "sub_missed", currentPeriodEnd: stale } }),
      paid: await seed(t, {
        name: "Org Paga 11 98765-4321",
        billing: active,
        sub: { providerSubscriptionId: "sub_paid", currentPeriodEnd: now + 20 * DAY },
        invoices: [{ providerPaymentId: "pay_paid", providerSubscriptionId: "sub_paid", dueDate: Date.UTC(2027, 0, 4), status: "pending" }],
      }),
      noDate: await seed(t, { name: "Org Sem Data", billing: active, sub: { providerSubscriptionId: "sub_nodate" } }),
      canceling: await seed(t, { name: "Org Cancelando", billing: active, sub: { providerSubscriptionId: "sub_cancel", currentPeriodEnd: stale, cancelAt: stale } }),
      pastDue: await seed(t, { name: "Org Atrasada", billing: { ...active, status: "past_due" }, sub: { providerSubscriptionId: "sub_pd", currentPeriodEnd: stale } }),
      vip: await seed(t, {
        name: "Cliente VIP Legado",
        billing: { status: "legacy", quiet: true },
        sub: { providerSubscriptionId: "sub_vip", currentPeriodEnd: stale },
        invoices: [{ providerPaymentId: "pay_vip", dueDate: Date.UTC(2027, 0, 4), status: "overdue" }],
      }),
      quiet: await seed(t, {
        name: "Org Quieta",
        billing: { ...active, quiet: true },
        sub: { providerSubscriptionId: "sub_quiet", currentPeriodEnd: stale },
        invoices: [{ providerPaymentId: "pay_quiet", dueDate: Date.UTC(2027, 0, 4), status: "pending" }],
      }),
    };
    const payments = {
      sub_missed: [{ id: "pay_m1", status: "PENDING", dueDate: "2027-01-06" }],
      sub_paid: [{ id: "pay_paid", status: "CONFIRMED", dueDate: "2027-01-04", confirmedDate: "2027-01-05", value: 497 }],
      sub_vip: [{ id: "pay_vip", status: "RECEIVED", paymentDate: "2027-01-05" }],
      sub_quiet: [{ id: "pay_quiet", status: "RECEIVED", paymentDate: "2027-01-05" }],
    };
    return { ids, payments };
  }

  test("abre com os dois casos, não repete, não escreve em org/assinatura/fatura, VIP fora, sem PII; conserto fecha", async () => {
    enable();
    const t = convexTest(schema, modules);
    const { ids, payments } = await seedScenario(t);
    const calls = stubAsaas({ payments });
    const before = await billingSnapshot(t);

    const r = await t.action(internal.platformSentinel.internalRenewalCheck, {});
    // Org em atraso também é relida (sempre candidata), mas sem `graceUntil` não acusa.
    expect(r).toEqual({ skipped: false, missed: 1, noDate: 1, checked: 3, unknown: 0, notChecked: 0, paidNotProcessed: 1, pastDueSettled: 0 });
    expect(await billingSnapshot(t)).toEqual(before);

    const mail = alerts("asaas_renewal_missed");
    expect(mail).toHaveLength(1);
    expect(mail[0]!.subject).toContain("[CRÍTICO]");
    const html = mail[0]!.html;
    expect(html).toContain("Org Silenciosa");
    expect(html).toContain("Org Paga");
    expect(html).not.toContain("98765");
    expect(html).toContain("internalReconcileInvoices");
    for (const leak of ["Cliente VIP", "Org Quieta", "Org Cancelando", "Org Atrasada", "Org Sem Data", "sub_", "pay_", "cus_", "@cliente", "11122233344", "497"]) {
      expect(html).not.toContain(leak);
    }
    // VIP e quiet nunca são relidos no Asaas.
    expect(calls.some((u) => u.includes("sub_vip") || u.includes("sub_quiet"))).toBe(false);
    expect(calls.every((u) => !u.includes("/payments") || /offset=0&limit=20/.test(u))).toBe(true);

    // Mesma condição mais tarde no dia: não repete.
    vi.setSystemTime(T0 + 2 * HOUR);
    await t.action(internal.platformSentinel.internalRenewalCheck, {});
    expect(alerts("asaas_renewal_missed")).toHaveLength(1);

    // Conserto (pelo operador): ciclo renovado e fatura paga. Um dia bom fecha.
    await t.run(async (ctx) => {
      const subMissed = await ctx.db.query("orgSubscriptions").withIndex("by_organization", (q) => q.eq("organizationId", ids.missed)).unique();
      await ctx.db.patch(subMissed!._id, { currentPeriodEnd: Date.UTC(2027, 1, 6) });
      const inv = await ctx.db.query("billingInvoices").withIndex("by_provider_payment_id", (q) => q.eq("providerPaymentId", "pay_paid")).unique();
      await ctx.db.patch(inv!._id, { status: "paid" });
    });
    vi.setSystemTime(T0 + DAY);
    const ok = await t.action(internal.platformSentinel.internalRenewalCheck, {});
    expect(ok).toMatchObject({ missed: 0, paidNotProcessed: 0 });
    expect(resolved("asaas_renewal_missed")).toHaveLength(1);
    void ids.paid;
  });

  test("falha da API do Asaas = desconhecido: não abre e não fecha", async () => {
    enable();
    const t = convexTest(schema, modules);
    await seed(t, {
      name: "Org Paga",
      billing: active,
      sub: { providerSubscriptionId: "sub_paid", currentPeriodEnd: Date.now() + 20 * DAY },
      invoices: [{ providerPaymentId: "pay_paid", dueDate: Date.UTC(2027, 0, 4), status: "pending" }],
    });
    stubAsaas({ paymentsStatus: 503 });
    const r = await t.action(internal.platformSentinel.internalRenewalCheck, {});
    expect(r).toMatchObject({ checked: 0, unknown: 1, paidNotProcessed: 0 });
    expect(await alertRow(t, "asaas_renewal_missed")).toBeNull();

    // Com alerta aberto, a rodada com falha de leitura também não fecha.
    await t.mutation(internal.platformSentinel.internalApplyRenewalCheck, {
      missedOrgs: ["Org X"],
      noDate: 0,
      checked: 0,
      unknown: 0,
      notChecked: 0,
      paid: [],
    });
    expect(alerts("asaas_renewal_missed")).toHaveLength(1);
    vi.setSystemTime(T0 + DAY);
    await t.action(internal.platformSentinel.internalRenewalCheck, {});
    expect(resolved("asaas_renewal_missed")).toHaveLength(0);
    expect((await alertRow(t, "asaas_renewal_missed"))?.activeSince).toBeDefined();
  });

  test("alerta aberto + rodada sem problema mas com assinaturas fora do teto: continua aberto", async () => {
    enable();
    const t = convexTest(schema, modules);
    const base = { noDate: 0, checked: 20, unknown: 0, paid: [] };
    await t.mutation(internal.platformSentinel.internalApplyRenewalCheck, { ...base, missedOrgs: ["Org X"], notChecked: 0 });
    expect(alerts("asaas_renewal_missed")).toHaveLength(1);
    vi.setSystemTime(T0 + DAY);
    const partial = await t.mutation(internal.platformSentinel.internalApplyRenewalCheck, { ...base, missedOrgs: [], notChecked: 3 });
    expect(partial.observed).toBe(false);
    expect(resolved("asaas_renewal_missed")).toHaveLength(0);
    expect((await alertRow(t, "asaas_renewal_missed"))?.activeSince).toBeDefined();
    // Rodada completa e limpa: fecha.
    vi.setSystemTime(T0 + 2 * DAY);
    await t.mutation(internal.platformSentinel.internalApplyRenewalCheck, { ...base, missedOrgs: [], notChecked: 0 });
    expect(resolved("asaas_renewal_missed")).toHaveLength(1);
  });

  async function openRenewalAlert(t: TestConvex<typeof schema>) {
    await t.mutation(internal.platformSentinel.internalApplyRenewalCheck, {
      missedOrgs: ["Org X"],
      noDate: 0,
      checked: 1,
      unknown: 0,
      notChecked: 0,
      paid: [],
    });
    expect(alerts("asaas_renewal_missed")).toHaveLength(1);
    vi.setSystemTime(T0 + DAY);
  }
  const openInvoice = (dueDate: number, id: string) => [{ providerPaymentId: id, dueDate, status: "pending" }];

  test("sobra de teste fora do teto não prende o alerta: prioritárias lidas e limpas = resolvido", async () => {
    enable();
    const t = convexTest(schema, modules);
    await openRenewalAlert(t);
    await seed(t, { name: "Org Ativa", billing: active, sub: { providerSubscriptionId: "sub_act", currentPeriodEnd: T0 + 20 * DAY }, invoices: openInvoice(T0 - 2 * DAY, "pay_act") });
    for (let i = 0; i < 22; i++) {
      await seed(t, {
        name: `Teste ${i}`,
        billing: { plan: "profissional", status: "trial", trialEndsAt: T0 + 10 * DAY },
        sub: { providerSubscriptionId: `sub_tr${i}`, currentPeriodEnd: T0 + 20 * DAY },
        invoices: openInvoice(T0 - 3 * DAY, `pay_tr${i}`),
      });
    }
    stubAsaas({});
    const r = await t.action(internal.platformSentinel.internalRenewalCheck, {});
    expect(r).toMatchObject({ checked: 20, notChecked: 3, unknown: 0 });
    expect(resolved("asaas_renewal_missed")).toHaveLength(1);
  });

  test("prioritária fora do teto (ou não lida) mantém o alerta aberto", async () => {
    enable();
    const t = convexTest(schema, modules);
    await openRenewalAlert(t);
    for (let i = 0; i < 22; i++) {
      await seed(t, {
        name: `Ativa ${i}`,
        billing: active,
        sub: { providerSubscriptionId: `sub_a${i}`, currentPeriodEnd: T0 + 20 * DAY },
        invoices: openInvoice(T0 - 2 * DAY, `pay_a${i}`),
      });
    }
    stubAsaas({});
    const r = await t.action(internal.platformSentinel.internalRenewalCheck, {});
    expect(r).toMatchObject({ checked: 20, notChecked: 2 });
    expect(resolved("asaas_renewal_missed")).toHaveLength(0);
    expect((await alertRow(t, "asaas_renewal_missed"))?.activeSince).toBeDefined();
  });

  test("orçamento de relógio: passou de 8 min, para de ler; prioritárias não lidas não fecham", async () => {
    enable();
    const t = convexTest(schema, modules);
    await openRenewalAlert(t);
    for (let i = 0; i < 5; i++) {
      await seed(t, {
        name: `Ativa ${i}`,
        billing: active,
        sub: { providerSubscriptionId: `sub_s${i}`, currentPeriodEnd: T0 + 20 * DAY },
        invoices: openInvoice(T0 - 2 * DAY, `pay_s${i}`),
      });
    }
    // Cada leitura "leva" 5 min: a 3ª candidata já começaria depois de 10 min.
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        calls.push(String(url));
        vi.setSystemTime(Date.now() + 5 * 60_000);
        return json({ data: [], hasMore: false });
      })
    );
    const r = await t.action(internal.platformSentinel.internalRenewalCheck, {});
    expect(r).toMatchObject({ checked: 2, notChecked: 3, unknown: 0 });
    expect(calls).toHaveLength(2);
    expect(resolved("asaas_renewal_missed")).toHaveLength(0);
  });

  test("org em atraso que já quitou no Asaas (RECEIVED perdido, fatura local já paga) é acusada; com outra OVERDUE, não", async () => {
    enable();
    const t = convexTest(schema, modules);
    const causeDue = Date.UTC(2026, 11, 28);
    const pastDueSub = (id: string) => ({
      providerSubscriptionId: id,
      currentPeriodEnd: causeDue,
      paymentStatus: "overdue",
      graceUntil: causeDue + 7 * DAY,
    });
    await seed(t, {
      name: "Org Pagou",
      billing: { ...active, status: "past_due" },
      sub: pastDueSub("sub_pagou"),
      // O PAYMENT_UPDATED já espelhou a fatura como paga: o caso 2 normal não vê nada.
      invoices: [{ providerPaymentId: "pay_cause", dueDate: causeDue, status: "paid" }],
    });
    await seed(t, {
      name: "Org Ainda Deve",
      billing: { ...active, status: "past_due" },
      sub: pastDueSub("sub_deve"),
      invoices: [{ providerPaymentId: "pay_cause2", dueDate: causeDue, status: "paid" }],
    });
    stubAsaas({
      payments: {
        sub_pagou: [{ id: "pay_cause", status: "RECEIVED", dueDate: "2026-12-28", paymentDate: "2027-01-02" }],
        sub_deve: [
          { id: "pay_new", status: "OVERDUE", dueDate: "2027-01-05" },
          { id: "pay_cause2", status: "RECEIVED", dueDate: "2026-12-28", paymentDate: "2027-01-02" },
        ],
      },
    });
    const before = await billingSnapshot(t);
    const r = await t.action(internal.platformSentinel.internalRenewalCheck, {});
    expect(r).toMatchObject({ missed: 0, paidNotProcessed: 0, pastDueSettled: 1, checked: 2 });
    expect(await billingSnapshot(t)).toEqual(before);
    const html = alerts("asaas_renewal_missed")[0]!.html;
    expect(html).toContain("Org Pagou");
    expect(html).not.toContain("Org Ainda Deve");
    expect(pastDueSettledInAsaas([{ id: "p", status: "RECEIVED", dueDate: "2026-12-28", paymentDate: "2027-01-08" }], causeDue, T0)).toBe(false);
    expect(pastDueSettledInAsaas([{ id: "p", status: "RECEIVED", dueDate: "2026-12-28", paymentDate: "2027-01-02" }], undefined, T0)).toBe(false);
  });

  test("relê também a assinatura de pendingUpgrade (CONFIRMED perdido da troca)", async () => {
    enable();
    const t = convexTest(schema, modules);
    await seed(t, {
      name: "Org Trocando",
      billing: active,
      sub: {
        providerSubscriptionId: "sub_old",
        currentPeriodEnd: T0 + 20 * DAY,
        pendingUpgrade: {
          subscriptionId: "sub_new",
          plan: "escala",
          cycle: "monthly",
          groupsAddon: false,
          monthlyCents: 99700,
          chargeCents: 99700,
          at: T0 - 5 * DAY,
          kind: "switch",
        },
      },
    });
    const calls = stubAsaas({ payments: { sub_new: [{ id: "pay_new", status: "CONFIRMED", dueDate: "2027-01-04", confirmedDate: "2027-01-04" }] } });
    const r = await t.action(internal.platformSentinel.internalRenewalCheck, {});
    expect(r).toMatchObject({ paidNotProcessed: 1, checked: 1 });
    expect(calls.some((u) => u.includes("/subscriptions/sub_old/payments"))).toBe(true);
    expect(calls.some((u) => u.includes("/subscriptions/sub_new/payments"))).toBe(true);
    expect(alerts("asaas_renewal_missed")[0]!.html).toContain("Org Trocando");
  });

  test("disjuntor: 3 falhas de rede/5xx seguidas param a rodada; o resto não é verificado", async () => {
    enable();
    const t = convexTest(schema, modules);
    for (let i = 0; i < 6; i++) {
      await seed(t, { name: `Org ${String.fromCharCode(65 + i)}`, billing: active, sub: { providerSubscriptionId: `sub_${i}`, currentPeriodEnd: Date.UTC(2027, 0, 1) } });
    }
    const calls = stubAsaas({ paymentsStatus: 503 });
    const r = await t.action(internal.platformSentinel.internalRenewalCheck, {});
    expect(r).toMatchObject({ missed: 6, checked: 0, unknown: 3, notChecked: 3 });
    expect(calls.filter((u) => u.includes("/payments"))).toHaveLength(3);
  });

  test("rodízio: prioridade (active/past_due) antes do resto; o que sobra do teto entra em dias seguintes", () => {
    const pr = ["a", "b"];
    const rest = ["t1", "t2", "t3", "t4", "t5"];
    const seen = new Set<string>();
    for (let day = 0; day < 3; day++) {
      const { picked, notChecked } = pickRotating(pr, rest, 4, day);
      expect(picked.slice(0, 2)).toEqual(["a", "b"]);
      expect(picked).toHaveLength(4);
      expect(notChecked).toBe(3);
      picked.forEach((x) => seen.add(x));
    }
    expect(seen.size).toBe(7);
    // Prioridade maior que o teto: roda dentro dela.
    const big = Array.from({ length: 5 }, (_, i) => `p${i}`);
    const covered = new Set([0, 1, 2].flatMap((d) => pickRotating(big, rest, 2, d).picked));
    expect(covered.size).toBe(5);
  });

  test("teto de assinaturas por rodada: o resto vira contagem", async () => {
    enable();
    const t = convexTest(schema, modules);
    for (let i = 0; i < 22; i++) {
      await seed(t, { name: `Org ${String.fromCharCode(65 + i)}`, billing: active, sub: { providerSubscriptionId: `sub_${i}`, currentPeriodEnd: Date.UTC(2027, 0, 1) } });
    }
    const calls = stubAsaas({});
    const r = await t.action(internal.platformSentinel.internalRenewalCheck, {});
    expect(r).toMatchObject({ missed: 22, checked: 20, notChecked: 2 });
    expect(calls.filter((u) => u.includes("/payments"))).toHaveLength(20);
  });

  test("sem a env do alerta ou sem a chave do Asaas não faz nada", async () => {
    const t = convexTest(schema, modules);
    const calls = stubAsaas({});
    expect(await t.action(internal.platformSentinel.internalRenewalCheck, {})).toMatchObject({ skipped: true });
    enable();
    vi.stubEnv("ASAAS_API_KEY", "");
    expect(await t.action(internal.platformSentinel.internalRenewalCheck, {})).toMatchObject({ skipped: true });
    expect(calls).toHaveLength(0);
  });
});

describe("atraso com carência vencida: paymentStatus pending (estorno, assinatura apagada)", () => {
  test("org past_due com paymentStatus pending e carência vencida também conta; active com pending, não", async () => {
    enable();
    const t = convexTest(schema, modules);
    const now = Date.now();
    await seed(t, {
      name: "Org Estornada",
      billing: { ...active, status: "past_due" },
      sub: { paymentStatus: "pending", graceUntil: now - DAY },
    });
    await seed(t, { name: "Org Nova", billing: active, sub: { paymentStatus: "pending", graceUntil: now - DAY } });
    const r = await t.mutation(internal.platformSentinel.internalScanTick, {});
    expect(r.pastDueGraceExpired).toBe(1);
    const html = alerts("asaas_past_due_grace_expired")[0]!.html;
    expect(html).toContain("Org Estornada");
    expect(html).not.toContain("Org Nova");
    expect(html).toContain("painel do Asaas");
  });
});

describe("atraso com carência vencida (varredura)", () => {
  test("abre (aviso) com nome e contagem, VIP e quiet fora, não repete, fecha quando ninguém mais está nesse estado", async () => {
    enable();
    const t = convexTest(schema, modules);
    const now = Date.now();
    const late = await seed(t, {
      name: "Org Devendo",
      billing: { ...active, status: "past_due" },
      sub: { providerSubscriptionId: "sub_late", paymentStatus: "overdue", graceUntil: now - DAY },
    });
    await seed(t, {
      name: "Org Recente",
      billing: { ...active, status: "past_due" },
      sub: { providerSubscriptionId: "sub_recent", paymentStatus: "overdue", graceUntil: now + 3 * DAY },
    });
    await seed(t, { name: "Cliente VIP Legado", billing: { status: "legacy", quiet: true }, sub: { paymentStatus: "overdue", graceUntil: now - 9 * DAY } });
    await seed(t, {
      name: "Org Quieta",
      billing: { ...active, status: "past_due", quiet: true },
      sub: { providerSubscriptionId: "sub_q", paymentStatus: "overdue", graceUntil: now - 9 * DAY },
    });
    const before = await billingSnapshot(t);

    const r = await t.mutation(internal.platformSentinel.internalScanTick, {});
    expect(r.pastDueGraceExpired).toBe(1);
    expect(await billingSnapshot(t)).toEqual(before);
    const mail = alerts("asaas_past_due_grace_expired");
    expect(mail).toHaveLength(1);
    expect(mail[0]!.subject).not.toContain("[CRÍTICO]");
    expect(mail[0]!.html).toContain("1 org(s)");
    expect(mail[0]!.html).toContain("Org Devendo");
    for (const leak of ["Org Recente", "Cliente VIP", "Org Quieta", "sub_", "@cliente", "11122233344"]) {
      expect(mail[0]!.html).not.toContain(leak);
    }

    vi.setSystemTime(now + 30 * 60_000);
    await t.mutation(internal.platformSentinel.internalScanTick, {});
    expect(alerts("asaas_past_due_grace_expired")).toHaveLength(1);

    // O cliente pagou (o webhook tira do atraso): duas varreduras boas = resolvido.
    await t.run(async (ctx) => {
      const org = await ctx.db.get(late);
      await ctx.db.patch(late, { billing: { ...org!.billing!, status: "active" } });
    });
    for (const m of [60, 90]) {
      vi.setSystemTime(now + m * 60_000);
      await t.mutation(internal.platformSentinel.internalScanTick, {});
    }
    expect(resolved("asaas_past_due_grace_expired")).toHaveLength(1);
  });
});
