// Which interface language applies, and where the choice is stored. Pure (no DOM, no storage access):
// src/i18n/index.ts and src/hooks/useUiLocale.ts do the I/O. Same shape as src/lib/theme.ts.
import { SOURCE_UI_LOCALE, UI_LOCALES, isUiLocale, matchUiLocale, type UiLocale } from "../../convex/lib/uiLocale";
import { isPrerenderPath } from "../lib/prerender/routes";

export { SOURCE_UI_LOCALE, UI_LOCALES, isUiLocale, matchUiLocale };
export type { UiLocale };

export const LOCALE_STORAGE_KEY = "hnbcrm:locale";
/** Who the device language belongs to (user id). Absent = chosen while signed out. */
export const LOCALE_OWNER_KEY = "hnbcrm:locale-user";

/** Name of each language in the language itself (never translated: it is how a person finds their own). */
/* eslint-disable lingui/no-unlocalized-strings */
export const LOCALE_LABEL: Record<UiLocale, string> = {
  "pt-BR": "Português (Brasil)",
  es: "Español",
  en: "English",
};
/* eslint-enable lingui/no-unlocalized-strings */

/** `<html lang>` value. */
export const LOCALE_HTML_LANG: Record<UiLocale, string> = { "pt-BR": "pt-BR", es: "es", en: "en" };

/**
 * Languages a person may pick, from `VITE_I18N_LOCALES` ("es,en"). The source language is always
 * there and comes first. Empty or absent variable = only Portuguese: the selector hides itself and
 * nothing is ever resolved to another language, which lets the foundation ship before the translations.
 */
export function enabledLocales(envValue: unknown): UiLocale[] {
  const extra = typeof envValue === "string" ? envValue.split(",").map((s) => s.trim()).filter(isUiLocale) : [];
  return UI_LOCALES.filter((l) => l === SOURCE_UI_LOCALE || extra.includes(l));
}

/** `/es`, `/es/...`, `/en`, `/en/...` -> that language. Anything else -> undefined. */
export function localeFromPathPrefix(pathname: string): UiLocale | undefined {
  const first = pathname.split("/")[1];
  return first === "es" || first === "en" ? first : undefined;
}

/**
 * A public page whose language is decided by its URL, not by the visitor's preference: the prefixed
 * pages, and the prerendered Portuguese pages (their static HTML is Portuguese; hydrating it in another
 * language would be a mismatch and would show one language to the crawler and another to the person).
 */
export function localeFixedByPath(pathname: string): UiLocale | undefined {
  const prefixed = localeFromPathPrefix(pathname);
  if (prefixed) return prefixed;
  // An organization's public form speaks the organization's language (not built yet: Portuguese),
  // never the language a team member happened to pick on this device.
  if (pathname === "/f" || pathname.startsWith("/f/")) return SOURCE_UI_LOCALE;
  return isPrerenderPath(pathname) ? SOURCE_UI_LOCALE : undefined;
}

/**
 * Leaving a prefixed public page (`/es/...`) for the SIGN-UP flow (`/comecar`): the prefix language
 * becomes the device language when the device has none yet, so the new account starts in the language
 * the person was reading (a device language without owner is pushed to the account that signs in next).
 * Only there. Towards `/entrar` an EXISTING customer who merely opened a Spanish page would have the
 * whole account (app, e-mails, notifications) turned to Spanish at the next login without asking: the
 * login keeps the device language and offers its own switcher, an explicit choice. Same for `/app`,
 * `/admin` and anything else. Never over an existing choice.
 */
export function localeToAdoptOnLeave({
  enabled,
  from,
  to,
  stored,
}: {
  enabled: readonly UiLocale[];
  /** Language of the prefixed page being left. */
  from: UiLocale | undefined;
  /** Pathname of the destination (without prefix). */
  to: string;
  /** Device language already stored, if any. */
  stored: unknown;
}): UiLocale | undefined {
  if (!from || from === SOURCE_UI_LOCALE || !enabled.includes(from)) return undefined;
  if (isUiLocale(stored)) return undefined;
  return to.split("/")[1] === "comecar" ? from : undefined;
}

