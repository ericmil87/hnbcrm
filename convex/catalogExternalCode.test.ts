/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

async function seed(t: TestConvex<typeof schema>, slug: string) {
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
    await ctx.db.insert("teamMembers", {
      organizationId,
      userId,
      name: "admin",
      role: "admin",
      type: "human",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
    return { organizationId, admin: userId };
  });
}

const as = (t: TestConvex<typeof schema>, userId: string) => t.withIdentity({ subject: `${userId}|s1` });

const argola = { code: "A1", externalCode: "4524", name: "Argola para nariz", priceCents: 200 };
const lixa = { code: "A2", name: "Lixa pequena", priceCents: 30 };

describe("catálogo: código externo", () => {
  test("único por organização; outra organização pode usar o mesmo", async () => {
    const t = convexTest(schema, modules);
    const a = await seed(t, "loja-a");
    const b = await seed(t, "loja-b");
    await as(t, a.admin).mutation(api.catalog.createProduct, { organizationId: a.organizationId, product: argola });
    await expect(
      as(t, a.admin).mutation(api.catalog.createProduct, {
        organizationId: a.organizationId,
        product: { ...lixa, externalCode: "4524" },
      }),
    ).rejects.toThrow(/já está no produto 'Argola para nariz'/);
    await as(t, b.admin).mutation(api.catalog.createProduct, { organizationId: b.organizationId, product: argola });
  });

  test("editar sem o campo mantém; texto vazio apaga; código de outro produto é recusado", async () => {
    const t = convexTest(schema, modules);
    const { organizationId, admin } = await seed(t, "loja");
    const id = await as(t, admin).mutation(api.catalog.createProduct, { organizationId, product: argola });
    const other = await as(t, admin).mutation(api.catalog.createProduct, { organizationId, product: { ...lixa, externalCode: "9" } });
    const read = async () => (await as(t, admin).query(api.catalog.getProduct, { organizationId, productId: id }))?.externalCode;

    const { externalCode: _drop, ...withoutField } = argola;
    await as(t, admin).mutation(api.catalog.updateProduct, { organizationId, productId: id, product: { ...withoutField, name: "Argola" } });
    expect(await read()).toBe("4524");
    await expect(
      as(t, admin).mutation(api.catalog.updateProduct, { organizationId, productId: other, product: { ...lixa, externalCode: "4524" } }),
    ).rejects.toThrow(/já está no produto/);
    // Salvar o próprio produto com o mesmo código não é conflito.
    await as(t, admin).mutation(api.catalog.updateProduct, { organizationId, productId: id, product: argola });
    await as(t, admin).mutation(api.catalog.updateProduct, { organizationId, productId: id, product: { ...argola, externalCode: "" } });
    expect(await read()).toBeUndefined();
  });

  test("importação só do código externo: grava, recusa repetido no arquivo e código de outro produto", async () => {
    const t = convexTest(schema, modules);
    const { organizationId, admin } = await seed(t, "loja");
    const c = { code: "A3", name: "Cola", priceCents: 1000 };
    await as(t, admin).mutation(api.catalog.importProducts, {
      organizationId,
      products: [{ ...argola, externalCode: undefined }, lixa, { ...c, externalCode: "77" }],
      dryRun: false,
    });
    const run = (dryRun: boolean) =>
      as(t, admin).mutation(api.catalog.importProducts, {
        organizationId,
        dryRun,
        options: { updateFields: ["externalCode"], creation: "skip" },
        products: [
          { ...argola, name: "Nome que não muda", priceCents: 1 },
          { ...lixa, externalCode: "4524" },
          { ...c, externalCode: "77" },
          { code: "A9", name: "Novo", priceCents: 1, externalCode: "5" },
        ],
      });
    const preview = await run(true);
    expect(preview).toMatchObject({ updated: 1, unchanged: 1, notCreated: 1 });
    expect(preview.errors.map((e) => e.index)).toEqual([1]);
    expect(preview.diff.fields).toEqual({ externalCode: 1 });

    const saved = await run(false);
    expect(saved.errors[0].message).toMatch(/4524 já está no produto 'Argola para nariz'/);
    const rows = await as(t, admin).query(api.catalog.listProductRows, { organizationId, paginationOpts: { numItems: 10, cursor: null } });
    const byCode = Object.fromEntries(rows.page.map((r) => [r.code, r]));
    expect(byCode.A1).toMatchObject({ name: "Argola para nariz", priceCents: 200, externalCode: "4524" });
    expect(byCode.A2.externalCode).toBeUndefined();
    // A busca da tela acha pelo código externo; a do atendente não.
    expect(byCode.A1.searchText).toContain("4524");
    const found = await as(t, admin).query(api.catalog.searchProducts, { organizationId, query: " 4524 " });
    expect(found.map((r) => [r.product.name, r.score])).toEqual([["Argola para nariz", 1000]]);
    expect(await as(t, admin).query(api.catalog.searchProducts, { organizationId, query: "452" })).toEqual([]);
    expect((await t.query(internal.catalog.internalSearchForAttendant, { organizationId, query: "4524" })).products).toEqual([]);

    // Liberar o código num produto e usar em outro no mesmo arquivo: a ordem do arquivo vale.
    await expect(
      as(t, admin).mutation(api.catalog.importProducts, {
        organizationId,
        dryRun: false,
        options: { updateFields: ["externalCode"] },
        products: [{ ...argola, externalCode: "4524-B" }, { ...lixa, externalCode: "4524" }],
      }),
    ).resolves.toMatchObject({ updated: 2, errors: [] });
  });

  test("busca pelo código externo respeita quem vê, a visão, os ocultos, os filtros e o limite", async () => {
    const t = convexTest(schema, modules);
    const { organizationId, admin } = await seed(t, "loja");
    const seller = await t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", { email: "vende@loja.test" });
      await ctx.db.insert("teamMembers", {
        organizationId, userId, name: "Vende", role: "agent", type: "human", status: "active", createdAt: 1, updatedAt: 1,
      });
      return userId;
    });
    const create = (product: typeof argola, extra: { visibility?: "admins" } = {}) =>
      as(t, admin).mutation(api.catalog.createProduct, { organizationId, product, ...extra });
    await create(argola);
    await create({ ...argola, code: "G1", externalCode: "G-9", name: "Cofre" }, { visibility: "admins" });
    await as(t, admin).mutation(api.catalog.createProduct, {
      organizationId, product: { ...argola, code: "H1", externalCode: "H-9", name: "Guardado", visible: false },
    });
    // Outro item traz o mesmo número no nome: o do código externo vem na frente e o limite corta o resto.
    await create({ ...argola, code: "N1", externalCode: "x", name: "Peça 4524" });
    const search = async (who: string, args: Record<string, unknown>) =>
      (await as(t, who).query(api.catalog.searchProducts, { organizationId, query: "4524", ...args } as never) as { product: { name: string } }[]).map(
        (r) => r.product.name,
      );
    expect(await search(seller, {})).toEqual(["Argola para nariz", "Peça 4524"]);
    expect(await search(seller, { limit: 1 })).toEqual(["Argola para nariz"]);
    expect(await search(seller, { query: "G-9" })).toEqual([]);
    expect(await search(admin, { query: "G-9" })).toEqual(["Cofre"]);
    expect(await search(admin, { query: "G-9", view: "mine" })).toEqual([]);
    expect(await search(admin, { query: "H-9" })).toEqual([]);
    expect(await search(admin, { query: "H-9", includeHidden: true })).toEqual(["Guardado"]);
    expect(await search(seller, { filters: { category: "Outra" } })).toEqual([]);
  });
});
