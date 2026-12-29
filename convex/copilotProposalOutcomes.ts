/**
 * O que a tela do Copiloto precisa saber das propostas (`pendingActions`) além da
 * lista das abertas: o estado real das que saíram dela e quantas esperam.
 */
import { v } from "convex/values";
import { query } from "./_generated/server";
import { requireAuth } from "./lib/auth";

/** A tela pergunta por poucos cartões de cada vez. */
const MAX_IDS = 20;
/** O selo mostra "9+". */
const MAX_COUNTED = 10;

/**
 * Estado das propostas de quem pede. Proposta de outra pessoa, de outra empresa
 * ou apagada não volta (sem dizer qual dos casos).
 */
export const outcomes = query({
  args: { organizationId: v.id("organizations"), ids: v.array(v.id("pendingActions")) },
  returns: v.array(
    v.object({
      _id: v.id("pendingActions"),
      status: v.union(v.literal("pending"), v.literal("executed"), v.literal("canceled"), v.literal("expired")),
      executedAt: v.optional(v.number()),
    })
  ),
  handler: async (ctx, args) => {
    const member = await requireAuth(ctx, args.organizationId);
    const docs = await Promise.all([...new Set(args.ids)].slice(0, MAX_IDS).map((id) => ctx.db.get(id)));
    return docs.flatMap((p) =>
      p && p.organizationId === args.organizationId && p.requestedBy === member._id
        ? [{ _id: p._id, status: p.status, ...(p.executedAt !== undefined ? { executedAt: p.executedAt } : {}) }]
        : []
    );
  },
});

/** Quantas propostas abertas quem pede tem, até `MAX_COUNTED`. */
export const openCount = query({
  args: { organizationId: v.id("organizations") },
  returns: v.number(),
  handler: async (ctx, args) => {
    const member = await requireAuth(ctx, args.organizationId);
    const open = await ctx.db
      .query("pendingActions")
      .withIndex("by_organization_and_status_and_requestedBy", (q) =>
        q.eq("organizationId", args.organizationId).eq("status", "pending").eq("requestedBy", member._id)
      )
      .take(MAX_COUNTED);
    return open.length;
  },
});
