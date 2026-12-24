/// <reference types="vite/client" />
/** Produtos que combinam: regras, escolha pelo sistema, permissões e organização. */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { normalizeProduct } from "./lib/catalog";
import { containsWords, normalizePairing, ruleApplies, suggestionsFor } from "./lib/catalogPairing";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("lib/catalogPairing", () => {
  test("a regra casa palavras inteiras, com plural simples e sem acento", () => {
    expect(containsWords("Ceras Depilatórias", "cera")).toBe(true);
    expect(containsWords("Hidratante CeraViva", "cera")).toBe(false);
    expect(containsWords("Pó Descolorante 300g", "po descolorante")).toBe(true);
    expect(containsWords("qualquer", "  ")).toBe(false);
  });

  test("valida a regra e junta ofertas sem repetir", () => {
    expect(() => normalizePairing({ trigger: " ", suggestions: [{ kind: "search", term: "x" }] })).toThrow(/produtos/);
    expect(() => normalizePairing({ trigger: "cera", suggestions: [{ kind: "search", term: " " }] })).toThrow(/pelo menos um/);
    const rule = normalizePairing({ trigger: " cera ", suggestions: [{ kind: "search", term: "Lenço" }, { kind: "search", term: "lenço" }] });
    expect(rule).toEqual({ trigger: "cera", suggestions: [{ kind: "search", term: "Lenço" }], active: true });
    const off = { ...rule, trigger: "confete", active: false };
    expect(suggestionsFor([rule, off], [{ name: "Cera Confete", tags: [] }])).toHaveLength(1);
    expect(suggestionsFor([rule], [{ name: "Base", tags: [] }])).toEqual([]);
  });

  test("gatilho por característica casa pelo perfil do produto, não pelas palavras do nome", () => {
    const perfume = { name: "Perfume Noite Estrelada", tags: [], attributes: [{ name: "Ocasião", value: "dia; Noites" }] };
    expect(ruleApplies("Ocasião: noite", perfume)).toBe(true);
    expect(ruleApplies("ocasiao: dia", perfume)).toBe(true);
    expect(ruleApplies("Ocasião: academia", perfume)).toBe(false);
    // O nome tem "Noite", mas sem o atributo a regra por característica não vale.
    expect(ruleApplies("Ocasião: noite", { name: "Perfume Noite", tags: [] })).toBe(false);
    // Gatilho comum continua casando por palavras.
    expect(ruleApplies("perfume", perfume)).toBe(true);
  });
});

async function seed(t: TestConvex<typeof schema>, slug: string) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: slug, slug, settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { catalog: true } }, createdAt: now, updatedAt: now,
    });
    const member = async (role: "admin" | "agent") => {
      const userId = await ctx.db.insert("users", { email: `${role}@${slug}.test` });
      await ctx.db.insert("teamMembers", { organizationId, userId, name: role, role, type: "human", status: "active", createdAt: now, updatedAt: now });
      return userId;
    };
    for (const [code, name, availability, visible] of [
      ["C1", "Cera Confete", "available", true],
      ["L1", "Lenço Depilatório", "available", true],
      ["L2", "Lenço Demaquilante", "available", true],
      ["G1", "Gel Pós Depilação", "unavailable", true],
      ["G2", "Gel Pós Depilação Oculto", "available", false],
      ["E1", "Espátula de Madeira", "available", true],
    ] as const) {
      const product = normalizeProduct({ code, name, priceCents: 1000, availability, visible });
      await ctx.db.insert("catalogItems", { organizationId, scopeKey: "team", ...product, createdAt: now, updatedAt: now });
    }
    return { organizationId, admin: await member("admin"), agent: await member("agent") };
  });
}

const as = (t: TestConvex<typeof schema>, userId: string) => t.withIdentity({ subject: `${userId}|s1` });
const suggestions = [
  { kind: "search" as const, term: "lenço depilatório" },
  { kind: "search" as const, term: "gel pós depilação" },
  { kind: "product" as const, code: "E1" },
];

