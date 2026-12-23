// Pedido do atendente de IA: o modelo informa itens e quantidades; o sistema
// escolhe o preço do cadastro, multiplica, soma e escreve o resumo. Puro.
import { foldForSearch } from "./searchFold";
import { hasFixedPrice } from "./catalog";
import { withEffectivePrice } from "./catalogPrice";
import { isSellable } from "./catalogTypes";
import {
  displayName,
  formatCatalogMoney,
  priceValueText,
  variantForModel,
  variantNamesForModel,
  type CatalogAiProduct,
  type CatalogSession,
  type CatalogUsage,
} from "./catalogAi";

export const ORDER_TOOL = "montarPedido";
export const MAX_ORDER_ITEMS = 20;
const MAX_ORDER_QUANTITY = 999;

/** `assumida`: o modelo não disse a quantidade, vale 1 (em "remover", sem quantidade sai tudo: `NaN`). */
export type OrderRequestItem = { produto: string; variacao?: string; quantidade: number; assumida?: true };

export const ORDER_ACTIONS = ["adicionar", "remover", "definir", "ver", "limpar"] as const;
export type OrderAction = (typeof ORDER_ACTIONS)[number];

/** `delivery`: a cliente quer entrega (o frete não entra na soma); ausente = mantém o que estava. */
export type OrderRequest = { action: OrderAction; items: OrderRequestItem[]; delivery?: boolean };

/**
 * Item guardado do pedido: identifica o produto pelo código, nunca por preço.
 * `name`/`unitPriceCents` são só a "foto" do último cálculo (relatório e separação);
 * a soma sempre recalcula com o cadastro.
 */
export type OfferOrigin = "recommendation" | "pairing";
/** Origem gravada no item: a da IA ou "team" (a equipe enviou o produto pelo chat). */
export type ItemOrigin = OfferOrigin | "team";

export type SavedOrderItem = {
  code: string;
  variant?: string;
  quantity: number;
  name?: string;
  unitPriceCents?: number;
  /** Sem preço fixo: fora do total, a equipe combina o valor. */
  priceMode?: "from" | "on_quote";
  /** Oferecido antes pela recomendação, por uma combinação ou por envio da equipe (medição). */
  origin?: ItemOrigin;
};

/** Janela em que um envio da equipe ainda conta para a venda (a mesma das ofertas da IA). */
export const TEAM_SEND_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Na conclusão do pedido: item SEM origem cujo produto a equipe enviou na
 * conversa dentro da janela ganha `origin: "team"`. A origem da IA nunca é
 * trocada, então o mesmo item não conta duas vezes.
 */
export function withTeamOrigin<T extends { code: string; origin?: ItemOrigin }>(
  items: T[],
  sends: { code: string; sentAt: number }[],
  now: number,
): T[] {
  const sent = new Set(sends.filter((s) => s.sentAt <= now && now - s.sentAt <= TEAM_SEND_WINDOW_MS).map((s) => s.code));
  return items.map((item) => (item.origin || !sent.has(item.code) ? item : { ...item, origin: "team" as const }));
}

export const orderItemKey = (item: { code: string; variant?: string }) => `${item.code}|${item.variant ?? ""}`;

/**
 * Grava em cada item o nome do produto e o preço unitário do cálculo (`used`).
 * Item indisponível (fora da soma) fica só com o nome.
 */
export function snapshotItems(
  items: SavedOrderItem[],
  used: CatalogUsage[],
  products: Map<string, { name: string }>,
  origins: Map<string, OfferOrigin> = new Map(),
): SavedOrderItem[] {
  const byKey = new Map(used.map((u) => [orderItemKey(u), u]));
  return items.map(({ code, variant, quantity, origin: previous }) => {
    const usage = byKey.get(orderItemKey({ code, variant }));
    const name = usage?.name ?? products.get(code)?.name;
    // A origem fica: um item que entrou por recomendação continua contando como tal.
    const origin = previous ?? origins.get(code);
    return {
      code,
      ...(variant ? { variant } : {}),
      quantity,
      ...(name ? { name } : {}),
      // Sem preço fixo ("a partir de", sob consulta) não há preço unitário: a equipe confirma o valor.
      ...(usage && !usage.priceMode ? { unitPriceCents: usage.priceCents } : {}),
      ...(usage?.priceMode ? { priceMode: usage.priceMode } : {}),
      ...(origin ? { origin } : {}),
    };
  });
}

/** Origem por código, do que o cliente já viu em respostas anteriores: a recomendação vence a combinação. */
export function offerOrigins(persisted: { code: string; origin: OfferOrigin }[]): Map<string, OfferOrigin> {
  const out = new Map<string, OfferOrigin>();
  for (const o of persisted) if (o.origin === "pairing") out.set(o.code, "pairing");
  for (const o of persisted) if (o.origin === "recommendation") out.set(o.code, "recommendation");
  return out;
}

/** Item já ligado a UM produto do cadastro. */
export type OrderLine = { product: CatalogAiProduct; variant?: string; quantity: number };

export type OrderSummary = { text: string; used: CatalogUsage[]; totalCents: number };

