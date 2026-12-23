import { describe, expect, it } from "vitest";
import { imageList, moveImage, scaledSize } from "./catalogImages";
import { changeFromInput, describeChange, KEEP_VALUE, runBulk, scopeFromInput } from "./catalogBulk";
import { activeFilterCount, EMPTY_FILTERS, groupsOf, renameCount, similarSpellings, tagGroupsOf, type CatalogRow } from "./catalogFilters";

const row = (id: string, over: Partial<CatalogRow> = {}): CatalogRow => ({
  _id: id,
  code: id,
  name: id,
  priceCents: 1000,
  availability: "available",
  visible: true,
  variantCount: 0,
  ownVariantPrices: [],
  searchText: id.toLowerCase(),
  ...over,
});

const ROWS = [
  row("a", { brand: "Marca Aurora", category: "Maquiagem", searchText: "base marca aurora maquiagem", image: "https://x.test/a.jpg", priceCents: 3000 }),
  row("b", { brand: "MARCAAURORA", searchText: "batom matte marcaaurora", priceCents: 500, visible: false }),
  row("c", { category: "Unhas", searchText: "esmalte unhas", availability: "unavailable" }),
];

describe("filtros do catálogo", () => {
  it("agrupa e aponta grafias parecidas", () => {
    const brands = groupsOf(ROWS, "brand");
    expect(similarSpellings(brands).map((list) => list.map((g) => g.value).sort())).toEqual([["MARCAAURORA", "Marca Aurora"]]);
    expect(renameCount(brands, ["Marca Aurora", "MARCAAURORA"], " Marca Aurora ")).toBe(1);
    expect(renameCount(brands, ["Marca Aurora", "MARCAAURORA"], "Aurora")).toBe(2);
  });

  describe("etiquetas", () => {
    const TAGGED = [
      row("p1", { tags: ["Promoção", "Verão"] }),
      row("p2", { tags: ["promocao"] }),
      row("p3", { tags: ["Queima de estoque", " PROMOÇÃO "] }),
      row("p4", { tags: [] }),
      row("p5"),
      row("p6", { tags: ["  "] }),
      row("p7", { tags: ["Promoção"] }),
    ];
    it("lista cada etiqueta uma vez, com a grafia mais usada e a contagem", () => {
      expect(tagGroupsOf(TAGGED)).toEqual([
        { value: "Promoção", count: 4 },
        { value: "Queima de estoque", count: 1 },
        { value: "Verão", count: 1 },
      ]);
    });

    it("conta como filtro ligado", () => {
      expect(activeFilterCount({ ...EMPTY_FILTERS, tag: "Promoção" })).toBe(1);
    });
  });
});

describe("alterações em massa", () => {
  it("só monta a alteração com o campo preenchido e válido", () => {
    expect(changeFromInput("availability", "")).toBeNull();
    expect(changeFromInput("priceAdjust", "10,5%")).toEqual({ kind: "priceAdjust", percent: 10.5 });
    for (const bad of ["", "0", "abc", "-95", "900"]) expect(changeFromInput("priceAdjust", bad), bad).toBeNull();
    expect(changeFromInput("category", "  ")).toEqual({ kind: "category", category: "" });
  });

  it("a prévia do reajuste mostra a mesma conta do servidor", () => {
    const text = describeChange({ kind: "priceAdjust", percent: 10 }, ROWS, (c) => String(c));
    expect(text).toContain("3 itens com reajuste de +10%");
    expect(text).toContain("a: 3000 → 3300");
  });

  it("responsável e quem vê: só vai o que mudou, e o resumo diz os dois", () => {
    const say = (owner: string, level: string) => describeChange(scopeFromInput(owner, level)!, ROWS, String, (id) => (id === null ? "Empresa" : "Ana"));
    expect(scopeFromInput(KEEP_VALUE, KEEP_VALUE)).toBeNull();
    expect(scopeFromInput("", KEEP_VALUE)).toEqual({ kind: "scope", ownerMemberId: null });
    expect(scopeFromInput(KEEP_VALUE, "admins")).toEqual({ kind: "scope", visibility: "admins" });
    expect(say("m1", "admins")).toBe("3 itens: responsável passa a “Ana” e quem vê, a “Só a gestão”.");
    expect(say("", KEEP_VALUE)).toBe("3 itens: responsável passa a “Empresa”.");
  });

  it("envia em lotes e soma o resultado", async () => {
    const sizes: number[] = [];
    const totals = await runBulk(Array.from({ length: 250 }, (_, i) => i), async (chunk) => {
      sizes.push(chunk.length);
      return { updated: chunk.length, unchanged: 0, errors: [] };
    });
    expect(totals.updated).toBe(250);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(100);
  });

  it("guarda de cada recusa o item, mesmo com nomes repetidos", async () => {
    const totals = await runBulk(["a", "b"], async (chunk) => ({
      updated: 0,
      unchanged: 0,
      errors: chunk.map((itemId) => ({ itemId, name: "Item igual", message: "Sem acesso" })),
    }));
    expect(totals.errors.map((error) => error.itemId)).toEqual(["a", "b"]);
  });
});

describe("fotos no formulário", () => {
  it("reduz só o que passa do limite e mantém a proporção", () => {
    expect(scaledSize(4000, 3000)).toEqual({ width: 1600, height: 1200 });
    expect(scaledSize(800, 600)).toEqual({ width: 800, height: 600 });
  });
  it("reordena a lista de endereços", () => {
    expect(moveImage(["a", "b", "c"], 2, 0)).toEqual(["c", "a", "b"]);
    expect(moveImage(["a"], 0, 3)).toEqual(["a"]);
    expect(imageList(" a \n\nb")).toEqual(["a", "b"]);
  });
});
