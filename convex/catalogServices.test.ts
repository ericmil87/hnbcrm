/// <reference types="vite/client" />
/**
 * Serviços no catálogo: tipo (produto/serviço) e forma de preço (fixo, "a partir de", sob consulta).
 * Regra central: "sob consulta" nunca chega ao cliente como "R$ 0,00" e nunca entra numa soma.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api } from "./_generated/api";
import schema from "./schema";
import { normalizeProduct } from "./lib/catalog";
import {
  createCatalogSession,
  productCaption,
  productLine,
  renderCatalogReply,
  viewForModel,
} from "./lib/catalogAi";
import { composeOrder, snapshotItems } from "./lib/catalogOrder";
import { parsePriceCell, rowToProduct, suggestCatalogMapping } from "./lib/catalogImport";
import { buildFileColumns, cellValue, matchesCatalogFilter, resolveColumns, type ExportableDoc } from "./lib/catalogExport";
import { diffProducts, emptyDiff, restrictInput } from "./lib/catalogImportDiff";
import { resolveSendItem } from "./lib/catalogSend";

const CONSORCIO = normalizeProduct({
  code: "S1",
  name: "Consórcio imobiliário",
  itemType: "service",
  priceMode: "on_quote",
  priceCents: 5000,
  compareAtPriceCents: 9000,
});
const SEGURO = normalizeProduct({ code: "S2", name: "Seguro auto", itemType: "service", priceMode: "from", priceCents: 4990 });
const CERA = normalizeProduct({ code: "C1", name: "Cera Confete 250g", priceCents: 2330 });

describe("cadastro", () => {
  test("sob consulta guarda 0, sem preço riscado nem preço de variação", () => {
    expect(CONSORCIO).toMatchObject({ itemType: "service", priceMode: "on_quote", priceCents: 0 });
    expect(CONSORCIO.compareAtPriceCents).toBeUndefined();
    const withVariant = normalizeProduct({ name: "Consórcio", priceMode: "on_quote", priceCents: 0, variants: [{ name: "100 mil", priceCents: 100 }] });
    expect(withVariant.variants).toEqual([{ name: "100 mil" }]);
  });

  test("padrões não são gravados: produto com preço fixo fica como antes", () => {
    const p = normalizeProduct({ name: "Base", priceCents: 100, itemType: "product", priceMode: "fixed" });
    expect("itemType" in p).toBe(false);
    expect("priceMode" in p).toBe(false);
  });

  test("quem já está a R$ 0 muda nos outros campos; preço ou forma novos continuam cobrados", () => {
    const stored = { priceCents: 0, priceMode: "fixed" as const, variants: [{ name: "Azul", priceCents: 0 }] };
    expect(normalizeProduct({ name: "Lixa", priceCents: 0, category: "Unhas", variants: stored.variants }, stored)).toMatchObject({ category: "Unhas", priceCents: 0 });
    expect(() => normalizeProduct({ name: "Lixa", priceCents: 0, priceMode: "from" }, stored)).toThrow(/A partir de/);
    expect(() => normalizeProduct({ name: "Lixa", priceCents: 0 }, { ...stored, priceCents: 100 })).toThrow(/maior que zero/);
    expect(() => normalizeProduct({ name: "Lixa", priceCents: 0 }, { priceCents: 0, priceMode: "on_quote" })).toThrow(/maior que zero/);
    expect(() => normalizeProduct({ name: "Lixa", priceCents: 0, variants: [{ name: "Rosa", priceCents: 0 }] }, stored)).toThrow(/maior que zero/);
  });

  test("'a partir de' exige valor e não aceita preço riscado", () => {
    expect(() => normalizeProduct({ name: "Seguro", priceMode: "from", priceCents: 0 })).toThrow(/A partir de/);
    const p = normalizeProduct({ name: "Seguro", priceMode: "from", priceCents: 100, compareAtPriceCents: 200 });
    expect(p.compareAtPriceCents).toBeUndefined();
  });
});

describe("o que o cliente lê", () => {
  test("legenda e linha: nunca R$ 0,00", () => {
    expect(productCaption("Consórcio", CONSORCIO)).toBe("Consórcio\nValor sob consulta");
    expect(productLine("Consórcio", CONSORCIO)).toBe("Consórcio: Valor sob consulta");
    expect(productLine("Seguro auto", SEGURO)).toBe("Seguro auto: A partir de R$ 49,90");
    expect(productLine("Cera", CERA)).toBe("Cera por R$ 23,30");
  });

  test("o modelo vê tipo e forma, nunca o valor; os marcadores viram o texto certo", () => {
    const session = createCatalogSession();
    const [consorcio, seguro] = viewForModel(session, [CONSORCIO, SEGURO]);
    expect(consorcio).toMatchObject({ tipo: "serviço", forma_de_preco: "sob consulta" });
    expect(seguro).toMatchObject({ forma_de_preco: "a partir de" });
    expect(JSON.stringify([consorcio, seguro])).not.toMatch(/49|R\$/);

    const list = renderCatalogReply(session, "Temos:\n{{p1.item}}\n{{p2.item}}");
    expect(list.ok && list.text).toBe("Temos:\nConsórcio imobiliário: Valor sob consulta\nSeguro auto: A partir de R$ 49,90");
    const single = renderCatalogReply(session, "O seguro sai {{p2.preco}}.");
    expect(single.ok && single.text).toBe("O seguro sai a partir de R$ 49,90.");
    expect(single.ok && single.used[0]).toMatchObject({ code: "S2", priceMode: "from" });
    // Sem preço riscado, o marcador do preço anterior não existe.
    expect(renderCatalogReply(session, "{{p1.preco_anterior}}").ok).toBe(false);
  });

  test("envio pela equipe usa a mesma legenda", () => {
    const item = resolveSendItem({ ...CONSORCIO, imageUrls: [] });
    expect(item && productCaption(item.label, item.price)).toBe("Consórcio imobiliário\nValor sob consulta");
  });
});

describe("pedido", () => {
  const compose = (...lines: Parameters<typeof composeOrder>[1]) => composeOrder(createCatalogSession(), lines);

  test("item sem preço fixo fica fora do total e a equipe confirma", () => {
    const r = compose({ product: CERA, quantity: 1 }, { product: CONSORCIO, quantity: 1 }, { product: SEGURO, quantity: 2 });
    expect(r.ok && r.order.text).toBe(
      [
        "Seu pedido:",
        "1x Cera Confete 250g: R$ 23,30",
        "1x Consórcio imobiliário: valor sob consulta",
        "2x Seguro auto: a partir de R$ 49,90 cada",
        "Total com preço fixo: R$ 23,30",
        "Valor dos itens sem preço fixo: a equipe confirma com você",
      ].join("\n"),
    );
    expect(r.ok && r.order.totalCents).toBe(2330);
    const items = snapshotItems(
      [{ code: "C1", quantity: 1 }, { code: "S1", quantity: 1 }],
      r.ok ? r.order.used : [],
      new Map(),
    );
    expect(items).toEqual([
      { code: "C1", quantity: 1, name: "Cera Confete 250g", unitPriceCents: 2330 },
      { code: "S1", quantity: 1, name: "Consórcio imobiliário", priceMode: "on_quote" },
    ]);
  });

  test("só serviços sob consulta: sem linha de total", () => {
    const r = compose({ product: CONSORCIO, quantity: 1 });
    expect(r.ok && r.order.text).toBe(
      "Seu pedido:\n1x Consórcio imobiliário: valor sob consulta\nValor dos itens sem preço fixo: a equipe confirma com você",
    );
    expect(r.ok && r.order.totalCents).toBe(0);
  });

  test("serviço com preço fixo: total sem 'dos produtos'", () => {
    const corte = normalizeProduct({ code: "K1", name: "Corte", itemType: "service", priceCents: 5000 });
    const r = compose({ product: corte, quantity: 1 });
    expect(r.ok && r.order.text).toContain("Total: R$ 50,00");
  });
});

describe("planilha", () => {
  test("célula de preço: número, 'a partir de' e 'sob consulta'", () => {
    expect(parsePriceCell("29,90")).toEqual({ priceCents: 2990, priceMode: "fixed" });
    expect(parsePriceCell("A partir de R$ 49,90")).toEqual({ priceCents: 4990, priceMode: "from" });
    expect(parsePriceCell("à partir de 49.9")).toEqual({ priceCents: 4990, priceMode: "from" });
    for (const text of ["Sob consulta", "a combinar", "Consultar", "Sob orçamento"]) {
      expect(parsePriceCell(text), text).toEqual({ priceCents: 0, priceMode: "on_quote" });
    }
    expect(parsePriceCell("depende")).toBeNull();
    expect(parsePriceCell("a partir de")).toBeNull();
  });

  test("coluna 'Produto ou serviço'; 'Tipo' sozinho não é lido (costuma ser categoria)", () => {
    const mapping = suggestCatalogMapping(["Nome", "Produto ou serviço", "Preço", "Tipo"]);
    expect(mapping.fields.itemType).toBe("Produto ou serviço");
    expect(mapping.ignored).toContain("Tipo");
    const row = rowToProduct({ Nome: "Consórcio", "Produto ou serviço": "Serviço", "Preço": "Sob consulta", Tipo: "x" }, mapping);
    expect(row.ok && row.input).toMatchObject({ itemType: "service", priceMode: "on_quote", priceCents: 0 });
    const bad = rowToProduct({ Nome: "X", "Produto ou serviço": "talvez", "Preço": "1" }, mapping);
    expect(bad.ok).toBe(false);
  });

  test("exporta e volta igual", () => {
    const doc: ExportableDoc = {
      _id: "p1", hasPhoto: false, ...SEGURO,
    };
    const columns = buildFileColumns([doc], resolveColumns());
    const header = (id: string) => columns.find((c) => c.id === id)!;
    expect(cellValue(doc, header("tipo"), true)).toBe("Serviço");
    expect(cellValue(doc, header("preco"), true)).toBe("A partir de 49,90");
    expect(cellValue({ ...doc, ...CONSORCIO }, header("preco"), true)).toBe("Sob consulta");
    const row = Object.fromEntries(columns.map((c) => [c.header, String(cellValue(doc, c, false))]));
    const back = rowToProduct(row, suggestCatalogMapping(columns.map((c) => c.header)));
    expect(back.ok && normalizeProduct(back.input)).toMatchObject({ itemType: "service", priceMode: "from", priceCents: 4990 });
  });

  test("'só preços' também troca a forma; mudar a forma não aparece como reajuste", () => {
    const { input } = restrictInput({ name: "x", priceCents: 0, priceMode: "on_quote", itemType: "service" }, undefined, new Set(["price"] as const));
    expect(input).toEqual({ priceCents: 0, priceMode: "on_quote" });
    const diff = emptyDiff();
    diffProducts(diff, normalizeProduct({ code: "S1", name: "Consórcio", priceCents: 5000 }), CONSORCIO);
    expect(diff.priceChangeCount).toBe(0);
    expect(diff.fields.priceMode).toBe(1);
  });

  test("filtro por tipo; faixa de preço deixa de fora quem não tem preço fixo", () => {
    const row = (p: typeof CERA, _id: string) => ({ ...p, _id, hasPhoto: false });
    const cera = row(CERA, "c");
    const consorcio = row(CONSORCIO, "s");
    expect(matchesCatalogFilter(consorcio, { itemType: "service" })).toBe(true);
    expect(matchesCatalogFilter(cera, { itemType: "service" })).toBe(false);
    expect(matchesCatalogFilter(cera, { itemType: "product" })).toBe(true);
    expect(matchesCatalogFilter(consorcio, { maxPriceCents: 1000 })).toBe(false);
  });
});

describe("funções", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const modules = import.meta.glob("./**/!(*.*.*)*.*s");

  async function seed(t: TestConvex<typeof schema>) {
    return await t.run(async (ctx) => {
      const now = Date.now();
      const organizationId = await ctx.db.insert("organizations", {
        name: "corban",
        slug: "corban",
        settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { catalog: true } },
        createdAt: now,
        updatedAt: now,
      });
      const userId = await ctx.db.insert("users", { email: "admin@corban.test" });
      await ctx.db.insert("teamMembers", {
        organizationId, userId, name: "admin", role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now,
      });
      return { organizationId, userId };
    });
  }
  const setup = async (t: TestConvex<typeof schema>) => {
    const { organizationId, userId } = await seed(t);
    return { organizationId, admin: t.withIdentity({ subject: `${userId}|s1` }) };
  };

  test("tela antiga (sem os campos novos) não desfaz o serviço; a nova troca", async () => {
    const t = convexTest(schema, modules);
    const { organizationId, admin } = await setup(t);
    const productId = await admin.mutation(api.catalog.createProduct, {
      organizationId,
      product: { code: "S1", name: "Consórcio", itemType: "service", priceMode: "on_quote", priceCents: 0 },
    });
    await admin.mutation(api.catalog.updateProduct, { organizationId, productId, product: { name: "Consórcio imobiliário", priceCents: 0 } });
    expect(await t.run((ctx) => ctx.db.get(productId))).toMatchObject({ name: "Consórcio imobiliário", itemType: "service", priceMode: "on_quote" });
    await admin.mutation(api.catalog.updateProduct, {
      organizationId, productId, product: { name: "Consórcio imobiliário", itemType: "product", priceMode: "fixed", priceCents: 100 },
    });
    const after = await t.run((ctx) => ctx.db.get(productId));
    expect(after?.itemType).toBeUndefined();
    expect(after?.priceMode).toBeUndefined();
    expect(after?.priceCents).toBe(100);
  });

  test("valor 0 nunca vira preço, e valor sem a forma em item sob consulta é recusado, no formulário, em massa e na planilha", async () => {
    const t = convexTest(schema, modules);
    const { organizationId, admin } = await setup(t);
    const create = (product: { code: string; name: string; priceMode?: "on_quote"; priceCents: number; variants?: { name: string; priceCents: number }[] }) =>
      admin.mutation(api.catalog.createProduct, { organizationId, product });
    await expect(create({ code: "Z", name: "Zero", priceCents: 0 })).rejects.toThrow(/maior que zero/);
    await expect(create({ code: "Z", name: "Zero", priceCents: 100, variants: [{ name: "Azul", priceCents: 0 }] })).rejects.toThrow(/maior que zero/);
    const productId = await create({ code: "S1", name: "Consórcio", priceMode: "on_quote", priceCents: 0 });
    const update = (product: { priceMode?: "fixed" | "from"; priceCents: number }) =>
      admin.mutation(api.catalog.updateProduct, { organizationId, productId, product: { name: "Consórcio", ...product } });
    await expect(update({ priceMode: "fixed", priceCents: 0 })).rejects.toThrow(/maior que zero/);
    await expect(update({ priceMode: "from", priceCents: 0 })).rejects.toThrow(/A partir de/);
    await expect(update({ priceCents: 5000 })).rejects.toThrow(/sob consulta/);
    const bulk = await admin.mutation(api.catalog.bulkUpdateProducts, { organizationId, productIds: [productId], change: { kind: "price", priceCents: 5000 } });
    expect(bulk).toMatchObject({ updated: 0, errors: [{ message: expect.stringMatching(/sob consulta/) }] });
    const sheet = await admin.mutation(api.catalog.importProducts, {
      organizationId, dryRun: false,
      products: [{ code: "S1", name: "Consórcio", priceCents: 5000 }, { code: "N1", name: "Novo", priceMode: "fixed", priceCents: 0 }],
    });
    expect(sheet).toMatchObject({ created: 0, updated: 0, errors: [{ message: expect.stringMatching(/sob consulta/) }, { message: expect.stringMatching(/maior que zero/) }] });
    expect(await t.run((ctx) => ctx.db.get(productId))).toMatchObject({ priceMode: "on_quote", priceCents: 0 });
  });

  test("importação: 'sob consulta' numa planilha volta a ser fixo quando a linha traz número", async () => {
    const t = convexTest(schema, modules);
    const { organizationId, admin } = await setup(t);
    await admin.mutation(api.catalog.importProducts, {
      organizationId, dryRun: false, products: [{ code: "S1", name: "Seguro", itemType: "service", priceMode: "on_quote", priceCents: 0 }],
    });
    const second = await admin.mutation(api.catalog.importProducts, {
      organizationId, dryRun: false, products: [{ code: "S1", name: "Seguro", priceMode: "fixed", priceCents: 4990 }],
    });
    expect(second.updated).toBe(1);
    const rows = await admin.query(api.catalog.listProductRows, { organizationId, paginationOpts: { numItems: 10, cursor: null } });
    expect(rows.page[0]).toMatchObject({ itemType: "service", priceCents: 4990 });
    expect(rows.page[0].priceMode).toBeUndefined();
  });
});
