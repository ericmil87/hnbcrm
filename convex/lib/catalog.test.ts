import { describe, expect, test } from "vitest";
import {
  CatalogValidationError,
  closestWords,
  editDistance,
  matchedTerms,
  normalizeProduct,
  rankProducts,
  scoreProduct,
  searchTokens,
} from "./catalog";
import { parseAvailability, parseImageUrls, parsePriceCents, parseVariants, rowToProduct, suggestCatalogMapping } from "./catalogImport";

describe("normalizeProduct", () => {
  test("deriva código estável de nome + marca quando não há código", () => {
    const a = normalizeProduct({ name: "  Máscara  Capilar ", brand: "Marca Ç", priceCents: 1000 });
    const b = normalizeProduct({ name: "mascara capilar", brand: "marca c", priceCents: 2000 });
    expect(a.code).toBe("auto:mascara-capilar--marca-c");
    expect(b.code).toBe(a.code);
    expect(a.name).toBe("Máscara Capilar");
  });

  test("preço original só fica quando é maior que o atual", () => {
    expect(normalizeProduct({ name: "x", priceCents: 900, compareAtPriceCents: 1500 }).compareAtPriceCents).toBe(1500);
    expect(normalizeProduct({ name: "x", priceCents: 900, compareAtPriceCents: 900 }).compareAtPriceCents).toBeUndefined();
  });

  test("recusa preço quebrado, imagem sem https e variação repetida", () => {
    for (const bad of [
      { name: "x", priceCents: 9.5 },
      { name: "x", priceCents: -1 },
      { name: "x", priceCents: Number.NaN },
      { name: " ", priceCents: 1 },
      { name: "x", priceCents: 1, imageUrls: ["http://exemplo.com/a.png"] },
      { name: "x", priceCents: 1, variants: [{ name: "Cor 1" }, { name: "COR 1" }] },
    ]) {
      expect(() => normalizeProduct(bad)).toThrow(CatalogValidationError);
    }
  });
});

describe("busca determinística", () => {
  const catalog = [
    normalizeProduct({ code: "A1", name: "Base Líquida Matte", brand: "Marca A", priceCents: 1000 }),
    normalizeProduct({ code: "A2", name: "Base Líquida Glow", brand: "Marca B", priceCents: 2000 }),
    normalizeProduct({ code: "B1", name: "Removedor de Cera Depilatória", priceCents: 3000, aliases: ["tira cera"] }),
  ];
  const codes = (q: string) => rankProducts(catalog, q).map((r) => r.product.code);

  test("ignora acento, caixa e palavras de pergunta", () => {
    expect(searchTokens("Quanto custa a base líquida?")).toEqual(["base", "liquida"]);
    expect(codes("BASE LIQUIDA MATTE")[0]).toBe("A1");
  });

  test("código e apelido exatos vencem", () => {
    expect(codes("b1")[0]).toBe("B1");
    expect(codes("Tira Cera")[0]).toBe("B1");
  });

  test("empate tem ordem estável por nome", () => {
    expect(codes("base liquida")).toEqual(["A2", "A1"]);
    expect(rankProducts([...catalog].reverse(), "base liquida").map((r) => r.product.code)).toEqual(["A2", "A1"]);
  });

  test("o que não existe não casa", () => {
    expect(codes("esmalte")).toEqual([]);
    expect(codes("   ")).toEqual([]);
  });
});

