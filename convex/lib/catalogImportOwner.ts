// Coluna "Responsável" da planilha: nome → membro. O NOME, nunca o e-mail: a planilha exportada circula fora do sistema.
import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { isMembershipRevoked } from "./auth";
import { canEditAnyItem, type CatalogMemberViewer } from "./catalogAccess";
import { foldFieldText } from "./catalogFieldValues";

/** O que a célula diz para tirar o responsável (vazio = não mexe). */
export const COMPANY_OWNER = "Empresa";
export const IMPORT_OWNER_DENIED = "Você só pode importar itens em seu nome";
const MAX_MEMBERS = 1000;

/**
 * `(nome, itemAtual?) => id`, `null` = da empresa; lança a recusa da linha. O nome do responsável atual não muda nada,
 * mesmo que ele tenha saído da equipe ou que haja dois com o mesmo nome (planilha exportada e reimportada).
 *
 * Quem importa só os próprios recebe a mesma recusa para qualquer nome que não o seu, sem consulta à equipe.
 */
export function importOwnerResolver(ctx: MutationCtx, viewer: CatalogMemberViewer) {
  let team: Promise<Map<string, Doc<"teamMembers">[]>> | undefined;
  const byName = () =>
    (team ??= ctx.db
      .query("teamMembers")
      .withIndex("by_organization", (q) => q.eq("organizationId", viewer.organizationId))
      .take(MAX_MEMBERS)
      .then((members) => {
        const names = new Map<string, Doc<"teamMembers">[]>();
        for (const member of members) {
          if (member.type !== "human" || isMembershipRevoked(member)) continue;
          const key = foldFieldText(member.name);
          names.set(key, [...(names.get(key) ?? []), member]);
        }
        return names;
      }));

  return async (raw: string, current?: Doc<"catalogItems">): Promise<Id<"teamMembers"> | null> => {
    const wanted = foldFieldText(raw.slice(0, 200));
    if (!canEditAnyItem(viewer)) {
      if (wanted !== foldFieldText(viewer.member.name)) throw new ConvexError(IMPORT_OWNER_DENIED);
      return viewer.member._id;
    }
    if (current?.ownerMemberId) {
      const owner = await ctx.db.get(current.ownerMemberId);
      if (owner && foldFieldText(owner.name) === wanted) return owner._id;
    }
    const found = (await byName()).get(wanted) ?? [];
    if (found.length === 1) return found[0]._id;
    const shown = raw.trim().slice(0, 60);
    if (found.length > 1) throw new ConvexError(`Há mais de uma pessoa chamada "${shown}": escolha o responsável pela ficha do item`);
    if (wanted === foldFieldText(COMPANY_OWNER)) return null;
    throw new ConvexError(`Não encontrei "${shown}" na equipe`);
  };
}
