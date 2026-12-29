import { leadChannelForNewLead } from "./lib/leadChannel";
import { ConvexError, v } from "convex/values";
import { deleteFileRow } from "./lib/storageUsage";
import { query, mutation, internalQuery, internalMutation, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { Doc, Id } from "./_generated/dataModel";
import { requireAuth, requirePermission, isActiveMemberOf, assertAssignableMember } from "./lib/auth";
import { assertAgentCan } from "./lib/agentSecurity";
import { memberPermissions } from "./lib/apiKeyModel";
import { assertCanEditRecord, isLeadOfMember, recordEditVerdict } from "./lib/recordAccess";
import { permissionsValidator } from "./schema";
import { seesNoCustomerWork, type Permissions } from "./lib/permissions";
import { batchGet } from "./lib/batchGet";
import { catalogFileVerdict, detachCatalogFile } from "./lib/catalogFileAccess";
import { deleteBlobIfUnreferenced } from "./lib/fileRefs";
import { buildAuditDescription } from "./lib/auditDescription";
import { parseCursor, buildCursorFromCreationTime, paginateResults } from "./lib/cursor";
import { ensureLeadForContact } from "./lib/inboundRouting";
import {
  CASCADE_WRITE_BUDGET,
  cascadeContactRefs,
  cascadeLeadChildren,
  hardDeleteLead,
  newBudget,
  scheduleLeadCascade,
} from "./lib/leadCascade";
import { appUrl as resolveAppUrl } from "./lib/appUrl";
import { setLeadArchivedCore } from "./lib/leadArchive";
import { autoLeadArchivePatch } from "./lib/contactRelation";
import { resyncLeadContactRelationMirror } from "./lib/contactRelationGuard";
import {
  moveLeadToStageCore,
  actorFromMember,
  sanitizeCloseReason,
  leadCreationStagePatch,
  backfillPatchForLead,
} from "./lib/leadStageMove";
import { bumpLeadCreated } from "./lib/metricsHooks";
import { scheduleWebhookEvent } from "./lib/webhookDispatch";
import { assertAgentMayDeleteLead, assertAgentMayReassignLead, isRestAgent, assertAgentMayCloseLead } from "./lib/restAgentOwnership";
import { appointmentIdValidator, cancelAppointmentsOfDeletedContactCore } from "./lib/schedBookingOps";
import { notifyLeadAssigned } from "./lib/notify";
import { resolveLeadReassignedNotifications } from "./lib/notificationResolve";
import {
  loadMemberScope,
  canAccessLead,
  canSeeLeadDoc,
  canSeeContactId,
  assertLeadAccess,
  listScopedLeads,
  canFilterByChannel,
  listLeadsOfChannel,
  CONTACT_NOT_FOUND,
  LEAD_NOT_FOUND,
  filterVisibleLeads,
} from "./lib/memberScopeDb";
import { decodeSyncCursor, pageUpdatedSince } from "./lib/syncUpdated";
import { SCOPE_ALL, type MemberScope } from "./lib/memberScope";
import { restActorScope } from "./lib/memberScopeRest";
import { assertRestReceiveNotIgnored } from "./lib/ignoredChatsGate";
import { isValidAttentionNow, NOW_INVALID } from "./attentionNoContact";
import { assertValidNoTeamContactDays, listNoTeamContactLeadsForFunnel } from "./lib/noContactFunnel";

/** Carteira por responsável: teto de leitura da lista do membro restrito (por fonte do índice). */
const SCOPED_GET_LEADS_MAX = 1000;
/** `GET /leads?contactId=`: leads de UM contato lidos pelo índice `by_contact` (um contato tem poucos). */
const CONTACT_LEADS_SCAN_CAP = 200;
const ASSIGN_SELF_ONLY = "Na carteira por responsável você só pode atribuir leads a você mesmo";

/**
 * Carteira por responsável: o membro restrito só atribui a ele mesmo ou deixa sem responsável.
 * Atribuir a um colega empurraria o lead (e o cliente) para outra carteira e serviria de oráculo
 * de ids de membros. Quem vê tudo: sem regra nova.
 */
function assertScopedAssignee(scope: MemberScope, assignedTo: Id<"teamMembers"> | undefined): void {
  if (scope.all || assignedTo === undefined || assignedTo === scope.memberId) return;
  throw new ConvexError(ASSIGN_SELF_ONLY);
}

/** Contato que o membro restrito vincula a um lead tem de estar na carteira dele (senão o vínculo o revelaria). */
async function assertScopedContact(
  ctx: Parameters<typeof canSeeContactId>[0],
  scope: MemberScope,
  contactId: Id<"contacts"> | undefined,
): Promise<void> {
  if (scope.all || contactId === undefined) return;
  if (!(await canSeeContactId(ctx, scope, contactId))) throw new ConvexError(CONTACT_NOT_FOUND);
}

// Get leads for organization
export const getLeads = query({
  args: {
    organizationId: v.id("organizations"),
    boardId: v.optional(v.id("boards")),
    stageId: v.optional(v.id("stages")),
    assignedTo: v.optional(v.id("teamMembers")),
    limit: v.optional(v.number()),
    archivedOnly: v.optional(v.boolean()),
    // Funil de UM número (carteira de um responsável). Ausente = comportamento de sempre.
    channelConfigId: v.optional(v.id("channelConfigs")),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const me = await requireAuth(ctx, args.organizationId);
    if (seesNoCustomerWork(me)) return [];
    // Carteira por responsável: admin/gerente/IA e org com o módulo desligado = `all` (nada muda).
    const scope = await loadMemberScope(ctx, me);
    if (args.channelConfigId) {
      // Número de outra org / inexistente / que o restrito não possui = lista vazia (sem erro).
      if (!(await canFilterByChannel(ctx, scope, args.organizationId, args.channelConfigId))) return [];
      const limit = Math.max(1, Math.floor(args.limit ?? 200) || 200);
      const narrowing = !!args.stageId || !!args.assignedTo;
      // Etapa/responsável não estão no índice: estreitam em memória um range lido por inteiro até
      // `SCOPED_GET_LEADS_MAX` (nunca sobre um `take(limit)` menor que o range).
      // Teto de leitura igual para todos neste caminho (argumento novo: nunca um `take` sem limite).
      const readLimit = narrowing ? SCOPED_GET_LEADS_MAX : Math.min(limit, SCOPED_GET_LEADS_MAX);
      const rows = await listLeadsOfChannel(ctx, {
        organizationId: args.organizationId,
        channelConfigId: args.channelConfigId,
        boardId: args.boardId,
        archived: args.archivedOnly === true,
        limit: readLimit,
      });
      const outLimit = scope.all ? limit : Math.min(limit, SCOPED_GET_LEADS_MAX);
      const picked = rows
        .filter((l) => (!args.stageId || l.stageId === args.stageId) && (!args.assignedTo || l.assignedTo === args.assignedTo))
        .slice(0, outLimit)
        .reverse();
      return await withLeadRelations(ctx, picked);
    }
    if (!scope.all) {
      // Membro restrito: as linhas saem SÓ dos índices dele (números de que é responsável + leads
      // atribuídos a ele); etapa/responsável filtram em memória sobre esse conjunto.
      const limit = Math.max(1, Math.min(Math.floor(args.limit ?? 200) || 200, SCOPED_GET_LEADS_MAX));
      const scoped = await listScopedLeads(ctx, scope, {
        organizationId: args.organizationId,
        boardId: args.boardId,
        archived: args.archivedOnly === true,
        limit,
      });
      const picked = scoped
        .filter((l) => (!args.stageId || l.stageId === args.stageId) && (!args.assignedTo || l.assignedTo === args.assignedTo))
        .sort((a, b) => b._creationTime - a._creationTime)
        .slice(0, limit)
        .reverse();
      return await withLeadRelations(ctx, picked);
    }

    // Quem vê tudo. O corte de arquivados sai do índice (arquivado não ocupa vaga) e a leitura é dos
    // mais recentes para os mais antigos: com mais leads que o teto, ficam de fora os MAIS ANTIGOS.
    // Antes era `take(200)` ascendente em `by_organization_and_board` e só depois o filtro de
    // arquivados: um funil com mais de 200 leads mostrava os 200 mais velhos e os novos sumiam.
    // Saída em ordem de criação ascendente, como os outros caminhos desta query.
    const limit = Math.max(1, Math.min(Math.floor(args.limit ?? 200) || 200, SCOPED_GET_LEADS_MAX));
    const archived = args.archivedOnly === true;
    if (args.stageId || args.assignedTo) {
      // Etapa/responsável não têm índice com `archivedAt`: estreitam em memória um range lido até
      // `SCOPED_GET_LEADS_MAX` (mesma regra do caminho por número), nunca sobre um `take(limit)`.
      const rows = args.stageId
        ? await ctx.db
            .query("leads")
            .withIndex("by_organization_and_stage", (q) =>
              q.eq("organizationId", args.organizationId).eq("stageId", args.stageId!)
            )
            .order("desc")
            .take(SCOPED_GET_LEADS_MAX)
        : await ctx.db
            .query("leads")
            .withIndex("by_organization_and_assigned", (q) =>
              q.eq("organizationId", args.organizationId).eq("assignedTo", args.assignedTo!)
            )
            .order("desc")
            .take(SCOPED_GET_LEADS_MAX);
      const picked = rows
        .filter((l) => (archived ? l.archivedAt !== undefined : l.archivedAt === undefined))
        .filter((l) => !args.boardId || l.boardId === args.boardId)
        .slice(0, limit)
        .reverse();
      return await withLeadRelations(ctx, picked);
    }

    const rows = args.boardId
      ? await ctx.db
          .query("leads")
          .withIndex("by_organization_and_board_and_archived", (q) => {
            const onBoard = q.eq("organizationId", args.organizationId).eq("boardId", args.boardId!);
            return archived ? onBoard.gt("archivedAt", undefined) : onBoard.eq("archivedAt", undefined);
          })
          .order("desc")
          .take(limit)
      : await ctx.db
          .query("leads")
          .withIndex("by_organization_and_archived", (q) => {
            const base = q.eq("organizationId", args.organizationId);
            return archived ? base.gt("archivedAt", undefined) : base.eq("archivedAt", undefined);
          })
          .order("desc")
          .take(limit);

    return await withLeadRelations(ctx, rows.reverse());
  },
});

/**
 * Funil › filtro "sem contato nosso há N dias" (PR-E). Query À PARTE de `getLeads` (que devolve um
 * array puro; mudar o retorno quebraria os bundles antigos do PWA). Mesma forma de lead de `getLeads`
 * (com contato/etapa/responsável), ordem de criação ascendente. Só etapas abertas; sem arquivados;
 * lead sem mensagem não entra. Contas por transação e carteira do restrito: `lib/noContactFunnel.ts`.
 * `now` vem do cliente, hora cheia (query não lê relógio): `isValidAttentionNow`.
 * Teto: 50 leads por etapa e 200 no total; `truncated` = a UI mostra "N+".
 */
export const getLeadsWithoutTeamContact = query({
  args: {
    organizationId: v.id("organizations"),
    boardId: v.optional(v.id("boards")),
    stageId: v.optional(v.id("stages")),
    noTeamContactForDays: v.number(),
    now: v.number(),
  },
  returns: v.object({
    leads: v.any(),
    truncated: v.boolean(),
    truncatedStageIds: v.array(v.id("stages")),
    // A leitura não cobriu tudo (teto do restrito ou funil grande demais); não acende com o corte de 50/200.
    readCapped: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const me = await requirePermission(ctx, args.organizationId, "leads", "view_own");
    const scope = await loadMemberScope(ctx, me);
    assertValidNoTeamContactDays(args.noTeamContactForDays);
    if (!isValidAttentionNow(args.now)) throw new ConvexError(NOW_INVALID);
    const res = await listNoTeamContactLeadsForFunnel(ctx, scope, {
      organizationId: args.organizationId,
      boardId: args.boardId,
      stageId: args.stageId,
      days: args.noTeamContactForDays,
      now: args.now,
    });
    return {
      leads: await withLeadRelations(ctx, res.leads),
      truncated: res.truncated,
      truncatedStageIds: res.truncatedStageIds,
      readCapped: res.readCapped,
    };
  },
});

/** Contato, etapa e responsável de cada lead (lista do Kanban/lista/seletores). */
async function withLeadRelations(ctx: QueryCtx, leads: Doc<"leads">[]) {
  const [contactMap, stageMap, assigneeMap] = await Promise.all([
    batchGet(ctx.db, leads.map(l => l.contactId)),
    batchGet(ctx.db, leads.map(l => l.stageId)),
    batchGet(ctx.db, leads.map(l => l.assignedTo)),
  ]);
  return leads.map(lead => ({
    ...lead,
    contact: lead.contactId ? contactMap.get(lead.contactId) ?? null : null,
    stage: stageMap.get(lead.stageId) ?? null,
    assignee: lead.assignedTo ? assigneeMap.get(lead.assignedTo) ?? null : null,
  }));
}

// Get lead by ID
export const getLead = query({
  args: { leadId: v.id("leads") },
  returns: v.any(),
  handler: async (ctx, args) => {
    const lead = await ctx.db.get(args.leadId);
    if (!lead) return null;
    if (!(await isActiveMemberOf(ctx, lead.organizationId))) return null;

    const me = await requireAuth(ctx, lead.organizationId);
    if (seesNoCustomerWork(me)) return null;
    // Carteira por responsável: fora da carteira = mesmo `null` de "não existe" (nada mais é lido).
    if (!(await canAccessLead(ctx, me, lead))) return null;

    // Get related data
    const [contact, stage, board, assignee, source] = await Promise.all([
      lead.contactId ? ctx.db.get(lead.contactId) : null,
      ctx.db.get(lead.stageId),
      ctx.db.get(lead.boardId),
      lead.assignedTo ? ctx.db.get(lead.assignedTo) : null,
      lead.sourceId ? ctx.db.get(lead.sourceId) : null,
    ]);

    return {
      ...lead,
      contact,
      stage,
      board,
      assignee,
      source,
    };
  },
});

// Create lead
export const createLead = mutation({
  args: {
    organizationId: v.id("organizations"),
    title: v.string(),
    contactId: v.optional(v.id("contacts")),
    boardId: v.id("boards"),
    stageId: v.optional(v.id("stages")),
    assignedTo: v.optional(v.id("teamMembers")),
    value: v.optional(v.number()),
    currency: v.optional(v.string()),
    priority: v.optional(v.union(v.literal("low"), v.literal("medium"), v.literal("high"), v.literal("urgent"))),
    temperature: v.optional(v.union(v.literal("cold"), v.literal("warm"), v.literal("hot"))),
    sourceId: v.optional(v.id("leadSources")),
    tags: v.optional(v.array(v.string())),
    customFields: v.optional(v.record(v.string(), v.any())),
  },
  returns: v.id("leads"),
  handler: async (ctx, args) => {
    const userMember = await requirePermission(ctx, args.organizationId, "leads", "edit_own");
    // Carteira por responsável: o restrito só cria lead para ele mesmo (sem `assignedTo` = ele), e
    // só com um contato que já está na carteira dele. Quem vê tudo: nada muda.
    const scope = await loadMemberScope(ctx, userMember);
    assertScopedAssignee(scope, args.assignedTo);
    await assertScopedContact(ctx, scope, args.contactId);
    // Sem `assignedTo`: o lead nasce no NÚMERO dele (carteira sem calar a IA, ver lib/leadChannel.ts);
    // só quem não é responsável por nenhum número fica como dono do lead.
    const ownChannel = args.assignedTo === undefined ? leadChannelForNewLead(scope) : {};
    const assignedTo =
      scope.all || ownChannel.channelConfigId ? args.assignedTo : (args.assignedTo ?? scope.memberId);

    // Get default stage if not provided
    let stageId = args.stageId;
    if (!stageId) {
      const stages = await ctx.db
        .query("stages")
        .withIndex("by_board_and_order", (q) => q.eq("boardId", args.boardId))
        .collect();
      stageId = stages[0]?._id;
      if (!stageId) throw new Error("No stages found for board");
    }
    // A etapa tem de ser do funil informado (e portanto da org) — antes uma
    // etapa de outro funil/org entrava gravada no lead.
    const initialStage = await ctx.db.get(stageId);
    if (
      !initialStage ||
      initialStage.boardId !== args.boardId ||
      initialStage.organizationId !== args.organizationId
    ) {
      throw new Error("Estágio não pertence ao funil informado");
    }

    if (assignedTo) await assertAssignableMember(ctx, args.organizationId, assignedTo);

    const now = Date.now();
    const org = await ctx.db.get(args.organizationId);

    const leadId = await ctx.db.insert("leads", {
      organizationId: args.organizationId,
      title: args.title,
      contactId: args.contactId,
      boardId: args.boardId,
      stageId,
      assignedTo,
      ...ownChannel,
      value: args.value || 0,
      currency: args.currency || org?.settings.currency || "USD",
      priority: args.priority || "medium",
      temperature: args.temperature || "cold",
      sourceId: args.sourceId,
      tags: args.tags || [],
      customFields: args.customFields || {},
      conversationStatus: "new",
      ...leadCreationStagePatch(initialStage, now),
      lastActivityAt: now,
      createdAt: now,
      updatedAt: now,
    });
    await bumpLeadCreated(ctx, { organizationId: args.organizationId, sourceId: args.sourceId, at: now });

    // Log audit entry
    await ctx.db.insert("auditLogs", {
      organizationId: args.organizationId,
      entityType: "lead",
      entityId: leadId,
      action: "create",
      actorId: userMember._id,
      actorType: "human",
      metadata: { title: args.title, contactId: args.contactId },
      description: buildAuditDescription({ action: "create", entityType: "lead", metadata: { title: args.title, contactId: args.contactId } }),
      severity: "medium",
      createdAt: now,
    });

    // Log activity
    await ctx.db.insert("activities", {
      organizationId: args.organizationId,
      leadId,
      type: "created",
      actorId: userMember._id,
      actorType: userMember.type === "ai" ? "ai" : "human",
      content: `Lead "${args.title}" created`,
      createdAt: now,
    });

    // Trigger webhooks
    await scheduleWebhookEvent(ctx, {
      organizationId: args.organizationId,
      event: "lead.created",
      payload: { leadId, title: args.title, contactId: args.contactId, boardId: args.boardId, stageId },
    });

    return leadId;
  },
});

// Update lead
export const updateLead = mutation({
  args: {
    leadId: v.id("leads"),
    title: v.optional(v.string()),
    contactId: v.optional(v.id("contacts")),
    value: v.optional(v.number()),
    priority: v.optional(v.union(v.literal("low"), v.literal("medium"), v.literal("high"), v.literal("urgent"))),
    temperature: v.optional(v.union(v.literal("cold"), v.literal("warm"), v.literal("hot"))),
    tags: v.optional(v.array(v.string())),
    customFields: v.optional(v.record(v.string(), v.any())),
    sourceId: v.optional(v.id("leadSources")),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const lead = await ctx.db.get(args.leadId);
    if (!lead) throw new Error("Lead not found");

    const userMember = await requireAuth(ctx, lead.organizationId);
    const scope = await loadMemberScope(ctx, userMember);
    if (!(await canSeeLeadDoc(ctx, scope, lead))) throw new ConvexError(LEAD_NOT_FOUND);
    // P0-3: escrever exige `leads: edit_own`; lead de outro membro exige `edit_all` (regra em lib/recordAccess).
    assertCanEditRecord({ member: userMember, category: "leads", isOwn: isLeadOfMember(lead, userMember._id) });
    if (args.contactId !== lead.contactId) await assertScopedContact(ctx, scope, args.contactId);

    const now = Date.now();
    const changes: Record<string, any> = {};
    const before: Record<string, any> = {};

    if (args.title !== undefined && args.title !== lead.title) {
      changes.title = args.title;
      before.title = lead.title;
    }
    if (args.contactId !== undefined && args.contactId !== lead.contactId) {
      changes.contactId = args.contactId;
      before.contactId = lead.contactId;
    }
    if (args.value !== undefined && args.value !== lead.value) {
      changes.value = args.value;
      before.value = lead.value;
    }
    if (args.priority !== undefined && args.priority !== lead.priority) {
      changes.priority = args.priority;
      before.priority = lead.priority;
    }
    if (args.temperature !== undefined && args.temperature !== lead.temperature) {
      changes.temperature = args.temperature;
      before.temperature = lead.temperature;
    }
    if (args.tags !== undefined) {
      changes.tags = args.tags;
      before.tags = lead.tags;
    }
    if (args.customFields !== undefined) {
      changes.customFields = args.customFields;
      before.customFields = lead.customFields;
    }
    if (args.sourceId !== undefined) {
      changes.sourceId = args.sourceId;
      before.sourceId = lead.sourceId;
    }

    if (Object.keys(changes).length === 0) return null;

    await ctx.db.patch(args.leadId, {
      ...changes,
      lastActivityAt: now,
      updatedAt: now,
    });
    // Lead trocou de contato: o espelho do tipo de contato nas conversas segue o novo.
    if ("contactId" in changes) await resyncLeadContactRelationMirror(ctx, args.leadId);

    // Log audit entry
    await ctx.db.insert("auditLogs", {
      organizationId: lead.organizationId,
      entityType: "lead",
      entityId: args.leadId,
      action: "update",
      actorId: userMember._id,
      actorType: "human",
      changes: { before, after: changes },
      metadata: { title: lead.title },
      description: buildAuditDescription({ action: "update", entityType: "lead", metadata: { title: lead.title }, changes: { before, after: changes } }),
      severity: "low",
      createdAt: now,
    });

    // Trigger webhooks
    await scheduleWebhookEvent(ctx, {
      organizationId: lead.organizationId,
      event: "lead.updated",
      payload: { leadId: args.leadId, changes },
    });

    return null;
  },
});

// Link/unlink contact to lead
export const linkContact = mutation({
  args: {
    leadId: v.id("leads"),
    contactId: v.optional(v.id("contacts")),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const lead = await ctx.db.get(args.leadId);
    if (!lead) throw new Error("Lead not found");

    const userMember = await requireAuth(ctx, lead.organizationId);
    const scope = await loadMemberScope(ctx, userMember);
    if (!(await canSeeLeadDoc(ctx, scope, lead))) throw new ConvexError(LEAD_NOT_FOUND);
    // P0-3: escrever exige `leads: edit_own`; lead de outro membro exige `edit_all` (regra em lib/recordAccess).
    assertCanEditRecord({ member: userMember, category: "leads", isOwn: isLeadOfMember(lead, userMember._id) });
    if (args.contactId !== lead.contactId) await assertScopedContact(ctx, scope, args.contactId);

    const now = Date.now();
    const oldContactId = lead.contactId;

    await ctx.db.patch(args.leadId, {
      contactId: args.contactId,
      lastActivityAt: now,
      updatedAt: now,
    });
    // O espelho do tipo de contato nas conversas segue o contato novo (ou some).
    if (oldContactId !== args.contactId) await resyncLeadContactRelationMirror(ctx, args.leadId);

    // Log audit entry
    await ctx.db.insert("auditLogs", {
      organizationId: lead.organizationId,
      entityType: "lead",
      entityId: args.leadId,
      action: "update",
      actorId: userMember._id,
      actorType: "human",
      changes: {
        before: { contactId: oldContactId },
        after: { contactId: args.contactId },
      },
      metadata: { title: lead.title },
      description: buildAuditDescription({ action: "update", entityType: "lead", metadata: { title: lead.title }, changes: { before: { contactId: oldContactId }, after: { contactId: args.contactId } } }),
      severity: "medium",
      createdAt: now,
    });

    // Log activity
    await ctx.db.insert("activities", {
      organizationId: lead.organizationId,
      leadId: args.leadId,
      type: "note",
      actorId: userMember._id,
      actorType: userMember.type === "ai" ? "ai" : "human",
      content: args.contactId ? "Contact linked to lead" : "Contact unlinked from lead",
      createdAt: now,
    });

    return null;
  },
});

// Delete lead (requires leads:full)
export const deleteLead = mutation({
  args: {
    leadId: v.id("leads"),
    deleteContact: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const lead = await ctx.db.get(args.leadId);
    if (!lead) throw new Error("Lead not found");

    const userMember = await requirePermission(ctx, lead.organizationId, "leads", "full");
    await assertLeadAccess(ctx, userMember, lead);

    const { deletedContactId } = await hardDeleteLead(ctx, {
      lead,
      actorId: userMember._id,
      actorType: userMember.type === "ai" ? "ai" : "human",
      deleteContact: args.deleteContact,
    });

    await scheduleLeadCascade(ctx, {
      organizationId: lead.organizationId,
      leadIds: [args.leadId],
      contactIds: deletedContactId ? [deletedContactId] : [],
    });

    return null;
  },
});

// Exclusão definitiva em lote (teto de 100 por chamada)
export const bulkDeleteLeads = mutation({
  args: {
    organizationId: v.id("organizations"),
    leadIds: v.array(v.id("leads")),
    deleteContacts: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (args.leadIds.length > 100) {
      throw new Error("Máximo de 100 leads por exclusão. Selecione menos leads e tente novamente.");
    }

    const userMember = await requirePermission(ctx, args.organizationId, "leads", "full");
    const actorType = userMember.type === "ai" ? "ai" : "human";
    const scope = await loadMemberScope(ctx, userMember);

    const deletedLeadIds: Id<"leads">[] = [];
    const deletedContactIds: Id<"contacts">[] = [];

    for (const leadId of args.leadIds) {
      const lead = await ctx.db.get(leadId);
      if (!lead || lead.organizationId !== args.organizationId) continue;
      // Carteira por responsável: fora da carteira = pulado, como o lead de outra org.
      if (!(await canSeeLeadDoc(ctx, scope, lead))) continue;

      const { deletedContactId } = await hardDeleteLead(ctx, {
        lead,
        actorId: userMember._id,
        actorType,
        deleteContact: args.deleteContacts,
      });
      deletedLeadIds.push(leadId);
      if (deletedContactId) deletedContactIds.push(deletedContactId);
    }

    await scheduleLeadCascade(ctx, {
      organizationId: args.organizationId,
      leadIds: deletedLeadIds,
      contactIds: deletedContactIds,
    });

    return null;
  },
});

// Prévia do estrago de excluir um lead (alimenta o diálogo de confirmação)
export const getLeadDeletionImpact = query({
  args: { leadId: v.id("leads") },
  returns: v.object({
    // false = lead inexistente (conversa órfã): o diálogo avisa em vez de quebrar a tela.
    found: v.boolean(),
    conversationCount: v.number(),
    taskCount: v.number(),
    documentCount: v.number(),
    contactName: v.union(v.string(), v.null()),
    contactHasOtherLeads: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const notFound = {
      found: false,
      conversationCount: 0,
      taskCount: 0,
      documentCount: 0,
      contactName: null,
      contactHasOtherLeads: false,
    };
    const lead = await ctx.db.get(args.leadId);
    if (!lead) {
      // Sem lead não há org para checar permissão; só exige sessão e não revela nada.
      if (!(await ctx.auth.getUserIdentity())) throw new Error("Not authenticated");
      return notFound;
    }

    const me = await requirePermission(ctx, lead.organizationId, "leads", "full");
    // Carteira por responsável: fora da carteira = o mesmo "não encontrado" do lead inexistente.
    if (!(await canAccessLead(ctx, me, lead))) return notFound;

    const [conversations, tasks, documents] = await Promise.all([
      ctx.db.query("conversations").withIndex("by_lead", (q) => q.eq("leadId", args.leadId)).take(100),
      ctx.db.query("tasks").withIndex("by_lead", (q) => q.eq("leadId", args.leadId)).take(100),
      ctx.db.query("leadDocuments").withIndex("by_lead", (q) => q.eq("leadId", args.leadId)).take(100),
    ]);

    let contactName: string | null = null;
    let contactHasOtherLeads = false;
    if (lead.contactId) {
      const contact = await ctx.db.get(lead.contactId);
      if (contact) {
        contactName =
          [contact.firstName, contact.lastName].filter(Boolean).join(" ").trim() ||
          contact.email ||
          contact.phone ||
          "Contato sem nome";
        const contactLeads = await ctx.db
          .query("leads")
          .withIndex("by_contact", (q) => q.eq("contactId", contact._id))
          .take(20);
        contactHasOtherLeads = contactLeads.some((l) => l._id !== args.leadId);
      }
    }

    return {
      found: true,
      conversationCount: conversations.length,
      taskCount: tasks.length,
      documentCount: documents.length,
      contactName,
      contactHasOtherLeads,
    };
  },
});

/**
 * Cascata dos filhos de leads/contatos já excluídos. Um job sequencial com
 * orçamento de escritas que se re-agenda com o que sobrou.
 */
export const internalCascadeDeleteLeads = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    leadIds: v.array(v.id("leads")),
    contactIds: v.array(v.id("contacts")),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const budget = newBudget(CASCADE_WRITE_BUDGET);
    const pendingLeadIds: Id<"leads">[] = [];
    const pendingContactIds: Id<"contacts">[] = [];

    for (const leadId of args.leadIds) {
      if (budget.left <= 0 || !(await cascadeLeadChildren(ctx, leadId, budget))) {
        pendingLeadIds.push(leadId);
      }
    }
    for (const contactId of args.contactIds) {
      if (budget.left <= 0 || !(await cascadeContactRefs(ctx, contactId, budget))) {
        pendingContactIds.push(contactId);
      }
    }

    if (pendingLeadIds.length > 0 || pendingContactIds.length > 0) {
      await ctx.scheduler.runAfter(0, internal.leads.internalCascadeDeleteLeads, {
        organizationId: args.organizationId,
        leadIds: pendingLeadIds,
        contactIds: pendingContactIds,
      });
    }

    return null;
  },
});

