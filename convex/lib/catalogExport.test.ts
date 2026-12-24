import { describe, expect, test } from "vitest";
import { parseCsv } from "./csv";
import { normalizeProduct } from "./catalog";
import { rowToProduct, suggestCatalogMapping } from "./catalogImport";
import {
  NONE_VALUE,
  applyCatalogFilter,
  buildFileColumns,
  catalogExportFilterError,
  cellValue,
  exportFileName,
  exportFilterCount,
  formatMoneyText,
  resolveColumns,
  sortForExport,
  type ExportableDoc,
} from "./catalogExport";
import { buildCatalogCsv, buildCatalogXlsx } from "./catalogExportFile";
import * as XLSX from "xlsx";
import { validateFieldValues, type FieldDef } from "./catalogFieldValues";
import { foldForSearch } from "./searchFold";

function doc(over: Partial<ExportableDoc> & { code: string; name: string }): ExportableDoc {
  const base: ExportableDoc = {
    _id: `id-${over.code}`,
    code: over.code,
    name: over.name,
    sortName: over.name.toLowerCase(),
    searchText: foldForSearch(`${over.name} ${over.brand ?? ""} ${over.category ?? ""}`),
    availability: "available",
    visible: true,
    priceCents: 1000,
    hasPhoto: true,
    imageUrls: ["https://x.test/a.jpg"],
    aliases: [],
    tags: [],
    attributes: [],
    variants: [],
  };
  return { ...base, ...over };
}

const catalog: ExportableDoc[] = [
  doc({ code: "A1", name: "Base Líquida", brand: "Marca A", category: "Maquiagem", priceCents: 2970 }),
  doc({ code: "B2", name: "Shampoo", brand: "Marca B", category: "Cabelos", priceCents: 4500, visible: false }),
  doc({ code: "C3", name: "Esmalte", category: "Manicure", priceCents: 990, availability: "unavailable", hasPhoto: false, imageUrls: [] }),
  doc({ code: "D4", name: "Bolsa", brand: "Marca A", priceCents: 15000, availability: "on_request" }),
];

describe("filtro da exportação", () => {
  test("sem filtro leva tudo; cada filtro restringe", () => {
    const codes = (f: Parameters<typeof applyCatalogFilter>[1]) => applyCatalogFilter(catalog, f).map((p) => p.code);
    expect(codes({})).toEqual(["A1", "B2", "C3", "D4"]);
    expect(codes({ category: "Cabelos" })).toEqual(["B2"]);
    expect(codes({ brand: "Marca A" })).toEqual(["A1", "D4"]);
    expect(codes({ brand: NONE_VALUE })).toEqual(["C3"]);
    expect(codes({ category: NONE_VALUE })).toEqual(["D4"]);
    expect(codes({ visibility: "ocultos" })).toEqual(["B2"]);
    expect(codes({ visibility: "visiveis" })).toEqual(["A1", "C3", "D4"]);
    expect(codes({ availability: "unavailable" })).toEqual(["C3"]);
    expect(codes({ missing: "foto" })).toEqual(["C3"]);
    const tagged = catalog.map((p, i) => ({ ...p, tags: i === 0 ? ["Queima de estoque"] : i === 1 ? ["queima de ESTOQUE", "Promoção"] : [] }));
    const tagCodes = (tag: string) => applyCatalogFilter(tagged, { tag }).map((p) => p.code);
    expect(tagCodes("Queima de Estoque")).toEqual(["A1", "B2"]);
    expect(tagCodes("promocao")).toEqual(["B2"]);
    expect(tagCodes(NONE_VALUE)).toEqual(["C3", "D4"]);
    expect(codes({ missing: "marca" })).toEqual(["C3"]);
    expect(codes({ minPriceCents: 1000, maxPriceCents: 5000 })).toEqual(["A1", "B2"]);
  });

  test("busca por palavras, sem acento nem caixa; filtros se combinam", () => {
    expect(applyCatalogFilter(catalog, { search: "LIQUIDA base" }).map((p) => p.code)).toEqual(["A1"]);
    expect(applyCatalogFilter(catalog, { search: "marca", brand: "Marca A", maxPriceCents: 3000 }).map((p) => p.code)).toEqual(["A1"]);
    expect(applyCatalogFilter(catalog, { search: "nada disso" })).toEqual([]);
  });

  test("seleção na tela restringe aos ids e ainda respeita os filtros", () => {
    expect(applyCatalogFilter(catalog, { productIds: ["id-B2", "id-D4", "id-fora"] }).map((p) => p.code)).toEqual(["B2", "D4"]);
    expect(applyCatalogFilter(catalog, { productIds: ["id-B2", "id-D4"], visibility: "visiveis" }).map((p) => p.code)).toEqual(["D4"]);
    expect(applyCatalogFilter(catalog, { productIds: [] })).toEqual([]);
  });

  test("conta filtros ligados (a seleção não conta) e valida o que vem do cliente", () => {
    expect(exportFilterCount({})).toBe(0);
    expect(exportFilterCount({ search: "  ", productIds: ["a"] })).toBe(0);
    expect(exportFilterCount({ search: "x", category: "A", minPriceCents: 0 })).toBe(3);
    expect(catalogExportFilterError({})).toBeNull();
    expect(catalogExportFilterError({ minPriceCents: 500, maxPriceCents: 100 })).toMatch(/mínimo passa/);
    expect(catalogExportFilterError({ minPriceCents: -1 })).toMatch(/inválido/);
    expect(catalogExportFilterError({ minPriceCents: 1.5 })).toMatch(/inválido/);
    expect(catalogExportFilterError({ search: "x".repeat(201) })).toMatch(/máximo/);
    expect(catalogExportFilterError({ category: "" })).toMatch(/inválida/);
    expect(catalogExportFilterError({ productIds: Array.from({ length: 5001 }, (_, i) => String(i)) })).toMatch(/no máximo/);
  });
});

