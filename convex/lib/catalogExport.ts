// Exportação do catálogo para planilha: filtro, colunas e linhas. Puro, sem Convex.
// Os cabeçalhos são os que o importador (`catalogImport.ts`) já reconhece, então o arquivo
// exportado volta a entrar sem mapear nada.
import { hasFixedPrice, type CatalogAvailability, type CatalogItemType, type CatalogPriceMode, type CatalogVariant } from "./catalog";
import { formatFieldValue, type CatalogFieldFilter, type FieldDef } from "./catalogFieldValues";
import { fieldHeader } from "./catalogImport";
import type { CatalogFields, CatalogFieldType, CatalogViewArg, CatalogVisibility } from "./catalogTypes";
import { foldForSearch } from "./searchFold";

/** Valor de filtro para "produtos sem categoria/marca" (o mesmo da tela do catálogo). */
export const NONE_VALUE = "__sem__";

export const CATALOG_EXPORT_FORMATS = ["xlsx", "csv"] as const;
export type CatalogExportFormat = (typeof CATALOG_EXPORT_FORMATS)[number];

export const CATALOG_EXPORT_LIMITS = {
  search: 200,
  text: 120,
  productIds: 5000,
  priceCents: 1_000_000_000,
} as const;

/** Tudo o que for informado precisa valer ao mesmo tempo; vazio = sem restrição. */
export interface CatalogExportFilter {
  search?: string;
  /** `NONE_VALUE` = sem categoria. */
  category?: string;
  /** `NONE_VALUE` = sem marca. */
  brand?: string;
  availability?: CatalogAvailability;
  visibility?: "visiveis" | "ocultos";
  /** Cadastro incompleto: falta foto, categoria ou marca. */
  missing?: "foto" | "categoria" | "marca";
  /** Produtos com esta etiqueta (sem diferença de caixa e acento); `NONE_VALUE` = sem etiqueta. */
  tag?: string;
  /** Só produtos ou só serviços. */
  itemType?: CatalogItemType;
  /** Faixa de preço: itens sem preço fixo ("a partir de", sob consulta) ficam de fora quando ela é usada. */
  minPriceCents?: number;
  maxPriceCents?: number;
  /** Só estes produtos (seleção na tela). */
  productIds?: string[];
  /** Aba da lista. Só o servidor aplica (`matchesCatalogFilter` não sabe quem pede). */
  view?: CatalogViewArg;
  /** Filtros dos campos do ramo, como em `listItems`. Só o servidor aplica (precisa das definições). */
  fieldFilters?: CatalogFieldFilter[];
}

/** O mínimo que o filtro precisa saber de um produto (serve à linha da tela e ao documento). */
export interface FilterableProduct {
  _id: string;
  searchText: string;
  category?: string;
  brand?: string;
  availability: CatalogAvailability;
  visible: boolean;
  priceCents: number;
  /** Ausente = produto. */
  itemType?: CatalogItemType;
  /** Ausente = fixo. */
  priceMode?: CatalogPriceMode;
  hasPhoto: boolean;
  tags?: string[];
}

const matchesValue = (value: string | undefined, wanted: string | undefined) =>
  wanted === undefined || (wanted === NONE_VALUE ? !value : value === wanted);

/** Chave de comparação da etiqueta: "Promoção", "promocao" e " PROMOÇÃO " são a mesma. */
export function tagKey(tag: string): string {
  return foldForSearch(tag).replace(/\s+/g, " ").trim();
}

/** Fonte única do filtro de etiqueta (tela e exportação). */
export function matchesTag(tags: readonly string[] | undefined, wanted: string | null | undefined): boolean {
  if (wanted === undefined || wanted === null) return true;
  const list = (tags ?? []).filter((tag) => tagKey(tag) !== "");
  if (wanted === NONE_VALUE) return list.length === 0;
  const key = tagKey(wanted);
  return list.some((tag) => tagKey(tag) === key);
}

