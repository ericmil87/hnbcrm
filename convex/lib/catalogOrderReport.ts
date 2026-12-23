// Pedidos como relatório de vendas: situação mostrada, faixas de busca, resumo
// e lista de separação. Puro (também importado pela tela).
import { ORDER_IDLE_MS } from "./catalogOrderStore";
import { orderItemKey, type SavedOrderItem } from "./catalogOrder";

export type StoredOrderStatus = "open" | "sent" | "closed" | "discarded";

/** Situação que a equipe vê; "abandonado" é calculado (pedido aberto parado há 24 h). */
export const DISPLAY_STATUSES = ["sold", "with_team", "building", "abandoned", "discarded"] as const;
export type DisplayStatus = (typeof DISPLAY_STATUSES)[number];

export const ORDER_FILTERS = ["all", ...DISPLAY_STATUSES] as const;
export type OrderFilter = (typeof ORDER_FILTERS)[number];

export function displayStatus(order: { status: StoredOrderStatus; updatedAt: number }, now: number): DisplayStatus {
  switch (order.status) {
    case "closed":
      return "sold";
    case "discarded":
      return "discarded";
    case "sent":
      return "with_team";
    default:
      return now - order.updatedAt < ORDER_IDLE_MS ? "building" : "abandoned";
  }
}

/** A equipe ainda pode concluir ou descartar. */
export const isFinishable = (status: DisplayStatus) => status !== "sold" && status !== "discarded";

/** Separação só faz sentido com o pedido nas mãos da equipe ou já vendido. */
export const isPickable = (status: DisplayStatus) => status === "with_team" || status === "sold";

/**
 * Como buscar uma situação no período `[from, to)`:
 * - `all`: pela criação do pedido (índice `by_organization`, `_creationTime`);
 * - as demais: pela última alteração (`by_organization_and_status_and_updated`).
 *   Para pedido vendido ou descartado é a hora em que a equipe concluiu.
 * `null` = faixa vazia (nada a buscar).
 */
export type OrderRange =
  | { kind: "created"; gte: number; lt: number }
  | { kind: "status"; status: StoredOrderStatus; gte: number; lt: number };

export function rangeFor(filter: OrderFilter, period: { from: number; to: number }, now: number): OrderRange | null {
  const { from, to } = period;
  const idleLimit = now - ORDER_IDLE_MS;
  let range: OrderRange;
  switch (filter) {
    case "all":
      range = { kind: "created", gte: from, lt: to };
      break;
    case "sold":
      range = { kind: "status", status: "closed", gte: from, lt: to };
      break;
    case "discarded":
      range = { kind: "status", status: "discarded", gte: from, lt: to };
      break;
    case "with_team":
      range = { kind: "status", status: "sent", gte: from, lt: to };
      break;
    case "building":
      range = { kind: "status", status: "open", gte: Math.max(from, idleLimit), lt: to };
      break;
    case "abandoned":
      range = { kind: "status", status: "open", gte: from, lt: Math.min(to, idleLimit) };
      break;
  }
  return range.gte < range.lt ? range : null;
}

/** Período: piso e teto aceitos do cliente (nada antes de 2020, no máximo 400 dias). */
export const MIN_PERIOD_START = Date.UTC(2020, 0, 1);
export const MAX_PERIOD_MS = 400 * 24 * 60 * 60 * 1000;

export function validPeriod(from: number, to: number): boolean {
  return (
    Number.isFinite(from) &&
    Number.isFinite(to) &&
    from >= MIN_PERIOD_START &&
    to > from &&
    to - from <= MAX_PERIOD_MS
  );
}

export type ReportOrder = {
  status: StoredOrderStatus;
  updatedAt: number;
  totalCents: number;
  items: SavedOrderItem[];
};

export type TopProduct = { code: string; name: string; variant?: string; quantity: number; cents: number };

