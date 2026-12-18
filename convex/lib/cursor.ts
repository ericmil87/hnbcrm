// Shared cursor-based pagination helpers.
// Cursor format: "timestamp|documentId"

/**
 * Parse a cursor string into its timestamp and document ID components.
 * Returns null if cursor is undefined or empty.
 */
export function parseCursor(cursor: string | undefined): { ts: number; id: string } | null {
  if (!cursor) return null;
  const [ts, id] = cursor.split("|");
  return { ts: Number(ts), id };
}

/**
 * Build a cursor string from a document's _creationTime and _id.
 */
export function buildCursorFromCreationTime(doc: { _creationTime: number; _id: string }): string {
  return `${doc._creationTime}|${doc._id}`;
}

/**
 * Build a cursor string from a document's explicit createdAt field and _id.
 */
export function buildCursorFromCreatedAt(doc: { createdAt: number; _id: string }): string {
  return `${doc.createdAt}|${doc._id}`;
}

/**
 * Apply cursor-based pagination to a list of documents.
 * Returns { items, nextCursor, hasMore }.
 *
 * @param docs - The fetched documents (should be over-read by at least 1)
 * @param limit - The requested page size
 * @param buildCursor - Function to build a cursor from the last item
 */
export function paginateResults<T>(
  docs: T[],
  limit: number,
  buildCursor: (doc: T) => string
): { items: T[]; nextCursor: string | null; hasMore: boolean } {
  const hasMore = docs.length > limit;
  const items = docs.slice(0, limit);
  const nextCursor = hasMore && items.length > 0 ? buildCursor(items[items.length - 1]) : null;
  return { items, nextCursor, hasMore };
}

/**
 * Cursor de listas ordenadas por prazo (`dueDate` desc, `_creationTime` desc):
 * "dueDate|_creationTime|documentId". Usado por `GET /api/v1/tasks/overdue`.
 * Devolve null para cursor ausente e `"invalid"` para um texto fora do formato
 * (inclusive o cursor antigo "timestamp|id"), para a rota responder 400 em vez
 * de recomeçar da 1ª página (um agente repetiria a mesma página para sempre).
 */
export function parseDueCursor(
  cursor: string | undefined
): { due: number; ts: number; id: string } | null | "invalid" {
  if (!cursor) return null;
  const parts = cursor.split("|");
  if (parts.length !== 3) return "invalid";
  const due = Number(parts[0]);
  const ts = Number(parts[1]);
  if (!Number.isFinite(due) || !Number.isFinite(ts) || !parts[2]) return "invalid";
  return { due, ts, id: parts[2] };
}

export function buildDueCursor(doc: { dueDate?: number; _creationTime: number; _id: string }): string {
  return `${doc.dueDate ?? 0}|${doc._creationTime}|${doc._id}`;
}

/**
 * O erro de `.paginate()` é de CURSOR (veio de outra consulta, de outro deployment, ou foi
 * editado)? Só esse vira 400 `invalid_cursor` na REST; qualquer outro erro (limite de leitura,
 * falha interna) sobe como veio, em vez de ser mascarado como "cursor inválido".
 */
export function isPaginationCursorError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return /cursor/i.test(message);
}
