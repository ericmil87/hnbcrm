/**
 * Catálogo — sinalizações. Regras em `lib/catalogFlagOps.ts`. Com o módulo desligado as leituras devolvem vazio e as
 * escritas recusam.
 *
 * As listas saem de índice já no recorte certo: "minhas" = atribuídas a mim (o responsável é o dono do item, que o
 * vê); "fila" = sem responsável, só para `edit_all`+. Fora da gestão a fila é só a de item da equipe (`itemScopeKey`): o
 * item de gestão que a pessoa vê é o dela, e a sinalização dele está em "minhas". Assim nem página vazia nem cursor dizem
 * que há sinalização de item escondido. A checagem de visibilidade por linha é só a rede para o que ficou desatualizado.
 */
import { ConvexError, v } from "convex/values";
import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { internalMutation, mutation, query, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import {
  ITEM_NOT_FOUND,
  canSeeItem,
  getVisibleItem,
  requireCatalogReader,
  requireItemMember,
  requireItemReader,
  type CatalogMemberViewer,
} from "./lib/catalogAccess";
import { canResolveFlag, flagItemCore, reassignFlag, requeueFlagsOfMember, resolveFlagCore } from "./lib/catalogFlagOps";
import {
  MAX_FLAGS_PER_ITEM,
  catalogFlagReasonValidator,
  catalogFlagResolutionValidator,
  catalogFlagStatusValidator,
} from "./lib/catalogTypes";
import { isMembershipRevoked } from "./lib/auth";
import { hasPermission } from "./lib/permissions";

const MAX_PAGE = 50;
const COUNT_CAP = 99;
/** Sinalizações lidas por lista para contar: as de item invisível são puladas, sem denunciar que existem. */
const COUNT_SCAN = 500;

const flagRow = v.object({
  flagId: v.id("catalogItemFlags"),
  itemId: v.id("catalogItems"),
  itemName: v.string(),
  reason: catalogFlagReasonValidator,
  note: v.optional(v.string()),
  status: catalogFlagStatusValidator,
  createdBy: v.id("teamMembers"),
  createdByName: v.optional(v.string()),
  assignedTo: v.optional(v.id("teamMembers")),
  createdAt: v.number(),
  resolution: v.optional(catalogFlagResolutionValidator),
  resolvedByName: v.optional(v.string()),
  resolvedAt: v.optional(v.number()),
  canResolve: v.boolean(),
  /** O visitante é o autor e pode retirar a sinalização. */
  canWithdraw: v.boolean(),
});

async function toRow(ctx: QueryCtx, viewer: CatalogMemberViewer, item: Doc<"catalogItems">, flag: Doc<"catalogItemFlags">) {
  const nameOf = async (id: Id<"teamMembers"> | undefined) => {
    const member = id ? await ctx.db.get(id) : null;
    return member && member.organizationId === item.organizationId ? member.name : undefined;
  };
  const createdByName = await nameOf(flag.createdBy);
  const resolvedByName = await nameOf(flag.resolvedBy);
  const open = flag.status === "open";
  return {
    flagId: flag._id,
    itemId: item._id,
    itemName: item.name,
    reason: flag.reason,
    ...(flag.note ? { note: flag.note } : {}),
    status: flag.status,
    createdBy: flag.createdBy,
    ...(createdByName ? { createdByName } : {}),
    ...(flag.assignedTo ? { assignedTo: flag.assignedTo } : {}),
    createdAt: flag.createdAt,
    ...(flag.resolution ? { resolution: flag.resolution } : {}),
    ...(resolvedByName ? { resolvedByName } : {}),
    ...(flag.resolvedAt !== undefined ? { resolvedAt: flag.resolvedAt } : {}),
    canResolve: open && canResolveFlag(viewer, item, flag),
    canWithdraw: open && flag.createdBy === viewer.member._id,
  };
}

type FlagList = "mine" | "queue";

/** As abertas de uma lista, só do que o visitante vê, por índice; `null` = a lista não é dele. */
function openFlags(ctx: QueryCtx, viewer: CatalogMemberViewer, list: FlagList) {
  const { organizationId, member } = viewer;
  if (list === "queue" && !hasPermission(viewer.permissions, "catalog", "edit_all")) return null;
  const flags = ctx.db.query("catalogItemFlags");
  if (list === "queue" && !viewer.seesManagement) {
    return flags.withIndex("by_organization_and_assigned_and_status_and_scope", (q) =>
      q.eq("organizationId", organizationId).eq("assignedTo", undefined).eq("status", "open").eq("itemScopeKey", "team"),
    );
  }
  return flags.withIndex("by_organization_and_assigned_and_status", (q) =>
    q.eq("organizationId", organizationId).eq("assignedTo", list === "mine" ? member._id : undefined).eq("status", "open"),
  );
}

export const flagItem = mutation({
  args: { itemId: v.id("catalogItems"), reason: catalogFlagReasonValidator, note: v.optional(v.string()) },
  returns: v.object({ flagId: v.id("catalogItemFlags"), created: v.boolean() }),
  handler: async (ctx, args) => {
    const viewer = await requireItemMember(ctx, args.itemId);
    const item = await getVisibleItem(ctx, viewer, args.itemId);
    if (!item) throw new ConvexError(ITEM_NOT_FOUND);
    return await flagItemCore(ctx, { viewer, item, reason: args.reason, note: args.note, now: Date.now() });
  },
});

export const resolveFlag = mutation({
  args: {
    flagId: v.id("catalogItemFlags"),
    resolution: catalogFlagResolutionValidator,
    note: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const flag = await ctx.db.get(args.flagId);
    // Sinalização inexistente, de outra organização ou de item que a pessoa não vê: a mesma resposta.
    if (!flag) throw new ConvexError(ITEM_NOT_FOUND);
    const viewer = await requireItemMember(ctx, flag.itemId);
    const item = await getVisibleItem(ctx, viewer, flag.itemId);
    if (!item) throw new ConvexError(ITEM_NOT_FOUND);
    await resolveFlagCore(ctx, { viewer, item, flag, resolution: args.resolution, note: args.note, now: Date.now() });
    return null;
  },
});

export const listItemFlags = query({
  args: { itemId: v.id("catalogItems"), status: v.optional(catalogFlagStatusValidator) },
  returns: v.array(flagRow),
  handler: async (ctx, args) => {
    const viewer = await requireItemReader(ctx, args.itemId);
    const item = viewer && (await getVisibleItem(ctx, viewer, args.itemId));
    if (!viewer || !item) return [];
    const status = args.status;
    const flags = await ctx.db
      .query("catalogItemFlags")
      .withIndex("by_item_and_status", (q) =>
        status ? q.eq("itemId", args.itemId).eq("status", status) : q.eq("itemId", args.itemId),
      )
      .take(MAX_FLAGS_PER_ITEM);
    flags.sort((a, b) => b.createdAt - a.createdAt);
    return await Promise.all(flags.map((flag) => toRow(ctx, viewer, item, flag)));
  },
});

export const listOpenFlags = query({
  args: {
    organizationId: v.id("organizations"),
    scope: v.union(v.literal("mine"), v.literal("queue")),
    paginationOpts: paginationOptsValidator,
  },
  returns: paginationResultValidator(flagRow),
  handler: async (ctx, args) => {
    const viewer = await requireCatalogReader(ctx, args.organizationId);
    const empty = { page: [], isDone: true, continueCursor: "" };
    if (!viewer) return empty;
    const flags = openFlags(ctx, viewer, args.scope);
    if (!flags) return empty;
    const asked = args.paginationOpts.numItems;
    const numItems = Number.isFinite(asked) ? Math.min(Math.max(Math.floor(asked), 1), MAX_PAGE) : MAX_PAGE;
    const result = await flags.order("desc").paginate({ ...args.paginationOpts, numItems });
    const rows = await Promise.all(
      result.page.map(async (flag) => {
        const item = await getVisibleItem(ctx, viewer, flag.itemId);
        return item ? await toRow(ctx, viewer, item, flag) : null;
      }),
    );
    return { ...result, page: rows.filter((row) => row !== null) };
  },
});

/** Contador da tela: as minhas e, para `edit_all`+, a fila. `capped` = há mais que o número devolvido. */
export const countOpenFlags = query({
  args: { organizationId: v.id("organizations") },
  returns: v.object({ count: v.number(), capped: v.boolean() }),
  handler: async (ctx, args) => {
    const viewer = await requireCatalogReader(ctx, args.organizationId);
    if (!viewer) return { count: 0, capped: false };
    let count = 0;
    const seen = new Map<Id<"catalogItems">, boolean>();
    for (const list of ["mine", "queue"] as const) {
      for (const flag of (await openFlags(ctx, viewer, list)?.take(COUNT_SCAN)) ?? []) {
        if (count > COUNT_CAP) break;
        let visible = seen.get(flag.itemId);
        if (visible === undefined) {
          const item = await ctx.db.get(flag.itemId);
          visible = item !== null && canSeeItem(viewer, item);
          seen.set(flag.itemId, visible);
        }
        if (visible) count++;
      }
    }
    return { count: Math.min(count, COUNT_CAP), capped: count > COUNT_CAP };
  },
});

/** Continuação de `requeueFlagsOfMember` (mais abertas que um lote). Quem voltou para a equipe nesse meio-tempo fica com as dele. */
export const internalRequeueFlagsOfMember = internalMutation({
  args: { organizationId: v.id("organizations"), memberId: v.id("teamMembers") },
  returns: v.number(),
  handler: async (ctx, args) => {
    const member = await ctx.db.get(args.memberId);
    if (member && !isMembershipRevoked(member)) return 0;
    return await requeueFlagsOfMember(ctx, args.organizationId, args.memberId);
  },
});

/**
 * Acerta o responsável e o escopo gravado das sinalizações abertas (membro removido, dono do item trocado, sinalização
 * antiga). Idempotente; `dryRun` por
 * padrão. `npx convex run catalogFlags:internalRequeueOrphanFlags '{"dryRun":false}'`, repetindo com o `cursor`.
 */
export const internalRequeueOrphanFlags = internalMutation({
  args: {
    organizationId: v.optional(v.id("organizations")),
    dryRun: v.optional(v.boolean()),
    cursor: v.optional(v.union(v.string(), v.null())),
    batchSize: v.optional(v.number()),
  },
  returns: v.object({
    dryRun: v.boolean(),
    scanned: v.number(),
    changed: v.number(),
    isDone: v.boolean(),
    cursor: v.string(),
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun !== false;
    const size = args.batchSize ?? 150;
    const numItems = Number.isFinite(size) ? Math.min(Math.max(Math.floor(size), 1), 150) : 150;
    const paginationOpts = { numItems, cursor: args.cursor ?? null };
    const organizationId = args.organizationId;
    const result = organizationId
      ? await ctx.db
          .query("catalogItemFlags")
          .withIndex("by_organization_and_status", (q) => q.eq("organizationId", organizationId).eq("status", "open"))
          .paginate(paginationOpts)
      : await ctx.db.query("catalogItemFlags").paginate(paginationOpts);
    let changed = 0;
    for (const flag of result.page) if (await reassignFlag(ctx, flag, dryRun)) changed++;
    return { dryRun, scanned: result.page.length, changed, isDone: result.isDone, cursor: result.continueCursor };
  },
});
