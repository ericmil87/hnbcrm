/**
 * Sincronização incremental da REST (frente M, P1-4): `updatedSince` em `GET /leads`, `/contacts`, `/conversations`,
 * `/tasks` e `since` em `GET /handoffs`.
 *
 * Modo `updatedSince`: percorre o índice `by_organization_and_updated` em ordem CRESCENTE de `updatedAt` a partir do
 * instante pedido. Devolve os DOCUMENTOS (sem junções), e o cursor guarda a posição da última linha LIDA
 * (`updatedAt`, `_creationTime` e os ids já lidos naquele instante exato), então nada é pulado nem repetido dentro de
 * uma varredura, mesmo com vários registros no mesmo milissegundo. Um registro alterado DURANTE a varredura volta mais
 * adiante (o `updatedAt` dele subiu): a semântica é "ao menos uma vez", deduplique pelo `_id`.
 *
 * Visibilidade (carteira por responsável) é um predicado por linha sobre uma janela limitada
 * (`SYNC_SCAN_BUDGET`): página curta com `hasMore: true` = continue pelo `nextCursor`; nenhuma linha visível se perde.
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";

export const SYNC_SCAN_BUDGET = 1000;
export const SYNC_CURSOR_PREFIX = "u1.";

export type SyncCursor = { u: number; t: number; i: string[] };

export function encodeSyncCursor(c: SyncCursor): string {
  return SYNC_CURSOR_PREFIX + btoa(JSON.stringify(c)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** `null` = ausente; `"invalid"` = texto que não é cursor desta varredura (a rota responde 400). */
export function decodeSyncCursor(raw: string | undefined | null): SyncCursor | null | "invalid" {
  if (!raw) return null;
  if (!raw.startsWith(SYNC_CURSOR_PREFIX)) return "invalid";
  try {
    const b64 = raw.slice(SYNC_CURSOR_PREFIX.length).replace(/-/g, "+").replace(/_/g, "/");
    const p = JSON.parse(atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4)));
    if (
      p &&
      typeof p.u === "number" &&
      Number.isFinite(p.u) &&
      typeof p.t === "number" &&
      Number.isFinite(p.t) &&
      Array.isArray(p.i) &&
      p.i.length <= SYNC_SCAN_BUDGET &&
      p.i.every((x: unknown) => typeof x === "string")
    ) {
      return { u: p.u, t: p.t, i: p.i };
    }
  } catch {
    // inválido
  }
  return "invalid";
}

type SyncTable = "leads" | "contacts" | "conversations" | "tasks";

/**
 * Página do modo `updatedSince`. `visible` (opcional) = carteira do ator; ausente = vê tudo.
 * Sem cursor: começa em `updatedAt >= since`. Com cursor: continua da posição dele (o `since` é ignorado).
 */
export async function pageUpdatedSince<T extends SyncTable>(
  ctx: { db: QueryCtx["db"] },
  table: T,
  args: {
    organizationId: Id<"organizations">;
    since: number;
    cursor: SyncCursor | null;
    limit: number;
    visible?: (doc: Doc<T>) => Promise<boolean>;
  }
): Promise<{ items: Doc<T>[]; nextCursor: string | null; hasMore: boolean }> {
  const { organizationId, cursor, limit } = args;
  const db = ctx.db as any;
  const items: Doc<T>[] = [];
  let scanned = 0;
  let pos: SyncCursor | null = cursor ? { u: cursor.u, t: cursor.t, i: [...cursor.i] } : null;
  const seen = new Set(cursor?.i ?? []);
  let stoppedEarly = false;

  const step = async (row: Doc<T> & { updatedAt: number }): Promise<boolean> => {
    if (items.length >= limit || scanned >= SYNC_SCAN_BUDGET) {
      stoppedEarly = true;
      return false;
    }
    scanned += 1;
    if (pos && pos.u === row.updatedAt && pos.t === row._creationTime) pos.i.push(row._id);
    else pos = { u: row.updatedAt, t: row._creationTime, i: [row._id] };
    if (!args.visible || (await args.visible(row))) items.push(row);
    return true;
  };

  if (cursor) {
    const sameMs = db
      .query(table)
      .withIndex("by_organization_and_updated", (q: any) =>
        q.eq("organizationId", organizationId).eq("updatedAt", cursor.u).gte("_creationTime", cursor.t)
      );
    for await (const row of sameMs) {
      if (row._creationTime === cursor.t && seen.has(row._id)) continue;
      if (!(await step(row))) break;
    }
  }
  if (!stoppedEarly) {
    const rest = db
      .query(table)
      .withIndex("by_organization_and_updated", (q: any) =>
        cursor
          ? q.eq("organizationId", organizationId).gt("updatedAt", cursor.u)
          : q.eq("organizationId", organizationId).gte("updatedAt", args.since)
      );
    for await (const row of rest) {
      if (!(await step(row))) break;
    }
  }
  const p = pos as SyncCursor | null;
  return { items, nextCursor: stoppedEarly && p ? encodeSyncCursor(p) : null, hasMore: stoppedEarly };
}

// ── Repasses (`GET /handoffs?since=`) ──

/** Instante da última mudança de um repasse: criação ou desfecho (aceito/recusado/cancelado). */
export function handoffChangedAt(h: Pick<Doc<"handoffs">, "createdAt" | "resolvedAt">): number {
  return Math.max(h.createdAt, h.resolvedAt ?? 0);
}

/** Ordena por (instante da mudança, id) e pagina com o cursor `{u: instante, i: ids já lidos nele}`. Pura. */
export function pageHandoffsByChange<H extends Pick<Doc<"handoffs">, "_id" | "createdAt" | "resolvedAt">>(
  candidates: H[],
  args: { from: number; cursor: SyncCursor | null; limit: number; truncatedAt: number | null }
): { items: H[]; nextCursor: string | null; hasMore: boolean } {
  const seen = new Set(args.cursor?.i ?? []);
  const uniq = new Map<string, H>();
  for (const h of candidates) uniq.set(h._id, h);
  let pool = [...uniq.values()].filter((h) => {
    const at = handoffChangedAt(h);
    if (at < args.from) return false;
    if (args.cursor && at === args.cursor.u && seen.has(h._id)) return false;
    return true;
  });
  // Janela truncada: só é seguro devolver o que está ANTES do ponto de corte (o resto pode ter vizinhos não lidos).
  if (args.truncatedAt !== null) {
    const safe = pool.filter((h) => handoffChangedAt(h) < args.truncatedAt!);
    pool = safe.length > 0 ? safe : pool.filter((h) => handoffChangedAt(h) <= args.truncatedAt!);
  }
  pool.sort((a, b) => handoffChangedAt(a) - handoffChangedAt(b) || (a._id < b._id ? -1 : 1));
  const items = pool.slice(0, args.limit);
  const hasMore = pool.length > args.limit || args.truncatedAt !== null;
  if (items.length === 0) return { items, nextCursor: null, hasMore: false };
  const lastAt = handoffChangedAt(items[items.length - 1]);
  const idsAtLast = items.filter((h) => handoffChangedAt(h) === lastAt).map((h) => h._id as string);
  const carried = args.cursor && args.cursor.u === lastAt ? args.cursor.i : [];
  return {
    items,
    nextCursor: hasMore ? encodeSyncCursor({ u: lastAt, t: 0, i: [...carried, ...idsAtLast] }) : null,
    hasMore,
  };
}

