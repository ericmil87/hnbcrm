import { v } from "convex/values";
import { query, internalQuery, type QueryCtx } from "./_generated/server";
import { requireAuth } from "./lib/auth";
import { loadMemberScope } from "./lib/memberScopeDb";
import { hasPermission, resolvePermissions, type Permissions, type Role } from "./lib/permissions";
import { batchGet } from "./lib/batchGet";
import { parseCursor, buildCursorFromCreatedAt } from "./lib/cursor";
import { buildScanCursor, parseScanCursor, positionOf, takeReadableLogs, type AuditReader, type LogPosition } from "./lib/catalogAuditLogs";
import { permissionsValidator } from "./schema";

const PAGE_SIZE = 50;

/**
 * Quem pode ler a auditoria: `auditLogs: view` (papel ou permissões explícitas) E enxergar a org inteira
 * (Carteira por responsável: restrito não lê). Sem lançar erro: PWAs com bundle antigo assinam estas queries
 * no painel inicial para qualquer papel; quem não pode recebe a resposta vazia, de mesma forma.
 */
async function canReadAuditLogs(ctx: any, userMember: any): Promise<boolean> {
  const permissions = resolvePermissions(userMember.role as Role, userMember.permissions as Permissions | undefined);
  if (!hasPermission(permissions, "auditLogs", "view")) return false;
  return (await loadMemberScope(ctx, userMember)).all;
}

// Shared enrichment logic
async function enrichLogs(
  ctx: { db: any },
  logs: any[]
) {
  const actorMap = await batchGet(ctx.db, logs.map((l) => l.actorId));
  return logs.map((log) => {
    const actor = log.actorId ? actorMap.get(log.actorId) ?? null : null;
    return {
      ...log,
      actorName: actor?.name || (log.actorType === "system" ? "Sistema" : "Desconhecido"),
      actorAvatar: actor?.name || null,
      actorMemberType: actor?.type || null,
    };
  });
}

