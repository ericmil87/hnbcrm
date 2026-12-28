/**
 * Pedido da conversa (módulo `catalog`). O atendente de IA monta; a equipe vê,
 * confere, separa, conclui (= venda confirmada) ou descarta. Escrita do atendente
 * só pela porta `lib/catalogOrderStore`.
 */
import { getAuthUserId } from "@convex-dev/auth/server";
import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { ConvexError, v } from "convex/values";
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { getActiveMembership, requirePermission } from "./lib/auth";
import { hasPermission, resolvePermissions, seesNoCustomerWork, type PermissionCategory, type Permissions, type Role } from "./lib/permissions";
import { modulesOf } from "./lib/orgModules";
import { assertShopExtension, catalogSettingsOf } from "./lib/catalogSettings";
import { aiCatalogViewer, getVisibleItemByCode, loadCatalogViewer } from "./lib/catalogAccess";
import { getLeadRef } from "./lib/leadRef";
import { canAccessContact, canAccessConversation, canAccessLead, canSeeConversationId, loadMemberScope } from "./lib/memberScopeDb";
import { memberPermissions } from "./lib/apiKeyModel";
import { isLeadOfMember, recordEditVerdict } from "./lib/recordAccess";
import type { MemberScope } from "./lib/memberScope";
import { variantForModel } from "./lib/catalogAi";
import { isAiPaused } from "./lib/conversationAiMode";
import { isCurrentOrder, latestOrder, saveOrderCore } from "./lib/catalogOrderStore";
import { MAX_ORDER_ITEMS, orderItemKey, TEAM_SEND_WINDOW_MS, withTeamOrigin } from "./lib/catalogOrder";
import {
  countByStatus,
  displayStatus,
  isFinishable,
  isPickable,
  ORDER_FILTERS,
  pickedKeys,
  rangeFor,
  shortOrderCode,
  summarizeSales,
  validPeriod,
} from "./lib/catalogOrderReport";
import { actorFromMember, moveLeadToStageCore } from "./lib/leadStageMove";
import { scheduleWebhookEvent } from "./lib/webhookDispatch";
import { catalogOfferOriginValidator, catalogOrderStateValidator, catalogOrderStatusValidator } from "./schema";

const displayStatusValidator = v.union(
  v.literal("sold"),
  v.literal("with_team"),
  v.literal("building"),
  v.literal("abandoned"),
  v.literal("discarded"),
);
const filterValidator = v.union(...ORDER_FILTERS.map((f) => v.literal(f)));

/** Teto de leitura do resumo; acima disso o resultado sai marcado como parcial. */
const SUMMARY_SCAN = 2000;
const PER_LEAD = 20;

/** Membro com a permissão pedida, ou `null` (não-membro, removido ou sem permissão). */
async function memberWith(
  ctx: QueryCtx,
  organizationId: Id<"organizations">,
  category: PermissionCategory,
  level: string,
): Promise<Doc<"teamMembers"> | null> {
  const userId = await getAuthUserId(ctx);
  if (!userId) return null;
  const member = await getActiveMembership(ctx, organizationId, userId);
  if (!member) return null;
  const permissions = resolvePermissions(member.role as Role, (member as { permissions?: Permissions }).permissions);
  return hasPermission(permissions, category, level) ? member : null;
}

/** Pedidos são da extensão Loja: módulo ligado E extensão ligada (as funções `internal*` do atendente conferem no turno). */
async function ordersOn(ctx: QueryCtx, organizationId: Id<"organizations">) {
  const org = await ctx.db.get(organizationId);
  return modulesOf(org).catalog && catalogSettingsOf(org).extensions.shop;
}

async function assertOrdersOn(ctx: QueryCtx, organizationId: Id<"organizations">) {
  const org = await ctx.db.get(organizationId);
  if (!modulesOf(org).catalog) throw new ConvexError("O catálogo está desligado");
  assertShopExtension(catalogSettingsOf(org));
}

function contactName(contact: Doc<"contacts"> | null): string | undefined {
  if (!contact) return undefined;
  const name = [contact.firstName, contact.lastName].filter(Boolean).join(" ").trim();
  return name || undefined;
}

