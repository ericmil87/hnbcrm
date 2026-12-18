/**
 * Cursor das listas da REST, conferido na BORDA (E2E-3, defeito 1). Antes, `GET /leads?cursor=abc` (e as outras
 * listas por "timestamp|id") respondia 200 com lista vazia e `hasMore: false`: o `Number("abc")` virava NaN, o filtro
 * descartava tudo e o cliente concluía que a lista tinha acabado. Agora todo cursor fora do formato da rota = 400
 * `invalid_cursor`, e o erro de cursor do `.paginate()` do Convex (cursor opaco de outra consulta) vira o mesmo 400.
 *
 * Puro (sem ctx): a rota escolhe o formato e responde com `invalidCursorBody()`.
 */
import { decodeSyncCursor } from "./syncUpdated";
import { parseQueueCursor } from "./conversationRestView";
import { parseDueCursor, isPaginationCursorError } from "./cursor";

export const INVALID_CURSOR_CODE = "invalid_cursor";
export const INVALID_CURSOR_MESSAGE =
  "Invalid cursor: use nextCursor from the previous page, or start over without cursor";

/**
 * Formatos de cursor das listas:
 * - `creation`: "timestamp|id" (`_creationTime` ou `createdAt` + `_id`): leads, contatos, conversas, repasses,
 *   atividades, auditoria, tarefas, comentários.
 * - `sync`: cursor de `updatedSince`/`since` ("u1.…").
 * - `queue`: fila do inbox ("lm|lastMessageAt|_creationTime|id").
 * - `due`: tarefas vencidas ("dueDate|_creationTime|id").
 * - `numberPair`: "número|número" (eventos do calendário, agendamentos).
 * - `opaque`: cursor do `.paginate()` do Convex: só o erro do Convex diz se é válido (ver `isRestCursorError`).
 */
export type RestCursorKind = "creation" | "sync" | "queue" | "due" | "numberPair" | "opaque";

const MAX_CURSOR_LENGTH = 4096;
// Id de documento: letras/dígitos (o `convex-test` usa "123;tabela", por isso o `;`).
const DOC_ID = /^[A-Za-z0-9;_-]{1,64}$/;

const finiteNumber = (raw: string | undefined): boolean =>
  raw !== undefined && raw.trim() !== "" && Number.isFinite(Number(raw));

/** O cursor (já sem `?cursor=` vazio) está no formato da rota? Ausente = válido (primeira página). */
export function isValidRestCursor(raw: string | null | undefined, kind: RestCursorKind): boolean {
  if (raw === null || raw === undefined || raw === "") return true;
  if (raw.length > MAX_CURSOR_LENGTH) return false;
  switch (kind) {
    case "creation": {
      const parts = raw.split("|");
      return parts.length === 2 && finiteNumber(parts[0]) && Number(parts[0]) >= 0 && DOC_ID.test(parts[1]);
    }
    case "sync":
      return decodeSyncCursor(raw) !== "invalid";
    case "queue":
      return parseQueueCursor(raw) !== "invalid";
    case "due":
      return parseDueCursor(raw) !== "invalid";
    case "numberPair": {
      const parts = raw.split("|");
      return parts.length === 2 && finiteNumber(parts[0]) && finiteNumber(parts[1]);
    }
    case "opaque":
      return !/\s/.test(raw);
  }
}

/**
 * O erro que voltou da consulta é de CURSOR? Vale o erro do `.paginate()` do Convex (`isPaginationCursorError`) e os
 * textos dos núcleos ("cursor inválido…", "Cursor inválido."). Só se aplica quando a requisição TROUXE cursor: sem
 * cursor, um erro com a palavra "cursor" não é culpa do cliente e sobe como veio.
 */
export function isRestCursorError(error: unknown, hadCursor: boolean): boolean {
  return hadCursor && isPaginationCursorError(error);
}

export function invalidCursorBody(): { error: string; code: typeof INVALID_CURSOR_CODE } {
  return { error: INVALID_CURSOR_MESSAGE, code: INVALID_CURSOR_CODE };
}
