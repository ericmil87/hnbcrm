// Envio de produtos do catálogo pela equipe no chat: monta a sequência de
// mensagens (abertura, uma foto por produto, lista dos sem foto). Puro: o
// servidor e a prévia da tela usam a mesma regra. A legenda é a do atendente IA.
import type { CatalogAvailability, CatalogPriceMode } from "./catalog";
import { productCaption, productLine, type CaptionPrice } from "./catalogAi";
import { withEffectivePrice, type PricedItem } from "./catalogPrice";
import type { CatalogScheduledPrice } from "./catalogTypes";

export const MAX_PRODUCTS_PER_SEND = 10;
export const MAX_SEND_INTRO_CHARS = 1000;

/** O que o envio precisa saber de um produto do cadastro. */
export type SendableProduct = {
  code: string;
  name: string;
  /** Ausente = fixo. */
  priceMode?: CatalogPriceMode;
  priceCents: number;
  compareAtPriceCents?: number;
  scheduledPrices?: CatalogScheduledPrice[];
  availability: CatalogAvailability;
  imageUrls: string[];
  variants: { name: string; priceCents?: number; availability?: CatalogAvailability }[];
};

/** Produto escolhido, já com nome, preço e foto do que vai ao cliente. */
export type SendItem = {
  code: string;
  variant?: string;
  label: string;
  price: CaptionPrice;
  imageUrl?: string;
  /** Preço do produto ainda por resolver (há faixas e ninguém informou `now`): a montagem resolve. */
  pending?: PricedItem;
};

export type SendPart =
  | { kind: "text"; text: string; items: SendItem[] }
  | { kind: "photo"; text: string; imageUrl: string; items: [SendItem] };

/** Os três campos de preço da legenda. */
function captionPrice(product: PricedItem): Omit<CaptionPrice, "availability"> {
  return {
    priceCents: product.priceCents,
    ...(product.priceMode && product.priceMode !== "fixed" ? { priceMode: product.priceMode } : {}),
    ...(product.compareAtPriceCents !== undefined ? { compareAtPriceCents: product.compareAtPriceCents } : {}),
  };
}

/** O item com o preço vigente em `now`; sem preço por resolver, o próprio item. */
function priceAt(item: SendItem, now: number): SendItem {
  if (!item.pending) return item;
  const { pending, ...rest } = item;
  return { ...rest, price: { ...captionPrice(withEffectivePrice(pending, now)), availability: item.price.availability } };
}

/**
 * Nome, preço e foto de um produto (ou de uma variação dele). Variação com
 * preço próprio mostra só o preço dela (não tem faixa agendada); sem preço
 * próprio, o do produto. Devolve `null` se a variação pedida não existe mais.
 * Sem `now`, o preço vigente é aplicado por `buildProductSendParts`.
 */
export function resolveSendItem(product: SendableProduct, variantName?: string, now?: number): SendItem | null {
  const variant = variantName ? product.variants.find((v) => v.name === variantName) : undefined;
  if (variantName && !variant) return null;
  const imageUrl = product.imageUrls[0];
  const ownPrice = variant?.priceCents !== undefined;
  const item: SendItem = {
    code: product.code,
    ...(imageUrl ? { imageUrl } : {}),
    ...(variant ? { variant: variant.name } : {}),
    label: variant ? `${product.name} — ${variant.name}` : product.name,
    price: {
      // Preço próprio da variação é fixo; sem ele vale o preço (e a forma) do produto.
      ...(ownPrice ? { priceCents: variant!.priceCents! } : captionPrice(product)),
      availability: variant?.availability ?? product.availability,
    },
    ...(!ownPrice && product.scheduledPrices?.length ? { pending: product } : {}),
  };
  return now === undefined ? item : priceAt(item, now);
}

/** Erro legível de uma escolha inválida, ou `null` quando dá para enviar. */
export function sendSelectionError(count: number): string | null {
  if (count < 1) return "Escolha ao menos um produto.";
  if (count > MAX_PRODUCTS_PER_SEND) return `Escolha até ${MAX_PRODUCTS_PER_SEND} produtos por envio.`;
  return null;
}

/** Mesmo produto e mesma variação escolhidos duas vezes saem uma vez só. */
export function dedupeSendItems(items: SendItem[]): SendItem[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = `${item.code}|${item.variant ?? ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Sequência que vai ao cliente, nesta ordem: a abertura (se houver), uma foto
 * por produto com a legenda, e numa mensagem só os produtos sem foto (ou cuja
 * foto não pôde ser preparada: `photoReady` devolve `false`).
 */
export function buildProductSendParts(args: {
  intro?: string;
  items: SendItem[];
  currency?: string;
  photoReady?: (imageUrl: string) => boolean;
  /** Instante do preço vigente. Só roda em mutation e na tela (nunca em query): o relógio é o padrão. */
  now?: number;
}): SendPart[] {
  const now = args.now ?? Date.now();
  const parts: SendPart[] = [];
  const intro = args.intro?.trim().slice(0, MAX_SEND_INTRO_CHARS);
  if (intro) parts.push({ kind: "text", text: intro, items: [] });
  const withoutPhoto: SendItem[] = [];
  for (const item of dedupeSendItems(args.items).map((i) => priceAt(i, now))) {
    if (item.imageUrl && (args.photoReady?.(item.imageUrl) ?? true)) {
      parts.push({ kind: "photo", text: productCaption(item.label, item.price, args.currency), imageUrl: item.imageUrl, items: [item] });
    } else {
      withoutPhoto.push(item);
    }
  }
  if (withoutPhoto.length > 0) {
    parts.push({
      kind: "text",
      text: withoutPhoto.map((item) => `• ${productLine(item.label, item.price, args.currency)}`).join("\n"),
      items: withoutPhoto,
    });
  }
  return parts;
}
