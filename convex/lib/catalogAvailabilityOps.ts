/**
 * Catálogo — PORTA ÚNICA de mudança de disponibilidade, quantidade e nota do item (guard
 * `catalogAvailabilityPort.test.ts`). Permissão SEPARADA da edição: `assertCanSetAvailability`.
 *
 * | Chamada (sem `availability` explícita)        | Resultado                                        |
 * |-----------------------------------------------|--------------------------------------------------|
 * | `quantity: 0` (estava outra, ou à venda)      | `unavailable`                                     |
 * | `quantity: N > 0` e estava 0 e `unavailable`  | segue `unavailable`, `needsReopenConfirm`         |
 * | idem com `reopen: true`                       | `available`                                       |
 * | `quantity: null`                              | tira o controle; o estado não muda                |
 *
 * Com `availability` explícita ela vale; só `available` com quantidade 0 é recusada (`reserved` e `on_request` com 0
 * são legítimos). Quantidade por variação fica fora (v1). A IA não altera disponibilidade: nem o atendente nem membro IA,
 * no app ou por chave. Chave de API de pessoa só altera o item que essa pessoa edita.
 *
 * Confirmar ("continua disponível") grava só `availabilityCheckedAt`: não sobe `updatedAt`, porque não é edição do
 * cadastro e o desfazer da importação usa `updatedAt` para saber se alguém editou depois.
 */
import { ConvexError } from "convex/values";
import type { PaginationOptions } from "convex/server";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { ITEM_NOT_FOUND, assertCanSetAvailability, type CatalogViewer } from "./catalogAccess";
import { catalogActor, emitItemChange, type CatalogActor } from "./catalogSideEffects";
import { CATALOG_TEXT_LIMITS, type CatalogAvailability } from "./catalogTypes";
import { assertModule } from "./orgModules";

export const MAX_QUANTITY = 999_999;
export const MAX_NOTE_LENGTH = CATALOG_TEXT_LIMITS.availabilityNote;
/** Registros de auditoria lidos por histórico (o item também acumula as edições de preço). */
export const HISTORY_SCAN = 200;
export const MAX_HISTORY = 50;

export const QUANTITY_INVALID = `A quantidade precisa ser um número inteiro entre 0 e ${MAX_QUANTITY}`;
export const NOTE_TOO_LONG = `A observação pode ter no máximo ${MAX_NOTE_LENGTH} caracteres`;
export const AVAILABLE_WITHOUT_STOCK =
  "A quantidade está em 0: informe a quantidade (ou retire o controle) para marcar como disponível";

// ── Regras puras ──────────────────────────────────────────────────────────

export type AvailabilityState = {
  availability: CatalogAvailability;
  quantity?: number;
  availabilityNote?: string;
};

export type AvailabilityPatch = {
  availability?: CatalogAvailability;
  /** `null` = tira o controle de quantidade; ausente = não mexe. */
  quantity?: number | null;
  /** Texto vazio remove. */
  note?: string;
  /** Confirma ("continua assim") sem mudar nada. */
  confirm?: boolean;
  /** Reabre um item indisponível que voltou a ter quantidade. */
  reopen?: boolean;
};

export function normalizeNote(note: string): string | undefined {
  const clean = note.replace(/\s+/g, " ").trim();
  if (clean.length > MAX_NOTE_LENGTH) throw new ConvexError(NOTE_TOO_LONG);
  return clean || undefined;
}

export function checkQuantity(quantity: number): number {
  if (!Number.isInteger(quantity) || quantity < 0 || quantity > MAX_QUANTITY) throw new ConvexError(QUANTITY_INVALID);
  return quantity;
}

/** Só os três campos do estado (o documento do item serve de entrada). */
export const availabilityStateOf = (s: AvailabilityState): AvailabilityState => ({
  availability: s.availability,
  ...(s.quantity !== undefined ? { quantity: s.quantity } : {}),
  ...(s.availabilityNote !== undefined ? { availabilityNote: s.availabilityNote } : {}),
});

const sameState = (a: AvailabilityState, b: AvailabilityState) =>
  a.availability === b.availability && a.quantity === b.quantity && a.availabilityNote === b.availabilityNote;

export function planAvailabilityChange(current: AvailabilityState, patch: AvailabilityPatch) {
  const quantity =
    patch.quantity === undefined ? current.quantity : patch.quantity === null ? undefined : checkQuantity(patch.quantity);
  const availabilityNote = patch.note === undefined ? current.availabilityNote : normalizeNote(patch.note);
  const explicit = patch.availability;
  let availability = explicit ?? current.availability;
  if (explicit === "available" && quantity === 0) throw new ConvexError(AVAILABLE_WITHOUT_STOCK);
  if (!explicit && patch.quantity === 0 && (current.quantity !== 0 || current.availability === "available")) {
    availability = "unavailable";
  }
  if (!explicit && patch.reopen && availability === "unavailable" && patch.quantity !== 0) {
    if (quantity === 0) throw new ConvexError(AVAILABLE_WITHOUT_STOCK);
    availability = "available";
  }
  const needsReopenConfirm =
    !explicit && !patch.reopen && current.quantity === 0 && (quantity ?? 0) > 0 && availability === "unavailable";
  const next = availabilityStateOf({ availability, quantity, availabilityNote });
  return { next, changed: !sameState(current, next), needsReopenConfirm };
}

