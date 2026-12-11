import { useCallback, useEffect, useState } from "react";
import { usePaginatedQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { useRoundedNow } from "@/hooks/useRoundedNow";
import { ONLINE_STEP_MS, activeFreeze, onlineSince, recentBefore, visibleRecentRows, type RecentFreeze } from "@/lib/adminOnline";
import { recentlyOnlineArgs, type RecentWindow } from "@/lib/adminLists";
import type { OnlineRow } from "@/components/admin/OnlineNowList";

/**
 * People seen in the last 24 h / 7 d / 30 d who are no longer "online agora". `before` is exactly the cutoff of
 * `useOnlineNow` (`onlineSince`, a minute boundary), so each person is in one list or the other, never both and
 * never neither.
 *
 * The cutoff moves every minute and a new `before` restarts the pagination at the first page. So once "Carregar mais"
 * is used the `before` is FROZEN (the loaded pages stay) and rows seen after the live cutoff are filtered out
 * client-side; `refresh` ("Atualizar") unfreezes. Changing the period also unfreezes.
 */
export function useRecentlyOnline(window: RecentWindow) {
  const rounded = useRoundedNow(ONLINE_STEP_MS);
  const liveBefore = onlineSince(rounded);
  const [freeze, setFreeze] = useState<RecentFreeze<RecentWindow> | null>(null);
  // A freeze belongs to one period: leaving it drops the freeze, so coming back starts live again.
  useEffect(() => {
    setFreeze((f) => (f && f.window !== window ? null : f));
  }, [window]);
  const active = activeFreeze(freeze, window);
  const before = recentBefore(freeze, window, liveBefore);
  const { results, status, loadMore } = usePaginatedQuery(api.platformAdmin.recentlyOnline, recentlyOnlineArgs(window, before), { initialNumItems: 25 });
  const onLoadMore = useCallback(() => {
    // Freeze at the `before` the loaded pages were asked with, then ask for the next page of the same query.
    setFreeze((f) => (f && f.window === window ? f : { window, before, at: Date.now() }));
    loadMore(25);
  }, [window, before, loadMore]);
  const refresh = useCallback(() => setFreeze(null), []);
  return {
    rows: visibleRecentRows(results as OnlineRow[], liveBefore, active !== null),
    status,
    loadMore: onLoadMore,
    /** Epoch ms of the freeze (the data is as of then), or `null` while live. */
    frozenAt: active?.at ?? null,
    refresh,
  };
}