export type OrderResult = { ok: true; order: OrderSummary } | { ok: false; problems: string[] };

/** Lê os argumentos escritos pelo modelo; `null` = formato inutilizável. */
export function parseOrderArgs(raw: string): OrderRequest | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw || "{}");
  } catch {
    return null;
  }
  const body = (parsed ?? {}) as { acao?: unknown; itens?: unknown; entrega?: unknown };
  const list = body.itens ?? [];
  if (!Array.isArray(list) || list.length > MAX_ORDER_ITEMS) return null;
  // Sem ação: com itens é a lista inteira; sem itens é só ver.
  const action = body.acao === undefined ? (list.length > 0 ? "definir" : "ver") : body.acao;
  if (!(ORDER_ACTIONS as readonly unknown[]).includes(action)) return null;
  const needsItems = action === "adicionar" || action === "remover" || action === "definir";
  if (needsItems && list.length === 0) return null;
  const items: OrderRequestItem[] = [];
  for (const entry of needsItems ? list : []) {
    const item = (entry ?? {}) as { produto?: unknown; variacao?: unknown; quantidade?: unknown };
    const produto = typeof item.produto === "string" ? item.produto.trim().slice(0, 300) : "";
    if (!produto) return null;
    const variacao = typeof item.variacao === "string" ? item.variacao.trim().slice(0, 200) : "";
    const absent = item.quantidade === undefined || item.quantidade === null;
    const quantity = absent && action !== "remover" ? { quantidade: 1, assumida: true as const } : { quantidade: absent ? Number.NaN : Number(item.quantidade) };
    items.push({ produto, ...(variacao ? { variacao } : {}), ...quantity });
  }
  const delivery = body.entrega === undefined ? undefined : body.entrega === true || body.entrega === "true";
  return { action: action as OrderAction, items, ...(delivery !== undefined ? { delivery } : {}) };
}

function pickVariant(product: CatalogAiProduct, wanted: string | undefined) {
  if (product.variants.length === 0) return { ok: true as const, variant: undefined };
  const folded = foldForSearch(wanted ?? "");
  if (folded) {
    const exact = product.variants.filter((v) => foldForSearch(v.name) === folded);
    const partial = exact.length > 0 ? exact : product.variants.filter((v) => foldForSearch(v.name).includes(folded));
    if (partial.length === 1) return { ok: true as const, variant: partial[0] };
  } else if (product.variants.length === 1) {
    return { ok: true as const, variant: product.variants[0] };
  }
  return { ok: false as const };
}

const MAX_VARIANTS_LISTED = 30;

/** O que falta perguntar, com os nomes que o modelo conhece (sem valor em dinheiro). */
export const askWhichVariant = (product: CatalogAiProduct): string =>
  `${product.name}: pergunte qual variação. Opções: ${variantNamesForModel(product).slice(0, MAX_VARIANTS_LISTED).join(", ")}.`;

/**
 * Soma o pedido. Qualquer dúvida (variação, quantidade) impede o total; item
 * indisponível fica de fora e é avisado no resumo.
 */
export function composeOrder(
  session: CatalogSession,
  lines: OrderLine[],
  options: { currency?: string; delivery?: boolean } = {},
): OrderResult {
  const money = (cents: number) => formatCatalogMoney(cents, options.currency);
  const problems: string[] = [];
  const merged = new Map<
    string,
    { name: string; quantity: number; unitCents: number; note: string; usage: CatalogUsage; service: boolean }
  >();
  const left = new Set<string>();
  for (const line of lines) {
    // Total e preço unitário: os vigentes no instante do turno.
    const product = withEffectivePrice(line.product, session.now);
    const { quantity } = line;
    const picked = pickVariant(product, line.variant);
    if (!picked.ok) {
      problems.push(askWhichVariant(product));
      continue;
    }
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_ORDER_QUANTITY) {
      problems.push(`${product.name}: pergunte a quantidade.`);
      continue;
    }
    const variant = picked.variant;
    const base = displayName(session, product);
    const name = variant ? `${base} - ${variant.name}` : base;
    const availability = variant?.availability ?? product.availability;
    if (!isSellable(availability)) {
      left.add(availability === "reserved" ? `${name} (reservado)` : name);
      continue;
    }
    const unitCents = variant?.priceCents ?? product.priceCents;
    // Preço próprio da variação é sempre fixo; sem ele vale a forma do produto.
    const priceMode =
      variant?.priceCents !== undefined || hasFixedPrice(product) ? undefined : (product.priceMode as "from" | "on_quote");
    const key = `${product.code}|${variant?.name ?? ""}`;
    const current = merged.get(key);
    if (current) {
      current.quantity += quantity;
      continue;
    }
    merged.set(key, {
      name,
      quantity,
      unitCents,
      note: availability === "on_request" ? " (sob encomenda)" : "",
      service: product.itemType === "service",
      usage: {
        code: product.code,
        name: product.name,
        ...(variant ? { variant: variant.name } : {}),
        priceCents: unitCents,
        ...(priceMode ? { priceMode } : {}),
        availability,
      },
    });
  }
  if (problems.length > 0) return { ok: false, problems };
  if (merged.size === 0) {
    return { ok: false, problems: [`Indisponível: ${[...left].join(", ")}. Avise e ofereça outra opção.`] };
  }
  const entries = [...merged.values()];
  // Só o preço fixo entra na soma; "a partir de" e sob consulta ficam para a equipe confirmar.
  const priced = entries.filter((e) => !e.usage.priceMode);
  const total = priced.reduce((sum, e) => sum + e.unitCents * e.quantity, 0);
  const toConfirm = entries.length - priced.length;
  const totalLabel = entries.some((e) => e.service) ? "Total" : "Total dos produtos";
  const text = [
    "Seu pedido:",
    ...entries.map((e) => {
      if (e.usage.priceMode) {
        const value = priceValueText({ priceCents: e.unitCents, priceMode: e.usage.priceMode }, options.currency);
        const each = e.usage.priceMode === "from" && e.quantity > 1 ? " cada" : "";
        return `${e.quantity}x ${e.name}: ${value.charAt(0).toLowerCase()}${value.slice(1)}${each}${e.note}`;
      }
      const unit = e.quantity > 1 ? ` (${money(e.unitCents)} cada)` : "";
      return `${e.quantity}x ${e.name}${unit}: ${money(e.unitCents * e.quantity)}${e.note}`;
    }),
    ...(priced.length > 0 ? [`${totalLabel}${toConfirm > 0 ? " com preço fixo" : ""}: ${money(total)}`] : []),
    ...(toConfirm > 0 ? ["Valor dos itens sem preço fixo: a equipe confirma com você"] : []),
    ...(options.delivery ? ["Frete: a combinar"] : []),
    ...(left.size > 0 ? [`Não entrou (indisponível): ${[...left].join(", ")}`] : []),
  ].join("\n");
  return { ok: true, order: { text, used: entries.map((e) => e.usage), totalCents: total } };
}

