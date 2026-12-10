// "Online agora" window of the /admin panel. `since` goes straight into a query argument, so it must
// be a minute boundary (a raw Date.now() would open a new subscription on every render).
import { roundNow } from "./roundedNow";

export const ONLINE_STEP_MS = 60_000;
/** A heartbeat every 60 s (written at most every 45 s): three minutes tolerates a missed beat. */
export const ONLINE_WINDOW_MS = 3 * 60_000;

export function onlineSince(now: number): number {
  return roundNow(now, ONLINE_STEP_MS) - ONLINE_WINDOW_MS;
}
