// Quais registros a consulta do atendente oferece como opção: livre na frente, e sem o que já foi mostrado ou já se viu que
// não está livre. Puro. Só escolhe entre itens que a IA já pode ver; a pré-busca pela fala do cliente não passa por aqui.
import type { Doc } from "../_generated/dataModel";
import { searchTokens } from "./catalog";
import { isSellable } from "./catalogTypes";
import { foldForSearch } from "./searchFold";

type Item = Pick<Doc<"catalogItems">, "code" | "name" | "availability">;

/** Com isto de opções livres, as que não estão livres ficam de fora. */
export const ENOUGH_AVAILABLE = 3;
/** Nome ou apelido igual ao que o modelo procurou (`rankProducts`): é o registro pedido, não uma alternativa. */
const ASKED_BY_NAME = 900;

const folded = (text: string) => foldForSearch(text).trim();

/** O registro está em `excluir` (nome, código ou o nome como o cliente o viu, com o detalhe entre parênteses)? */
export function isExcluded(item: Item, exclude: readonly string[]): boolean {
  const [name, code] = [folded(item.name), folded(item.code)];
  return exclude.map(folded).some((said) => said === name || said === code || said.startsWith(`${name} (`));
}

/** Livres na frente e, havendo o bastante, só eles. O registro que a busca pediu pelo nome fica onde está, livre ou não. */
export function availableFirst<T extends { item: Item; score: number; matched: number }>(hits: T[]): T[] {
  const free = hits.filter((hit) => isSellable(hit.item.availability));
  const best = Math.max(0, ...free.map((hit) => hit.matched));
  const asked = (hit: T) => hit.score >= ASKED_BY_NAME || hit.matched > best;
  const taken = hits.filter((hit) => !isSellable(hit.item.availability) && !asked(hit));
  const kept = hits.filter((hit) => !taken.includes(hit));
  return free.length >= ENOUGH_AVAILABLE ? kept : [...kept, ...taken];
}

/**
 * Tira o que não está livre e já apareceu na conversa ("o Cedro está reservado" → "tem outro parecido?"). Fica se o cliente
 * fala dele agora, se a busca é por ele ou se não sobra opção livre: aí o modelo precisa saber dele.
 */
export function withoutDiscussed<T extends Item>(products: T[], talk: { earlier: string; now: string; query: string }): T[] {
  if (!products.some((p) => isSellable(p.availability))) return products;
  const earlier = folded(talk.earlier);
  const said = new Set(searchTokens(`${talk.now} ${talk.query}`));
  return products.filter((product) => {
    if (isSellable(product.availability) || !earlier.includes(folded(product.name))) return true;
    // "Apartamento" serve a todos; "Cedro" é só dele.
    const others = new Set(products.filter((p) => p !== product).flatMap((p) => searchTokens(p.name)));
    return searchTokens(product.name).some((word) => !others.has(word) && said.has(word));
  });
}