export type AvailabilityAuditRow = Omit<Doc<"auditLogs">, "_id" | "_creationTime">;

type AuditActor = { memberId?: Id<"teamMembers">; actorType: "human" | "ai" | "system" | "api"; via?: CatalogActor["via"] };

function auditRow(
  args: AuditActor & {
    organizationId: Id<"organizations">;
    itemId: Id<"catalogItems">;
    description: string;
    change: "availability" | "availability_confirmed";
    before?: AvailabilityState;
    after?: AvailabilityState;
    now: number;
  },
): AvailabilityAuditRow {
  return {
    organizationId: args.organizationId,
    entityType: "catalogItem",
    entityId: args.itemId,
    action: "update",
    ...(args.memberId ? { actorId: args.memberId } : {}),
    actorType: args.actorType,
    ...(args.before && args.after ? { changes: { before: availabilityStateOf(args.before), after: availabilityStateOf(args.after) } } : {}),
    metadata: { change: args.change, ...args.via },
    description: args.description,
    severity: "low",
    createdAt: args.now,
  };
}

/**
 * Para as escritas que ainda gravam o item inteiro (formulário, em massa, importação): o que gravar junto e o registro
 * a inserir. Espalhe DEPOIS de `carriedItemFields` (senão os carimbos antigos vencem):
 * `{ ...data, ...carriedItemFields(current), availability: s.availability, ...s.stamps }`.
 * Insira o `auditLog` quando a auditoria da própria escrita não traz `changes` com a disponibilidade deste item (lote);
 * trazendo, não: a mudança apareceria duas vezes no histórico.
 *
 * `before: null` = criação: só carimba, não é mudança. `availability` volta corrigida (quantidade 0 nunca fica "à venda").
 */
export function stampAvailabilityChange(args: {
  organizationId: Id<"organizations">;
  itemId?: Id<"catalogItems">;
  itemName: string;
  before: AvailabilityState | null;
  after: AvailabilityState;
  memberId?: Id<"teamMembers">;
  /** De `catalogActor(viewer)`, espalhado com `memberId` e `via`. */
  actorType: AuditActor["actorType"];
  via?: AuditActor["via"];
  now: number;
}): {
  availability: CatalogAvailability;
  stamps: Partial<
    Pick<Doc<"catalogItems">, "availabilityUpdatedAt" | "availabilityUpdatedBy" | "availabilityCheckedAt">
  >;
  auditLog: AvailabilityAuditRow | null;
} {
  const availability =
    args.after.quantity === 0 && args.after.availability === "available" ? "unavailable" : args.after.availability;
  const after = { ...args.after, availability };
  const by = args.memberId ? { availabilityUpdatedBy: args.memberId } : {};
  if (!args.before) {
    return { availability, stamps: { availabilityUpdatedAt: args.now, ...by }, auditLog: null };
  }
  if (sameState(args.before, after)) return { availability, stamps: {}, auditLog: null };
  return {
    availability,
    stamps: { availabilityUpdatedAt: args.now, availabilityCheckedAt: args.now, ...by },
    auditLog: args.itemId
      ? auditRow({
          organizationId: args.organizationId,
          itemId: args.itemId,
          description: `Alterou a disponibilidade de '${args.itemName}'`,
          change: "availability",
          before: args.before,
          after,
          memberId: args.memberId,
          actorType: args.actorType,
          via: args.via,
          now: args.now,
        })
      : null,
  };
}

// ── Com ctx ───────────────────────────────────────────────────────────────

export type AvailabilityActor = CatalogViewer | { kind: "system"; organizationId: Id<"organizations"> };

export type AvailabilityResult = AvailabilityState & { changed: boolean; needsReopenConfirm: boolean };

