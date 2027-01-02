/**
 * Operações de inbox pela REST/MCP (frente N, P1-5/P1-6): rotas finas sobre os MESMOS núcleos do app.
 *
 *  - marcar como lida  → `markConversationReadCore` (app: `markConversationRead`)
 *  - arquivar          → `setConversationArchivedCore` (app: `setConversationArchived`)
 *  - pausar a IA       → `setAiPausedCore` (app: `setAiPaused`)
 *  - assumir           → humano: `assumeConversationCore` (pausa a IA + lead para ele, como o botão do app);
 *                        agente de IA: `assignConversationCore` (responsável da conversa = ele; NÃO pausa o
 *                        Atendente nem toma o lead, porque o lead atribuído a outro membro desliga a IA nativa)
 *  - estado da IA      → `conversationAiMode` + `conversationAiStateCore` (app: cabeçalho/chip da conversa)
 *  - fila              → `internalListConversationQueue` (ordem por última mensagem, filtros por índice)
 *
 * O ator é o membro da API key (`actorMemberId`); a carteira passa pela porta `lib/memberScopeDb.ts`. O nível da
 * CHAVE é conferido na rota (`ROUTE_PERMISSIONS`); aqui só membro, org e carteira. As escritas registram auditoria
 * (`metadata.via: "api"`), que o app não grava nestes atos, para o humano ver o que o agente fez.
 */
import { ConvexError, v } from "convex/values";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import {
  assumeConversationCore,
  inboxRowExtras,
  markConversationReadCore,
  setAiPausedCore,
  setConversationArchivedCore,
} from "./conversations";
import { assignConversationCore } from "./conversationRouting";
import { conversationAiStateCore } from "./attendant";
import {
  assertConversationAccess,
  canAccessConversation,
  listScopedConversationsPage,
  loadMemberScope,
} from "./lib/memberScopeDb";
import { conversationAiMode, isAiPaused, isHumanReplyHeld } from "./lib/conversationAiMode";
import { getLeadRef } from "./lib/leadRef";
import { batchGet } from "./lib/batchGet";
import { apiMemberCards } from "./lib/memberView";
import { getModules } from "./lib/orgModules";
import { assertAssignableMember } from "./lib/auth";
import { buildQueueCursor, isAfterQueueCursor, parseQueueCursor } from "./lib/conversationRestView";
import { assertAgentMayAssume, assertAgentMayChangeAiPause, assertAgentMayResumeAi, isRestAgent } from "./lib/restAgentOwnership";
import { assertAgentMayArchive, assertAgentMayReopen } from "./lib/restSendGuard";

const CONVERSATION_NOT_FOUND_REST = "Conversation not found";

const actorArgs = {
  organizationId: v.id("organizations"),
  actorMemberId: v.id("teamMembers"),
  conversationId: v.id("conversations"),
  // Chave usada (frente K): `apiKeyActsAs` decide agente × pessoa; `apiKeyId` vai à auditoria.
  apiKeyId: v.optional(v.id("apiKeys")),
  apiKeyActsAs: v.optional(v.union(v.literal("agent"), v.literal("person"))),
};

async function loadActor(
  ctx: { db: QueryCtx["db"] },
  organizationId: Id<"organizations">,
  actorMemberId: Id<"teamMembers">
): Promise<Doc<"teamMembers">> {
  const actor = await ctx.db.get(actorMemberId);
  if (!actor || actor.organizationId !== organizationId) throw new Error("Team member not found");
  return actor;
}

/** Ator + conversa da org dele, com a carteira (fora dela = o mesmo "não encontrada" de outra org). */
async function loadForWrite(
  ctx: MutationCtx,
  args: { organizationId: Id<"organizations">; actorMemberId: Id<"teamMembers">; conversationId: Id<"conversations"> }
): Promise<{ actor: Doc<"teamMembers">; conversation: Doc<"conversations"> }> {
  const actor = await loadActor(ctx, args.organizationId, args.actorMemberId);
  const conversation = await ctx.db.get(args.conversationId);
  if (!conversation || conversation.organizationId !== args.organizationId) throw new Error(CONVERSATION_NOT_FOUND_REST);
  await assertConversationAccess(ctx, actor, conversation);
  return { actor, conversation };
}

