/**
 * Rotas `/api/v1/catalog/*`: leitura do pedido e chamada das `internal*` de `catalogRest.ts`. A chave, a permissão da rota,
 * a idempotência e a resposta HTTP são de `router.ts`. Pedido malformado lança `ConvexError` (400 na rota); tipo de
 * campo errado é recusado pelo validador da função.
 */
import { ConvexError } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import type { ApiKeyActsAs } from "./agentActor";
import { CATALOG_LIMITS } from "./catalog";
import { ITEM_NOT_FOUND } from "./catalogAccess";
import { LIST_PAGE } from "./catalogListFilter";
import type { Permissions } from "./permissions";

export type CatalogRestAuth = {
  organizationId: Id<"organizations">;
  teamMemberId: Id<"teamMembers">;
  permissions: Permissions;
  actsAs?: ApiKeyActsAs;
};
type Body = Record<string, unknown>;

const actorOf = (auth: CatalogRestAuth) => ({
  organizationId: auth.organizationId,
  actorMemberId: auth.teamMemberId,
  actorPermissions: auth.permissions,
  ...(auth.actsAs ? { actorActsAs: auth.actsAs } : {}),
});

// ── Gravações simultâneas ─────────────────────────────────────────────────
// Total, vocabulário e opções de filtro são poucas linhas por organização, gravadas na mesma transação do item (é o que
// mantém o teto de itens sem corrida). Muitas gravações em paralelo disputam essas linhas e o Convex pode esgotar as
// tentativas dele. A mutation que falhou assim não gravou nada: repetir é seguro.

export const WRITE_CONFLICT_MESSAGE =
  "Muitas gravações no catálogo ao mesmo tempo: esta não foi feita. Repita o pedido em alguns segundos, de preferência um de cada vez ou pelo upsert em lote.";
const WRITE_CONFLICT = /changed while this mutation was being run|OptimisticConcurrencyControlFailure/;
const RETRY_DELAYS_MS = [200, 400, 800, 1600];

/**
 * O erro é de conflito de escrita do Convex? Também vale para o que acontece fora da gravação do item (a marca de uso da
 * chave, numa rajada): o texto traz nome de tabela e id de documento e não sai para quem chama.
 */
export const isWriteConflict = (error: unknown): boolean => WRITE_CONFLICT.test(error instanceof Error ? error.message : String(error));

async function retryOnWriteConflict<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      if (!isWriteConflict(error)) throw error;
      if (attempt >= RETRY_DELAYS_MS.length) throw new ConvexError(WRITE_CONFLICT_MESSAGE);
      // Espera sorteada, para os pedidos que bateram juntos não voltarem juntos.
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt] * (0.5 + Math.random())));
    }
  }
}

/** Situação HTTP de uma recusa do catálogo; `null` = não é do catálogo (chave, limite, validador, falha interna). */
export function catalogErrorStatus(message: string): 400 | 403 | 404 | 503 | null {
  if (message === WRITE_CONFLICT_MESSAGE) return 503;
  if (message === ITEM_NOT_FOUND) return 404;
  // Desligado no meio do pedido; antes disso a chave já não tem a permissão da rota.
  if (/^Módulo não habilitado/.test(message)) return 403;
  if (/^Você (não tem permissão|não pode|só pode)/.test(message)) return 403;
  return null;
}

// ── Leitura do pedido ─────────────────────────────────────────────────────

/** Só os campos conhecidos: um nome errado é recusado em vez de ignorado, senão o agente acha que gravou. */
function readFields(raw: Body, allowed: readonly string[], where = ""): Body {
  const unknown = Object.keys(raw).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) {
    throw new ConvexError(`Campo desconhecido${where}: ${unknown.slice(0, 5).map((key) => key.slice(0, 40)).join(", ")}. Aceitos: ${allowed.join(", ")}`);
  }
  return Object.fromEntries(Object.entries(raw).filter(([, value]) => value !== undefined));
}

const REF_KEYS = ["id", "code", "externalCode"] as const;
type ItemRef = { id?: Id<"catalogItems">; code?: string; externalCode?: string };

function readRef(source: Body): ItemRef {
  const sent = REF_KEYS.filter((key) => source[key] !== undefined && source[key] !== null && source[key] !== "");
  if (sent.length !== 1) throw new ConvexError("Identifique o item por um destes: id, code ou externalCode");
  const value = source[sent[0]];
  if (typeof value !== "string") throw new ConvexError(`${sent[0]} precisa ser um texto`);
  return { [sent[0]]: value } as ItemRef;
}

