/**
 * Agenda: horário marcado só pelo NOME (marcação rápida, importação) x contatos da org. Duplicidade e sobreposição de cliente são achadas por
 * contato, então quem fica sem ligação pode ganhar um segundo horário quando escreve no WhatsApp. "Inequívoco" = nome COMPLETO (duas palavras
 * ou mais) igual, sem acento nem caixa, ao de UM contato só. Primeiro nome nunca liga sozinho: vira pessoa errada recebendo aviso.
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { contactDisplayName } from "./campaignAudience";
import { isOffBusiness } from "./contactRelation";
import { searchContactsByText } from "./contactTextSearch";
import type { MemberScope } from "./memberScope";
import { canSeeContactDoc } from "./memberScopeDb";
import { foldForSearch } from "./searchFold";

const SCAN = 50;

/** Nome comparável: sem acento, caixa nem pontuação. */
export function personNameKey(name: string | undefined): string {
  return foldForSearch(name ?? "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** Duas palavras ou mais, a última com ao menos 2 letras ("Ana S." não é nome completo). */
export function isFullPersonName(name: string | undefined): boolean {
  const words = personNameKey(name).split(" ").filter(Boolean);
  return words.length >= 2 && words[0].length >= 2 && words[words.length - 1].length >= 2;
}

/** O único contato com esse nome completo, visível a quem age; `null` = nenhum, mais de um, ou fora da carteira. */
export async function unambiguousContactByName(
  ctx: Pick<QueryCtx, "db">,
  organizationId: Id<"organizations">,
  name: string | undefined,
  scope: MemberScope | null
): Promise<Doc<"contacts"> | null> {
  if (!isFullPersonName(name)) return null;
  const key = personNameKey(name);
  const found = await searchContactsByText(ctx, organizationId, name!.trim().slice(0, 80), SCAN);
  const same = found.filter((c) => !isOffBusiness(c.relation) && personNameKey(contactDisplayName(c)) === key);
  if (same.length !== 1) return null;
  if (scope && !scope.all && !(await canSeeContactDoc(ctx as QueryCtx, scope, same[0]))) return null;
  return same[0];
}
