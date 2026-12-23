/**
 * Preço com vigência: grava e lê as faixas de `catalogItems.scheduledPrices`. A regra (qual faixa vale,
 * validação) mora em `lib/catalogPrice.ts`; quem vê e quem edita, em `lib/catalogAccess.ts`.
 */
import { ConvexError, v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { assertCanEditItem, canEditItem, getVisibleItem, requireItemMember, requireItemReader } from "./lib/catalogAccess";
import { itemPricing, itemPricingFields } from "./lib/catalogItemView";
import { assertPriceInstant, validateScheduledPrices } from "./lib/catalogPrice";
import { catalogActor, emitItemChange } from "./lib/catalogSideEffects";
import { catalogScheduledPriceValidator } from "./lib/catalogTypes";

/**
 * Substitui a lista INTEIRA de faixas (vazia = sem preço agendado). Mexer em preço é EDITAR o item:
 * a permissão de disponibilidade não basta.
 */
export const setScheduledPrices = mutation({
  args: { itemId: v.id("catalogItems"), scheduledPrices: v.array(catalogScheduledPriceValidator) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const viewer = await requireItemMember(ctx, args.itemId);
    const item = await ctx.db.get(args.itemId);
    assertCanEditItem(viewer, item);

    const org = await ctx.db.get(item.organizationId);
    const ranges = validateScheduledPrices(item, args.scheduledPrices, { timeZone: org?.settings.timezone });
    const now = Date.now();
    const actor = catalogActor(viewer);
    await ctx.db.patch(item._id, { scheduledPrices: ranges.length > 0 ? ranges : undefined, updatedAt: now });
    await emitItemChange(ctx, { organizationId: item.organizationId, itemId: item._id, before: item, after: { ...item, scheduledPrices: ranges } });
    await ctx.db.insert("auditLogs", {
      organizationId: item.organizationId,
      entityType: "catalogItem",
      entityId: item._id,
      action: "update",
      actorId: actor.memberId,
      actorType: actor.actorType,
      changes: { before: { scheduledPrices: item.scheduledPrices ?? [] }, after: { scheduledPrices: ranges } },
      description: `Alterou o preço agendado de '${item.name}'`,
      severity: "low",
      createdAt: now,
    });
    return null;
  },
});

/** Preço base, faixas, o que vale em `now` e a próxima mudança. `now` vem do cliente. `null` = sem acesso. */
export const getItemPricing = query({
  args: { itemId: v.id("catalogItems"), now: v.number() },
  returns: v.union(v.null(), v.object({ ...itemPricingFields, canEdit: v.boolean() })),
  handler: async (ctx, args) => {
    const viewer = await requireItemReader(ctx, args.itemId);
    const item = viewer && (await getVisibleItem(ctx, viewer, args.itemId));
    if (!viewer || !item) return null;
    assertPriceInstant(args.now);
    return { ...itemPricing(item, args.now), canEdit: canEditItem(viewer, item) };
  },
});
