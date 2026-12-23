/**
 * Catálogo — quem assina a auditoria e os webhooks `catalog.item.*`. Não autoriza nada.
 *
 * Os eventos saem da COMPARAÇÃO do item antes × depois, na própria escrita: `openItemWrites` (cadastro, formulário, massa,
 * importação, desfazer) emite no `flush`; quem grava um campo solto com `db.patch` chama `emitItemChange`. Assim app, API e
 * planilha emitem igual, e gravar sem mudar nada público (backfill, carimbos) não emite.
 *
 * PRIVACIDADE: webhook e feed de eventos são da organização INTEIRA, e o item de gestão só o dono e a gestão veem.
 *  - item `admins` nunca emite (nem o id: diria que ele existe);
 *  - item que DEIXA de ser da equipe emite um `updated` só com o id e a visibilidade nova, para a integração descartar a
 *    cópia que já tinha; nome, preço e o resto não vão;
 *  - item que PASSA a ser da equipe emite `updated` completo;
 *  - item da equipe EXCLUÍDO emite `removed` só com o id e o código; o código automático contém o nome e não vai;
 *  - a observação da disponibilidade é texto livre: só o nome do campo entra em `changedFields`.
 *
 * VOLUME: um evento por item. As mutations em lote param em 100 itens, então o teto por transação é o do lote.
 * EXCEÇÃO: a importação por planilha do app (`catalog.importProducts`) e o desfazer dela mandam UM `catalog.items.imported`
 * por lote (`emitImportSummary`), porque um arquivo de 5.000 linhas dispararia 5.000 eventos. O resumo leva os ids, para a
 * integração reler só o que mudou. Sem webhook inscrito e com o feed desligado, o custo é o da porta: duas leituras de
 * índice por transação.
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { typedAutoCode } from "./catalog";
import type { CatalogMemberViewer } from "./catalogAccess";
import { visibilityOf } from "./catalogScope";
import { scheduleWebhookEvent } from "./webhookDispatch";

// ── Auditoria ─────────────────────────────────────────────────────────────

export type CatalogActor = {
  memberId: Id<"teamMembers">;
  actorType: "human" | "ai" | "api";
  /** Vai junto de `metadata` do registro. Ausente = pelo app. */
  via?: { via: "api"; actsAs?: "agent" };
};

/** Membro IA = `ai`, no app ou por chave; pessoa por chave de API = `api` (chave de agente fica dita em `metadata.actsAs`). */
export function catalogActor(viewer: Pick<CatalogMemberViewer, "member" | "viaApiKey" | "agentKey">): CatalogActor {
  return {
    memberId: viewer.member._id,
    actorType: viewer.member.type === "ai" ? "ai" : viewer.viaApiKey ? "api" : "human",
    ...(viewer.viaApiKey ? { via: { via: "api" as const, ...(viewer.agentKey ? { actsAs: "agent" as const } : {}) } } : {}),
  };
}

// ── Eventos ───────────────────────────────────────────────────────────────

type EventItem = Pick<
  Doc<"catalogItems">,
  | "code" | "externalCode" | "name" | "aliases" | "brand" | "category" | "description" | "itemType" | "priceMode"
  | "priceCents" | "compareAtPriceCents" | "scheduledPrices" | "visible" | "visibility" | "ownerMemberId" | "imageUrls"
  | "tags" | "attributes" | "variants" | "fields" | "link" | "attachments" | "availability" | "quantity" | "availabilityNote"
>;

const AVAILABILITY_KEYS = ["availability", "quantity", "availabilityNote"] as const;
const CONTENT_KEYS = [
  "code", "externalCode", "name", "aliases", "brand", "category", "description", "itemType", "priceMode", "priceCents",
  "compareAtPriceCents", "scheduledPrices", "visible", "ownerMemberId", "imageUrls", "tags", "attributes", "variants",
  "fields", "link", "attachments",
] as const;

/** Compara conteúdo: ordem das chaves não conta, e ausente, lista vazia e objeto vazio são "sem valor". */
function stable(value: unknown): string {
  if (Array.isArray(value)) return value.length ? `[${value.map(stable).join(",")}]` : "null";
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  const entries = Object.entries(value).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1));
  return entries.length ? `{${entries.map(([k, x]) => `${JSON.stringify(k)}:${stable(x)}`).join(",")}}` : "null";
}
const changedKeys = <K extends keyof EventItem>(before: EventItem, after: EventItem, keys: readonly K[]) =>
  keys.filter((key) => stable(before[key]) !== stable(after[key]));