const rowValidator = v.object({
  orderId: v.id("catalogOrders"),
  code: v.string(),
  displayStatus: displayStatusValidator,
  customer: v.optional(v.string()),
  leadTitle: v.optional(v.string()),
  units: v.number(),
  totalCents: v.number(),
  createdAt: v.number(),
  updatedAt: v.number(),
  conversationId: v.id("conversations"),
});

/**
 * Carteira por responsável: o pedido segue a conversa dele. Filtra um conjunto JÁ lido (página ou
 * pedidos de um lead/contato); quem vê a org inteira não faz leitura a mais.
 */
async function visibleOrders(ctx: QueryCtx, scope: MemberScope, orders: Doc<"catalogOrders">[]) {
  if (scope.all) return orders;
  const visible = await Promise.all(orders.map((order) => canSeeConversationId(ctx, scope, order.conversationId)));
  return orders.filter((_, index) => visible[index]);
}

async function toRow(ctx: QueryCtx, order: Doc<"catalogOrders">, now: number) {
  const lead = await getLeadRef(ctx.db, order.leadId);
  const contact = lead?.contactId ? await ctx.db.get(lead.contactId) : null;
  const customer = contactName(contact);
  return {
    orderId: order._id,
    code: shortOrderCode(order._id),
    displayStatus: displayStatus(order, now),
    ...(customer ? { customer } : {}),
    ...(lead ? { leadTitle: lead.title } : {}),
    units: order.items.reduce((sum, item) => sum + item.quantity, 0),
    totalCents: order.totalCents,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
    conversationId: order.conversationId,
  };
}

/**
 * A equipe está com o pedido enviado? `holding`: há repasse aberto, ou uma pessoa na conversa. `told`: uma pessoa aceitou o repasse
 * que levou este pedido e a conversa voltou para a IA. `none`: o repasse foi rejeitado ou cancelado, ninguém está com ele.
 */
const teamOnOrderValidator = v.union(v.literal("holding"), v.literal("told"), v.literal("none"));

async function teamOnOrder(ctx: QueryCtx, order: Doc<"catalogOrders">, now: number): Promise<"holding" | "told" | "none"> {
  const conversation = await ctx.db.get(order.conversationId);
  const lead = conversation?.leadId ? await ctx.db.get(conversation.leadId) : null;
  if (!conversation || !lead) return "none";
  const owner = lead.assignedTo ? await ctx.db.get(lead.assignedTo) : null;
  const handoffOpen = lead.handoffState !== undefined && lead.handoffState.status !== "completed";
  if (handoffOpen || owner?.type === "human" || isAiPaused(conversation.aiPausedUntil, now)) return "holding";
  const accepted = await ctx.db
    .query("handoffs")
    .withIndex("by_conversation_and_status", (q) => q.eq("conversationId", conversation._id).eq("status", "accepted"))
    .order("desc")
    .take(5);
  // O resumo do repasse começa pelo pedido (`CatalogTurn.handoffFields`).
  return accepted.some((handoff) => handoff.summary?.startsWith(order.summaryText)) ? "told" : "none";
}

/** Pedido a continuar neste turno, com os nomes dos produtos (sem valores). */
export const internalCurrentForAttendant = internalQuery({
  args: { conversationId: v.id("conversations"), now: v.number() },
  returns: v.union(
    v.null(),
    v.object({
      ...catalogOrderStateValidator.fields,
      status: catalogOrderStatusValidator,
      names: v.array(v.string()),
      team: v.optional(teamOnOrderValidator),
    }),
  ),
  handler: async (ctx, args) => {
    const order = await latestOrder(ctx, args.conversationId);
    if (!order || !isCurrentOrder(order, args.now) || order.items.length === 0) return null;
    const viewer = aiCatalogViewer(order.organizationId);
    const names = await Promise.all(
      order.items.map(async (item) => {
        if (item.name) return item.name;
        const product = await getVisibleItemByCode(ctx, viewer, item.code);
        return product?.name ?? "produto que saiu do catálogo";
      }),
    );
    return {
      items: order.items,
      delivery: order.delivery,
      summaryText: order.summaryText,
      totalCents: order.totalCents,
      status: order.status,
      names,
      ...(order.status === "sent" ? { team: await teamOnOrder(ctx, order, args.now) } : {}),
    };
  },
});

