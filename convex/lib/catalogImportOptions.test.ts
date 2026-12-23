import { describe, expect, test } from "vitest";
import { normalizeProduct } from "./catalog";
import { validateFieldValues } from "./catalogFieldValues";
import { parseCsv } from "./csv";
import { parseVariantDetails, rowToProduct, suggestCatalogMapping } from "./catalogImport";
import {
  applyClear,
  diffProducts,
  emptyDiff,
  mergeDiffs,
  priceChangePercent,
  restrictInput,
  IMPORT_PREVIEW_PRICES,
  UPDATE_FIELDS,
  UPDATE_FIELD_LABELS,
  type ImportDiff,
} from "./catalogImportDiff";
import { buildCatalogCsv, buildCatalogTemplateXlsx } from "./catalogExportFile";
import * as XLSX from "xlsx";
import { resolveColumns, type ExportableDoc } from "./catalogExport";

const read = (csv: string, emptyCells: "keep" | "clear" = "keep") => {
  const parsed = parseCsv(csv);
  const mapping = suggestCatalogMapping(parsed.headers);
  return parsed.rows.map((row) => rowToProduct(row, mapping, emptyCells));
};

describe("célula vazia na planilha", () => {
  const csv = "codigo,nome,preco,marca,categoria,descricao,preco original,apelidos,etiquetas,variacoes\nA1,Base,10,,,,,,,";

  test("manter (padrão): nada é pedido para apagar", () => {
    const [result] = read(csv);
    expect(result.ok && result.input.clear).toBeUndefined();
  });

  test("apagar: só as colunas que existem e estão vazias", () => {
    const [result] = read(csv, "clear");
    expect(result.ok && [...result.input.clear!].sort()).toEqual(
      ["aliases", "brand", "category", "compareAtPrice", "description", "tags", "variants"].sort(),
    );
  });

  test("apagar: coluna preenchida não é apagada e coluna ausente nunca é tocada", () => {
    const [result] = read("codigo,nome,preco,marca\nA1,Base,10,Corviva", "clear");
    expect(result.ok && result.input.clear).toBeUndefined();
    expect(result.ok && result.input.brand).toBe("Corviva");
    const [semMarca] = read("codigo,nome,preco\nA1,Base,10", "clear");
    expect(semMarca.ok && semMarca.input.clear).toBeUndefined();
  });

  test("apagar: atributos só quando há coluna de atributo e todas estão vazias", () => {
    const [vazio] = read("codigo,nome,preco,Atributo: Cor\nA1,Base,10,", "clear");
    expect(vazio.ok && vazio.input.clear).toEqual(["attributes"]);
    const [cheio] = read("codigo,nome,preco,Atributo: Cor\nA1,Base,10,Rosa", "clear");
    expect(cheio.ok && cheio.input.clear).toBeUndefined();
    expect(cheio.ok && cheio.input.attributes).toEqual([{ name: "Cor", value: "Rosa" }]);
  });

  test("applyClear tira só o que foi pedido", () => {
    const product = { name: "B", priceCents: 100, brand: "X", category: "Y", aliases: ["a"], variants: [{ name: "P" }], compareAtPriceCents: 200 };
    expect(applyClear(product, ["brand", "aliases", "compareAtPrice"])).toEqual({
      name: "B", priceCents: 100, category: "Y", aliases: [], variants: [{ name: "P" }],
    });
    expect(applyClear(product, undefined)).toBe(product);
    expect(applyClear(product, [])).toBe(product);
  });
});

describe("variações detalhadas", () => {
  test("lê o JSON que a exportação escreve e recusa o resto", () => {
    expect(parseVariantDetails('[{"name":"P","code":"P1","priceCents":500,"availability":"on_request","quantity":2},{"name":"M"}]')).toEqual([
      { name: "P", code: "P1", priceCents: 500, availability: "on_request", quantity: 2 },
      { name: "M" },
    ]);
    for (const bad of ["não é json", '{"name":"P"}', '[{"name":""}]', '[{"name":"P","priceCents":-1}]', '[{"name":"P","priceCents":1.5}]', '[{"name":"P","availability":"x"}]', '[{"name":"P","code":3}]', "[1]"]) {
      expect(parseVariantDetails(bad)).toBeNull();
    }
  });

  test("o detalhe vale mais que Nome:quantidade; JSON ruim vira erro da linha", () => {
    const details = JSON.stringify([{ name: "P", priceCents: 500 }]).replace(/"/g, '""');
    const [ok] = read(`codigo,nome,preco,variacoes,Variações (detalhes)\nA1,Base,10,P:3,"${details}"`);
    expect(ok.ok && ok.input.variants).toEqual([{ name: "P", priceCents: 500 }]);
    const [bad] = read('codigo,nome,preco,Variações (detalhes)\nA1,Base,10,"[quebrado"');
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.error).toMatch(/Variações \(detalhes\) ilegível/);
  });

  test("ida e volta: variação com preço, código e disponibilidade próprios sobrevive à exportação", () => {
    const doc: ExportableDoc = {
      _id: "1", code: "K1", name: "Kit", sortName: "kit", searchText: "kit", availability: "available", visible: true,
      priceCents: 1000, hasPhoto: false, imageUrls: [], aliases: [], tags: [], attributes: [],
      variants: [
        { name: "Rosa", code: "R1", priceCents: 1200, availability: "on_request", quantity: 4 },
        { name: "Azul", quantity: 0 },
      ],
    };
    const csv = buildCatalogCsv([doc], resolveColumns());
    const [result] = read(csv);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(normalizeProduct(result.input).variants).toEqual(normalizeProduct({ name: "Kit", priceCents: 1000, variants: doc.variants }).variants);
  });
});