/**
 * Subtransação da cascata do contato excluído (`cascadeContactRefs`): cancela pela porta UM agendamento do contato
 * (e o grupo dele). Se lançar, só ela é desfeita e a cascata segue com os demais (o chamador marca `needsAttention`).
 */
export const internalCancelAppointmentOfDeletedContact = internalMutation({
  args: { appointmentId: appointmentIdValidator, now: v.number() },
  returns: v.object({ cancelled: v.number() }),
  handler: async (ctx, args) => ({ cancelled: await cancelAppointmentsOfDeletedContactCore(ctx, args) }),
});

// Move lead to stage
export const moveLeadToStage = mutation({
  args: {
    leadId: v.id("leads"),
    stageId: v.id("stages"),
    closedReason: v.optional(v.string()),
    finalValue: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const lead = await ctx.db.get(args.leadId);
    if (!lead) throw new Error("Lead not found");

    const userMember = await requireAuth(ctx, lead.organizationId);
    await assertLeadAccess(ctx, userMember, lead);
    assertCanEditRecord({ member: userMember, category: "leads", isOwn: isLeadOfMember(lead, userMember._id) });
    const newStage = await ctx.db.get(args.stageId);
    if (!newStage || newStage.organizationId !== lead.organizationId) {
      throw new Error("Estágio não encontrado");
    }
    if (args.finalValue !== undefined && (!Number.isFinite(args.finalValue) || args.finalValue < 0)) {
      throw new ConvexError("Valor final inválido");
    }

    // Regra de fechamento + audit/activity/webhook: PORTA ÚNICA em
    // lib/leadStageMove. O painel do lead permite escolher etapa de OUTRO
    // funil — antes só o stageId mudava e o lead ficava com boardId velho
    // (sumia do Kanban); agora o funil acompanha.
    await moveLeadToStageCore(ctx, {
      lead,
      newStage,
      newStageId: args.stageId,
      targetBoardId: newStage.boardId,
      actor: actorFromMember(userMember),
      closedReason: args.closedReason?.trim() || undefined,
      finalValue: args.finalValue,
    });

    return null;
  },
});

