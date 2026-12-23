// "Enviar itens" no chat: seleção, prévia e textos da janela. Puro.
// A prévia usa a MESMA montagem do servidor (convex/lib/catalogSend.ts).
import { t } from "@lingui/core/macro";
import type { Id } from "../../convex/_generated/dataModel";
import type { CatalogAvailability } from "../../convex/lib/catalog";
import type { CatalogFlagReason, CatalogVisibility } from "../../convex/lib/catalogTypes";
import {
  buildProductSendParts,
  MAX_PRODUCTS_PER_SEND,
  resolveSendItem,
  type SendItem,
  type SendPart,
  type SendableProduct,
} from "../../convex/lib/catalogSend";
import { defineCopy } from "@/i18n/defineCopy";
import { itemLabel, type ItemLabels } from "./catalogItemLabel";

export { MAX_PRODUCTS_PER_SEND };

/** Linha da busca da janela (`catalogSend.searchForSend`). */
export type PickerProduct = SendableProduct & {
  _id: Id<"catalogItems">;
  externalCode?: string;
  brand?: string;
  visible: boolean;
  canSetAvailability?: boolean;
  /** Who sees the item; only marks the row (the server is the gate). */
  visibility?: CatalogVisibility;
};

export type Selected = { product: PickerProduct; variant?: string };

export const isSelected = (selection: Selected[], id: Id<"catalogItems">) => selection.some((s) => s.product._id === id);

/** Marca ou desmarca; acima do limite não entra (a tela avisa). */
export function toggleProduct(selection: Selected[], product: PickerProduct): Selected[] {
  if (isSelected(selection, product._id)) return selection.filter((s) => s.product._id !== product._id);
  if (selection.length >= MAX_PRODUCTS_PER_SEND) return selection;
  return [...selection, { product }];
}

/** Escolhe a variação ("" = o produto, sem variação). */
export function setVariant(selection: Selected[], id: Id<"catalogItems">, variant: string): Selected[] {
  return selection.map((s) => (s.product._id === id ? { product: s.product, ...(variant ? { variant } : {}) } : s));
}

export const canAddMore = (selection: Selected[]) => selection.length < MAX_PRODUCTS_PER_SEND;

export function selectionLabel(count: number): string {
  const max = MAX_PRODUCTS_PER_SEND;
  return t`Seleção: ${count} de ${max}`;
}

/** Argumentos do envio, na ordem da seleção. */
export function sendItemsArg(selection: Selected[]): { productId: Id<"catalogItems">; variant?: string }[] {
  return selection.map((s) => ({ productId: s.product._id, ...(s.variant ? { variant: s.variant } : {}) }));
}

/** O que o cliente vai receber, na ordem (fotos que falharem no envio viram texto). */
export function previewParts(selection: Selected[], intro: string, currency: string): SendPart[] {
  const items = selection
    .map((s) => resolveSendItem(s.product, s.variant))
    .filter((item): item is SendItem => item !== null);
  return buildProductSendParts({ intro, items, currency });
}

export function messagesHint(count: number): string {
  return count === 1 ? t`Será enviada 1 mensagem.` : t`Serão ${count} mensagens, enviadas uma a uma.`;
}

export function sentToast(count: number, labels?: ItemLabels): string {
  const label = itemLabel(count, labels);
  return t`Enviados: ${count} ${label}`;
}

/** Chip colors; the text always comes with them (`AVAILABILITY_LABELS`). */
export const AVAILABILITY_BADGE = {
  available: "success",
  reserved: "warning",
  unavailable: "error",
  on_request: "info",
} as const satisfies Record<CatalogAvailability, string>;

/** The three states offered in one tap; "sob encomenda" is set on the item sheet. */
export const QUICK_AVAILABILITY = ["available", "reserved", "unavailable"] as const satisfies readonly CatalogAvailability[];

export const FLAG_REASON_LABELS = defineCopy((): Record<CatalogFlagReason, string> => ({
  price: t`Preço errado`,
  availability: t`Disponibilidade errada`,
  photo: t`Problema na foto`,
  info: t`Informação errada`,
  other: t`Outro motivo`,
}));

/** Availability of what goes out: the chosen variant's own, or the item's. */
export function sendAvailability(product: PickerProduct, variant?: string): CatalogAvailability {
  return resolveSendItem(product, variant)?.price.availability ?? product.availability;
}

/** Chosen items the team should look at before sending. It warns, never blocks. */
export function sendWarnings(selection: Selected[]) {
  return selection.flatMap(({ product, variant }) => {
    const availability = sendAvailability(product, variant);
    if (availability !== "reserved" && availability !== "unavailable") return [];
    return [{ id: product._id, label: variant ? `${product.name} — ${variant}` : product.name, availability }];
  });
}

export function withAvailability(product: PickerProduct, availability: CatalogAvailability | undefined): PickerProduct {
  return availability ? { ...product, availability } : product;
}

/**
 * The selection keeps the row as it was picked; the preview needs what the server says now (price in force,
 * availability). A row that left the current search keeps the snapshot, as does one that lost the chosen variant.
 */
export function refreshSelection(selection: Selected[], rows: PickerProduct[]): Selected[] {
  const byId = new Map(rows.map((row) => [row._id, row]));
  return selection.map((s) => {
    const row = byId.get(s.product._id);
    const keeps = row && (!s.variant || row.variants.some((v) => v.name === s.variant));
    return keeps ? { ...s, product: row } : s;
  });
}