// Core query logic shared between public and internal. `reader` ausente = chamada de sistema (vê tudo).
async function queryAuditLogs(
  ctx: QueryCtx,
  args: {
    organizationId: string;
    severity?: string;
    entityType?: string;
    actorId?: string;
    action?: string;
    startDate?: number;
    endDate?: number;
    cursor?: string;
    limit?: number;
  },
  reader?: AuditReader
) {
  const limit = Math.min(args.limit || PAGE_SIZE, 200);
  const cursor = parseCursor(args.cursor);

  // Pick most selective index
  // `range` = restrição a mais em `createdAt` (o último campo de todos os índices abaixo).
  let baseQuery: (range?: (q: any) => any) => any;
  const jsFilters: ((log: any) => boolean)[] = [];

  if (args.actorId) {
    baseQuery = (range = (q) => q) => (ctx.db as any)
      .query("auditLogs")
      .withIndex("by_organization_and_actor_and_created", (q: any) =>
        range(q.eq("organizationId", args.organizationId).eq("actorId", args.actorId))
      );
    if (args.entityType) jsFilters.push((l: any) => l.entityType === args.entityType);
    if (args.action) jsFilters.push((l: any) => l.action === args.action);
    if (args.severity) jsFilters.push((l: any) => l.severity === args.severity);
  } else if (args.entityType) {
    baseQuery = (range = (q) => q) => (ctx.db as any)
      .query("auditLogs")
      .withIndex("by_organization_and_entity_type_and_created", (q: any) =>
        range(q.eq("organizationId", args.organizationId).eq("entityType", args.entityType))
      );
    if (args.action) jsFilters.push((l: any) => l.action === args.action);
    if (args.severity) jsFilters.push((l: any) => l.severity === args.severity);
  } else if (args.action) {
    baseQuery = (range = (q) => q) => (ctx.db as any)
      .query("auditLogs")
      .withIndex("by_organization_and_action_and_created", (q: any) =>
        range(q.eq("organizationId", args.organizationId).eq("action", args.action))
      );
    if (args.severity) jsFilters.push((l: any) => l.severity === args.severity);
  } else if (args.severity) {
    baseQuery = (range = (q) => q) => (ctx.db as any)
      .query("auditLogs")
      .withIndex("by_organization_and_severity_and_created", (q: any) =>
        range(q.eq("organizationId", args.organizationId).eq("severity", args.severity))
      );
  } else {
    baseQuery = (range = (q) => q) => (ctx.db as any)
      .query("auditLogs")
      .withIndex("by_organization_and_created", (q: any) =>
        range(q.eq("organizationId", args.organizationId))
      );
  }

  // Date range filters (always in JS since they apply to the trailing createdAt)
  if (args.startDate) {
    jsFilters.push((l: any) => l.createdAt >= args.startDate!);
  }
  if (args.endDate) {
    jsFilters.push((l: any) => l.createdAt <= args.endDate!);
  }

  // Cursor filter (skip past the cursor position). O de continuação vai ao índice, não a este filtro.
  const scanFrom = parseScanCursor(cursor);
  if (cursor && !scanFrom) {
    jsFilters.push(
      (l: any) =>
        l.createdAt < cursor.ts ||
        (l.createdAt === cursor.ts && l._id < cursor.id)
    );
  }

  // Fetch with over-read to account for JS filters
  const overRead = jsFilters.length > 0 ? 4 : 1;
  const window = limit * overRead + 1;
  const take = async (count: number, after?: LogPosition) => {
    if (!after) return await baseQuery().order("desc").take(count);
    // Primeiro o resto do mesmo instante (uma importação grava muitos registros com o mesmo `createdAt`).
    const same = await baseQuery((q) => q.eq("createdAt", after.createdAt).lt("_creationTime", after.creationTime)).order("desc").take(count);
    if (same.length === count) return same;
    return [...same, ...(await baseQuery((q) => q.lt("createdAt", after.createdAt)).order("desc").take(count - same.length))];
  };
  // Registro de item do catálogo só vai a quem vê o item.
  const read = reader
    ? await takeReadableLogs(ctx, reader, { window, entityType: args.entityType, since: args.startDate, after: scanFrom ?? undefined, take })
    : null;
  const rawLogs = read ? read.logs : await take(window, scanFrom ?? undefined);

  // Apply JS filters
  let filtered = rawLogs;
  for (const fn of jsFilters) {
    filtered = filtered.filter(fn);
  }

  // Paginate
  const page = filtered.slice(0, limit);
  let hasMore = filtered.length > limit;
  let nextCursor: string | null = null;
  if (hasMore && page.length > 0) {
    const end = page[page.length - 1];
    // Quem veio por continuação segue por ela: o cursor comum releria do topo e pararia no mesmo teto.
    nextCursor = scanFrom ? buildScanCursor(positionOf(end)) : buildCursorFromCreatedAt(end);
  } else if (read?.last && (read.stop === "capped" || (scanFrom && read.stop === "window"))) {
    // Parou antes do fim: página curta (ou vazia), e a próxima começa depois do último registro LIDO.
    let from = read.last;
    // Registros novos podem ter empurrado o teto para antes do cursor recebido: continua dele, nunca volta.
    if (cursor && !scanFrom && from.createdAt >= cursor.ts) {
      const id = ctx.db.normalizeId("auditLogs", cursor.id);
      const seen = id && (await ctx.db.get(id));
      const given = seen ? positionOf(seen) : { createdAt: cursor.ts, creationTime: 0 };
      if (from.createdAt > given.createdAt || from.creationTime > given.creationTime) from = given;
    }
    hasMore = true;
    nextCursor = buildScanCursor(from);
  }

  // Enrich with actor info
  const enriched = await enrichLogs(ctx, page);

  return {
    logs: enriched,
    nextCursor,
    hasMore,
  };
}