async function auditApiAct(
  ctx: MutationCtx,
  params: {
    actor: Doc<"teamMembers">;
    conversation: Doc<"conversations">;
    action: "update" | "assign";
    before: Record<string, unknown>;
    after: Record<string, unknown>;
    description: string;
    severity?: "low" | "medium";
    agent: boolean;
    apiKeyId?: Id<"apiKeys">;
  }
): Promise<void> {
  await ctx.db.insert("auditLogs", {
    organizationId: params.conversation.organizationId,
    entityType: "conversation",
    entityId: params.conversation._id,
    action: params.action,
    actorId: params.actor._id,
    actorType: params.agent ? "ai" : "human",
    changes: { before: params.before, after: params.after },
    metadata: {
      via: "api",
      ...(params.apiKeyId ? { apiKeyId: params.apiKeyId } : {}),
      ...(params.conversation.leadId ? { leadId: params.conversation.leadId } : {}),
    },
    description: params.description,
    severity: params.severity ?? "low",
    createdAt: Date.now(),
  });
}

export const internalRestMarkRead = internalMutation({
  args: actorArgs,
  returns: v.object({ success: v.literal(true), cleared: v.boolean() }),
  handler: async (ctx, args) => {
    const { actor, conversation } = await loadForWrite(ctx, args);
    const cleared = await markConversationReadCore(ctx, conversation, actor);
    return { success: true as const, cleared };
  },
});

export const internalRestSetArchived = internalMutation({
  args: { ...actorArgs, archived: v.boolean() },
  returns: v.object({ success: v.literal(true), archived: v.boolean(), changed: v.boolean() }),
  handler: async (ctx, args) => {
    const { actor, conversation } = await loadForWrite(ctx, args);
    const wasArchived = conversation.archivedAt !== undefined;
    if (wasArchived === args.archived) return { success: true as const, archived: args.archived, changed: false };
    const guard = { conversation, member: actor, apiKeyActsAs: args.apiKeyActsAs };
    await (args.archived ? assertAgentMayArchive(ctx, guard) : assertAgentMayReopen(ctx, guard));
    await setConversationArchivedCore(ctx, conversation, args.archived, actor._id);
    await auditApiAct(ctx, {
      actor,
      agent: isRestAgent(actor, args.apiKeyActsAs),
      apiKeyId: args.apiKeyId,
      conversation,
      action: "update",
      before: { archived: wasArchived },
      after: { archived: args.archived },
      description: args.archived ? "Arquivou a conversa pela API" : "Desarquivou a conversa pela API",
    });
    return { success: true as const, archived: args.archived, changed: true };
  },
});

export const internalRestSetAiPaused = internalMutation({
  args: { ...actorArgs, paused: v.boolean() },
  returns: v.object({ success: v.literal(true), paused: v.boolean(), changed: v.boolean() }),
  handler: async (ctx, args) => {
    const { actor, conversation } = await loadForWrite(ctx, args);
    // Espera por resposta humana (`lib/humanHold.ts`): tem prazo, então só conta para quem quer RETOMAR (quem pede
    // pausa a troca pela indefinida). Agente não mexe nela em nenhum sentido.
    const agent = isRestAgent(actor, args.apiKeyActsAs);
    await assertAgentMayChangeAiPause(ctx, actor, conversation, agent);
    const wasPaused = isAiPaused(conversation.aiPausedUntil) || (!args.paused && isHumanReplyHeld(conversation, Date.now()));
    if (wasPaused === args.paused) return { success: true as const, paused: args.paused, changed: false };
    // Agente não tira a conversa de uma pessoa: só retoma a pausa que um agente fez (`lib/restAgentOwnership.ts`).
    if (!args.paused) await assertAgentMayResumeAi(ctx, actor, conversation, agent);
    await setAiPausedCore(ctx, { conversation, member: actor, paused: args.paused, via: "api", agent });
    await auditApiAct(ctx, {
      actor,
      agent,
      apiKeyId: args.apiKeyId,
      conversation,
      action: "update",
      before: { aiPaused: wasPaused },
      after: { aiPaused: args.paused },
      description: args.paused ? "Pausou a IA da conversa pela API" : "Retomou a IA da conversa pela API",
      // Agente mexendo no Atendente de uma conversa: o humano precisa achar isso na auditoria.
      severity: agent ? "medium" : "low",
    });
    return { success: true as const, paused: args.paused, changed: true };
  },
});