/** Nomes das variações dos itens guardados como o modelo os vê: o do cadastro pode trazer o valor ("P R$ 55"). */
export const internalVariantNames = internalQuery({
  args: { organizationId: v.id("organizations"), items: v.array(v.object({ code: v.string(), variant: v.string() })) },
  returns: v.array(v.string()),
  handler: async (ctx, args) => {
    const viewer = aiCatalogViewer(args.organizationId);
    return await Promise.all(
      args.items.slice(0, MAX_ORDER_ITEMS).map(async ({ code, variant }) => variantForModel((await getVisibleItemByCode(ctx, viewer, code)) ?? undefined, variant)),
    );
  },
});

/** Oferta mais velha que isto não marca a origem do item. */
const OFFER_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_OFFERS = 40;

/** Guarda o que a recomendação e as combinações ofereceram no turno (um registro por código). */
export const internalRecordOffers = internalMutation({
  args: {
    conversationId: v.id("conversations"),
    offers: v.array(v.object({ code: v.string(), origin: catalogOfferOriginValidator })),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const conversation = await ctx.db.get(args.conversationId);
    if (!conversation) return null;
    const now = Date.now();
    for (const offer of args.offers.slice(0, MAX_OFFERS)) {
      const existing = await ctx.db
        .query("catalogOffers")
        .withIndex("by_conversation_and_code", (q) => q.eq("conversationId", conversation._id).eq("code", offer.code))
        .first();
      if (existing) await ctx.db.patch(existing._id, { origin: offer.origin, at: now });
      else await ctx.db.insert("catalogOffers", { organizationId: conversation.organizationId, conversationId: conversation._id, ...offer, at: now });
    }
    return null;
  },
});

/** Ofertas recentes da conversa (código → origem), para marcar os itens do pedido. */
export const internalOffersForConversation = internalQuery({
  args: { conversationId: v.id("conversations"), now: v.number() },
  returns: v.array(v.object({ code: v.string(), origin: catalogOfferOriginValidator })),
  handler: async (ctx, args) => {
    const rows = await ctx.db
      .query("catalogOffers")
      .withIndex("by_conversation_and_code", (q) => q.eq("conversationId", args.conversationId))
      .take(200);
    return rows.filter((r) => args.now - r.at < OFFER_TTL_MS).map((r) => ({ code: r.code, origin: r.origin }));
  },
});

/** A IA passou o fechamento para a equipe: o pedido fica "com a equipe", ou aberto se uma dúvida ficou de fora dele. */
export const internalSaveForHandoff = internalMutation({
  args: { conversationId: v.id("conversations"), state: catalogOrderStateValidator, status: v.union(v.literal("open"), v.literal("sent")) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const conversation = await ctx.db.get(args.conversationId);
    if (conversation) await saveOrderCore(ctx, conversation, { ...args.state, status: args.status }, Date.now());
    return null;
  },
});

/** Pedido mostrado na conversa: o último, enquanto aberto ou com a equipe. */
export const getForConversation = query({
  args: { conversationId: v.id("conversations") },
  returns: v.union(
    v.null(),
    v.object({
      orderId: v.id("catalogOrders"),
      status: catalogOrderStatusValidator,
      summaryText: v.string(),
      totalCents: v.number(),
      updatedAt: v.number(),
      hasLead: v.optional(v.boolean()),
    }),
  ),
  handler: async (ctx, args) => {
    const conversation = await ctx.db.get(args.conversationId);
    if (!conversation) return null;
    // Módulo primeiro: desligado, a query custa só conversa + org (nem membro, nem escopo, nem pedido).
    if (!(await ordersOn(ctx, conversation.organizationId))) return null;
    const userId = await getAuthUserId(ctx);
    const member = userId ? await getActiveMembership(ctx, conversation.organizationId, userId) : null;
    if (!member || seesNoCustomerWork(member) || !(await canAccessConversation(ctx, member, conversation))) return null;
    const order = await latestOrder(ctx, conversation._id);
    if (!order || order.items.length === 0 || (order.status !== "open" && order.status !== "sent")) return null;
    return {
      orderId: order._id,
      status: order.status,
      summaryText: order.summaryText,
      totalCents: order.totalCents,
      updatedAt: order.updatedAt,
      hasLead: Boolean(order.leadId),
    };
  },
});