/** Todas as palavras da busca precisam aparecer no texto do produto. */
export function matchesCatalogFilter(product: FilterableProduct, filter: CatalogExportFilter, ids?: ReadonlySet<string>): boolean {
  if (ids && !ids.has(product._id)) return false;
  const words = foldForSearch(filter.search ?? "").split(/[^a-z0-9]+/).filter(Boolean);
  return (
    words.every((word) => product.searchText.includes(word)) &&
    matchesValue(product.category, filter.category) &&
    matchesValue(product.brand, filter.brand) &&
    matchesTag(product.tags, filter.tag) &&
    (filter.availability === undefined || product.availability === filter.availability) &&
    (filter.visibility === undefined || product.visible === (filter.visibility === "visiveis")) &&
    (filter.missing === undefined ||
      (filter.missing === "foto" ? !product.hasPhoto : filter.missing === "categoria" ? !product.category : !product.brand)) &&
    (filter.itemType === undefined || (product.itemType ?? "product") === filter.itemType) &&
    ((filter.minPriceCents === undefined && filter.maxPriceCents === undefined) || hasFixedPrice(product)) &&
    (filter.minPriceCents === undefined || product.priceCents >= filter.minPriceCents) &&
    (filter.maxPriceCents === undefined || product.priceCents <= filter.maxPriceCents)
  );
}

export function applyCatalogFilter<T extends FilterableProduct>(products: T[], filter: CatalogExportFilter): T[] {
  const ids = filter.productIds ? new Set(filter.productIds) : undefined;
  return products.filter((product) => matchesCatalogFilter(product, filter, ids));
}

/** Quantos filtros estão ligados (a seleção na tela não conta). */
export function exportFilterCount(filter: CatalogExportFilter): number {
  return [
    (filter.search ?? "").trim() !== "",
    filter.category !== undefined,
    filter.brand !== undefined,
    filter.availability !== undefined,
    filter.visibility !== undefined,
    filter.missing !== undefined,
    filter.tag !== undefined,
    filter.itemType !== undefined,
    filter.minPriceCents !== undefined,
    filter.maxPriceCents !== undefined,
    filter.view !== undefined && filter.view !== "all",
    (filter.fieldFilters ?? []).length > 0,
  ].filter(Boolean).length;
}

/** Valida o que veio do cliente; erro em texto para o usuário. */
export function catalogExportFilterError(filter: CatalogExportFilter): string | null {
  const L = CATALOG_EXPORT_LIMITS;
  if ((filter.search ?? "").length > L.search) return `Busca: máximo de ${L.search} caracteres`;
  for (const [label, value] of [["Categoria", filter.category], ["Marca", filter.brand], ["Etiqueta", filter.tag]] as const) {
    if (value !== undefined && (value.length === 0 || value.length > L.text)) return `${label} inválida`;
  }
  for (const [label, value] of [["Preço mínimo", filter.minPriceCents], ["Preço máximo", filter.maxPriceCents]] as const) {
    if (value !== undefined && (!Number.isInteger(value) || value < 0 || value > L.priceCents)) return `${label} inválido`;
  }
  if (
    filter.minPriceCents !== undefined &&
    filter.maxPriceCents !== undefined &&
    filter.minPriceCents > filter.maxPriceCents
  ) {
    return "O preço mínimo passa do máximo";
  }
  if (filter.productIds && filter.productIds.length > L.productIds) {
    return `Selecione no máximo ${L.productIds} produtos por arquivo`;
  }
  return null;
}

// ===== Colunas =====

export const CATALOG_COLUMN_KEYS = [
  "codigo", "codigo_externo", "nome", "marca", "categoria", "descricao", "tipo", "preco", "preco_original",
  "disponibilidade", "quantidade", "visivel", "quem_ve", "responsavel", "imagens", "variacoes", "apelidos", "etiquetas", "atributos", "campos",
] as const;
export type CatalogColumnKey = (typeof CATALOG_COLUMN_KEYS)[number];

/** A chave do produto: sem ela a planilha não volta ao catálogo. */
export const REQUIRED_COLUMN: CatalogColumnKey = "codigo";

