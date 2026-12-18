/**
 * `POST /api/v1/approvals/request` (frente N, P1-9): o agente pede a um humano um ato que só pessoa faz.
 * Sem fluxo de decisão novo: avisa (porta `createNotification`, com link para a entidade no app) os humanos
 * que têm o nível do ato E veem a entidade (carteira), registra em auditoria e trava repetição (1 por
 * ator+tipo+entidade por hora e no máximo `APPROVAL_ACTOR_MAX_PER_WINDOW` por ator por hora).
 * O `note` (texto livre do agente, sem URLs) fica só no sino e na auditoria: push e Telegram mostram o título fixo
 * (`BELL_ONLY_BODY_TYPES`).
 */
import { ConvexError, v } from "convex/values";
import { internalMutation, type MutationCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { createNotification } from "./lib/notify";
import type { UiLocale } from "./lib/uiLocale";
import { notificationCopy } from "./lib/notificationCopy";
import { isMembershipRevoked } from "./lib/auth";
import { hasPermission, resolvePermissions, type Role } from "./lib/permissions";
import {
  canAccessContact,
  canAccessConversation,
  canAccessLead,
  canAccessTask,
} from "./lib/memberScopeDb";
import { isRestAgent } from "./lib/restAgentOwnership";
import {
  APPROVAL_ACTOR_MAX_PER_WINDOW,
  APPROVAL_MAX_RECIPIENTS,
  APPROVAL_NO_ENTITY_MAX,
  APPROVAL_NOTE_MAX_CHARS,
  APPROVAL_WINDOW_MS,
  APPROVER_LEVEL,
  ENTITY_TABLES,
  approvalPath,
  approvalThrottleKey,
  stripUrls,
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

type ResolvedEntity = ApprovalEntity & { name?: string; leadId?: Id<"leads">; contactId?: Id<"contacts"> };

/** Primeira tabela aceita pelo tipo que reconhece o id, na org do ator e na carteira dele; senão "não encontrado". */
async function resolveEntity(
  ctx: MutationCtx,
  actor: Doc<"teamMembers">,
  kind: ApprovalKind,
  rawId: string,
  canViewCampaigns: boolean
): Promise<ResolvedEntity> {
  const notFound = () => new Error("Entity not found");
  for (const table of ENTITY_TABLES[kind]) {
    switch (table) {
      case "campaigns": {
        const id = ctx.db.normalizeId("campaigns", rawId);
        if (!id) continue;
        // Quem não vê campanhas não confirma que a campanha existe (nem lê o nome dela no retorno).
        if (!canViewCampaigns) throw notFound();
        const doc = await ctx.db.get(id);
        if (!doc || doc.organizationId !== actor.organizationId) throw notFound();
        return { table, id, name: doc.name };
      }
      case "groupPosts": {
        const id = ctx.db.normalizeId("groupPosts", rawId);
        if (!id) continue;
        if (!canViewCampaigns) throw notFound();
        const doc = await ctx.db.get(id);
        if (!doc || doc.organizationId !== actor.organizationId) throw notFound();
        return { table, id, name: doc.name };
      }
      case "contacts": {
        const id = ctx.db.normalizeId("contacts", rawId);
        if (!id) continue;
        const doc = await ctx.db.get(id);
        if (!doc || doc.organizationId !== actor.organizationId || !(await canAccessContact(ctx, actor, doc))) throw notFound();
        return { table, id, contactId: id };
      }
      case "leads": {
        const id = ctx.db.normalizeId("leads", rawId);
        if (!id) continue;
        const doc = await ctx.db.get(id);
        if (!doc || doc.organizationId !== actor.organizationId || !(await canAccessLead(ctx, actor, doc))) throw notFound();
        return { table, id, leadId: id, ...(doc.contactId ? { contactId: doc.contactId } : {}) };
      }
      case "conversations": {
        const id = ctx.db.normalizeId("conversations", rawId);
        if (!id) continue;
        const doc = await ctx.db.get(id);
        if (!doc || doc.organizationId !== actor.organizationId || !(await canAccessConversation(ctx, actor, doc))) {
          throw notFound();
        }
        return { table, id, ...(doc.leadId ? { leadId: doc.leadId } : {}) };
      }
      case "tasks": {
        const id = ctx.db.normalizeId("tasks", rawId);
        if (!id) continue;
        const doc = await ctx.db.get(id);
        if (!doc || doc.organizationId !== actor.organizationId || !(await canAccessTask(ctx, actor, doc))) throw notFound();
        return { table, id, ...(doc.leadId ? { leadId: doc.leadId } : {}) };
      }
    }
  }
  throw notFound();
}

/** O membro vê a entidade (carteira)? Campanha e publicação: a porta `createNotification` confere o número. */
async function seesEntity(ctx: MutationCtx, member: Doc<"teamMembers">, entity: ResolvedEntity | null): Promise<boolean> {
  if (!entity) return true;
  switch (entity.table) {
    case "contacts": {
      const doc = await ctx.db.get(entity.id as Id<"contacts">);
      return !!doc && (await canAccessContact(ctx, member, doc));
    }
    case "leads": {
      const doc = await ctx.db.get(entity.id as Id<"leads">);
      return !!doc && (await canAccessLead(ctx, member, doc));
    }
    case "conversations": {
      const doc = await ctx.db.get(entity.id as Id<"conversations">);
      return !!doc && (await canAccessConversation(ctx, member, doc));
    }
    case "tasks": {
      const doc = await ctx.db.get(entity.id as Id<"tasks">);
      return !!doc && (await canAccessTask(ctx, member, doc));
    }
    default:
      return true;
  }
}

/** Membros lidos por pedido (org grande: o recorte vem antes do filtro de nível e carteira). */
const APPROVER_SCAN = 200;

/** Humanos ativos, com conta, com o nível do ato e que veem a entidade (o próprio ator fica de fora). */
async function approvers(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  kind: ApprovalKind,
  actorId: Id<"teamMembers">,
  entity: ResolvedEntity | null
): Promise<Doc<"teamMembers">[]> {
  const { category, level } = APPROVER_LEVEL[kind];
  const members = await ctx.db
    .query("teamMembers")
    .withIndex("by_organization_and_type", (q) => q.eq("organizationId", organizationId).eq("type", "human"))
    .take(APPROVER_SCAN);
  const out: Doc<"teamMembers">[] = [];
  for (const m of members) {
    if (out.length >= APPROVAL_MAX_RECIPIENTS) break;
    if (
      m._id === actorId ||
      isMembershipRevoked(m) ||
      !m.userId ||
      !hasPermission(resolvePermissions(m.role as Role, m.permissions ?? undefined), category, level)
    ) {
      continue;
    }
    if (await seesEntity(ctx, m, entity)) out.push(m);
  }
  return out;
}

export const internalRequestApproval = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    actorMemberId: v.id("teamMembers"),
    kind: kindValidator,
    entityId: v.optional(v.string()),
    note: v.string(),
    // Chave usada (frente K): auditoria e agente × pessoa.
    apiKeyId: v.optional(v.id("apiKeys")),
    apiKeyActsAs: v.optional(v.union(v.literal("agent"), v.literal("person"))),
    // `campaigns: view` nas permissões EFETIVAS da chave: sem ela, campanha e publicação em grupo = 404.
    canViewCampaigns: v.optional(v.boolean()),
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
    // URLs fora: o pedido de agente não vira link clicável no sino de quem decide (o link certo é `data.path`).
    const note = stripUrls(args.note).trim();
    if (!note) throw new Error("Invalid value for note: required (explain what the human should decide)");
    if (note.length > APPROVAL_NOTE_MAX_CHARS) {
      throw new Error(`Invalid value for note: at most ${APPROVAL_NOTE_MAX_CHARS} characters`);
    }
    const rawEntityId = args.entityId?.trim() || null;
    if (!rawEntityId && args.kind !== "custom") {
      throw new Error(`Invalid value for entityId: required for kind ${args.kind}`);
    }
    const entity = rawEntityId
      ? await resolveEntity(ctx, actor, args.kind, rawEntityId, args.canViewCampaigns !== false)
      : null;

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
    // Teto global do ator (todas as entidades): nenhum agente vira fonte de spam no sino da equipe.
    const actorRecent = await ctx.db
      .query("auditLogs")
      .withIndex("by_organization_and_actor_and_created", (q) =>
        q.eq("organizationId", args.organizationId).eq("actorId", actor._id).gt("createdAt", now - APPROVAL_WINDOW_MS)
      )
      .order("desc")
      .take(THROTTLE_SCAN);
    const actorRequests = actorRecent.filter((r) => r.entityType === "approval_request");
    if (actorRequests.length >= APPROVAL_ACTOR_MAX_PER_WINDOW) {
      const oldest = actorRequests[actorRequests.length - 1];
      throw new ConvexError({
        code: APPROVAL_THROTTLED_CODE,
        message: `At most ${APPROVAL_ACTOR_MAX_PER_WINDOW} approval requests per hour from the same member; wait for the humans`,
        retryAfterSeconds: Math.max(1, Math.ceil((oldest.createdAt + APPROVAL_WINDOW_MS - now) / 1000)),
      });
    }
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
    const recipients = await approvers(ctx, args.organizationId, args.kind, actor._id, entity);
    const copyFor = (locale: UiLocale) =>
      notificationCopy(
        { type: "approval_requested", kind: args.kind, actorName: actor.name, entityName: entity?.name, note },
        { locale },
      );
    let notified = 0;
    for (const member of recipients) {
      const id = await createNotification(ctx, {
        organizationId: args.organizationId,
        memberId: member._id,
        type: "approval_requested",
        copyFor,
        actorId: actor._id,
        campaignId: entity?.table === "campaigns" ? (entity.id as Id<"campaigns">) : undefined,
        groupPostId: entity?.table === "groupPosts" ? (entity.id as Id<"groupPosts">) : undefined,
        conversationId: entity?.table === "conversations" ? (entity.id as Id<"conversations">) : undefined,
        taskId: entity?.table === "tasks" ? (entity.id as Id<"tasks">) : undefined,
        data: {
          path,
          kind: args.kind,
          entityType: entity?.table,
          entityId: entity?.id,
          // Ponteiros que a carteira do sino confere (`notificationVisibility`) e o clique usa.
          ...(entity?.leadId ? { leadId: entity.leadId } : {}),
          ...(entity?.contactId ? { contactId: entity.contactId } : {}),
          ...(entity?.table === "conversations" ? { conversationId: entity.id } : {}),
          ...(entity?.table === "tasks" ? { taskId: entity.id } : {}),
        },
      });
      if (id) notified++;
    }

    await ctx.db.insert("auditLogs", {
      organizationId: args.organizationId,
      entityType: "approval_request",
      entityId: throttleKey,
      action: "create",
      actorId: actor._id,
      actorType: isRestAgent(actor, args.apiKeyActsAs) ? "ai" : "api",
      metadata: {
        via: "api",
        ...(args.apiKeyId ? { apiKeyId: args.apiKeyId } : {}),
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
