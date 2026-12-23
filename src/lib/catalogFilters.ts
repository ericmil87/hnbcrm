// Filtros da tela do catálogo e agrupamentos (categorias, marcas, etiquetas). A lista é filtrada no servidor
// (`catalogList.ts`); as contagens sobre linhas carregadas servem à exportação. Puro.
import type { CatalogAvailability, CatalogItemType, CatalogPriceMode } from "../../convex/lib/catalog";
import { tagKey } from "../../convex/lib/catalogExport";
import { foldForSearch } from "../../convex/lib/searchFold";

export interface CatalogRow {
  _id: string;
  code: string;
  name: string;
  brand?: string;
  category?: string;
  /** Ausente = produto. */
  itemType?: CatalogItemType;
  /** Ausente = preço fixo. */
  priceMode?: CatalogPriceMode;
  priceCents: number;
  compareAtPriceCents?: number;
  availability: CatalogAvailability;
  visible: boolean;
  image?: string;
  variantCount: number;
  ownVariantPrices: number[];
  searchText: string;
  /** Características do perfil que o produto já tem (ausente = sem vocabulário). */
  profileKeys?: string[];
  /** Etiquetas do produto (promoção, queima de estoque…); ausente = nenhuma. */
  tags?: string[];
}

/** Valor de filtro para "produtos sem categoria/marca". */
export const NONE_VALUE = "__sem__";

export const VISIBILITY_VALUES = ["todos", "visiveis", "ocultos"] as const;
export const MISSING_VALUES = ["nada", "foto", "categoria", "marca", "perfil"] as const;
export const AVAILABILITY_FILTER_VALUES = ["todas", "available", "reserved", "unavailable", "on_request"] as const;
/** "todos", só produtos ou só serviços (valores da URL `?tipo=`). */
export const ITEM_TYPE_FILTER_VALUES = ["todos", "produtos", "servicos"] as const;

export interface CatalogFilters {
  /** `null` = todas. */
  category: string | null;
  brand: string | null;
  /** `null` = todas; `NONE_VALUE` = sem etiqueta. Compara sem caixa e sem acento. */
  tag: string | null;
  /** Ausente = todos (telas antigas e testes não precisam informar). */
  itemType?: (typeof ITEM_TYPE_FILTER_VALUES)[number];
  availability: (typeof AVAILABILITY_FILTER_VALUES)[number];
  visibility: (typeof VISIBILITY_VALUES)[number];
  missing: (typeof MISSING_VALUES)[number];
}

export const EMPTY_FILTERS: CatalogFilters = {
  category: null,
  brand: null,
  tag: null,
  itemType: "todos",
  availability: "todas",
  visibility: "todos",
  missing: "nada",
};

export function activeFilterCount(f: CatalogFilters): number {
  return [
    f.category !== null,
    f.brand !== null,
    f.tag !== null,
    (f.itemType ?? "todos") !== "todos",
    f.availability !== "todas",
    f.visibility !== "todos",
    f.missing !== "nada",
  ].filter(Boolean).length;
}

export type GroupField = "category" | "brand";

export interface CatalogGroup {
  value: string;
  count: number;
}

export function groupsOf(rows: CatalogRow[], field: GroupField): CatalogGroup[] {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const value = row[field];
    if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return [...counts]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => a.value.localeCompare(b.value, "pt-BR"));
}

/**
 * Etiquetas da lista com a contagem de produtos. Grafias que só diferem em caixa ou acento
 * ("Promoção" × "promocao") são a mesma etiqueta e aparecem com a grafia mais usada.
 */
export function tagGroupsOf(rows: CatalogRow[]): CatalogGroup[] {
  const byKey = new Map<string, { count: number; spellings: Map<string, number> }>();
  for (const row of rows) {
    const seen = new Set<string>();
    for (const raw of row.tags ?? []) {
      const tag = raw.trim();
      const key = tagKey(tag);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const entry = byKey.get(key) ?? { count: 0, spellings: new Map<string, number>() };
      entry.count += 1;
      entry.spellings.set(tag, (entry.spellings.get(tag) ?? 0) + 1);
      byKey.set(key, entry);
    }
  }
  return [...byKey.values()]
    .map(({ count, spellings }) => ({
      value: [...spellings].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "pt-BR"))[0][0],
      count,
    }))
    .sort((a, b) => a.value.localeCompare(b.value, "pt-BR"));
}

/** Grafias que só diferem em acento, caixa, espaço ou pontuação ("Marca Aurora" × "MARCAAURORA"). */
export function similarSpellings(groups: CatalogGroup[]): CatalogGroup[][] {
  const byKey = new Map<string, CatalogGroup[]>();
  for (const group of groups) {
    const key = foldForSearch(group.value).replace(/[^a-z0-9]+/g, "");
    byKey.set(key, [...(byKey.get(key) ?? []), group]);
  }
  return [...byKey.values()]
    .filter((list) => list.length > 1)
    .map((list) => [...list].sort((a, b) => b.count - a.count));
}

/** Quantos itens a troca alcança, pelas contagens: os dos valores escolhidos que ainda não têm o nome novo. */
export function renameCount(groups: CatalogGroup[], from: string[], to: string): number {
  const target = to.trim();
  return groups.filter((g) => from.includes(g.value) && g.value !== target).reduce((sum, g) => sum + g.count, 0);
}