const itemKey = orderItemKey;

export type MergeResult = { ok: true; items: SavedOrderItem[] } | { ok: false; problems: string[] };

const validQuantity = (n: number) => Number.isInteger(n) && n >= 1 && n <= MAX_ORDER_QUANTITY;

function added(list: SavedOrderItem[], item: SavedOrderItem): SavedOrderItem[] {
  const index = list.findIndex((other) => itemKey(other) === itemKey(item));
  if (index < 0) return [...list, item];
  return list.map((other, i) =>
    i === index ? { ...other, quantity: Math.min(MAX_ORDER_QUANTITY, other.quantity + item.quantity) } : other,
  );
}

/** Aplica o pedido do modelo sobre o que estava guardado. Qualquer dúvida não muda nada. */
export function mergeOrder(base: SavedOrderItem[], action: OrderAction, lines: OrderLine[]): MergeResult {
  if (action === "ver") return { ok: true, items: base };
  if (action === "limpar") return { ok: true, items: [] };
  const problems: string[] = [];

  if (action === "remover") {
    let items = base;
    for (const { product, variant, quantity } of lines) {
      const wanted = foldForSearch(variant ?? "");
      const found = items.filter(
        (item) => item.code === product.code && (!wanted || foldForSearch(item.variant ?? "").includes(wanted)),
      );
      if (found.length === 0) {
        problems.push(`${product.name}: não está no pedido.`);
        continue;
      }
      if (found.length > 1) {
        problems.push(`${product.name}: pergunte qual variação tirar (${found.map((i) => variantForModel(product, i.variant ?? "sem variação")).join(", ")}).`);
        continue;
      }
      // Sem quantidade (ou maior que a do pedido) sai o item inteiro.
      const left = validQuantity(quantity) ? found[0].quantity - quantity : 0;
      items = left > 0
        ? items.map((item) => (item === found[0] ? { ...item, quantity: left } : item))
        : items.filter((item) => item !== found[0]);
    }
    return problems.length > 0 ? { ok: false, problems } : { ok: true, items };
  }

  let incoming: SavedOrderItem[] = [];
  for (const { product, variant, quantity } of lines) {
    const picked = pickVariant(product, variant);
    if (!picked.ok) {
      problems.push(askWhichVariant(product));
    } else if (!validQuantity(quantity)) {
      problems.push(`${product.name}: pergunte a quantidade.`);
    } else {
      incoming = added(incoming, {
        code: product.code,
        ...(picked.variant ? { variant: picked.variant.name } : {}),
        quantity,
      });
    }
  }
  if (problems.length > 0) return { ok: false, problems };
  if (action === "definir") return { ok: true, items: incoming };
  // "Adicionar" com a lista inteira reenviada (todos os itens guardados, nas mesmas
  // quantidades) não pode dobrar o pedido: vale como a lista nova.
  const resent =
    base.length >= 2 &&
    base.every((item) => incoming.some((other) => itemKey(other) === itemKey(item) && other.quantity === item.quantity));
  const items = resent ? incoming : incoming.reduce(added, base);
  if (items.length > MAX_ORDER_ITEMS) return { ok: false, problems: [`O pedido aceita até ${MAX_ORDER_ITEMS} itens.`] };
  return { ok: true, items };
}