// Assign lead
export const assignLead = mutation({
  args: {
    leadId: v.id("leads"),
    assignedTo: v.optional(v.id("teamMembers")),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const lead = await ctx.db.get(args.leadId);
    if (!lead) throw new Error("Lead not found");

    const userMember = await requireAuth(ctx, lead.organizationId);
    // Carteira por responsável: só lead da carteira, e só para ele mesmo ou sem responsável.
    const scope = await loadMemberScope(ctx, userMember);
    if (!(await canSeeLeadDoc(ctx, scope, lead))) throw new ConvexError(LEAD_NOT_FOUND);
    assertCanEditRecord({ member: userMember, category: "leads", isOwn: isLeadOfMember(lead, userMember._id) });

    const oldAssignedTo = lead.assignedTo;
    const now = Date.now();

    // Reatribuir ao MESMO responsável é no-op — inclusive quando ele foi
    // removido depois: o painel ainda o lista como atual, e clicar nele não
    // pode virar erro "removido".
    if (args.assignedTo === lead.assignedTo) return null;
    assertScopedAssignee(scope, args.assignedTo);

    // Responsável tem que ser da MESMA org do lead (senão a notificação levava
    // o título do lead para fora) e não pode ter sido removido.
    const newAssignee = args.assignedTo
      ? await assertAssignableMember(ctx, lead.organizationId, args.assignedTo)
      : null;

    await ctx.db.patch(args.leadId, {
      assignedTo: args.assignedTo,
      lastActivityAt: now,
      updatedAt: now,
    });

    // Log audit entry
    await ctx.db.insert("auditLogs", {
      organizationId: lead.organizationId,
      entityType: "lead",
      entityId: args.leadId,
      action: "assign",
      actorId: userMember._id,
      actorType: "human",
      changes: {
        before: { assignedTo: oldAssignedTo },
        after: { assignedTo: args.assignedTo },
      },
      metadata: { title: lead.title, assigneeName: newAssignee?.name },
      description: buildAuditDescription({ action: "assign", entityType: "lead", metadata: { title: lead.title, assigneeName: newAssignee?.name }, changes: { before: { assignedTo: oldAssignedTo }, after: { assignedTo: args.assignedTo } } }),
      severity: "medium",
      createdAt: now,
    });

    // Log activity
    await ctx.db.insert("activities", {
      organizationId: lead.organizationId,
      leadId: args.leadId,
      type: "assignment",
      actorId: userMember._id,
      actorType: userMember.type === "ai" ? "ai" : "human",
      content: newAssignee ? `Assigned to ${newAssignee.name}` : "Unassigned",
      metadata: { oldAssignedTo, newAssignedTo: args.assignedTo },
      createdAt: now,
    });

    // Trigger webhooks
    await scheduleWebhookEvent(ctx, {
      organizationId: lead.organizationId,
      event: "lead.assigned",
      payload: { leadId: args.leadId, oldAssignedTo, newAssignedTo: args.assignedTo },
    });

    // B2 (review): o dono anterior não fica com avisos das conversas do lead.
    await resolveLeadReassignedNotifications(ctx, {
      lead,
      previousOwnerId: oldAssignedTo,
      nextOwnerId: args.assignedTo,
      resolvedByMemberId: userMember._id,
    });

    // Sino (B2) + e-mail
    if (args.assignedTo) {
      await notifyLeadAssigned(ctx, {
        organizationId: lead.organizationId,
        leadId: args.leadId,
        leadTitle: lead.title,
        memberId: args.assignedTo,
        actor: userMember,
      });
      // Auto-atribuição: o sino já pula e o e-mail também.
      if (args.assignedTo !== userMember._id) await ctx.scheduler.runAfter(0, internal.email.dispatchNotification, {
        organizationId: lead.organizationId,
        recipientMemberId: args.assignedTo,
        eventType: "leadAssigned",
        templateData: {
          leadTitle: lead.title,
          value: lead.value > 0 ? `${lead.currency} ${lead.value.toLocaleString("pt-BR")}` : undefined,
          contactName: undefined,
          assignedByName: userMember.name,
          leadUrl: `${resolveAppUrl()}/app/pipeline`,
        },
      });
    }

    return null;
  },
});

