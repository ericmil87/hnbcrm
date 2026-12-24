// @vitest-environment node
/// <reference types="vite/client" />
/**
 * Vocabulário da busca e total de itens (`lib/catalogWords.ts`): acompanham toda escrita, não guardam palavra de item de
 * gestão, e a organização sem eles continua buscando (sem correção).
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { closestWords, normalizeProduct } from "./lib/catalog";
import { ITEM_LIMIT_REACHED, openItemWrites } from "./lib/catalogItemStore";
import { scopeFields } from "./lib/catalogScope";
import { MAX_ITEMS_PER_ORG } from "./lib/catalogTypes";
import { correctableWords, countedAsFor, MAX_WORD_LENGTH, MAX_WORDS_PER_BUCKET } from "./lib/catalogWords";
import schema from "./schema";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

let t: TestConvex<typeof schema>;
beforeEach(() => {
  vi.useFakeTimers();
  t = convexTest(schema, modules);
});
afterEach(() => vi.useRealTimers());

async function seed(slug = "loja") {
  const s = await t.run(async (ctx) => {
    const at = { createdAt: 1, updatedAt: 1 };
    const organizationId = await ctx.db.insert("organizations", {
      name: slug, slug, settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { catalog: true } }, ...at,
    });
    const member = async (role: "admin" | "agent") => {
      const userId = await ctx.db.insert("users", { email: `${role}@${slug}.test` });
      const memberId = await ctx.db.insert("teamMembers", { organizationId, userId, name: role, role, type: "human", status: "active", ...at });
      return { userId, memberId };
    };
    return { organizationId, admin: await member("admin"), agent: await member("agent") };
  });
  const as = (who: "admin" | "agent") => t.withIdentity({ subject: `${s[who].userId}|s1` });
  return { org: { organizationId: s.organizationId }, ownerId: s.agent.memberId, admin: as("admin"), agent: as("agent") };
}
type Seed = Awaited<ReturnType<typeof seed>>;

type Vocabulary = { visible: Record<string, number>; hidden: Record<string, number>; items: number };

async function stored(organizationId: Id<"organizations">): Promise<Vocabulary> {
  return await t.run(async (ctx) => {
    const out: Vocabulary = { visible: {}, hidden: {}, items: 0 };
    for (const row of await ctx.db.query("catalogWords").collect()) {
      if (row.organizationId !== organizationId) continue;
      expect(row.words).toEqual([...row.words].sort());
      expect(row.words.every((w) => w.length === row.length)).toBe(true);
      row.words.forEach((w, i) => (out[row.scope][w] = row.counts[i]));
    }
    const totals = (await ctx.db.query("catalogTotals").collect()).filter((r) => r.organizationId === organizationId);
    expect(totals.length).toBeLessThanOrEqual(1);
    out.items = totals[0]?.items ?? 0;
    return out;
  });
}

/** O que deveria estar gravado, calculado do zero a partir dos itens. */
function recount(items: Doc<"catalogItems">[]): Vocabulary {
  const out: Vocabulary = { visible: {}, hidden: {}, items: items.length };
  for (const item of items) {
    const as = countedAsFor(item);
    expect(item.countedAs, item.code).toBe(as);
    if (as === "management") continue;
    for (const w of correctableWords(item.searchText)) out[as][w] = (out[as][w] ?? 0) + 1;
  }
  return out;
}
const itemsOf = (s: Seed) =>
  t.run(async (ctx) => (await ctx.db.query("catalogItems").collect()).filter((i) => i.organizationId === s.org.organizationId));

async function expectInStep(s: Seed): Promise<Vocabulary> {
  const vocabulary = await stored(s.org.organizationId);
  expect(vocabulary).toEqual(recount(await itemsOf(s)));
  return vocabulary;
}

