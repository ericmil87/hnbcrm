// Importação do catálogo: o que uma célula vazia apaga, quais campos a importação pode mudar
// e o resumo do que muda (prévia). Puro.
import type { CatalogProductData, CatalogProductInput } from "./catalog";
import type { CatalogClearField } from "./catalogImport";
import type { CatalogFields, CatalogVisibility } from "./catalogTypes";

/** Quantos produtos com mudança de preço a prévia lista por nome. */
export const IMPORT_PREVIEW_PRICES = 30;
/** Quantos reajustes acima do limite a prévia lista por nome. */
export const IMPORT_PREVIEW_ALERTS = 30;

// ── Campos que a importação pode mudar nos produtos que já existem ───────

export const UPDATE_FIELDS = [
  "externalCode", "name", "brand", "category", "description", "itemType", "price", "compareAtPrice", "availability", "quantity",
  "visible", "visibility", "owner", "images", "aliases", "tags", "attributes", "variants", "fields",
] as const;
export type UpdateField = (typeof UPDATE_FIELDS)[number];

export const UPDATE_FIELD_LABELS: Record<UpdateField, string> = {
  externalCode: "Código externo",
  name: "Nome",
  brand: "Marca",
  category: "Categoria",
  description: "Descrição",
  itemType: "Tipo",
  price: "Preço",
  compareAtPrice: "Preço original",
  availability: "Disponibilidade",
  quantity: "Quantidade",
  visible: "Visível",
  visibility: "Quem vê",
  owner: "Responsável",
  images: "Imagens",
  aliases: "Apelidos",
  tags: "Etiquetas",
  attributes: "Atributos",
  variants: "Variações",
  fields: "Campos do ramo",
};

/** Fora de `CatalogProductInput`: quem importa confere a escolha. */
const SERVER_FIELDS = ["fields", "quantity", "visibility", "owner"] as const satisfies readonly UpdateField[];
type ServerField = (typeof SERVER_FIELDS)[number];
const isServerField = (field: UpdateField): field is ServerField => (SERVER_FIELDS as readonly UpdateField[]).includes(field);

/** Chave do produto que cada campo da escolha controla. */
const INPUT_KEY: Record<Exclude<UpdateField, ServerField>, keyof CatalogProductInput> = {
  externalCode: "externalCode",
  name: "name",
  brand: "brand",
  category: "category",
  description: "description",
  itemType: "itemType",
  price: "priceCents",
  compareAtPrice: "compareAtPriceCents",
  availability: "availability",
  visible: "visible",
  images: "imageUrls",
  aliases: "aliases",
  tags: "tags",
  attributes: "attributes",
  variants: "variants",
};

/**
 * Deixa passar só os campos permitidos: o resto continua como está no produto que já existe.
 * `allowed` ausente = todos. O código nunca é um campo (é a chave do produto).
 */
export function restrictInput(
  input: CatalogProductInput,
  clear: readonly CatalogClearField[] | undefined,
  allowed: ReadonlySet<UpdateField> | undefined,
): { input: Partial<CatalogProductInput>; clear: CatalogClearField[] | undefined } {
  if (!allowed) return { input, clear: clear ? [...clear] : undefined };
  const keep = new Set<string>(["code"]);
  for (const field of UPDATE_FIELDS) if (!isServerField(field) && allowed.has(field)) keep.add(INPUT_KEY[field]);
  // "Sob consulta" e "A partir de" vêm da mesma coluna do preço.
  if (allowed.has("price")) keep.add("priceMode");
  const restricted = Object.fromEntries(Object.entries(input).filter(([key]) => keep.has(key))) as Partial<CatalogProductInput>;
  // "compareAtPrice" e os demais da lista de apagar usam o mesmo nome do campo da escolha.
  const cleared = clear?.filter((field) => allowed.has(field as UpdateField));
  return { input: restricted, clear: cleared && cleared.length > 0 ? cleared : undefined };
}

/** Aplica o "apagar" que a planilha pediu (célula vazia numa coluna que existe) sobre o produto já mesclado. */
export function applyClear(product: CatalogProductInput, clear?: readonly CatalogClearField[]): CatalogProductInput {
  if (!clear || clear.length === 0) return product;
  const next: CatalogProductInput = { ...product };
  for (const field of clear) {
    switch (field) {
      case "externalCode": delete next.externalCode; break;
      case "brand": delete next.brand; break;
      case "category": delete next.category; break;
      case "description": delete next.description; break;
      case "compareAtPrice": delete next.compareAtPriceCents; break;
      case "aliases": next.aliases = []; break;
      case "tags": next.tags = []; break;
      case "variants": next.variants = []; break;
      case "attributes": next.attributes = []; break;
    }
  }
  return next;
}

// ── Resumo do que muda ───────────────────────────────────────────────────