// Update lead qualification
export const updateLeadQualification = mutation({
  args: {
    leadId: v.id("leads"),
    qualification: v.object({
      budget: v.optional(v.boolean()),
      authority: v.optional(v.boolean()),
      need: v.optional(v.boolean()),
      timeline: v.optional(v.boolean()),
      score: v.optional(v.number()),
    }),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const lead = await ctx.db.get(args.leadId);
    if (!lead) throw new Error("Lead not found");

    const userMember = await requireAuth(ctx, lead.organizationId);
    await assertLeadAccess(ctx, userMember, lead);
    assertCanEditRecord({ member: userMember, category: "leads", isOwn: isLeadOfMember(lead, userMember._id) });

    const now = Date.now();

    await ctx.db.patch(args.leadId, {
      qualification: args.qualification,
      lastActivityAt: now,
      updatedAt: now,
    });

    // Log audit entry
    await ctx.db.insert("auditLogs", {
      organizationId: lead.organizationId,
      entityType: "lead",
      entityId: args.leadId,
      action: "update",
      actorId: userMember._id,
      actorType: "human",
      changes: {
        before: { qualification: lead.qualification },
        after: { qualification: args.qualification },
      },
      metadata: { title: lead.title },
      description: buildAuditDescription({ action: "update", entityType: "lead", metadata: { title: lead.title }, changes: { before: { qualification: lead.qualification }, after: { qualification: args.qualification } } }),
      severity: "low",
      createdAt: now,
    });

    // Log activity
    const score = [
      args.qualification.budget,
      args.qualification.authority,
      args.qualification.need,
      args.qualification.timeline,
    ].filter(Boolean).length;

    await ctx.db.insert("activities", {
      organizationId: lead.organizationId,
      leadId: args.leadId,
      type: "qualification_update",
      actorId: userMember._id,
      actorType: userMember.type === "ai" ? "ai" : "human",
      content: `BANT qualification updated (${score}/4)`,
      metadata: { qualification: args.qualification },
      createdAt: now,
    });

    // Trigger webhooks
    await scheduleWebhookEvent(ctx, {
      organizationId: lead.organizationId,
      event: "lead.qualification_updated",
      payload: { leadId: args.leadId, qualification: args.qualification },
    });

    return null;
  },
});

// Add document to lead
export const addLeadDocument = mutation({
  args: {
    leadId: v.id("leads"),
    fileId: v.id("files"),
    title: v.optional(v.string()),
    category: v.optional(v.union(
      v.literal("contract"),
      v.literal("proposal"),
      v.literal("invoice"),
      v.literal("other")
    )),
  },
  returns: v.id("leadDocuments"),
  handler: async (ctx, args) => {
    const lead = await ctx.db.get(args.leadId);
    if (!lead) throw new Error("Lead não encontrado");

    const userMember = await requirePermission(ctx, lead.organizationId, "leads", "edit_own");
    const scope = await loadMemberScope(ctx, userMember);
    if (!(await canSeeLeadDoc(ctx, scope, lead))) throw new ConvexError(LEAD_NOT_FOUND);

    const now = Date.now();

    const file = await ctx.db.get(args.fileId);
    // O arquivo tem de ser da org do lead; o membro restrito só anexa arquivo que ele mesmo
    // enviou ou que já é deste lead (senão o anexo viraria leitura do arquivo de outra carteira).
    if (!file || file.organizationId !== lead.organizationId) throw new Error("Arquivo não encontrado");
    // Foto ou anexo de item do catálogo: só quem vê o item.
    const ofCatalog = await catalogFileVerdict(ctx, userMember, file);
    if (ofCatalog === false || (ofCatalog === null && !scope.all && file.uploadedBy !== scope.memberId && file.leadId !== lead._id)) {
      throw new Error("Arquivo não encontrado");
    }

    // O documento de um item é uma cópia: remover do lead não mexe no item.
    const fileId = await detachCatalogFile(ctx, userMember, file, { fileType: "lead_document", leadId: lead._id });

    const docId = await ctx.db.insert("leadDocuments", {
      organizationId: lead.organizationId,
      leadId: args.leadId,
      fileId,
      title: args.title,
      category: args.category,
      uploadedBy: userMember._id,
      createdAt: now,
    });

    // Activity log
    await ctx.db.insert("activities", {
      organizationId: lead.organizationId,
      leadId: args.leadId,
      type: "note",
      actorId: userMember._id,
      actorType: userMember.type === "ai" ? "ai" : "human",
      content: `Documento adicionado: ${args.title || file.name}`,
      createdAt: now,
    });

    // Audit log
    await ctx.db.insert("auditLogs", {
      organizationId: lead.organizationId,
      entityType: "lead",
      entityId: args.leadId,
      action: "update",
      actorId: userMember._id,
      actorType: userMember.type === "ai" ? "ai" : "human",
      changes: {
        after: { document: args.title || file.name, fileId },
      },
      metadata: { title: lead.title },
      description: buildAuditDescription({ action: "update", entityType: "lead", metadata: { title: lead.title }, changes: { after: { document: args.title || file.name } } }),
      severity: "low",
      createdAt: now,
    });

    // Trigger webhooks
    await scheduleWebhookEvent(ctx, {
      organizationId: lead.organizationId,
      event: "lead.updated",
      payload: { leadId: args.leadId, documentAdded: args.title || file.name },
    });

    return docId;
  },
});

// Remove document from lead
export const removeLeadDocument = mutation({
  args: {
    documentId: v.id("leadDocuments"),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const doc = await ctx.db.get(args.documentId);
    if (!doc) throw new Error("Documento não encontrado");

    const lead = await ctx.db.get(doc.leadId);
    if (!lead) throw new Error("Lead não encontrado");

    const userMember = await requirePermission(ctx, lead.organizationId, "leads", "edit_own");
    await assertLeadAccess(ctx, userMember, lead);

    const now = Date.now();

    const file = await ctx.db.get(doc.fileId);
    const fileName = file?.name || "arquivo desconhecido";

    // O blob só cai quando nenhuma outra linha de `files` o usa.
    if (file) {
      await deleteBlobIfUnreferenced(ctx, file);
      await deleteFileRow(ctx, file);
    }

    // Delete lead document entry
    await ctx.db.delete(args.documentId);

    // Activity log
    await ctx.db.insert("activities", {
      organizationId: lead.organizationId,
      leadId: doc.leadId,
      type: "note",
      actorId: userMember._id,
      actorType: userMember.type === "ai" ? "ai" : "human",
      content: `Documento removido: ${doc.title || fileName}`,
      createdAt: now,
    });

    // Audit log
    await ctx.db.insert("auditLogs", {
      organizationId: lead.organizationId,
      entityType: "lead",
      entityId: doc.leadId,
      action: "update",
      actorId: userMember._id,
      actorType: userMember.type === "ai" ? "ai" : "human",
      changes: {
        before: { document: doc.title || fileName, fileId: doc.fileId },
      },
      metadata: { title: lead.title },
      description: buildAuditDescription({ action: "update", entityType: "lead", metadata: { title: lead.title }, changes: { before: { document: doc.title || fileName } } }),
      severity: "medium",
      createdAt: now,
    });

    // Trigger webhooks
    await scheduleWebhookEvent(ctx, {
      organizationId: lead.organizationId,
      event: "lead.updated",
      payload: { leadId: doc.leadId, documentRemoved: doc.title || fileName },
    });

    return null;
  },
});

// ===== Internal functions (for HTTP API / httpAction context) =====

