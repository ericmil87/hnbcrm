import { usePaginatedQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { useRoundedNow } from "@/hooks/useRoundedNow";
import { ONLINE_STEP_MS, onlineSince } from "@/lib/adminOnline";
import { recentlyOnlineArgs, type RecentWindow } from "@/lib/adminLists";
import type { OnlineRow } from "@/components/admin/OnlineNowList";

/**
 * People seen in the last 24 h / 7 d / 30 d who are no longer "online agora". `before` is exactly the cutoff of
 * `useOnlineNow` (`onlineSince`, a minute boundary), so each person is in one list or the other, never both and
 * never neither. A new cutoff once a minute re-subscribes: the page keeps the rows it had meanwhile.
 */
export function useRecentlyOnline(window: RecentWindow) {
  const rounded = useRoundedNow(ONLINE_STEP_MS);
  const before = onlineSince(rounded);
  const { results, status, loadMore } = usePaginatedQuery(api.platformAdmin.recentlyOnline, recentlyOnlineArgs(window, before), { initialNumItems: 25 });
  return { rows: results as OnlineRow[], status, loadMore: () => loadMore(25) };
}
