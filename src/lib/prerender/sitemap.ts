/**
 * Sitemap of a build with more than one language (scripts/prerenderPlugin.ts). `public/sitemap.xml`
 * lists the Portuguese pages and stays the source (its `<lastmod>` values are kept); with es/en enabled
 * the build writes `dist/sitemap.xml` with every language version of each page, each entry carrying its
 * `xhtml:link` alternates (Google's format for hreflang in sitemaps). Pure; Node-safe.
 */
import type { UiLocale } from "../../../convex/lib/uiLocale";
import { hreflangAlternates, localizedPath } from "./routes";

const URL_RE = /<url>\s*<loc>([^<]+)<\/loc>(?:\s*<lastmod>([^<]+)<\/lastmod>)?\s*<\/url>/g;

/** Returns the localized sitemap, or `null` when only Portuguese is enabled (the public file is kept as is). */
export function localizedSitemap(xml: string, enabled: readonly UiLocale[]): string | null {
  if (enabled.length <= 1) return null;
  const entries: string[] = [];
  for (const [, loc, lastmod] of xml.matchAll(URL_RE)) {
    const { origin, pathname } = new URL(loc);
    const alternates = hreflangAlternates(pathname, enabled, origin);
    for (const locale of enabled) {
      const path = localizedPath(pathname, locale);
      const lines = [`    <loc>${origin}${path}</loc>`];
      if (lastmod) lines.push(`    <lastmod>${lastmod}</lastmod>`);
      for (const alt of alternates) lines.push(`    <xhtml:link rel="alternate" hreflang="${alt.hreflang}" href="${alt.href}"/>`);
      entries.push(`  <url>\n${lines.join("\n")}\n  </url>`);
    }
  }
  if (entries.length === 0) throw new Error("sitemap: nenhuma <url> em public/sitemap.xml");
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
    ...entries,
    "</urlset>",
    "",
  ].join("\n");
}
