// Lingui bootstrap. Portuguese is the source text and stays inside the bundle (scripts/linguiVite.ts),
// so the default language needs no catalog and no waiting; es/en download one catalog before React
// mounts. Switching language stores the choice and reloads the page (src/hooks/useUiLocale.ts).
import { i18n } from "@lingui/core";
import { compileMessage } from "@lingui/message-utils/compileMessage";
import {
  LOCALE_HTML_LANG,
  LOCALE_STORAGE_KEY,
  SOURCE_UI_LOCALE,
  enabledLocales,
  resolveLocale,
  type UiLocale,
} from "./locale";
import { setServerDictionary } from "./serverText";

export { i18n };

// The Portuguese source text stays in the bundle as ICU ("Olá, {nome}", "{n, plural, …}") and is
// compiled at runtime. @lingui/core only installs its compiler outside production, so without this
// line a production build shows the raw ICU text to everybody. Guarded by productionBuild.test.ts.
i18n.setMessagesCompiler(compileMessage);

/** Languages enabled in this build (`VITE_I18N_LOCALES`); only Portuguese when the variable is absent. */
export const ENABLED_LOCALES: readonly UiLocale[] = enabledLocales(import.meta.env.VITE_I18N_LOCALES);

// Active from the first import: text read before any boot code (tests, module-level copy) is Portuguese.
if (!i18n.locale) i18n.loadAndActivate({ locale: SOURCE_UI_LOCALE, messages: {} });

export function activeLocale(): UiLocale {
  return i18n.locale as UiLocale;
}

interface CatalogModule {
  messages: Record<string, string>;
}
interface ServerDictionaryModule {
  default: Record<string, string>;
}

// Vite turns these into one lazy chunk per language; Portuguese has no file on purpose.
const CATALOGS = import.meta.glob<CatalogModule>("./locales/{es,en}/messages.po");
const SERVER_DICTIONARIES = import.meta.glob<ServerDictionaryModule>("./server-messages/{es,en}.json");

/** Loads (when not Portuguese) and activates a language. Rejects if the catalog cannot be downloaded. */
export async function activateLocale(locale: UiLocale): Promise<void> {
  if (locale === SOURCE_UI_LOCALE) {
    i18n.loadAndActivate({ locale, messages: {} });
    setServerDictionary({});
  } else {
    const loadCatalog = CATALOGS[`./locales/${locale}/messages.po`];
    if (!loadCatalog) throw new Error(`i18n: catálogo ausente para ${locale}`);
    const loadServer = SERVER_DICTIONARIES[`./server-messages/${locale}.json`];
    const [catalog, server] = await Promise.all([loadCatalog(), loadServer ? loadServer() : undefined]);
    i18n.loadAndActivate({ locale, messages: catalog.messages });
    setServerDictionary(server?.default ?? {});
  }
  if (typeof document !== "undefined") document.documentElement.lang = LOCALE_HTML_LANG[locale];
}

/** Messages of one language, without activating it (Portuguese is the source text: no file). */
export async function loadCatalogMessages(locale: UiLocale): Promise<Record<string, string>> {
  if (locale === SOURCE_UI_LOCALE) return {};
  const load = CATALOGS[`./locales/${locale}/messages.po`];
  if (!load) throw new Error(`i18n: catálogo ausente para ${locale}`);
  return (await load()).messages;
}

/**
 * Runs `read` with another language active and restores the current one before returning: for a preview
 * that shows the SAME texts in several languages (they cannot diverge from the real screen). `read`
 * must be synchronous, so nothing else ever sees the temporary language.
 */
export function readInLocale<T>(locale: UiLocale, messages: Record<string, string>, read: () => T): T {
  const previous = i18n.locale;
  if (previous === locale) return read();
  i18n.load(locale, messages);
  i18n.activate(locale);
  try {
    return read();
  } finally {
    i18n.activate(previous);
  }
}

function readDeviceLocale(): string | null {
  try {
    return localStorage.getItem(LOCALE_STORAGE_KEY);
  } catch {
    return null;
  }
}

/**
 * Called by main.tsx before React mounts. Returns `undefined` when the page stays in Portuguese
 * (nothing to wait for: the common case must not delay hydration by even a microtask) or a promise
 * that settles when the other language is ready. A failed download falls back to Portuguese: the app
 * opening in the wrong language is better than not opening.
 */
export function bootLocale(pathname: string): Promise<void> | undefined {
  const locale = resolveLocale({ enabled: ENABLED_LOCALES, pathname, local: readDeviceLocale() });
  if (locale === SOURCE_UI_LOCALE) return undefined;
  return activateLocale(locale).catch(() => activateLocale(SOURCE_UI_LOCALE));
}