const rawItem = (s: Seed, code: string, name: string, over: Partial<Doc<"catalogItems">> = {}) =>
  t.run((ctx) =>
    ctx.db.insert("catalogItems", { ...s.org, ...normalizeProduct({ code, name, priceCents: 1 }), ...scopeFields(over), createdAt: 1, updatedAt: 1, ...over }),
  );

const find = async (s: Seed, query: string, who: "admin" | "agent" = "admin", includeHidden = true) =>
  (await s[who].query(api.catalog.searchProducts, { ...s.org, query, includeHidden })).map((r) => r.product.name);
const aiFind = async (s: Seed, query: string) =>
  (await t.query(internal.catalog.internalSearchForAttendant, { ...s.org, query })).products.map((p) => p.name);

describe("acompanha toda escrita", () => {
  test("cadastro, edição, massa, perfil, importação, desfazer e exclusão", async () => {
    const s = await seed();
    const create = (name: string, over = {}) =>
      s.admin.mutation(api.catalog.createProduct, { ...s.org, product: { code: name.slice(0, 3), name, priceCents: 100, category: "Iluminação" }, ...over });
    const lamp = await create("Luminária Pendente");
    const shade = await create("Abajur Pendente");
    const vault = await create("Cofre Reservado", { visibility: "admins" });
    expect(await expectInStep(s)).toMatchObject({ visible: { pendente: 2, iluminacao: 2, luminaria: 1 }, hidden: {}, items: 3 });

    await s.admin.mutation(api.catalog.updateProduct, { ...s.org, productId: lamp, product: { name: "Arandela Pendente", priceCents: 100 } });
    const renamed = await expectInStep(s);
    expect(renamed.visible).not.toHaveProperty("luminaria");

    const bulk = (productIds: Id<"catalogItems">[], change: object) =>
      s.admin.mutation(api.catalog.bulkUpdateProducts, { ...s.org, productIds, change: change as never });
    await bulk([lamp, shade], { kind: "category", category: "Decoração" });
    expect((await expectInStep(s)).visible).toMatchObject({ decoracao: 2 });
    await bulk([shade], { kind: "visible", visible: false });
    expect((await expectInStep(s)).hidden).toMatchObject({ abajur: 1 });
    await bulk([shade], { kind: "scope", visibility: "admins" });
    expect((await expectInStep(s)).hidden).toEqual({});
    await bulk([shade, vault], { kind: "scope", visibility: "team" });
    expect(await expectInStep(s)).toMatchObject({ visible: { cofre: 1 }, hidden: { abajur: 1 } });

    await s.admin.mutation(api.catalogProfile.saveTrait, { ...s.org, name: "Estilo", values: [{ value: "industrial" }], multi: false });
    await s.admin.mutation(api.catalog.applyProfiles, { ...s.org, mode: "replace", items: [{ productId: lamp, profile: [{ key: "estilo", values: ["industrial"] }] }] });
    expect((await expectInStep(s)).visible).toMatchObject({ industrial: 1 });

    const before = await stored(s.org.organizationId);
    const runId = await s.admin.mutation(api.catalogImportRuns.startRun, s.org);
    await s.admin.mutation(api.catalog.importProducts, {
      ...s.org, runId, dryRun: false,
      products: [{ code: "Lum", name: "Lustre Clássico", priceCents: 5 }, { code: "NOVO", name: "Plafon Redondo", priceCents: 5 }],
    });
    expect((await expectInStep(s)).visible).toMatchObject({ lustre: 1, plafon: 1 });
    await s.admin.mutation(api.catalogImportRuns.undoRun, { ...s.org, runId });
    expect(await expectInStep(s)).toEqual(before);

    await s.admin.mutation(api.catalog.removeProduct, { ...s.org, productId: lamp });
    await bulk([shade, vault], { kind: "delete" });
    expect(await expectInStep(s)).toEqual({ visible: {}, hidden: {}, items: 0 });
    expect(await t.run((ctx) => ctx.db.query("catalogWords").collect())).toEqual([]);
  });

  test("preço, disponibilidade e prévia de importação não tocam no vocabulário", async () => {
    const s = await seed();
    const productId = await s.admin.mutation(api.catalog.createProduct, { ...s.org, product: { code: "A", name: "Luminária", priceCents: 100 } });
    const raw = () => t.run(async (ctx) => [await ctx.db.query("catalogWords").collect(), await ctx.db.query("catalogTotals").collect()]);
    // Marca as linhas: qualquer regravação as devolveria ao normal.
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query("catalogWords").collect()) await ctx.db.patch(row._id, { counts: row.counts.map(() => 77) });
    });
    const before = await raw();
    const bulk = (change: object) => s.admin.mutation(api.catalog.bulkUpdateProducts, { ...s.org, productIds: [productId], change: change as never });
    await bulk({ kind: "price", priceCents: 200 });
    await bulk({ kind: "availability", availability: "unavailable" });
    await s.admin.mutation(api.catalog.importProducts, { ...s.org, products: [{ code: "B", name: "Abajur", priceCents: 1 }] });
    expect(await raw()).toEqual(before);
  });
});

