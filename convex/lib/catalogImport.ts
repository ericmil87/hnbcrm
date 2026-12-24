// Importação do catálogo: planilha de qualquer origem → entrada do catálogo.
// Puro. As colunas são reconhecidas por nomes comuns em PT e EN; colunas
// "atributo: X" (ou "attr: X") viram atributos livres do produto, e a coluna com o nome de um campo do ramo, o campo.
import type { CatalogAttribute, CatalogAvailability, CatalogItemType, CatalogPriceMode, CatalogProductInput, CatalogVariant } from "./catalog";
import { foldFieldText, type FieldDef } from "./catalogFieldValues";
import { foldForSearch } from "./searchFold";

export type CatalogField =
  | "code" | "externalCode" | "name" | "aliases" | "brand" | "category" | "description" | "itemType" | "price"
  | "compareAtPrice" | "availability" | "quantity" | "visible" | "visibility" | "owner" | "imageUrls" | "tags" | "variants" | "variantDetails";

const HEADER_ALIASES: Record<CatalogField, string[]> = {
  code: ["codigo", "code", "sku", "id", "referencia", "ref"],
  externalCode: [
    "codigo externo", "codigo no sistema externo", "codigo do sistema externo", "codigo erp", "codigo no erp",
    "external code", "external id",
  ],
  name: ["nome", "name", "produto", "titulo", "title"],
  aliases: ["apelidos", "aliases", "outros nomes", "sinonimos"],
  brand: ["marca", "brand", "fabricante"],
  category: ["categoria", "category", "departamento"],
  description: ["descricao", "description", "detalhes"],
  // Só nomes sem ambiguidade: "tipo" sozinho costuma ser a categoria do produto em planilhas de loja.
  itemType: ["produto ou servico", "tipo de item", "tipo do item", "item type"],
  price: ["preco", "price", "valor", "preco de venda"],
  compareAtPrice: ["preco original", "preco de", "compare at price", "preco cheio"],
  availability: ["disponibilidade", "disponivel", "availability"],
  // "estoque" fica de fora: em muita planilha é "sim/não" ou a soma das variações.
  quantity: ["quantidade", "quantity", "qtd"],
  visible: ["visivel", "visible", "ativo", "publicado"],
  visibility: ["quem ve", "visibilidade", "visibility"],
  owner: ["responsavel", "dono", "owner"],
  imageUrls: ["imagem", "imagens", "image", "image url", "foto", "url da imagem"],
  tags: ["etiquetas", "tags"],
  variants: ["variacoes", "variacao", "variants", "opcoes"],
  // Coluna que a exportação acrescenta quando alguma variação tem código, preço ou disponibilidade próprios.
  variantDetails: ["variacoes (detalhes)", "variacoes detalhes", "variants details"],
};

const ATTRIBUTE_PREFIX = /^(atributo|attr)\s*:\s*(.+)$/i;

function headerKey(header: string): string {
  return foldForSearch(header).replace(/[_\-]+/g, " ").replace(/\s+/g, " ").trim();
}

/** Campo do ramo cujo nome é uma coluna de sempre ("Marca", "Valor"): na planilha ele vai e volta como "Campo: Marca". */
const FIELD_PREFIX = /^campo\s*:\s*(.+)$/i;
const isReservedHeader = (header: string) =>
  ATTRIBUTE_PREFIX.test(header.trim()) ||
  FIELD_PREFIX.test(header.trim()) ||
  Object.values(HEADER_ALIASES).some((aliases) => aliases.includes(headerKey(header)));

/** Cabeçalho da coluna de um campo do ramo (exportação e importação usam o mesmo). */
export const fieldHeader = (label: string) => (isReservedHeader(label) ? `Campo: ${label}` : label);

export type ImportFieldDef = Pick<FieldDef, "key" | "label" | "archivedAt">;

export type CatalogMapping = {
  fields: Partial<Record<CatalogField, string>>;
  attributes: { header: string; name: string }[];
  /** Colunas dos campos do ramo da organização (`defs` de `suggestCatalogMapping`). */
  customFields: { header: string; key: string }[];
  ignored: string[];
};

/** Cabeçalhos que só viram o código externo quando a planilha já tem outra coluna de código. */
const EXTERNAL_WHEN_CODE_EXISTS = ["sku"];