describe("erro de digitação", () => {
  const vocabulary = ["base", "matte", "depilatoria", "removedor", "cera", "300ml", "500ml", "esmalte"];

  test("troca, falta e letras invertidas acham a palavra do catálogo", () => {
    expect(closestWords("baze", vocabulary)).toEqual(["base"]);
    expect(closestWords("esmlate", vocabulary)).toEqual(["esmalte"]);
    expect(closestWords("depilatora", vocabulary)).toEqual(["depilatoria"]);
  });

  test("medida, palavra curta e palavra distante não são corrigidas", () => {
    expect(closestWords("400ml", vocabulary)).toEqual([]);
    expect(closestWords("cer", vocabulary)).toEqual([]);
    expect(closestWords("shampoo", vocabulary)).toEqual([]);
    expect(editDistance("base", "cola", 1)).toBe(2);
  });

  test("no empate, o tipo do produto (primeiro termo) vem antes do complemento", () => {
    const list = [
      normalizeProduct({ code: "T1", name: "Coloração Vermelho Intenso", priceCents: 1 }),
      normalizeProduct({ code: "E1", name: "Esmalte Cremoso", priceCents: 1 }),
    ];
    for (const [query, alternatives] of [
      ["esmalte vermelho", undefined],
      ["esmlate vermelho", new Map([["esmlate", ["esmalte"]]])],
    ] as const) {
      expect(rankProducts(list, query, alternatives).map((r) => r.product.code)).toEqual(["E1", "T1"]);
    }
  });

  test("a palavra escrita certa pontua mais que a corrigida", () => {
    const product = normalizeProduct({ code: "A1", name: "Base Matte", priceCents: 1 });
    const alternatives = new Map([["baze", ["base"]]]);
    expect(scoreProduct(product, "baze", alternatives)).toBeGreaterThan(0);
    expect(scoreProduct(product, "baze", alternatives)).toBeLessThan(scoreProduct(product, "base"));
    expect(matchedTerms(product, "baze mate esmalte", alternatives)).toBe(1);
  });
});

describe("importação", () => {
  test("preços em vários formatos viram centavos", () => {
    expect(parsePriceCents("29.7")).toBe(2970);
    expect(parsePriceCents("29,70")).toBe(2970);
    expect(parsePriceCents("R$ 1.234,56")).toBe(123456);
    expect(parsePriceCents("1,234.56")).toBe(123456);
    expect(parsePriceCents("1.234")).toBe(123400);
    expect(parsePriceCents("0.15")).toBe(15);
    expect(parsePriceCents("2")).toBe(200);
    for (const bad of ["", "grátis", "-5", "12.", "1,2345"]) expect(parsePriceCents(bad)).toBeNull();
  });

  test("várias imagens, sem quebrar vírgula do próprio endereço", () => {
    expect(parseImageUrls("https://x.test/a,1.png|https://x.test/b.png , https://x.test/c.png;")).toEqual([
      "https://x.test/a,1.png",
      "https://x.test/b.png",
      "https://x.test/c.png",
    ]);
  });

  test("variações e disponibilidade", () => {
    expect(parseVariants("Cor 1:5|COR:F2:0| M ")).toEqual([
      { name: "Cor 1", quantity: 5 },
      { name: "COR:F2", quantity: 0 },
      { name: "M" },
    ]);
    expect(parseAvailability("Sob encomenda")).toBe("on_request");
    expect(parseAvailability("NÃO")).toBe("unavailable");
    expect(parseAvailability("talvez")).toBeNull();
  });

  test("reconhece colunas em português e atributos livres", () => {
    const headers = ["id", "Nome", "Preço", "preco_original", "visivel", "imagens", "variacoes", "Atributo: Tipo de pele", "custo"];
    const mapping = suggestCatalogMapping(headers);
    expect(mapping.fields.code).toBe("id");
    expect(mapping.fields.compareAtPrice).toBe("preco_original");
    expect(mapping.ignored).toEqual(["custo"]);
    const row = rowToProduct(
      { id: "u-1", Nome: "Base", "Preço": "29,70", preco_original: "", visivel: "NAO", imagens: "https://x.test/a.webp, https://x.test/b.webp", variacoes: "Cor 1:2", "Atributo: Tipo de pele": "Oleosa", custo: "10" },
      mapping,
    );
    expect(row).toEqual({
      ok: true,
      input: {
        code: "u-1",
        name: "Base",
        priceCents: 2970,
        priceMode: "fixed",
        visible: false,
        imageUrls: ["https://x.test/a.webp", "https://x.test/b.webp"],
        variants: [{ name: "Cor 1", quantity: 2 }],
        attributes: [{ name: "Tipo de pele", value: "Oleosa" }],
      },
    });
  });

  test("valor ilegível é erro, nunca chute", () => {
    const mapping = suggestCatalogMapping(["nome", "preco", "visivel"]);
    // "a combinar" virou preço sob consulta (serviços); texto qualquer continua erro.
    expect(rowToProduct({ nome: "x", preco: "depende", visivel: "" }, mapping).ok).toBe(false);
    expect(rowToProduct({ nome: "x", preco: "1", visivel: "quem sabe" }, mapping).ok).toBe(false);
  });
});