// Public query for authenticated UI users
export const getAuditLogs = query({
  args: {
    organizationId: v.id("organizations"),
    severity: v.optional(
      v.union(v.literal("low"), v.literal("medium"), v.literal("high"), v.literal("critical"))
    ),
    entityType: v.optional(v.string()),
    actorId: v.optional(v.id("teamMembers")),
    action: v.optional(
      v.union(
        v.literal("create"),
        v.literal("update"),
        v.literal("delete"),
        v.literal("move"),
        v.literal("assign"),
        v.literal("handoff")
      )
    ),
    startDate: v.optional(v.number()),
    endDate: v.optional(v.number()),
    cursor: v.optional(v.string()),
    limit: v.optional(v.number()),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const userMember = await requireAuth(ctx, args.organizationId);
    // Sem `auditLogs: view` ou restrito pela Carteira por responsável (a auditoria é da org inteira: leads,
    // contatos, mensagens de todos): página vazia, mesma forma, sem erro (PWAs antigos chamam para todo papel).
    if (!(await canReadAuditLogs(ctx, userMember))) return { logs: [], nextCursor: null, hasMore: false };
    return queryAuditLogs(ctx, args, { member: userMember });
  },
});

// Internal query for HTTP API
export const internalGetAuditLogs = internalQuery({
  args: {
    organizationId: v.id("organizations"),
    severity: v.optional(
      v.union(v.literal("low"), v.literal("medium"), v.literal("high"), v.literal("critical"))
    ),
    entityType: v.optional(v.string()),
    actorId: v.optional(v.id("teamMembers")),
    action: v.optional(
      v.union(
        v.literal("create"),
        v.literal("update"),
        v.literal("delete"),
        v.literal("move"),
        v.literal("assign"),
        v.literal("handoff")
      )
    ),
    startDate: v.optional(v.number()),
    endDate: v.optional(v.number()),
    cursor: v.optional(v.string()),
    limit: v.optional(v.number()),
    /** Membro e permissões da chave de API; ausentes = chamada de sistema. */
    actorMemberId: v.optional(v.id("teamMembers")),
    actorPermissions: v.optional(permissionsValidator),
  },
  returns: v.any(),
  handler: async (ctx, { actorMemberId, actorPermissions, ...args }) => {
    if (!actorMemberId) return queryAuditLogs(ctx, args);
    if (!actorPermissions) throw new Error("actorPermissions é obrigatório com actorMemberId");
    return queryAuditLogs(ctx, args, { organizationId: args.organizationId, actorMemberId, actorPermissions: actorPermissions as Permissions });
  },
});

// Returns filter options for the UI
export const getAuditLogFilters = query({
  args: {
    organizationId: v.id("organizations"),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const userMember = await requireAuth(ctx, args.organizationId);
    const canRead = await canReadAuditLogs(ctx, userMember);

    // Fetch team members for actor filter (quem não lê a auditoria não recebe a lista de atores)
    const members = !canRead ? [] : await ctx.db
      .query("teamMembers")
      .withIndex("by_organization", (q: any) => q.eq("organizationId", args.organizationId))
      .collect();

    const actors = members.map((m: any) => ({
      id: m._id,
      name: m.name,
      type: m.type,
    }));

    const entityTypes = [
      { value: "lead", label: "Leads" },
      { value: "contact", label: "Contatos" },
      { value: "organization", label: "Organizações" },
      { value: "teamMember", label: "Membros" },
      { value: "handoff", label: "Repasses" },
      { value: "message", label: "Mensagens" },
      { value: "board", label: "Quadros" },
      { value: "stage", label: "Etapas" },
      { value: "webhook", label: "Webhooks" },
      { value: "leadSource", label: "Fontes de Lead" },
      { value: "fieldDefinition", label: "Campos Personalizados" },
      { value: "apiKey", label: "Chaves de API" },
      { value: "savedView", label: "Visualizações Salvas" },
      { value: "dashboardLayout", label: "Layouts de Cartões" },
      { value: "exportJob", label: "Exportações" },
      { value: "importJob", label: "Importações" },
    ];

    const actions = [
      { value: "create", label: "Criar" },
      { value: "update", label: "Atualizar" },
      { value: "delete", label: "Excluir" },
      { value: "move", label: "Mover" },
      { value: "assign", label: "Atribuir" },
      { value: "handoff", label: "Repassar" },
    ];

    return { actors, entityTypes, actions };
  },
});
