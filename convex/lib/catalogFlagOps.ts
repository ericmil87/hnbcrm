/**
 * Catálogo — "sinalizar" (`catalogItemFlags`): quem vê o item avisa que algo está errado.
 *
 * Responsável (`assignedTo`) = dono do item, se ativo; sem ele, ausente (fila de quem tem `catalog: edit_all`+).
 * Sinaliza quem VÊ o item. Resolve quem pode EDITAR o item ou o responsável pela sinalização; o autor pode retirar a
 * própria (resolução `correct`), sem apagar o registro. Quem não vê o item recebe `ITEM_NOT_FOUND`, como se não existisse.
 * O aviso do sino só fica com quem ainda vê o item: vira lido para todos ao resolver ou excluir o item, e é APAGADO (lido ou
 * não, de sinalização aberta ou resolvida: o título leva o nome) de quem deixou de ver quando o dono ou a visibilidade mudam
 * (`reassignItemFlags`, que avisa o novo responsável).
 * Teto de `MAX_FLAGS_PER_ITEM` linhas por item: cheio, a resolvida mais antiga sai (a auditoria guarda o rastro);
 * só recusa quando todas estão abertas.
 */
import { ConvexError } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { isMembershipRevoked } from "./auth";
import {
  ITEM_NOT_FOUND,
  canEditItem,
  canSeeItem,
  loadCatalogViewer,
  type CatalogMemberViewer,
} from "./catalogAccess";
import { scopeKeyFor } from "./catalogScope";
import { catalogActor } from "./catalogSideEffects";
import { CATALOG_TEXT_LIMITS, MAX_FLAGS_PER_ITEM, type CatalogFlagReason, type CatalogFlagResolution } from "./catalogTypes";
import { notificationCopy } from "./notificationCopy";
import { eraseMemberNotifications, resolveEntityNotifications } from "./notificationResolve";
import { createNotification } from "./notify";
import { assertModule, modulesOf } from "./orgModules";
import { hasPermission } from "./permissions";

export const MAX_FLAG_NOTE = CATALOG_TEXT_LIMITS.flagNote;
export const MAX_FLAG_RECIPIENTS = 10;
const MAX_HUMANS_SCANNED = 200;

export const FLAG_RESOLVE_DENIED = "Você não tem permissão para resolver esta sinalização";
export const FLAG_ALREADY_RESOLVED = "Esta sinalização já foi resolvida";
export const FLAG_LIMIT = `Este item já tem ${MAX_FLAGS_PER_ITEM} sinalizações em aberto`;
export const FLAG_NOTE_TOO_LONG = `A observação pode ter no máximo ${MAX_FLAG_NOTE} caracteres`;

/** Chave de agrupamento do aviso do sino de uma sinalização (é por ela que o aviso é resolvido). */
export const flagNotificationKey = (flagId: Id<"catalogItemFlags">) => `catalog_flag:${flagId}`;

function cleanNote(note: string | undefined): string | undefined {
  const clean = note?.trim();
  if (clean && clean.length > MAX_FLAG_NOTE) throw new ConvexError(FLAG_NOTE_TOO_LONG);
  return clean || undefined;
}

/**
 * Organização, membros e visitantes já lidos NESTA transação: a mudança de escopo em massa passa por itens × sinalizações
 * × avisados, e quase sempre pelas mesmas pessoas. Vale enquanto a transação não mexe em membro nem em organização.
 */
export type FlagPeople = {
  org: () => Promise<Doc<"organizations"> | null>;
  member: (id: Id<"teamMembers">) => Promise<Doc<"teamMembers"> | null>;
  /** Pessoas da organização, até `MAX_HUMANS_SCANNED`. */
  humans: () => Promise<Doc<"teamMembers">[]>;
  viewer: (member: Doc<"teamMembers">) => Promise<CatalogMemberViewer>;
};

