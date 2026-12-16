/// <reference types="vite/client" />
/**
 * Cartão recorrente, PR 2 (dark): `startCheckout`/`previewCheckout` com `method`, a flag
 * `BILLING_CARD_CHECKOUT`, o checkout hospedado SEM `customer` (spike 07/12) e o `pendingCheckout`
 * gravado antes do link. Sem flag/sem `method` nada muda. Legacy/quiet (VIP) intocados. Asaas falso.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import * as billing from "./billing";
import { itemsTotal } from "./lib/checkoutItems.test-helper";
import { FakeAsaas } from "./lib/asaasCardFake.test-helper";
import { assertMatchesReturns } from "./lib/assertMatchesValidator.test-helper";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
let t: TestConvex<typeof schema>;
let asaas: FakeAsaas;
const NOW = Date.UTC(2026, 11, 7, 15); // 07/12/2026 12:00 BRT
const DAY = 86_400_000;
const CNPJ = "11.222.333/0001-81";
type Billing = Doc<"organizations">["billing"];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubEnv("ASAAS_API_KEY", "$aact_test_fake");
  t = convexTest(schema, modules);
  asaas = new FakeAsaas("sandbox.asaas.com");
  asaas.install();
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

const trial = (endsInDays = 20): Billing => ({ status: "trial", plan: "profissional", trialEndsAt: NOW + endsInDays * DAY, updatedAt: NOW });

async function seed(b: Billing | undefined) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org Cartão",
      slug: `org-card-${Math.random().toString(36).slice(2, 8)}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
      ...(b ? { billing: b } : {}),
      createdAt: now,
      updatedAt: now,
    });
    const userId = await ctx.db.insert("users", { email: "dono@acme.com.br" });
    const memberId = await ctx.db.insert("teamMembers", { organizationId, userId, name: "Dono", role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now });
    return { organizationId, userId, memberId };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;
const as = (s: Seed) => t.withIdentity({ subject: `${s.userId}|s1` });
const args = (s: Seed, extra: Record<string, unknown> = {}) => ({
  organizationId: s.organizationId,
  plan: "profissional" as const,
  cycle: "monthly" as const,
  billingName: "Acme Ltda",
  document: CNPJ,
  billingEmail: "financeiro@acme.com.br",
  billingPhone: "11 90000-0000",
  ...extra,
});
const start = (s: Seed, extra: Record<string, unknown> = {}) => as(s).action(api.billing.startCheckout, args(s, extra) as never);
const preview = (s: Seed, extra: Record<string, unknown> = {}) =>
  as(s).query(api.billing.previewCheckout, { organizationId: s.organizationId, plan: "profissional", cycle: "monthly", now: NOW, ...extra } as never);
const subOf = (id: Id<"organizations">) => t.run((ctx) => ctx.db.query("orgSubscriptions").withIndex("by_organization", (q) => q.eq("organizationId", id)).first());
const orgOf = (id: Id<"organizations">) => t.run((ctx) => ctx.db.get(id));

describe("sem flag ou sem method: nada muda (regressão)", () => {
  test("flag ausente e sem method: fatura como hoje, sem /checkouts, sem campos novos na resposta", async () => {
    const s = await seed(trial());
    const out = await start(s);
    expect(out).toEqual({ invoiceUrl: expect.any(String), priceSource: "table" });
    expect(asaas.posted("POST", "/checkouts")).toHaveLength(0);
    expect(asaas.posted("POST", "/subscriptions")).toHaveLength(1);
    expect(asaas.posted("POST", "/subscriptions")[0].body?.billingType).toBe("UNDEFINED");
    const sub = await subOf(s.organizationId);
    expect(sub?.paymentMethod).toBeUndefined();
    expect(sub?.pendingCheckout).toBeUndefined();
    assertMatchesReturns(out, billing.startCheckout);
  });

  test("flag ligada mas sem method: continua fatura (D18) e sem aceite do mensal (D9)", async () => {
    vi.stubEnv("BILLING_CARD_CHECKOUT", "on");
    const s = await seed(trial());
    const out = await start(s);
    expect(out.method).toBeUndefined();
    expect(asaas.posted("POST", "/checkouts")).toHaveLength(0);
  });

  test("flag desligada recusa method:card sem tocar no Asaas; a prévia diz card:false", async () => {
    const s = await seed(trial());
    await expect(start(s, { method: "card" })).rejects.toThrow(/cartão ainda não está disponível/);
    expect(asaas.calls).toHaveLength(0);
    const p = await preview(s);
    expect(p.methods).toEqual({ card: false, invoice: true });
    const pc = await preview(s, { method: "card" });
    expect(pc.refusal).toMatch(/cartão ainda não está disponível/);
    assertMatchesReturns(p, billing.previewCheckout);
    assertMatchesReturns(pc, billing.previewCheckout);
  });

  test("`off` e valor desconhecido = desligado", async () => {
    const s = await seed(trial());
    for (const value of ["off", "true", "orgs:"]) {
      vi.stubEnv("BILLING_CARD_CHECKOUT", value);
      await expect(start(s, { method: "card" })).rejects.toThrow(/cartão ainda não está disponível/);
    }
    expect(asaas.calls).toHaveLength(0);
  });
});

describe("flag orgs:<id> e on", () => {
  test("orgs: libera só as orgs da lista", async () => {
    const a = await seed(trial());
    const b = await seed(trial());
    vi.stubEnv("BILLING_CARD_CHECKOUT", `orgs:${a.organizationId}`);
    expect((await preview(a)).methods?.card).toBe(true);
    expect((await preview(b)).methods?.card).toBe(false);
    await expect(start(b, { method: "card" })).rejects.toThrow(/cartão ainda não está disponível/);
    const out = await start(a, { method: "card" });
    expect(out.checkoutUrl).toMatch(/^https:\/\/sandbox\.asaas\.com\//);
  });

  test("em teste: checkout sem customer, 1ª cobrança HOJE (cobrança imediata, 08/12), preço == prévia, pendente gravado sem assinatura", async () => {
    vi.stubEnv("BILLING_CARD_CHECKOUT", "on");
    const s = await seed(trial(20));
    const p = await preview(s, { method: "card" });
    const out = await start(s, { method: "card" });
    assertMatchesReturns(out, billing.startCheckout);
    const trialDay = "2026-12-07"; // hoje (Brasília), não mais o fim do teste
    expect(out).toMatchObject({ invoiceUrl: null, method: "card", firstChargeOn: trialDay, priceSource: "table" });
    // E2E 09/12: org nova não tem endereço no Asaas, então `customerData` incompleto NÃO vai (o Asaas
    // recusava com 400); a página do Asaas pede os dados. O celular continua gravado para o financeiro.
    expect(asaas.checkouts[0].body).not.toHaveProperty("customerData");
    expect((await subOf(s.organizationId))?.billingPhone).toBe("11900000000");
    expect(p.firstChargeOn).toBe(trialDay);
    const [checkout] = asaas.checkouts;
    expect(out.checkoutUrl).toBe(`https://sandbox.asaas.com/c/${checkout.id}`);
    expect(checkout.body).not.toHaveProperty("customer");
    expect(checkout.body.subscription).toEqual({ cycle: "MONTHLY", nextDueDate: trialDay });
    expect(itemsTotal(checkout.body)).toBe(p.chargeBrl);
    expect(String(checkout.body.externalReference)).toMatch(new RegExp(`^${s.organizationId}:[a-f0-9]{24}$`));
    // Nada de cliente, assinatura ou cobrança criados por nós.
    expect(asaas.posted("POST", "/customers")).toHaveLength(0);
    expect(asaas.posted("POST", "/subscriptions")).toHaveLength(0);
    const sub = await subOf(s.organizationId);
    expect(sub?.providerSubscriptionId).toBeUndefined();
    expect(sub?.paymentMethod).toBeUndefined();
    expect(sub?.pendingCheckoutId).toBe(checkout.id);
    expect(sub?.pendingCheckout).toMatchObject({ checkoutId: checkout.id, kind: "new", plan: "profissional", cycle: "monthly", valueCents: Math.round(p.chargeBrl! * 100), nextDueDate: trialDay, createdAt: NOW, expiresAt: NOW + 60 * 60_000 });
    expect(String(checkout.body.externalReference)).toBe(`${s.organizationId}:${sub?.pendingCheckout?.nonce}`);
    // Status/plano da org não mudam; o link não é gravado em lugar nenhum.
    const org = await orgOf(s.organizationId);
    expect(org?.billing?.status).toBe("trial");
    const dump = await t.run(async (ctx) => JSON.stringify([await ctx.db.query("orgSubscriptions").collect(), await ctx.db.query("auditLogs").collect()]));
    expect(dump).not.toContain("sandbox.asaas.com/c/");
    // 1º passo da conciliação agendado para 5 min.
    const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(jobs.some((j) => j.name.includes("internalReconcileCheckout") && j.scheduledTime === NOW + 5 * 60_000)).toBe(true);
  });

  test("sem teste válido (modo leitura): 1ª cobrança hoje; anual usa o valor anual", async () => {
    vi.stubEnv("BILLING_CARD_CHECKOUT", "on");
    const s = await seed({ status: "read_only", plan: "profissional", trialEndsAt: NOW - DAY, updatedAt: NOW });
    const p = await preview(s, { cycle: "yearly", method: "card" });
    const out = await start(s, { method: "card", cycle: "yearly" });
    expect(out.firstChargeOn).toBe("2026-12-07");
    expect(asaas.checkouts[0].body.subscription).toEqual({ cycle: "YEARLY", nextDueDate: "2026-12-07" });
    expect(itemsTotal(asaas.checkouts[0].body)).toBe(p.chargeBrl);
  });

  test("clicar de novo cria outro checkout (o link não é guardado) e cancela o anterior", async () => {
    vi.stubEnv("BILLING_CARD_CHECKOUT", "on");
    const s = await seed(trial());
    await start(s, { method: "card" });
    vi.setSystemTime(NOW + 61_000);
    await start(s, { method: "card", cycle: "yearly" });
    expect(asaas.checkouts).toHaveLength(2);
    expect(asaas.canceledCheckouts).toEqual([asaas.checkouts[0].id]);
    const sub = await subOf(s.organizationId);
    expect(sub?.pendingCheckoutId).toBe(asaas.checkouts[1].id);
    expect(sub?.pendingCheckout?.cycle).toBe("yearly");
  });

  test("clicar de novo com o anterior PAGO (webhook ainda não chegou) não cria 2ª assinatura: vincula e recusa", async () => {
    vi.stubEnv("BILLING_CARD_CHECKOUT", "on");
    const s = await seed(trial());
    await start(s, { method: "card" });
    const first = asaas.checkouts[0];
    const amount = itemsTotal(first.body);
    asaas.addCardSubscription({ checkoutSession: first.id, value: amount, nextDueDate: "2026-12-27" });
    vi.setSystemTime(NOW + 61_000);
    await expect(start(s, { method: "card", cycle: "yearly" })).rejects.toThrow(/sendo processado/);
    expect(asaas.checkouts).toHaveLength(1);
    expect(asaas.canceledCheckouts).toEqual([]);
    // O anterior foi vinculado na hora (a conferência é o próprio vínculo).
    const sub = await subOf(s.organizationId);
    expect(sub?.paymentMethod).toBe("card");
    expect(sub?.pendingCheckout).toBeUndefined();
  });

  test("fatura com checkout de cartão pendente JÁ pago: recusa e não cria assinatura por fatura", async () => {
    vi.stubEnv("BILLING_CARD_CHECKOUT", "on");
    const s = await seed(trial());
    await start(s, { method: "card" });
    const first = asaas.checkouts[0];
    asaas.addCardSubscription({ checkoutSession: first.id, value: itemsTotal(first.body), nextDueDate: "2026-12-27" });
    vi.setSystemTime(NOW + 61_000);
    await expect(start(s, { method: "invoice", manualPaymentAck: true })).rejects.toThrow(/sendo processado/);
    expect(asaas.posted("POST", "/subscriptions")).toHaveLength(0);
  });

  test("anterior com assinatura divergente (órfã) também recusa; sem assinatura segue", async () => {
    vi.stubEnv("BILLING_CARD_CHECKOUT", "on");
    const s = await seed(trial());
    await start(s, { method: "card" });
    asaas.addCardSubscription({ checkoutSession: asaas.checkouts[0].id, value: 1, nextDueDate: "2026-12-27" });
    vi.setSystemTime(NOW + 61_000);
    await expect(start(s, { method: "card" })).rejects.toThrow(/sendo processado/);
    // API do Asaas fora do ar na conferência: falha fechado.
    asaas.subs.clear();
    asaas.fail.set("GET /subscriptions", 500);
    vi.setSystemTime(NOW + 122_000);
    await expect(start(s, { method: "card" })).rejects.toThrow(/Não foi possível iniciar/);
    expect(asaas.checkouts).toHaveLength(1);
  });

  test("falhou ao gravar o pendente: cancela o checkout recém-criado e não devolve link", async () => {
    vi.stubEnv("BILLING_CARD_CHECKOUT", "on");
    const s = await seed(trial());
    asaas.onCall = async (c) => {
      if (c.method === "POST" && c.path === "/checkouts") {
        // Perdeu o papel de admin no meio do fluxo: a mutation de gravação recusa.
        await t.run((ctx) => ctx.db.patch(s.memberId, { role: "agent" }));
      }
    };
    await expect(start(s, { method: "card" })).rejects.toThrow();
    expect(asaas.canceledCheckouts).toEqual([asaas.checkouts[0].id]);
    expect((await subOf(s.organizationId))?.pendingCheckout).toBeUndefined();
  });

  test("POST /checkouts recusado (400) sem código de documento/e-mail: mensagem genérica, loga só os códigos, nada gravado (E2E 09/12)", async () => {
    vi.stubEnv("BILLING_CARD_CHECKOUT", "on");
    const s = await seed(trial());
    asaas.fail.set("POST /checkouts", 400);
    asaas.failCodes.set("POST /checkouts", ["invalid_object"]);
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(start(s, { method: "card" })).rejects.toThrow("Não conseguimos abrir o pagamento agora. Tente de novo em instantes; se continuar, fale com a gente.");
      const logged = spy.mock.calls.map((c) => c.map(String).join(" ")).join("\n");
      expect(logged).toContain("[billing] checkout: Asaas POST /checkouts: HTTP 400 (status 400) códigos: invalid_object");
      // `description` (e qualquer corpo) nunca vai a log.
      expect(logged).not.toContain("detalhe-sensivel-falso");
      expect(logged).not.toContain("documento e e-mail");
    } finally {
      spy.mockRestore();
    }
    expect((await subOf(s.organizationId))?.pendingCheckout).toBeUndefined();
  });

  test("POST /checkouts recusado (400) com código de documento ou e-mail: pede para conferir documento e e-mail", async () => {
    vi.stubEnv("BILLING_CARD_CHECKOUT", "on");
    const s = await seed(trial());
    asaas.fail.set("POST /checkouts", 400);
    asaas.failCodes.set("POST /checkouts", ["invalid_cpfCnpj"]);
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(start(s, { method: "card" })).rejects.toThrow(/Confira os dados de cobrança \(documento e e-mail\)/);
      asaas.failCodes.set("POST /checkouts", ["invalid_email"]);
      vi.setSystemTime(NOW + 61_000);
      await expect(start(s, { method: "card" })).rejects.toThrow(/documento e e-mail/);
    } finally {
      spy.mockRestore();
    }
  });

  test("falha do POST /checkouts loga rota e status antes da mensagem genérica, sem dados do cliente (E2E 08/12)", async () => {
    vi.stubEnv("BILLING_CARD_CHECKOUT", "on");
    const s = await seed(trial());
    asaas.fail.set("POST /checkouts", 503);
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(start(s, { method: "card" })).rejects.toThrow(/Não foi possível iniciar a cobrança agora/);
      const logged = spy.mock.calls.map((c) => c.map(String).join(" ")).join("\n");
      expect(logged).toContain("[billing] checkout: Asaas POST /checkouts: HTTP 503 (status 503)");
      // Nada do cliente nem do provedor: documento (com ou sem máscara), e-mail, nome, org, link/host, chave.
      for (const secret of [CNPJ, CNPJ.replace(/\D/g, ""), "financeiro@acme.com.br", "Acme Ltda", String(s.organizationId), "asaas.com", "$aact_"]) {
        expect(logged).not.toContain(secret);
      }
    } finally {
      spy.mockRestore();
    }
  });

  test("assinatura anterior por fatura já paga: recusa o cartão (aguarde o processamento)", async () => {
    vi.stubEnv("BILLING_CARD_CHECKOUT", "on");
    const s = await seed(trial());
    await start(s); // fatura (cria assinatura UNDEFINED)
    for (const p of asaas.payments.values()) p.status = "RECEIVED";
    vi.setSystemTime(NOW + 61_000);
    await expect(start(s, { method: "card" })).rejects.toThrow(/sendo processado/);
    expect(asaas.checkouts).toHaveLength(0);
  });

  test("trocar para fatura com checkout de cartão aberto: o pendente sai e o checkout é cancelado", async () => {
    vi.stubEnv("BILLING_CARD_CHECKOUT", "on");
    const s = await seed(trial());
    await start(s, { method: "card" });
    vi.setSystemTime(NOW + 61_000);
    const out = await start(s, { method: "invoice", manualPaymentAck: true });
    expect(out).toMatchObject({ method: "invoice", firstChargeOn: expect.any(String) });
    const sub = await subOf(s.organizationId);
    expect(sub?.pendingCheckout).toBeUndefined();
    expect(sub?.pendingCheckoutId).toBeUndefined();
    expect(asaas.canceledCheckouts).toEqual([asaas.checkouts[0].id]);
  });
});

describe("trava de 60 s no cartão (T1)", () => {
  test("400 do POST /checkouts: a nova tentativa IMEDIATA abre o checkout", async () => {
    vi.stubEnv("BILLING_CARD_CHECKOUT", "on");
    const s = await seed(trial());
    asaas.fail.set("POST /checkouts", 400);
    asaas.failCodes.set("POST /checkouts", ["invalid_object"]);
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(start(s, { method: "card" })).rejects.toThrow();
    } finally {
      spy.mockRestore();
    }
    asaas.fail.clear();
    const out = await start(s, { method: "card" });
    expect(out.checkoutUrl).toContain("/c/");
  });

  test("checkout criado e não gravado: cancelado = trava solta; cancelamento falhou = trava fica", async () => {
    vi.stubEnv("BILLING_CARD_CHECKOUT", "on");
    const loseRole = (s: Seed) => async (c: { method: string; path: string }) => {
      if (c.method === "POST" && c.path === "/checkouts") await t.run((ctx) => ctx.db.patch(s.memberId, { role: "agent" }));
    };
    const ok = await seed(trial());
    asaas.onCall = loseRole(ok);
    await expect(start(ok, { method: "card" })).rejects.toThrow();
    expect((await subOf(ok.organizationId))?.checkoutStartedAt).toBeUndefined();

    const bad = await seed(trial());
    asaas.onCall = loseRole(bad);
    asaas.failIf = (c) => (c.method === "POST" && c.path.endsWith("/cancel") ? { status: 500 } : null);
    await expect(start(bad, { method: "card" })).rejects.toThrow();
    expect((await subOf(bad.organizationId))?.checkoutStartedAt).toBe(NOW);
  });

  test("tempo esgotado no POST /checkouts: a trava fica 60 s", async () => {
    vi.stubEnv("BILLING_CARD_CHECKOUT", "on");
    const s = await seed(trial());
    asaas.networkFail.add("POST /checkouts");
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(start(s, { method: "card" })).rejects.toThrow(/Não foi possível iniciar a cobrança/);
    } finally {
      spy.mockRestore();
    }
    asaas.networkFail.clear();
    await expect(start(s, { method: "card" })).rejects.toThrow(/Já estamos criando a sua assinatura/);
    vi.setSystemTime(NOW + 61_000);
    expect((await start(s, { method: "card" })).checkoutUrl).toBeTruthy();
  });
});

describe("mensal por fatura exige o aceite só com method (D9)", () => {
  test("method:invoice mensal sem aceite recusa antes de qualquer chamada; anual não precisa", async () => {
    const s = await seed(trial());
    await expect(start(s, { method: "invoice" })).rejects.toThrow(/pagar a fatura todo mês/);
    await expect(start(s, { method: "invoice", manualPaymentAck: false })).rejects.toThrow(/pagar a fatura todo mês/);
    expect(asaas.calls).toHaveLength(0);
    const out = await start(s, { method: "invoice", cycle: "yearly" });
    expect(out.method).toBe("invoice");
  });
});

describe("VIP (legacy + quiet) e quiet: cartão self-service recusado (D11)", () => {
  test("org quiet (como as contas VIP) com a flag ligada: cartão indisponível, nenhuma chamada", async () => {
    vi.stubEnv("BILLING_CARD_CHECKOUT", "on");
    const vip = await seed({ status: "legacy", quiet: true, updatedAt: NOW });
    expect((await preview(vip)).methods).toEqual({ card: false, invoice: false });
    await expect(start(vip, { method: "card" })).rejects.toThrow(/fale com a gente/);
    const quietTrial = await seed({ ...trial(), quiet: true } as Billing);
    await expect(start(quietTrial, { method: "card" })).rejects.toThrow(/fale com a gente/);
    expect(asaas.calls).toHaveLength(0);
    expect(await subOf(vip.organizationId)).toBeNull();
    expect((await orgOf(vip.organizationId))?.billing).toMatchObject({ status: "legacy", quiet: true });
  });

  test("modo change da prévia nunca oferece cartão (troca é PR 3)", async () => {
    vi.stubEnv("BILLING_CARD_CHECKOUT", "on");
    const s = await seed({ status: "active", plan: "essencial", updatedAt: NOW });
    expect((await preview(s, { mode: "change" })).methods?.card).toBe(false);
  });
});

describe("P1 (celular) e C1 (canais extras no checkout)", () => {
  test("cartão sem celular ou com celular inválido: recusa antes de qualquer chamada", async () => {
    vi.stubEnv("BILLING_CARD_CHECKOUT", "on");
    const s = await seed(trial());
    await expect(start(s, { method: "card", billingPhone: undefined })).rejects.toThrow(/Informe o celular \(WhatsApp\)/);
    await expect(start(s, { method: "card", billingPhone: "1234" })).rejects.toThrow(/Celular inválido/);
    expect(asaas.calls).toHaveLength(0);
  });

  test("fatura aceita sem celular (opcional); com +55 normaliza e grava", async () => {
    const s = await seed(trial());
    await start(s, { billingPhone: undefined });
    expect((await subOf(s.organizationId))?.billingPhone).toBeUndefined();
    const s2 = await seed(trial());
    await start(s2, { billingPhone: "+55 (11) 90000-0000" });
    expect((await subOf(s2.organizationId))?.billingPhone).toBe("11900000000");
  });

  test("canais extras: preço da prévia = valor do checkout; vale na ativação; acima do teto recusa", async () => {
    vi.stubEnv("BILLING_CARD_CHECKOUT", "on");
    const s = await seed(trial());
    const p = await preview(s, { method: "card", extraChannels: 2 });
    expect(p).toMatchObject({ chargeBrl: 497 + 2 * 79, extraChannels: 2 });
    await start(s, { method: "card", extraChannels: 2 });
    expect(itemsTotal(asaas.checkouts[0].body)).toBe(p.chargeBrl);
    expect((await subOf(s.organizationId))?.addons).toMatchObject({ extraChannels: 2 });
    await expect(start(s, { method: "card", extraChannels: 99 })).rejects.toThrow(/Quantidade de canais inválida/);
    expect((await preview(s, { extraChannels: 1.5 })).refusal).toMatch(/Quantidade de canais inválida/);
  });
});
