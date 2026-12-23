/**
 * As combinações (`catalogPairings`) citam o item pelo código. Quando o código de um item muda (ida para a gestão,
 * recodificação, edição, desfazer), a oferta acompanha: senão ela mostraria "Cadastro excluído" ou passaria a apontar para
 * outro item que herdasse o código antigo. Item de gestão continua citado e NÃO é oferecido (`resolvePairingGroups` lê com
 * os olhos da IA) nem mostrado a quem não o vê (`splitSuggestions`); de volta à equipe, a combinação volta a valer.
 *
 * Só há leitura quando algum código mudou: as regras da organização, uma vez por transação (no máximo
 * `PAIRING_LIMITS.rules`, 100; `savePairing` não deixa passar disso). Sem auditoria: a regra oferece o mesmo item de antes.
 */
import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { PAIRING_LIMITS } from "./catalogPairing";

export function openPairingCodes(ctx: MutationCtx, organizationId: Id<"organizations">) {
  /** Na ordem em que aconteceram: um código liberado por um item pode ser tomado por outro no mesmo lote. */
  const renames: { from: string; to: string }[] = [];
  return {
    renamed(from: string, to: string): void {
      if (from !== to) renames.push({ from, to });
    },

    async flush(): Promise<void> {
      const pending = renames.splice(0);
      if (pending.length === 0) return;
      const rules = await ctx.db
        .query("catalogPairings")
        .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
        .take(PAIRING_LIMITS.rules);
      for (const rule of rules) {
        let changed = false;
        const suggestions = rule.suggestions.map((suggestion) => {
          if (suggestion.kind !== "product") return suggestion;
          const code = pending.reduce((at, { from, to }) => (at === from ? to : at), suggestion.code);
          if (code === suggestion.code) return suggestion;
          changed = true;
          return { ...suggestion, code };
        });
        if (changed) await ctx.db.patch(rule._id, { suggestions });
      }
    },
  };
}
