import type { SizeBucket } from "./events";

/**
 * Coarse bucket for a count (selection size, import size, audience size). Analytics never carries an
 * exact count, which could single out a customer. Anything below 1 (or not finite) is `null`, so the
 * caller can skip the event instead of inventing a bucket.
 */
export function sizeBucket(n: number): SizeBucket | null {
  if (!Number.isFinite(n) || n < 1) return null;
  if (n === 1) return "1";
  if (n <= 5) return "2-5";
  if (n <= 20) return "6-20";
  return "21+";
}
