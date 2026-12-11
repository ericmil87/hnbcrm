import { useEffect, useRef } from "react";
import { track } from "./index";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import type { AnalyticsEventName, SearchArea, TrackArgs } from "./events";

/**
 * Fires `event` when `promise` resolves; a rejection is swallowed here (the caller already handles
 * it, e.g. `toast.promise`). Use next to the existing success handling, never on click.
 */
export function trackAfter<E extends AnalyticsEventName>(promise: PromiseLike<unknown>, event: E, ...args: TrackArgs<E>): void {
  promise.then(
    () => track(event, ...args),
    () => undefined,
  );
}

/** Fires once per mount (and per `key` change) while `active`; for "shown" signals, never per render. */
export function useTrackOnce<E extends AnalyticsEventName>(active: boolean, key: string, event: E, ...args: TrackArgs<E>): void {
  const fired = useRef<string | null>(null);
  const argsRef = useRef(args);
  argsRef.current = args;
  useEffect(() => {
    if (!active) {
      fired.current = null;
      return;
    }
    if (fired.current === key) return;
    fired.current = key;
    track(event, ...argsRef.current);
  }, [active, key, event]);
}

const SEARCH_SETTLE_MS = 800;

/**
 * "Search found nothing" signal. `term` is only used locally to fire once per settled term; it is
 * NEVER sent (the event carries just the closed `area`). `emptySettled` = the result for this term
 * arrived and is empty. The pair must hold still for `SEARCH_SETTLE_MS`, so typing never fires.
 */
export function useTrackSearchNoResults(area: SearchArea, term: string, emptySettled: boolean): void {
  const current = term.trim();
  const settled = useDebouncedValue(emptySettled && current.length >= 2 ? current : "", SEARCH_SETTLE_MS);
  // Not reset when the search goes inactive: the same term never counts twice in a row.
  const lastFired = useRef<string | null>(null);
  useEffect(() => {
    if (settled === "" || settled !== current || !emptySettled || lastFired.current === settled) return;
    lastFired.current = settled;
    track("search_no_results", { area });
  }, [settled, current, emptySettled, area]);
}