describe("colunas", () => {
  test("padrão leva todas; o código nunca sai; ordem canônica; desconhecida é recusada", () => {
    expect(resolveColumns()).toHaveLength(20);
    expect(resolveColumns(["preco", "nome"])).toEqual(["codigo", "nome", "preco"]);
    expect(resolveColumns(["etiquetas", "codigo"])).toEqual(["codigo", "etiquetas"]);
    expect(() => resolveColumns(["segredo"])).toThrow(/desconhecida/);
  });

  test("atributos viram uma coluna por nome; detalhes de variação só quando há", () => {
    const withAttrs = [
      doc({ code: "1", name: "A", attributes: [{ name: "Cor", value: "Rosa" }, { name: "Tamanho", value: "P" }] }),
      doc({ code: "2", name: "B", attributes: [{ name: "Cor", value: "Azul" }] }),
    ];
    const headers = buildFileColumns(withAttrs, resolveColumns(["atributos", "variacoes"])).map((c) => c.header);
    expect(headers).toEqual(["Código", "Variações", "Atributo: Cor", "Atributo: Tamanho"]);
    const rich = [doc({ code: "3", name: "C", variants: [{ name: "P", priceCents: 500 }] })];
    expect(buildFileColumns(rich, resolveColumns(["variacoes"])).map((c) => c.header)).toEqual(["Código", "Variações", "Variações (detalhes)"]);
  });

  test("valores: dinheiro em texto ou número, sim/não, listas e variações", () => {
    const p = doc({
      code: "X",
      name: "Produto",
      priceCents: 2970,
      compareAtPriceCents: 3500,
      availability: "on_request",
      visible: false,
      imageUrls: ["https://a/1.jpg", "https://a/2.jpg"],
      aliases: ["um", "dois"],
      tags: ["t"],
      variants: [{ name: "Rosa", quantity: 5 }, { name: "P" }],
    });
    const col = (id: string) => ({ id, header: id, kind: "text" as const });
    expect(cellValue(p, col("preco"), false)).toBe("29,70");
    expect(cellValue(p, col("preco"), true)).toBe(29.7);
    expect(cellValue(p, col("preco_original"), false)).toBe("35,00");
    expect(cellValue(doc({ code: "Y", name: "Z" }), col("preco_original"), true)).toBe("");
    expect(cellValue(p, col("disponibilidade"), false)).toBe("Sob encomenda");
    expect(cellValue(p, col("visivel"), false)).toBe("Não");
    expect(cellValue(p, col("imagens"), false)).toBe("https://a/1.jpg|https://a/2.jpg");
    expect(cellValue(p, col("variacoes"), false)).toBe("Rosa:5|P");
    expect(cellValue(p, col("apelidos"), false)).toBe("um;dois");
    expect(formatMoneyText(5)).toBe("0,05");
  });

  test("ordem do arquivo e nome do arquivo", () => {
    expect(sortForExport(catalog).map((p) => p.code)).toEqual(["A1", "D4", "C3", "B2"]);
    expect(exportFileName("xlsx", Date.UTC(2026, 11, 1))).toBe("hnbcrm-produtos-2026-12-01.xlsx");
    expect(exportFileName("csv", Date.UTC(2026, 0, 9))).toBe("hnbcrm-produtos-2026-01-09.csv");
  });
});