export function flagPeople(ctx: { db: MutationCtx["db"] }, organizationId: Id<"organizations">): FlagPeople {
  let org: ReturnType<FlagPeople["org"]> | undefined;
  let humans: ReturnType<FlagPeople["humans"]> | undefined;
  const members = new Map<Id<"teamMembers">, ReturnType<FlagPeople["member"]>>();
  const viewers = new Map<Id<"teamMembers">, ReturnType<FlagPeople["viewer"]>>();
  const memo = <K, V>(cache: Map<K, V>, key: K, load: () => V): V => {
    const known = cache.get(key) ?? load();
    cache.set(key, known);
    return known;
  };
  const people: FlagPeople = {
    org: () => (org ??= ctx.db.get(organizationId)),
    member: (id) => memo(members, id, () => ctx.db.get(id)),
    humans: () =>
      (humans ??= ctx.db
        .query("teamMembers")
        .withIndex("by_organization_and_type", (q) => q.eq("organizationId", organizationId).eq("type", "human"))
        .take(MAX_HUMANS_SCANNED)),
    viewer: (member) => memo(viewers, member._id, async () => loadCatalogViewer(ctx, member, { org: await people.org() })),
  };
  return people;
}

/** O dono do item, se ainda é membro ativo da organização. */
export async function flagAssigneeFor(
  ctx: { db: MutationCtx["db"] },
  item: Pick<Doc<"catalogItems">, "organizationId" | "ownerMemberId">,
  people: FlagPeople = flagPeople(ctx, item.organizationId),
): Promise<Id<"teamMembers"> | undefined> {
  if (!item.ownerMemberId) return undefined;
  const owner = await people.member(item.ownerMemberId);
  return owner && owner.organizationId === item.organizationId && !isMembershipRevoked(owner) ? owner._id : undefined;
}

/** Quem deve ser avisado: o responsável; sem ele, quem tem `edit_all`+. Sempre só quem vê o item, nunca o autor. */
export async function flagRecipients(
  ctx: MutationCtx,
  item: Doc<"catalogItems">,
  flag: Pick<Doc<"catalogItemFlags">, "assignedTo" | "createdBy">,
  people: FlagPeople = flagPeople(ctx, item.organizationId),
): Promise<Id<"teamMembers">[]> {
  let candidates: Doc<"teamMembers">[];
  if (flag.assignedTo) {
    const assignee = await people.member(flag.assignedTo);
    candidates = assignee ? [assignee] : [];
  } else {
    candidates = await people.humans();
  }
  const recipients: Id<"teamMembers">[] = [];
  for (const member of candidates) {
    if (recipients.length >= MAX_FLAG_RECIPIENTS) break;
    if (member._id === flag.createdBy || member.type !== "human" || !member.userId) continue;
    if (member.organizationId !== item.organizationId || isMembershipRevoked(member)) continue;
    const viewer = await people.viewer(member);
    if (!canSeeItem(viewer, item)) continue;
    if (!flag.assignedTo && !hasPermission(viewer.permissions, "catalog", "edit_all")) continue;
    recipients.push(member._id);
  }
  return recipients;
}

/** Tira do sino o aviso não lido desta sinalização de cada uma destas pessoas. */
async function clearNotices(
  ctx: MutationCtx,
  flag: Pick<Doc<"catalogItemFlags">, "_id" | "organizationId">,
  memberIds: Iterable<Id<"teamMembers">>,
  reason: string,
  resolvedByMemberId?: Id<"teamMembers">,
): Promise<void> {
  for (const memberId of memberIds) {
    await resolveEntityNotifications(ctx, {
      organizationId: flag.organizationId,
      target: { coalesceKey: flagNotificationKey(flag._id) },
      memberId,
      ...(resolvedByMemberId ? { resolvedByMemberId } : {}),
      reason,
    });
  }
}

/** Apaga o aviso desta sinalização de cada uma destas pessoas, lido ou não. */
async function eraseNotices(
  ctx: MutationCtx,
  flag: Pick<Doc<"catalogItemFlags">, "_id" | "organizationId">,
  memberIds: Iterable<Id<"teamMembers">>,
): Promise<void> {
  for (const memberId of memberIds) {
    await eraseMemberNotifications(ctx, { organizationId: flag.organizationId, memberId, coalesceKey: flagNotificationKey(flag._id) });
  }
}

