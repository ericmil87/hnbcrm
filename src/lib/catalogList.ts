// Catalog list on the server: which views exist, what goes to `catalog.listItems` and when to ask for another page. Pure.
// Access is never recomputed here: it comes from `catalog.getViewerAccess` and from each row.
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import type { api } from "../../convex/_generated/api";
import { CATALOG_LIMITS } from "../../convex/lib/catalog";
import { NONE_VALUE, type CatalogFilters } from "./catalogFilters";
import type { ServerFieldFilter } from "./catalogListFields";

export type CatalogAccess = NonNullable<FunctionReturnType<typeof api.catalog.getViewerAccess>>;
export type CatalogListRow = FunctionReturnType<typeof api.catalog.listItems>["page"][number];
export type CatalogFoundItem = FunctionReturnType<typeof api.catalog.searchProducts>[number]["product"];
type ListArgs = FunctionArgs<typeof api.catalog.listItems>;
export type ServerFilters = NonNullable<ListArgs["filters"]>;
export type ServerView = NonNullable<ListArgs["view"]>;

// ── Views ─────────────────────────────────────────────────────────────────

/** Values of `?visao=`. */
export const CATALOG_VIEWS = ["todos", "empresa", "meus", "gestao"] as const;
export type CatalogListView = (typeof CATALOG_VIEWS)[number];

const SERVER_VIEWS: Record<CatalogListView, ServerView> = { todos: "all", empresa: "company", meus: "mine", gestao: "management" };
export const serverView = (view: CatalogListView): ServerView => SERVER_VIEWS[view];

/** A one-item probe answers "is there anything?": an empty page with `isDone: false` still has items further on. */
export const probeHasItems = (probe: { page: unknown[]; isDone: boolean } | undefined): boolean =>
  probe !== undefined && (probe.page.length > 0 || !probe.isDone);

/** Views worth showing. Only "todos" = nothing to choose, so the screen hides the tabs. */
export function visibleViews(
  access: Pick<CatalogAccess, "seesManagement" | "memberItems">,
  own: { items: boolean; management: boolean },
): CatalogListView[] {
  const members = access.memberItems.enabled || own.items;
  return CATALOG_VIEWS.filter((view) => {
    if (view === "gestao") return access.seesManagement || own.management;
    return view === "todos" || members;
  });
}

export const activeView = (requested: CatalogListView, available: readonly CatalogListView[]): CatalogListView =>
  available.includes(requested) ? requested : "todos";

// ── Filters ───────────────────────────────────────────────────────────────

/** A value from the URL the server would refuse (blank or too long) is ignored instead of breaking the screen. */
function facet(value: string | null, max: number): string | null | undefined {
  if (value === null || !value.trim()) return undefined;
  if (value === NONE_VALUE) return null;
  return value.length > max ? undefined : value;
}

/** Screen filters → `filters` of `listItems` and `searchProducts`. Nothing on = `undefined`. */
export function serverFilters(f: CatalogFilters, fieldFilters: ServerFieldFilter[], { shop }: { shop: boolean }): ServerFilters | undefined {
  const category = facet(f.category, CATALOG_LIMITS.category);
  const brand = facet(f.brand, CATALOG_LIMITS.brand);
  const tag = facet(f.tag, CATALOG_LIMITS.shortText);
  // The profile only exists with the shop extension.
  const missing = f.missing === "nada" || (f.missing === "perfil" && !shop) ? undefined : f.missing;
  const filters: ServerFilters = {
    ...(category !== undefined ? { category } : {}),
    ...(brand !== undefined ? { brand } : {}),
    ...(tag !== undefined ? { tag } : {}),
    ...(missing ? { missing } : {}),
    ...(f.availability !== "todas" ? { availability: f.availability } : {}),
    ...(f.visibility !== "todos" ? { visible: f.visibility === "visiveis" } : {}),
    ...(f.itemType === "produtos" || f.itemType === "servicos" ? { itemType: f.itemType === "servicos" ? "service" : "product" } : {}),
    ...(fieldFilters.length > 0 ? { fieldFilters } : {}),
  };
  return Object.keys(filters).length > 0 ? filters : undefined;
}