export const CATALOG_COLUMN_LABELS: Record<CatalogColumnKey, string> = {
  codigo: "Código",
  codigo_externo: "Código externo",
  nome: "Nome",
  marca: "Marca",
  categoria: "Categoria",
  descricao: "Descrição",
  tipo: "Produto ou serviço",
  preco: "Preço",
  preco_original: "Preço original",
  disponibilidade: "Disponibilidade",
  quantidade: "Quantidade",
  visivel: "Visível",
  quem_ve: "Quem vê",
  responsavel: "Responsável",
  imagens: "Imagens",
  variacoes: "Variações",
  apelidos: "Apelidos",
  etiquetas: "Etiquetas",
  atributos: "Atributos",
  campos: "Campos do ramo",
};

/** Colunas pedidas, em ordem canônica, sempre com o código; desconhecidas são recusadas. */
export function resolveColumns(requested?: readonly string[]): CatalogColumnKey[] {
  if (!requested || requested.length === 0) return [...CATALOG_COLUMN_KEYS];
  const unknown = requested.find((key) => !(CATALOG_COLUMN_KEYS as readonly string[]).includes(key));
  if (unknown) throw new Error(`Coluna desconhecida: ${unknown.slice(0, 40)}`);
  const wanted = new Set<string>([REQUIRED_COLUMN, ...requested]);
  return CATALOG_COLUMN_KEYS.filter((key) => wanted.has(key));
}

/** Documento de produto como o exportador o lê. */
export interface ExportableDoc extends FilterableProduct {
  code: string;
  externalCode?: string;
  name: string;
  sortName: string;
  description?: string;
  compareAtPriceCents?: number;
  imageUrls: string[];
  aliases: string[];
  tags: string[];
  attributes: { name: string; value: string }[];
  variants: CatalogVariant[];
  quantity?: number;
  /** Ausente = equipe. */
  visibility?: CatalogVisibility;
  /** Nome do responsável (nunca o e-mail); ausente = item da empresa. */
  ownerName?: string;
  /** Valores dos campos do ramo. */
  fields?: CatalogFields;
}

/** Coluna do arquivo: `key` identifica o dado; `header` é o que aparece na primeira linha. */
export interface FileColumn {
  id: string;
  header: string;
  kind: "text" | "money";
  /** Coluna de um campo do ramo. */
  field?: { key: string; type: CatalogFieldType };
}

export type ExportFieldDef = Pick<FieldDef, "key" | "label" | "type" | "order" | "archivedAt">;

const AVAILABILITY_TEXT: Record<CatalogAvailability, string> = {
  available: "Disponível",
  reserved: "Reservado",
  unavailable: "Indisponível",
  on_request: "Sob encomenda",
};

const VISIBILITY_TEXT: Record<CatalogVisibility, string> = { team: "Equipe", admins: "Gestão", private: "Privado" };

/** Variação com preço, código ou disponibilidade próprios não cabe em "Nome:quantidade". */
const isRichVariant = (v: CatalogVariant) => v.code !== undefined || v.priceCents !== undefined || v.availability !== undefined;

export const RICH_VARIANTS_HEADER = "Variações (detalhes)";

/**
 * Colunas do arquivo. `Atributos` vira uma coluna "Atributo: X" por nome distinto (ordem alfabética);
 * "Variações (detalhes)" só aparece quando algum produto tem variação com dados além de nome e quantidade.
 * `Campos do ramo` vira uma coluna por campo ativo de `defs`, mesmo sem nenhum valor (dá para preencher e importar).
 */
export function buildFileColumns(
  products: readonly ExportableDoc[],
  keys: readonly CatalogColumnKey[],
  defs: readonly ExportFieldDef[] = [],
): FileColumn[] {
  const columns: FileColumn[] = [];
  for (const key of keys) {
    if (key === "atributos") {
      const names = [...new Set(products.flatMap((p) => p.attributes.map((a) => a.name)))].sort((a, b) => a.localeCompare(b, "pt-BR"));
      for (const name of names) columns.push({ id: `atributo:${name}`, header: `Atributo: ${name}`, kind: "text" });
      continue;
    }
    if (key === "campos") {
      for (const { key: fieldKey, label, type } of defs.filter((d) => d.archivedAt === undefined).sort((a, b) => a.order - b.order)) {
        columns.push({ id: `campo:${fieldKey}`, header: fieldHeader(label), kind: "text", field: { key: fieldKey, type } });
      }
      continue;
    }
    columns.push({ id: key, header: CATALOG_COLUMN_LABELS[key], kind: key === "preco" || key === "preco_original" ? "money" : "text" });
    if (key === "variacoes" && products.some((p) => p.variants.some(isRichVariant))) {
      columns.push({ id: "variacoes_detalhes", header: RICH_VARIANTS_HEADER, kind: "text" });
    }
  }
  return columns;
}

