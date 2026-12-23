/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

async function seed(t: TestConvex<typeof schema>, slug: string, catalog = true) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: slug,
      slug,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { catalog } },
      createdAt: now,
      updatedAt: now,
    });
    const member = async (role: "admin" | "agent") => {
      const userId = await ctx.db.insert("users", { email: `${role}@${slug}.test` });
      await ctx.db.insert("teamMembers", {
        organizationId,
        userId,
        name: role,
        role,
        type: "human",
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
      return userId;
    };
    return { organizationId, admin: await member("admin"), agent: await member("agent") };
  });
}

const as = (t: TestConvex<typeof schema>, userId: string) => t.withIdentity({ subject: `${userId}|s1` });

const base = { code: "A1", name: "Base Líquida", brand: "Marca A", priceCents: 2970 };

describe("catálogo: acesso", () => {
  test("atendente lê e não escreve; administrador escreve", async () => {
    const t = convexTest(schema, modules);
    const { organizationId, admin, agent } = await seed(t, "loja");
    await expect(as(t, agent).mutation(api.catalog.createProduct, { organizationId, product: base })).rejects.toThrow(/não tem permissão/);
    const id = await as(t, admin).mutation(api.catalog.createProduct, { organizationId, product: base });
    const found = await as(t, agent).query(api.catalog.searchProducts, { organizationId, query: "base liquida" });
    expect(found.map((r) => r.product._id)).toEqual([id]);
  });

  test("outra organização não vê nem altera", async () => {
    const t = convexTest(schema, modules);
    const a = await seed(t, "loja-a");
    const b = await seed(t, "loja-b");
    const id = await as(t, a.admin).mutation(api.catalog.createProduct, { organizationId: a.organizationId, product: base });
    expect(await as(t, b.admin).query(api.catalog.getProduct, { organizationId: b.organizationId, productId: id })).toBeNull();
    expect(await as(t, b.admin).query(api.catalog.searchProducts, { organizationId: b.organizationId, query: "A1" })).toEqual([]);
    await expect(
      as(t, b.admin).mutation(api.catalog.removeProduct, { organizationId: b.organizationId, productId: id }),
    ).rejects.toThrow(/não encontrado/);
    await expect(as(t, b.admin).query(api.catalog.searchProducts, { organizationId: a.organizationId, query: "A1" })).rejects.toThrow();
  });

  test("módulo desligado: leitura vazia e escrita recusada; ligar libera", async () => {
    const t = convexTest(schema, modules);
    const { organizationId, admin } = await seed(t, "loja", false);
    const page = await as(t, admin).query(api.catalog.listProducts, { organizationId, paginationOpts: { numItems: 10, cursor: null } });
    expect(page.page).toEqual([]);
    await expect(as(t, admin).mutation(api.catalog.createProduct, { organizationId, product: base })).rejects.toThrow(/Módulo não habilitado/);
    await t.run(async (ctx) => {
      const org = (await ctx.db.get(organizationId))!;
      await ctx.db.patch(organizationId, { settings: { ...org.settings, catalog: { released: true } } });
    });
    const after = await as(t, admin).mutation(api.orgModules.setOrgModules, { organizationId, modules: { catalog: true } });
    expect(after.catalog).toBe(true);
    await as(t, admin).mutation(api.catalog.createProduct, { organizationId, product: base });
  });
});

describe("catálogo: produtos", () => {
  test("código é único por organização e a alteração registra o preço anterior", async () => {
    const t = convexTest(schema, modules);
    const { organizationId, admin } = await seed(t, "loja");
    const id = await as(t, admin).mutation(api.catalog.createProduct, { organizationId, product: base });
    await expect(as(t, admin).mutation(api.catalog.createProduct, { organizationId, product: base })).rejects.toThrow(/Já existe/);
    await as(t, admin).mutation(api.catalog.updateProduct, {
      organizationId,
      productId: id,
      product: { name: "Base Nova", priceCents: 3500 },
    });
    const product = await as(t, admin).query(api.catalog.getProduct, { organizationId, productId: id });
    expect(product).toMatchObject({ code: "A1", name: "Base Nova", priceCents: 3500 });
    const logs = await t.run((ctx) =>
      ctx.db.query("auditLogs").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).collect(),
    );
    const update = logs.find((l) => l.entityType === "catalogItem" && l.action === "update");
    expect(update?.changes).toMatchObject({ before: { priceCents: 2970 }, after: { priceCents: 3500 } });
  });

  test("produto oculto só aparece na busca com includeHidden", async () => {
    const t = convexTest(schema, modules);
    const { organizationId, admin } = await seed(t, "loja");
    await as(t, admin).mutation(api.catalog.createProduct, { organizationId, product: { ...base, visible: false } });
    const search = (includeHidden?: boolean) =>
      as(t, admin).query(api.catalog.searchProducts, { organizationId, query: "base", includeHidden });
    expect(await search()).toHaveLength(0);
    expect(await search(true)).toHaveLength(1);
  });
});

