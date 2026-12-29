import { useEffect, useState } from "react";

/** Largest delay `setTimeout` accepts; longer waits are chained. */
const MAX_DELAY_MS = 2_147_483_647;

/**
 * Re-renders the caller when the instant `at` is reached, for screens that compare a deadline with `Date.now()`
 * during render. `null` or `Number.MAX_SAFE_INTEGER` (no deadline) arms nothing.
 */
export function useExpiryRerender(at: number | null): void {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (at === null || at >= Number.MAX_SAFE_INTEGER) return;
    const left = at - Date.now();
    if (left < 0) return;
    const id = setTimeout(() => setTick((n) => n + 1), Math.min(left + 1, MAX_DELAY_MS));
    return () => clearTimeout(id);
  }, [at, tick]);
}
