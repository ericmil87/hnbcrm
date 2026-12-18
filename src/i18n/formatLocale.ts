// BCP 47 tag handed to `Intl` (dates, numbers, money). The interface language decides the TEXT; the
// browser region decides the FORMAT (an Australian with the app in English sees dd/mm/yyyy).
// No macros here: pure logic plus one reader of the active language.
import { activeLocale } from "./index";
import type { UiLocale } from "./locale";

const DEFAULT_TAG: Record<UiLocale, string> = { "pt-BR": "pt-BR", es: "es", en: "en-US" };

/** Pure: `pt-BR` is always `pt-BR`; es/en take the first browser tag of the same primary language, else the default. */
export function formatLocaleFor(uiLocale: UiLocale, navigatorLanguages: readonly string[] = []): string {
  if (uiLocale === "pt-BR") return "pt-BR";
  for (const tag of navigatorLanguages) {
    if (typeof tag !== "string") continue;
    const primary = tag.split("-")[0]?.toLowerCase();
    if (primary !== uiLocale) continue;
    try {
      return Intl.getCanonicalLocales(tag)[0] ?? DEFAULT_TAG[uiLocale];
    } catch {
      continue; // malformed tag: look at the next one
    }
  }
  return DEFAULT_TAG[uiLocale];
}

/** Tag for `Intl` now: active interface language + browser region. Without `navigator` (prerender, tests) uses the default. */
export function formatLocale(): string {
  const languages = typeof navigator !== "undefined" && Array.isArray(navigator.languages) ? navigator.languages : [];
  return formatLocaleFor(activeLocale(), languages);
}