function summary(itemId: Id<"catalogItems">, item: EventItem) {
  return {
    itemId,
    code: item.code,
    ...(item.externalCode ? { externalCode: item.externalCode } : {}),
    name: item.name,
    ...(item.brand ? { brand: item.brand } : {}),
    ...(item.category ? { category: item.category } : {}),
    ...(item.itemType ? { itemType: item.itemType } : {}),
    ...(item.priceMode ? { priceMode: item.priceMode } : {}),
    priceCents: item.priceCents,
    availability: item.availability,
    ...(item.quantity !== undefined ? { quantity: item.quantity } : {}),
    visible: item.visible,
    visibility: visibilityOf(item),
    ...(item.ownerMemberId ? { ownerMemberId: item.ownerMemberId } : {}),
  };
}

/** `before: null` = item criado. Exclusão: `emitItemRemoved`. */
export async function emitItemChange(
  ctx: MutationCtx,
  args: { organizationId: Id<"organizations">; itemId: Id<"catalogItems">; before: EventItem | null; after: EventItem },
): Promise<void> {
  const { organizationId, itemId, before, after } = args;
  const shared = visibilityOf(after) === "team";
  if (!before) {
    if (shared) await scheduleWebhookEvent(ctx, { organizationId, event: "catalog.item.created", payload: summary(itemId, after) });
    return;
  }
  const wasShared = visibilityOf(before) === "team";
  if (!shared) {
    if (!wasShared) return;
    const payload = { itemId, visibility: visibilityOf(after), changedFields: ["visibility"] };
    await scheduleWebhookEvent(ctx, { organizationId, event: "catalog.item.updated", payload });
    return;
  }
  const changedFields: string[] = [...(wasShared ? [] : ["visibility"]), ...changedKeys(before, after, CONTENT_KEYS)];
  if (changedFields.length > 0) {
    await scheduleWebhookEvent(ctx, { organizationId, event: "catalog.item.updated", payload: { ...summary(itemId, after), changedFields } });
  }
  const moved = changedKeys(before, after, AVAILABILITY_KEYS);
  if (moved.length === 0) return;
  const payload = {
    ...summary(itemId, after),
    // Antes de ser da equipe, a disponibilidade era assunto da gestão.
    ...(wasShared ? { previousAvailability: before.availability, ...(before.quantity !== undefined ? { previousQuantity: before.quantity } : {}) } : {}),
    changedFields: moved,
  };
  await scheduleWebhookEvent(ctx, { organizationId, event: "catalog.item.availability_changed", payload });
}

/** Item excluído: a integração descarta a cópia. O que o desfazer da importação exclui vai em `emitImportSummary`. */
export async function emitItemRemoved(
  ctx: MutationCtx,
  item: Pick<Doc<"catalogItems">, "_id" | "organizationId" | "code" | "visibility">,
): Promise<void> {
  if (visibilityOf(item) !== "team") return;
  const payload = { itemId: item._id, ...(typedAutoCode(item) ? {} : { code: item.code }) };
  await scheduleWebhookEvent(ctx, { organizationId: item.organizationId, event: "catalog.item.removed", payload });
}

/**
 * O resumo de um lote da planilha, no lugar dos eventos por item. Mesma privacidade: item de gestão não conta nem leva
 * id; o que DEIXOU de ser da equipe, ou foi excluído pelo desfazer, vai só em `removedItemIds` (descarte a cópia); lote sem
 * nada da equipe não emite.
 */
export async function emitImportSummary(
  ctx: MutationCtx,
  args: {
    organizationId: Id<"organizations">;
    runId?: Id<"catalogImportRuns">;
    changes: readonly { itemId: Id<"catalogItems">; before: EventItem | null; after: EventItem }[];
    removed?: readonly Pick<Doc<"catalogItems">, "_id" | "visibility">[];
  },
): Promise<void> {
  const createdItemIds: Id<"catalogItems">[] = [];
  const updatedItemIds: Id<"catalogItems">[] = [];
  const removedItemIds = (args.removed ?? []).filter((item) => visibilityOf(item) === "team").map((item) => item._id);
  for (const { itemId, before, after } of args.changes) {
    const shared = visibilityOf(after) === "team";
    const wasShared = before !== null && visibilityOf(before) === "team";
    if (!shared) {
      if (wasShared) removedItemIds.push(itemId);
    } else if (!before) {
      createdItemIds.push(itemId);
    } else if (!wasShared || changedKeys(before, after, CONTENT_KEYS).length > 0 || changedKeys(before, after, AVAILABILITY_KEYS).length > 0) {
      updatedItemIds.push(itemId);
    }
  }
  if (createdItemIds.length + updatedItemIds.length + removedItemIds.length === 0) return;
  const payload = {
    ...(args.runId ? { runId: args.runId } : {}),
    created: createdItemIds.length,
    updated: updatedItemIds.length,
    removed: removedItemIds.length,
    createdItemIds,
    updatedItemIds,
    removedItemIds,
  };
  await scheduleWebhookEvent(ctx, { organizationId: args.organizationId, event: "catalog.items.imported", payload });
}
