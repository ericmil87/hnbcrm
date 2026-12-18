import { v } from "convex/values";

/** Interface languages per person. Single source: schema, mutation and frontend (src/i18n). */
export const UI_LOCALES = ["pt-BR", "es", "en"] as const;
export type UiLocale = (typeof UI_LOCALES)[number];

/** Language the code is written in: text without a translation shows in it. */
export const SOURCE_UI_LOCALE: UiLocale = "pt-BR";

export const uiLocaleValidator = v.union(v.literal("pt-BR"), v.literal("es"), v.literal("en"));

export function isUiLocale(x: unknown): x is UiLocale {
  return typeof x === "string" && (UI_LOCALES as readonly string[]).includes(x);
}

/**
 * Maps a BCP 47 tag to a supported language by its primary subtag ("es-MX" -> "es", "en-AU" -> "en",
 * "pt-PT" -> "pt-BR"). Unknown or malformed -> undefined.
 */
export function matchUiLocale(tag: unknown): UiLocale | undefined {
  if (typeof tag !== "string") return undefined;
  const primary = tag.trim().toLowerCase().split(/[-_]/)[0];
  if (primary === "pt") return "pt-BR";
  if (primary === "es") return "es";
  if (primary === "en") return "en";
  return undefined;
}

/** Language to use when writing to a member (e-mail, notification, push): stored value or the source language. */
export function memberUiLocale(member: { uiLocale?: unknown } | null | undefined): UiLocale {
  const value = member?.uiLocale;
  return isUiLocale(value) ? value : SOURCE_UI_LOCALE;
}