export type SalesTotals = {
  soldCents: number;
  soldCount: number;
  averageCents: number;
  /** Mais vendidos por quantidade (desempate pelo valor); só itens com a "foto" do preço. */
  topProducts: TopProduct[];
  /** Vendido em itens que entraram depois de oferecidos pela recomendação / por combinação / por envio da equipe. */
  recommendationCents: number;
  recommendationUnits: number;
  pairingCents: number;
  pairingUnits: number;
  teamCents: number;
  teamUnits: number;
};

export const TOP_PRODUCTS = 5;

/** Soma os pedidos vendidos (os demais são ignorados). */
export function summarizeSales(orders: ReportOrder[]): SalesTotals {
  const sold = orders.filter((o) => o.status === "closed");
  const soldCents = sold.reduce((sum, o) => sum + o.totalCents, 0);
  const products = new Map<string, TopProduct>();
  const byOrigin = { recommendationCents: 0, recommendationUnits: 0, pairingCents: 0, pairingUnits: 0, teamCents: 0, teamUnits: 0 };
  for (const order of sold) {
    for (const item of order.items) {
      if (item.unitPriceCents === undefined) continue;
      const key = orderItemKey(item);
      const current = products.get(key);
      const cents = item.unitPriceCents * item.quantity;
      if (item.origin === "recommendation") {
        byOrigin.recommendationCents += cents;
        byOrigin.recommendationUnits += item.quantity;
      } else if (item.origin === "pairing") {
        byOrigin.pairingCents += cents;
        byOrigin.pairingUnits += item.quantity;
      } else if (item.origin === "team") {
        byOrigin.teamCents += cents;
        byOrigin.teamUnits += item.quantity;
      }
      if (current) {
        current.quantity += item.quantity;
        current.cents += cents;
      } else {
        products.set(key, {
          code: item.code,
          name: item.name ?? item.code,
          ...(item.variant ? { variant: item.variant } : {}),
          quantity: item.quantity,
          cents,
        });
      }
    }
  }
  const topProducts = [...products.values()]
    .sort((a, b) => b.quantity - a.quantity || b.cents - a.cents || a.name.localeCompare(b.name))
    .slice(0, TOP_PRODUCTS);
  return {
    soldCents,
    soldCount: sold.length,
    averageCents: sold.length > 0 ? Math.round(soldCents / sold.length) : 0,
    topProducts,
    ...byOrigin,
  };
}

export type FunnelCounts = Record<DisplayStatus, number> & { created: number };

/** Pedidos montados no período, por situação atual (para a conversão). */
export function countByStatus(orders: { status: StoredOrderStatus; updatedAt: number }[], now: number): FunnelCounts {
  const counts: FunnelCounts = { created: orders.length, sold: 0, with_team: 0, building: 0, abandoned: 0, discarded: 0 };
  for (const order of orders) counts[displayStatus(order, now)] += 1;
  return counts;
}

/** Código curto mostrado à equipe (últimos 6 caracteres do id). */
export const shortOrderCode = (orderId: string) => orderId.slice(-6).toUpperCase();

/** Item já separado? (separação de item que saiu do pedido é ignorada) */
export function pickedKeys(order: { items: SavedOrderItem[]; picking?: { key: string }[] }): Set<string> {
  const keys = new Set(order.items.map(orderItemKey));
  return new Set((order.picking ?? []).map((p) => p.key).filter((key) => keys.has(key)));
}

/** Texto da lista de separação, pronto para colar no WhatsApp ou imprimir. */
export function separationText(order: {
  code: string;
  customer?: string;
  delivery: boolean;
  items: (SavedOrderItem & { fallbackName?: string })[];
}): string {
  const header = `Pedido ${order.code}${order.customer ? ` - ${order.customer}` : ""}`;
  const lines = order.items.map((item) => {
    const name = item.name ?? item.fallbackName ?? item.code;
    const variant = item.variant ? ` (${item.variant})` : "";
    return `[ ] ${item.quantity}x ${name}${variant} - cód. ${item.code}`;
  });
  const total = order.items.reduce((sum, item) => sum + item.quantity, 0);
  return [
    header,
    ...lines,
    `Total de unidades: ${total}`,
    order.delivery ? "Entrega: sim (frete a combinar)" : "Entrega: não pedida",
  ].join("\n");
}
