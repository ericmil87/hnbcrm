/**
 * Catálogo — disponibilidade e quantidade em um toque. Regras e permissão em `lib/catalogAvailabilityOps.ts`
 * (porta única de escrita). Com o módulo desligado a leitura devolve vazio e as escritas recusam.
 */
import { v } from "convex/values";
import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { mutation, query } from "./_generated/server";
import { assertCanSetAvailability, getVisibleItem, requireItemMember, requireItemReader } from "./lib/catalogAccess";
import { availabilityHistory, availabilityHistoryPage, setItemAvailabilityCore } from "./lib/catalogAvailabilityOps";
import { catalogAvailabilityValidator } from "./lib/catalogTypes";

const stateFields = {
  availability: catalogAvailabilityValidator,
  quantity: v.optional(v.number()),
  availabilityNote: v.optional(v.string()),
};

export const setItemAvailability = mutation({
  args: {
    itemId: v.id("catalogItems"),
    availability: v.optional(catalogAvailabilityValidator),
    quantity: v.optional(v.union(v.number(), v.null())),
    note: v.optional(v.string()),
    reopen: v.optional(v.boolean()),
  },
  returns: v.object({ ...stateFields, changed: v.boolean(), needsReopenConfirm: v.boolean() }),
  handler: async (ctx, { itemId, ...patch }) => {
    const viewer = await requireItemMember(ctx, itemId);
    const item = await ctx.db.get(itemId);
    assertCanSetAvailability(viewer, item);
    return await setItemAvailabilityCore(ctx, { item, by: viewer, patch, now: Date.now() });
  },
});

/** "Continua disponível": só renova `availabilityCheckedAt`. */
export const confirmItemAvailability = mutation({
  args: { itemId: v.id("catalogItems") },
  returns: v.object({ checkedAt: v.number() }),
  handler: async (ctx, args) => {
    const viewer = await requireItemMember(ctx, args.itemId);
    const item = await ctx.db.get(args.itemId);
    assertCanSetAvailability(viewer, item);
    const now = Date.now();
    await setItemAvailabilityCore(ctx, { item, by: viewer, patch: { confirm: true }, now });
    return { checkedAt: now };
  },
});

const historyValues = v.object({
  availability: v.optional(catalogAvailabilityValidator),
  quantity: v.optional(v.number()),
  note: v.optional(v.string()),
});

const historyEntry = v.object({
  kind: v.union(v.literal("change"), v.literal("confirm")),
  at: v.number(),
  actorType: v.union(v.literal("human"), v.literal("ai"), v.literal("system"), v.literal("api")),
  actorId: v.optional(v.id("teamMembers")),
  actorName: v.optional(v.string()),
  from: v.optional(historyValues),
  to: v.optional(historyValues),
});

/** As mais novas, até `limit` (1 a 50, padrão 20). Para continuar além disso, `listAvailabilityHistoryPage`. */
export const listAvailabilityHistory = query({
  args: { itemId: v.id("catalogItems"), limit: v.optional(v.number()) },
  returns: v.array(historyEntry),
  handler: async (ctx, args) => {
    const viewer = await requireItemReader(ctx, args.itemId);
    const item = viewer && (await getVisibleItem(ctx, viewer, args.itemId));
    return item ? await availabilityHistory(ctx, item, args.limit ?? 20) : [];
  },
});

/**
 * O histórico inteiro, por cursor (serve ao `usePaginatedQuery`). A página pode vir curta ou vazia com `isDone: false`:
 * siga o cursor. Item invisível = página vazia e encerrada.
 */
export const listAvailabilityHistoryPage = query({
  args: { itemId: v.id("catalogItems"), paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(historyEntry),
  handler: async (ctx, args) => {
    const viewer = await requireItemReader(ctx, args.itemId);
    const item = viewer && (await getVisibleItem(ctx, viewer, args.itemId));
    return item ? await availabilityHistoryPage(ctx, item, args.paginationOpts) : { page: [], isDone: true, continueCursor: "" };
  },
});
