// @vitest-environment node
// Routing contract of the prerender, simulated the way Vercel serves this project: the filesystem
// wins over rewrites (vercel.com/docs/project-configuration/vercel-json, "precedence is given to the
// filesystem prior to rewrites being applied"), then rewrites in order, first match wins.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { TAB_ROUTES } from "../routes";
import { SOURCE_UI_LOCALE, UI_LOCALES } from "../../../convex/lib/uiLocale";
import {
  PREFIXED_LOCALES,
  PRERENDER_PATHS,
  SPA_FALLBACK_FILE,
  SPA_FALLBACK_URL,
  hreflangAlternates,
  isPrerenderPath,
  isPrerenderedUrl,
  localizedPath,
  localizedSiteUrl,
  prerenderOutFile,
  prerenderPages,
  splitLocalePath,
} from "./routes";

const root = resolve(__dirname, "../../..");
const read = (rel: string) => readFileSync(resolve(root, rel), "utf8");
const vercel = JSON.parse(read("vercel.json")) as {
  rewrites: { source: string; destination: string }[];
  headers: { source: string; headers: { key: string; value: string }[] }[];
};

/** Every prerendered URL of a build with all languages enabled (vercel.json is static: it covers them all). */
const ALL_PAGES = prerenderPages(UI_LOCALES).map((p) => p.url);
const LOCALIZED_PAGES = ALL_PAGES.filter((url) => !isPrerenderPath(url));

/** Files of the deploy output that matter here (prerendered pages + shell + a static asset). */
const OUTPUT = new Set([...ALL_PAGES.map((p) => prerenderOutFile(p)), SPA_FALLBACK_FILE, "theme-init.js", "robots.txt"]);

function served(path: string): string | null {
  const direct = path === "/" ? "index.html" : path.slice(1);
  if (OUTPUT.has(direct)) return direct;
  if (OUTPUT.has(`${direct.replace(/\/$/, "")}/index.html`)) return `${direct.replace(/\/$/, "")}/index.html`;
  for (const rw of vercel.rewrites) {
    // path-to-regexp named groups (`:path(.*)`) -> plain groups.
    const m = new RegExp(`^${rw.source.replace(/:[a-z]+\(/gi, "(")}$`).exec(path);
    if (m) {
      const dest = rw.destination.replace(":path", m[1] ?? "");
      return dest.startsWith("/") ? dest.slice(1) : dest;
    }
  }
  return null;
}

