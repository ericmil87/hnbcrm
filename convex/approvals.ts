/**
 * `POST /api/v1/approvals/request` (frente N, P1-9): o agente pede a um humano um ato que só pessoa faz.
 * Sem fluxo de decisão novo: avisa (porta `createNotification`, com link para a entidade no app) os humanos
 * que têm o nível do ato, registra em auditoria e trava repetição (1 por ator+tipo+entidade por hora).
 */
import { ConvexError, v } from "convex/values";
import { internalMutation, type MutationCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { createNotification } from "./lib/notify";
import { notificationCopy } from "./lib/notificationCopy";
import { isMembershipRevoked } from "./lib/auth";
import { hasPermission, resolvePermissions, type Role } from "./lib/permissions";
import {
  canAccessContact,
  canAccessConversation,
  canAccessLead,
  canAccessTask,
} from "./lib/memberScopeDb";
import {
  APPROVAL_MAX_RECIPIENTS,
  APPROVAL_NO_ENTITY_MAX,
  APPROVAL_NOTE_MAX_CHARS,
  APPROVAL_WINDOW_MS,
  APPROVER_LEVEL,
  ENTITY_TABLES,
  approvalPath,
  approvalThrottleKey,
  type ApprovalEntity,
  type ApprovalKind,
} from "./lib/approvalRequests";

export const APPROVAL_THROTTLED_CODE = "approval_throttled";
const THROTTLE_SCAN = 50;

const kindValidator = v.union(
  v.literal("campaign_launch"),
  v.literal("group_post_activate"),
  v.literal("opt_out_remove"),
  v.literal("custom")
);

type ResolvedEntity = ApprovalEntity & { name?: string };

/** Primeira tabela aceita pelo tipo que reconhece o id, na org do ator e na carteira dele; senão "não encontrado". */
async function resolveEntity(
  ctx: MutationCtx,
  actor: Doc<"teamMembers">,
  kind: ApprovalKind,
  rawId: string
): Promise<ResolvedEntity> {
  const notFound = () => new Error("Entity not found");
  for (const table of ENTITY_TABLES[kind]) {
    switch (table) {
      case "campaigns": {
        const id = ctx.db.normalizeId("campaigns", rawId);
        if (!id) continue;
        const doc = await ctx.db.get(id);
        if (!doc || doc.organizationId !== actor.organizationId) throw notFound();
        return { table, id, name: doc.name };
      }
      case "groupPosts": {
        const id = ctx.db.normalizeId("groupPosts", rawId);
        if (!id) continue;
        const doc = await ctx.db.get(id);
        if (!doc || doc.organizationId !== actor.organizationId) throw notFound();
        return { table, id, name: doc.name };
      }
      case "contacts": {
        const id = ctx.db.normalizeId("contacts", rawId);
        if (!id) continue;
        const doc = await ctx.db.get(id);
        if (!doc || doc.organizationId !== actor.organizationId || !(await canAccessContact(ctx, actor, doc))) throw notFound();
        return { table, id };
      }
      case "leads": {
        const id = ctx.db.normalizeId("leads", rawId);
        if (!id) continue;
        const doc = await ctx.db.get(id);
        if (!doc || doc.organizationId !== actor.organizationId || !(await canAccessLead(ctx, actor, doc))) throw notFound();
        return { table, id };
      }
      case "conversations": {
        const id = ctx.db.normalizeId("conversations", rawId);
        if (!id) continue;
        const doc = await ctx.db.get(id);
        if (!doc || doc.organizationId !== actor.organizationId || !(await canAccessConversation(ctx, actor, doc))) {
          throw notFound();
        }
        return { table, id };
      }
      case "tasks": {
        const id = ctx.db.normalizeId("tasks", rawId);
        if (!id) continue;
        const doc = await ctx.db.get(id);
        if (!doc || doc.organizationId !== actor.organizationId || !(await canAccessTask(ctx, actor, doc))) throw notFound();
        return { table, id };
      }
    }
  }
  throw notFound();
}

/** Humanos ativos, com conta, com o nível do ato (o próprio ator fica de fora). */
async function approvers(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  kind: ApprovalKind,
  actorId: Id<"teamMembers">
): Promise<Doc<"teamMembers">[]> {
  const { category, level } = APPROVER_LEVEL[kind];
  const members = await ctx.db
    .query("teamMembers")
    .withIndex("by_organization_and_type", (q) => q.eq("organizationId", organizationId).eq("type", "human"))
    .collect();
  return members
    .filter(
      (m) =>
        m._id !== actorId &&
        !isMembershipRevoked(m) &&
        !!m.userId &&
        hasPermission(resolvePermissions(m.role as Role, m.permissions ?? undefined), category, level)
    )
    .slice(0, APPROVAL_MAX_RECIPIENTS);
}

export const internalRequestApproval = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    actorMemberId: v.id("teamMembers"),
    kind: kindValidator,
    entityId: v.optional(v.string()),
    note: v.string(),
  },
  returns: v.object({
    success: v.boolean(),
    kind: kindValidator,
    entityType: v.union(v.string(), v.null()),
    entityId: v.union(v.string(), v.null()),
    path: v.string(),
    notified: v.number(),
    warning: v.optional(v.string()),
  }),
  handler: async (ctx, args) => {
    const actor = await ctx.db.get(args.actorMemberId);
    if (!actor || actor.organizationId !== args.organizationId) throw new Error("Team member not found");
    const note = args.note.trim();
    if (!note) throw new Error("Invalid value for note: required (explain what the human should decide)");
    if (note.length > APPROVAL_NOTE_MAX_CHARS) {
      throw new Error(`Invalid value for note: at most ${APPROVAL_NOTE_MAX_CHARS} characters`);
    }
    const rawEntityId = args.entityId?.trim() || null;
    if (!rawEntityId && args.kind !== "custom") {
      throw new Error(`Invalid value for entityId: required for kind ${args.kind}`);
    }
    const entity = rawEntityId ? await resolveEntity(ctx, actor, args.kind, rawEntityId) : null;

    // Anti-spam: pedidos anteriores do MESMO ator para a mesma chave dentro da janela.
    const now = Date.now();
    const throttleKey = approvalThrottleKey(args.organizationId, args.kind, entity?.id ?? null);
    const recent = await ctx.db
      .query("auditLogs")
      .withIndex("by_entity", (q) => q.eq("entityType", "approval_request").eq("entityId", throttleKey))
      .order("desc")
      .take(THROTTLE_SCAN);
    const mine = recent.filter(
      (r) => r.organizationId === args.organizationId && r.actorId === actor._id && r.createdAt > now - APPROVAL_WINDOW_MS
    );
    const max = entity ? 1 : APPROVAL_NO_ENTITY_MAX;
    if (mine.length >= max) {
      const oldest = mine[mine.length - 1];
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest.createdAt + APPROVAL_WINDOW_MS - now) / 1000));
      throw new ConvexError({
        code: APPROVAL_THROTTLED_CODE,
        message: entity
          ? "An approval for this entity was already requested in the last hour; wait for the human"
          : `At most ${APPROVAL_NO_ENTITY_MAX} approval requests without an entity per hour`,
        retryAfterSeconds,
      });
    }

    const path = approvalPath(args.kind, entity);
    const recipients = await approvers(ctx, args.organizationId, args.kind, actor._id);
    const copy = notificationCopy({
      type: "approval_requested",
      kind: args.kind,
      actorName: actor.name,
      entityName: entity?.name,
      note,
    });
    let notified = 0;
    for (const member of recipients) {
      const id = await createNotification(ctx, {
        organizationId: args.organizationId,
        memberId: member._id,
        type: "approval_requested",
        ...copy,
        actorId: actor._id,
        campaignId: entity?.table === "campaigns" ? (entity.id as Id<"campaigns">) : undefined,
        groupPostId: entity?.table === "groupPosts" ? (entity.id as Id<"groupPosts">) : undefined,
        conversationId: entity?.table === "conversations" ? (entity.id as Id<"conversations">) : undefined,
        taskId: entity?.table === "tasks" ? (entity.id as Id<"tasks">) : undefined,
        data: { path, kind: args.kind, entityType: entity?.table, entityId: entity?.id },
      });
      if (id) notified++;
    }

    await ctx.db.insert("auditLogs", {
      organizationId: args.organizationId,
      entityType: "approval_request",
      entityId: throttleKey,
      action: "create",
      actorId: actor._id,
      actorType: actor.type === "ai" ? "ai" : "api",
      metadata: {
        via: "api",
        kind: args.kind,
        entityType: entity?.table ?? null,
        entityId: entity?.id ?? null,
        note,
        notified,
      },
      description: `Pedido de aprovação (${args.kind}) enviado a ${notified} pessoa(s)`,
      severity: "medium",
      createdAt: now,
    });

    return {
      success: true,
      kind: args.kind,
      entityType: entity?.table ?? null,
      entityId: entity?.id ?? null,
      path,
      notified,
      ...(notified === 0
        ? {
            warning: `No human member with ${APPROVER_LEVEL[args.kind].category}:${APPROVER_LEVEL[args.kind].level} could be notified; the request was only recorded in the audit log`,
          }
        : {}),
    };
  },
});