/** "29,70" (CSV, o formato que o Excel em português lê como número). */
export const formatMoneyText = (cents: number) => (cents / 100).toFixed(2).replace(".", ",");

/** Preço na planilha: número no fixo; "A partir de 49,90" e "Sob consulta" em texto (a importação lê os três). */
function priceCell(product: ExportableDoc, money: (cents: number) => string | number): string | number {
  if (product.priceMode === "on_quote") return "Sob consulta";
  if (product.priceMode === "from") return `A partir de ${formatMoneyText(product.priceCents)}`;
  return money(product.priceCents);
}

const variantText = (v: CatalogVariant) => (v.quantity === undefined ? v.name : `${v.name}:${v.quantity}`);

/** Valor de uma célula. Dinheiro sai como número (`xlsx`) ou como texto "29,70" (`csv`). */
export function cellValue(product: ExportableDoc, column: FileColumn, asNumber: boolean): string | number {
  const id = column.id;
  const money = (cents: number | undefined): string | number =>
    cents === undefined ? "" : asNumber ? cents / 100 : formatMoneyText(cents);
  if (column.field) {
    const value = product.fields?.[column.field.key];
    // Sem a unidade: na planilha a coluna fica só com o número.
    return value === undefined ? "" : formatFieldValue({ type: column.field.type }, value);
  }
  if (id.startsWith("atributo:")) {
    const name = id.slice("atributo:".length);
    return product.attributes.filter((a) => a.name === name).map((a) => a.value).join("; ");
  }
  switch (id) {
    case "codigo": return product.code;
    case "codigo_externo": return product.externalCode ?? "";
    case "nome": return product.name;
    case "marca": return product.brand ?? "";
    case "categoria": return product.category ?? "";
    case "descricao": return product.description ?? "";
    case "tipo": return product.itemType === "service" ? "Serviço" : "Produto";
    case "preco": return priceCell(product, (cents) => money(cents));
    case "preco_original": return money(product.compareAtPriceCents);
    case "disponibilidade": return AVAILABILITY_TEXT[product.availability];
    case "quantidade": return product.quantity === undefined ? "" : asNumber ? product.quantity : String(product.quantity);
    case "quem_ve": return VISIBILITY_TEXT[product.visibility ?? "team"];
    case "responsavel": return product.ownerName ?? "";
    case "visivel": return product.visible ? "Sim" : "Não";
    case "imagens": return product.imageUrls.join("|");
    case "variacoes": return product.variants.map(variantText).join("|");
    case "variacoes_detalhes": return product.variants.some(isRichVariant) ? JSON.stringify(product.variants) : "";
    case "apelidos": return product.aliases.join(";");
    case "etiquetas": return product.tags.join(";");
    default: return "";
  }
}

export function productsToRows(products: readonly ExportableDoc[], columns: readonly FileColumn[], asNumber: boolean): Array<Array<string | number>> {
  return products.map((product) => columns.map((column) => cellValue(product, column, asNumber)));
}

/** Ordem do arquivo: a mesma da lista do catálogo (nome sem acento, depois código). */
export function sortForExport<T extends { sortName: string; code: string }>(products: T[]): T[] {
  return [...products].sort((a, b) => (a.sortName < b.sortName ? -1 : a.sortName > b.sortName ? 1 : a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
}

export function exportFileName(format: CatalogExportFormat, now: number): string {
  const d = new Date(now);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `hnbcrm-produtos-${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}.${format}`;
}