describe("vazamento", () => {
  test("palavra de item de gestão não é gravada nem sugerida, para ninguém", async () => {
    const s = await seed();
    await rawItem(s, "C1", "Triplex Reservado", { visibility: "admins", scopeKey: "admins", ownerMemberId: s.ownerId });
    await s.admin.mutation(api.catalog.createProduct, { ...s.org, visibility: "admins", product: { code: "C2", name: "Cobertura Sigilosa", priceCents: 1 } });
    await s.admin.mutation(api.catalog.createProduct, { ...s.org, product: { code: "C3", name: "Sobrado Comum", priceCents: 1 } });
    await t.mutation(internal.opsCatalog.internalBackfillCatalogWords, { dryRun: false });
    const words = JSON.stringify(await t.run((ctx) => ctx.db.query("catalogWords").collect()));
    for (const secret of ["triplex", "reservado", "cobertura", "sigilosa"]) expect(words).not.toContain(secret);
    expect(words).toContain("sobrado");

    for (const typo of ["cobertrua", "sigilsoa"]) {
      expect(await find(s, typo, "agent"), typo).toEqual([]);
      expect(await aiFind(s, typo), typo).toEqual([]);
    }
    // Quem vê acha pela palavra certa.
    expect(await find(s, "cobertura")).toEqual(["Cobertura Sigilosa"]);
    expect(await find(s, "triplex", "agent")).toEqual(["Triplex Reservado"]);
    expect(await find(s, "cobertura", "agent")).toEqual([]);
  });

  test("palavra só de item oculto não corrige a busca da IA nem a busca padrão", async () => {
    const s = await seed();
    await s.admin.mutation(api.catalog.createProduct, { ...s.org, product: { code: "O", name: "Lustre Antigo", priceCents: 1, visible: false } });
    expect(await find(s, "lsutre")).toEqual(["Lustre Antigo"]);
    expect(await find(s, "lsutre", "admin", false)).toEqual([]);
    expect(await aiFind(s, "lsutre")).toEqual([]);
    // Uma palavra visível a mesma distância não perde a vez para a oculta.
    await s.admin.mutation(api.catalog.createProduct, { ...s.org, product: { code: "V", name: "Lastro", priceCents: 1 } });
    expect(await aiFind(s, "lustro")).toEqual(["Lastro"]);
  });

  test("o vocabulário de uma organização não corrige a busca de outra", async () => {
    const [one, two] = [await seed("uma"), await seed("duas")];
    for (const [s, name] of [[one, "Luminária"], [two, "Abajur"]] as const) {
      await s.admin.mutation(api.catalog.createProduct, { ...s.org, product: { code: "A", name, priceCents: 1 } });
    }
    expect(await find(one, "luminraia")).toEqual(["Luminária"]);
    expect(await find(two, "luminraia")).toEqual([]);
  });
});

