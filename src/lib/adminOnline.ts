// "Online agora" window of the /admin panel. `since` goes straight into a query argument, so it must
// be a minute boundary (a raw Date.now() would open a new subscription on every render).
import { roundNow } from "./roundedNow";

export const ONLINE_STEP_MS = 60_000;
/** A heartbeat every 60 s (written at most every 45 s): three minutes tolerates a missed beat. */
export const ONLINE_WINDOW_MS = 3 * 60_000;

export function onlineSince(now: number): number {
  return roundNow(now, ONLINE_STEP_MS) - ONLINE_WINDOW_MS;
}

// ── "Estiveram online": keeping loaded pages while the "online agora" cutoff moves ─────────────────────────

/** Frozen cutoff of the "Estiveram online" query (set once "Carregar mais" was used) for one period selector value. */
export interface RecentFreeze<W extends string = string> {
  window: W;
  /** The `before` arg held while frozen (the query keeps its pages). */
  before: number;
  /** When it froze: shown as "atualizado às HH:MM". */
  at: number;
}

/** `before` to ask: the held one while frozen for this period, otherwise the live "online agora" cutoff. */
export function recentBefore<W extends string>(freeze: RecentFreeze<W> | null, window: W, liveBefore: number): number {
  return freeze && freeze.window === window ? freeze.before : liveBefore;
}

export function activeFreeze<W extends string>(freeze: RecentFreeze<W> | null, window: W): RecentFreeze<W> | null {
  return freeze && freeze.window === window ? freeze : null;
}

/**
 * While frozen, the live cutoff keeps moving: whoever was seen at or after it is "online agora" again, so the row
 * leaves this list (nobody shows in both). With no freeze the query already uses the live cutoff: nothing to drop.
 */
export function visibleRecentRows<R extends { lastSeenAt: number }>(rows: ReadonlyArray<R>, liveBefore: number, frozen: boolean): R[] {
  return frozen ? rows.filter((r) => r.lastSeenAt < liveBefore) : [...rows];
}
