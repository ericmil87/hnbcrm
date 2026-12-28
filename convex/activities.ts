import { v } from "convex/values";
import { query, mutation, internalQuery, internalMutation } from "./_generated/server";
import { getAuthUserId } from "@convex-dev/auth/server";
import { Id } from "./_generated/dataModel";
import { batchGet } from "./lib/batchGet";
import { parseCursor, buildCursorFromCreationTime, paginateResults } from "./lib/cursor";
import { getActiveMembership } from "./lib/auth";
import { assertLeadAccess, canAccessLead, canSeeLeadDoc, loadMemberScope } from "./lib/memberScopeDb";
import { restActorScope } from "./lib/memberScopeRest";
import { assertCanEditRecord, isLeadOfMember } from "./lib/recordAccess";
import { permissionsValidator } from "./schema";
import { seesNoCustomerWork, type Permissions } from "./lib/permissions";

// Get activities for a lead
export const getActivities = query({
  args: {
    leadId: v.id("leads"),
    limit: v.optional(v.number()),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");

    const lead = await ctx.db.get(args.leadId);
    if (!lead) return [];

    const userMember = await getActiveMembership(ctx, lead.organizationId, userId);

    if (!userMember) throw new Error("Not authorized");
    if (seesNoCustomerWork(userMember)) return [];
    // Carteira por responsável: fora da carteira = o mesmo `[]` do lead inexistente.
    if (!(await canAccessLead(ctx, userMember, lead))) return [];

    const activities = await ctx.db
      .query("activities")
      .withIndex("by_lead_and_created", (q) => q.eq("leadId", args.leadId))
      .order("desc")
      .take(args.limit || 50);

    // Batch fetch actor names
    const actorMap = await batchGet(ctx.db, activities.map(a => a.actorId));
    const activitiesWithActors = activities.map(activity => {
      const actor = activity.actorId ? actorMap.get(activity.actorId) ?? null : null;
      return {
        ...activity,
        actorName: actor?.name || (activity.actorType === "system" ? "System" : "Unknown"),
      };
    });

    return activitiesWithActors;
  },
});

// Create activity (authenticated user)
export const createActivity = mutation({
  args: {
    leadId: v.id("leads"),
    type: v.union(
      v.literal("note"), v.literal("call"), v.literal("email_sent"),
      v.literal("stage_change"), v.literal("assignment"),
      v.literal("handoff"), v.literal("qualification_update"),
      v.literal("created"), v.literal("message_sent")
    ),
    content: v.optional(v.string()),
    metadata: v.optional(v.record(v.string(), v.any())),
  },
  returns: v.id("activities"),
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");

    const lead = await ctx.db.get(args.leadId);
    if (!lead) throw new Error("Lead not found");

    const userMember = await getActiveMembership(ctx, lead.organizationId, userId);

    if (!userMember) throw new Error("Not authorized");
    await assertLeadAccess(ctx, userMember, lead);
    // P0-3: registrar na linha do tempo é escrita no lead (`leads: edit_own`; de outro = `edit_all`).
    assertCanEditRecord({ member: userMember, category: "leads", isOwn: isLeadOfMember(lead, userMember._id) });

    return await ctx.db.insert("activities", {
      organizationId: lead.organizationId,
      leadId: args.leadId,
      type: args.type,
      actorId: userMember._id,
      actorType: userMember.type === "ai" ? "ai" : "human",
      content: args.content,
      metadata: args.metadata,
      createdAt: Date.now(),
    });
  },
});

// Internal helper for logging activities from other mutations
export const addActivity = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    leadId: v.id("leads"),
    type: v.union(
      v.literal("note"), v.literal("call"), v.literal("email_sent"),
      v.literal("stage_change"), v.literal("assignment"),
      v.literal("handoff"), v.literal("qualification_update"),
      v.literal("created"), v.literal("message_sent")
    ),
    actorId: v.optional(v.id("teamMembers")),
    actorType: v.union(v.literal("human"), v.literal("ai"), v.literal("system")),
    content: v.optional(v.string()),
    metadata: v.optional(v.record(v.string(), v.any())),
  },
  returns: v.id("activities"),
  handler: async (ctx, args) => {
    return await ctx.db.insert("activities", {
      organizationId: args.organizationId,
      leadId: args.leadId,
      type: args.type,
      actorId: args.actorId,
      actorType: args.actorType,
      content: args.content,
      metadata: args.metadata,
      createdAt: Date.now(),
    });
  },
});