/** `defs` = campos do ramo da organização; os arquivados não entram. */
export function suggestCatalogMapping(headers: string[], defs: readonly ImportFieldDef[] = []): CatalogMapping {
  const mapping: CatalogMapping = { fields: {}, attributes: [], customFields: [], ignored: [] };
  const byHeader = new Map(defs.filter((d) => d.archivedAt === undefined).map((d) => [foldFieldText(fieldHeader(d.label)), d.key]));
  // "id" + "sku" (exportação de loja com o código do ERP): o id é a chave e o sku é o código externo.
  // Só "sku": continua sendo a chave, como sempre foi.
  const keys = headers.map(headerKey);
  const otherCode = keys.some((key) => HEADER_ALIASES.code.includes(key) && !EXTERNAL_WHEN_CODE_EXISTS.includes(key));
  for (const header of headers) {
    const attribute = header.trim().match(ATTRIBUTE_PREFIX);
    if (attribute) {
      mapping.attributes.push({ header, name: attribute[2].trim() });
      continue;
    }
    const key = headerKey(header);
    const external = otherCode && EXTERNAL_WHEN_CODE_EXISTS.includes(key);
    const field = external
      ? mapping.fields.externalCode ? undefined : "externalCode"
      : (Object.keys(HEADER_ALIASES) as CatalogField[]).find((f) => !mapping.fields[f] && HEADER_ALIASES[f].includes(key));
    if (field) {
      mapping.fields[field] = header;
      continue;
    }
    const custom = byHeader.get(foldFieldText(header));
    if (custom && !mapping.customFields.some((c) => c.key === custom)) mapping.customFields.push({ header, key: custom });
    else mapping.ignored.push(header);
  }
  return mapping;
}

/**
 * "29.7", "29,70", "R$ 1.234,56", "1,234.56" → centavos. Com os dois
 * separadores, o último é o decimal. Com um só: 3 dígitos depois dele = milhar.
 * Devolve null quando não é um preço.
 */
export function parsePriceCents(raw: string): number | null {
  const text = raw.replace(/\s| /g, "").replace(/^(R\$|US\$|\$|€)/i, "");
  if (!/^\d[\d.,]*$/.test(text)) return null;
  const lastDot = text.lastIndexOf(".");
  const lastComma = text.lastIndexOf(",");
  let decimalAt = -1;
  if (lastDot >= 0 && lastComma >= 0) {
    decimalAt = Math.max(lastDot, lastComma);
  } else {
    const at = Math.max(lastDot, lastComma);
    if (at >= 0) {
      const sep = text[at];
      const single = text.indexOf(sep) === at;
      const after = text.length - at - 1;
      if (single && after !== 3) decimalAt = at;
    }
  }
  const whole = (decimalAt >= 0 ? text.slice(0, decimalAt) : text).replace(/[.,]/g, "");
  const fraction = decimalAt >= 0 ? text.slice(decimalAt + 1) : "";
  if (!/^\d*$/.test(fraction) || fraction.length > 2 || text.endsWith(".") || text.endsWith(",")) return null;
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0") || "0");
}

const ON_QUOTE_WORDS = [
  "sob consulta", "consulte", "consultar", "a consultar", "a combinar", "combinar", "sob orcamento", "orcamento", "on quote",
];
const FROM_PREFIX = /^\s*(?:[aàá]\s*partir\s+de|desde|from)\s*:?\s*/i;

/**
 * Célula de preço: "29,90" (fixo), "A partir de 49,90" ou "Sob consulta" / "A combinar" (sem valor).
 * Devolve null quando não é nenhum deles.
 */
export function parsePriceCell(raw: string): { priceCents: number; priceMode: CatalogPriceMode } | null {
  const key = foldForSearch(raw.trim()).replace(/[.!]+$/, "").replace(/\s+/g, " ");
  if (ON_QUOTE_WORDS.includes(key) || key === "valor sob consulta" || key === "preco sob consulta") {
    return { priceCents: 0, priceMode: "on_quote" };
  }
  if (FROM_PREFIX.test(raw)) {
    const cents = parsePriceCents(raw.replace(FROM_PREFIX, ""));
    return cents === null ? null : { priceCents: cents, priceMode: "from" };
  }
  const cents = parsePriceCents(raw);
  return cents === null ? null : { priceCents: cents, priceMode: "fixed" };
}

export function parseItemType(raw: string): CatalogItemType | null {
  const key = foldForSearch(raw.trim());
  if (["servico", "servicos", "service"].includes(key)) return "service";
  if (["produto", "produtos", "product"].includes(key)) return "product";
  return null;
}

const TRUE_WORDS = ["sim", "s", "true", "1", "yes", "y", "ativo", "visivel"];
const FALSE_WORDS = ["nao", "n", "false", "0", "no", "inativo", "oculto"];

export function parseBoolean(raw: string): boolean | null {
  const key = foldForSearch(raw.trim());
  if (TRUE_WORDS.includes(key)) return true;
  if (FALSE_WORDS.includes(key)) return false;
  return null;
}