/** Único caminho que grava disponibilidade num item que já existe. Checa módulo e permissão. */
export async function setItemAvailabilityCore(
  ctx: MutationCtx,
  args: { item: Doc<"catalogItems">; by: AvailabilityActor; patch: AvailabilityPatch; now: number },
): Promise<AvailabilityResult> {
  const { item, by, patch, now } = args;
  await assertModule(ctx, item.organizationId, "catalog");
  if (by.kind === "system") {
    if (by.organizationId !== item.organizationId) throw new ConvexError(ITEM_NOT_FOUND);
  } else {
    assertCanSetAvailability(by, item);
  }
  const actor: AuditActor = by.kind === "member" ? catalogActor(by) : { actorType: "system" };
  const current = availabilityStateOf(item);
  const plan = planAvailabilityChange(current, patch);
  const result = { ...plan.next, changed: plan.changed, needsReopenConfirm: plan.needsReopenConfirm };

  if (plan.changed) {
    await ctx.db.patch(item._id, {
      availability: plan.next.availability,
      // `undefined` no patch remove o campo.
      quantity: plan.next.quantity,
      availabilityNote: plan.next.availabilityNote,
      availabilityUpdatedAt: now,
      availabilityUpdatedBy: actor.memberId,
      availabilityCheckedAt: now,
      updatedAt: now,
    });
    await ctx.db.insert(
      "auditLogs",
      auditRow({
        ...actor,
        organizationId: item.organizationId,
        itemId: item._id,
        description: `Alterou a disponibilidade de '${item.name}'`,
        change: "availability",
        before: current,
        after: plan.next,
        now,
      }),
    );
    const after = { ...item, quantity: undefined, availabilityNote: undefined, ...plan.next };
    await emitItemChange(ctx, { organizationId: item.organizationId, itemId: item._id, before: item, after });
  } else if (patch.confirm) {
    await ctx.db.patch(item._id, { availabilityCheckedAt: now });
    await ctx.db.insert(
      "auditLogs",
      auditRow({
        ...actor,
        organizationId: item.organizationId,
        itemId: item._id,
        description: `Confirmou a disponibilidade de '${item.name}'`,
        change: "availability_confirmed",
        now,
      }),
    );
  }
  return result;
}

export type AvailabilityHistoryValues = { availability?: CatalogAvailability; quantity?: number; note?: string };

function historyValues(raw: Record<string, unknown>): AvailabilityHistoryValues {
  return {
    ...(typeof raw.availability === "string" ? { availability: raw.availability as CatalogAvailability } : {}),
    ...(typeof raw.quantity === "number" ? { quantity: raw.quantity } : {}),
    ...(typeof raw.availabilityNote === "string" ? { note: raw.availabilityNote } : {}),
  };
}

/**
 * Histórico da ficha, do mais novo ao mais antigo, tirado da auditoria do item (índice `by_entity`). Entram também
 * as edições do cadastro que trocaram a disponibilidade. Só os três campos saem daqui (o registro tem preço e nome).
 */
export async function availabilityHistory(ctx: QueryCtx, item: Doc<"catalogItems">, limit: number) {
  const max = Number.isFinite(limit) ? Math.min(Math.max(Math.floor(limit), 1), MAX_HISTORY) : 1;
  return await historyEntries(ctx, item, await itemLogs(ctx, item).take(HISTORY_SCAN), max);
}

/**
 * O mesmo histórico, por cursor. A página é de REGISTROS DE AUDITORIA do item (1 a `MAX_HISTORY`), e nem todo registro
 * é de disponibilidade: ela pode vir curta ou vazia com `isDone: false`. Siga o cursor.
 */
export async function availabilityHistoryPage(ctx: QueryCtx, item: Doc<"catalogItems">, opts: PaginationOptions) {
  const numItems = Number.isFinite(opts.numItems) ? Math.min(Math.max(Math.floor(opts.numItems), 1), MAX_HISTORY) : MAX_HISTORY;
  const result = await itemLogs(ctx, item).paginate({ ...opts, numItems });
  return { ...result, page: await historyEntries(ctx, item, result.page, result.page.length) };
}

const itemLogs = (ctx: QueryCtx, item: Doc<"catalogItems">) =>
  ctx.db
    .query("auditLogs")
    .withIndex("by_entity", (q) => q.eq("entityType", "catalogItem").eq("entityId", item._id))
    .order("desc");

async function historyEntries(ctx: QueryCtx, item: Doc<"catalogItems">, logs: Doc<"auditLogs">[], max: number) {
  const names = new Map<Id<"teamMembers">, string | undefined>();
  const entries = [];
  for (const log of logs) {
    if (entries.length >= max) break;
    if (log.organizationId !== item.organizationId) continue;
    const confirmed = log.metadata?.change === "availability_confirmed";
    const from = historyValues(log.changes?.before ?? {});
    const to = historyValues(log.changes?.after ?? {});
    const changed =
      log.changes?.before !== undefined &&
      log.changes.after !== undefined &&
      (from.availability !== to.availability || from.quantity !== to.quantity || from.note !== to.note);
    if (!confirmed && !changed) continue;
    if (log.actorId && !names.has(log.actorId)) {
      const actor = await ctx.db.get(log.actorId);
      names.set(log.actorId, actor?.organizationId === item.organizationId ? actor.name : undefined);
    }
    const actorName = log.actorId ? names.get(log.actorId) : undefined;
    entries.push({
      kind: confirmed ? ("confirm" as const) : ("change" as const),
      at: log.createdAt,
      actorType: log.actorType,
      ...(log.actorId ? { actorId: log.actorId } : {}),
      ...(actorName ? { actorName } : {}),
      ...(confirmed ? {} : { from, to }),
    });
  }
  return entries;
}
