/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

async function seed(t: TestConvex<typeof schema>, slug = "loja") {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: slug,
      slug,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { catalog: true } },
      createdAt: now,
      updatedAt: now,
    });
    const userId = await ctx.db.insert("users", { email: `admin@${slug}.test` });
    await ctx.db.insert("teamMembers", { organizationId, userId, name: "admin", role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now });
    return { organizationId, admin: userId };
  });
}

const as = (t: TestConvex<typeof schema>, userId: string) => t.withIdentity({ subject: `${userId}|s1` });

async function setup() {
  const t = convexTest(schema, modules);
  const { organizationId, admin } = await seed(t);
  const me = as(t, admin);
  await me.mutation(api.catalog.createProduct, {
    organizationId,
    product: {
      code: "A1", name: "Base", brand: "Corviva", category: "Maquiagem", description: "Cobertura média", priceCents: 2970,
      compareAtPriceCents: 3500, aliases: ["fundo"], tags: ["rosto"], attributes: [{ name: "Cor", value: "Bege" }], variants: [{ name: "Claro", quantity: 3 }],
    },
  });
  await me.mutation(api.catalog.createProduct, { organizationId, product: { code: "B2", name: "Cera", priceCents: 1000 } });
  const doc = (code: string) => t.run(async (ctx) => (await ctx.db.query("catalogItems").collect()).find((p) => p.code === code)!);
  return { t, me, organizationId, doc };
}

describe("importar: duplicados", () => {
  test("sem opções atualiza o que já existe, como antes (compatível com a tela antiga)", async () => {
    const { me, organizationId, doc } = await setup();
    const result = await me.mutation(api.catalog.importProducts, {
      organizationId,
      products: [{ code: "A1", name: "Base", priceCents: 3100 }],
      dryRun: false,
    });
    expect(result).toMatchObject({ created: 0, updated: 1, unchanged: 0, skipped: 0 });
    const a1 = await doc("A1");
    expect(a1.priceCents).toBe(3100);
    expect(a1.brand).toBe("Corviva");
    expect(a1.category).toBe("Maquiagem");
  });

  test("não mexer: só cria os novos e conta os pulados", async () => {
    const { me, organizationId, doc } = await setup();
    const result = await me.mutation(api.catalog.importProducts, {
      organizationId,
      products: [{ code: "A1", name: "Base", priceCents: 9999 }, { code: "N1", name: "Novo", priceCents: 500 }],
      dryRun: false,
      options: { duplicates: "skip" },
    });
    expect(result).toMatchObject({ created: 1, updated: 0, unchanged: 0, skipped: 1 });
    expect((await doc("A1")).priceCents).toBe(2970);
    expect((await doc("N1")).priceCents).toBe(500);
    expect(result.diff.priceChangeCount).toBe(0);
  });
});

describe("importar: célula vazia", () => {
  test("apagar tira só o que a planilha pediu e mantém o resto", async () => {
    const { me, organizationId, doc } = await setup();
    const result = await me.mutation(api.catalog.importProducts, {
      organizationId,
      products: [{ code: "A1", name: "Base", priceCents: 2970, clear: ["brand", "compareAtPrice", "aliases", "variants", "attributes"] }],
      dryRun: false,
    });
    expect(result).toMatchObject({ updated: 1 });
    const a1 = await doc("A1");
    expect(a1.brand).toBeUndefined();
    expect(a1.compareAtPriceCents).toBeUndefined();
    expect(a1.aliases).toEqual([]);
    expect(a1.variants).toEqual([]);
    expect(a1.attributes).toEqual([]);
    expect(a1.category).toBe("Maquiagem");
    expect(a1.description).toBe("Cobertura média");
    expect(a1.tags).toEqual(["rosto"]);
    expect(a1.priceCents).toBe(2970);
  });

  test("apagar não vale para produto novo", async () => {
    const { me, organizationId, doc } = await setup();
    const result = await me.mutation(api.catalog.importProducts, {
      organizationId,
      products: [{ code: "N1", name: "Novo", priceCents: 500, brand: "X", clear: ["brand"] }],
      dryRun: false,
    });
    expect(result.created).toBe(1);
    expect((await doc("N1")).brand).toBe("X");
  });

  test("apagar o que já está vazio não conta como mudança", async () => {
    const { me, organizationId } = await setup();
    const result = await me.mutation(api.catalog.importProducts, {
      organizationId,
      products: [{ code: "B2", name: "Cera", priceCents: 1000, clear: ["brand", "tags", "variants"] }],
      dryRun: false,
    });
    expect(result).toMatchObject({ updated: 0, unchanged: 1 });
  });
});