export function parseAvailability(raw: string): CatalogAvailability | null {
  const key = foldForSearch(raw.trim()).replace(/[_\-]+/g, " ");
  if (["sob encomenda", "encomenda", "on request"].includes(key)) return "on_request";
  if (["reservado", "reservada", "reserved"].includes(key)) return "reserved";
  if (["indisponivel", "esgotado", "sem estoque", "unavailable"].includes(key)) return "unavailable";
  if (["disponivel", "em estoque", "available"].includes(key)) return "available";
  const bool = parseBoolean(raw);
  return bool === null ? null : bool ? "available" : "unavailable";
}

/** "Quem vê": Equipe ou Gestão. */
export function parseItemVisibility(raw: string): "team" | "admins" | null {
  const key = foldForSearch(raw.trim());
  if (["equipe", "team"].includes(key)) return "team";
  if (["gestao", "admins"].includes(key)) return "admins";
  return null;
}

/** "Cor 1:5|Cor 2:0" ou "P|M|G". O número depois do último ":" é a quantidade. */
export function parseVariants(raw: string): CatalogVariant[] {
  return raw
    .split("|")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const match = part.match(/^(.*\S)\s*:\s*(\d+)$/);
      return match ? { name: match[1], quantity: Number(match[2]) } : { name: part };
    });
}

/**
 * Uma ou várias imagens: separadas por "|", ";", espaço ou vírgula antes de
 * outro "http" (vírgula dentro do próprio endereço não separa).
 */
export function parseImageUrls(raw: string): string[] {
  return raw
    .split(/\s*[|;]\s*|\s*,\s*(?=https?:\/\/)|\s+(?=https?:\/\/)/i)
    .map((s) => s.replace(/,$/, "").trim())
    .filter(Boolean);
}

function splitList(raw: string): string[] {
  return raw.split(/[|;]/).map((s) => s.trim()).filter(Boolean);
}

/** Campos que uma célula vazia pode apagar no produto que já existe (fotos ficam de fora: saem pela tela). */
export const CLEARABLE_FIELDS = [
  "externalCode", "brand", "category", "description", "compareAtPrice", "aliases", "tags", "variants", "attributes",
] as const;
export type CatalogClearField = (typeof CLEARABLE_FIELDS)[number];

/** Produto da planilha + o que a planilha pediu para apagar. */
export type CatalogImportInput = CatalogProductInput & {
  clear?: CatalogClearField[];
  /** `null` = tirar o controle de quantidade (célula vazia com "apagar"). */
  quantity?: number | null;
  /** Nome de quem é o responsável, ou "Empresa" (quem resolve é o servidor); ausente = como está. */
  owner?: string;
  visibility?: "team" | "admins";
  /** Campos do ramo, como texto da célula (quem valida é o servidor); `null` = apagar. */
  fields?: Record<string, string | null>;
};

export type EmptyCells = "keep" | "clear";

export type CatalogRowResult = { ok: true; input: CatalogImportInput } | { ok: false; error: string };

const AVAILABILITIES = ["available", "reserved", "unavailable", "on_request"];

/** JSON da coluna "Variações (detalhes)": só aceita o formato que a exportação escreve. */
export function parseVariantDetails(raw: string): CatalogVariant[] | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(data)) return null;
  const out: CatalogVariant[] = [];
  for (const item of data) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const v = item as Record<string, unknown>;
    if (typeof v.name !== "string" || !v.name.trim()) return null;
    const variant: CatalogVariant = { name: v.name };
    if (v.code !== undefined) {
      if (typeof v.code !== "string") return null;
      variant.code = v.code;
    }
    for (const key of ["priceCents", "quantity"] as const) {
      if (v[key] === undefined) continue;
      if (typeof v[key] !== "number" || !Number.isInteger(v[key]) || (v[key] as number) < 0) return null;
      variant[key] = v[key] as number;
    }
    if (v.availability !== undefined) {
      if (typeof v.availability !== "string" || !AVAILABILITIES.includes(v.availability)) return null;
      variant.availability = v.availability as CatalogAvailability;
    }
    out.push(variant);
  }
  return out;
}

