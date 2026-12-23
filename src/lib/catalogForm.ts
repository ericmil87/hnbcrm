// Tela do catálogo: formulário ⇄ produto. Puro; as regras de validação são as do
// backend (`convex/lib/catalog`), importadas, nunca copiadas.
import { tServer } from "@/i18n/serverText";
import { t } from "@lingui/core/macro";
import { defineCopy } from "@/i18n/defineCopy";
import {
  CatalogValidationError,
  normalizeProduct,
  type CatalogAvailability,
  type CatalogItemType,
  type CatalogPriceMode,
  type CatalogProductInput,
  type CatalogVariant,
  type StoredPrices,
} from "../../convex/lib/catalog";
import { parseImageUrls, parsePriceCents } from "../../convex/lib/catalogImport";

export interface CatalogFormState {
  code: string;
  /** Código no sistema externo (ERP, loja virtual). */
  externalCode: string;
  name: string;
  brand: string;
  category: string;
  itemType: CatalogItemType;
  priceMode: CatalogPriceMode;
  price: string;
  compareAtPrice: string;
  availability: CatalogAvailability;
  visible: boolean;
  description: string;
  aliases: string;
  tags: string;
  /** Uma por linha. */
  images: string;
  /** Uma por linha: "nome" ou "nome: quantidade". */
  variants: string;
  /** Uma por linha: "nome: valor". */
  attributes: string;
}

export const EMPTY_CATALOG_FORM: CatalogFormState = {
  code: "",
  externalCode: "",
  name: "",
  brand: "",
  category: "",
  itemType: "product",
  priceMode: "fixed",
  price: "",
  compareAtPrice: "",
  availability: "available",
  visible: true,
  description: "",
  aliases: "",
  tags: "",
  images: "",
  variants: "",
  attributes: "",
};

export const AVAILABILITY_LABELS = defineCopy((): Record<CatalogAvailability, string> => ({
  available: t`Disponível`,
  reserved: t`Reservado`,
  unavailable: t`Indisponível`,
  on_request: t`Sob encomenda`,
}));

export const ITEM_TYPE_LABELS = defineCopy((): Record<CatalogItemType, string> => ({
  product: t`Produto`,
  service: t`Serviço`,
}));

export const PRICE_MODE_LABELS = defineCopy((): Record<CatalogPriceMode, string> => ({
  fixed: t`Preço fixo`,
  from: t`A partir de`,
  on_quote: t`Sob consulta`,
}));

/** Preço mostrado na tela: "R$ 29,90", "A partir de R$ 49,90" ou "Sob consulta" (nunca "R$ 0,00"). */
export function catalogPriceLabel(p: { priceCents: number; priceMode?: CatalogPriceMode }, money: (cents: number) => string): string {
  if (p.priceMode === "on_quote") return t`Sob consulta`;
  const price = money(p.priceCents);
  return p.priceMode === "from" ? t`A partir de ${price}` : price;
}

export function centsToText(cents: number | undefined): string {
  return cents === undefined ? "" : (cents / 100).toFixed(2).replace(".", ",");
}

export type CatalogFormSource = Omit<CatalogProductInput, "availability" | "visible"> & {
  availability: CatalogAvailability;
  visible: boolean;
};

export function formFromProduct(p: CatalogFormSource): CatalogFormState {
  return {
    code: p.code ?? "",
    externalCode: p.externalCode ?? "",
    name: p.name,
    brand: p.brand ?? "",
    category: p.category ?? "",
    itemType: p.itemType ?? "product",
    priceMode: p.priceMode ?? "fixed",
    // Sob consulta guarda 0, que não é um preço: o campo fica vazio.
    price: p.priceMode === "on_quote" ? "" : centsToText(p.priceCents),
    compareAtPrice: centsToText(p.compareAtPriceCents),
    availability: p.availability,
    visible: p.visible,
    description: p.description ?? "",
    aliases: (p.aliases ?? []).join(", "),
    tags: (p.tags ?? []).join(", "),
    images: (p.imageUrls ?? []).join("\n"),
    variants: (p.variants ?? [])
      .map((v) => (v.quantity === undefined ? v.name : `${v.name}: ${v.quantity}`))
      .join("\n"),
    attributes: (p.attributes ?? []).map((a) => `${a.name}: ${a.value}`).join("\n"),
  };
}