describe("catalogPairings", () => {
  test("a busca do atendente traz só complementos visíveis, disponíveis e do tipo certo", async () => {
    const t = convexTest(schema, modules);
    const { organizationId, admin } = await seed(t, "loja");
    const id = await as(t, admin).mutation(api.catalogPairings.savePairing, { organizationId, trigger: "cera", suggestions });
    const search = () => t.query(internal.catalog.internalSearchForAttendant, { organizationId, query: "cera confete" });
    expect((await search()).pairs.map((g) => [g.label, g.products.map((p) => p.code)])).toEqual([
      ["lenço depilatório", ["L1"]],
      ["Espátula de Madeira", ["E1"]],
    ]);
    const preview = await as(t, admin).query(api.catalogPairings.previewPairing, { organizationId, trigger: "cera", suggestions });
    expect(preview.matching).toBe(1);

    const now = Date.UTC(2027, 0, 10);
    await t.run(async (ctx) => {
      const item = (await ctx.db.query("catalogItems").collect()).find((p) => p.code === "E1")!;
      await ctx.db.patch(item._id, { scheduledPrices: [{ priceCents: 700, startsAt: now }] });
    });
    const price = async (at?: number) =>
      (await as(t, admin).query(api.catalogPairings.previewPairing, { organizationId, trigger: "cera", suggestions, now: at }))
        .groups.find((g) => g.label === "Espátula de Madeira")!.products[0].priceCents;
    expect([await price(now), await price(now - 1), await price()]).toEqual([700, 1000, 1000]);
    await expect(price(5)).rejects.toThrow(/Data inválida/);
    await as(t, admin).mutation(api.catalogPairings.savePairing, { organizationId, pairingId: id, trigger: "cera", suggestions, active: false });
    expect((await search()).pairs).toEqual([]);
  });

  test("oferta por código: aceita o automático com sufixo no limite do cadastro; termo e código maior, não", async () => {
    const t = convexTest(schema, modules);
    const { organizationId, admin } = await seed(t, "loja");
    const save = (suggestion: { kind: "product"; code: string } | { kind: "search"; term: string }) =>
      as(t, admin).mutation(api.catalogPairings.savePairing, { organizationId, trigger: "cera", suggestions: [suggestion] });
    const code = `auto:${"a".repeat(75)}~k3x9pa`;
    expect(normalizeProduct({ code, name: "x", priceCents: 1 }).code).toBe(code);
    await save({ kind: "product", code });
    await expect(save({ kind: "product", code: `auto:${"a".repeat(76)}~k3x9pa` })).rejects.toThrow(/no máximo/);
    await expect(save({ kind: "product", code: "B".repeat(81) })).rejects.toThrow("Use no máximo 80 caracteres");
    await expect(save({ kind: "search", term: "b".repeat(81) })).rejects.toThrow("Use no máximo 80 caracteres");
  });

  test("código do item muda: a combinação acompanha, não oferece o de gestão nem passa para quem herda o código antigo", async () => {
    const t = convexTest(schema, modules);
    const { organizationId, admin } = await seed(t, "loja");
    const other = await seed(t, "outra");
    const me = as(t, admin);
    const create = () => me.mutation(api.catalog.createProduct, { organizationId, product: { name: "Pinça X", priceCents: 1000 } });
    const scope = (id: Id<"catalogItems">, visibility: "team" | "admins") =>
      me.mutation(api.catalog.bulkUpdateProducts, { organizationId, productIds: [id], change: { kind: "scope", visibility } });
    const codeOf = async (id: Id<"catalogItems">) => (await t.run((ctx) => ctx.db.get(id)))!.code;
    const id = await create();
    const rule = { trigger: "cera", suggestions: [{ kind: "product" as const, code: await codeOf(id) }, { kind: "product" as const, code: "E1" }] };
    const pairingId = await me.mutation(api.catalogPairings.savePairing, { organizationId, ...rule });
    const theirs = await as(t, other.admin).mutation(api.catalogPairings.savePairing, { organizationId: other.organizationId, ...rule });
    const cited = async (rowId = pairingId) => (await t.run((ctx) => ctx.db.get(rowId)))!.suggestions.map((s) => (s.kind === "product" ? s.code : s.term));
    const offered = async () =>
      (await t.query(internal.catalog.internalSearchForAttendant, { organizationId, query: "cera confete" })).pairs.flatMap((g) => g.products.map((p) => p.code));
    expect(await offered()).toEqual(["auto:pinca-x", "E1"]);

    await scope(id, "admins");
    expect(await codeOf(id)).toMatch(/^auto:pinca-x~[a-z]/);
    expect(await cited()).toEqual([await codeOf(id), "E1"]);
    // Outro item de mesmo nome herda o código puro e não entra na combinação do primeiro.
    await t.run((ctx) =>
      ctx.db.insert("catalogItems", { organizationId, scopeKey: "team", ...normalizeProduct({ code: "auto:pinca-x", name: "Pinça X", priceCents: 1 }), createdAt: 1, updatedAt: 1 }),
    );
    expect(await offered()).toEqual(["E1"]);

    await scope(id, "team");
    expect(await offered()).toEqual([await codeOf(id), "E1"]);
    // Código trocado na ficha também.
    await me.mutation(api.catalog.updateProduct, { organizationId, productId: id, product: { code: "PIN-1", name: "Pinça X", priceCents: 1000 } });
    expect(await cited()).toEqual(["PIN-1", "E1"]);
    expect(await cited(theirs)).toEqual(["auto:pinca-x", "E1"]);
  });

  test("só quem gerencia altera; outra organização não vê nem mexe", async () => {
    const t = convexTest(schema, modules);
    const a = await seed(t, "loja-a");
    const b = await seed(t, "loja-b");
    const args = { organizationId: a.organizationId, trigger: "cera", suggestions };
    await expect(as(t, a.agent).mutation(api.catalogPairings.savePairing, args)).rejects.toThrow(/não tem permissão/);
    const id: Id<"catalogPairings"> = await as(t, a.admin).mutation(api.catalogPairings.savePairing, args);
    expect(await as(t, a.agent).query(api.catalogPairings.listPairings, { organizationId: a.organizationId })).toHaveLength(1);
    expect(await as(t, b.admin).query(api.catalogPairings.listPairings, { organizationId: b.organizationId })).toEqual([]);
    await expect(
      as(t, b.admin).mutation(api.catalogPairings.removePairing, { organizationId: b.organizationId, pairingId: id }),
    ).rejects.toThrow(/não encontrada/);
    expect((await t.query(internal.catalog.internalSearchForAttendant, { organizationId: b.organizationId, query: "cera" })).pairs).toEqual([]);
    await as(t, a.admin).mutation(api.catalogPairings.removePairing, { organizationId: a.organizationId, pairingId: id });
  });
});