/** Tira o apóstrofo que o CSV exportado põe antes de um texto que o Excel leria como fórmula. */
const unescapeFormula = (text: string) => text.replace(/^'(?=[=+@-])/, "");

/** Converte uma linha. Campo vazio = ausente; valor ilegível = erro, nunca chute. */
export function rowToProduct(row: Record<string, string>, mapping: CatalogMapping, emptyCells: EmptyCells = "keep"): CatalogRowResult {
  const get = (field: CatalogField) => {
    const header = mapping.fields[field];
    return header ? (row[header] ?? "").trim() : "";
  };
  const name = get("name");
  if (!name) return { ok: false, error: "Nome vazio" };
  const price = parsePriceCell(get("price"));
  if (price === null) return { ok: false, error: `Preço ilegível: "${get("price").slice(0, 30)}"` };

  // A forma vai sempre explícita: "29,90" numa linha de um item que era "sob consulta" volta a ser fixo.
  const input: CatalogImportInput = { name, priceCents: price.priceCents, priceMode: price.priceMode };
  const itemType = get("itemType");
  if (itemType) {
    const parsed = parseItemType(itemType);
    if (!parsed) return { ok: false, error: `Produto ou serviço: use Produto ou Serviço (veio "${itemType.slice(0, 30)}")` };
    input.itemType = parsed;
  }
  const clear: CatalogClearField[] = [];
  // Célula vazia numa coluna que existe na planilha: com "apagar", o produto que já existe perde o valor.
  const blank = (field: CatalogField, target: CatalogClearField) => {
    if (emptyCells === "clear" && mapping.fields[field] && !get(field) && !clear.includes(target)) clear.push(target);
  };
  for (const field of ["code", "externalCode", "brand", "category", "description"] as const) {
    const value = get(field);
    if (value) input[field] = value;
    else if (field !== "code") blank(field, field);
  }
  const original = get("compareAtPrice");
  if (original) {
    const cents = parsePriceCents(original);
    if (cents === null) return { ok: false, error: `Preço original ilegível: "${original.slice(0, 30)}"` };
    input.compareAtPriceCents = cents;
  } else blank("compareAtPrice", "compareAtPrice");
  const availability = get("availability");
  if (availability) {
    const parsed = parseAvailability(availability);
    if (!parsed) return { ok: false, error: `Disponibilidade desconhecida: "${availability.slice(0, 30)}"` };
    input.availability = parsed;
  }
  const visible = get("visible");
  if (visible) {
    const parsed = parseBoolean(visible);
    if (parsed === null) return { ok: false, error: `Visível: use sim ou não (veio "${visible.slice(0, 30)}")` };
    input.visible = parsed;
  }
  const quantity = get("quantity");
  if (quantity) {
    // Até 999.999 (`MAX_QUANTITY`, conferido no servidor). "1.000" pode ser mil ou um: não se adivinha.
    if (!/^\d{1,6}$/.test(quantity)) return { ok: false, error: `Quantidade: use um número inteiro, sem ponto (veio "${quantity.slice(0, 30)}")` };
    input.quantity = Number(quantity);
  } else if (emptyCells === "clear" && mapping.fields.quantity) input.quantity = null;
  const visibility = get("visibility");
  if (visibility) {
    const parsed = parseItemVisibility(visibility);
    if (!parsed) return { ok: false, error: `Quem vê: use Equipe ou Gestão (veio "${visibility.slice(0, 30)}")` };
    input.visibility = parsed;
  }
  // Vazio nunca tira o responsável, nem com "apagar": para isso a planilha diz "Empresa".
  const owner = unescapeFormula(get("owner"));
  if (owner) input.owner = owner;
  const images = get("imageUrls");
  if (images) input.imageUrls = parseImageUrls(images);
  const aliases = get("aliases");
  if (aliases) input.aliases = splitList(aliases);
  else blank("aliases", "aliases");
  const tags = get("tags");
  if (tags) input.tags = splitList(tags);
  else blank("tags", "tags");
  const variants = get("variants");
  const details = get("variantDetails");
  if (details) {
    // O detalhe vale mais que "Nome:quantidade": é o que a exportação escreveu por inteiro.
    const parsed = parseVariantDetails(details);
    if (!parsed) return { ok: false, error: "Variações (detalhes) ilegível: use o texto que a exportação gerou" };
    input.variants = parsed;
  } else if (variants) input.variants = parseVariants(variants);
  else blank("variants", "variants");

  const attributes: CatalogAttribute[] = [];
  for (const { header, name: attrName } of mapping.attributes) {
    const value = (row[header] ?? "").trim();
    if (value) attributes.push({ name: attrName, value });
  }
  if (attributes.length > 0) input.attributes = attributes;
  else if (emptyCells === "clear" && mapping.attributes.length > 0) clear.push("attributes");
  if (clear.length > 0) input.clear = clear;
  const fields: Record<string, string | null> = {};
  for (const { header, key } of mapping.customFields) {
    const value = unescapeFormula((row[header] ?? "").trim());
    if (value) fields[key] = value;
    else if (emptyCells === "clear") fields[key] = null;
  }
  if (Object.keys(fields).length > 0) input.fields = fields;
  return { ok: true, input };
}