describe("organização anterior ao vocabulário", () => {
  test("busca sem correção até o backfill; prévia não grava; repetir não conta duas vezes", async () => {
    const s = await seed();
    const other = await seed("vizinha");
    const first = await rawItem(s, "A", "Luminária");
    for (const [code, name] of [["B", "Abajur"], ["C", "Arandela"], ["D", "Lustre"]]) await rawItem(s, code, name);
    await rawItem(other, "A", "Cadeira");
    expect(await find(s, "luminaria")).toEqual(["Luminária"]);
    expect(await find(s, "luminraia")).toEqual([]);
    expect(await aiFind(s, "luminraia")).toEqual([]);

    // Editado antes do backfill: entra ali e não de novo depois.
    await s.admin.mutation(api.catalog.updateProduct, { ...s.org, productId: first, product: { name: "Luminária Nova", priceCents: 1 } });
    expect(await stored(s.org.organizationId)).toMatchObject({ visible: { luminaria: 1, nova: 1 }, items: 1 });

    const preview = await t.mutation(internal.opsCatalog.internalBackfillCatalogWords, {});
    expect(preview).toMatchObject({ dryRun: true, scanned: 5, wouldWrite: 4, written: 0, isDone: true });
    expect((await stored(s.org.organizationId)).items).toBe(1);

    await t.mutation(internal.opsCatalog.internalBackfillCatalogWords, { dryRun: false, pageSize: 2 });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await expectInStep(s)).items).toBe(4);
    expect((await expectInStep(other)).items).toBe(1);
    expect((await itemsOf(s)).filter((i) => i.code !== "A").every((i) => i.updatedAt === 1)).toBe(true);
    expect(await aiFind(s, "luminraia")).toEqual(["Luminária Nova"]);
    expect(await t.mutation(internal.opsCatalog.internalBackfillCatalogWords, { dryRun: false })).toMatchObject({ wouldWrite: 0, written: 0 });
    await expectInStep(s);
  });

  test("recalcular o texto de busca leva o vocabulário junto", async () => {
    const s = await seed();
    const id = await s.admin.mutation(api.catalog.createProduct, { ...s.org, product: { code: "A", name: "Luminária", priceCents: 1 } });
    await t.run(async (ctx) => {
      const items = openItemWrites(ctx, s.org.organizationId);
      await items.patch((await ctx.db.get(id))!, { searchText: "texto velho" });
      await items.flush();
    });
    await t.mutation(internal.opsCatalog.internalBackfillCatalogSearchText, { dryRun: false });
    expect((await expectInStep(s)).visible).toEqual({ luminaria: 1 });
  });
});