describe("arquivo", () => {
  const rich: ExportableDoc[] = [
    doc({
      code: "uuid-1",
      name: "4.15 Marrom Canela",
      brand: "Corviva",
      category: "Cabelos",
      description: "Tintura; linha \"profissional\"\ncom quebra",
      priceCents: 1200,
      compareAtPriceCents: 1500,
      availability: "available",
      imageUrls: ["https://x.test/a.jpg", "https://x.test/b.jpg"],
      aliases: ["canela"],
      tags: ["tintura"],
      attributes: [{ name: "Cor", value: "Marrom" }],
      variants: [{ name: "Cor 1", quantity: 5 }, { name: "Cor 2", quantity: 0 }],
    }),
    doc({ code: "uuid-2", name: "Cera", priceCents: 150, visible: false, availability: "unavailable", imageUrls: [], hasPhoto: false }),
  ];

  test("CSV: ponto e vírgula, BOM e cabeçalhos que o importador reconhece", () => {
    const csv = buildCatalogCsv(rich, resolveColumns());
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    const parsed = parseCsv(csv);
    expect(parsed.delimiter).toBe(";");
    expect(parsed.rows).toHaveLength(2);
    const mapping = suggestCatalogMapping(parsed.headers);
    expect(mapping.ignored).toEqual([]);
    expect(Object.keys(mapping.fields).sort()).toEqual(
      ["availability", "aliases", "brand", "category", "code", "externalCode", "compareAtPrice", "description", "imageUrls", "itemType", "name", "price", "tags", "variants", "visible", "quantity", "visibility", "owner"].sort(),
    );
    expect(mapping.attributes).toEqual([{ header: "Atributo: Cor", name: "Cor" }]);
  });

  test("ida e volta: exportar e reimportar não muda nenhum produto", () => {
    const parsed = parseCsv(buildCatalogCsv(rich, resolveColumns()));
    const mapping = suggestCatalogMapping(parsed.headers);
    parsed.rows.forEach((row, i) => {
      const result = rowToProduct(row, mapping);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const back = normalizeProduct(result.input);
      const original = normalizeProduct({
        code: rich[i].code,
        name: rich[i].name,
        brand: rich[i].brand,
        category: rich[i].category,
        description: rich[i].description,
        priceCents: rich[i].priceCents,
        compareAtPriceCents: rich[i].compareAtPriceCents,
        availability: rich[i].availability,
        visible: rich[i].visible,
        imageUrls: rich[i].imageUrls,
        aliases: rich[i].aliases,
        tags: rich[i].tags,
        attributes: rich[i].attributes,
        variants: rich[i].variants,
      });
      expect(back).toEqual(original);
    });
  });

  test("CSV: texto que começa com sinal de fórmula é neutralizado", () => {
    const csv = buildCatalogCsv([doc({ code: "F", name: "=SOMA(A1)" })], resolveColumns(["nome"]));
    expect(csv).toContain("'=SOMA(A1)");
  });

  test("Excel: texto continua texto, preço vira número com duas casas", () => {
    const bytes = buildCatalogXlsx(rich, resolveColumns(["nome", "preco", "descricao"]));
    const book = XLSX.read(bytes, { type: "array", cellNF: true });
    const sheet = book.Sheets["Produtos"];
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { raw: true });
    expect(rows).toHaveLength(2);
    expect(rows[0]["Nome"]).toBe("4.15 Marrom Canela");
    expect(typeof rows[0]["Nome"]).toBe("string");
    expect(rows[0]["Preço"]).toBe(12);
    expect(rows[1]["Preço"]).toBe(1.5);
    expect(rows[0]["Descrição"]).toContain("quebra");
    // Ordem das colunas: Código, Nome, Descrição, Preço.
    expect(sheet["D2"].z).toBe("#,##0.00");
    expect(sheet["B2"].t).toBe("s");
  });

  test("Excel exportado volta ao importador com os mesmos valores", () => {
    const bytes = buildCatalogXlsx(rich, resolveColumns());
    const book = XLSX.read(bytes, { type: "array" });
    const csv = XLSX.utils.sheet_to_csv(book.Sheets["Produtos"]);
    const parsed = parseCsv(csv);
    const mapping = suggestCatalogMapping(parsed.headers);
    const first = rowToProduct(parsed.rows[0], mapping);
    expect(first.ok && first.input.priceCents).toBe(1200);
    expect(first.ok && first.input.code).toBe("uuid-1");
    const second = rowToProduct(parsed.rows[1], mapping);
    expect(second.ok && second.input.priceCents).toBe(150);
    expect(second.ok && second.input.visible).toBe(false);
  });
});

