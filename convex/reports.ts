/**
 * Relatórios: superfície pública. `getAccess` diz às telas o que mostrar; a regra mora em `lib/reportsAccess.ts`.
 */
import { v } from "convex/values";
import { query } from "./_generated/server";
import { requireAuth } from "./lib/auth";
import { resolveReportsAccess } from "./lib/reportsAccess";

export const getAccess = query({
  args: { organizationId: v.id("organizations") },
  returns: v.object({
    enabled: v.boolean(),
    access: v.union(v.literal("team"), v.literal("self"), v.literal("none")),
    canSeeTeam: v.boolean(),
    reports: v.union(v.literal("on"), v.literal("can_enable"), v.literal("needs_plan"), v.literal("hidden")),
    upgradeTo: v.optional(v.string()),
    memberId: v.id("teamMembers"),
  }),
  handler: async (ctx, args) => {
    const member = await requireAuth(ctx, args.organizationId);
    return await resolveReportsAccess(ctx, { organizationId: args.organizationId, actorMemberId: member._id, member });
  },
});