/** Lista de pedidos da aba Pedidos, por situação e período. */
export const listOrders = query({
  args: {
    organizationId: v.id("organizations"),
    filter: filterValidator,
    from: v.number(),
    to: v.number(),
    /** Relógio do cliente (queries não leem a hora): separa "em montagem" de "abandonado". */
    now: v.number(),
    paginationOpts: paginationOptsValidator,
  },
  returns: paginationResultValidator(rowValidator),
  handler: async (ctx, args) => {
    const empty = { page: [], isDone: true, continueCursor: "" };
    const member = await memberWith(ctx, args.organizationId, "inbox", "view_all");
    if (!member || !(await ordersOn(ctx, args.organizationId))) return empty;
    if (!validPeriod(args.from, args.to) || !Number.isFinite(args.now)) return empty;
    const range = rangeFor(args.filter, { from: args.from, to: args.to }, args.now);
    if (!range) return empty;
    const result =
      range.kind === "created"
        ? await ctx.db
            .query("catalogOrders")
            .withIndex("by_organization", (q) =>
              q.eq("organizationId", args.organizationId).gte("_creationTime", range.gte).lt("_creationTime", range.lt),
            )
            .order("desc")
            .paginate(args.paginationOpts)
        : await ctx.db
            .query("catalogOrders")
            .withIndex("by_organization_and_status_and_updated", (q) =>
              q
                .eq("organizationId", args.organizationId)
                .eq("status", range.status)
                .gte("updatedAt", range.gte)
                .lt("updatedAt", range.lt),
            )
            .order("desc")
            .paginate(args.paginationOpts);
    // Restrito: a página sai menor (às vezes vazia), mas a paginação segue até o fim; nada fica de fora.
    const scope = await loadMemberScope(ctx, member);
    const orders = await visibleOrders(ctx, scope, result.page);
    const page = await Promise.all(orders.map((order) => toRow(ctx, order, args.now)));
    return { ...result, page };
  },
});

const pickedValidator = v.object({ byName: v.optional(v.string()), at: v.number() });