// Internal: Get leads for organization (no auth check)
export const internalGetLeads = internalQuery({
  args: {
    organizationId: v.id("organizations"),
    boardId: v.optional(v.id("boards")),
    stageId: v.optional(v.id("stages")),
    assignedTo: v.optional(v.id("teamMembers")),
    // Frente N (P1-7): os leads (ativos) de um contato — "procure antes de criar".
    contactId: v.optional(v.id("contacts")),
    limit: v.optional(v.number()),
    cursor: v.optional(v.string()),
    // Carteira por responsável: membro da API key. Ausente (sistema) = sem escopo.
    actorMemberId: v.optional(v.id("teamMembers")),
    // Sincronização incremental (frente M): documentos com `updatedAt >= updatedSince`, em ordem crescente, cursor próprio.
    updatedSince: v.optional(v.number()),
    // PR-E: "sem contato nosso há N dias" (exige funil/etapa). `now` = hora cheia calculada pela rota.
    noTeamContactForDays: v.optional(v.number()),
    now: v.optional(v.number()),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const limit = Math.min(args.limit ?? 200, 500);
    const cursor = parseCursor(args.cursor);
    const scope = await restActorScope(ctx, args.organizationId, args.actorMemberId);
    if (args.noTeamContactForDays !== undefined) {
      assertValidNoTeamContactDays(args.noTeamContactForDays);
      if (args.now === undefined || !isValidAttentionNow(args.now)) throw new ConvexError(NOW_INVALID);
      if (args.cursor !== undefined || args.updatedSince !== undefined || args.contactId || args.assignedTo) {
        throw new ConvexError("noTeamContactForDays não combina com cursor, updatedSince, contactId nem assignedTo");
      }
      const res = await listNoTeamContactLeadsForFunnel(ctx, scope, {
        organizationId: args.organizationId,
        boardId: args.boardId,
        stageId: args.stageId,
        days: args.noTeamContactForDays,
        now: args.now,
        limit,
      });
      // Sem paginação: um corte único (≤ 200) avisado por `truncated`; `hasMore` fica false para os laços de página.
      return {
        leads: await withLeadRelations(ctx, res.leads),
        nextCursor: null,
        hasMore: false,
        truncated: res.truncated,
        truncatedStageIds: res.truncatedStageIds,
        readCapped: res.readCapped,
      };
    }
    if (args.updatedSince !== undefined) {
      const sync = decodeSyncCursor(args.cursor);
      if (sync === "invalid") throw new ConvexError("cursor inválido para updatedSince: use o nextCursor da resposta anterior");
      const page = await pageUpdatedSince(ctx, "leads", {
        organizationId: args.organizationId,
        since: args.updatedSince,
        cursor: sync,
        limit,
        visible: scope.all ? undefined : (doc) => canSeeLeadDoc(ctx, scope, doc),
      });
      return { leads: page.items as any[], nextCursor: page.nextCursor, hasMore: page.hasMore };
    }

    if (args.contactId) {
      // Um contato tem poucos leads: lê os do contato pelo índice (teto), filtra org, arquivados, carteira e os
      // demais filtros, e pagina pela criação como o resto da rota.
      const contactId = args.contactId;
      const ofContact = (
        await ctx.db
          .query("leads")
          .withIndex("by_contact", (q) => q.eq("contactId", contactId))
          .order("desc")
          .take(CONTACT_LEADS_SCAN_CAP)
      ).filter(
        (l) =>
          l.organizationId === args.organizationId &&
          l.archivedAt === undefined &&
          (!args.boardId || l.boardId === args.boardId) &&
          (!args.stageId || l.stageId === args.stageId) &&
          (!args.assignedTo || l.assignedTo === args.assignedTo) &&
          (!cursor || l._creationTime < cursor.ts || (l._creationTime === cursor.ts && l._id < cursor.id))
      );
      const visible = scope.all ? ofContact : await filterVisibleLeads(ctx, scope, ofContact);
      const { items, nextCursor, hasMore } = paginateResults(visible, limit, buildCursorFromCreationTime);
      return { leads: await withLeadRelations(ctx, items), nextCursor, hasMore };
    }

    // Restrito: linhas só dos índices dele (como `getLeads`), nunca `take` da org + filtro.
    if (!scope.all) {
      const scoped = (
        await listScopedLeads(ctx, scope, {
          organizationId: args.organizationId,
          boardId: args.boardId,
          archived: false,
          limit: SCOPED_GET_LEADS_MAX,
        })
      )
        .filter((l) => (!args.stageId || l.stageId === args.stageId) && (!args.assignedTo || l.assignedTo === args.assignedTo))
        .sort((a, b) => b._creationTime - a._creationTime || (a._id < b._id ? 1 : -1))
        .filter(
          (l) =>
            !cursor || l._creationTime < cursor.ts || (l._creationTime === cursor.ts && l._id < cursor.id),
        );
      const { items, nextCursor, hasMore } = paginateResults(scoped, limit, buildCursorFromCreationTime);
      return { leads: await withLeadRelations(ctx, items), nextCursor, hasMore };
    }

    let query = ctx.db.query("leads").withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId));

    if (args.stageId) {
      query = ctx.db.query("leads").withIndex("by_organization_and_stage", (q) =>
        q.eq("organizationId", args.organizationId).eq("stageId", args.stageId!)
      );
    } else if (args.assignedTo) {
      query = ctx.db.query("leads").withIndex("by_organization_and_assigned", (q) =>
        q.eq("organizationId", args.organizationId).eq("assignedTo", args.assignedTo!)
      );
    } else if (args.boardId) {
      query = ctx.db.query("leads").withIndex("by_organization_and_board", (q) =>
        q.eq("organizationId", args.organizationId).eq("boardId", args.boardId!)
      );
    }

    // Over-read to detect hasMore
    const rawLeads = await query.order("desc").take(limit + 1 + (cursor ? limit * 3 : 0));

    // Exclude soft-deleted (archived) leads
    let filtered = rawLeads.filter((l) => l.archivedAt === undefined);
    if (cursor) {
      filtered = filtered.filter(
        (l) =>
          l._creationTime < cursor.ts ||
          (l._creationTime === cursor.ts && l._id < cursor.id)
      );
    }

    const { items: leads, nextCursor, hasMore } = paginateResults(
      filtered, limit, buildCursorFromCreationTime
    );

    // Batch fetch related data
    const [contactMap, stageMap, assigneeMap] = await Promise.all([
      batchGet(ctx.db, leads.map(l => l.contactId)),
      batchGet(ctx.db, leads.map(l => l.stageId)),
      batchGet(ctx.db, leads.map(l => l.assignedTo)),
    ]);
    const leadsWithData = leads.map(lead => ({
      ...lead,
      contact: lead.contactId ? contactMap.get(lead.contactId) ?? null : null,
      stage: stageMap.get(lead.stageId) ?? null,
      assignee: lead.assignedTo ? assigneeMap.get(lead.assignedTo) ?? null : null,
    }));

    return { leads: leadsWithData, nextCursor, hasMore };
  },
});

// Internal: Get lead by ID. Sem sessão de auth, mas COM guarda de org: o
// chamador (REST/runtime de IA) informa a org autenticada e um lead de outra
// org responde como inexistente (não vaza existência cross-tenant).
export const internalGetLead = internalQuery({
  args: {
    leadId: v.id("leads"),
    organizationId: v.id("organizations"),
    // Carteira por responsável: membro da API key. Fora da carteira = `null`, como lead inexistente.
    actorMemberId: v.optional(v.id("teamMembers")),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const lead = await ctx.db.get(args.leadId);
    if (!lead || lead.organizationId !== args.organizationId) return null;
    const scope = await restActorScope(ctx, args.organizationId, args.actorMemberId);
    if (!(await canSeeLeadDoc(ctx, scope, lead))) return null;

    // Get related data
    const [contact, stage, board, assignee, source] = await Promise.all([
      lead.contactId ? ctx.db.get(lead.contactId) : null,
      ctx.db.get(lead.stageId),
      ctx.db.get(lead.boardId),
      lead.assignedTo ? ctx.db.get(lead.assignedTo) : null,
      lead.sourceId ? ctx.db.get(lead.sourceId) : null,
    ]);

    return {
      ...lead,
      contact,
      stage,
      board,
      assignee,
      source,
    };
  },
});

// Internal: Get leads for a contact (most recent first)
export const internalGetLeadsByContact = internalQuery({
  args: {
    organizationId: v.id("organizations"),
    contactId: v.id("contacts"),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const leads = await ctx.db
      .query("leads")
      .withIndex("by_contact", (q) => q.eq("contactId", args.contactId))
      .order("desc")
      .take(50);

    return leads.filter((l) => l.organizationId === args.organizationId && l.archivedAt === undefined);
  },
});

// Internal: find the contact's most recent lead or create one on the default board
export const internalEnsureLeadForContact = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    contactId: v.id("contacts"),
    title: v.optional(v.string()),
    /** Número por onde a mensagem entra (carteira por responsável: lead por número). */
    channelConfigId: v.optional(v.id("channelConfigs")),
    /** Canal da conversa que vai receber (roteamento: não puxa lead atendido com essa conversa arquivada). */
    inboundChannel: v.optional(v.union(
      v.literal("whatsapp"),
      v.literal("telegram"),
      v.literal("email"),
      v.literal("webchat"),
      v.literal("internal"),
      v.literal("instagram"),
      v.literal("messenger")
    )),
    /**
     * Carteira por responsável: membro da chave da REST (`/conversations/receive`). Restrito = recebe
     * um lead que ELE vê (o mais recente visível do contato, ou o do número dele, ou um novo dele),
     * nunca o lead de outra carteira nem erro que dependa de dado alheio. Ausente/vê tudo = igual a antes.
     */
    actorMemberId: v.optional(v.id("teamMembers")),
    // Contatos fora do CRM (REST `/conversations/receive` de WhatsApp com `contactId`): telefone do contato
    // marcado em algum número da org lança `REST_RECEIVE_DISCARDED` antes de criar lead (lib/ignoredChatsGate.ts).
    privateContactsGate: v.optional(v.boolean()),
  },
  returns: v.id("leads"),
  handler: async (ctx, { channelConfigId, actorMemberId, privateContactsGate, ...args }) => {
    if (privateContactsGate) {
      const contact = await ctx.db.get(args.contactId);
      if (contact && contact.organizationId === args.organizationId) {
        await assertRestReceiveNotIgnored(ctx, { organizationId: args.organizationId, phone: contact.whatsappNumber ?? contact.phone });
      }
    }
    const scope = await restActorScope(ctx, args.organizationId, actorMemberId);
    if (!scope.all) {
      // Restrito: o número informado vale só se ele é responsável; senão o primeiro número dele.
      const ownedId =
        channelConfigId && scope.ownedChannelIds.has(channelConfigId)
          ? channelConfigId
          : (leadChannelForNewLead(scope).channelConfigId as Id<"channelConfigs"> | undefined);
      if (ownedId) {
        const own = await ctx.db.get(ownedId);
        if (own && own.organizationId === args.organizationId) {
          return await ensureLeadForContact(ctx, {
            ...args,
            portfolioChannel: { _id: own._id, ownerMemberIds: own.ownerMemberIds },
          });
        }
      }
      // Sem número dele: reaproveita o lead mais recente que ele vê; sem nenhum, cria um atribuído a ele.
      const contactLeads = await ctx.db
        .query("leads")
        .withIndex("by_contact", (q) => q.eq("contactId", args.contactId))
        .order("desc")
        .take(50);
      for (const lead of contactLeads) {
        if (lead.organizationId === args.organizationId && (await canSeeLeadDoc(ctx, scope, lead))) return lead._id;
      }
      return await ensureLeadForContact(ctx, { ...args, forceNewAssignedTo: scope.memberId });
    }
    const config = channelConfigId ? await ctx.db.get(channelConfigId) : null;
    const portfolioChannel =
      config && config.organizationId === args.organizationId
        ? { _id: config._id, ownerMemberIds: config.ownerMemberIds }
        : undefined;
    return await ensureLeadForContact(ctx, { ...args, portfolioChannel });
  },
});

/**
 * Carteira por responsável: o membro da chave vê a org inteira? Usada pelas rotas da REST que expõem
 * dado da org toda (`/audit-logs`): restrito = falso (a rota devolve a página vazia). Ator inexistente
 * ou de outra org = falso (fail-closed). Não é lista de lead: só decide o escopo.
 */
export const internalActorSeesWholeOrg = internalQuery({
  args: { organizationId: v.id("organizations"), actorMemberId: v.id("teamMembers") },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    try {
      return (await restActorScope(ctx, args.organizationId, args.actorMemberId)).all;
    } catch {
      return false;
    }
  },
});