// ── Flags ─────────────────────────────────────────────────────────────────

/** The server counts open flags per row up to this; at the cap the screen says there are more. */
const OPEN_FLAGS_CAP = 10;

/** `openFlags` of a row → what the badge shows; `null` = no badge. */
export const openFlagsLabel = (openFlags: number | undefined): string | null =>
  !openFlags ? null : openFlags >= OPEN_FLAGS_CAP ? `${OPEN_FLAGS_CAP - 1}+` : String(openFlags);

// ── Pages ─────────────────────────────────────────────────────────────────

/** Rows the screen wants per "load more". */
export const LIST_STEP = 50;
const LIST_PAGE_MAX = 200;

/**
 * Items to read per page. One indexed filter fills the page by itself; any other filter is checked on the page already
 * read and shortens it, so the page is the largest one.
 */
export function listPageSize(filters: ServerFilters | undefined): number {
  const keys = Object.keys(filters ?? {});
  const indexed = keys.length === 1 && ["category", "availability", "visible"].includes(keys[0]);
  return keys.length === 0 || indexed ? LIST_STEP : LIST_PAGE_MAX;
}

export type PageStatus = "LoadingFirstPage" | "CanLoadMore" | "LoadingMore" | "Exhausted";

/** A page may come short or empty with more to read: keep going until the wanted rows are here. */
export const shouldLoadNext = (args: { status: PageStatus; loaded: number; wanted: number }): boolean =>
  args.status === "CanLoadMore" && args.loaded < args.wanted;

export type ListPhase = "loading" | "seeking" | "empty" | "ready";

/** "seeking" = nothing found yet, but there are pages to read: it is not an empty list. */
export function listPhase({ status, loaded }: { status: PageStatus; loaded: number }): ListPhase {
  if (loaded > 0) return "ready";
  if (status === "LoadingFirstPage") return "loading";
  return status === "Exhausted" ? "empty" : "seeking";
}

/** Reads every page of a list (no subscription), up to `maxPages`. Throws instead of returning part of it. */
export async function collectPages<T>(
  fetchPage: (cursor: string | null) => Promise<{ page: T[]; isDone: boolean; continueCursor: string }>,
  maxPages: number = 200,
): Promise<T[]> {
  const all: T[] = [];
  let cursor: string | null = null;
  for (let read = 0; read < maxPages; read++) {
    const result = await fetchPage(cursor);
    all.push(...result.page);
    if (result.isDone) return all;
    cursor = result.continueCursor;
  }
  throw new Error("collectPages: too many pages");
}

// ── Search ────────────────────────────────────────────────────────────────

/** `searchProducts` returns at most this many, already by relevance; it has no pages. */
export const SEARCH_LIMIT = 50;

/** A search result in the shape of a list row. */
export function rowFromItem(item: CatalogFoundItem): CatalogListRow {
  const { _id, code, name, brand, category, itemType, priceMode, priceCents, compareAtPriceCents, scheduledPrices, availability, visible } = item;
  return {
    _id,
    code,
    name,
    brand,
    category,
    itemType,
    priceMode,
    priceCents,
    compareAtPriceCents,
    scheduledPrices,
    availability,
    visible,
    image: item.imageUrls[0],
    variantCount: item.variants.length,
    ownVariantPrices: item.variants.flatMap((variant) => (variant.priceCents === undefined ? [] : [variant.priceCents])),
    tags: item.tags,
    visibility: item.visibility,
    ownerName: item.ownerName,
    canEdit: item.canEdit,
    canSetAvailability: item.canSetAvailability,
    openFlags: item.openFlags,
    ownerMemberId: item.ownerMemberId,
    fields: item.fields,
    quantity: item.quantity,
    availabilityNote: item.availabilityNote,
    availabilityUpdatedAt: item.availabilityUpdatedAt,
  };
}