export const CATALOG_WRITE_KEYS = [
  "code", "externalCode", "name", "aliases", "brand", "category", "description", "itemType", "priceMode", "priceCents",
  "compareAtPriceCents", "availability", "quantity", "availabilityNote", "visible", "imageUrls", "tags", "attributes",
  "variants", "fields", "link", "ownerMemberId", "visibility",
] as const;
const CLEAR_TO_TEXT = ["externalCode", "brand", "category", "description", "availabilityNote", "link"];
const CLEAR_TO_LIST = ["aliases", "tags", "attributes", "variants", "imageUrls"];
/** `null` com sentido próprio no núcleo. */
const NULLABLE = ["compareAtPriceCents", "quantity", "ownerMemberId"];

/** `null` = apagar: vira o "vazio" de cada tipo. Nos demais campos não há o que apagar. */
function emptyNulls(item: Body): Body {
  return Object.fromEntries(
    Object.entries(item).map(([key, value]) => {
      if (value !== null || NULLABLE.includes(key)) return [key, value];
      if (CLEAR_TO_TEXT.includes(key)) return [key, ""];
      if (CLEAR_TO_LIST.includes(key)) return [key, []];
      throw new ConvexError(`${key} não pode ser null`);
    }),
  );
}

function readImageUrls(raw: unknown): string[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.some((url) => typeof url !== "string")) throw new ConvexError("imageUrls precisa ser uma lista de endereços");
  const urls = [...new Set((raw as string[]).map((url) => url.trim()).filter(Boolean))];
  if (urls.length > CATALOG_LIMITS.images) throw new ConvexError(`Cada item aceita no máximo ${CATALOG_LIMITS.images} fotos`);
  if (urls.some((url) => url.length > CATALOG_LIMITS.imageUrl)) throw new ConvexError("Endereço de foto longo demais");
  return urls;
}

export type ItemWriteRequest = { ref?: ItemRef; item: Body; imageUrls?: string[] };

export function readCreateRequest(body: Body): ItemWriteRequest {
  const { idempotencyKey: _key, imageUrls, ...item } = emptyNulls(readFields(body, [...CATALOG_WRITE_KEYS, "idempotencyKey"]));
  return { item, imageUrls: readImageUrls(imageUrls) };
}

/** `code` e `externalCode` do corpo IDENTIFICAM o item; os novos vão em `newCode` e `newExternalCode`. */
export function readUpdateRequest(body: Body): ItemWriteRequest & { ref: ItemRef } {
  const allowed = ["id", "newCode", "newExternalCode", ...CATALOG_WRITE_KEYS];
  const { id, code, externalCode, newCode, newExternalCode, imageUrls, ...sent } = readFields(body, allowed);
  const ref = readRef({ id, code, externalCode });
  const item = emptyNulls({ ...sent, ...(newCode !== undefined ? { code: newCode } : {}), ...(newExternalCode !== undefined ? { externalCode: newExternalCode } : {}) });
  const photos = imageUrls === null ? [] : readImageUrls(imageUrls);
  if (Object.keys(item).length === 0 && photos === undefined) throw new ConvexError("Envie ao menos um campo para alterar");
  return { ref, item, imageUrls: photos };
}

/** Nome do campo na linha → o que `importItemsCore` apaga. */
const LINE_CLEAR: Record<string, string> = {
  brand: "brand", category: "category", description: "description", compareAtPriceCents: "compareAtPrice",
  aliases: "aliases", tags: "tags", attributes: "attributes", variants: "variants",
};
export const CATALOG_LINE_KEYS = CATALOG_WRITE_KEYS.filter((key) => !["availabilityNote", "link", "ownerMemberId"].includes(key));