// Internal: Create lead (accepts teamMemberId instead of auth)
export const internalCreateLead = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    title: v.string(),
    contactId: v.optional(v.id("contacts")),
    boardId: v.id("boards"),
    stageId: v.optional(v.id("stages")),
    assignedTo: v.optional(v.id("teamMembers")),
    value: v.optional(v.number()),
    currency: v.optional(v.string()),
    priority: v.optional(v.union(v.literal("low"), v.literal("medium"), v.literal("high"), v.literal("urgent"))),
    temperature: v.optional(v.union(v.literal("cold"), v.literal("warm"), v.literal("hot"))),
    sourceId: v.optional(v.id("leadSources")),
    tags: v.optional(v.array(v.string())),
    customFields: v.optional(v.record(v.string(), v.any())),
    teamMemberId: v.id("teamMembers"),
    /**
     * Carteira por responsável: entrada de SISTEMA (`POST /inbound/lead`, formulário público). O
     * membro segue como autor (activity/audit), mas a carteira dele NÃO limita o lead: a captura
     * nunca se perde porque o cliente já é de outra carteira. Só essas duas portas passam `true`
     * (`memberScopeEdgeFixesC.test.ts` varre o código); nenhuma rota de leitura/escrita de membro.
     */
    systemIngest: v.optional(v.boolean()),
    /**
     * REST `POST /leads/create` (frente N): permissões EFETIVAS da chave (chave ∩ membro). Com `assignedTo` de
     * OUTRO membro vale "próprio × de todos" (`lib/recordAccess.ts`): criar o lead já na mão de um colega é
     * escrever em registro de outro. Ausente = como antes (captura, app).
     */
    actorPermissions: v.optional(permissionsValidator),
  },
  returns: v.id("leads"),
  handler: async (ctx, args) => {
    const teamMember = await ctx.db.get(args.teamMemberId);
    if (!teamMember) throw new Error("Team member not found");
    if (args.actorPermissions !== undefined) {
      assertCanEditRecord({
        member: teamMember,
        permissions: args.actorPermissions as Permissions,
        category: "leads",
        isOwn: args.assignedTo === undefined || args.assignedTo === teamMember._id,
      });
    }
    // Guardas de org: ator e board têm de pertencer à org informada
    if (teamMember.organizationId !== args.organizationId) {
      throw new Error("Membro não pertence a esta organização");
    }
    const board = await ctx.db.get(args.boardId);
    if (!board || board.organizationId !== args.organizationId) {
      throw new Error("Board não pertence a esta organização");
    }

    // Get default stage if not provided
    let stageId = args.stageId;
    if (!stageId) {
      const stages = await ctx.db
        .query("stages")
        .withIndex("by_board_and_order", (q) => q.eq("boardId", args.boardId))
        .collect();
      stageId = stages[0]?._id;
      if (!stageId) throw new Error("No stages found for board");
    }
    // A etapa tem de ser do funil informado (e portanto da org) — antes uma
    // etapa de outro funil/org entrava gravada no lead.
    const initialStage = await ctx.db.get(stageId);
    if (
      !initialStage ||
      initialStage.boardId !== args.boardId ||
      initialStage.organizationId !== args.organizationId
    ) {
      throw new Error("Estágio não pertence ao funil informado");
    }

    // Carteira por responsável (espelho de `createLead`): o restrito cria para ele mesmo e só sobre
    // contato da carteira dele; sem `assignedTo` o lead nasce no número dele. IA/admin/módulo off: igual a antes.
    const scope = args.systemIngest ? SCOPE_ALL : await loadMemberScope(ctx, teamMember);
    assertScopedAssignee(scope, args.assignedTo);
    await assertScopedContact(ctx, scope, args.contactId);
    const ownChannel = args.assignedTo === undefined ? leadChannelForNewLead(scope) : {};
    const assignedTo =
      scope.all || ownChannel.channelConfigId ? args.assignedTo : (args.assignedTo ?? scope.memberId);

    if (assignedTo) await assertAssignableMember(ctx, args.organizationId, assignedTo);

    const now = Date.now();
    const org = await ctx.db.get(args.organizationId);
    // PR1: criação por integração (formulário, captura universal) para contato
    // marcado fora do comercial nasce arquivada (âncora, fora do funil).
    const contactForLead = args.contactId ? await ctx.db.get(args.contactId) : null;
    const archivePatch =
      contactForLead && contactForLead.organizationId === args.organizationId
        ? autoLeadArchivePatch(contactForLead.relation, now)
        : {};

    const leadId = await ctx.db.insert("leads", {
      organizationId: args.organizationId,
      title: args.title,
      contactId: args.contactId,
      boardId: args.boardId,
      stageId,
      assignedTo,
      ...ownChannel,
      value: args.value || 0,
      currency: args.currency || org?.settings.currency || "USD",
      priority: args.priority || "medium",
      temperature: args.temperature || "cold",
      sourceId: args.sourceId,
      tags: args.tags || [],
      customFields: args.customFields || {},
      conversationStatus: "new",
      ...archivePatch,
      ...leadCreationStagePatch(initialStage, now),
      lastActivityAt: now,
      createdAt: now,
      updatedAt: now,
    });
    await bumpLeadCreated(ctx, { organizationId: args.organizationId, sourceId: args.sourceId, at: now });

    // Log audit entry
    await ctx.db.insert("auditLogs", {
      organizationId: args.organizationId,
      entityType: "lead",
      entityId: leadId,
      action: "create",
      actorId: teamMember._id,
      actorType: teamMember.type === "ai" ? "ai" : "human",
      metadata: { title: args.title, contactId: args.contactId },
      description: buildAuditDescription({ action: "create", entityType: "lead", metadata: { title: args.title, contactId: args.contactId } }),
      severity: "medium",
      createdAt: now,
    });

    // Log activity
    await ctx.db.insert("activities", {
      organizationId: args.organizationId,
      leadId,
      type: "created",
      actorId: teamMember._id,
      actorType: teamMember.type === "ai" ? "ai" : "human",
      content: `Lead "${args.title}" created`,
      createdAt: now,
    });

    // Trigger webhooks
    await scheduleWebhookEvent(ctx, {
      organizationId: args.organizationId,
      event: "lead.created",
      payload: { leadId, title: args.title, contactId: args.contactId, boardId: args.boardId, stageId },
    });

    return leadId;
  },
});

// Internal: Update lead (accepts teamMemberId instead of auth)
export const internalUpdateLead = internalMutation({
  args: {
    leadId: v.id("leads"),
    title: v.optional(v.string()),
    value: v.optional(v.number()),
    priority: v.optional(v.union(v.literal("low"), v.literal("medium"), v.literal("high"), v.literal("urgent"))),
    temperature: v.optional(v.union(v.literal("cold"), v.literal("warm"), v.literal("hot"))),
    tags: v.optional(v.array(v.string())),
    customFields: v.optional(v.record(v.string(), v.any())),
    sourceId: v.optional(v.id("leadSources")),
    // BANT pela REST/MCP (antes descartado pela rota com `success: true`). `score` é recalculado aqui.
    qualification: v.optional(v.object({
      budget: v.optional(v.boolean()),
      authority: v.optional(v.boolean()),
      need: v.optional(v.boolean()),
      timeline: v.optional(v.boolean()),
      score: v.optional(v.number()),
    })),
    // `qualification: null` na REST: apaga a qualificação BANT gravada (frente N, N9).
    clearQualification: v.optional(v.boolean()),
    teamMemberId: v.id("teamMembers"),
    /** REST: permissões EFETIVAS da chave (interseção chave ∩ membro). Ausente = as do membro. */
    actorPermissions: v.optional(permissionsValidator),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const teamMember = await ctx.db.get(args.teamMemberId);
    if (!teamMember) throw new Error("Team member not found");

    const lead = await ctx.db.get(args.leadId);
    if (!lead) throw new Error("Lead not found");
    // Guarda de org: o ator tem de pertencer à org do lead
    if (teamMember.organizationId !== lead.organizationId) {
      throw new Error("Membro não pertence à organização do lead");
    }
    // Carteira por responsável: lead fora dela responde como inexistente.
    const scope = await loadMemberScope(ctx, teamMember);
    if (!(await canSeeLeadDoc(ctx, scope, lead))) throw new Error("Lead not found");
    assertCanEditRecord({ member: teamMember, permissions: args.actorPermissions as Permissions | undefined, category: "leads", isOwn: isLeadOfMember(lead, teamMember._id) });

    const now = Date.now();
    const changes: Record<string, any> = {};
    const before: Record<string, any> = {};

    if (args.title !== undefined && args.title !== lead.title) {
      changes.title = args.title;
      before.title = lead.title;
    }
    if (args.value !== undefined && args.value !== lead.value) {
      changes.value = args.value;
      before.value = lead.value;
    }
    if (args.priority !== undefined && args.priority !== lead.priority) {
      changes.priority = args.priority;
      before.priority = lead.priority;
    }
    if (args.temperature !== undefined && args.temperature !== lead.temperature) {
      changes.temperature = args.temperature;
      before.temperature = lead.temperature;
    }
    if (args.tags !== undefined) {
      changes.tags = args.tags;
      before.tags = lead.tags;
    }
    if (args.customFields !== undefined) {
      changes.customFields = args.customFields;
      before.customFields = lead.customFields;
    }
    if (args.sourceId !== undefined) {
      changes.sourceId = args.sourceId;
      before.sourceId = lead.sourceId;
    }
    if (args.qualification !== undefined) {
      const q = args.qualification;
      const score = [q.budget, q.authority, q.need, q.timeline].filter(Boolean).length;
      const cur = lead.qualification;
      // BANT idêntico ao gravado (mesmos 4 campos e o mesmo score): não é mudança — sem
      // atividade, auditoria nem webhook (o agente costuma reenviar o lead inteiro).
      const same =
        cur !== undefined &&
        cur.budget === q.budget &&
        cur.authority === q.authority &&
        cur.need === q.need &&
        cur.timeline === q.timeline &&
        cur.score === score;
      if (!same) {
        changes.qualification = { ...q, score };
        before.qualification = lead.qualification;
      }
    } else if (args.clearQualification && lead.qualification !== undefined) {
      // `undefined` no patch remove o campo.
      changes.qualification = undefined;
      before.qualification = lead.qualification;
    }

    if (Object.keys(changes).length === 0) return null;

    await ctx.db.patch(args.leadId, {
      ...changes,
      lastActivityAt: now,
      updatedAt: now,
    });
    // Lead trocou de contato: o espelho do tipo de contato nas conversas segue o novo.
    if ("contactId" in changes) await resyncLeadContactRelationMirror(ctx, args.leadId);

    // Log audit entry
    await ctx.db.insert("auditLogs", {
      organizationId: lead.organizationId,
      entityType: "lead",
      entityId: args.leadId,
      action: "update",
      actorId: teamMember._id,
      actorType: teamMember.type === "ai" ? "ai" : "human",
      changes: { before, after: changes },
      metadata: { title: lead.title },
      description: buildAuditDescription({ action: "update", entityType: "lead", metadata: { title: lead.title }, changes: { before, after: changes } }),
      severity: "low",
      createdAt: now,
    });

    // Trigger webhooks — só BANT dispara só `lead.qualification_updated`, como `updateLeadQualification` no app.
    if (Object.keys(changes).some((k) => k !== "qualification")) {
      await scheduleWebhookEvent(ctx, {
        organizationId: lead.organizationId,
        event: "lead.updated",
        payload: { leadId: args.leadId, changes },
      });
    }

    // BANT: mesma linha do tempo e mesmo evento de `updateLeadQualification` (app).
    if (changes.qualification) {
      await ctx.db.insert("activities", {
        organizationId: lead.organizationId,
        leadId: args.leadId,
        type: "qualification_update",
        actorId: teamMember._id,
        actorType: teamMember.type === "ai" ? "ai" : "human",
        content: `BANT qualification updated (${changes.qualification.score}/4)`,
        metadata: { qualification: changes.qualification },
        createdAt: now,
      });
      await scheduleWebhookEvent(ctx, {
        organizationId: lead.organizationId,
        event: "lead.qualification_updated",
        payload: { leadId: args.leadId, qualification: changes.qualification },
      });
    } else if ("qualification" in changes) {
      // `qualification: null` apagou a qualificação: mesma linha do tempo e o mesmo evento, com `null`.
      await ctx.db.insert("activities", {
        organizationId: lead.organizationId,
        leadId: args.leadId,
        type: "qualification_update",
        actorId: teamMember._id,
        actorType: teamMember.type === "ai" ? "ai" : "human",
        content: "BANT qualification cleared",
        createdAt: now,
      });
      await scheduleWebhookEvent(ctx, {
        organizationId: lead.organizationId,
        event: "lead.qualification_updated",
        payload: { leadId: args.leadId, qualification: null },
      });
    }

    return null;
  },
});

