// Pedido guardado da conversa (tabela `catalogOrders`): um em aberto por vez.
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { SavedOrderItem } from "./catalogOrder";

/** Pedido parado há mais que isto não é continuado: o próximo começa do zero. */
export const ORDER_IDLE_MS = 24 * 60 * 60 * 1000;

export type OrderState = {
  items: SavedOrderItem[];
  delivery: boolean;
  summaryText: string;
  totalCents: number;
};

export async function latestOrder(ctx: QueryCtx, conversationId: Id<"conversations">) {
  return await ctx.db
    .query("catalogOrders")
    .withIndex("by_conversation", (q) => q.eq("conversationId", conversationId))
    .order("desc")
    .first();
}

/** `true` = ainda dá para continuar (aberto ou com a equipe, e recente). */
export function isCurrentOrder(order: Pick<Doc<"catalogOrders">, "status" | "updatedAt">, now: number): boolean {
  return (order.status === "open" || order.status === "sent") && now - order.updatedAt < ORDER_IDLE_MS;
}

/** Grava o estado calculado no turno. Pedido vazio só atualiza um que já existe. */
export async function saveOrderCore(
  ctx: MutationCtx,
  conversation: Pick<Doc<"conversations">, "_id" | "organizationId" | "leadId">,
  state: OrderState & { status: "open" | "sent" },
  now: number,
): Promise<void> {
  const latest = await latestOrder(ctx, conversation._id);
  const data = {
    items: state.items,
    delivery: state.delivery,
    summaryText: state.summaryText,
    totalCents: state.totalCents,
    status: state.status,
    updatedAt: now,
  };
  if (latest && isCurrentOrder(latest, now)) {
    await ctx.db.patch(latest._id, data);
    return;
  }
  if (state.items.length === 0) return;
  await ctx.db.insert("catalogOrders", {
    organizationId: conversation.organizationId,
    conversationId: conversation._id,
    ...(conversation.leadId ? { leadId: conversation.leadId } : {}),
    ...data,
    createdAt: now,
  });
}