/** Detalhe para conferência e separação. `null` para quem não pode ver. */
export const getOrderDetail = query({
  args: { orderId: v.id("catalogOrders"), now: v.number() },
  returns: v.union(
    v.null(),
    v.object({
      orderId: v.id("catalogOrders"),
      code: v.string(),
      status: catalogOrderStatusValidator,
      displayStatus: displayStatusValidator,
      currency: v.string(),
      delivery: v.boolean(),
      summaryText: v.string(),
      totalCents: v.number(),
      createdAt: v.number(),
      updatedAt: v.number(),
      closedByName: v.optional(v.string()),
      conversationId: v.id("conversations"),
      leadId: v.optional(v.id("leads")),
      leadTitle: v.optional(v.string()),
      leadWon: v.boolean(),
      customer: v.optional(v.string()),
      items: v.array(
        v.object({
          key: v.string(),
          code: v.string(),
          name: v.string(),
          variant: v.optional(v.string()),
          quantity: v.number(),
          unitPriceCents: v.optional(v.number()),
          priceMode: v.optional(v.union(v.literal("from"), v.literal("on_quote"))),
          imageUrl: v.optional(v.string()),
          picked: v.optional(pickedValidator),
        }),
      ),
      pickedCount: v.number(),
      canFinish: v.boolean(),
      canPick: v.boolean(),
    }),
  ),
  handler: async (ctx, args) => {
    const order = await ctx.db.get(args.orderId);
    if (!order) return null;
    const member = await memberWith(ctx, order.organizationId, "inbox", "view_all");
    if (!member || !(await ordersOn(ctx, order.organizationId))) return null;
    if (!(await canSeeConversationId(ctx, await loadMemberScope(ctx, member), order.conversationId))) return null;
    const permissions = resolvePermissions(member.role as Role, (member as { permissions?: Permissions }).permissions);
    const canReply = hasPermission(permissions, "inbox", "reply");
    const org = await ctx.db.get(order.organizationId);
    const lead = await getLeadRef(ctx.db, order.leadId);
    const contact = lead?.contactId ? await ctx.db.get(lead.contactId) : null;
    const closedBy = order.closedBy ? await ctx.db.get(order.closedBy) : null;
    const picked = pickedKeys(order);
    const pickers = new Map<string, string | undefined>();
    for (const entry of order.picking ?? []) {
      if (!pickers.has(entry.by)) pickers.set(entry.by, (await ctx.db.get(entry.by))?.name);
    }
    // O pedido guarda a própria foto do nome e do preço (é o que o cliente combinou) e a mostra a quem vê a conversa. O
    // que vem do cadastro (foto, nome de pedido antigo sem ele) só para quem vê o item.
    const viewer = await loadCatalogViewer(ctx, member, { org });
    const items = await Promise.all(
      order.items.map(async (item) => {
        const key = orderItemKey(item);
        const product = await getVisibleItemByCode(ctx, viewer, item.code);
        const entry = picked.has(key) ? order.picking?.find((p) => p.key === key) : undefined;
        const byName = entry ? pickers.get(entry.by) : undefined;
        return {
          key,
          code: item.code,
          name: item.name ?? product?.name ?? "Produto que saiu do catálogo",
          ...(item.variant ? { variant: item.variant } : {}),
          quantity: item.quantity,
          ...(item.unitPriceCents !== undefined ? { unitPriceCents: item.unitPriceCents } : {}),
          ...(item.priceMode ? { priceMode: item.priceMode } : {}),
          ...(product?.imageUrls?.[0] ? { imageUrl: product.imageUrls[0] } : {}),
          ...(entry ? { picked: { ...(byName ? { byName } : {}), at: entry.at } } : {}),
        };
      }),
    );
    const status = displayStatus(order, args.now);
    const customer = contactName(contact);
    return {
      orderId: order._id,
      code: shortOrderCode(order._id),
      status: order.status,
      displayStatus: status,
      currency: org?.settings?.currency ?? "BRL",
      delivery: order.delivery,
      summaryText: order.summaryText,
      totalCents: order.totalCents,
      createdAt: order.createdAt,
      updatedAt: order.updatedAt,
      ...(closedBy?.name ? { closedByName: closedBy.name } : {}),
      conversationId: order.conversationId,
      ...(lead ? { leadId: lead._id, leadTitle: lead.title } : {}),
      leadWon: lead?.closedType === "won",
      ...(customer ? { customer } : {}),
      items,
      pickedCount: picked.size,
      canFinish: canReply && isFinishable(status),
      canPick: canReply && isPickable(status),
    };
  },
});

const topProductValidator = v.object({
  code: v.string(),
  name: v.string(),
  variant: v.optional(v.string()),
  quantity: v.number(),
  cents: v.number(),
});