describe("resumo do que muda", () => {
  const before = {
    code: "A1", name: "Base", brand: "X", category: "Maquiagem", priceCents: 1000, availability: "available", visible: true,
    imageUrls: [], aliases: [], tags: [], attributes: [], variants: [],
  };
  const after = normalizeProduct({ code: "A1", name: "Base", brand: "X", category: "Cabelos", priceCents: 1500 });
  const empty = (): ImportDiff => emptyDiff();

  test("conta os campos e lista o preço antes e depois", () => {
    const diff = empty();
    diffProducts(diff, before, after);
    expect(diff.fields).toEqual({ category: 1, priceCents: 1 });
    expect(diff.priceChanges).toEqual([{ code: "A1", name: "Base", beforeCents: 1000, afterCents: 1500 }]);
    expect(diff.priceChangeCount).toBe(1);
  });

  test("produto igual não conta; lista de preços tem teto mas a contagem não", () => {
    const diff = empty();
    diffProducts(diff, { ...before, category: "Cabelos", priceCents: 1500 }, after);
    expect(diff).toEqual(empty());
    for (let i = 0; i < IMPORT_PREVIEW_PRICES + 5; i++) diffProducts(diff, { ...before, code: `C${i}` }, after);
    expect(diff.priceChanges).toHaveLength(IMPORT_PREVIEW_PRICES);
    expect(diff.priceChangeCount).toBe(IMPORT_PREVIEW_PRICES + 5);
  });

  test("somar lotes", () => {
    const a: ImportDiff = { ...emptyDiff(), fields: { priceCents: 2 }, priceChanges: [{ code: "1", name: "a", beforeCents: 1, afterCents: 2 }], priceChangeCount: 2 };
    const b: ImportDiff = { ...emptyDiff(), fields: { priceCents: 1, name: 1 }, priceChanges: [{ code: "2", name: "b", beforeCents: 3, afterCents: 4 }], priceChangeCount: 1 };
    const total = mergeDiffs(a, b);
    expect(total.fields).toEqual({ priceCents: 3, name: 1 });
    expect(total.priceChangeCount).toBe(3);
    expect(total.priceChanges.map((c) => c.code)).toEqual(["1", "2"]);
  });
});

describe("campos que a importação pode mudar", () => {
  const input = { code: "A1", name: "Novo nome", priceCents: 500, brand: "Outra", category: "Cabelos", availability: "unavailable" as const, visible: false, imageUrls: ["https://x.test/a.jpg"], tags: ["t"] };

  test("sem restrição, tudo passa", () => {
    expect(restrictInput(input, ["brand"], undefined)).toEqual({ input, clear: ["brand"] });
  });

  test("só o que foi liberado passa; o código sempre fica", () => {
    const result = restrictInput(input, undefined, new Set(["price", "availability"]));
    expect(result.input).toEqual({ code: "A1", priceCents: 500, availability: "unavailable" });
    expect(result.clear).toBeUndefined();
  });

  test("o pedido de apagar também respeita os campos liberados", () => {
    const result = restrictInput(input, ["brand", "category", "compareAtPrice"], new Set(["category", "compareAtPrice"]));
    expect(result.clear).toEqual(["category", "compareAtPrice"]);
    expect(restrictInput(input, ["brand"], new Set(["price"])).clear).toBeUndefined();
  });

  test("nenhum campo liberado só deixa o código", () => {
    expect(restrictInput(input, undefined, new Set()).input).toEqual({ code: "A1" });
  });

  test("a lista de campos cobre exatamente o que o resumo conhece", () => {
    expect(UPDATE_FIELDS).toHaveLength(19);
    expect(new Set(UPDATE_FIELDS).size).toBe(19);
    for (const field of UPDATE_FIELDS) expect(UPDATE_FIELD_LABELS[field]).toBeTruthy();
  });
});