describe("prerender routes", () => {
  it("out files: / is index.html, the others a folder index", () => {
    expect(prerenderOutFile("/")).toBe("index.html");
    expect(prerenderOutFile("/precos")).toBe("precos/index.html");
    expect(isPrerenderPath("/precos")).toBe(true);
    expect(isPrerenderPath("/entrar")).toBe(false);
    expect(SPA_FALLBACK_URL).toBe(`/${SPA_FALLBACK_FILE}`);
  });

  it("prerenders exactly the pages listed in the sitemap", () => {
    const locs = [...read("public/sitemap.xml").matchAll(/<loc>https:\/\/hnbcrm\.com([^<]*)<\/loc>/g)].map((m) => m[1] || "/");
    expect([...PRERENDER_PATHS].sort()).toEqual(locs.sort());
  });

  it("every prerendered path is a public route of the shared table (outside ConvexRoot)", () => {
    const routes = read("src/appRoutes.tsx");
    const convexAt = routes.indexOf(`import("./components/layout/ConvexRoot")`);
    expect(convexAt).toBeGreaterThan(-1);
    for (const path of PRERENDER_PATHS) {
      const at = routes.indexOf(`{ path: "${path}", ...publicPage(`);
      expect(at, path).toBeGreaterThan(-1);
      expect(at, `${path} must stay before (outside) the Convex layout`).toBeLessThan(convexAt);
    }
  });

  it("routes that use Convex are declared inside ConvexRoot's children (after its lazy import)", () => {
    const routes = read("src/appRoutes.tsx");
    const convexAt = routes.indexOf(`import("./components/layout/ConvexRoot")`);
    const notFoundAt = routes.indexOf(`import("./pages/NotFoundPage")`);
    expect(convexAt).toBeGreaterThan(-1);
    for (const path of ["/entrar", "/comecar", "/app", "/f/:formSlug"]) {
      const at = routes.indexOf(`path: "${path}"`);
      expect(at, path).toBeGreaterThan(convexAt);
      expect(at, `${path} must stay before the public 404`).toBeLessThan(notFoundAt);
    }
    // /comecar has its own error boundary, like the other Convex pages.
    expect(routes).toMatch(/path: "\/comecar"[^\n]*errorElement: <RouteErrorPage \/>/);
  });

  it("the entry never creates the Convex client nor imports the app shell eagerly", () => {
    // Both modules are in the entry chunk: main.tsx and the shared route table.
    for (const file of ["src/main.tsx", "src/appRoutes.tsx"]) {
      const src = read(file);
      expect(src, file).not.toMatch(/from ["']convex\/react["']/);
      expect(src, file).not.toMatch(/from ["']@convex-dev\/auth\/react["']/);
      expect(src, file).not.toContain("new ConvexReactClient");
      expect(src, file).not.toMatch(/import \{[^}]*AuthLayout[^}]*\} from/);
      // lib/routes pulls nav.ts (VOCAB + every nav icon) into the entry.
      expect(src, file).not.toMatch(/from ["']\.\/lib\/routes["']/);
    }
    expect(read("src/components/layout/ConvexRoot.tsx")).toContain("new ConvexReactClient");
    expect(read("src/appRoutes.tsx")).toContain(`<Navigate to="${TAB_ROUTES.dashboard}" replace />`);
  });

  it("main.tsx builds the browser router from the shared table, and so does the prerender", () => {
    expect(read("src/main.tsx")).toContain("createBrowserRouter(ROUTES)");
    expect(read("src/prerender/entry-server.tsx")).toContain("createStaticHandler(ROUTES)");
    // Prefixed pages: both sides take table and basename from the same function.
    expect(read("src/main.tsx")).toContain("createBrowserRouter(localized.routes, { basename: localized.basename })");
    expect(read("src/prerender/entry-server.tsx")).toContain("createStaticHandler(routes, { basename })");
    for (const file of ["src/main.tsx", "src/prerender/entry-server.tsx"]) expect(read(file), file).toContain("routingFor(");
  });
});

describe("vercel.json: prerendered files win, everything else gets the neutral shell", () => {
  it.each(PRERENDER_PATHS.map((p) => [p]))("%s serves its prerendered HTML", (path) => {
    expect(served(path)).toBe(prerenderOutFile(path));
  });

  it.each(LOCALIZED_PAGES.map((p) => [p]))("%s (language prefix) serves its prerendered HTML", (path) => {
    expect(served(path)).toBe(prerenderOutFile(path));
  });

  it.each([
    ["/es/entrar"],
    ["/en/developers/playground"],
    ["/es/precos/extra"],
    ["/esp"],
    ["/app/painel"],
    ["/app/entrada"],
    ["/f/abc123"],
    ["/entrar"],
    ["/comecar"],
    ["/developers/playground"],
    ["/precos/extra"],
    ["/pagina-que-nao-existe"],
  ])("%s falls back to the neutral SPA shell", (path) => {
    expect(served(path)).toBe(SPA_FALLBACK_FILE);
  });

  it("the shell's own URL is noindex, and that header never reaches the paths it is served under", () => {
    const robotsFor = (path: string) =>
      vercel.headers
        .filter((r) => new RegExp(`^${r.source}$`).test(path))
        .flatMap((r) => r.headers.filter((h) => h.key === "X-Robots-Tag").map((h) => h.value));
    expect(robotsFor(SPA_FALLBACK_URL)).toEqual(["noindex"]);
    for (const path of ALL_PAGES) expect(robotsFor(path), path).toEqual([]);
    // /comecar é noindex por decisão da revisão final v2 (conversa de onboarding, sem conteúdo para indexar).
    expect(robotsFor("/comecar")).toEqual(["noindex"]);
    // Under a prefix the login/signup links only leave the prefix (appRoutes.tsx): never indexed either.
    expect(robotsFor("/es/entrar")).toEqual(["noindex, nofollow"]);
    expect(robotsFor("/en/comecar")).toEqual(["noindex"]);
  });

  it("static files are served as they are (filesystem first)", () => {
    expect(served("/theme-init.js")).toBe("theme-init.js");
    expect(served("/robots.txt")).toBe("robots.txt");
  });

  // The PostHog reverse proxy (`/ingest/*`, src/lib/analytics/hosts.ts) is the only other kind of rewrite.
  const isProxy = (rw: { source: string }) => rw.source.startsWith("/ingest/");
  // llms.txt / llms-full.txt / openapi.json go to the production backend (contract in src/lib/agentDocsRewrites.test.ts).
  const isBackendDoc = (rw: { destination: string }) => /^https:\/\/[a-z0-9-]+\.convex\.site\//.test(rw.destination);

  it("explicit page rewrites come before the catch-all and point at existing outputs", () => {
    const last = vercel.rewrites[vercel.rewrites.length - 1];
    expect(last.destination).toBe(SPA_FALLBACK_URL);
    const pages = vercel.rewrites.slice(0, -1).filter((rw) => !isProxy(rw) && !isBackendDoc(rw));
    for (const rw of pages) {
      expect(isPrerenderedUrl(rw.source, UI_LOCALES), rw.source).toBe(true);
      expect(rw.destination).toBe(`/${prerenderOutFile(rw.source)}`);
    }
    expect(pages.map((rw) => rw.source).sort()).toEqual([...ALL_PAGES].sort());
  });

  it("analytics proxy: /ingest/* reaches PostHog (never the SPA shell); specific rules before the generic one", () => {
    expect(served("/ingest/static/array.js")).toMatch(/^https:\/\/[^/]+\/static\/array\.js$/);
    expect(served("/ingest/array/phc_x/config.js")).toMatch(/^https:\/\/[^/]+\/array\/phc_x\/config\.js$/);
    expect(served("/ingest/e/")).toMatch(/^https:\/\/[^/]+\/e\/$/);
    expect(served("/ingest/s/")).not.toBe(SPA_FALLBACK_FILE);
    const proxies = vercel.rewrites.filter(isProxy);
    expect(proxies).toHaveLength(3);
    expect(proxies[proxies.length - 1].source).toBe("/ingest/:path(.*)");
    expect(new RegExp(`^${vercel.rewrites[vercel.rewrites.length - 1].source}$`).test("/ingest/e/")).toBe(false);
  });
});

describe("language prefix (/es, /en)", () => {
  it("every UI language except Portuguese has a prefix", () => {
    expect([...PREFIXED_LOCALES]).toEqual(UI_LOCALES.filter((l) => l !== SOURCE_UI_LOCALE));
  });

  it("splitLocalePath separates the prefix from the page", () => {
    expect(splitLocalePath("/es/precos")).toEqual({ locale: "es", path: "/precos" });
    expect(splitLocalePath("/en")).toEqual({ locale: "en", path: "/" });
    expect(splitLocalePath("/es/")).toEqual({ locale: "es", path: "/" });
    expect(splitLocalePath("/precos")).toEqual({ path: "/precos" });
    expect(splitLocalePath("/")).toEqual({ path: "/" });
    expect(splitLocalePath("/esp")).toEqual({ path: "/esp" });
    expect(splitLocalePath("/pt-BR/precos")).toEqual({ path: "/pt-BR/precos" });
  });

  it("localizedPath prefixes only the pages that have a version per language", () => {
    expect(localizedPath("/precos", "es")).toBe("/es/precos");
    expect(localizedPath("/", "en")).toBe("/en");
    expect(localizedPath("/#como-funciona", "es")).toBe("/es#como-funciona");
    expect(localizedPath("/precos#perguntas", "en")).toBe("/en/precos#perguntas");
    expect(localizedPath("/funcionalidades?x=1#o-que-vem", "es")).toBe("/es/funcionalidades?x=1#o-que-vem");
    // No version per language: unchanged.
    for (const href of ["/entrar", "/comecar?plano=pro", "/app", "/developers/playground", "/f/abc", "https://x.dev/precos", "//x.dev/precos", "#ancora", "/precos/extra"]) {
      expect(localizedPath(href, "es"), href).toBe(href);
    }
  });

  it("localizedPath switches between languages and back to Portuguese", () => {
    expect(localizedPath("/es/precos", "en")).toBe("/en/precos");
    expect(localizedPath("/es/precos", "pt-BR")).toBe("/precos");
    expect(localizedPath("/en", "pt-BR")).toBe("/");
    expect(localizedPath("/en#x", "es")).toBe("/es#x");
    expect(localizedPath("/precos", "pt-BR")).toBe("/precos");
  });

  it("localizedSiteUrl moves this site's Portuguese canonical under the prefix", () => {
    const site = "https://hnbcrm.com";
    expect(localizedSiteUrl(`${site}/precos`, site, "es")).toBe(`${site}/es/precos`);
    expect(localizedSiteUrl(`${site}/precos`, site, "pt-BR")).toBe(`${site}/precos`);
    expect(localizedSiteUrl(`${site}/`, site, "en")).toBe(`${site}/en`);
    expect(localizedSiteUrl("https://outro.dev/precos", site, "es")).toBe("https://outro.dev/precos");
  });

  it("prerenderPages: only Portuguese without languages, every enabled language with them", () => {
    expect(prerenderPages(["pt-BR"])).toEqual(PRERENDER_PATHS.map((url) => ({ url, locale: "pt-BR" })));
    const pages = prerenderPages(["pt-BR", "es"]);
    expect(pages).toHaveLength(PRERENDER_PATHS.length * 2);
    expect(pages.filter((p) => p.locale === "es").map((p) => p.url)).toEqual([
      "/es", "/es/precos", "/es/funcionalidades", "/es/manifesto", "/es/developers", "/es/termos", "/es/privacidade",
    ]);
    expect(prerenderPages(UI_LOCALES)).toHaveLength(PRERENDER_PATHS.length * 3);
  });

  it("out files of the prefixed pages", () => {
    expect(prerenderOutFile("/es")).toBe("es/index.html");
    expect(prerenderOutFile("/en/precos")).toBe("en/precos/index.html");
  });

  it("isPrerenderedUrl: prefixed pages only when the language is enabled", () => {
    expect(isPrerenderedUrl("/precos", ["pt-BR"])).toBe(true);
    expect(isPrerenderedUrl("/es/precos", ["pt-BR"])).toBe(false);
    expect(isPrerenderedUrl("/es/precos", ["pt-BR", "es"])).toBe(true);
    expect(isPrerenderedUrl("/en", ["pt-BR", "es"])).toBe(false);
    expect(isPrerenderedUrl("/es/entrar", UI_LOCALES)).toBe(false);
    expect(isPrerenderedUrl("/entrar", UI_LOCALES)).toBe(false);
  });

  it("hreflangAlternates: every enabled language plus x-default (Portuguese), none with a single language", () => {
    const site = "https://hnbcrm.com";
    expect(hreflangAlternates("/precos", ["pt-BR"], site)).toEqual([]);
    expect(hreflangAlternates("/entrar", UI_LOCALES, site)).toEqual([]);
    const want = [
      { hreflang: "pt-BR", href: `${site}/precos` },
      { hreflang: "es", href: `${site}/es/precos` },
      { hreflang: "en", href: `${site}/en/precos` },
      { hreflang: "x-default", href: `${site}/precos` },
    ];
    expect(hreflangAlternates("/precos", UI_LOCALES, site)).toEqual(want);
    expect(hreflangAlternates("/es/precos", UI_LOCALES, site)).toEqual(want);
    expect(hreflangAlternates("/", ["pt-BR", "en"], site)).toEqual([
      { hreflang: "pt-BR", href: `${site}/` },
      { hreflang: "en", href: `${site}/en` },
      { hreflang: "x-default", href: `${site}/` },
    ]);
  });
});