/** The stored device language belongs to somebody else (owner recorded and different from the current user). */
export function isForeignLocalLocale({ owner, userId }: { owner?: unknown; userId?: unknown }): boolean {
  return typeof owner === "string" && owner !== "" && owner !== userId;
}

/**
 * Order: URL (public pages) -> account -> device -> Portuguese. A value that is not enabled is skipped.
 * The browser language is deliberately NOT in the chain: an existing customer with an English browser
 * must not wake up with the app in English. It is only a suggestion (`suggestLocale`).
 */
export function resolveLocale({
  enabled,
  pathname,
  server,
  local,
}: {
  enabled: readonly UiLocale[];
  pathname?: string;
  server?: unknown;
  local?: unknown;
}): UiLocale {
  const ok = (x: unknown): x is UiLocale => isUiLocale(x) && enabled.includes(x);
  const fixed = pathname === undefined ? undefined : localeFixedByPath(pathname);
  if (fixed !== undefined) return ok(fixed) ? fixed : SOURCE_UI_LOCALE;
  if (ok(server)) return server;
  if (ok(local)) return local;
  return SOURCE_UI_LOCALE;
}

/** First browser language that is enabled and differs from the current one (for a "Ver en español" hint). */
export function suggestLocale({
  enabled,
  current,
  navigatorLanguages,
}: {
  enabled: readonly UiLocale[];
  current: UiLocale;
  navigatorLanguages: readonly string[];
}): UiLocale | undefined {
  for (const tag of navigatorLanguages) {
    const match = matchUiLocale(tag);
    if (!match) continue;
    return match !== current && enabled.includes(match) ? match : undefined;
  }
  return undefined;
}

/**
 * Migrate the device choice to the account once: the account has none, the device has a valid one
 * other than Portuguese, and it is not another user's.
 */
export function shouldPushLocalLocaleToServer({
  server,
  local,
  owner,
  userId,
}: {
  server?: unknown;
  local?: unknown;
  owner?: unknown;
  userId?: unknown;
}): boolean {
  if (isForeignLocalLocale({ owner, userId })) return false;
  return !isUiLocale(server) && isUiLocale(local) && local !== SOURCE_UI_LOCALE;
}

/**
 * What the app does when the account value arrives (or changes on another device) while a page is open.
 * "reload" only when the language on screen is not the one the account asks for.
 */
export function accountLocaleAction({
  enabled,
  server,
  active,
}: {
  enabled: readonly UiLocale[];
  server?: unknown;
  active: UiLocale;
}): "keep" | "reload" {
  if (!isUiLocale(server) || !enabled.includes(server)) return "keep";
  return server === active ? "keep" : "reload";
}

export interface LocaleSyncPlan {
  /** Remove the device value (it belongs to another account). */
  clearLocal: boolean;
  /** Record the account value (and its owner) on the device. */
  writeLocal?: UiLocale;
  /** Save the device value to the account (first signed-in visit after choosing while signed out). */
  push?: UiLocale;
  /** The language on screen is not the one that should be: store and reload into this one. */
  reloadTo?: UiLocale;
}

/**
 * Everything the app does about language once the signed-in member is known (src/hooks/useUiLocale.ts
 * only executes this plan). Pure, so every combination is covered in locale.test.ts.
 */
export function planLocaleSync({
  enabled,
  server,
  local,
  owner,
  userId,
  active,
}: {
  enabled: readonly UiLocale[];
  server?: unknown;
  local?: unknown;
  owner?: unknown;
  userId?: unknown;
  active: UiLocale;
}): LocaleSyncPlan {
  if (enabled.length <= 1) return { clearLocal: false };
  const foreign = isForeignLocalLocale({ owner, userId });
  const mine = foreign ? undefined : local;
  const plan: LocaleSyncPlan = { clearLocal: foreign };
  const serverOk = isUiLocale(server) && enabled.includes(server);
  if (serverOk && (server !== mine || owner !== userId)) plan.writeLocal = server;
  if (shouldPushLocalLocaleToServer({ server, local: mine, userId }) && enabled.includes(mine as UiLocale)) {
    plan.push = mine as UiLocale;
  }
  const wanted = resolveLocale({ enabled, server, local: mine });
  if (wanted !== active) plan.reloadTo = wanted;
  return plan;
}
