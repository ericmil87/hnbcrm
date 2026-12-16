/**
 * Contatos fora do CRM — troca do nome/telefone do contato por "contato removido" nas linhas antigas de
 * `auditLogs` (puro, sem `ctx`). Quem lê as linhas (por `by_entity`) e grava o patch é
 * `lib/ignoredChatsOps.ts`, na fase `redact` da limpeza.
 *
 * As "agulhas" (nome completo, título do lead, telefone nas duas grafias do 9º dígito, e-mail) saem dos
 * documentos VIVOS a cada execução e nunca vão para argumento de job agendado (o `_scheduled_functions`
 * guarda os argumentos). Agulha curta (< 4 caracteres) é descartada: trocar "Ana" apagaria pedaços de
 * outras palavras e nomes de membros.
 *
 * Idempotente: depois do patch nenhuma agulha sobra, então a segunda passada devolve `null` (só leitura).
 */
import { phoneLookupCandidates } from "./phone";
import { foldForSearch } from "./searchFold";

export const REDACTED_TEXT = "contato removido";
export const MIN_NEEDLE_LENGTH = 4;
/** Telefone só vira agulha com pelo menos 8 dígitos (evita apagar números curtos de outros campos). */
const MIN_PHONE_DIGITS = 8;

export type RedactionNeedles = readonly string[];

export type NeedleSource = {
  names?: ReadonlyArray<string | null | undefined>;
  phones?: ReadonlyArray<string | null | undefined>;
  emails?: ReadonlyArray<string | null | undefined>;
};

/** Agulhas únicas, da mais longa para a mais curta (a mais longa troca primeiro). */
export function buildNeedles(src: NeedleSource): string[] {
  const out = new Set<string>();
  const add = (s: string) => {
    const t = s.trim();
    if (t.length < MIN_NEEDLE_LENGTH) return;
    // Nunca uma agulha contida no próprio texto de troca (a passada nunca ficaria idempotente).
    if (REDACTED_TEXT.includes(t.toLowerCase())) return;
    out.add(t);
  };
  for (const name of src.names ?? []) {
    if (!name) continue;
    add(name);
    // `searchText` do contato é gravado dobrado (sem acento, minúsculas).
    const folded = foldForSearch(name);
    if (folded) add(folded);
  }
  for (const phone of src.phones ?? []) {
    const digits = (phone ?? "").replace(/\D+/g, "");
    if (digits.length < MIN_PHONE_DIGITS) continue;
    add(digits);
    for (const c of phoneLookupCandidates(digits)) if (c.length >= MIN_PHONE_DIGITS) add(c);
  }
  for (const email of src.emails ?? []) if (email) add(email);
  return [...out].sort((a, b) => b.length - a.length || (a < b ? -1 : 1));
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Troca toda ocorrência (sem diferenciar maiúsculas) de cada agulha. */
export function redactString(text: string, needles: RedactionNeedles): string {
  let out = text;
  for (const needle of needles) {
    if (!out.toLowerCase().includes(needle.toLowerCase())) continue;
    out = out.replace(new RegExp(escapeRegExp(needle), "gi"), REDACTED_TEXT);
  }
  return out;
}

/**
 * Formato de id do Convex: 31–37 caracteres [0-9a-z] sem separador (produção) ou "123;tabela" (convex-test).
 * Conservador: nome de pessoa não tem esse formato, e trocar um pedaço de id quebraria o link da auditoria.
 */
const CONVEX_ID_SHAPE = /^(?:[0-9a-z]{31,37}|\d+;[A-Za-z_]+)$/;
export function looksLikeConvexId(value: string): boolean {
  return CONVEX_ID_SHAPE.test(value);
}

/** Chave de id (`leadId`, `conversationIds`, `_id`): o valor nunca é texto livre. */
function isIdKey(key: string): boolean {
  return /(?:Id|Ids|_id)$/.test(key);
}

/** Recursivo sobre strings, listas e objetos (`metadata`/`changes` são `v.any`). Ids ficam intactos. */
export function redactValue(value: unknown, needles: RedactionNeedles): unknown {
  if (typeof value === "string") return looksLikeConvexId(value) ? value : redactString(value, needles);
  if (Array.isArray(value)) return value.map((v) => redactValue(v, needles));
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = isIdKey(k) ? v : redactValue(v, needles);
    return out;
  }
  return value;
}

type AuditLike = {
  description?: string;
  metadata?: Record<string, unknown>;
  changes?: { before?: Record<string, unknown>; after?: Record<string, unknown> };
};

export type AuditRedactionPatch = {
  description?: string;
  metadata: Record<string, unknown>;
  changes?: { before?: Record<string, unknown>; after?: Record<string, unknown> };
};

/**
 * Patch da linha, ou `null` quando nada nela contém uma agulha. O patch carimba
 * `metadata.redacted = {reason:"private_contact", at}` para a troca ficar visível em Auditoria.
 */
export function redactAuditRowPatch(row: AuditLike, needles: RedactionNeedles, at: number): AuditRedactionPatch | null {
  if (needles.length === 0) return null;
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  let changed = false;
  const description = row.description === undefined ? undefined : redactString(row.description, needles);
  if (description !== row.description) changed = true;
  const metadata = row.metadata === undefined ? undefined : (redactValue(row.metadata, needles) as Record<string, unknown>);
  if (!same(metadata, row.metadata)) changed = true;
  let changes: AuditRedactionPatch["changes"];
  if (row.changes !== undefined) {
    changes = redactValue(row.changes, needles) as AuditRedactionPatch["changes"];
    if (!same(changes, row.changes)) changed = true;
  }
  if (!changed) return null;
  return {
    ...(description !== row.description ? { description } : {}),
    metadata: { ...(metadata ?? {}), redacted: { reason: "private_contact", at } },
    ...(row.changes !== undefined && !same(changes, row.changes) ? { changes } : {}),
  };
}
