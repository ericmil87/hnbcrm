import { describe, expect, test } from "vitest";
import { normalizeProduct } from "./catalog";
import { rowToProduct, suggestCatalogMapping } from "./catalogImport";
import { buildFileColumns, cellValue, resolveColumns, type ExportableDoc } from "./catalogExport";
import { applyClear, restrictInput } from "./catalogImportDiff";

describe("código externo: regras", () => {
  test("normaliza, é opcional e não entra na busca do atendente", () => {
    const p = normalizeProduct({ code: "A1", externalCode: "  4524 ", name: "Argola", priceCents: 200 });
    expect(p.externalCode).toBe("4524");
    expect(p.searchText).not.toContain("4524");
    expect("externalCode" in normalizeProduct({ name: "Sem", priceCents: 100, externalCode: "  " })).toBe(false);
    expect(() => normalizeProduct({ name: "Longo", priceCents: 100, externalCode: "x".repeat(81) })).toThrow(/Código externo/);
  });

  test("id + sku: o id é a chave e o sku é o código externo", () => {
    const mapping = suggestCatalogMapping(["id", "nome", "preco", "sku"]);
    expect(mapping.fields.code).toBe("id");
    expect(mapping.fields.externalCode).toBe("sku");
    // A ordem das colunas não muda a decisão.
    expect(suggestCatalogMapping(["sku", "id", "nome"]).fields).toMatchObject({ code: "id", externalCode: "sku" });
  });

  test("só sku continua sendo a chave (planilhas antigas)", () => {
    const mapping = suggestCatalogMapping(["SKU", "Nome", "Preço"]);
    expect(mapping.fields.code).toBe("SKU");
    expect(mapping.fields.externalCode).toBeUndefined();
  });

  test("cabeçalho 'Código externo' é reconhecido; célula vazia apaga com a opção 'apagar'", () => {
    const mapping = suggestCatalogMapping(["Código", "Código externo", "Nome", "Preço"]);
    expect(mapping.fields.externalCode).toBe("Código externo");
    const filled = rowToProduct({ "Código": "A1", "Código externo": "4524", "Nome": "Argola", "Preço": "2" }, mapping);
    expect(filled.ok && filled.input.externalCode).toBe("4524");
    const empty = rowToProduct({ "Código": "A1", "Código externo": "", "Nome": "Argola", "Preço": "2" }, mapping, "clear");
    expect(empty.ok && empty.input.clear).toContain("externalCode");
    const kept = rowToProduct({ "Código": "A1", "Código externo": "", "Nome": "Argola", "Preço": "2" }, mapping, "keep");
    expect(kept.ok && kept.input.clear).toBeUndefined();
  });

  test("campos à escolha: só o código externo muda", () => {
    const { input, clear } = restrictInput(
      { code: "A1", externalCode: "9", name: "Outro nome", priceCents: 1 },
      ["externalCode", "brand"],
      new Set(["externalCode"] as const),
    );
    expect(input).toEqual({ code: "A1", externalCode: "9" });
    expect(clear).toEqual(["externalCode"]);
    expect(applyClear({ name: "x", priceCents: 1, externalCode: "9" }, ["externalCode"]).externalCode).toBeUndefined();
  });

  test("exportação tem a coluna 'Código externo' logo depois do código", () => {
    const doc: ExportableDoc = {
      _id: "p1", code: "A1", externalCode: "4524", name: "Argola", sortName: "argola", searchText: "argola",
      availability: "available", visible: true, priceCents: 200, hasPhoto: false,
      imageUrls: [], aliases: [], tags: [], attributes: [], variants: [],
    };
    const columns = buildFileColumns([doc], resolveColumns());
    expect(columns.slice(0, 3).map((c) => c.header)).toEqual(["Código", "Código externo", "Nome"]);
    expect(cellValue(doc, columns[1], false)).toBe("4524");
    // O arquivo exportado volta a entrar sem mapear nada.
    expect(suggestCatalogMapping(columns.map((c) => c.header)).fields.externalCode).toBe("Código externo");
  });
});
