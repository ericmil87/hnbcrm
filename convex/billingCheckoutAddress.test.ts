/// <reference types="vite/client" />
/**
 * Endereço de cobrança no checkout de cartão (T3/T4/T5, 09/12/2026): busca de CEP no servidor
 * (`lookupPostalCode`), `startCheckout({billingAddress})` com o endereço completado pelo servidor, rota A
 * do `customerData` (só com todos os campos; cidade só com IBGE), itens separados na página, e o que
 * não muda: fatura, flag desligada, PWA antigo sem endereço, VIP `quiet`. Asaas e ViaCEP falsos.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import * as billing from "./billing";
import { FakeAsaas } from "./lib/asaasCardFake.test-helper";
import { assertMatchesReturns } from "./lib/assertMatchesValidator.test-helper";
import { itemsTotal } from "./lib/checkoutItems.test-helper";
import { ADDRESS_CEP_NOT_FOUND, ADDRESS_NUMBER_INVALID, ADDRESS_STREET_REQUIRED, CEP_RATE_LIMITS } from "./lib/cepLookup";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
let t: TestConvex<typeof schema>;
let asaas: FakeAsaas;
const NOW = Date.UTC(2026, 11, 9, 15);
const DAY = 86_400_000;
const CNPJ = "11.222.333/0001-81";
type Billing = Doc<"organizations">["billing"];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubEnv("ASAAS_API_KEY", "$aact_test_fake");
  vi.stubEnv("BILLING_CARD_CHECKOUT", "on");
  t = convexTest(schema, modules);
  asaas = new FakeAsaas("sandbox.asaas.com");
  asaas.install();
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

const trial = (): Billing => ({ status: "trial", plan: "profissional", trialEndsAt: NOW + 20 * DAY, updatedAt: NOW });

async function seed(b: Billing | undefined = trial()) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org Endereço",
      slug: `org-end-${Math.random().toString(36).slice(2, 8)}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
      ...(b ? { billing: b } : {}),
      createdAt: now,
      updatedAt: now,
    });
    const mk = async (role: "admin" | "agent", email: string) => {
      const userId = await ctx.db.insert("users", { email });
      await ctx.db.insert("teamMembers", { organizationId, userId, name: role, role, type: "human", status: "active", createdAt: now, updatedAt: now });
      return userId;
    };
    return { organizationId, userId: await mk("admin", "dono@acme.com.br"), agentId: await mk("agent", "agente@acme.com.br") };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;
const as = (userId: Id<"users">) => t.withIdentity({ subject: `${userId}|s1` });
const ADDRESS = { postalCode: "01001-000", addressNumber: "100" };
const start = (s: Seed, extra: Record<string, unknown> = {}) =>
  as(s.userId).action(api.billing.startCheckout, {
    organizationId: s.organizationId,
    plan: "essencial",
    cycle: "monthly",
    billingName: "Acme Ltda",
    document: CNPJ,
    billingEmail: "financeiro@acme.com.br",
    billingPhone: "11 90000-0000",
    method: "card",
    ...extra,
  } as never);
const lookup = (s: Seed, postalCode: string, userId = s.userId) => as(userId).action(api.billing.lookupPostalCode, { organizationId: s.organizationId, postalCode });
const subOf = (id: Id<"organizations">) => t.run((ctx) => ctx.db.query("orgSubscriptions").withIndex("by_organization", (q) => q.eq("organizationId", id)).first());
const lastCheckout = () => asaas.checkouts[asaas.checkouts.length - 1].body;

describe("lookupPostalCode (busca de CEP no servidor)", () => {
  test("achou: rua, bairro, cidade, UF e IBGE; CEP geral sem rua; não achou; inválido; fora do ar", async () => {
    const s = await seed();
    const found = await lookup(s, "01001-000");
    assertMatchesReturns(found, billing.lookupPostalCode);
    expect(found).toEqual({ status: "found", postalCode: "01001000", street: "Praça da Sé", province: "Sé", city: "São Paulo", state: "SP", cityCode: "3550308" });
    expect(await lookup(s, "13560-970")).toMatchObject({ status: "found", street: null, province: null, city: "São Carlos" });
    expect(await lookup(s, "99999-999")).toEqual({ status: "not_found" });
    expect(await lookup(s, "123")).toEqual({ status: "invalid" });
    asaas.cepDown = true;
    expect(await lookup(s, "01001000")).toEqual({ status: "unavailable" });
    // Só os 8 dígitos saem para o provedor; nada vai ao Asaas.
    expect(asaas.cepCalls).toEqual(["01001000", "13560970", "99999999", "01001000"]);
    expect(asaas.calls).toHaveLength(0);
  });

  test("RBAC: agente e não-membro recusados, sem chamada externa", async () => {
    const s = await seed();
    const other = await seed();
    await expect(lookup(s, "01001000", s.agentId)).rejects.toThrow();
    await expect(lookup(s, "01001000", other.userId)).rejects.toThrow();
    expect(asaas.cepCalls).toEqual([]);
  });

  test("limite por pessoa: estourou = rate_limited sem chamar o provedor; a janela vira", async () => {
    const s = await seed();
    const perUser = CEP_RATE_LIMITS.find((l) => l.scope === "user")!;
    for (let i = 0; i < perUser.limit; i++) expect((await lookup(s, "01001000")).status).toBe("found");
    expect(await lookup(s, "01001000")).toEqual({ status: "rate_limited" });
    expect(asaas.cepCalls).toHaveLength(perUser.limit);
    vi.setSystemTime(NOW + perUser.windowMs + 1);
    expect((await lookup(s, "01001000")).status).toBe("found");
  });

  test("flag do cartão desligada para a org ou Asaas desligado: unavailable sem chamar o ViaCEP", async () => {
    const s = await seed();
    vi.stubEnv("BILLING_CARD_CHECKOUT", "orgs:outra-org");
    expect(await lookup(s, "01001000")).toEqual({ status: "unavailable" });
    vi.stubEnv("BILLING_CARD_CHECKOUT", "on");
    vi.stubEnv("ASAAS_API_KEY", "");
    expect(await lookup(s, "01001000")).toEqual({ status: "unavailable" });
    expect(asaas.cepCalls).toEqual([]);
    vi.stubEnv("ASAAS_API_KEY", "$aact_test_fake");
    vi.stubEnv("BILLING_CARD_CHECKOUT", `orgs:${s.organizationId}`);
    expect((await lookup(s, "01001000")).status).toBe("found");
  });

  test("M5: flag/Asaas desligados ou CEP inválido não gastam a cota; a autorização vale mesmo assim", async () => {
    const s = await seed();
    const throttleRows = () => t.run((ctx) => ctx.db.query("authEmailThrottle").collect());
    const before = (await throttleRows()).length;
    vi.stubEnv("BILLING_CARD_CHECKOUT", "orgs:outra-org");
    for (let i = 0; i < 30; i++) expect(await lookup(s, "01001000")).toEqual({ status: "unavailable" });
    vi.stubEnv("BILLING_CARD_CHECKOUT", "on");
    for (let i = 0; i < 30; i++) expect(await lookup(s, "123")).toEqual({ status: "invalid" });
    expect((await throttleRows()).length).toBe(before);
    expect((await lookup(s, "01001000")).status).toBe("found");
    // Sem permissão: recusa também no caminho que não gasta cota.
    vi.stubEnv("BILLING_CARD_CHECKOUT", "orgs:outra-org");
    await expect(lookup(s, "01001000", s.agentId)).rejects.toThrow();
    await expect(lookup(s, "123", s.agentId)).rejects.toThrow();
  });

  test("VIP (legacy + quiet): nenhuma chamada externa", async () => {
    const s = await seed({ status: "legacy", quiet: true, updatedAt: NOW } as Billing);
    expect(await lookup(s, "01001000")).toEqual({ status: "unavailable" });
    expect(asaas.cepCalls).toEqual([]);
  });
});

describe("startCheckout com endereço (cartão)", () => {
  test("rota A: customerData completo com o endereço do servidor (cidade = IBGE); endereço gravado; prefill devolve", async () => {
    const s = await seed();
    await start(s, { billingAddress: { ...ADDRESS, complement: "Sala 2" } });
    expect(lastCheckout().customerData).toEqual({
      name: "Acme Ltda", cpfCnpj: "11222333000181", email: "financeiro@acme.com.br", phone: "11900000000",
      address: "Praça da Sé", addressNumber: 100, complement: "Sala 2", postalCode: "01001000", province: "Sé", city: 3550308,
    });
    expect(lastCheckout()).not.toHaveProperty("customer");
    expect((await subOf(s.organizationId))?.billingAddress).toEqual({
      postalCode: "01001000", street: "Praça da Sé", addressNumber: "100", complement: "Sala 2", province: "Sé", city: "São Paulo", state: "SP", cityCode: "3550308",
    });
    expect(await as(s.userId).query(api.billing.getCheckoutPrefill, { organizationId: s.organizationId })).toMatchObject({
      billingPhone: "11900000000",
      billingAddress: { postalCode: "01001000", street: "Praça da Sé", addressNumber: "100", complement: "Sala 2", province: "Sé", city: "São Paulo", state: "SP" },
    });
  });

  test("rua/bairro corrigidos pela pessoa valem; cidade e UF sempre da busca", async () => {
    const s = await seed();
    await start(s, { billingAddress: { ...ADDRESS, street: "Rua Corrigida", province: "Centro" } });
    expect(lastCheckout().customerData).toMatchObject({ address: "Rua Corrigida", province: "Centro", city: 3550308 });
  });

  test("CEP geral: sem rua e bairro recusa antes do Asaas; com eles segue", async () => {
    const s = await seed();
    await expect(start(s, { billingAddress: { postalCode: "13560-970", addressNumber: "10" } })).rejects.toThrow(ADDRESS_STREET_REQUIRED);
    expect(asaas.checkouts).toHaveLength(0);
    await start(s, { billingAddress: { postalCode: "13560-970", addressNumber: "10", street: "Rua A", province: "Centro" } });
    expect(lastCheckout().customerData).toMatchObject({ address: "Rua A", province: "Centro", city: 3548906 });
  });

  test("CEP inexistente e número inválido recusam sem criar checkout", async () => {
    const s = await seed();
    await expect(start(s, { billingAddress: { postalCode: "99999-999", addressNumber: "1" } })).rejects.toThrow(ADDRESS_CEP_NOT_FOUND);
    await expect(start(s, { billingAddress: { postalCode: "01001-000", addressNumber: "12B" } })).rejects.toThrow(ADDRESS_NUMBER_INVALID);
    expect(asaas.checkouts).toHaveLength(0);
    expect(asaas.cepCalls).toEqual(["99999999"]); // o número inválido nem chega à busca
  });

  test("sem número (S/N): endereço gravado, mas o bloco não vai (a página pede o resto)", async () => {
    const s = await seed();
    await start(s, { billingAddress: { postalCode: "01001000", addressNumber: "S/N" } });
    expect(lastCheckout()).not.toHaveProperty("customerData");
    expect((await subOf(s.organizationId))?.billingAddress).toMatchObject({ street: "Praça da Sé" });
    expect((await subOf(s.organizationId))?.billingAddress).not.toHaveProperty("addressNumber");
  });

  test("busca fora do ar: o checkout abre sem o bloco e nada de endereço é gravado (nunca bloqueia a venda)", async () => {
    const s = await seed();
    asaas.cepDown = true;
    const out = await start(s, { billingAddress: ADDRESS });
    expect(out.checkoutUrl).toBeTruthy();
    expect(lastCheckout()).not.toHaveProperty("customerData");
    expect((await subOf(s.organizationId))?.billingAddress).toBeUndefined();
  });

  test("sem billingAddress (PWA antigo): como antes, sem bloco e sem customer", async () => {
    const s = await seed();
    await start(s);
    expect(lastCheckout()).not.toHaveProperty("customerData");
    expect(lastCheckout()).not.toHaveProperty("customer");
    expect(asaas.cepCalls).toEqual([]);
  });

  test("Asaas recusa o bloco (400): tenta sem ele, abre, e o endereço fica gravado para a próxima", async () => {
    const s = await seed();
    asaas.failIf = (c) => (c.method === "POST" && c.path === "/checkouts" && c.body && "customerData" in c.body ? { status: 400, descriptions: ["O campo cpfCnpj é inválido."] } : null);
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect((await start(s, { billingAddress: ADDRESS })).checkoutUrl).toBeTruthy();
    } finally {
      spy.mockRestore();
    }
    expect(asaas.checkouts).toHaveLength(1);
    expect(asaas.checkouts[0].body).not.toHaveProperty("customerData");
    expect((await subOf(s.organizationId))?.billingAddress).toMatchObject({ postalCode: "01001000" });
  });

  test("itens separados: Essencial + 1 canal + Grupos = três linhas e soma = valor gravado no pendente", async () => {
    const s = await seed();
    await start(s, { groupsAddon: true, extraChannels: 1, billingAddress: ADDRESS });
    const items = lastCheckout().items as Array<{ name: string; value: number }>;
    expect(items.map((i) => [i.name, i.value])).toEqual([
      ["HNBCRM Essencial", 197],
      ["1 canal extra", 79],
      ["Grupos com IA", 99],
    ]);
    expect(itemsTotal(lastCheckout())).toBe(375);
    expect((await subOf(s.organizationId))?.pendingCheckout?.valueCents).toBe(37_500);
  });
});

describe("o que não muda", () => {
  test("fatura com billingAddress: ignorado (nenhuma busca, nada gravado)", async () => {
    const s = await seed();
    await start(s, { method: "invoice", manualPaymentAck: true, billingAddress: ADDRESS });
    expect(asaas.cepCalls).toEqual([]);
    expect((await subOf(s.organizationId))?.billingAddress).toBeUndefined();
  });

  test("flag desligada: cartão recusado antes da busca", async () => {
    vi.stubEnv("BILLING_CARD_CHECKOUT", "");
    const s = await seed();
    await expect(start(s, { billingAddress: ADDRESS })).rejects.toThrow(/ainda não está disponível/);
    expect(asaas.cepCalls).toEqual([]);
  });

  test("VIP (legacy + quiet): cartão recusado, sem busca e sem Asaas", async () => {
    const s = await seed({ status: "legacy", quiet: true, updatedAt: NOW } as Billing);
    await expect(start(s, { billingAddress: ADDRESS })).rejects.toThrow(/fale com a gente/);
    expect(asaas.cepCalls).toEqual([]);
    expect(asaas.calls).toHaveLength(0);
  });
});