/** Resumo de vendas do período (cartões da aba e do painel inicial). */
export const getSalesSummary = query({
  args: { organizationId: v.id("organizations"), from: v.number(), to: v.number(), now: v.number() },
  returns: v.union(
    v.null(),
    v.object({
      currency: v.string(),
      soldCents: v.number(),
      soldCount: v.number(),
      averageCents: v.number(),
      topProducts: v.array(topProductValidator),
      recommendationCents: v.number(),
      recommendationUnits: v.number(),
      pairingCents: v.number(),
      pairingUnits: v.number(),
      teamCents: v.number(),
      teamUnits: v.number(),
      created: v.number(),
      createdSold: v.number(),
      withTeam: v.number(),
      building: v.number(),
      abandoned: v.number(),
      discarded: v.number(),
      partial: v.boolean(),
    }),
  ),
  handler: async (ctx, args) => {
    const member = await memberWith(ctx, args.organizationId, "reports", "view");
    if (!member || !(await ordersOn(ctx, args.organizationId))) return null;
    // Os números são da org inteira: não vão ao membro restrito da Carteira por responsável
    // (mesma regra do resumo diário por e-mail).
    if (!(await loadMemberScope(ctx, member)).all) return null;
    if (!validPeriod(args.from, args.to) || !Number.isFinite(args.now)) return null;
    const sold = await ctx.db
      .query("catalogOrders")
      .withIndex("by_organization_and_status_and_updated", (q) =>
        q.eq("organizationId", args.organizationId).eq("status", "closed").gte("updatedAt", args.from).lt("updatedAt", args.to),
      )
      .take(SUMMARY_SCAN + 1);
    const created = await ctx.db
      .query("catalogOrders")
      .withIndex("by_organization", (q) =>
        q.eq("organizationId", args.organizationId).gte("_creationTime", args.from).lt("_creationTime", args.to),
      )
      .take(SUMMARY_SCAN + 1);
    const totals = summarizeSales(sold.slice(0, SUMMARY_SCAN));
    const counts = countByStatus(created.slice(0, SUMMARY_SCAN), args.now);
    const org = await ctx.db.get(args.organizationId);
    return {
      currency: org?.settings?.currency ?? "BRL",
      ...totals,
      created: counts.created,
      createdSold: counts.sold,
      withTeam: counts.with_team,
      building: counts.building,
      abandoned: counts.abandoned,
      discarded: counts.discarded,
      partial: sold.length > SUMMARY_SCAN || created.length > SUMMARY_SCAN,
    };
  },
});

/** Pedidos de um lead (ficha do lead), mais recentes primeiro. */
export const listForLead = query({
  args: { leadId: v.id("leads"), now: v.number() },
  returns: v.array(rowValidator),
  handler: async (ctx, args) => {
    const lead = await ctx.db.get(args.leadId);
    if (!lead) return [];
    const member = await memberWith(ctx, lead.organizationId, "inbox", "view_all");
    if (!member || !(await ordersOn(ctx, lead.organizationId))) return [];
    if (!(await canAccessLead(ctx, member, lead))) return [];
    const orders = await ctx.db
      .query("catalogOrders")
      .withIndex("by_lead", (q) => q.eq("leadId", args.leadId))
      .order("desc")
      .take(PER_LEAD);
    const own = orders.filter((o) => o.organizationId === lead.organizationId && o.items.length > 0);
    const visible = await visibleOrders(ctx, await loadMemberScope(ctx, member), own);
    return await Promise.all(visible.map((order) => toRow(ctx, order, args.now)));
  },
});

/** Pedidos de todos os leads de um contato (ficha do contato). */
export const listForContact = query({
  args: { contactId: v.id("contacts"), now: v.number() },
  returns: v.array(rowValidator),
  handler: async (ctx, args) => {
    const contact = await ctx.db.get(args.contactId);
    if (!contact) return [];
    const member = await memberWith(ctx, contact.organizationId, "inbox", "view_all");
    if (!member || !(await ordersOn(ctx, contact.organizationId))) return [];
    if (!(await canAccessContact(ctx, member, contact))) return [];
    const leads = await ctx.db
      .query("leads")
      .withIndex("by_contact", (q) => q.eq("contactId", args.contactId))
      .take(PER_LEAD);
    const orders: Doc<"catalogOrders">[] = [];
    for (const lead of leads) {
      if (lead.organizationId !== contact.organizationId) continue;
      const rows = await ctx.db
        .query("catalogOrders")
        .withIndex("by_lead", (q) => q.eq("leadId", lead._id))
        .order("desc")
        .take(PER_LEAD);
      orders.push(...rows.filter((o) => o.organizationId === contact.organizationId && o.items.length > 0));
    }
    const visible = await visibleOrders(ctx, await loadMemberScope(ctx, member), orders);
    visible.sort((a, b) => b.updatedAt - a.updatedAt);
    return await Promise.all(visible.slice(0, PER_LEAD).map((order) => toRow(ctx, order, args.now)));
  },
});

const WON_REASON = "Pedido concluído";

