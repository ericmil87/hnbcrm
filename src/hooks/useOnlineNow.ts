import { useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { useRoundedNow } from "@/hooks/useRoundedNow";
import { useNow } from "@/hooks/useNow";
import { ONLINE_STEP_MS, ONLINE_WINDOW_MS } from "@/lib/adminOnline";

/**
 * People seen in the last minutes. `since` is a minute boundary recomputed once a minute
 * (`useRoundedNow`), so the subscription is stable; `now` is a separate clock for "há X min".
 * Call it from its own component: heartbeats re-run this query and must not re-render a dashboard.
 */
export function useOnlineNow() {
  const since = useRoundedNow(ONLINE_STEP_MS) - ONLINE_WINDOW_MS;
  const now = useNow();
  const rows = useQuery(api.platformAdmin.onlineNow, { since });
  return { rows, now };
}
