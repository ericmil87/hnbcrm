// Filtros da lista e da busca do catálogo no servidor: contrato, validação e o que vai ao índice.
import { ConvexError, v, type Infer } from "convex/values";
import type { PaginationOptions } from "convex/server";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { catalogItemTypeValidator } from "../schema";
import { CATALOG_LIMITS, hasFixedPrice } from "./catalog";
import type { ItemSelection } from "./catalogAccess";
import { matchesTag, NONE_VALUE } from "./catalogExport";
import { loadFieldDefs } from "./catalogFieldOps";
import { catalogFieldFilterValidator, matchesFieldFilters, validateFieldFilters } from "./catalogFieldValues";
import { assertPriceInstant, effectivePrice } from "./catalogPrice";
import { readProfile } from "./catalogProfile";
import { asTrait, loadTraits } from "./catalogProfileStore";
import { catalogAvailabilityValidator } from "./catalogTypes";

/** Tudo o que vier precisa valer ao mesmo tempo. */
export const catalogItemFiltersValidator = v.object({
  /** Texto exato do cadastro; `null` = sem categoria. */
  category: v.optional(v.union(v.string(), v.null())),
  /** Texto exato; `null` = sem marca. */
  brand: v.optional(v.union(v.string(), v.null())),
  /** Sem diferença de caixa e acento; `null` = sem etiqueta. */
  tag: v.optional(v.union(v.string(), v.null())),
  /** Cadastro incompleto: o que falta. `perfil` = nenhuma característica do vocabulário (sem vocabulário, todos). */
  missing: v.optional(v.union(v.literal("foto"), v.literal("categoria"), v.literal("marca"), v.literal("perfil"))),
  availability: v.optional(catalogAvailabilityValidator),
  /** `true` = o atendente de IA usa; `false` = ocultos. */
  visible: v.optional(v.boolean()),
  itemType: v.optional(catalogItemTypeValidator),
  /** Faixa do preço VIGENTE (exige `now`). Item sem preço fixo fica de fora, como na exportação. */
  minPriceCents: v.optional(v.number()),
  maxPriceCents: v.optional(v.number()),
  fieldFilters: v.optional(v.array(catalogFieldFilterValidator)),
});
export type CatalogItemFilters = Infer<typeof catalogItemFiltersValidator>;

function priceBound(value: number | undefined, label: string): number | undefined {
  if (value !== undefined && (!Number.isInteger(value) || value < 0 || value > CATALOG_LIMITS.priceCents)) {
    throw new ConvexError(`${label} inválido`);
  }
  return value;
}

function textBound(value: string | null | undefined, max: number, label: string): void {
  if (typeof value === "string" && (!value.trim() || value.length > max)) throw new ConvexError(`${label} inválida`);
}

/** Valida o que veio do cliente e separa o que o índice resolve (`narrow`) do que se confere item a item (`accept`). */
export async function resolveItemFilters(
  ctx: { db: QueryCtx["db"] },
  organizationId: Id<"organizations">,
  filters: CatalogItemFilters = {},
  now?: number,
): Promise<ItemSelection> {
  const { brand, tag, missing, availability, visible, itemType, fieldFilters = [] } = filters;
  textBound(filters.category, CATALOG_LIMITS.category, "Categoria");
  textBound(brand, CATALOG_LIMITS.brand, "Marca");
  textBound(tag, CATALOG_LIMITS.shortText, "Etiqueta");
  // "Sem categoria" tem índice: `missing` sozinho aproveita. Junto de outra categoria, nada passa.
  const category = missing === "categoria" && filters.category === undefined ? null : filters.category;
  const min = priceBound(filters.minPriceCents, "Preço mínimo");
  const max = priceBound(filters.maxPriceCents, "Preço máximo");
  if (min !== undefined && max !== undefined && min > max) throw new ConvexError("O preço mínimo é maior que o máximo");
  const byPrice = min !== undefined || max !== undefined;
  if (byPrice && now === undefined) throw new ConvexError("Informe a data para filtrar por preço");
  if (now !== undefined) assertPriceInstant(now);

  const defs = fieldFilters.length > 0 ? await loadFieldDefs(ctx, organizationId) : [];
  const checked = validateFieldFilters(defs, fieldFilters);
  if (!checked.ok) throw new ConvexError(checked.errors.map((e) => e.message).join("; "));

  const traits = missing === "perfil" ? (await loadTraits(ctx, organizationId)).map(asTrait) : [];
  const isMissing = (item: Doc<"catalogItems">) => {
    switch (missing) {
      case undefined: return true;
      case "foto": return item.imageUrls.length === 0;
      case "categoria": return !item.category;
      case "marca": return !item.brand;
      case "perfil": return Object.keys(readProfile(item.attributes, traits).profile).length === 0;
    }
  };

  const priceMatches = (item: Doc<"catalogItems">) => {
    if (!byPrice) return true;
    if (!hasFixedPrice(item)) return false;
    const { priceCents } = effectivePrice(item, now!);
    return priceCents >= (min ?? 0) && priceCents <= (max ?? Infinity);
  };
  return {
    narrow: {
      ...(category !== undefined ? { category } : {}),
      ...(availability !== undefined ? { availability } : {}),
      ...(visible !== undefined ? { visible } : {}),
    },
    accept: (item) =>
      (brand === undefined || item.brand === (brand ?? undefined)) &&
      (tag === undefined || matchesTag(item.tags, tag ?? NONE_VALUE)) &&
      isMissing(item) &&
      (itemType === undefined || (item.itemType ?? "product") === itemType) &&
      priceMatches(item) &&
      (fieldFilters.length === 0 || matchesFieldFilters(defs, item.fields, fieldFilters)),
  };
}

export const LIST_PAGE = { standard: 50, max: 200, bytes: 4 * 1024 * 1024 } as const;

/** Página pedida pelo cliente, com piso e teto. Os orçamentos de leitura encurtam a página de itens pesados; o cursor segue. */
export function boundedPage(opts: PaginationOptions): PaginationOptions {
  const { maximumRowsRead, maximumBytesRead, numItems } = opts as PaginationOptions & { maximumRowsRead?: number; maximumBytesRead?: number };
  const clamp = (value: number | undefined, standard: number, max: number) =>
    Number.isFinite(value) ? Math.min(Math.max(Math.floor(value!), 1), max) : standard;
  return {
    ...opts,
    numItems: clamp(numItems, LIST_PAGE.standard, LIST_PAGE.max),
    maximumRowsRead: clamp(maximumRowsRead, LIST_PAGE.max, LIST_PAGE.max),
    maximumBytesRead: clamp(maximumBytesRead, LIST_PAGE.bytes, LIST_PAGE.bytes),
  } as PaginationOptions;
}
