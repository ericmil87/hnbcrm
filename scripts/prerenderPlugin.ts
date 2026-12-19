// Build-time prerender of the public pages (option A2 of the SEO audit: no router migration).
// Runs inside `vite build` (so CI's `npx vite build` and Vercel's build both include it), without
// Chromium: a nested Vite SSR build of src/prerender/entry-server.tsx renders each page with React's
// static renderer over the app's own route table, and the HTML is written next to the client build.
//
//   generateBundle: copies the built (neutral) index.html to spa-fallback.html BEFORE the PWA plugin
//                   builds its precache list (the service worker answers /app/ with it).
//   closeBundle:    (sequential, last) SSR build + render; writes dist/index.html (landing),
//                   dist/precos/index.html, ... plus their .br/.gz siblings. With es/en enabled
//                   (VITE_I18N_LOCALES) also dist/es/index.html, dist/es/precos/index.html, ... with
//                   `<html lang>` of the language, and dist/sitemap.xml with every language version.
//                   With the variable empty the output is the Portuguese pages only, as before.
//
// No modulepreload hints for the page chunks on purpose: they do not change the first paint (the
// content is in the HTML) and Lighthouse's simulated throttling counts them against LCP
// (docs/architecture/frontend.md, "Prerender"). Vite's runtime preload fetches a page's deps in parallel.
//
// A render error fails the build: shipping a public page without content would regress SEO silently.
import { build, type Plugin, type ResolvedConfig } from "vite";
import { lingui } from "@lingui/vite-plugin";
import { reactWithLingui } from "./linguiVite";
import { brotliCompressSync, gzipSync, constants as zlib } from "node:zlib";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { injectPrerender } from "../src/lib/prerender/html";
import { SPA_FALLBACK_FILE, prerenderOutFile, type PrerenderPage } from "../src/lib/prerender/routes";
import { localizedSitemap } from "../src/lib/prerender/sitemap";

interface ServerEntry {
  pagesToPrerender(): PrerenderPage[];
  renderPage(path: string): Promise<{ head: string; body: string; lang: string }>;
}

function writeCompressed(file: string, html: string) {
  mkdirSync(dirname(file), { recursive: true });
  const buf = Buffer.from(html, "utf8");
  writeFileSync(file, buf);
  writeFileSync(`${file}.gz`, gzipSync(buf, { level: 9 }));
  writeFileSync(`${file}.br`, brotliCompressSync(buf, { params: { [zlib.BROTLI_PARAM_QUALITY]: 11 } }));
}

export function prerenderPublicPages(): Plugin {
  let config: ResolvedConfig;

  return {
    name: "hnbcrm:prerender-public-pages",
    apply: "build",
    enforce: "post",
    configResolved(resolved) {
      config = resolved;
    },
    generateBundle(_options, bundle) {
      if (config.build.ssr) return;
      const index = bundle["index.html"];
      if (!index || index.type !== "asset") throw new Error("prerender: index.html não está no bundle");
      this.emitFile({ type: "asset", fileName: SPA_FALLBACK_FILE, source: index.source });
    },
    closeBundle: {
      sequential: true,
      order: "post",
      async handler() {
        if (config.build.ssr) return;
        const outDir = resolve(config.root, config.build.outDir);
        // The service worker answers /app/ navigations with the neutral shell (SHELL_URL); without it in the
        // precache, createHandlerBoundToURL throws and the installed PWA breaks. vite-plugin-pwa writes sw.js
        // in an earlier closeBundle. The kill-switch build publishes a self-destroying SW without precache.
        if (process.env.PWA_KILL_SWITCH !== "1") {
          const sw = join(outDir, "sw.js");
          if (!existsSync(sw) || !readFileSync(sw, "utf8").includes(SPA_FALLBACK_FILE)) {
            throw new Error(`prerender: ${SPA_FALLBACK_FILE} não está no precache de dist/sw.js`);
          }
        }
        const ssrDir = resolve(config.root, "node_modules/.cache/hnbcrm-prerender");
        rmSync(ssrDir, { recursive: true, force: true });
        await build({
          configFile: false,
          root: config.root,
          mode: config.mode,
          envDir: config.envDir,
          logLevel: "warn",
          define: config.define,
          resolve: { alias: { "@": resolve(config.root, "src") } },
          plugins: [reactWithLingui(), lingui()],
          // CommonJS without named ESM exports: bundled instead of imported by Node at render time.
          ssr: { noExternal: ["react-helmet-async"] },
          build: {
            ssr: "src/prerender/entry-server.tsx",
            outDir: ssrDir,
            emptyOutDir: true,
            minify: false,
            copyPublicDir: false,
            rollupOptions: { output: { entryFileNames: "entry-server.mjs" } },
          },
        });
        const entry = (await import(pathToFileURL(join(ssrDir, "entry-server.mjs")).href)) as ServerEntry;

        const template = readFileSync(join(outDir, SPA_FALLBACK_FILE), "utf8");
        const written: string[] = [];
        const pages = entry.pagesToPrerender();
        for (const { url, locale } of pages) {
          const { head, body, lang } = await entry.renderPage(url);
          // Portuguese keeps the template's <html lang> untouched (byte-identical to the build without languages).
          const html = injectPrerender(template, { head, body, ...(locale === "pt-BR" ? {} : { lang }) });
          const file = join(outDir, prerenderOutFile(url));
          writeCompressed(file, html);
          written.push(`${prerenderOutFile(url)} (${(html.length / 1024).toFixed(1)} KB)`);
        }
        const locales = [...new Set(pages.map((p) => p.locale))];
        const sitemap = localizedSitemap(readFileSync(resolve(config.root, "public/sitemap.xml"), "utf8"), locales);
        if (sitemap) {
          writeFileSync(join(outDir, "sitemap.xml"), sitemap);
          written.push("sitemap.xml (com idiomas)");
        }
        rmSync(ssrDir, { recursive: true, force: true });
        config.logger.info(`\nprerender: ${written.join(", ")}; fallback neutro em ${SPA_FALLBACK_FILE}`);
      },
    },
  };
}
