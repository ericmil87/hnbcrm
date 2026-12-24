/**
 * Reserva/resultado das criações da REST com `Idempotency-Key` (`convex/router.ts`, `withCreateIdempotency`).
 * Regras em `lib/restIdempotency.ts`; a tabela é `restIdempotencyKeys` (24 h, por org + escopo + ator + chave).
 */
import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import {
  claimRestIdempotency,
  completeRestIdempotency,
  releaseRestIdempotency,
} from "./lib/restIdempotency";

const createScope = v.union(
  v.literal("lead_create"),
  v.literal("inbound_lead"),
  v.literal("contact_create"),
  v.literal("task_create"),
  v.literal("campaign_create"),
  v.literal("activity_create"),
  v.literal("calendar_event_create"),
  v.literal("catalog_item_create"),
  v.literal("catalog_items_upsert")
);

const refArgs = {
  organizationId: v.id("organizations"),
  actorMemberId: v.id("teamMembers"),
  scope: createScope,
  key: v.string(),
  fingerprint: v.string(),
};

export const internalClaim = internalMutation({
  args: refArgs,
  returns: v.union(
    v.object({ kind: v.literal("new") }),
    v.object({ kind: v.literal("replay"), status: v.number(), body: v.string() }),
    v.object({ kind: v.literal("in_progress") }),
    v.object({ kind: v.literal("reused") })
  ),
  handler: async (ctx, args) => {
    const actor = await ctx.db.get(args.actorMemberId);
    if (!actor || actor.organizationId !== args.organizationId) throw new Error("Team member not found");
    return await claimRestIdempotency(ctx, { ...args, now: Date.now() });
  },
});

export const internalComplete = internalMutation({
  args: { ...refArgs, status: v.number(), body: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await completeRestIdempotency(ctx, { ...args, now: Date.now() });
    return null;
  },
});

export const internalRelease = internalMutation({
  args: refArgs,
  returns: v.null(),
  handler: async (ctx, args) => {
    await releaseRestIdempotency(ctx, { ...args, now: Date.now() });
    return null;
  },
});