/** Itens do pedido com a origem "team" onde a equipe enviou o produto pela conversa (mesmo array se nada mudar). */
async function itemsWithTeamOrigin(ctx: MutationCtx, order: Doc<"catalogOrders">, now: number) {
  const codes = [...new Set(order.items.filter((item) => !item.origin).map((item) => item.code))];
  const sends: { code: string; sentAt: number }[] = [];
  for (const code of codes) {
    const latest = await ctx.db
      .query("catalogProductSends")
      .withIndex("by_conversation_and_code", (q) => q.eq("conversationId", order.conversationId).eq("code", code))
      .order("desc")
      .first();
    if (latest && now - latest.sentAt <= TEAM_SEND_WINDOW_MS) sends.push({ code, sentAt: latest.sentAt });
  }
  if (sends.length === 0) return order.items;
  return withTeamOrigin(order.items, sends, now);
}

/**
 * Concluído + "marcar ganho": leva o lead à etapa de ganho do funil dele, com o
 * total do pedido como valor final (`lead.value` é em reais). Nunca derruba a conclusão:
 * sem permissão sobre o lead, o pedido conclui e o lead fica (`sem_permissao_lead`).
 */
async function markLeadWon(
  ctx: MutationCtx,
  order: Doc<"catalogOrders">,
  member: Doc<"teamMembers">,
  now: number,
): Promise<{ leadWon: boolean; reason?: "no_lead" | "already_won" | "no_won_stage" | "sem_permissao_lead" }> {
  const lead = await getLeadRef(ctx.db, order.leadId);
  if (!lead || lead.organizationId !== order.organizationId) return { leadWon: false, reason: "no_lead" };
  // As mesmas checagens de `leads.moveLeadToStage` (assertLeadAccess + assertCanEditRecord), sem lançar.
  const canMove =
    (await canAccessLead(ctx, member, lead)) &&
    recordEditVerdict({ member, permissions: memberPermissions(member), category: "leads", isOwn: isLeadOfMember(lead, member._id) }).ok;
  if (!canMove) return { leadWon: false, reason: "sem_permissao_lead" };
  if (lead.closedType === "won") return { leadWon: false, reason: "already_won" };
  const stages = await ctx.db
    .query("stages")
    .withIndex("by_board_and_order", (q) => q.eq("boardId", lead.boardId))
    .take(100);
  const wonStage = stages.find((s) => s.isClosedWon && s.organizationId === lead.organizationId);
  if (!wonStage) return { leadWon: false, reason: "no_won_stage" };
  await moveLeadToStageCore(ctx, {
    lead,
    newStageId: wonStage._id,
    newStage: wonStage,
    actor: actorFromMember(member),
    closedReason: WON_REASON,
    finalValue: order.totalCents / 100,
    metadata: { via: "catalog_order", orderId: order._id },
    now,
  });
  return { leadWon: true };
}

