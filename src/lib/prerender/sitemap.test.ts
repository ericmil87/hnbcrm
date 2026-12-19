// @vitest-environment node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { PRERENDER_PATHS } from "./routes";
import { localizedSitemap } from "./sitemap";

const PUBLIC = readFileSync(resolve(__dirname, "../../../public/sitemap.xml"), "utf8");

describe("localizedSitemap", () => {
  it("only Portuguese: null (public/sitemap.xml ships unchanged)", () => {
    expect(localizedSitemap(PUBLIC, ["pt-BR"])).toBeNull();
  });

  it("with languages: every version of every page, lastmod kept, alternates on each entry", () => {
    const xml = localizedSitemap(PUBLIC, ["pt-BR", "es", "en"])!;
    const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    expect(locs).toHaveLength(PRERENDER_PATHS.length * 3);
    expect(locs).toContain("https://hnbcrm.com/");
    expect(locs).toContain("https://hnbcrm.com/es");
    expect(locs).toContain("https://hnbcrm.com/en/precos");
    expect(xml).toContain('xmlns:xhtml="http://www.w3.org/1999/xhtml"');
    const esPrecos = xml.split("<url>").find((u) => u.includes("<loc>https://hnbcrm.com/es/precos</loc>"))!;
    expect(esPrecos).toContain("<lastmod>2026-11-11</lastmod>");
    expect(esPrecos).toContain('<xhtml:link rel="alternate" hreflang="pt-BR" href="https://hnbcrm.com/precos"/>');
    expect(esPrecos).toContain('<xhtml:link rel="alternate" hreflang="en" href="https://hnbcrm.com/en/precos"/>');
    expect(esPrecos).toContain('<xhtml:link rel="alternate" hreflang="x-default" href="https://hnbcrm.com/precos"/>');
  });

  it("a single extra language lists only it", () => {
    const xml = localizedSitemap(PUBLIC, ["pt-BR", "en"])!;
    expect(xml).not.toContain("/es");
    expect([...xml.matchAll(/<loc>/g)]).toHaveLength(PRERENDER_PATHS.length * 2);
  });

  it("fails on a sitemap without entries", () => {
    expect(() => localizedSitemap("<urlset></urlset>", ["pt-BR", "es"])).toThrow();
  });
});