describe("campos do ramo: exportar e importar de volta", () => {
  const defs: FieldDef[] = [
    { key: "area", label: "Área", type: "number", unit: "m²", order: 1 },
    { key: "marca", label: "Marca", type: "text", order: 0 },
    { key: "vagas", label: "Vagas", type: "number", order: 2 },
    { key: "usos", label: "Usos", type: "multiselect", options: ["Loja", "Escritório"], order: 3 },
    { key: "entrega", label: "Entrega", type: "date", order: 4 },
    { key: "mobiliado", label: "Mobiliado", type: "boolean", order: 5 },
    { key: "velho", label: "Velho", type: "text", order: 6, archivedAt: 1 },
  ];
  const fields = { area: 1234.567, marca: "=Aurora", vagas: -2, usos: ["Loja", "Escritório"], entrega: "2027-01-05", mobiliado: false };
  const items = [doc({ code: "A1", name: "Sala", brand: "Corviva", fields: { ...fields, velho: "x" } }), doc({ code: "B2", name: "Loja" })];

  test("uma coluna por campo ativo, na ordem da tela; nome igual ao de coluna fixa ganha prefixo", () => {
    const headers = (keys?: string[]) => buildFileColumns(items, resolveColumns(keys), defs).map((c) => c.header);
    expect(headers(["campos"])).toEqual(["Código", "Campo: Marca", "Área", "Vagas", "Usos", "Entrega", "Mobiliado"]);
    expect(headers(["nome"])).toEqual(["Código", "Nome"]);
  });

  test.each(["csv", "xlsx"])("%s volta com os mesmos valores, sem mapear nada", (format) => {
    const csv =
      format === "csv"
        ? buildCatalogCsv(items, resolveColumns(), defs)
        : XLSX.utils.sheet_to_csv(XLSX.read(buildCatalogXlsx(items, resolveColumns(), defs), { type: "array" }).Sheets["Produtos"]);
    const parsed = parseCsv(csv);
    const mapping = suggestCatalogMapping(parsed.headers, defs);
    expect(mapping.ignored).toEqual([]);
    const [first, second] = parsed.rows.map((row) => rowToProduct(row, mapping));
    if (!first.ok || !second.ok) throw new Error("linha recusada");
    expect(first.input.brand).toBe("Corviva");
    expect(validateFieldValues(defs, first.input.fields ?? {})).toEqual({ ok: true, fields });
    expect(second.input.fields).toBeUndefined();
  });

  test("célula vazia só apaga quando a pessoa pediu", () => {
    const mapping = suggestCatalogMapping(["nome", "preco", "Vagas"], defs);
    const row = { nome: "Sala", preco: "10", Vagas: "" };
    const read = (mode: "keep" | "clear") => {
      const result = rowToProduct(row, mapping, mode);
      return result.ok ? result.input.fields : null;
    };
    expect(read("keep")).toBeUndefined();
    expect(read("clear")).toEqual({ vagas: null });
  });
});
