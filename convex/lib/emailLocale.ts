/**
 * Idioma de um e-mail para quem tem conta: a escolha da PESSOA (`teamMembers.uiLocale`), que
 * `teamMembers.setMyUiLocale` replica em todos os vínculos ativos dela. Fica aqui (e não em `uiLocale.ts`,
 * que é puro e vai ao front) porque lê o banco.
 *
 * Sem escolha gravada = português (como as notificações). Um vínculo novo (convite para quem já tinha conta,
 * criação de organização) nasce sem `uiLocale`, então o idioma vem de qualquer OUTRO vínculo da mesma
 * pessoa. Nunca cruza pessoas: só lê vínculos do próprio `userId` do destinatário e o resultado só
 * escolhe o idioma do e-mail que vai para ele.
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { isMembershipRevoked } from "./auth";
import { isUiLocale, memberUiLocale, SOURCE_UI_LOCALE, type UiLocale } from "./uiLocale";

/** Vínculos lidos por pessoa (uma pessoa em 20+ organizações é exceção). */
const MEMBERSHIPS_READ_CAP = 25;

export async function emailLocaleForUser(ctx: { db: QueryCtx["db"] }, userId: Id<"users">): Promise<UiLocale> {
  const rows = await ctx.db
    .query("teamMembers")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .take(MEMBERSHIPS_READ_CAP);
  for (const row of rows) {
    // Vínculo removido guarda o idioma de quando a pessoa saiu (setMyUiLocale só grava nos ativos).
    if (row.type === "human" && !isMembershipRevoked(row) && isUiLocale(row.uiLocale)) return row.uiLocale;
  }
  return SOURCE_UI_LOCALE;
}

/** O idioma gravado no próprio vínculo; senão o de outro vínculo da mesma pessoa; senão português. */
export async function emailLocaleForMember(ctx: { db: QueryCtx["db"] }, member: Doc<"teamMembers">): Promise<UiLocale> {
  if (isUiLocale(member.uiLocale)) return memberUiLocale(member);
  return member.userId ? await emailLocaleForUser(ctx, member.userId) : SOURCE_UI_LOCALE;
}