// Internal: Delete lead (accepts teamMemberId instead of auth)
export const internalDeleteLead = internalMutation({
  args: {
    leadId: v.id("leads"),
    teamMemberId: v.id("teamMembers"),
    deleteContact: v.optional(v.boolean()),
    /** REST: a chave usada vai para a auditoria da exclusão (P2-3). */
    apiKeyId: v.optional(v.id("apiKeys")),
    /** REST: `actsAs` da chave (agente não exclui o lead de uma pessoa). */
    apiKeyActsAs: v.optional(v.union(v.literal("agent"), v.literal("person"))),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const teamMember = await ctx.db.get(args.teamMemberId);
    if (!teamMember) throw new Error("Team member not found");

    const lead = await ctx.db.get(args.leadId);
    if (!lead) throw new Error("Lead not found");
    // Guarda de org: o ator tem de pertencer à org do lead
    if (teamMember.organizationId !== lead.organizationId) {
      throw new Error("Membro não pertence à organização do lead");
    }
    // Carteira por responsável: lead fora dela responde como inexistente.
    const scope = await loadMemberScope(ctx, teamMember);
    if (!(await canSeeLeadDoc(ctx, scope, lead))) throw new Error("Lead not found");
    await assertAgentMayDeleteLead(ctx, teamMember, lead, isRestAgent(teamMember, args.apiKeyActsAs));

    const { deletedContactId } = await hardDeleteLead(ctx, {
      lead,
      actorId: teamMember._id,
      actorType: teamMember.type === "ai" ? "ai" : "human",
      deleteContact: args.deleteContact,
      ...(args.apiKeyId ? { extraMetadata: { apiKeyId: args.apiKeyId } } : {}),
    });

    await scheduleLeadCascade(ctx, {
      organizationId: lead.organizationId,
      leadIds: [args.leadId],
      contactIds: deletedContactId ? [deletedContactId] : [],
    });

    return null;
  },
});

// Internal: Move lead to stage (accepts teamMemberId instead of auth).
// Porta da REST `POST /api/v1/leads/move-stage` e do MCP `crm_move_lead`:
// ator "api" no audit/activity/webhook.
export const internalMoveLeadToStage = internalMutation({
  args: {
    leadId: v.id("leads"),
    stageId: v.id("stages"),
    teamMemberId: v.id("teamMembers"),
    closedReason: v.optional(v.string()),
    finalValue: v.optional(v.number()),
    /** REST: permissões EFETIVAS da chave (interseção chave ∩ membro). Ausente = as do membro. */
    actorPermissions: v.optional(permissionsValidator),
    /** REST: `actsAs` da chave. Agente não fecha o lead que está com uma pessoa (`lib/restAgentOwnership.ts`). */
    apiKeyActsAs: v.optional(v.union(v.literal("agent"), v.literal("person"))),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const teamMember = await ctx.db.get(args.teamMemberId);
    if (!teamMember) throw new Error("Team member not found");

    const lead = await ctx.db.get(args.leadId);
    if (!lead) throw new Error("Lead not found");
    // Carteira por responsável: lead fora dela responde como inexistente (antes de qualquer outra checagem).
    if (lead.organizationId === teamMember.organizationId) {
      const scope = await loadMemberScope(ctx, teamMember);
      if (!(await canSeeLeadDoc(ctx, scope, lead))) throw new Error("Lead not found");
    }
    // Camada 1 (assertAgentCan): RBAC do ator + org do ator == org do lead.
    // Vale para qualquer chamador desta internal (REST, runtime de IA).
    await assertAgentCan(ctx, args.teamMemberId, "leads", "edit_own", lead);
    assertCanEditRecord({ member: teamMember, permissions: args.actorPermissions as Permissions | undefined, category: "leads", isOwn: isLeadOfMember(lead, teamMember._id) });
    if (args.finalValue !== undefined && (!Number.isFinite(args.finalValue) || args.finalValue < 0)) {
      throw new Error("finalValue inválido");
    }

    await assertAgentMayCloseLead(ctx, teamMember, lead, args.stageId, isRestAgent(teamMember, args.apiKeyActsAs));

    await moveLeadToStageCore(ctx, {
      lead,
      newStageId: args.stageId,
      actor: { type: "api", memberId: teamMember._id },
      closedReason: sanitizeCloseReason(args.closedReason) || undefined,
      finalValue: args.finalValue,
      metadata: { via: "api" },
    });

    return null;
  },
});

// Internal: Assign lead (accepts teamMemberId instead of auth)
export const internalAssignLead = internalMutation({
  args: {
    leadId: v.id("leads"),
    assignedTo: v.optional(v.id("teamMembers")),
    teamMemberId: v.id("teamMembers"),
    /** REST: permissões EFETIVAS da chave (interseção chave ∩ membro). Ausente = as do membro. */
    actorPermissions: v.optional(permissionsValidator),
    /** REST: `actsAs` da chave. Agente não tira o lead de uma pessoa (`lib/restAgentOwnership.ts`). */
    apiKeyActsAs: v.optional(v.union(v.literal("agent"), v.literal("person"))),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const teamMember = await ctx.db.get(args.teamMemberId);
    if (!teamMember) throw new Error("Team member not found");

    const lead = await ctx.db.get(args.leadId);
    if (!lead) throw new Error("Lead not found");
    // Guardas de org: ator e novo responsável na org do lead
    if (teamMember.organizationId !== lead.organizationId) {
      throw new Error("Membro não pertence à organização do lead");
    }
    // Carteira por responsável: lead fora dela responde como inexistente.
    const scope = await loadMemberScope(ctx, teamMember);
    if (!(await canSeeLeadDoc(ctx, scope, lead))) throw new Error("Lead not found");
    assertCanEditRecord({ member: teamMember, permissions: args.actorPermissions as Permissions | undefined, category: "leads", isOwn: isLeadOfMember(lead, teamMember._id) });

    const oldAssignedTo = lead.assignedTo;
    const now = Date.now();

    // Reatribuir ao MESMO responsável é no-op — inclusive quando ele foi
    // removido depois: o painel ainda o lista como atual, e clicar nele não
    // pode virar erro "removido".
    if (args.assignedTo === lead.assignedTo) return null;
    await assertAgentMayReassignLead(ctx, teamMember, lead, isRestAgent(teamMember, args.apiKeyActsAs));
    assertScopedAssignee(scope, args.assignedTo);

    // Responsável tem que ser da MESMA org do lead (senão a notificação levava
    // o título do lead para fora) e não pode ter sido removido.
    const newAssignee = args.assignedTo
      ? await assertAssignableMember(ctx, lead.organizationId, args.assignedTo)
      : null;

    await ctx.db.patch(args.leadId, {
      assignedTo: args.assignedTo,
      lastActivityAt: now,
      updatedAt: now,
    });

    // Log audit entry
    await ctx.db.insert("auditLogs", {
      organizationId: lead.organizationId,
      entityType: "lead",
      entityId: args.leadId,
      action: "assign",
      actorId: teamMember._id,
      actorType: teamMember.type === "ai" ? "ai" : "human",
      changes: {
        before: { assignedTo: oldAssignedTo },
        after: { assignedTo: args.assignedTo },
      },
      metadata: { title: lead.title, assigneeName: newAssignee?.name },
      description: buildAuditDescription({ action: "assign", entityType: "lead", metadata: { title: lead.title, assigneeName: newAssignee?.name }, changes: { before: { assignedTo: oldAssignedTo }, after: { assignedTo: args.assignedTo } } }),
      severity: "medium",
      createdAt: now,
    });

    // Log activity
    await ctx.db.insert("activities", {
      organizationId: lead.organizationId,
      leadId: args.leadId,
      type: "assignment",
      actorId: teamMember._id,
      actorType: teamMember.type === "ai" ? "ai" : "human",
      content: newAssignee ? `Assigned to ${newAssignee.name}` : "Unassigned",
      metadata: { oldAssignedTo, newAssignedTo: args.assignedTo },
      createdAt: now,
    });

    // Trigger webhooks
    await scheduleWebhookEvent(ctx, {
      organizationId: lead.organizationId,
      event: "lead.assigned",
      payload: { leadId: args.leadId, oldAssignedTo, newAssignedTo: args.assignedTo },
    });

    // B2 (review): o dono anterior não fica com avisos das conversas do lead.
    await resolveLeadReassignedNotifications(ctx, {
      lead,
      previousOwnerId: oldAssignedTo,
      nextOwnerId: args.assignedTo,
      resolvedByMemberId: teamMember._id,
    });

    // Sino (B2) + e-mail
    if (args.assignedTo) {
      await notifyLeadAssigned(ctx, {
        organizationId: lead.organizationId,
        leadId: args.leadId,
        leadTitle: lead.title,
        memberId: args.assignedTo,
        actor: teamMember,
      });
      // Auto-atribuição: o sino já pula e o e-mail também.
      if (args.assignedTo !== teamMember._id) await ctx.scheduler.runAfter(0, internal.email.dispatchNotification, {
        organizationId: lead.organizationId,
        recipientMemberId: args.assignedTo,
        eventType: "leadAssigned",
        templateData: {
          leadTitle: lead.title,
          value: lead.value > 0 ? `${lead.currency} ${lead.value.toLocaleString("pt-BR")}` : undefined,
          contactName: undefined,
          assignedByName: teamMember.name,
          leadUrl: `${resolveAppUrl()}/app/pipeline`,
        },
      });
    }

    return null;
  },
});

// ===== Bulk mutations (list view + bulk operations) =====

// Bulk move leads to a stage
export const bulkMoveLeads = mutation({
  args: {
    organizationId: v.id("organizations"),
    leadIds: v.array(v.id("leads")),
    stageId: v.id("stages"),
  },
  returns: v.object({
    moved: v.number(),
    skipped: v.number(),
    skippedByReason: v.object({
      /** O membro só altera os próprios leads e este é de colega. */
      notAllowed: v.number(),
      archived: v.number(),
      sameStage: v.number(),
      otherBoard: v.number(),
      /** Inexistente, de outra organização ou fora da carteira (sem distinguir). */
      notFound: v.number(),
    }),
  }),
  handler: async (ctx, args) => {
    const userMember = await requirePermission(ctx, args.organizationId, "leads", "edit_own");

    const newStage = await ctx.db.get(args.stageId);
    if (!newStage || newStage.organizationId !== args.organizationId) {
      throw new Error("Stage not found");
    }

    const now = Date.now();
    let moved = 0;
    const skippedByReason = { notAllowed: 0, archived: 0, sameStage: 0, otherBoard: 0, notFound: 0 };
    const scope = await loadMemberScope(ctx, userMember);
    const permissions = memberPermissions(userMember);

    for (const leadId of args.leadIds) {
      const lead = await ctx.db.get(leadId);
      // Carteira por responsável: fora da carteira = pulado, como o lead de outra org.
      if (!lead || lead.organizationId !== args.organizationId || !(await canSeeLeadDoc(ctx, scope, lead))) {
        skippedByReason.notFound += 1;
        continue;
      }
      // "Próprio × de colega": a mesma regra de `moveLeadToStage`, sem derrubar o lote.
      const verdict = recordEditVerdict({
        member: userMember,
        permissions,
        category: "leads",
        isOwn: isLeadOfMember(lead, userMember._id),
      });
      if (!verdict.ok) {
        skippedByReason.notAllowed += 1;
        continue;
      }
      if (lead.archivedAt !== undefined) {
        skippedByReason.archived += 1;
        continue;
      }
      if (lead.boardId !== newStage.boardId) {
        skippedByReason.otherBoard += 1;
        continue;
      }
      if (lead.stageId === args.stageId) {
        skippedByReason.sameStage += 1;
        continue;
      }

      // Porta única: um audit + uma activity + um webhook POR LEAD (e
      // lead.won/lead.lost uma vez por fechamento), sem motivo/valor.
      const result = await moveLeadToStageCore(ctx, {
        lead,
        newStage,
        newStageId: args.stageId,
        actor: actorFromMember(userMember),
        metadata: { bulk: true },
        now,
      });
      if (result.moved) moved += 1;
      else skippedByReason.sameStage += 1;
    }

    const skipped = Object.values(skippedByReason).reduce((sum, n) => sum + n, 0);
    return { moved, skipped, skippedByReason };
  },
});