/** Quem recebeu o aviso. Sinalização antiga não guardou: o destinatário que a regra daria hoje e o autor. */
async function noticeHolders(
  ctx: MutationCtx,
  flag: Doc<"catalogItemFlags">,
  item: Doc<"catalogItems"> | null,
  people?: FlagPeople,
): Promise<Id<"teamMembers">[]> {
  if (flag.notifiedMemberIds) return flag.notifiedMemberIds;
  const current = flag.assignedTo ? [flag.assignedTo] : item ? await flagRecipients(ctx, item, flag, people) : [];
  return [...new Set([...current, flag.createdBy])];
}

/**
 * Aviso no sino (e Telegram) ao responsável; sem ele, à fila. Quem recebe sai de `flagRecipients`; leva o nome do
 * item e o motivo, nunca preço nem a observação livre. Devolve os destinatários (preferência desligada não grava).
 */
export async function notifyFlagAssignee(
  ctx: MutationCtx,
  flag: Doc<"catalogItemFlags">,
  people: FlagPeople = flagPeople(ctx, flag.organizationId),
): Promise<Id<"teamMembers">[]> {
  const item = await ctx.db.get(flag.itemId);
  if (!item || item.organizationId !== flag.organizationId) return [];
  const org = await people.org();
  if (!modulesOf(org).catalog) return [];
  const recipients = await flagRecipients(ctx, item, flag, people);
  const reporter = await people.member(flag.createdBy);
  for (const memberId of recipients) {
    await createNotification(ctx, {
      organizationId: item.organizationId,
      memberId,
      type: "catalog_flag",
      actorId: flag.createdBy,
      org,
      copyFor: (locale) =>
        notificationCopy(
          { type: "catalog_flag", itemName: item.name, reason: flag.reason, actorName: reporter?.name },
          { locale },
        ),
      data: { itemId: item._id, flagId: flag._id },
      coalesce: { key: flagNotificationKey(flag._id) },
    });
  }
  // Quem recebeu antes e segue vendo o item continua com o aviso, até o teto da lista: o que não couber perde o dele.
  const holders = [...new Set([...recipients, ...(flag.notifiedMemberIds ?? [])])];
  await ctx.db.patch(flag._id, { notifiedMemberIds: holders.slice(0, MAX_FLAG_RECIPIENTS) });
  await eraseNotices(ctx, flag, holders.slice(MAX_FLAG_RECIPIENTS));
  return recipients;
}

async function auditFlag(
  ctx: MutationCtx,
  viewer: CatalogMemberViewer,
  item: Doc<"catalogItems">,
  description: string,
  metadata: Record<string, unknown>,
  now: number,
) {
  const { memberId, actorType, via } = catalogActor(viewer);
  await ctx.db.insert("auditLogs", {
    organizationId: item.organizationId,
    entityType: "catalogItem",
    entityId: item._id,
    action: "update",
    actorId: memberId,
    actorType,
    metadata: { ...metadata, ...via },
    description,
    severity: "low",
    createdAt: now,
  });
}

/** Idempotente por autor + motivo enquanto aberta: repetir devolve a que já existe. */
export async function flagItemCore(
  ctx: MutationCtx,
  args: {
    viewer: CatalogMemberViewer;
    item: Doc<"catalogItems">;
    reason: CatalogFlagReason;
    note?: string;
    now: number;
  },
): Promise<{ flagId: Id<"catalogItemFlags">; created: boolean }> {
  const { viewer, item, reason, now } = args;
  await assertModule(ctx, item.organizationId, "catalog");
  if (!canSeeItem(viewer, item)) throw new ConvexError(ITEM_NOT_FOUND);
  const note = cleanNote(args.note);

  const open = await ctx.db
    .query("catalogItemFlags")
    .withIndex("by_item_and_status", (q) => q.eq("itemId", item._id).eq("status", "open"))
    .take(MAX_FLAGS_PER_ITEM);
  const mine = open.find((f) => f.createdBy === viewer.member._id && f.reason === reason);
  if (mine) return { flagId: mine._id, created: false };
  const resolved = await ctx.db
    .query("catalogItemFlags")
    .withIndex("by_item_and_status", (q) => q.eq("itemId", item._id).eq("status", "resolved"))
    .take(MAX_FLAGS_PER_ITEM);
  if (open.length + resolved.length >= MAX_FLAGS_PER_ITEM) {
    if (resolved.length === 0) throw new ConvexError(FLAG_LIMIT);
    // Sem a sinalização, ninguém mais acharia o aviso dela se o item saísse da vista de quem o recebeu.
    await eraseNotices(ctx, resolved[0], await noticeHolders(ctx, resolved[0], item));
    await ctx.db.delete(resolved[0]._id);
  }

  const assignedTo = await flagAssigneeFor(ctx, item);
  const flagId = await ctx.db.insert("catalogItemFlags", {
    organizationId: item.organizationId,
    itemId: item._id,
    reason,
    ...(note ? { note } : {}),
    createdBy: viewer.member._id,
    ...(assignedTo ? { assignedTo } : {}),
    itemScopeKey: scopeKeyFor(item),
    status: "open",
    createdAt: now,
  });
  await auditFlag(ctx, viewer, item, `Sinalizou o item '${item.name}'`, { change: "flag_created", flagId, reason }, now);
  await notifyFlagAssignee(ctx, (await ctx.db.get(flagId))!);
  return { flagId, created: true };
}

