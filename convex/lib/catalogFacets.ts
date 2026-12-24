/**
 * Categorias, marcas e etiquetas em uso (`catalogFacets`), para as opções de filtro sem ler o catálogo. Derivadas dos
 * itens e mantidas na MESMA mutation que grava cada um; só `lib/catalogItemStore.ts` chama o livro.
 *
 * Vazamento: uma linha por FAIXA (escopo + dono), e a leitura usa as mesmas faixas da lista (`visibleScopeRanges`). A
 * categoria do item de gestão de outra pessoa está numa linha que o membro comum não lê, nem para contar.
 *
 * "Já contado" é o mesmo marcador do vocabulário (`countedAs`): item antigo entra na primeira escrita ou em
 * `opsCatalog:internalBackfillCatalogWords`.
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { visibleScopeRanges, type CatalogView, type CatalogViewer } from "./catalogAccess";
import { tagKey } from "./catalogExport";
import { scopeKeyFor } from "./catalogScope";
import type { CatalogCountedAs, CatalogFacetValue, CatalogVisibility } from "./catalogTypes";

type ReadCtx = { db: QueryCtx["db"] };

/** Valores diferentes por linha. Cheia, ela recusa o novo (a tela avisa pelo `partial`). */
export const FACET_LIMITS = { categories: 300, brands: 500, tags: 500 } as const;
/** Linhas (donos) lidas por consulta. */
export const MAX_FACET_ROWS = 100;
const KINDS = ["categories", "brands", "tags"] as const;
type Kind = (typeof KINDS)[number];

export type FacetItem = {
  category?: string;
  brand?: string;
  tags: string[];
  visibility?: CatalogVisibility;
  ownerMemberId?: Id<"teamMembers">;
  countedAs?: CatalogCountedAs;
};

const valuesOf = (item: FacetItem): Record<Kind, string[]> => ({
  categories: item.category ? [item.category] : [],
  brands: item.brand ? [item.brand] : [],
  tags: [...new Set(item.tags.map((tag) => tag.trim()).filter(Boolean))],
});

const rowsIn = (ctx: ReadCtx, organizationId: Id<"organizations">, scopeKey: string, ownerMemberId?: Id<"teamMembers"> | null) =>
  ctx.db.query("catalogFacets").withIndex("by_organization_and_scope_and_owner", (q) => {
    const scoped = q.eq("organizationId", organizationId).eq("scopeKey", scopeKey);
    return ownerMemberId === undefined ? scoped : scoped.eq("ownerMemberId", ownerMemberId ?? undefined);
  });

/** Acumula o que a mutation mudou; `flush` toca cada linha uma vez, e só se algum valor mudou. */
export function openFacetLedger(ctx: MutationCtx, organizationId: Id<"organizations">) {
  type Delta = { scopeKey: string; ownerMemberId?: Id<"teamMembers"> } & Record<Kind, Map<string, number>>;
  const deltas = new Map<string, Delta>();
  const add = (item: FacetItem, by: 1 | -1) => {
    const scopeKey = scopeKeyFor(item);
    const key = `${scopeKey}:${item.ownerMemberId ?? ""}`;
    const delta = deltas.get(key) ?? { scopeKey, ownerMemberId: item.ownerMemberId, categories: new Map(), brands: new Map(), tags: new Map() };
    deltas.set(key, delta);
    const values = valuesOf(item);
    for (const kind of KINDS) for (const value of values[kind]) delta[kind].set(value, (delta[kind].get(value) ?? 0) + by);
  };
  return {
    /** `null` = não existia ou deixou de existir. O "antes" que nunca foi contado não desconta. */
    change(before: FacetItem | null, after: FacetItem | null): void {
      if (before?.countedAs) add(before, -1);
      if (after) add(after, 1);
    },

    async flush(): Promise<void> {
      for (const delta of deltas.values()) {
        if (KINDS.every((kind) => [...delta[kind].values()].every((by) => by === 0))) continue;
        const row = await rowsIn(ctx, organizationId, delta.scopeKey, delta.ownerMemberId ?? null).unique();
        let full = row?.full ?? false;
        const merge = (kind: Kind): CatalogFacetValue[] => {
          const counts = new Map((row?.[kind] ?? []).map(({ value, count }) => [value, count]));
          for (const [value, by] of delta[kind]) {
            const current = counts.get(value);
            if (by === 0 || (current === undefined && by < 0)) continue;
            if (current === undefined && counts.size >= FACET_LIMITS[kind]) {
              full = true;
              continue;
            }
            const next = (current ?? 0) + by;
            if (next > 0) counts.set(value, next);
            else counts.delete(value);
          }
          return [...counts].map(([value, count]) => ({ value, count }));
        };
        const lists = { categories: merge("categories"), brands: merge("brands"), tags: merge("tags") };
        if (KINDS.every((kind) => lists[kind].length === 0)) {
          if (row) await ctx.db.delete(row._id);
          continue;
        }
        const doc = {
          organizationId,
          scopeKey: delta.scopeKey,
          ...(delta.ownerMemberId ? { ownerMemberId: delta.ownerMemberId } : {}),
          ...lists,
          ...(full ? { full } : {}),
        };
        if (row) await ctx.db.replace(row._id, doc);
        else await ctx.db.insert("catalogFacets", doc);
      }
      deltas.clear();
    },
  };
}

const byValue = (a: CatalogFacetValue, b: CatalogFacetValue) => a.value.localeCompare(b.value, "pt-BR");

function sum(rows: Doc<"catalogFacets">[], kind: Kind): Map<string, number> {
  const counts = new Map<string, number>();
  for (const row of rows) for (const { value, count } of row[kind]) counts.set(value, (counts.get(value) ?? 0) + count);
  return counts;
}

/** Grafias que só diferem em caixa ou acento são a mesma etiqueta, com a grafia mais usada (como no filtro). */
function groupTags(counts: Map<string, number>): CatalogFacetValue[] {
  const groups = new Map<string, { value: string; top: number; count: number }>();
  for (const [value, count] of counts) {
    const key = tagKey(value);
    if (!key) continue;
    const group = groups.get(key) ?? { value, top: 0, count: 0 };
    groups.set(key, { value: count > group.top ? value : group.value, top: Math.max(count, group.top), count: group.count + count });
  }
  return [...groups.values()].map(({ value, count }) => ({ value, count }));
}

/** Opções de filtro só com o que o visitante vê nesta visão. `partial` = há valores fora da lista. */
export async function readVisibleFacets(ctx: ReadCtx, viewer: CatalogViewer, view: CatalogView = "all") {
  const rows: Doc<"catalogFacets">[] = [];
  let partial = false;
  for (const { scopeKey, ownerMemberId } of visibleScopeRanges(viewer, view)) {
    const found = await rowsIn(ctx, viewer.organizationId, scopeKey, ownerMemberId).take(MAX_FACET_ROWS + 1 - rows.length);
    rows.push(...found);
    if (rows.length > MAX_FACET_ROWS) {
      rows.length = MAX_FACET_ROWS;
      partial = true;
      break;
    }
  }
  const list = (kind: "categories" | "brands") => [...sum(rows, kind)].map(([value, count]) => ({ value, count })).sort(byValue);
  return {
    categories: list("categories"),
    brands: list("brands"),
    tags: groupTags(sum(rows, "tags")).sort(byValue),
    partial: partial || rows.some((row) => row.full === true),
  };
}
