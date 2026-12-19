// @vitest-environment node
// Runs the same render the build uses (renderPage + injectPrerender over the real index.html) and
// checks what a crawler without JS reads on each public page: title, description, canonical, og:*,
// JSON-LD and a single <h1> with content.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { pagesToPrerender, renderPage } from "./entry-server";
import { canonicalOf, h1Texts, htmlLangOf, injectPrerender, metaContent, titleOf } from "@/lib/prerender/html";
import { PRERENDER_PATHS, type PrerenderPath } from "@/lib/prerender/routes";

const template = readFileSync(resolve(__dirname, "../../index.html"), "utf8");
const SITE = "https://hnbcrm.com";

const EXPECTED: Record<PrerenderPath, { title: RegExp; h1: RegExp; ogImage: string; jsonLd: boolean }> = {
  "/": { title: /CRM com atendimento IA no WhatsApp/, h1: /Seu WhatsApp atende na hora/, ogImage: "/og-image.png", jsonLd: true },
  "/precos": { title: /^Preços do HNBCRM/, h1: /.+/, ogImage: "/og-neutral.png", jsonLd: true },
  "/funcionalidades": { title: /^Funcionalidades do HNBCRM/, h1: /Tudo o que o HNBCRM faz hoje/, ogImage: "/og-neutral.png", jsonLd: false },
  "/manifesto": { title: /.+/, h1: /.+/, ogImage: "/og-neutral.png", jsonLd: false },
  "/developers": { title: /HNBCRM/, h1: /.+/, ogImage: "/og-neutral.png", jsonLd: false },
  "/termos": { title: /Termos/i, h1: /Termos/i, ogImage: "/og-neutral.png", jsonLd: false },
  "/privacidade": { title: /Privacidade/i, h1: /Privacidade/i, ogImage: "/og-neutral.png", jsonLd: false },
};

const pages = new Map<PrerenderPath, string>();

beforeAll(async () => {
  for (const path of PRERENDER_PATHS) {
    const { head, body, lang } = await renderPage(path);
    expect(lang).toBe("pt-BR");
    pages.set(path, injectPrerender(template, { head, body }));
  }
}, 60_000);

describe.each(PRERENDER_PATHS.map((p) => [p]))("prerender %s", (path) => {
  const html = () => pages.get(path)!;
  const want = EXPECTED[path];

  it("has the page title, a description and exactly one <title>", () => {
    expect(titleOf(html())).toMatch(want.title);
    expect(html().match(/<title\b/g)).toHaveLength(1);
    expect((metaContent(html(), "name", "description") ?? "").length).toBeGreaterThan(40);
  });

  it("canonical and og:url point at the absolute URL of the page", () => {
    const url = path === "/" ? `${SITE}/` : `${SITE}${path}`;
    expect(canonicalOf(html())).toBe(url);
    expect(metaContent(html(), "property", "og:url")).toBe(url);
  });

  it("og:image is the marketing card only on the landing", () => {
    expect(metaContent(html(), "property", "og:image")).toBe(`${SITE}${want.ogImage}`);
    expect(metaContent(html(), "name", "twitter:image")).toBe(`${SITE}${want.ogImage}`);
    expect(metaContent(html(), "property", "og:title")).toBe(titleOf(html()));
    expect(metaContent(html(), "property", "og:locale")).toBe("pt_BR");
  });

  it("no neutral tag of the template survives next to the page tags (no duplicates)", () => {
    for (const [attr, key] of [["name", "description"], ["property", "og:image"], ["property", "og:title"], ["name", "twitter:title"]] as const) {
      const count = (html().match(new RegExp(`<meta\\b[^>]*${attr}="${key}"`, "g")) ?? []).length;
      expect(count, key).toBe(1);
    }
  });

  it("renders the content: one <h1> with text", () => {
    const h1 = h1Texts(html());
    expect(h1).toHaveLength(1);
    expect(h1[0]).toMatch(want.h1);
    expect(html()).not.toContain('<div id="root"></div>');
  });

  it("keeps the shell contract: theme-init before the CSS and the app entry, data-theme whatsapp", () => {
    const h = html();
    expect(h).toMatch(/<html[^>]*\sdata-theme="whatsapp"/);
    expect(h.indexOf('src="/theme-init.js"')).toBeLessThan(h.indexOf("/src/index.css"));
    expect(h.indexOf("<title")).toBeGreaterThan(h.indexOf('src="/theme-init.js"'));
  });

  it(want.jsonLd ? "ships JSON-LD" : "has no JSON-LD", () => {
    const blocks = [...html().matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)];
    if (!want.jsonLd) return expect(blocks).toHaveLength(0);
    expect(blocks.length).toBeGreaterThan(0);
    for (const b of blocks) expect(() => JSON.parse(b[1])).not.toThrow();
  });
});