describe("catálogo: importação", () => {
  test("prévia não grava; reimportar é idempotente; campo ausente é mantido", async () => {
    const t = convexTest(schema, modules);
    const { organizationId, admin } = await seed(t, "loja");
    const products = [
      { ...base, description: "Original" },
      { code: "B2", name: "Cera", priceCents: 500 },
      { code: "B2", name: "Cera repetida", priceCents: 600 },
      { name: "Sem preço válido", priceCents: -1 },
    ];
    const run = (list: typeof products, dryRun: boolean) =>
      as(t, admin).mutation(api.catalog.importProducts, { organizationId, products: list, dryRun });

    const preview = await run(products, true);
    expect(preview).toMatchObject({ created: 2, updated: 0 });
    expect(preview.errors.map((e) => e.index)).toEqual([2, 3]);
    expect(await t.run((ctx) => ctx.db.query("catalogItems").collect())).toHaveLength(0);

    expect(await run(products, false)).toMatchObject({ created: 2 });
    expect(await run(products, false)).toMatchObject({ created: 0, updated: 0, unchanged: 2 });

    const changed = await run([{ code: "A1", name: "Base Líquida", priceCents: 3100 } as (typeof products)[number]], false);
    expect(changed).toMatchObject({ updated: 1 });
    const rows = await t.run((ctx) => ctx.db.query("catalogItems").collect());
    expect(rows.find((r) => r.code === "A1")).toMatchObject({ priceCents: 3100, description: "Original", brand: "Marca A" });
    expect(rows).toHaveLength(2);
  });

  test("lote acima do limite é recusado", async () => {
    const t = convexTest(schema, modules);
    const { organizationId, admin } = await seed(t, "loja");
    const products = Array.from({ length: 101 }, (_, i) => ({ code: `P${i}`, name: `P ${i}`, priceCents: 1 }));
    await expect(as(t, admin).mutation(api.catalog.importProducts, { organizationId, products })).rejects.toThrow(/no máximo/);
  });
});

describe("catálogo: alterações em massa", () => {
  const create = (t: TestConvex<typeof schema>, admin: string, organizationId: Id<"organizations">, product: Record<string, unknown>) =>
    as(t, admin).mutation(api.catalog.createProduct, { organizationId, product: { ...base, ...product } });

  test("reajusta preço e variações, recalcula a busca e registra um histórico por lote", async () => {
    const t = convexTest(schema, modules);
    const { organizationId, admin } = await seed(t, "loja");
    const a = await create(t, admin, organizationId, { variants: [{ name: "Cor 1", priceCents: 1000 }, { name: "Cor 2" }] });
    const b = await create(t, admin, organizationId, { code: "A2", name: "Batom", priceCents: 999 });
    const productIds = [a, b];
    const result = await as(t, admin).mutation(api.catalog.bulkUpdateProducts, { organizationId, productIds, change: { kind: "priceAdjust", percent: 10 } });
    expect(result).toEqual({ updated: 2, unchanged: 0, errors: [] });
    await as(t, admin).mutation(api.catalog.bulkUpdateProducts, { organizationId, productIds, change: { kind: "category", category: "Rosto" } });
    const rows = (await as(t, admin).query(api.catalog.listProductRows, { organizationId, paginationOpts: { numItems: 10, cursor: null } })).page;
    expect(rows.map((r) => [r.name, r.priceCents, r.ownVariantPrices, r.category])).toEqual([
      ["Base Líquida", 3267, [1100], "Rosto"],
      ["Batom", 1099, [], "Rosto"],
    ]);
    expect(rows[0].searchText).toContain("rosto");
    const audits = await t.run((ctx) => ctx.db.query("auditLogs").collect());
    expect(audits.filter((x) => x.description?.includes("em 2 produtos"))).toHaveLength(2);
    const again = await as(t, admin).mutation(api.catalog.bulkUpdateProducts, { organizationId, productIds, change: { kind: "category", category: "Rosto" } });
    expect(again).toEqual({ updated: 0, unchanged: 2, errors: [] });
  });

  test("preço de um produto, exclusão, limites, permissão e outra organização", async () => {
    const t = convexTest(schema, modules);
    const a = await seed(t, "loja-a");
    const b = await seed(t, "loja-b");
    const id = await create(t, a.admin, a.organizationId, { compareAtPriceCents: 3500 });
    const bulk = (userId: string, organizationId: Id<"organizations">, change: any, productIds = [id]) =>
      as(t, userId).mutation(api.catalog.bulkUpdateProducts, { organizationId, productIds, change });
    await expect(bulk(a.agent, a.organizationId, { kind: "delete" })).rejects.toThrow(/não tem permissão/);
    expect((await bulk(b.admin, b.organizationId, { kind: "delete" })).updated).toBe(0);
    expect((await bulk(a.admin, a.organizationId, { kind: "priceAdjust", percent: 9000 })).errors[0].message).toMatch(/Reajuste/);
    await bulk(a.admin, a.organizationId, { kind: "price", priceCents: 4000, compareAtPriceCents: 3500 });
    const saved = await as(t, a.admin).query(api.catalog.getProduct, { organizationId: a.organizationId, productId: id });
    expect([saved?.priceCents, saved?.compareAtPriceCents]).toEqual([4000, undefined]);
    expect((await bulk(a.admin, a.organizationId, { kind: "delete" })).updated).toBe(1);
    expect(await as(t, a.admin).query(api.catalog.getProduct, { organizationId: a.organizationId, productId: id })).toBeNull();
  });
});
