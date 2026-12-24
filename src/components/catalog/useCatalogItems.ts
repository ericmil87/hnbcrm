import { useCallback, useEffect, useMemo, useState } from "react";
import { usePaginatedQuery, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import {
  LIST_STEP, listPageSize, listPhase, rowFromItem, SEARCH_LIMIT, serverView, shouldLoadNext,
  type CatalogListRow, type CatalogListView, type ListPhase, type ServerFilters,
} from "@/lib/catalogList";

interface CatalogItemsArgs {
  organizationId: Id<"organizations">;
  view: CatalogListView;
  /** Search text; blank = the paginated list. */
  term: string;
  filters: ServerFilters | undefined;
  /** `false` = still waiting for something the filters depend on. */
  ready: boolean;
}

export interface CatalogItems {
  rows: CatalogListRow[];
  phase: ListPhase;
  /** Everything that matches is here. */
  complete: boolean;
  loadingMore: boolean;
  canLoadMore: boolean;
  loadMore: () => void;
  /** The search hit its limit: there may be more matches. */
  capped: boolean;
}

/** Rows of the catalog screen, filtered and searched on the server. */
export function useCatalogItems({ organizationId, view, term, filters, ready }: CatalogItemsArgs): CatalogItems {
  const searching = term.trim() !== "";
  const base = { organizationId, view: serverView(view), ...(filters ? { filters } : {}) };
  const pageSize = listPageSize(filters);
  const list = usePaginatedQuery(api.catalog.listItems, ready && !searching ? base : "skip", { initialNumItems: pageSize });
  const found = useQuery(
    api.catalog.searchProducts,
    ready && searching ? { ...base, query: term.trim(), includeHidden: true, limit: SEARCH_LIMIT } : "skip",
  );

  // How many rows the person asked for; another view or filter starts over.
  const key = JSON.stringify(base);
  const [goal, setGoal] = useState({ key, wanted: LIST_STEP });
  const wanted = goal.key === key ? goal.wanted : LIST_STEP;
  const { status, loadMore: loadPage, results } = list;
  const loaded = results.length;
  useEffect(() => {
    if (!searching && ready && shouldLoadNext({ status, loaded, wanted })) loadPage(pageSize);
  }, [searching, ready, status, loaded, wanted, loadPage, pageSize]);
  const loadMore = useCallback(() => setGoal({ key, wanted: loaded + LIST_STEP }), [key, loaded]);

  const foundRows = useMemo(() => found?.map(({ product }) => rowFromItem(product)), [found]);
  if (searching) {
    return {
      rows: foundRows ?? [],
      phase: foundRows === undefined ? "loading" : foundRows.length > 0 ? "ready" : "empty",
      complete: foundRows !== undefined && foundRows.length < SEARCH_LIMIT,
      loadingMore: false,
      canLoadMore: false,
      loadMore,
      capped: foundRows !== undefined && foundRows.length >= SEARCH_LIMIT,
    };
  }
  const chasing = shouldLoadNext({ status, loaded, wanted });
  return {
    rows: results,
    phase: listPhase({ status, loaded }),
    complete: status === "Exhausted",
    loadingMore: status === "LoadingMore" || chasing,
    canLoadMore: status === "CanLoadMore" && !chasing,
    loadMore,
    capped: false,
  };
}