const lines = (text: string) => text.split("\n").map((l) => l.trim()).filter(Boolean);
const commaList = (text: string) => text.split(/[,;\n]/).map((s) => s.trim()).filter(Boolean);

export type CatalogFormErrors = Partial<Record<keyof CatalogFormState, string>>;

export type CatalogFormResult =
  | { ok: true; product: CatalogProductInput }
  | { ok: false; errors: CatalogFormErrors; message: string };

/**
 * Monta o produto a enviar. `previousVariants` preserva o que o formulário não
 * edita (código, preço e disponibilidade da variação), casando pelo nome.
 * `stored`: o item aberto, para quem já está a R$ 0 mudar nos outros campos.
 */
export function productFromForm(form: CatalogFormState, previousVariants: CatalogVariant[] = [], stored?: StoredPrices): CatalogFormResult {
  const errors: CatalogFormErrors = {};
  if (!form.name.trim()) errors.name = t`Informe o nome`;
  const onQuote = form.priceMode === "on_quote";
  const priceCents = onQuote ? 0 : parsePriceCents(form.price);
  // 0 também: o servidor recusa, porque sairia ao cliente como "R$ 0,00" (menos no item que já está assim).
  const keepsZero = stored?.priceCents === 0 && (stored.priceMode ?? "fixed") === form.priceMode;
  if (priceCents === null || (priceCents === 0 && !onQuote && !keepsZero)) {
    errors.price = form.priceMode === "from" ? t`Informe o valor inicial, por exemplo 49,90` : t`Informe o preço, por exemplo 29,90`;
  }
  let compareAtPriceCents: number | undefined;
  // Preço riscado só existe no preço fixo (o campo some da tela nos outros).
  if (form.priceMode === "fixed" && form.compareAtPrice.trim()) {
    const cents = parsePriceCents(form.compareAtPrice);
    if (cents === null) errors.compareAtPrice = t`Preço inválido`;
    else compareAtPriceCents = cents;
  }

  const attributes: { name: string; value: string }[] = [];
  for (const line of lines(form.attributes)) {
    const at = line.indexOf(":");
    const name = line.slice(0, at).trim();
    const value = line.slice(at + 1).trim();
    const excerpt = line.slice(0, 40);
    if (at < 0 || !name || !value) errors.attributes = t`Use "nome: valor" (linha "${excerpt}")`;
    else attributes.push({ name, value });
  }

  const variants: CatalogVariant[] = lines(form.variants).map((line) => {
    const match = line.match(/^(.*\S)\s*:\s*(\d+)$/);
    const name = match ? match[1] : line;
    const { quantity: _quantity, ...kept } = previousVariants.find((v) => v.name === name) ?? { name };
    return { ...kept, name, ...(match ? { quantity: Number(match[2]) } : {}) };
  });

  if (Object.keys(errors).length > 0 || priceCents === null) {
    return { ok: false, errors, message: Object.values(errors)[0] ?? t`Revise os campos` };
  }

  const product: CatalogProductInput = {
    ...(form.code.trim() ? { code: form.code.trim() } : {}),
    // Sempre enviado: texto vazio apaga o código externo do produto.
    externalCode: form.externalCode,
    name: form.name,
    brand: form.brand,
    category: form.category,
    description: form.description,
    // Sempre enviados: a troca para produto ou preço fixo também precisa chegar ao servidor.
    itemType: form.itemType,
    priceMode: form.priceMode,
    priceCents,
    ...(compareAtPriceCents !== undefined ? { compareAtPriceCents } : {}),
    availability: form.availability,
    visible: form.visible,
    aliases: commaList(form.aliases),
    tags: commaList(form.tags),
    imageUrls: parseImageUrls(lines(form.images).join("|")),
    attributes,
    variants,
  };
  try {
    normalizeProduct(product, stored);
  } catch (e) {
    if (!(e instanceof CatalogValidationError)) throw e;
    return { ok: false, errors: {}, message: tServer(e.message) };
  }
  return { ok: true, product };
}