/** Campos comparados, na ordem em que aparecem no resumo. */
export const DIFF_FIELDS = [
  "externalCode", "name", "brand", "category", "description", "itemType", "priceMode", "priceCents", "compareAtPriceCents",
  "availability", "quantity", "visible", "visibility", "ownerMemberId", "imageUrls", "aliases", "tags", "attributes", "variants", "fields",
] as const;

export const DIFF_FIELD_LABELS: Record<(typeof DIFF_FIELDS)[number], string> = {
  externalCode: "Código externo",
  name: "Nome",
  brand: "Marca",
  category: "Categoria",
  description: "Descrição",
  itemType: "Tipo",
  priceMode: "Forma de preço",
  priceCents: "Preço",
  compareAtPriceCents: "Preço original",
  availability: "Disponibilidade",
  quantity: "Quantidade",
  visible: "Visível",
  visibility: "Quem vê",
  ownerMemberId: "Responsável",
  imageUrls: "Imagens",
  aliases: "Apelidos",
  tags: "Etiquetas",
  attributes: "Atributos",
  variants: "Variações",
  fields: "Campos do ramo",
};

export interface PriceChange {
  code: string;
  name: string;
  beforeCents: number;
  afterCents: number;
}

export interface ImportDiff {
  /** Quantos produtos mudam em cada campo (chave = nome do campo). */
  fields: Record<string, number>;
  priceChanges: PriceChange[];
  priceChangeCount: number;
  /** Reajustes acima do limite pedido (só quando `alertPercent` foi informado). */
  priceAlerts: (PriceChange & { percent: number })[];
  priceAlertCount: number;
}

export const emptyDiff = (): ImportDiff => ({ fields: {}, priceChanges: [], priceChangeCount: 0, priceAlerts: [], priceAlertCount: 0 });

const stable = (value: unknown) =>
  JSON.stringify(value ?? null, (_k, val) =>
    val && typeof val === "object" && !Array.isArray(val)
      ? Object.fromEntries(Object.entries(val).sort(([x], [y]) => x.localeCompare(y)))
      : val,
  );

/** Variação do preço em %, arredondada a uma casa; de zero para qualquer valor conta como 100%. */
export function priceChangePercent(beforeCents: number, afterCents: number): number {
  if (beforeCents === afterCents) return 0;
  if (beforeCents === 0) return 100;
  return Math.round((Math.abs(afterCents - beforeCents) / beforeCents) * 1000) / 10;
}

/**
 * Soma ao resumo o que mudou entre o produto de hoje e o que ficará depois da importação.
 * `alertPercent` (> 0) separa os reajustes acima desse percentual.
 */
export function diffProducts(
  diff: ImportDiff,
  before: Pick<CatalogProductData, "code" | "name" | "priceCents"> & Record<string, unknown>,
  after: CatalogProductData & { fields?: CatalogFields; quantity?: number; visibility?: CatalogVisibility; ownerMemberId?: string },
  alertPercent?: number,
): void {
  for (const field of DIFF_FIELDS) {
    if (stable((before as Record<string, unknown>)[field]) !== stable((after as Record<string, unknown>)[field])) {
      diff.fields[field] = (diff.fields[field] ?? 0) + 1;
    }
  }
  // Troca de forma (fixo → sob consulta) conta em "Forma de preço", não como reajuste.
  if (before.priceCents === after.priceCents || (before.priceMode ?? "fixed") !== (after.priceMode ?? "fixed")) return;
  const change: PriceChange = { code: after.code, name: after.name, beforeCents: before.priceCents, afterCents: after.priceCents };
  diff.priceChangeCount++;
  if (diff.priceChanges.length < IMPORT_PREVIEW_PRICES) diff.priceChanges.push(change);
  const percent = priceChangePercent(before.priceCents, after.priceCents);
  if (alertPercent !== undefined && alertPercent > 0 && percent > alertPercent) {
    diff.priceAlertCount++;
    if (diff.priceAlerts.length < IMPORT_PREVIEW_ALERTS) diff.priceAlerts.push({ ...change, percent });
  }
}

/** Soma o resumo de um lote ao total do arquivo (a tela envia em lotes). */
export function mergeDiffs(total: ImportDiff, part: ImportDiff): ImportDiff {
  const fields = { ...total.fields };
  for (const [key, count] of Object.entries(part.fields)) fields[key] = (fields[key] ?? 0) + count;
  return {
    fields,
    priceChanges: [...total.priceChanges, ...part.priceChanges].slice(0, IMPORT_PREVIEW_PRICES),
    priceChangeCount: total.priceChangeCount + part.priceChangeCount,
    priceAlerts: [...total.priceAlerts, ...part.priceAlerts].slice(0, IMPORT_PREVIEW_ALERTS),
    priceAlertCount: total.priceAlertCount + part.priceAlertCount,
  };
}
