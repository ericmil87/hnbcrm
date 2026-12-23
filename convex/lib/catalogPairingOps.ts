// Resolve as ofertas das regras em produtos do catálogo (só visíveis e disponíveis).
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { getVisibleItemByCode, type CatalogViewer } from "./catalogAccess";
import { containsWords, PAIRING_LIMITS, type PairingSuggestion } from "./catalogPairing";

export type PairingGroup = { label: string; products: Doc<"catalogItems">[] };

const offerable = (p: Doc<"catalogItems">) => p.visible && p.availability === "available";

/**
 * Cada oferta vira um grupo. Busca por texto só aceita produto cujo nome,
 * categoria, apelido ou etiqueta contenha TODAS as palavras: resultado
 * parecido não é complemento. Só entra item que `viewer` vê (`search` já vem
 * de uma busca feita com ele).
 */
export async function resolvePairingGroups(
  ctx: QueryCtx,
  viewer: CatalogViewer,
  suggestions: PairingSuggestion[],
  options: { search: (term: string) => Promise<Doc<"catalogItems">[]>; exclude?: Set<Id<"catalogItems">>; limit?: number },
): Promise<PairingGroup[]> {
  const groups: PairingGroup[] = [];
  const used = new Set(options.exclude ?? []);
  for (const suggestion of suggestions) {
    if (groups.length >= (options.limit ?? PAIRING_LIMITS.groups)) break;
    let found: Doc<"catalogItems">[];
    if (suggestion.kind === "product") {
      const product = await getVisibleItemByCode(ctx, viewer, suggestion.code);
      found = product ? [product] : [];
    } else {
      found = (await options.search(suggestion.term)).filter((p) =>
        containsWords([p.name, p.category ?? "", ...p.aliases, ...p.tags].join(" "), suggestion.term),
      );
    }
    const products = found.filter((p) => offerable(p) && !used.has(p._id)).slice(0, PAIRING_LIMITS.perGroup);
    if (products.length === 0) continue;
    for (const product of products) used.add(product._id);
    groups.push({ label: suggestion.kind === "search" ? suggestion.term : products[0].name, products });
  }
  return groups;
}