// Bulk assign (or unassign) leads
export const bulkAssignLeads = mutation({
  args: {
    organizationId: v.id("organizations"),
    leadIds: v.array(v.id("leads")),
    assignedTo: v.optional(v.id("teamMembers")),
  },
  returns: v.object({ updated: v.number() }),
  handler: async (ctx, args) => {
    const userMember = await requirePermission(ctx, args.organizationId, "leads", "edit_own");

    // Carteira por responsável: o restrito só atribui a ele mesmo ou tira o responsável.
    const scope = await loadMemberScope(ctx, userMember);
    assertScopedAssignee(scope, args.assignedTo);

    const now = Date.now();
    const newAssignee = args.assignedTo
      ? await assertAssignableMember(ctx, args.organizationId, args.assignedTo)
      : null;
    let updated = 0;

    for (const leadId of args.leadIds) {
      const lead = await ctx.db.get(leadId);
      if (!lead || lead.organizationId !== args.organizationId) continue;
      if (!(await canSeeLeadDoc(ctx, scope, lead))) continue;
      if (lead.assignedTo === args.assignedTo) continue;

      const oldAssignedTo = lead.assignedTo;

      await ctx.db.patch(leadId, {
        assignedTo: args.assignedTo,
        lastActivityAt: now,
        updatedAt: now,
      });

      // Audit log
      await ctx.db.insert("auditLogs", {
        organizationId: lead.organizationId,
        entityType: "lead",
        entityId: leadId,
        action: "assign",
        actorId: userMember._id,
        actorType: userMember.type === "ai" ? "ai" : "human",
        changes: {
          before: { assignedTo: oldAssignedTo },
          after: { assignedTo: args.assignedTo },
        },
        metadata: { title: lead.title, assigneeName: newAssignee?.name },
        description: buildAuditDescription({ action: "assign", entityType: "lead", metadata: { title: lead.title, assigneeName: newAssignee?.name }, changes: { before: { assignedTo: oldAssignedTo }, after: { assignedTo: args.assignedTo } } }),
        severity: "medium",
        createdAt: now,
      });

      // Activity log
      await ctx.db.insert("activities", {
        organizationId: lead.organizationId,
        leadId,
        type: "assignment",
        actorId: userMember._id,
        actorType: userMember.type === "ai" ? "ai" : "human",
        content: newAssignee ? `Assigned to ${newAssignee.name}` : "Unassigned",
        metadata: { oldAssignedTo, newAssignedTo: args.assignedTo },
        createdAt: now,
      });

      // Trigger webhooks
      await scheduleWebhookEvent(ctx, {
        organizationId: lead.organizationId,
        event: "lead.assigned",
        payload: { leadId, oldAssignedTo, newAssignedTo: args.assignedTo },
      });

      updated += 1;
    }

    return { updated };
  },
});

// Bulk add tags (union-merge, no duplicates)
export const bulkAddTags = mutation({
  args: {
    organizationId: v.id("organizations"),
    leadIds: v.array(v.id("leads")),
    tags: v.array(v.string()),
  },
  returns: v.object({ updated: v.number() }),
  handler: async (ctx, args) => {
    const userMember = await requirePermission(ctx, args.organizationId, "leads", "edit_own");

    const now = Date.now();
    const scope = await loadMemberScope(ctx, userMember);
    let updated = 0;

    for (const leadId of args.leadIds) {
      const lead = await ctx.db.get(leadId);
      if (!lead || lead.organizationId !== args.organizationId) continue;
      if (!(await canSeeLeadDoc(ctx, scope, lead))) continue;

      const existing = lead.tags ?? [];
      const merged = Array.from(new Set([...existing, ...args.tags]));
      // Only count/patch when something actually changed
      if (merged.length === existing.length) continue;

      await ctx.db.patch(leadId, {
        tags: merged,
        lastActivityAt: now,
        updatedAt: now,
      });

      // Audit log (mirror updateLead: audit + webhook, no activity)
      await ctx.db.insert("auditLogs", {
        organizationId: lead.organizationId,
        entityType: "lead",
        entityId: leadId,
        action: "update",
        actorId: userMember._id,
        actorType: userMember.type === "ai" ? "ai" : "human",
        changes: { before: { tags: existing }, after: { tags: merged } },
        metadata: { title: lead.title },
        description: buildAuditDescription({ action: "update", entityType: "lead", metadata: { title: lead.title }, changes: { before: { tags: existing }, after: { tags: merged } } }),
        severity: "low",
        createdAt: now,
      });

      // Trigger webhooks
      await scheduleWebhookEvent(ctx, {
        organizationId: lead.organizationId,
        event: "lead.updated",
        payload: { leadId, changes: { tags: merged } },
      });

      updated += 1;
    }

    return { updated };
  },
});

// Bulk remove tags
export const bulkRemoveTags = mutation({
  args: {
    organizationId: v.id("organizations"),
    leadIds: v.array(v.id("leads")),
    tags: v.array(v.string()),
  },
  returns: v.object({ updated: v.number() }),
  handler: async (ctx, args) => {
    const userMember = await requirePermission(ctx, args.organizationId, "leads", "edit_own");

    const now = Date.now();
    const scope = await loadMemberScope(ctx, userMember);
    const removeSet = new Set(args.tags);
    let updated = 0;

    for (const leadId of args.leadIds) {
      const lead = await ctx.db.get(leadId);
      if (!lead || lead.organizationId !== args.organizationId) continue;
      if (!(await canSeeLeadDoc(ctx, scope, lead))) continue;

      const existing = lead.tags ?? [];
      const filtered = existing.filter((t) => !removeSet.has(t));
      // Only count/patch when something actually changed
      if (filtered.length === existing.length) continue;

      await ctx.db.patch(leadId, {
        tags: filtered,
        lastActivityAt: now,
        updatedAt: now,
      });

      // Audit log (mirror updateLead: audit + webhook, no activity)
      await ctx.db.insert("auditLogs", {
        organizationId: lead.organizationId,
        entityType: "lead",
        entityId: leadId,
        action: "update",
        actorId: userMember._id,
        actorType: userMember.type === "ai" ? "ai" : "human",
        changes: { before: { tags: existing }, after: { tags: filtered } },
        metadata: { title: lead.title },
        description: buildAuditDescription({ action: "update", entityType: "lead", metadata: { title: lead.title }, changes: { before: { tags: existing }, after: { tags: filtered } } }),
        severity: "low",
        createdAt: now,
      });

      // Trigger webhooks
      await scheduleWebhookEvent(ctx, {
        organizationId: lead.organizationId,
        event: "lead.updated",
        payload: { leadId, changes: { tags: filtered } },
      });

      updated += 1;
    }

    return { updated };
  },
});

// Bulk archive / unarchive leads (soft-delete)
export const bulkArchiveLeads = mutation({
  args: {
    organizationId: v.id("organizations"),
    leadIds: v.array(v.id("leads")),
    archived: v.boolean(),
  },
  returns: v.object({ updated: v.number() }),
  handler: async (ctx, args) => {
    const userMember = await requirePermission(ctx, args.organizationId, "leads", "edit_own");

    const now = Date.now();
    const scope = await loadMemberScope(ctx, userMember);
    let updated = 0;

    for (const leadId of args.leadIds) {
      const lead = await ctx.db.get(leadId);
      if (!lead || lead.organizationId !== args.organizationId) continue;
      if (!(await canSeeLeadDoc(ctx, scope, lead))) continue;

      // Núcleo compartilhado com a porta do tipo de contato (lib/leadArchive.ts):
      // patch, follow-ups cancelados, audit, activity e webhook.
      const changed = await setLeadArchivedCore(ctx, {
        lead,
        archived: args.archived,
        actor: { id: userMember._id, type: userMember.type === "ai" ? "ai" : "human" },
        now,
      });
      if (!changed) continue;

      updated += 1;
    }

    return { updated };
  },
});

// ===== Ops: backfill de fechamento/etapa (T03) =====

const BACKFILL_PAGE_SIZE = 200;

/**
 * Ops (sem UI): leads em etapa de ganho/perda sem `closedAt` ganham
 * `closedAt = updatedAt ?? _creationTime` + `closedType` pela flag da etapa,
 * e todo lead sem `stageEnteredAt` ganha `updatedAt ?? _creationTime` (no
 * mesmo passe). `dryRun` (default TRUE) lê UMA página e não escreve nada —
 * repita com o `cursor` devolvido para ver o resto; o real se reagenda sozinho
 * até o fim. Sem side effects por lead (é correção de dado, não mudança de
 * etapa: nenhum audit/webhook won/lost retroativo).
 *
 *   npx convex run leads:internalBackfillClosedAt '{"dryRun":true}'
 *   npx convex run leads:internalBackfillClosedAt '{"dryRun":false}'
 */
export const internalBackfillClosedAt = internalMutation({
  args: {
    dryRun: v.optional(v.boolean()),
    cursor: v.optional(v.union(v.string(), v.null())),
    organizationId: v.optional(v.id("organizations")),
  },
  returns: v.object({
    dryRun: v.boolean(),
    scanned: v.number(),
    closedFixed: v.number(),
    stageEnteredFixed: v.number(),
    openWithCloseFields: v.number(),
    isDone: v.boolean(),
    continueCursor: v.union(v.string(), v.null()),
    scheduledNext: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun !== false;
    const paginationOpts = { numItems: BACKFILL_PAGE_SIZE, cursor: args.cursor ?? null };
    const page = args.organizationId
      ? await ctx.db
          .query("leads")
          .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId!))
          .paginate(paginationOpts)
      : await ctx.db.query("leads").paginate(paginationOpts);

    const stageCache = new Map<string, { isClosedWon?: boolean; isClosedLost?: boolean } | null>();
    let closedFixed = 0;
    let stageEnteredFixed = 0;
    let openWithCloseFields = 0;
    for (const lead of page.page) {
      let stage = stageCache.get(lead.stageId);
      if (stage === undefined) {
        const doc = await ctx.db.get(lead.stageId);
        stage = doc ? { isClosedWon: doc.isClosedWon, isClosedLost: doc.isClosedLost } : null;
        stageCache.set(lead.stageId, stage);
      }
      const plan = backfillPatchForLead(lead, stage);
      if (plan.fixedClosed) closedFixed++;
      if (plan.fixedStageEntered) stageEnteredFixed++;
      if (plan.openWithCloseFields) openWithCloseFields++;
      if (!dryRun && Object.keys(plan.patch).length > 0) {
        await ctx.db.patch(lead._id, plan.patch);
      }
    }

    const continueCursor = page.isDone ? null : page.continueCursor;
    let scheduledNext = false;
    if (!dryRun && !page.isDone) {
      await ctx.scheduler.runAfter(0, internal.leads.internalBackfillClosedAt, {
        dryRun: false,
        cursor: page.continueCursor,
        ...(args.organizationId ? { organizationId: args.organizationId } : {}),
      });
      scheduledNext = true;
    }

    return {
      dryRun,
      scanned: page.page.length,
      closedFixed,
      stageEnteredFixed,
      openWithCloseFields,
      isDone: page.isDone,
      continueCursor,
      scheduledNext,
    };
  },
});