export const internalRestAssume = internalMutation({
  args: actorArgs,
  returns: v.object({
    success: v.literal(true),
    mode: v.union(v.literal("assumed"), v.literal("assigned")),
    changed: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const { actor, conversation } = await loadForWrite(ctx, args);
    const agent = isRestAgent(actor, args.apiKeyActsAs);
    if (agent) {
      await assertAgentMayAssume(ctx, actor, conversation, agent);
      // Agente: "assumir" = ser o responsável da conversa (fila "Minhas" do inbox), sem pausar o Atendente
      // nativo e sem tomar o lead. O responsável da conversa só existe com o módulo de setores (mesma regra
      // de `assignConversation`); sem ele o agente usa a pausa da IA ou pede repasse a uma pessoa.
      const modules = await getModules(ctx, conversation.organizationId);
      if (!modules.departments) {
        throw new ConvexError(
          "Sem o módulo de setores a conversa não tem responsável próprio. Para não responder junto com o Atendente nativo, pause a IA da conversa (POST /api/v1/conversations/ai-pause); para passar a uma pessoa, peça um repasse (POST /api/v1/leads/handoff)."
        );
      }
      await assertAssignableMember(ctx, conversation.organizationId, actor._id);
      const changed = await assignConversationCore(ctx, { conversation, actor, member: actor, via: "api" });
      return { success: true as const, mode: "assigned" as const, changed };
    }
    // Pessoa: o mesmo "Assumir conversa" do app (IA pausada + lead para ela, follow-ups da IA passam a ela).
    await assumeConversationCore(ctx, { conversation, member: actor });
    await auditApiAct(ctx, {
      actor,
      agent,
      apiKeyId: args.apiKeyId,
      conversation,
      action: "assign",
      before: { aiPaused: isAiPaused(conversation.aiPausedUntil) },
      after: { aiPaused: true, leadAssignedTo: actor._id },
      description: "Assumiu a conversa pela API (IA pausada)",
    });
    return { success: true as const, mode: "assumed" as const, changed: true };
  },
});

const aiModeValidator = v.union(v.literal("auto"), v.literal("suggest"), v.literal("classify"), v.literal("off"));

export const internalRestGetAiState = internalQuery({
  // `now` vem da httpAction (query não lê o relógio); só é usado quando há espera por resposta humana.
  args: { ...actorArgs, now: v.optional(v.number()) },
  returns: v.union(
    v.null(),
    v.object({
      conversationId: v.id("conversations"),
      mode: aiModeValidator,
      paused: v.boolean(),
      aiPausedUntil: v.union(v.number(), v.null()),
      pauseSource: v.union(v.literal("human_reply"), v.null()),
      leadAssignedTo: v.union(v.id("teamMembers"), v.null()),
      leadAssignedToType: v.union(v.literal("ai"), v.literal("human"), v.null()),
      conversationAssignedTo: v.union(v.id("teamMembers"), v.null()),
      handoffStatus: v.union(v.string(), v.null()),
      lastRun: v.union(
        v.null(),
        v.object({
          status: v.string(),
          reason: v.union(v.string(), v.null()),
          at: v.number(),
          afterLastInbound: v.boolean(),
          mode: v.optional(v.literal("classify")),
        })
      ),
    })
  ),
  handler: async (ctx, args) => {
    const actor = await loadActor(ctx, args.organizationId, args.actorMemberId);
    const conversation = await ctx.db.get(args.conversationId);
    if (!conversation || conversation.organizationId !== args.organizationId) return null;
    if (!(await canAccessConversation(ctx, actor, conversation))) return null;

    const org = await ctx.db.get(conversation.organizationId);
    const aiMembers = await ctx.db
      .query("teamMembers")
      .withIndex("by_organization_and_type", (q) => q.eq("organizationId", conversation.organizationId).eq("type", "ai"))
      .take(20);
    const lead = await getLeadRef(ctx.db, conversation.leadId);
    const contact = lead?.contactId ? await ctx.db.get(lead.contactId) : null;
    const leadOwner = lead?.assignedTo ? await ctx.db.get(lead.assignedTo) : null;
    const held = args.now !== undefined && isHumanReplyHeld(conversation, args.now);
    return {
      conversationId: conversation._id,
      mode: conversationAiMode({ org, aiMembers, conversation, lead, contact, ...(held ? { now: args.now } : {}) }),
      paused: held || isAiPaused(conversation.aiPausedUntil),
      aiPausedUntil: conversation.aiPausedUntil ?? null,
      pauseSource: held ? ("human_reply" as const) : null,
      leadAssignedTo: lead?.assignedTo ?? null,
      leadAssignedToType: leadOwner ? (isRestAgent(leadOwner) ? ("ai" as const) : ("human" as const)) : null,
      conversationAssignedTo: conversation.assignedTo ?? null,
      handoffStatus: lead?.handoffState?.status ?? null,
      lastRun: await conversationAiStateCore(ctx, conversation),
    };
  },
});

// ── Fila (P1-6) ────────────────────────────────────────────────────────────────────────────────

/** Conversas lidas no máximo por página quando há filtro que o índice não cobre (página curta + `hasMore`). */
export const QUEUE_SCAN_CAP = 1000;

export const internalListConversationQueue = internalQuery({
  args: {
    organizationId: v.id("organizations"),
    actorMemberId: v.id("teamMembers"),
    unread: v.optional(v.boolean()),
    // Responsável da CONVERSA (fila do inbox): um membro ou "unassigned" (sem responsável).
    assignedTo: v.optional(v.union(v.id("teamMembers"), v.literal("unassigned"))),
    archived: v.optional(v.boolean()),
    kind: v.optional(v.union(v.literal("direct"), v.literal("group"), v.literal("all"))),
    channelConfigId: v.optional(v.id("channelConfigs")),
    limit: v.optional(v.number()),
    cursor: v.optional(v.string()),
    // REST: chave com `team: view` recebe também o e-mail da pessoa embutida (`lib/memberView.ts`).
    withMemberEmail: v.optional(v.boolean()),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const limit = Math.max(1, Math.min(args.limit ?? 50, 200));
    const cursor = parseQueueCursor(args.cursor);
    if (cursor === "invalid") return "invalid_cursor";
    const archived = args.archived === true;
    const kind = args.kind ?? "direct";
    const actor = await loadActor(ctx, args.organizationId, args.actorMemberId);
    const scope = await loadMemberScope(ctx, actor);

    const matches = (c: Doc<"conversations">) =>
      (archived ? c.archivedAt !== undefined : c.archivedAt === undefined) &&
      (kind === "all" || (c.kind ?? "direct") === kind) &&
      (!args.unread || (c.unreadCount ?? 0) > 0) &&
      (args.assignedTo === undefined ||
        (args.assignedTo === "unassigned" ? c.assignedTo === undefined : c.assignedTo === args.assignedTo)) &&
      (!args.channelConfigId || c.channelConfigId === args.channelConfigId) &&
      isAfterQueueCursor(c, cursor);

    let page: Doc<"conversations">[] = [];
    let hasMore = false;
    let nextCursor: string | null = null;

    if (!scope.all) {
      // Membro restrito: SÓ os índices da carteira (como a lista do app), depois os filtros sobre esse conjunto.
      // O cursor entra nas fontes (por número e por responsável); fonte que voltou cheia = pode haver mais.
      const readLimit = Math.min(limit * 4 + 1, 500);
      const source = await listScopedConversationsPage(ctx, scope, {
        organizationId: args.organizationId,
        archived,
        readLimit,
        channelConfigId: args.channelConfigId,
        ...(cursor ? { beforeLastMessageAt: cursor.lastMessageAt } : {}),
      });
      const rows = source.rows
        .filter(matches)
        .sort(
          (a, b) =>
            (b.lastMessageAt ?? 0) - (a.lastMessageAt ?? 0) || b._creationTime - a._creationTime
        );
      page = rows.slice(0, limit);
      // Fonte cheia sem nada novo nesta página não promete mais (evita cursor parado nas arquivadas, sem cursor no índice).
      hasMore = rows.length > limit || (source.saturated && page.length > 0);
      nextCursor = hasMore && page.length > 0 ? buildQueueCursor(page[page.length - 1]) : null;
    } else {
      const lte = cursor ? cursor.lastMessageAt : undefined;
      const stream = (() => {
        const org = args.organizationId;
        if (!archived && args.assignedTo !== undefined) {
          const who = args.assignedTo === "unassigned" ? undefined : args.assignedTo;
          return ctx.db
            .query("conversations")
            .withIndex("by_organization_and_assigned_and_archived_and_last_message", (q) => {
              const base = q.eq("organizationId", org).eq("assignedTo", who).eq("archivedAt", undefined);
              return lte !== undefined ? base.lte("lastMessageAt", lte) : base;
            })
            .order("desc");
        }
        if (!archived && args.unread) {
          return ctx.db
            .query("conversations")
            .withIndex("by_organization_and_archived_and_has_unread_and_last_message", (q) => {
              const base = q.eq("organizationId", org).eq("archivedAt", undefined).eq("hasUnread", true);
              return lte !== undefined ? base.lte("lastMessageAt", lte) : base;
            })
            .order("desc");
        }
        if (!archived && args.channelConfigId) {
          const channelConfigId = args.channelConfigId;
          return ctx.db
            .query("conversations")
            .withIndex("by_organization_and_channel_config_and_archived_and_last_message", (q) => {
              const base = q.eq("organizationId", org).eq("channelConfigId", channelConfigId).eq("archivedAt", undefined);
              return lte !== undefined ? base.lte("lastMessageAt", lte) : base;
            })
            .order("desc");
        }
        if (!archived) {
          return ctx.db
            .query("conversations")
            .withIndex("by_organization_and_archived_and_last_message", (q) => {
              const base = q.eq("organizationId", org).eq("archivedAt", undefined);
              return lte !== undefined ? base.lte("lastMessageAt", lte) : base;
            })
            .order("desc");
        }
        // Arquivadas: o índice por arquivamento ordena pela data de arquivo; a ordem por última mensagem sai do
        // índice geral, com o filtro `archivedAt` na varredura (teto + página curta).
        return ctx.db
          .query("conversations")
          .withIndex("by_organization_and_last_message", (q) => {
            const base = q.eq("organizationId", org);
            return lte !== undefined ? base.lte("lastMessageAt", lte) : base;
          })
          .order("desc");
      })();

      let scanned = 0;
      let last: Doc<"conversations"> | null = null;
      let exhausted = true;
      for await (const c of stream) {
        if (page.length >= limit || scanned >= QUEUE_SCAN_CAP) {
          exhausted = false;
          break;
        }
        scanned += 1;
        last = c;
        if (matches(c)) page.push(c);
      }
      hasMore = !exhausted;
      const anchor = page.length >= limit ? page[page.length - 1] : last;
      nextCursor = hasMore && anchor ? buildQueueCursor(anchor) : null;
    }

    // Mesma linha de `internalGetConversations` (formato `full`); a rota projeta `view=compact`.
    const leadMap = await batchGet(ctx.db, page.map((c) => c.leadId));
    const leads = Array.from(leadMap.values());
    const [contactMap, assigneeMap, extrasMap] = await Promise.all([
      batchGet(ctx.db, leads.map((l: any) => l?.contactId)),
      batchGet(ctx.db, leads.map((l: any) => l?.assignedTo)).then((m) => apiMemberCards(m, args.withMemberEmail)),
      inboxRowExtras(ctx, page),
    ]);
    const conversations = page.map((conversation) => {
      const lead = conversation.leadId ? leadMap.get(conversation.leadId) ?? null : null;
      const contact = lead?.contactId ? contactMap.get(lead.contactId) ?? null : null;
      const assignee = lead?.assignedTo ? assigneeMap.get(lead.assignedTo) ?? null : null;
      return {
        ...conversation,
        kind: conversation.kind ?? "direct",
        lead,
        contact,
        assignee,
        ...extrasMap.get(conversation._id)!,
      };
    });
    return { conversations, nextCursor, hasMore };
  },
});
