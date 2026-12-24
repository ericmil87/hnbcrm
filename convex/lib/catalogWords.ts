/**
 * Vocabulário da busca do catálogo (`catalogWords`) e total de itens (`catalogTotals`): derivados dos itens e mantidos
 * na MESMA mutation que grava cada um. Quem grava item usa `lib/catalogItemStore.ts`, que chama isto; mais ninguém.
 *
 * Vazamento: só entram palavras de item `team`, que todo leitor do catálogo já vê, separadas em `visible` (o que a IA
 * usa) e `hidden`. Palavra de item de gestão não é gravada em lugar nenhum: a busca ainda acha esse item para quem o
 * vê, só não corrige erro de digitação a partir dele.
 *
 * Partição: uma linha por escopo e COMPRIMENTO da palavra. A correção aceita distância 1 ou 2, então um termo de N letras
 * lê só as linhas de N-2 a N+2. Edição que não muda nome, texto de busca nem escopo (preço, disponibilidade) não toca
 * nestas tabelas.
 */
import type { Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { canCorrect, MIN_FUZZY_LENGTH, spellingDistance } from "./catalog";
import { visibilityOf } from "./catalogScope";
import type { CatalogCountedAs, CatalogVisibility, CatalogWordScope } from "./catalogTypes";

type ReadCtx = { db: QueryCtx["db"] };

/** Palavra mais comprida não é corrigida: quase sempre é código ou endereço colado no texto. */
export const MAX_WORD_LENGTH = 24;
/**
 * Teto por linha (tempo de comparação e tamanho do documento, cerca de 140 KB). Cheia, a linha recusa palavra nova: ela
 * só deixa de ser sugerida como correção.
 */
export const MAX_WORDS_PER_BUCKET = 4000;

export type CountableItem = {
  searchText: string;
  visible: boolean;
  visibility?: CatalogVisibility;
  countedAs?: CatalogCountedAs;
};

export function countedAsFor(item: Pick<CountableItem, "visible" | "visibility">): CatalogCountedAs {
  if (visibilityOf(item) !== "team") return "management";
  return item.visible ? "visible" : "hidden";
}

/** Palavras de um texto de busca que podem servir de correção. */
export function correctableWords(searchText: string): Set<string> {
  return new Set(searchText.split(/[^a-z0-9]+/).filter((word) => word.length <= MAX_WORD_LENGTH && canCorrect(word)));
}

const readBucket = (ctx: ReadCtx, organizationId: Id<"organizations">, scope: CatalogWordScope, length: number) =>
  ctx.db
    .query("catalogWords")
    .withIndex("by_organization_and_scope_and_length", (q) =>
      q.eq("organizationId", organizationId).eq("scope", scope).eq("length", length),
    )
    .unique();

/** Leitor das palavras que podem corrigir um termo. Cada linha é lida uma vez; sem vocabulário gravado, devolve vazio. */
export function wordReader(ctx: ReadCtx, organizationId: Id<"organizations">, scopes: CatalogWordScope[]) {
  const buckets = new Map<string, Promise<string[]>>();
  const load = (scope: CatalogWordScope, length: number) => {
    const key = `${scope}:${length}`;
    const cached = buckets.get(key) ?? readBucket(ctx, organizationId, scope, length).then((row) => row?.words ?? []);
    buckets.set(key, cached);
    return cached;
  };
  return async (token: string): Promise<string[]> => {
    const reach = spellingDistance(token);
    const lengths: number[] = [];
    for (let n = Math.max(MIN_FUZZY_LENGTH, token.length - reach); n <= Math.min(MAX_WORD_LENGTH, token.length + reach); n++) lengths.push(n);
    return (await Promise.all(scopes.flatMap((scope) => lengths.map((n) => load(scope, n))))).flat();
  };
}

/**
 * Acumula o que a mutation mudou e grava de uma vez em `flush` (um lote de 100 itens toca cada linha uma vez só).
 * `countedAs` do "antes" diz se, e onde, o item já estava contado: item antigo entra na primeira escrita ou no backfill,
 * nunca duas vezes.
 */
export function openItemLedger(ctx: MutationCtx, organizationId: Id<"organizations">) {
  const deltas = new Map<string, { scope: CatalogWordScope; length: number; words: Map<string, number> }>();
  let added = 0;
  let total: Promise<{ _id: Id<"catalogTotals">; items: number } | null> | undefined;
  const readTotal = () =>
    (total ??= ctx.db
      .query("catalogTotals")
      .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
      .unique());

  const add = (scope: CatalogWordScope, searchText: string, by: 1 | -1) => {
    for (const word of correctableWords(searchText)) {
      const key = `${scope}:${word.length}`;
      const bucket = deltas.get(key) ?? { scope, length: word.length, words: new Map<string, number>() };
      deltas.set(key, bucket);
      bucket.words.set(word, (bucket.words.get(word) ?? 0) + by);
    }
  };

  return {
    /** `null` = não existia ou deixou de existir. Devolve o `countedAs` a gravar no item. */
    change(before: CountableItem | null, after: CountableItem | null): CatalogCountedAs | undefined {
      const from = before?.countedAs;
      const to = after ? countedAsFor(after) : undefined;
      if (from) added--;
      if (to) added++;
      if (from === to && before?.searchText === after?.searchText) return to;
      if (before && from && from !== "management") add(from, before.searchText, -1);
      if (after && to && to !== "management") add(to, after.searchText, 1);
      return to;
    },

    /** Itens contados, já com os desta mutation. */
    async count(): Promise<number> {
      return ((await readTotal())?.items ?? 0) + added;
    },

    async flush(): Promise<void> {
      if (added !== 0) {
        const row = await readTotal();
        const items = Math.max(0, (row?.items ?? 0) + added);
        if (row) await ctx.db.patch(row._id, { items });
        else await ctx.db.insert("catalogTotals", { organizationId, items });
      }
      for (const { scope, length, words: changed } of deltas.values()) {
        const entries = [...changed].filter(([, by]) => by !== 0);
        if (entries.length === 0) continue;
        const row = await readBucket(ctx, organizationId, scope, length);
        const counts = new Map(row?.words.map((word, i) => [word, row.counts[i]]));
        for (const [word, by] of entries) {
          const current = counts.get(word);
          // Palavra fora da linha (cheia quando ela apareceu): não há o que tirar.
          if (current === undefined && (by < 0 || counts.size >= MAX_WORDS_PER_BUCKET)) continue;
          const next = (current ?? 0) + by;
          if (next > 0) counts.set(word, next);
          else counts.delete(word);
        }
        const words = [...counts.keys()].sort();
        const doc = { organizationId, scope, length, words, counts: words.map((word) => counts.get(word)!) };
        if (words.length === 0) {
          if (row) await ctx.db.delete(row._id);
        } else if (row) await ctx.db.replace(row._id, doc);
        else await ctx.db.insert("catalogWords", doc);
      }
      deltas.clear();
      added = 0;
      total = undefined;
    },
  };
}