// Internal query for HTTP API
export const internalGetActivities = internalQuery({
  args: {
    leadId: v.id("leads"),
    limit: v.optional(v.number()),
    cursor: v.optional(v.string()),
    // Carteira por responsável: org e membro da API key (juntos). Lead de outra org ou fora da
    // carteira = a mesma página vazia de um lead inexistente. Ausentes (sistema) = sem escopo.
    organizationId: v.optional(v.id("organizations")),
    actorMemberId: v.optional(v.id("teamMembers")),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const limit = Math.min(args.limit || 50, 200);
    const cursor = parseCursor(args.cursor);

    if (args.organizationId !== undefined) {
      const lead = await ctx.db.get(args.leadId);
      const scope = await restActorScope(ctx, args.organizationId, args.actorMemberId);
      if (!lead || lead.organizationId !== args.organizationId || !(await canSeeLeadDoc(ctx, scope, lead))) {
        return { activities: [], nextCursor: null, hasMore: false };
      }
    } else if (args.actorMemberId !== undefined) {
      const actor = await ctx.db.get(args.actorMemberId);
      const lead = await ctx.db.get(args.leadId);
      if (!actor || !lead || lead.organizationId !== actor.organizationId) {
        return { activities: [], nextCursor: null, hasMore: false };
      }
      const scope = await restActorScope(ctx, lead.organizationId, args.actorMemberId);
      if (!(await canSeeLeadDoc(ctx, scope, lead))) return { activities: [], nextCursor: null, hasMore: false };
    }
    const overRead = limit + 1 + (cursor ? limit * 3 : 0);

    const rawActivities = await ctx.db
      .query("activities")
      .withIndex("by_lead_and_created", (q) => q.eq("leadId", args.leadId))
      .order("desc")
      .take(overRead);

    let filtered = rawActivities;
    if (cursor) {
      filtered = rawActivities.filter(
        (a) =>
          a._creationTime < cursor.ts ||
          (a._creationTime === cursor.ts && a._id < cursor.id)
      );
    }

    const { items: activities, nextCursor, hasMore } = paginateResults(
      filtered, limit, buildCursorFromCreationTime
    );

    const actorMap = await batchGet(ctx.db, activities.map(a => a.actorId));
    const activitiesWithActors = activities.map(activity => {
      const actor = activity.actorId ? actorMap.get(activity.actorId) ?? null : null;
      return {
        ...activity,
        actorName: actor?.name || (activity.actorType === "system" ? "System" : "Unknown"),
      };
    });

    return { activities: activitiesWithActors, nextCursor, hasMore };
  },
});

// Internal mutation for HTTP API — derives org from lead, type from team member
export const internalCreateActivity = internalMutation({
  args: {
    leadId: v.id("leads"),
    type: v.union(
      v.literal("note"), v.literal("call"), v.literal("email_sent")
    ),
    content: v.optional(v.string()),
    metadata: v.optional(v.record(v.string(), v.any())),
    teamMemberId: v.id("teamMembers"),
    /** REST: permissões EFETIVAS da chave. Ausente = as do membro. */
    actorPermissions: v.optional(permissionsValidator),
  },
  returns: v.id("activities"),
  handler: async (ctx, args) => {
    const lead = await ctx.db.get(args.leadId);
    if (!lead) throw new Error("Lead not found");

    const teamMember = await ctx.db.get(args.teamMemberId);
    if (!teamMember) throw new Error("Team member not found");
    // Lead de OUTRA org = "não encontrado" também para quem vê tudo (admin): antes só a regra do restrito barrava.
    if (lead.organizationId !== teamMember.organizationId) throw new Error("Lead not found");

    // Carteira por responsável: lead fora dela = o mesmo "Lead not found" do inexistente. Lead de
    // OUTRA org também (a regra do restrito nega qualquer lead que não é dele).
    const scope = await loadMemberScope(ctx, teamMember);
    if (!(await canSeeLeadDoc(ctx, scope, lead))) throw new Error("Lead not found");
    assertCanEditRecord({ member: teamMember, permissions: args.actorPermissions as Permissions | undefined, category: "leads", isOwn: isLeadOfMember(lead, teamMember._id) });

    return await ctx.db.insert("activities", {
      organizationId: lead.organizationId,
      leadId: args.leadId,
      type: args.type,
      actorId: args.teamMemberId,
      actorType: teamMember.type === "ai" ? "ai" : "human",
      content: args.content,
      metadata: args.metadata,
      createdAt: Date.now(),
    });
  },
});
