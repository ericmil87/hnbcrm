/// <reference types="vite/client" />
/**
 * Perfil do catálogo: vocabulário por empresa, modelos prontos, sugestões do
 * catálogo, cobertura, gravação em lote, "Gerar perfil com IA" e a busca que
 * passou a ler os valores dos atributos.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { normalizeProduct } from "./lib/catalog";
import { DEFAULT_PERMISSIONS } from "./lib/permissions";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("OPENROUTER_API_KEY", "sk-or-test-000000");
  vi.stubEnv("OPENCODE_GO_API", "sk-test-fake-key-000000");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const NOITE = normalizeProduct({
  code: "P1",
  name: "Perfume Noir",
  description: "Fragrância amadeirada e intensa, ideal para a noite.",
  priceCents: 19000,
  attributes: [{ name: "Volume", value: "100ml" }],
});
const DIA = normalizeProduct({ code: "P2", name: "Colônia Fresh", description: "Cítrica e leve para o dia a dia.", priceCents: 9000 });

async function seed(t: TestConvex<typeof schema>, opts: { catalog?: boolean; ai?: boolean } = {}) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Perfumaria",
      slug: `perfumaria-${Math.random()}`,
      settings: {
        timezone: "America/Sao_Paulo",
        currency: "BRL",
        modules: { catalog: opts.catalog ?? true },
        ...(opts.ai === false ? {} : { aiConfig: { enabled: true, autoAssign: false, handoffThreshold: 0.8 } }),
      },
      createdAt: now,
      updatedAt: now,
    });
    const member = async (name: string, role: "admin" | "agent", permissions?: Record<string, string>) => {
      const userId = await ctx.db.insert("users", { email: `${name}@loja.test` });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId, name, role, type: "human", status: "active",
        ...(permissions ? { permissions: permissions as never } : {}),
        createdAt: now, updatedAt: now,
      });
      return { userId, memberId };
    };
    const admin = await member("Ana", "admin");
    const seller = await member("Bia", "agent", { ...DEFAULT_PERMISSIONS.agent });
    if (opts.ai !== false) {
      const org = (await ctx.db.get(organizationId))!;
      await ctx.db.patch(organizationId, {
        settings: { ...org.settings, aiConfig: { ...org.settings.aiConfig!, lgpdAck: { acceptedAt: now, acceptedBy: admin.memberId } } },
      });
    }
    const p1 = await ctx.db.insert("catalogItems", { organizationId, scopeKey: "team", ...NOITE, createdAt: now, updatedAt: now });
    const p2 = await ctx.db.insert("catalogItems", { organizationId, scopeKey: "team", ...DIA, createdAt: now, updatedAt: now });
    return { organizationId, admin, seller, p1, p2 };
  });
}

type Seed = Awaited<ReturnType<typeof seed>>;
const as = (t: TestConvex<typeof schema>, who: { userId: Id<"users"> }) => t.withIdentity({ subject: `${who.userId}|s1` });

const OCASIAO = {
  name: "Ocasião",
  multi: true,
  values: [{ value: "dia" }, { value: "noite", synonyms: ["balada"] }, { value: "academia" }],
};

describe("vocabulário", () => {
  test("cria, altera, recusa repetido e quem não configura; apagar não mexe nos produtos", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const admin = as(t, s.admin);
    const id = await admin.mutation(api.catalogProfile.saveTrait, { organizationId: s.organizationId, ...OCASIAO });
    await expect(admin.mutation(api.catalogProfile.saveTrait, { organizationId: s.organizationId, ...OCASIAO, name: "ocasiao" })).rejects.toThrow(
      "Já existe",
    );
    await expect(as(t, s.seller).mutation(api.catalogProfile.saveTrait, { organizationId: s.organizationId, ...OCASIAO, name: "Outra" })).rejects.toThrow();
    await admin.mutation(api.catalogProfile.saveTrait, { organizationId: s.organizationId, traitId: id, ...OCASIAO, multi: false });
    const listed = await as(t, s.seller).query(api.catalogProfile.listTraits, { organizationId: s.organizationId });
    expect(listed.map((x) => [x.name, x.key, x.multi, x.values.length])).toEqual([["Ocasião", "ocasiao", false, 3]]);

    await admin.mutation(api.catalogProfile.removeTrait, { traitId: id });
    expect(await admin.query(api.catalogProfile.listTraits, { organizationId: s.organizationId })).toEqual([]);
    const audits = await t.run(async (ctx) => (await ctx.db.query("auditLogs").collect()).filter((a) => a.entityType === "catalogProfileTrait"));
    expect(audits).toHaveLength(3);
  });

  test("modelo pronto soma sem duplicar; sugestões vêm dos atributos já usados", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const admin = as(t, s.admin);
    expect(await admin.mutation(api.catalogProfile.applyTemplate, { organizationId: s.organizationId, templateId: "perfumaria" })).toEqual({
      added: 4,
      extended: 0,
    });
    expect(await admin.mutation(api.catalogProfile.applyTemplate, { organizationId: s.organizationId, templateId: "perfumaria" })).toEqual({
      added: 0,
      extended: 0,
    });
    const suggestions = await admin.query(api.catalogProfile.suggestTraitsFromCatalog, { organizationId: s.organizationId });
    expect(suggestions.suggestions).toEqual([{ name: "Volume", products: 1, exists: false, values: [{ value: "100ml", count: 1 }] }]);
  });

  test("módulo desligado: leitura vazia e escrita recusada; outra organização não enxerga", async () => {
    const t = convexTest(schema, modules);
    const off = await seed(t, { catalog: false });
    expect(await as(t, off.admin).query(api.catalogProfile.listTraits, { organizationId: off.organizationId })).toEqual([]);
    await expect(as(t, off.admin).mutation(api.catalogProfile.saveTrait, { organizationId: off.organizationId, ...OCASIAO })).rejects.toThrow();
    const s = await seed(t);
    await as(t, s.admin).mutation(api.catalogProfile.saveTrait, { organizationId: s.organizationId, ...OCASIAO });
    await expect(as(t, off.admin).query(api.catalogProfile.listTraits, { organizationId: s.organizationId })).rejects.toThrow();
  });
});

describe("perfil nos produtos", () => {
  async function withVocabulary(t: TestConvex<typeof schema>, s: Seed) {
    await as(t, s.admin).mutation(api.catalogProfile.applyTemplate, { organizationId: s.organizationId, templateId: "perfumaria" });
  }

  test("grava trocando ou somando, mantém atributos livres, entra na busca e na cobertura", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await withVocabulary(t, s);
    const admin = as(t, s.admin);
    const result = await admin.mutation(api.catalog.applyProfiles, {
      organizationId: s.organizationId,
      mode: "replace",
      items: [{ productId: s.p1, profile: [{ key: "ocasiao", values: ["balada"] }, { key: "familia olfativa", values: ["amadeirado", "praia"] }] }],
    });
    expect(result).toEqual({ updated: 1, unchanged: 0, errors: [] });
    await admin.mutation(api.catalog.applyProfiles, {
      organizationId: s.organizationId,
      mode: "add",
      items: [{ productId: s.p1, profile: [{ key: "ocasiao", values: ["encontro"] }] }],
    });
    const p1 = await t.run(async (ctx) => (await ctx.db.get(s.p1))!);
    expect(p1.attributes).toEqual([
      { name: "Volume", value: "100ml" },
      { name: "Família olfativa", value: "amadeirado" },
      { name: "Ocasião", value: "noite; encontro" },
    ]);
    // Os valores (não os nomes) entram na busca.
    expect(p1.searchText).toContain("amadeirado");
    expect(p1.searchText).not.toContain("familia");
    const found = await admin.query(api.catalog.searchProducts, { organizationId: s.organizationId, query: "amadeirado" });
    expect(found.map((r: { product: { code: string } }) => r.product.code)).toEqual(["P1"]);
    expect(await admin.query(api.catalogProfile.profileCoverage, { organizationId: s.organizationId })).toEqual({
      withProfile: 1,
      total: 2,
      partial: false,
    });
    const rows = await admin.query(api.catalog.listProductRows, { organizationId: s.organizationId, paginationOpts: { numItems: 10, cursor: null } });
    expect(rows.page.map((r) => [r.code, r.profileKeys])).toEqual([
      ["P2", []],
      ["P1", ["familia olfativa", "ocasiao"]],
    ]);
  });

  test("sem vocabulário, quem não configura ou produto de outra organização: nada muda", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const other = await seed(t);
    const args = { organizationId: s.organizationId, mode: "replace" as const, items: [{ productId: s.p1, profile: [{ key: "ocasiao", values: ["dia"] }] }] };
    await expect(as(t, s.admin).mutation(api.catalog.applyProfiles, args)).rejects.toThrow("características");
    await withVocabulary(t, s);
    await expect(as(t, s.seller).mutation(api.catalog.applyProfiles, args)).rejects.toThrow();
    expect(
      await as(t, s.admin).mutation(api.catalog.applyProfiles, { ...args, items: [{ productId: other.p1, profile: [{ key: "ocasiao", values: ["dia"] }] }] }),
    ).toEqual({ updated: 0, unchanged: 0, errors: [] });
  });

  test("backfill recalcula o texto de busca: prévia não grava, execução só regrava o que mudou", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    // Simula um produto gravado antes de a busca ler os atributos.
    await t.run(async (ctx) => ctx.db.patch(s.p1, { searchText: "p1 perfume noir" }));
    const dry = await t.mutation(internal.opsCatalog.internalBackfillCatalogSearchText, { organizationId: s.organizationId });
    expect(dry).toMatchObject({ dryRun: true, scanned: 2, wouldWrite: 1, written: 0 });
    expect((await t.run(async (ctx) => (await ctx.db.get(s.p1))!)).searchText).toBe("p1 perfume noir");
    const real = await t.mutation(internal.opsCatalog.internalBackfillCatalogSearchText, { organizationId: s.organizationId, dryRun: false });
    expect(real).toMatchObject({ written: 1 });
    expect((await t.run(async (ctx) => (await ctx.db.get(s.p1))!)).searchText).toContain("100ml");
  });
});

describe("Gerar perfil com IA", () => {
  const stubModel = (reply: unknown) => {
    const calls: { messages: { role: string; content: string }[] }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown, init?: unknown) => {
        if (!String(input).includes("/chat/completions")) throw new Error(`fetch inesperado: ${String(input)}`);
        calls.push(JSON.parse((init as { body: string }).body));
        return new Response(
          JSON.stringify({
            choices: [{ message: { role: "assistant", content: JSON.stringify(reply) }, finish_reason: "stop" }],
            usage: { prompt_tokens: 80, completion_tokens: 20 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }),
    );
    return calls;
  };

  test("sugere só valores do vocabulário, não grava nada e registra o custo", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await as(t, s.admin).mutation(api.catalogProfile.applyTemplate, { organizationId: s.organizationId, templateId: "perfumaria" });
    const calls = stubModel({
      produtos: [
        { codigo: "P1", perfil: { "Ocasião": ["noite", "praia"], "Família olfativa": ["amadeirado"], Intensidade: ["forte", "suave"] } },
        { codigo: "P2", perfil: { "Ocasião": ["dia"], Cor: ["azul"] } },
      ],
    });
    const before = await t.run(async (ctx) => (await ctx.db.get(s.p1))!.attributes);
    const result = await as(t, s.admin).action(api.catalogProfileAi.suggestProfiles, { organizationId: s.organizationId, productIds: [s.p1, s.p2] });
    expect(result.failed).toBe(0);
    expect(result.suggestions.map((x) => [x.name, x.profile])).toEqual([
      ["Perfume Noir", [{ key: "ocasiao", values: ["noite"] }, { key: "familia olfativa", values: ["amadeirado"] }, { key: "intensidade", values: ["marcante"] }]],
      ["Colônia Fresh", [{ key: "ocasiao", values: ["dia"] }]],
    ]);
    // O texto do produto vai dentro do envelope de dado não confiável.
    expect(calls[0].messages[1].content).toContain('<crm_data untrusted="true">');
    expect(calls[0].messages[0].content).toContain("Família olfativa: amadeirado");
    expect(await t.run(async (ctx) => (await ctx.db.get(s.p1))!.attributes)).toEqual(before);
    const runs = await t.run(async (ctx) => ctx.db.query("agentRuns").collect());
    expect(runs.map((r) => [r.kind, r.status])).toEqual([["catalog_profile", "done"]]);
  });

  test("recusa sem IA ativa, sem vocabulário e para quem não configura", async () => {
    const t = convexTest(schema, modules);
    stubModel({ produtos: [] });
    const noAi = await seed(t, { ai: false });
    await as(t, noAi.admin).mutation(api.catalogProfile.applyTemplate, { organizationId: noAi.organizationId, templateId: "perfumaria" });
    await expect(as(t, noAi.admin).action(api.catalogProfileAi.suggestProfiles, { organizationId: noAi.organizationId, productIds: [noAi.p1] })).rejects.toThrow(
      "Ative a IA",
    );
    const s = await seed(t);
    await expect(as(t, s.admin).action(api.catalogProfileAi.suggestProfiles, { organizationId: s.organizationId, productIds: [s.p1] })).rejects.toThrow(
      "características",
    );
    await expect(as(t, s.seller).action(api.catalogProfileAi.suggestProfiles, { organizationId: s.organizationId, productIds: [s.p1] })).rejects.toThrow();
  });
});

describe("perfil: extensão Loja desligada", () => {
  test("leituras vazias; vocabulário e IA recusados, sem gravar", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const admin = as(t, s.admin);
    const { organizationId } = s;
    const traitId = await admin.mutation(api.catalogProfile.saveTrait, { organizationId, ...OCASIAO });
    await t.run(async (ctx) => {
      const org = (await ctx.db.get(organizationId))!;
      await ctx.db.patch(organizationId, { settings: { ...org.settings, catalog: { extensions: { shop: false } } } });
    });
    expect(await admin.query(api.catalogProfile.listTraits, { organizationId })).toEqual([]);
    expect(await admin.query(api.catalogProfile.suggestTraitsFromCatalog, { organizationId })).toEqual({ scanned: 0, partial: false, suggestions: [] });
    expect(await admin.query(api.catalogProfile.profileCoverage, { organizationId })).toEqual({ withProfile: 0, total: 0, partial: false });
    const off = "A extensão Loja está desligada nesta organização.";
    await expect(admin.mutation(api.catalogProfile.saveTrait, { organizationId, ...OCASIAO, name: "Outra" })).rejects.toThrow(off);
    await expect(admin.mutation(api.catalogProfile.removeTrait, { traitId })).rejects.toThrow(off);
    await expect(admin.mutation(api.catalogProfile.reorderTraits, { organizationId, traitIds: [traitId] })).rejects.toThrow(off);
    await expect(admin.mutation(api.catalogProfile.applyTemplate, { organizationId, templateId: "perfumaria" })).rejects.toThrow(off);
    await expect(admin.action(api.catalogProfileAi.suggestProfiles, { organizationId, productIds: [s.p1] })).rejects.toThrow(off);
    const profile = [{ key: "ocasiao", values: ["dia"] }];
    const before = await t.run((ctx) => ctx.db.get(s.p1));
    await expect(admin.mutation(api.catalog.applyProfiles, { organizationId, mode: "add", items: [{ productId: s.p1, profile }] })).rejects.toThrow(off);
    expect(await t.run((ctx) => ctx.db.get(s.p1))).toEqual(before);
    expect(await t.run((ctx) => ctx.db.query("catalogProfileTraits").collect())).toHaveLength(1);
  });
});