describe("alerta de reajuste", () => {
  test("percentual da mudança", () => {
    expect(priceChangePercent(1200, 120000)).toBe(9900);
    expect(priceChangePercent(1000, 1250)).toBe(25);
    expect(priceChangePercent(1000, 500)).toBe(50);
    expect(priceChangePercent(0, 100)).toBe(100);
    expect(priceChangePercent(300, 300)).toBe(0);
    expect(priceChangePercent(3, 4)).toBe(33.3);
  });

  test("separa só os reajustes acima do limite, com o percentual", () => {
    const base = { code: "A1", name: "Base", brand: "X", priceCents: 1200, availability: "available", visible: true, imageUrls: [], aliases: [], tags: [], attributes: [], variants: [] };
    const diff = emptyDiff();
    diffProducts(diff, base, normalizeProduct({ code: "A1", name: "Base", brand: "X", priceCents: 120000 }), 30);
    diffProducts(diff, { ...base, code: "B2" }, normalizeProduct({ code: "B2", name: "Base", brand: "X", priceCents: 1300 }), 30);
    expect(diff.priceChangeCount).toBe(2);
    expect(diff.priceAlertCount).toBe(1);
    expect(diff.priceAlerts).toEqual([{ code: "A1", name: "Base", beforeCents: 1200, afterCents: 120000, percent: 9900 }]);
  });

  test("sem limite ou limite zero não alerta", () => {
    const base = { code: "A1", name: "Base", priceCents: 1000 };
    for (const limit of [undefined, 0]) {
      const diff = emptyDiff();
      diffProducts(diff, base, normalizeProduct({ code: "A1", name: "Base", priceCents: 999999 }), limit);
      expect(diff.priceAlertCount).toBe(0);
    }
  });

  test("somar lotes soma os alertas", () => {
    const a = { ...emptyDiff(), priceAlertCount: 2, priceAlerts: [{ code: "1", name: "a", beforeCents: 1, afterCents: 9, percent: 800 }] };
    const b = { ...emptyDiff(), priceAlertCount: 1, priceAlerts: [{ code: "2", name: "b", beforeCents: 1, afterCents: 9, percent: 800 }] };
    const total = mergeDiffs(a, b);
    expect(total.priceAlertCount).toBe(3);
    expect(total.priceAlerts.map((x) => x.code)).toEqual(["1", "2"]);
  });
});

describe("quantidade, quem vê e responsável", () => {
  const csv = (quantity: string, sees = "", owner = "") => `nome;preco;Quantidade;Quem vê;Responsável\nSala;10;${quantity};${sees};${owner}`;

  test("lê as três colunas; vazio não manda nada", () => {
    expect(read(csv("12", "gestão", " Ana Lima "))[0]).toMatchObject({ ok: true, input: { quantity: 12, visibility: "admins", owner: "Ana Lima" } });
    expect(read(csv("0", "EQUIPE", "'=Ana"))[0]).toMatchObject({ ok: true, input: { quantity: 0, visibility: "team", owner: "=Ana" } });
    const empty = read(csv(""))[0];
    for (const key of ["quantity", "visibility", "owner"]) expect(empty.ok && empty.input, key).not.toHaveProperty(key);
  });

  test("célula vazia com \"apagar\" tira só a quantidade", () => {
    const [row] = read(csv(""), "clear");
    expect(row).toMatchObject({ ok: true, input: { quantity: null } });
    for (const key of ["visibility", "owner"]) expect(row.ok && row.input, key).not.toHaveProperty(key);
  });

  test("valor ilegível é erro da linha", () => {
    for (const value of ["1.000", "2,5", "-1", "muitos", "1234567"]) expect(read(csv(value))[0], value).toMatchObject({ ok: false, error: expect.stringContaining("Quantidade") });
    expect(read(csv("", "privado"))[0]).toMatchObject({ ok: false, error: expect.stringContaining("Equipe ou Gestão") });
  });
});