describe("importar: prévia", () => {
  test("mostra o que muda sem gravar, com preço antes e depois", async () => {
    const { me, organizationId, doc } = await setup();
    const result = await me.mutation(api.catalog.importProducts, {
      organizationId,
      products: [
        { code: "A1", name: "Base", priceCents: 3500, category: "Rosto" },
        { code: "B2", name: "Cera", priceCents: 1000 },
        { code: "N1", name: "Novo", priceCents: 100 },
      ],
      dryRun: true,
    });
    expect(result).toMatchObject({ dryRun: true, created: 1, updated: 1, unchanged: 1, skipped: 0 });
    // O preço sobe para o valor do "preço original" (R$ 35,00): deixa de ser promoção e o campo some.
    expect(result.diff.fields).toEqual({ category: 1, priceCents: 1, compareAtPriceCents: 1 });
    expect(result.diff.priceChanges).toEqual([{ code: "A1", name: "Base", beforeCents: 2970, afterCents: 3500 }]);
    expect(result.diff.priceChangeCount).toBe(1);
    expect((await doc("A1")).priceCents).toBe(2970);
  });

  test("a prévia respeita as mesmas opções da gravação", async () => {
    const { me, organizationId } = await setup();
    const result = await me.mutation(api.catalog.importProducts, {
      organizationId,
      products: [{ code: "A1", name: "Base", priceCents: 1, clear: ["brand"] }],
      dryRun: true,
      options: { duplicates: "skip" },
    });
    expect(result).toMatchObject({ created: 0, updated: 0, skipped: 1 });
  });
});

describe("importar: acesso", () => {
  test("só administrador importa; outra organização não enxerga o produto", async () => {
    const { t, organizationId } = await setup();
    const other = await seed(t, "outra");
    await expect(
      as(t, other.admin).mutation(api.catalog.importProducts, { organizationId, products: [{ code: "A1", name: "Base", priceCents: 1 }], dryRun: false }),
    ).rejects.toThrow();
    const mine = await as(t, other.admin).mutation(api.catalog.importProducts, {
      organizationId: other.organizationId,
      products: [{ code: "A1", name: "Outra", priceCents: 1 }],
      dryRun: true,
    });
    expect(mine).toMatchObject({ created: 1, updated: 0 });
  });

  test("a ação de esconder o que ficou de fora usa a alteração em lote e não exclui nada", async () => {
    const { me, organizationId, doc } = await setup();
    const ids = await me.query(api.catalog.listProductRows, { organizationId, paginationOpts: { numItems: 10, cursor: null } });
    const b2 = ids.page.find((row: { code: string }) => row.code === "B2")!._id as Id<"catalogItems">;
    await me.mutation(api.catalog.bulkUpdateProducts, { organizationId, productIds: [b2], change: { kind: "visible", visible: false } });
    await me.mutation(api.catalog.bulkUpdateProducts, { organizationId, productIds: [b2], change: { kind: "availability", availability: "unavailable" } });
    const cera = await doc("B2");
    expect(cera).toMatchObject({ visible: false, availability: "unavailable" });
    expect(await t_count(me, organizationId)).toBe(2);
  });
});

async function t_count(me: ReturnType<typeof as>, organizationId: Id<"organizations">) {
  const page = await me.query(api.catalog.listProductRows, { organizationId, paginationOpts: { numItems: 100, cursor: null } });
  return page.page.length;
}