/** Edita o item ou é o responsável pela sinalização (e ainda vê o item). */
export function canResolveFlag(
  viewer: CatalogMemberViewer,
  item: Doc<"catalogItems">,
  flag: Pick<Doc<"catalogItemFlags">, "assignedTo">,
): boolean {
  return canEditItem(viewer, item) || (flag.assignedTo === viewer.member._id && canSeeItem(viewer, item));
}

export async function resolveFlagCore(
  ctx: MutationCtx,
  args: {
    viewer: CatalogMemberViewer;
    flag: Doc<"catalogItemFlags">;
    item: Doc<"catalogItems">;
    resolution: CatalogFlagResolution;
    note?: string;
    now: number;
  },
): Promise<void> {
  const { viewer, flag, item, resolution, now } = args;
  await assertModule(ctx, item.organizationId, "catalog");
  if (flag.organizationId !== viewer.organizationId || !canSeeItem(viewer, item)) {
    throw new ConvexError(ITEM_NOT_FOUND);
  }
  const withdrawing = flag.createdBy === viewer.member._id && resolution === "correct";
  if (!canResolveFlag(viewer, item, flag) && !withdrawing) throw new ConvexError(FLAG_RESOLVE_DENIED);
  if (flag.status === "resolved") throw new ConvexError(FLAG_ALREADY_RESOLVED);
  const note = cleanNote(args.note);

  await ctx.db.patch(flag._id, { status: "resolved", resolution, resolvedBy: viewer.member._id, resolvedAt: now });
  await auditFlag(
    ctx,
    viewer,
    item,
    `Resolveu uma sinalização de '${item.name}'`,
    { change: "flag_resolved", flagId: flag._id, resolution, ...(note ? { resolutionNote: note } : {}) },
    now,
  );
  // De todos os que receberam, não só dos destinatários de agora (o dono pode ter mudado desde o aviso).
  await clearNotices(ctx, flag, await noticeHolders(ctx, flag, item), "catalog_flag_resolved", viewer.member._id);
}

/** Grava o responsável e o escopo certos numa sinalização aberta, sem avisar ninguém. `true` = mudaria/mudou. */
export async function reassignFlag(
  ctx: MutationCtx,
  flag: Doc<"catalogItemFlags">,
  dryRun = false,
  people?: FlagPeople,
): Promise<boolean> {
  if (flag.status !== "open") return false;
  const item = await ctx.db.get(flag.itemId);
  if (!item) return false;
  const assignedTo = await flagAssigneeFor(ctx, item, people);
  const itemScopeKey = scopeKeyFor(item);
  if (assignedTo === flag.assignedTo && itemScopeKey === flag.itemScopeKey) return false;
  if (!dryRun) await ctx.db.patch(flag._id, { assignedTo, itemScopeKey });
  return true;
}