describe("planilha modelo", () => {
  const book = () => XLSX.read(buildCatalogTemplateXlsx(), { type: "array" });

  test("tem as colunas da exportação, quatro exemplos (um serviço) e a aba de instruções", () => {
    const wb = book();
    expect(wb.SheetNames).toEqual(["Produtos", "Como preencher"]);
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets["Produtos"]);
    expect(rows).toHaveLength(4);
    expect(Object.keys(rows[0])).toEqual([
      "Código", "Código externo", "Nome", "Marca", "Categoria", "Descrição", "Produto ou serviço", "Preço", "Preço original", "Disponibilidade", "Quantidade", "Visível", "Quem vê", "Responsável", "Imagens", "Variações", "Apelidos", "Etiquetas", "Atributo: Cor",
    ]);
    const help = XLSX.utils.sheet_to_csv(wb.Sheets["Como preencher"]);
    expect(help).toContain("Apague as quatro linhas de exemplo");
    expect(help).toContain("Disponibilidade");
  });

  test("quem não edita todos (`canEditAll: false`) recebe o modelo sem Responsável, na planilha e nas instruções", () => {
    const own = XLSX.read(buildCatalogTemplateXlsx([], { canEditAll: false }), { type: "array" });
    const headers = parseCsv(XLSX.utils.sheet_to_csv(own.Sheets["Produtos"])).headers;
    const all = parseCsv(XLSX.utils.sheet_to_csv(book().Sheets["Produtos"])).headers;
    expect(headers).toEqual(all.filter((header) => header !== "Responsável"));
    expect(XLSX.utils.sheet_to_csv(own.Sheets["Como preencher"])).not.toContain("Responsável,");
    const full = XLSX.read(buildCatalogTemplateXlsx([], { canEditAll: true }), { type: "array" });
    expect(XLSX.utils.sheet_to_csv(full.Sheets["Como preencher"])).toContain("Responsável,");
  });

  test("o modelo é importável como está (e os exemplos não usam dados reais)", () => {
    const csv = XLSX.utils.sheet_to_csv(book().Sheets["Produtos"]);
    const parsed = parseCsv(csv);
    const mapping = suggestCatalogMapping(parsed.headers);
    expect(mapping.ignored).toEqual([]);
    const items = parsed.rows.map((row) => rowToProduct(row, mapping));
    expect(items.every((item) => item.ok)).toBe(true);
    const first = items[0].ok ? items[0].input : null;
    expect(first).toMatchObject({ code: "BASE-01", priceCents: 5990, compareAtPriceCents: 6990, availability: "available", visible: true });
    expect(first?.variants).toEqual([{ name: "Bege claro", quantity: 10 }, { name: "Bege médio", quantity: 5 }]);
    expect(first?.imageUrls?.every((u) => u.startsWith("https://exemplo.com/"))).toBe(true);
    expect(items[2].ok && items[2].input.visible).toBe(false);
    expect(items[1].ok && items[1].input.availability).toBe("on_request");
    expect(items[3].ok && items[3].input).toMatchObject({ itemType: "service", priceMode: "on_quote", priceCents: 0 });
    expect(items.map((item) => item.ok && item.input.quantity)).toEqual([15, undefined, 0, undefined]);
    // Quem vê e responsável vazios: o modelo serve a quem só cadastra em nome próprio.
    expect(items.some((item) => item.ok && (item.input.visibility !== undefined || item.input.owner !== undefined))).toBe(false);
  });

  test("campos do ramo: uma coluna por campo ativo, na ordem, com exemplo que a importação aceita e instrução", () => {
    const defs = [
      { key: "mobilia", label: "Mobília", type: "select" as const, order: 2, options: ["Sim", "Parcial"] },
      { key: "quartos", label: "Quartos", type: "number" as const, order: 1, required: true },
      { key: "marca", label: "Marca", type: "text" as const, order: 3 },
      { key: "extras", label: "Extras", type: "multiselect" as const, order: 4, options: ["Vaga", "Piscina", "Sacada"] },
      { key: "pet", label: "Aceita pet", type: "boolean" as const, order: 5 },
      { key: "entrega", label: "Entrega", type: "date" as const, order: 6 },
      { key: "velho", label: "Velho", type: "text" as const, order: 0, archivedAt: 1 },
    ];
    const wb = XLSX.read(buildCatalogTemplateXlsx(defs), { type: "array" });
    const parsed = parseCsv(XLSX.utils.sheet_to_csv(wb.Sheets["Produtos"]));
    expect(parsed.headers.slice(-6)).toEqual(["Quartos", "Mobília", "Campo: Marca", "Extras", "Aceita pet", "Entrega"]);
    const mapping = suggestCatalogMapping(parsed.headers, defs);
    expect(mapping.ignored).toEqual([]);
    const first = rowToProduct(parsed.rows[0], mapping);
    const checked = validateFieldValues(defs, first.ok ? first.input.fields! : {});
    expect(checked).toEqual({ ok: true, fields: { quartos: 10, mobilia: "Sim", marca: "Exemplo", extras: ["Vaga", "Piscina"], pet: true, entrega: "2026-12-31" } });
    const help = XLSX.utils.sheet_to_csv(wb.Sheets["Como preencher"]);
    expect(help).toContain("Uma destas opções: Sim, Parcial.");
    expect(help).toContain("Obrigatório na ficha.");
    expect(help).not.toContain("Velho");
  });
});