describe("prerender never leaks into the neutral shell", () => {
  it("the template itself stays neutral (index.html is the SPA fallback source)", () => {
    expect(template).not.toMatch(/property="og:url"/);
    expect(template).toContain('<div id="root"></div>');
  });
});

describe("prerender under a language prefix", () => {
  const localized = new Map<string, { html: string; lang: string }>();

  beforeAll(async () => {
    for (const url of ["/es", "/en", "/es/precos", "/en/funcionalidades", "/es/manifesto"]) {
      const { head, body, lang } = await renderPage(url);
      localized.set(url, { html: injectPrerender(template, { head, body, lang }), lang });
    }
    // Back to Portuguese afterwards: the active language is global.
    const pt = await renderPage("/");
    localized.set("/", { html: injectPrerender(template, pt), lang: pt.lang });
  }, 60_000);

  it("this test build has only Portuguese enabled: the plugin renders exactly PRERENDER_PATHS", () => {
    expect(pagesToPrerender().map((p) => p.url)).toEqual([...PRERENDER_PATHS]);
  });

  it("<html lang> and text in the language of the prefix", () => {
    const es = localized.get("/es")!;
    const en = localized.get("/en")!;
    expect(es.lang).toBe("es");
    expect(htmlLangOf(es.html)).toBe("es");
    expect(htmlLangOf(en.html)).toBe("en");
    const ptH1 = h1Texts(pages.get("/")!)[0];
    expect(h1Texts(es.html)[0]).not.toBe(ptH1);
    expect(h1Texts(en.html)[0]).not.toBe(ptH1);
    expect(h1Texts(en.html)[0]).not.toBe(h1Texts(es.html)[0]);
  });

  it("rendering Portuguese again after another language gives the Portuguese page", () => {
    expect(localized.get("/")!.html).toBe(pages.get("/"));
  });

  it("canonical and og:url are the prefixed URL; og:locale follows the language", () => {
    expect(canonicalOf(localized.get("/es")!.html)).toBe(`${SITE}/es`);
    expect(canonicalOf(localized.get("/es/precos")!.html)).toBe(`${SITE}/es/precos`);
    expect(metaContent(localized.get("/en/funcionalidades")!.html, "property", "og:url")).toBe(`${SITE}/en/funcionalidades`);
    expect(metaContent(localized.get("/es/manifesto")!.html, "property", "og:locale")).toBe("es_ES");
    expect(metaContent(localized.get("/en")!.html, "property", "og:locale")).toBe("en_US");
  });

  it("internal links keep the prefix (router basename); the Portuguese page has none", () => {
    const es = localized.get("/es")!.html;
    expect(es).toContain('href="/es/funcionalidades"');
    expect(es).not.toMatch(/href="\/(precos|funcionalidades|manifesto|termos|privacidade)"/);
    expect(pages.get("/")).not.toMatch(/href="\/es/);
  });

  it("no raw ICU placeholder in the rendered text", () => {
    // Text only (scripts and code samples may legitimately hold `{4}`-like regex quantifiers).
    const rawIcu = (html: string) => (html.replace(/<(script|pre|code)\b[\s\S]*?<\/\1>/g, "").match(/.{0,60}\{\d+\}.{0,20}/) ?? [])[0];
    for (const [url, { html }] of localized) expect(rawIcu(html), url).toBeUndefined();
    for (const [url, html] of pages) expect(rawIcu(html), url).toBeUndefined();
  });
});
