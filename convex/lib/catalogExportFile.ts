// Gera o arquivo da exportação do catálogo (CSV ou Excel) a partir das linhas já montadas.
import * as XLSX from "xlsx";
import { serializeCsv } from "./csv";
import { formatFieldValue, type FieldDef } from "./catalogFieldValues";
import { fieldHeader } from "./catalogImport";
import type { CatalogFieldType, CatalogFieldValue } from "./catalogTypes";
import { buildFileColumns, productsToRows, resolveColumns, type CatalogColumnKey, type ExportableDoc, type ExportFieldDef } from "./catalogExport";

export const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export const CSV_MIME = "text/csv;charset=utf-8";

/** CSV com ";" e BOM: o Excel em português abre separado em colunas, sem reconfigurar nada. */
export function buildCatalogCsv(products: readonly ExportableDoc[], keys: readonly CatalogColumnKey[], defs: readonly ExportFieldDef[] = []): string {
  const columns = buildFileColumns(products, keys, defs);
  const rows = productsToRows(products, columns, false).map((cells) =>
    Object.fromEntries(columns.map((column, i) => [column.header, cells[i]])),
  );
  return serializeCsv(columns.map((c) => c.header), rows, { delimiter: ";", escapeFormulas: true });
}

/** Excel: textos ficam como texto (o Excel não vira "4.15" em número) e preços como número com duas casas. */
export function buildCatalogXlsx(products: readonly ExportableDoc[], keys: readonly CatalogColumnKey[], defs: readonly ExportFieldDef[] = []): Uint8Array {
  const columns = buildFileColumns(products, keys, defs);
  const rows = productsToRows(products, columns, true);
  const sheet = XLSX.utils.aoa_to_sheet([columns.map((c) => c.header), ...rows]);
  columns.forEach((column, c) => {
    if (column.kind !== "money") return;
    for (let r = 1; r <= rows.length; r++) {
      const cell = sheet[XLSX.utils.encode_cell({ r, c })];
      if (cell && cell.t === "n") cell.z = "#,##0.00";
    }
  });
  sheet["!cols"] = columns.map((column) => ({
    wch: column.kind === "money" ? 12 : column.id === "nome" || column.id === "descricao" || column.id === "imagens" ? 40 : 18,
  }));
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, "Produtos");
  return new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
}

// ── Planilha modelo ──────────────────────────────────────────────────────

const TEMPLATE_PRODUCTS: ExportableDoc[] = [
  {
    _id: "exemplo-1", code: "BASE-01", name: "Base líquida cobertura média", sortName: "base", searchText: "base",
    brand: "Marca Exemplo", category: "Maquiagem", description: "Acabamento natural, frasco de 30 ml.",
    priceCents: 5990, compareAtPriceCents: 6990, availability: "available", quantity: 15, visible: true, hasPhoto: true,
    imageUrls: ["https://exemplo.com/base-1.jpg", "https://exemplo.com/base-2.jpg"], aliases: ["fundo", "base líquida"], tags: ["rosto"],
    attributes: [{ name: "Cor", value: "Bege" }], variants: [{ name: "Bege claro", quantity: 10 }, { name: "Bege médio", quantity: 5 }],
  },
  {
    _id: "exemplo-2", code: "ESM-02", name: "Esmalte vermelho cremoso", sortName: "esmalte", searchText: "esmalte",
    brand: "Marca Exemplo", category: "Manicure", priceCents: 990, availability: "on_request", visible: true, hasPhoto: false,
    imageUrls: [], aliases: [], tags: ["unhas"], attributes: [{ name: "Cor", value: "Vermelho" }], variants: [],
  },
  {
    _id: "exemplo-3", code: "BOL-03", name: "Bolsa térmica", sortName: "bolsa", searchText: "bolsa",
    category: "Bolsas", priceCents: 12900, availability: "unavailable", quantity: 0, visible: false, hasPhoto: false,
    imageUrls: [], aliases: [], tags: [], attributes: [], variants: [],
  },
  {
    _id: "exemplo-4", code: "SERV-04", name: "Consultoria de crédito", sortName: "consultoria", searchText: "consultoria",
    category: "Serviços", description: "O valor depende do caso: a equipe confirma.", itemType: "service", priceMode: "on_quote",
    priceCents: 0, availability: "available", visible: true, hasPhoto: false,
    imageUrls: [], aliases: [], tags: [], attributes: [], variants: [],
  },
];