export function readUpsertRequest(body: Body) {
  const { idempotencyKey: _key, items, dryRun = false, ownerMemberId, visibility } = readFields(body, ["items", "dryRun", "ownerMemberId", "visibility", "idempotencyKey"]);
  if (!Array.isArray(items)) throw new ConvexError("items precisa ser uma lista");
  if (typeof dryRun !== "boolean") throw new ConvexError("dryRun precisa ser true ou false");
  const lines = items.map((raw: unknown, index) => {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new ConvexError(`items[${index}] precisa ser um objeto`);
    const line = readFields(raw as Body, CATALOG_LINE_KEYS, ` em items[${index}]`);
    const clear: string[] = [];
    for (const [key, value] of Object.entries(line)) {
      if (value !== null || key === "quantity") continue;
      if (!LINE_CLEAR[key]) throw new ConvexError(`items[${index}].${key} não pode ser null`);
      clear.push(LINE_CLEAR[key]);
      delete line[key];
    }
    return { ...line, ...(clear.length ? { clear } : {}) };
  });
  return { items: lines, dryRun, ...(ownerMemberId !== undefined ? { ownerMemberId } : {}), ...(visibility !== undefined ? { visibility } : {}) };
}

// ── Chamadas ──────────────────────────────────────────────────────────────
// Os corpos seguem sem tipo até o validador da função, que recusa o que não servir (400).

/* eslint-disable @typescript-eslint/no-explicit-any */

export const CATALOG_LIST_PARAMS = [
  "q", "view", "category", "brand", "tag", "missing", "availability", "visible", "itemType", "minPriceCents", "maxPriceCents",
  "fieldFilters", "limit", "cursor",
];
const TEXT_FILTERS = ["category", "brand", "tag", "missing", "availability", "itemType"];

export async function restListItems(ctx: ActionCtx, auth: CatalogRestAuth, params: URLSearchParams): Promise<Body> {
  const raw = readFields(Object.fromEntries(params), CATALOG_LIST_PARAMS) as Record<string, string>;
  const query = raw.q?.trim();
  if (query && raw.cursor) throw new ConvexError("A busca (q) não tem páginas: tire o cursor");
  const filters: Body = {};
  for (const key of TEXT_FILTERS) if (raw[key]) filters[key] = raw[key];
  if (raw.visible) {
    if (raw.visible !== "true" && raw.visible !== "false") throw new ConvexError("visible precisa ser true ou false");
    filters.visible = raw.visible === "true";
  }
  for (const key of ["minPriceCents", "maxPriceCents"]) {
    if (!raw[key]) continue;
    if (!/^\d{1,12}$/.test(raw[key])) throw new ConvexError(`${key} precisa ser um número inteiro de centavos`);
    filters[key] = Number(raw[key]);
  }
  if (raw.fieldFilters) {
    try {
      filters.fieldFilters = JSON.parse(raw.fieldFilters);
    } catch {
      throw new ConvexError('fieldFilters precisa ser JSON: [{"key":"quartos","op":"gte","value":2}]');
    }
  }
  const limit = raw.limit ? Number(raw.limit) : LIST_PAGE.standard;
  if (!Number.isFinite(limit) || limit < 1) throw new ConvexError(`limit precisa ser um número entre 1 e ${LIST_PAGE.max}`);
  return await ctx.runQuery(internal.catalogRest.internalListItems, {
    ...actorOf(auth),
    ...(query ? { query } : {}),
    ...(raw.view ? { view: raw.view as any } : {}),
    filters: filters as any,
    now: Date.now(),
    limit: Math.min(Math.floor(limit), LIST_PAGE.max),
    cursor: raw.cursor || null,
  });
}

export async function restGetItem(ctx: ActionCtx, auth: CatalogRestAuth, params: URLSearchParams): Promise<Body> {
  const ref = readRef(readFields(Object.fromEntries(params), REF_KEYS));
  return { item: await ctx.runQuery(internal.catalogRest.internalGetItem, { ...actorOf(auth), ref, now: Date.now() }) };
}

export async function restListFields(ctx: ActionCtx, auth: CatalogRestAuth): Promise<Body> {
  return await ctx.runQuery(internal.catalogRest.internalListFields, actorOf(auth));
}

type PhotoWarning = { url: string; message: string };

/**
 * Autoriza → baixa as fotos novas → grava. A foto que o item já tem não é baixada de novo. Falha de foto vira aviso; se
 * nenhuma das pedidas ficou, o item existente mantém as que tinha (uma falha de rede não apaga a galeria).
 */