/** Apaga o aviso de quem recebeu e não vê mais o item. `flag` = como estava antes da mudança. */
async function dropUnseenNotices(
  ctx: MutationCtx,
  item: Doc<"catalogItems">,
  flag: Doc<"catalogItemFlags">,
  people: FlagPeople,
): Promise<void> {
  const kept: Id<"teamMembers">[] = [];
  const lost: Id<"teamMembers">[] = [];
  for (const memberId of await noticeHolders(ctx, flag, item, people)) {
    const member = await people.member(memberId);
    const sees = member !== null && !isMembershipRevoked(member) && canSeeItem(await people.viewer(member), item);
    (sees ? kept : lost).push(memberId);
  }
  if (lost.length === 0 && flag.notifiedMemberIds) return;
  await eraseNotices(ctx, flag, lost);
  await ctx.db.patch(flag._id, { notifiedMemberIds: kept });
}

/**
 * Chame ao trocar o dono ou a visibilidade de um item: as abertas acompanham (ou voltam para a fila), e os avisos também.
 * Em lote, passe o mesmo `flagPeople` a todos os itens.
 */
export async function reassignItemFlags(ctx: MutationCtx, itemId: Id<"catalogItems">, shared?: FlagPeople): Promise<void> {
  const item = await ctx.db.get(itemId);
  if (!item) return;
  const people = shared ?? flagPeople(ctx, item.organizationId);
  const flags = await ctx.db
    .query("catalogItemFlags")
    .withIndex("by_item_and_status", (q) => q.eq("itemId", itemId))
    .take(MAX_FLAGS_PER_ITEM);
  for (const flag of flags) {
    const moves = await reassignFlag(ctx, flag, false, people);
    if (!moves && flag.status === "open") continue;
    await dropUnseenNotices(ctx, item, flag, people);
    if (!moves) continue;
    const moved = (await ctx.db.get(flag._id))!;
    if (moved.assignedTo !== flag.assignedTo) await notifyFlagAssignee(ctx, moved, people);
  }
}

/** Teto da contagem numa linha de lista: 10 = "9+". */
export const OPEN_FLAGS_ROW_CAP = 10;

/**
 * Abertas no item, até `cap` (o padrão é o teto por item). Quem vê o item vê as dele (a regra de `listItemFlags`), então
 * só chame com item que o visitante já vê; o invisível não tem contagem.
 */
export async function openFlagCount(ctx: { db: QueryCtx["db"] }, itemId: Id<"catalogItems">, cap = MAX_FLAGS_PER_ITEM): Promise<number> {
  const open = await ctx.db
    .query("catalogItemFlags")
    .withIndex("by_item_and_status", (q) => q.eq("itemId", itemId).eq("status", "open"))
    .take(cap);
  return open.length;
}

/** Chame ao excluir o item: as sinalizações saem com ele, e o aviso de todos que receberam. */
export async function removeItemFlags(ctx: MutationCtx, itemId: Id<"catalogItems">): Promise<void> {
  const flags = await ctx.db
    .query("catalogItemFlags")
    .withIndex("by_item_and_status", (q) => q.eq("itemId", itemId))
    .take(MAX_FLAGS_PER_ITEM);
  const item = await ctx.db.get(itemId);
  for (const flag of flags) {
    if (flag.status === "open") await clearNotices(ctx, flag, await noticeHolders(ctx, flag, item), "catalog_item_deleted");
    await ctx.db.delete(flag._id);
  }
}

/** Sinalizações devolvidas à fila por transação (`requeueFlagsOfMember`). */
export const REQUEUE_BATCH = 500;

/** Chame ao remover um membro: as abertas dele voltam para a fila (o que passar do lote, em seguida). Devolve quantas. */
export async function requeueFlagsOfMember(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  memberId: Id<"teamMembers">,
): Promise<number> {
  const rows = await ctx.db
    .query("catalogItemFlags")
    .withIndex("by_organization_and_assigned_and_status", (q) =>
      q.eq("organizationId", organizationId).eq("assignedTo", memberId).eq("status", "open"),
    )
    .take(REQUEUE_BATCH);
  for (const flag of rows) await ctx.db.patch(flag._id, { assignedTo: undefined });
  if (rows.length === REQUEUE_BATCH) {
    await ctx.scheduler.runAfter(0, internal.catalogFlags.internalRequeueFlagsOfMember, { organizationId, memberId });
  }
  return rows.length;
}
