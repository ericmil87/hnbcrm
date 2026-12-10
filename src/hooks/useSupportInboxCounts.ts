import { useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { useRoundedNow } from "@/hooks/useRoundedNow";
import { unansweredSince } from "@/lib/adminSupport";

/**
 * Inbox counters. `since` is a minute boundary refreshed once a minute (same discipline as
 * `useOnlineNow`); every caller passes identical args, so Convex keeps one subscription for the
 * nav badge and the overview card.
 */
export function useSupportInboxCounts() {
  const since = unansweredSince(useRoundedNow(60_000));
  return useQuery(api.supportAdmin.inboxCounts, { since });
}
