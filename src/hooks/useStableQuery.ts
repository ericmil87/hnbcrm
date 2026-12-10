import { useRef } from "react";

/**
 * Keeps the last defined value while a query reloads. A Convex query whose args change (e.g. a `now` that moves
 * every few minutes) answers `undefined` until the new result arrives, which would flip a page to its loading state
 * (scroll lost, open dialogs unmounted). `identity` names WHAT is being asked (organization id, bucket, ...): when it
 * changes the held value is dropped, so another entity's data is never shown as if it were this one's.
 */
export function useStableValue<T>(value: T | undefined, identity: string): T | undefined {
  const held = useRef<{ identity: string; value: T | undefined }>({ identity, value });
  if (held.current.identity !== identity) held.current = { identity, value };
  else if (value !== undefined) held.current.value = value;
  return held.current.value;
}