const TEMPLATE_HELP: Array<[string, string, string]> = [
  ["Código", "Identifica o produto: com o mesmo código, a importação atualiza; com um código novo, cria. Não mude o código de um produto que já existe.", "BASE-01"],
  ["Código externo", "Opcional. O código do produto em outro sistema (ERP, loja virtual), para manter os dois ligados. Não pode repetir em dois produtos.", "4524"],
  ["Nome", "Obrigatório.", "Base líquida cobertura média"],
  ["Marca", "Opcional.", "Marca Exemplo"],
  ["Categoria", "Opcional. Use sempre a mesma grafia.", "Maquiagem"],
  ["Descrição", "Opcional. Texto livre.", "Acabamento natural, 30 ml."],
  ["Produto ou serviço", "Opcional. Produto ou Serviço. Vazio = produto.", "Serviço"],
  ["Preço", "Obrigatório. Aceita 29,70 ou 29.7. Sem preço fixo: “Sob consulta” (ou “A combinar”) ou “A partir de 49,90”.", "59,90"],
  ["Preço original", "Opcional. O preço “de” (riscado). Só vale se for maior que o preço.", "69,90"],
  ["Disponibilidade", "Disponível, Indisponível ou Sob encomenda. Vazio mantém.", "Disponível"],
  ["Quantidade", "Opcional. Número inteiro, sem ponto. Com 0, o item fica indisponível. Vazio = sem controle de quantidade.", "15"],
  ["Visível", "Sim ou Não: se o atendente pode oferecer o produto.", "Sim"],
  ["Quem vê", "Opcional. Equipe (todos) ou Gestão (só a gestão e o responsável). Vazio mantém; em item novo, vale o padrão da empresa.", "Equipe"],
  ["Responsável", "Opcional. O nome da pessoa como está na equipe, ou “Empresa” para tirar o responsável. Vazio mantém. Quem importa só os próprios itens deixa vazio.", "Empresa"],
  ["Imagens", "Endereços https separados por “|”. A primeira é a principal.", "https://exemplo.com/a.jpg|https://exemplo.com/b.jpg"],
  ["Variações", "Nome:quantidade separados por “|”. A quantidade é informativa.", "Bege claro:10|Bege médio:5"],
  ["Apelidos", "Outros nomes para a busca, separados por “;”.", "fundo;base líquida"],
  ["Etiquetas", "Palavras para a busca, separadas por “;”.", "rosto"],
  ["Atributo: Cor", "Qualquer coluna “Atributo: Nome” vira um atributo livre do produto.", "Bege"],
];

export type TemplateFieldDef = ExportFieldDef & Pick<FieldDef, "options" | "required">;

const FIELD_HELP: Record<CatalogFieldType, string> = {
  text: "Texto livre.",
  number: "Só o número, sem a unidade.",
  boolean: "Sim ou Não.",
  date: "Data no formato dia/mês/ano.",
  select: "Uma destas opções:",
  multiselect: "Uma ou mais destas opções, separadas por vírgula:",
};

/** Valor que a própria importação aceita: quem esquecer a linha de exemplo não recebe erro de campo. */
function exampleValue(def: TemplateFieldDef): CatalogFieldValue {
  switch (def.type) {
    case "number": return 10;
    case "boolean": return true;
    case "date": return "2026-12-31";
    case "select": return def.options?.[0] ?? "";
    case "multiselect": return (def.options ?? []).slice(0, 2);
    case "text": return "Exemplo";
  }
}

const helpOf = (def: TemplateFieldDef): [string, string, string] => [
  fieldHeader(def.label),
  `${def.required ? "Obrigatório na ficha. " : "Opcional. "}${FIELD_HELP[def.type]}${def.options?.length ? ` ${def.options.join(", ")}.` : ""}`,
  formatFieldValue({ type: def.type }, exampleValue(def)),
];

/**
 * Planilha modelo: as colunas certas, quatro exemplos e uma aba "Como preencher". `defs` = campos do ramo da organização
 * (`catalogFields.listFieldDefs`): cada campo ativo vira uma coluna, com exemplo na primeira linha e instrução própria.
 * `canEditAll: false` (`getViewerAccess`) = quem importa só os próprios: sai sem "Responsável", que ela não pode usar.
 * Ausente = todas as colunas.
 */
export function buildCatalogTemplateXlsx(defs: readonly TemplateFieldDef[] = [], options: { canEditAll?: boolean } = {}): Uint8Array {
  const hidden = options.canEditAll === false ? { key: "responsavel" as const, header: "Responsável" } : null;
  const active = defs.filter((d) => d.archivedAt === undefined).sort((a, b) => a.order - b.order);
  const [first, ...others] = TEMPLATE_PRODUCTS;
  const products = [{ ...first, fields: Object.fromEntries(active.map((def) => [def.key, exampleValue(def)])) }, ...others];
  const columns = buildFileColumns(products, resolveColumns().filter((key) => key !== hidden?.key), active);
  // "Quem vê" sai vazio nos exemplos: nem todo mundo pode usar os dois níveis.
  const rows = productsToRows(products, columns, true).map((cells) => cells.map((cell, i) => (columns[i].id === "quem_ve" ? "" : cell)));
  const sheet = XLSX.utils.aoa_to_sheet([columns.map((c) => c.header), ...rows]);
  sheet["!cols"] = columns.map((column) => ({ wch: column.kind === "money" ? 12 : column.id === "nome" || column.id === "descricao" || column.id === "imagens" ? 40 : 18 }));
  const help = XLSX.utils.aoa_to_sheet([
    ["Como preencher a planilha de produtos"],
    ["Apague as quatro linhas de exemplo antes de importar. Mantenha a primeira linha (os títulos das colunas)."],
    ["Serve para produtos e serviços. Só “Nome” e “Preço” são obrigatórios. Colunas que você não usar podem ser apagadas."],
    [],
    ["Coluna", "Como preencher", "Exemplo"],
    ...TEMPLATE_HELP.filter(([header]) => header !== hidden?.header),
    ...active.map(helpOf),
  ]);
  help["!cols"] = [{ wch: 18 }, { wch: 80 }, { wch: 46 }];
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, "Produtos");
  XLSX.utils.book_append_sheet(book, help, "Como preencher");
  return new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
}
