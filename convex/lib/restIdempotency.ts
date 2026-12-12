/**
 * Idempotência das escritas REST com efeito externo que não têm um doc próprio
 * onde guardar a chave (a agenda guarda em `schedAppointments.idempotencyKey`).
 * Hoje: `POST /api/v1/conversations/send-template`.
 *
 * Regra (conservadora): a chave vale 24 h por (org, escopo, ator). O ator é o membro dono
 * da API key: dois agentes da mesma org podem usar a mesma chave sem colidir. Mesma chave com os
 * mesmos dados devolve o resultado da 1ª chamada sem reenviar; mesma chave com
 * outros dados = erro com `IDEMPOTENCY_KEY_REUSED_PREFIX` (a rota responde 409).
 */
import type { MutationCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";

export const IDEMPOTENCY_KEY_REUSED_PREFIX = "IDEMPOTENCY_KEY_REUSED:";
export const REST_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
/** Linhas vencidas apagadas por gravação (limpeza gradual, sem cron). */
const CLEANUP_PER_WRITE = 3;

export type RestIdempotencyScope = Doc<"restIdempotencyKeys">["scope"];

/**
 * Chave vinda do cabeçalho `Idempotency-Key` ou do corpo. Ausente = sem
 * idempotência (`undefined`); presente e fora do formato = erro 400.
 */
export function parseRestIdempotencyKey(
  raw: unknown
): { ok: true; key: string | undefined } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === "") return { ok: true, key: undefined };
  if (typeof raw !== "string" || raw.length > 128 || !/^[A-Za-z0-9._:\-]+$/.test(raw)) {
    return {
      ok: false,
      error:
        "Chave de idempotência inválida: 1 a 128 caracteres (letras, números, . _ : -), no cabeçalho Idempotency-Key ou no campo idempotencyKey.",
    };
  }
  return { ok: true, key: raw };
}

/** JSON com as chaves dos objetos ordenadas (recursivo); a ordem das LISTAS é preservada. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? "null" : canonicalJson(v))).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
}

/**
 * FNV-1a 32 bits em hex sobre o JSON canônico: só para comparar os dados de duas chamadas,
 * não é segurança. Insensível à ordem das chaves (o cliente pode serializar `components` de
 * outro jeito na repetição).
 */
export function fingerprintOf(parts: readonly unknown[]): string {
  const text = canonicalJson(parts);
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${text.length}:${h.toString(16)}`;
}

/** Linha viva (não vencida) da chave, ou null. */
export async function findRestIdempotency(
  ctx: MutationCtx,
  args: {
    organizationId: Id<"organizations">;
    scope: RestIdempotencyScope;
    actorMemberId: Id<"teamMembers">;
    key: string;
    now: number;
  }
): Promise<Doc<"restIdempotencyKeys"> | null> {
  const row = await ctx.db
    .query("restIdempotencyKeys")
    .withIndex("by_organization_and_scope_and_actor_and_key", (q) =>
      q
        .eq("organizationId", args.organizationId)
        .eq("scope", args.scope)
        .eq("actorMemberId", args.actorMemberId)
        .eq("key", args.key)
    )
    .first();
  if (!row || row.createdAt <= args.now - REST_IDEMPOTENCY_TTL_MS) return null;
  return row;
}

/**
 * Resolve uma repetição: devolve a linha quando é a MESMA chamada (mesma
 * impressão), lança o erro de chave reaproveitada quando os dados diferem e
 * devolve null quando a chave é nova (ou venceu).
 */
export async function matchRestIdempotency(
  ctx: MutationCtx,
  args: {
    organizationId: Id<"organizations">;
    scope: RestIdempotencyScope;
    actorMemberId: Id<"teamMembers">;
    key: string;
    fingerprint: string;
    now: number;
  },
  makeError: (message: string) => Error
): Promise<Doc<"restIdempotencyKeys"> | null> {
  const row = await findRestIdempotency(ctx, args);
  if (!row) return null;
  if (row.fingerprint !== args.fingerprint) {
    throw makeError(
      `${IDEMPOTENCY_KEY_REUSED_PREFIX} Esta chave de idempotência já foi usada com outros dados. Use uma chave nova para um envio novo.`
    );
  }
  return row;
}

/** Grava a chave (substitui uma linha vencida da mesma chave) e apaga algumas linhas vencidas da org. */
export async function recordRestIdempotency(
  ctx: MutationCtx,
  args: {
    organizationId: Id<"organizations">;
    scope: RestIdempotencyScope;
    actorMemberId: Id<"teamMembers">;
    key: string;
    fingerprint: string;
    conversationId?: Id<"conversations">;
    messageId?: Id<"messages">;
    now: number;
  }
): Promise<void> {
  const stale = await ctx.db
    .query("restIdempotencyKeys")
    .withIndex("by_organization_and_scope_and_actor_and_key", (q) =>
      q
        .eq("organizationId", args.organizationId)
        .eq("scope", args.scope)
        .eq("actorMemberId", args.actorMemberId)
        .eq("key", args.key)
    )
    .take(10);
  for (const row of stale) await ctx.db.delete(row._id);
  const expired = await ctx.db
    .query("restIdempotencyKeys")
    .withIndex("by_organization_and_created_at", (q) =>
      q.eq("organizationId", args.organizationId).lte("createdAt", args.now - REST_IDEMPOTENCY_TTL_MS)
    )
    .take(CLEANUP_PER_WRITE);
  for (const row of expired) await ctx.db.delete(row._id);
  await ctx.db.insert("restIdempotencyKeys", {
    organizationId: args.organizationId,
    scope: args.scope,
    actorMemberId: args.actorMemberId,
    key: args.key,
    fingerprint: args.fingerprint,
    ...(args.conversationId ? { conversationId: args.conversationId } : {}),
    ...(args.messageId ? { messageId: args.messageId } : {}),
    createdAt: args.now,
  });
}