export const finishOrder = mutation({
  args: {
    orderId: v.id("catalogOrders"),
    status: v.union(v.literal("closed"), v.literal("discarded")),
    /** Só com "closed": leva o lead para a etapa de ganho com o total do pedido. */
    markLeadWon: v.optional(v.boolean()),
  },
  returns: v.union(
    v.null(),
    v.object({
      leadWon: v.boolean(),
      reason: v.optional(
        v.union(v.literal("no_lead"), v.literal("already_won"), v.literal("no_won_stage"), v.literal("sem_permissao_lead")),
      ),
    }),
  ),
  handler: async (ctx, args) => {
    const order = await ctx.db.get(args.orderId);
    if (!order) throw new ConvexError("Pedido não encontrado");
    const member = await requirePermission(ctx, order.organizationId, "inbox", "reply");
    if (!(await canSeeConversationId(ctx, await loadMemberScope(ctx, member), order.conversationId))) {
      throw new ConvexError("Pedido não encontrado");
    }
    await assertOrdersOn(ctx, order.organizationId);
    if (order.status !== "open" && order.status !== "sent") return null;
    const now = Date.now();
    // Venda concluída: item sem origem da IA que a equipe enviou pelo chat conta como "envio da equipe".
    const items = args.status === "closed" ? await itemsWithTeamOrigin(ctx, order, now) : order.items;
    await ctx.db.patch(order._id, {
      status: args.status,
      closedBy: member._id,
      updatedAt: now,
      ...(items !== order.items ? { items } : {}),
    });
    const description = args.status === "closed" ? "Concluiu o pedido da conversa" : "Descartou o pedido da conversa";
    await ctx.db.insert("auditLogs", {
      organizationId: order.organizationId,
      entityType: "conversation",
      entityId: order.conversationId,
      action: "update",
      actorId: member._id,
      actorType: "human",
      changes: { before: { status: order.status }, after: { status: args.status, totalCents: order.totalCents } },
      description,
      severity: "low",
      createdAt: now,
    });
    if (order.leadId && (await ctx.db.get(order.leadId))) {
      await ctx.db.insert("activities", {
        organizationId: order.organizationId,
        leadId: order.leadId,
        type: "note",
        actorId: member._id,
        actorType: "human",
        content: `${description}\n${order.summaryText}`,
        createdAt: now,
      });
    }
    await scheduleWebhookEvent(ctx, {
      organizationId: order.organizationId,
      event: args.status === "closed" ? "order.completed" : "order.discarded",
      payload: {
        orderId: order._id,
        conversationId: order.conversationId,
        leadId: order.leadId ?? null,
        totalCents: order.totalCents,
        items: order.items.map((item) => ({
          code: item.code,
          ...(item.variant ? { variant: item.variant } : {}),
          quantity: item.quantity,
          ...(item.name ? { name: item.name } : {}),
          ...(item.unitPriceCents !== undefined ? { unitPriceCents: item.unitPriceCents } : {}),
          ...(item.priceMode ? { priceMode: item.priceMode } : {}),
        })),
      },
    });
    if (args.status === "closed" && args.markLeadWon) {
      return await markLeadWon(ctx, { ...order, status: "closed", updatedAt: now }, member, now);
    }
    return { leadWon: false };
  },
});

/** Marca ou desmarca um item como separado (pedido com a equipe ou vendido). */
export const setItemPicked = mutation({
  args: { orderId: v.id("catalogOrders"), key: v.string(), picked: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const order = await ctx.db.get(args.orderId);
    if (!order) throw new ConvexError("Pedido não encontrado");
    const member = await requirePermission(ctx, order.organizationId, "inbox", "reply");
    if (!(await canSeeConversationId(ctx, await loadMemberScope(ctx, member), order.conversationId))) {
      throw new ConvexError("Pedido não encontrado");
    }
    await assertOrdersOn(ctx, order.organizationId);
    const now = Date.now();
    if (!isPickable(displayStatus(order, now))) {
      throw new ConvexError("Só dá para separar pedido com a equipe ou vendido");
    }
    if (!order.items.some((item) => orderItemKey(item) === args.key)) throw new ConvexError("Item não está no pedido");
    const before = pickedKeys(order);
    const current = (order.picking ?? []).filter((p) => p.key !== args.key);
    const picking = args.picked ? [...current, { key: args.key, by: member._id, at: now }] : current;
    if (before.has(args.key) === args.picked) return null;
    await ctx.db.patch(order._id, { picking });
    const after = pickedKeys({ items: order.items, picking });
    const complete = after.size === order.items.length && before.size < order.items.length;
    if (!complete) return null;
    // Só a conclusão da separação vai ao histórico (marcar item por item não).
    const description = `Separação do pedido ${shortOrderCode(order._id)} concluída`;
    await ctx.db.insert("auditLogs", {
      organizationId: order.organizationId,
      entityType: "conversation",
      entityId: order.conversationId,
      action: "update",
      actorId: member._id,
      actorType: "human",
      changes: { after: { picked: after.size } },
      description,
      severity: "low",
      createdAt: now,
    });
    if (order.leadId && (await ctx.db.get(order.leadId))) {
      await ctx.db.insert("activities", {
        organizationId: order.organizationId,
        leadId: order.leadId,
        type: "note",
        actorId: member._id,
        actorType: "human",
        content: `${description} por ${member.name}`,
        createdAt: now,
      });
    }
    return null;
  },
});

