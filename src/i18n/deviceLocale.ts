// Device side of the language choice: localStorage and the reload. Kept apart from locale.ts (pure).
import { LOCALE_OWNER_KEY, LOCALE_STORAGE_KEY, type UiLocale } from "./locale";

/** Target of the last automatic reload, per tab: a catalog that fails to load must not loop. */
const RELOAD_GUARD_KEY = "hnbcrm:locale-reload";

function get(storage: () => Storage, key: string): string | null {
  try {
    return storage().getItem(key);
  } catch {
    return null; // storage unavailable (private mode, blocked cookies)
  }
}

export function readDeviceLocale(): string | null {
  return get(() => localStorage, LOCALE_STORAGE_KEY);
}

export function readDeviceLocaleOwner(): string | null {
  return get(() => localStorage, LOCALE_OWNER_KEY);
}

/** `userId` absent = chosen while signed out (no owner: the next account to sign in adopts it). */
export function writeDeviceLocale(locale: UiLocale, userId?: string): void {
  try {
    localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    if (userId) localStorage.setItem(LOCALE_OWNER_KEY, userId);
    else localStorage.removeItem(LOCALE_OWNER_KEY);
  } catch {
    // storage unavailable: the account value still applies on the next load
  }
}

export function clearDeviceLocale(): void {
  try {
    localStorage.removeItem(LOCALE_STORAGE_KEY);
    localStorage.removeItem(LOCALE_OWNER_KEY);
  } catch {
    // nothing to clear
  }
}

/**
 * Reloads the page so it boots in `target`. Explicit choices (`force`) always reload; automatic ones
 * (the account value arrived and differs) reload at most once per target per tab.
 * Returns whether a reload was requested.
 */
export function reloadIntoLocale(target: UiLocale, { force = false }: { force?: boolean } = {}): boolean {
  if (!force && get(() => sessionStorage, RELOAD_GUARD_KEY) === target) return false;
  try {
    sessionStorage.setItem(RELOAD_GUARD_KEY, target);
  } catch {
    if (!force) return false; // cannot remember the attempt: do not risk a loop
  }
  window.location.reload();
  return true;
}

/** The page is in the language it should be: a later change may reload again. */
export function clearReloadGuard(): void {
  try {
    sessionStorage.removeItem(RELOAD_GUARD_KEY);
  } catch {
    // nothing to clear
  }
}