async function withPhotos<T>(
  ctx: ActionCtx,
  auth: CatalogRestAuth,
  request: ItemWriteRequest,
  save: (photos: { imageUrls?: string[]; uploadedFileIds?: Id<"files">[] }) => Promise<T>,
): Promise<T & { photoWarnings: PhotoWarning[] }> {
  const actor = actorOf(auth);
  const { ref, item, imageUrls } = request;
  const { currentImageUrls } = await ctx.runQuery(internal.catalogRest.internalPrepareWrite, { ...actor, ...(ref ? { ref } : {}), item: item as any });
  if (!imageUrls) return { ...(await save({})), photoWarnings: [] };
  const wanted = imageUrls.filter((url) => !currentImageUrls.includes(url));
  const photos = wanted.length > 0 ? await ctx.runAction(internal.catalogRestPhotos.internalImportPhotos, { actor, urls: wanted }) : [];
  const stored = new Map<string, { url: string; fileId: Id<"files"> }>();
  const photoWarnings: PhotoWarning[] = [];
  for (const photo of photos) {
    if (photo.ok) stored.set(photo.sourceUrl, photo);
    else photoWarnings.push({ url: photo.sourceUrl, message: photo.message });
  }
  const kept = imageUrls.flatMap((url) => stored.get(url)?.url ?? (currentImageUrls.includes(url) ? [url] : []));
  const uploadedFileIds = [...stored.values()].map((photo) => photo.fileId);
  try {
    const saved = await save(imageUrls.length > 0 && kept.length === 0 ? {} : { imageUrls: kept, uploadedFileIds });
    return { ...saved, photoWarnings };
  } catch (error) {
    if (uploadedFileIds.length > 0) {
      await ctx.runMutation(internal.catalogRest.internalDiscardPhotos, { ...actor, fileIds: uploadedFileIds }).catch(() => undefined);
    }
    throw error;
  }
}

export async function restCreateItem(ctx: ActionCtx, auth: CatalogRestAuth, request: ItemWriteRequest): Promise<Body> {
  const saved = await withPhotos(ctx, auth, request, (photos) =>
    retryOnWriteConflict(() => ctx.runMutation(internal.catalogRest.internalCreateItem, { ...actorOf(auth), item: request.item as any, ...photos })),
  );
  return { success: true, ...saved };
}

export async function restUpdateItem(ctx: ActionCtx, auth: CatalogRestAuth, body: Body): Promise<Body> {
  const request = readUpdateRequest(body);
  const saved = await withPhotos(ctx, auth, request, (photos) =>
    retryOnWriteConflict(() =>
      ctx.runMutation(internal.catalogRest.internalUpdateItem, { ...actorOf(auth), ref: request.ref, item: request.item as any, ...photos }),
    ),
  );
  return { success: true, ...saved };
}

export async function restSetAvailability(ctx: ActionCtx, auth: CatalogRestAuth, body: Body): Promise<Body> {
  const { id, code, externalCode, ...patch } = readFields(body, [...REF_KEYS, "availability", "quantity", "note", "reopen", "confirm"]);
  const ref = readRef({ id, code, externalCode });
  if (patch.note === null) patch.note = "";
  if (Object.keys(patch).length === 0) throw new ConvexError("Envie availability, quantity, note, reopen ou confirm");
  return { success: true, ...(await retryOnWriteConflict(() => ctx.runMutation(internal.catalogRest.internalSetAvailability, { ...actorOf(auth), ref, ...(patch as any) }))) };
}

export async function restUpsertItems(ctx: ActionCtx, auth: CatalogRestAuth, request: ReturnType<typeof readUpsertRequest>): Promise<Body> {
  return { success: true, ...(await retryOnWriteConflict(() => ctx.runMutation(internal.catalogRest.internalUpsertItems, { ...actorOf(auth), ...(request as any) }))) };
}

export async function restArchiveItem(ctx: ActionCtx, auth: CatalogRestAuth, body: Body): Promise<Body> {
  const { archived = true, ...source } = readFields(body, [...REF_KEYS, "archived"]);
  return { success: true, ...(await retryOnWriteConflict(() => ctx.runMutation(internal.catalogRest.internalArchiveItem, { ...actorOf(auth), ref: readRef(source), archived: archived as any }))) };
}

export async function restFlagItem(ctx: ActionCtx, auth: CatalogRestAuth, body: Body): Promise<Body> {
  const { reason, note, ...source } = readFields(body, [...REF_KEYS, "reason", "note"]);
  if (typeof reason !== "string") throw new ConvexError("Informe reason (o motivo da sinalização)");
  const ref = readRef(source);
  return { success: true, ...(await retryOnWriteConflict(() => ctx.runMutation(internal.catalogRest.internalFlagItem, { ...actorOf(auth), ref, reason: reason as any, ...(note ? { note: note as any } : {}) }))) };
}