describe("catalogPairings: extensão Loja desligada", () => {
  test("lista e prévia vazias; gravar e excluir recusados", async () => {
    const t = convexTest(schema, modules);
    const { organizationId, admin } = await seed(t, "loja");
    const me = as(t, admin);
    const pairingId = await me.mutation(api.catalogPairings.savePairing, { organizationId, trigger: "cera", suggestions });
    await t.run(async (ctx) => {
      const org = (await ctx.db.get(organizationId))!;
      await ctx.db.patch(organizationId, { settings: { ...org.settings, catalog: { released: true } } });
    });
    expect(await me.query(api.catalogPairings.listPairings, { organizationId })).toEqual([]);
    expect(await me.query(api.catalogPairings.previewPairing, { organizationId, trigger: "cera", suggestions })).toEqual({ matching: 0, examples: [], groups: [] });
    const off = "A extensão Loja está desligada nesta organização.";
    await expect(me.mutation(api.catalogPairings.savePairing, { organizationId, trigger: "gel", suggestions })).rejects.toThrow(off);
    await expect(me.mutation(api.catalogPairings.removePairing, { organizationId, pairingId })).rejects.toThrow(off);
    expect(await t.run((ctx) => ctx.db.query("catalogPairings").collect())).toHaveLength(1);
  });
});