describe("teto de itens", () => {
  const setTotal = (s: Seed, items: number) =>
    t.run(async (ctx) => {
      const row = (await ctx.db.query("catalogTotals").collect()).find((r) => r.organizationId === s.org.organizationId);
      if (row) await ctx.db.patch(row._id, { items });
      else await ctx.db.insert("catalogTotals", { ...s.org, items });
    });
  const total = async (s: Seed) => (await stored(s.org.organizationId)).items;

  test("cadastro recusa o item além do teto; excluir abre vaga", async () => {
    const s = await seed();
    const create = (code: string) => s.admin.mutation(api.catalog.createProduct, { ...s.org, product: { code, name: code, priceCents: 1 } });
    await setTotal(s, MAX_ITEMS_PER_ORG - 1);
    const last = await create("ULTIMO");
    expect(ITEM_LIMIT_REACHED).toContain("10.000");
    await expect(create("DEMAIS")).rejects.toThrow(ITEM_LIMIT_REACHED);
    expect(await total(s)).toBe(MAX_ITEMS_PER_ORG);
    await s.admin.mutation(api.catalog.removeProduct, { ...s.org, productId: last });
    await create("CABE");
  });

  test("importação cria até o teto, recusa o resto por linha e segue atualizando; a prévia avisa igual", async () => {
    const s = await seed();
    await s.admin.mutation(api.catalog.createProduct, { ...s.org, product: { code: "JA", name: "Existente", priceCents: 1 } });
    await setTotal(s, MAX_ITEMS_PER_ORG - 1);
    const products = [{ code: "N1", name: "Novo", priceCents: 1 }, { code: "N2", name: "Outro", priceCents: 1 }, { code: "JA", name: "Existente", priceCents: 9 }];
    for (const dryRun of [true, false]) {
      const result = await s.admin.mutation(api.catalog.importProducts, { ...s.org, dryRun, products });
      expect(result).toMatchObject({ created: 1, updated: 1, errors: [{ index: 1, name: "Outro", message: ITEM_LIMIT_REACHED }] });
    }
    expect(await total(s)).toBe(MAX_ITEMS_PER_ORG);
  });

  test("organização já acima do teto edita, exclui e só não cria", async () => {
    const s = await seed();
    const productId = await s.admin.mutation(api.catalog.createProduct, { ...s.org, product: { code: "A", name: "Mesa", priceCents: 1 } });
    await setTotal(s, MAX_ITEMS_PER_ORG + 50);
    await s.admin.mutation(api.catalog.updateProduct, { ...s.org, productId, product: { name: "Mesa Nova", priceCents: 2 } });
    await expect(s.admin.mutation(api.catalog.createProduct, { ...s.org, product: { code: "B", name: "B", priceCents: 1 } })).rejects.toThrow(ITEM_LIMIT_REACHED);
    await s.admin.mutation(api.catalog.removeProduct, { ...s.org, productId });
    expect(await total(s)).toBe(MAX_ITEMS_PER_ORG + 49);
  });
});

describe("pior caso", () => {
  const letters = (n: number, length: number) => {
    let out = "";
    for (let i = 0, rest = n; i < length; i++, rest = Math.floor(rest / 26)) out += String.fromCharCode(97 + ((rest + i * 5) % 26));
    return out;
  };

  test("linha cheia: recusa palavra nova sem erro, não fica negativa e cabe com folga no documento", async () => {
    const s = await seed();
    const full = Array.from({ length: MAX_WORDS_PER_BUCKET }, (_, i) => letters(i, MAX_WORD_LENGTH)).sort();
    expect(new Set(full).size).toBe(MAX_WORDS_PER_BUCKET);
    const doc = { ...s.org, scope: "visible" as const, length: MAX_WORD_LENGTH, words: full, counts: full.map(() => 1) };
    expect(JSON.stringify(doc).length).toBeLessThan(200 * 1024);
    await t.run((ctx) => ctx.db.insert("catalogWords", doc));
    const extra = "z".repeat(MAX_WORD_LENGTH);
    const productId = await s.admin.mutation(api.catalog.createProduct, { ...s.org, product: { code: "A", name: extra, priceCents: 1 } });
    const { visible } = await stored(s.org.organizationId);
    expect(Object.keys(visible)).toHaveLength(MAX_WORDS_PER_BUCKET);
    expect(visible).not.toHaveProperty(extra);
    await s.admin.mutation(api.catalog.removeProduct, { ...s.org, productId });
    expect(Object.keys((await stored(s.org.organizationId)).visible)).toHaveLength(MAX_WORDS_PER_BUCKET);
  });

  test("corrigir contra cinco linhas cheias em dois escopos termina a tempo", () => {
    vi.useRealTimers(); // os falsos param também o `performance.now`
    const words = Array.from({ length: MAX_WORDS_PER_BUCKET * 10 }, (_, i) => letters(i * 37, 7 + (i % 5)));
    const started = performance.now();
    for (let i = 0; i < 12; i++) closestWords(letters(i * 991, 9), words);
    const elapsed = performance.now() - started;
    expect(elapsed).toBeGreaterThan(0);
    if (process.env.CATALOG_READS_REPORT) console.log(`12 termos x ${words.length} palavras | ${Math.round(elapsed)} ms`);
    expect(elapsed).toBeLessThan(1500);
  });
});
