// Super-admin da PLATAFORMA (acima das organizações). Porta única: toda função
// pública que cruza organizações (painel /admin, suporte) chama
// `requirePlatformAdmin` antes de ler qualquer coisa. Não é um papel do RBAC por
// org (`lib/permissions.ts`) e não se mistura com ele.
//
// Quem é: e-mails listados em `PLATFORM_ADMIN_EMAILS` (env do deployment,
// separados por vírgula). É uma variável própria de propósito: o destinatário
// dos alertas (`PLATFORM_ALERT_EMAIL`) pode virar uma caixa compartilhada sem
// que isso conceda autoridade a ninguém.
//
// Fail-closed: sem a env, com a env vazia ou com conta de e-mail NÃO confirmado
// ninguém é super-admin. O cadastro não prova posse do e-mail (ver
// `convex/auth.ts`), então só o endereço não basta: exige
// `emailVerificationTime` (código de 6 dígitos, `lib/emailVerification.ts`).
import { getAuthUserId } from "@convex-dev/auth/server";
import { ConvexError } from "convex/values";
import type { QueryCtx, MutationCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { normalizeEmail } from "./emailAddress";

/** Mensagem única para "não é super-admin" (não revela se a conta existe na lista). */
export const PLATFORM_ADMIN_DENIED = "Acesso restrito à administração da plataforma.";

/** Lista normalizada da env. Aceita vírgula, ponto e vírgula e espaços como separador. */
export function parsePlatformAdminEmails(raw: string | undefined | null): string[] {
  if (!raw) return [];
  const out = new Set<string>();
  for (const part of raw.split(/[,;\s]+/)) {
    const email = normalizeEmail(part);
    if (email) out.add(email);
  }
  return [...out];
}

/** Regra pura (testável sem banco): e-mail na lista E confirmado. */
export function isPlatformAdminUser(
  user: Pick<Doc<"users">, "email" | "emailVerificationTime"> | null | undefined,
  rawAllowlist: string | undefined | null = process.env.PLATFORM_ADMIN_EMAILS,
): boolean {
  if (!user) return false;
  if (typeof user.emailVerificationTime !== "number") return false;
  const email = normalizeEmail(user.email);
  if (!email) return false;
  return parsePlatformAdminEmails(rawAllowlist).includes(email);
}

/**
 * Regra pura: o e-mail da conta está na lista mas ainda NÃO foi confirmado. É o único caso em que o
 * front mostra o cartão "confirme seu e-mail" (código de 6 dígitos que prova posse da caixa,
 * `emailVerification.ts`). Não existe op que carimbe a confirmação: quem cria a conta de um
 * endereço da lista (cadastro público, convite com senha temporária) não vira super-admin sem ler
 * o código na caixa do endereço.
 */
export function needsPlatformAdminEmailVerification(
  user: Pick<Doc<"users">, "email" | "emailVerificationTime"> | null | undefined,
  rawAllowlist: string | undefined | null = process.env.PLATFORM_ADMIN_EMAILS,
): boolean {
  if (!user || typeof user.emailVerificationTime === "number") return false;
  const email = normalizeEmail(user.email);
  if (!email) return false;
  return parsePlatformAdminEmails(rawAllowlist).includes(email);
}

/** Usuário logado se for super-admin, senão null. Nunca lança (para a UI decidir o que mostrar). */
export async function getPlatformAdmin(ctx: QueryCtx | MutationCtx): Promise<Doc<"users"> | null> {
  const userId = await getAuthUserId(ctx);
  if (!userId) return null;
  const user = await ctx.db.get(userId);
  return isPlatformAdminUser(user) ? user : null;
}

/** Guarda das funções de plataforma. Lança `ConvexError` (mensagem legível no cliente). */
export async function requirePlatformAdmin(ctx: QueryCtx | MutationCtx): Promise<Doc<"users">> {
  const user = await getPlatformAdmin(ctx);
  if (!user) throw new ConvexError(PLATFORM_ADMIN_DENIED);
  return user;
}

/** Teto do resumo gravado em `platformAdminAudit.summary`. */
export const PLATFORM_ADMIN_SUMMARY_MAX = 300;

export const PLATFORM_ADMIN_DETAILS_MAX = 3000;
/** Chaves de `details` que nunca são cortadas (a 1ª que perde espaço é a maior das demais). */
const DETAILS_PRIORITY = ["liveItems", "providerIds", "items", "detachedByVipAt", "after"];

/**
 * JSON de `details` que SEMPRE é válido e cabe em `max`: as chaves prioritárias (ids do provedor, itens)
 * vão primeiro; se estourar, as demais são trocadas por `{truncated:true}` da maior para a menor; só
 * depois disso os arrays prioritários são encurtados. Nunca corta a string no meio.
 */
export function serializeAdminDetails(details: Record<string, unknown>, max = PLATFORM_ADMIN_DETAILS_MAX): string {
  const keys = Object.keys(details);
  const priority = DETAILS_PRIORITY.filter((k) => k in details);
  const rest = keys.filter((k) => !priority.includes(k));
  const build = (o: Record<string, unknown>) => {
    const ordered: Record<string, unknown> = {};
    for (const k of [...priority, ...rest, "truncated"]) if (k in o && !(k in ordered)) ordered[k] = o[k];
    return JSON.stringify(ordered);
  };
  const work: Record<string, unknown> = { ...details };
  let json = build(work);
  if (json.length <= max) return json;
  const bySize = [...rest].sort((a, b) => JSON.stringify(work[b]).length - JSON.stringify(work[a]).length);
  for (const k of bySize) {
    work[k] = { truncated: true };
    json = build(work);
    if (json.length <= max) return json;
  }
  for (const k of priority) {
    const val = work[k];
    if (!Array.isArray(val)) continue;
    let arr = val.slice();
    while (arr.length > 1) {
      arr = arr.slice(0, -1);
      work[k] = arr;
      json = build({ ...work, truncated: true });
      if (json.length <= max) return json;
    }
  }
  return JSON.stringify({ truncated: true });
}

/**
 * Registra uma ação de ESCRITA do super-admin em `platformAdminAudit` (porta única; também para o
 * suporte). `summary` sem PII (nada de e-mail, telefone, documento ou texto de cliente): o helper
 * mascara e-mails e corridas de dígitos como rede de segurança e corta em 300 caracteres.
 * Chame DEPOIS de `requirePlatformAdmin` e na mesma mutation da ação.
 */
export async function logPlatformAdminAction(
  ctx: MutationCtx,
  args: {
    actorUserId: Id<"users">;
    action: string;
    targetType: string;
    targetId: string;
    summary: string;
    /** Retrato estruturado (JSON) sem PII; cortado em `PLATFORM_ADMIN_DETAILS_MAX`. */
    details?: Record<string, unknown>;
    at?: number;
  },
): Promise<Id<"platformAdminAudit">> {
  return await ctx.db.insert("platformAdminAudit", {
    actorUserId: args.actorUserId,
    action: args.action.slice(0, 80),
    targetType: args.targetType.slice(0, 80),
    targetId: args.targetId.slice(0, 120),
    summary: scrubAdminSummary(args.summary),
    ...(args.details ? { details: serializeAdminDetails(args.details) } : {}),
    createdAt: args.at ?? Date.now(),
  });
}

/** Pura: mascara e-mails e corridas de 6+ dígitos e corta no teto. */
export function scrubAdminSummary(raw: string): string {
  const masked = raw
    .replace(/[^\s@<>()"',;:]+@[^\s@<>()"',;:]+\.[A-Za-z]{2,}/g, "[e-mail]")
    .replace(/\d[\d .()/-]{4,}\d/g, (m) => (m.replace(/\D/g, "").length >= 6 ? "[número]" : m));
  return masked.length > PLATFORM_ADMIN_SUMMARY_MAX ? masked.slice(0, PLATFORM_ADMIN_SUMMARY_MAX - 1) + "…" : masked;
}
