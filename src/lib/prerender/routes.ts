/**
 * Public pages rendered to static HTML at build time (scripts/prerenderPlugin.ts) and how they are
 * served (vercel.json). Pure data: shared by the build plugin, the server entry and the tests.
 *
 * - `dist/index.html` becomes the prerendered landing (`/`).
 * - The neutral SPA shell (the built `index.html` template, untouched) is copied to
 *   `dist/spa-fallback.html` and every other route (`/app/*`, `/f/*`, `/entrar`, `/comecar`,
 *   `/developers/playground`, unknown paths) is rewritten to it.
 * - Each language other than Portuguese that is enabled in the build (`VITE_I18N_LOCALES`) gets the
 *   same pages under its prefix: `/es`, `/es/precos`, ... -> `dist/es/index.html`, `dist/es/precos/index.html`.
 *
 * Node-safe on purpose (the Vite config loads it): only a type import from convex/lib/uiLocale, whose
 * runtime pulls `convex/values`.
 */
import type { UiLocale } from "../../../convex/lib/uiLocale";

export const PRERENDER_PATHS = ["/", "/precos", "/funcionalidades", "/manifesto", "/developers", "/termos", "/privacidade"] as const;
export type PrerenderPath = (typeof PRERENDER_PATHS)[number];

/** Languages that live under a URL prefix (every UI language except Portuguese; checked in routes.test.ts). */
export const PREFIXED_LOCALES = ["es", "en"] as const satisfies readonly UiLocale[];
export type PrefixedLocale = (typeof PREFIXED_LOCALES)[number];

/** Neutral SPA shell served by the catch-all rewrite and used by the service worker under /app/. */
export const SPA_FALLBACK_FILE = "spa-fallback.html";
export const SPA_FALLBACK_URL = `/${SPA_FALLBACK_FILE}`;

/**
 * File written in `dist/` for a prerendered URL path (`/` -> `index.html`, `/precos` -> `precos/index.html`,
 * `/es` -> `es/index.html`, `/es/precos` -> `es/precos/index.html`).
 */
export function prerenderOutFile(path: string): string {
  return path === "/" ? "index.html" : `${path.slice(1)}/index.html`;
}

export function isPrerenderPath(path: string): path is PrerenderPath {
  return (PRERENDER_PATHS as readonly string[]).includes(path);
}

function isPrefixedLocale(x: string): x is PrefixedLocale {
  return (PREFIXED_LOCALES as readonly string[]).includes(x);
}

/**
 * Splits a URL pathname into its language prefix and the page path: `/es/precos` -> es + `/precos`,
 * `/en` -> en + `/`, `/precos` -> no prefix + `/precos`. `/esx` is not a prefix.
 */
export function splitLocalePath(pathname: string): { locale?: PrefixedLocale; path: string } {
  const first = pathname.split("/")[1] ?? "";
  if (!isPrefixedLocale(first)) return { path: pathname };
  const rest = pathname.slice(first.length + 1);
  return { locale: first, path: rest === "" ? "/" : rest };
}

/** `/es` for Spanish, `` for Portuguese. */
export function localePrefix(locale: UiLocale): string {
  return isPrefixedLocale(locale) ? `/${locale}` : "";
}

/**
 * The same page in `locale`. Only the prerendered public pages have a version per language: any other
 * path (`/entrar`, `/app/...`, `/developers/playground`, external URLs) comes back unchanged. Accepts a
 * query and a hash (`/precos#perguntas` -> `/es/precos#perguntas`, `/#como-funciona` -> `/es#como-funciona`)
 * and a path that already has a prefix (`/es/precos` -> `/en/precos`, or `/precos` for Portuguese).
 */
export function localizedPath(href: string, locale: UiLocale): string {
  if (!href.startsWith("/") || href.startsWith("//")) return href;
  const cut = href.search(/[?#]/);
  const pathname = cut < 0 ? href : href.slice(0, cut);
  const tail = cut < 0 ? "" : href.slice(cut);
  const { path } = splitLocalePath(pathname);
  if (!isPrerenderPath(path)) return href;
  const prefix = localePrefix(locale);
  if (!prefix) return `${path}${tail}`;
  return `${prefix}${path === "/" ? "" : path}${tail}`;
}

/**
 * An absolute URL of this site in `locale`: pages pass their Portuguese canonical (`${SITE_URL}/precos`)
 * and under a prefix it becomes `${SITE_URL}/es/precos`. Other sites and pages pass through.
 */
export function localizedSiteUrl(url: string, siteUrl: string, locale: UiLocale): string {
  if (!url.startsWith(`${siteUrl}/`)) return url;
  return `${siteUrl}${localizedPath(url.slice(siteUrl.length), locale)}`;
}

/** One prerendered page of the build: its URL path and the language it is rendered in. */
export interface PrerenderPage {
  url: string;
  locale: UiLocale;
}

/**
 * Every page the build prerenders: the Portuguese pages (always) plus, for each enabled language with
 * a prefix, the same pages under it. With only Portuguese enabled this is exactly PRERENDER_PATHS.
 */
export function prerenderPages(enabled: readonly UiLocale[]): PrerenderPage[] {
  const pages: PrerenderPage[] = PRERENDER_PATHS.map((url) => ({ url, locale: "pt-BR" }));
  for (const locale of PREFIXED_LOCALES) {
    if (!enabled.includes(locale)) continue;
    for (const path of PRERENDER_PATHS) pages.push({ url: localizedPath(path, locale), locale });
  }
  return pages;
}

/**
 * Whether this URL path has prerendered HTML in a build with these languages (main.tsx hydrates only
 * those; anything else in #root is cleared).
 */
export function isPrerenderedUrl(pathname: string, enabled: readonly UiLocale[]): boolean {
  const { locale, path } = splitLocalePath(pathname);
  if (locale && !enabled.includes(locale)) return false;
  return isPrerenderPath(path);
}

/** One `<link rel="alternate" hreflang>` (page head and sitemap). */
export interface HreflangAlternate {
  hreflang: string;
  href: string;
}

/**
 * Language versions of a prerendered page, as absolute URLs: one per enabled language (`pt-BR`, `es`,
 * `en`; the tags are the locale ids themselves) plus `x-default` (the Portuguese page). Empty when the
 * path has no versions or only Portuguese is enabled (nothing to point at).
 */
export function hreflangAlternates(path: string, enabled: readonly UiLocale[], siteUrl: string): HreflangAlternate[] {
  const page = splitLocalePath(path).path;
  if (!isPrerenderPath(page) || enabled.length <= 1) return [];
  const url = (locale: UiLocale) => `${siteUrl}${localizedPath(page, locale)}`;
  return [
    ...enabled.map((locale) => ({ hreflang: locale, href: url(locale) })),
    { hreflang: "x-default", href: url("pt-BR") },
  ];
}
