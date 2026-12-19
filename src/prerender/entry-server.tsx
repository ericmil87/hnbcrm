/**
 * Build-time render of the public pages (scripts/prerenderPlugin.ts builds this file with Vite SSR
 * and calls `renderPage` for each page of `pagesToPrerender()`: PRERENDER_PATHS in Portuguese plus the
 * same paths under /es and /en when those languages are enabled). No Convex, no browser globals at render.
 *
 * Language: a prefixed page activates its catalog before rendering (the same `activateLocale` the
 * client awaits in main.tsx before hydrating) and renders through `routingFor(locale)`, the table and
 * basename the client router uses for that URL, so links keep the prefix on both sides.
 *
 * main.tsx hydrates this markup, so the DOM must be what the client's first render produces. That is
 * why the build renders the SAME route table (src/appRoutes.tsx) through react-router's static data
 * router: createStaticHandler(ROUTES) resolves the page's `lazy` exactly like createBrowserRouter
 * does, and StaticRouterProvider (hydrate={false}) builds the same tree as RouterProvider (same error
 * boundaries, same nesting), so `useId` values match (e.g. the BrandLogo SVG mask). The Toaster is
 * not here: it has its own root on the client. See docs/architecture/frontend.md, "Prerender".
 */
import { prerenderToNodeStream } from "react-dom/static";
import { createStaticHandler, createStaticRouter, StaticRouterProvider } from "react-router";
import { HelmetProvider, type HelmetServerState } from "react-helmet-async";
import { ROUTES, routingFor } from "@/appRoutes";
import { ENABLED_LOCALES, activateLocale } from "@/i18n";
import { LOCALE_HTML_LANG, SOURCE_UI_LOCALE } from "@/i18n/locale";
import { prerenderPages, splitLocalePath, type PrerenderPage } from "@/lib/prerender/routes";

const SITE_URL = import.meta.env.VITE_SITE_URL || "https://hnbcrm.com";

export interface RenderedPage {
  head: string;
  body: string;
  /** `<html lang>` of the page. */
  lang: string;
}

/** Pages of this build (languages from `VITE_I18N_LOCALES`, read by the same Vite env as the client). */
export function pagesToPrerender(): PrerenderPage[] {
  return prerenderPages(ENABLED_LOCALES);
}

async function streamToString(stream: AsyncIterable<string | Buffer>): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Renders one public page (`/precos`, `/es/precos`); waits for every Suspense boundary (e.g. the lazy
 * community QR). Pages render one at a time: the active language is global (Lingui's `i18n`).
 */
export async function renderPage(path: string): Promise<RenderedPage> {
  const urlLocale = splitLocalePath(path).locale;
  const locale = urlLocale ?? SOURCE_UI_LOCALE;
  await activateLocale(locale);
  const { routes, basename } = routingFor(urlLocale);
  const handler = basename ? createStaticHandler(routes, { basename }) : createStaticHandler(ROUTES);
  const context = await handler.query(new Request(new URL(path, SITE_URL)));
  if (context instanceof Response) throw new Error(`prerender ${path}: redirect/response ${context.status}`);
  if (context.errors) throw new Error(`prerender ${path}: ${JSON.stringify(context.errors)}`);
  const router = createStaticRouter(handler.dataRoutes, context);

  const helmetContext: { helmet?: HelmetServerState } = {};
  const errors: unknown[] = [];
  const { prelude } = await prerenderToNodeStream(
    <HelmetProvider context={helmetContext}>
      <StaticRouterProvider router={router} context={context} hydrate={false} />
    </HelmetProvider>,
    { onError: (error) => void errors.push(error) },
  );
  const body = await streamToString(prelude);
  if (errors.length > 0) throw new Error(`prerender ${path}: ${String(errors[0])}`);
  const helmet = helmetContext.helmet;
  if (!helmet) throw new Error(`prerender ${path}: Helmet não coletou o head`);
  const head = [helmet.title, helmet.meta, helmet.link, helmet.script]
    .map((part) => part.toString())
    .filter(Boolean)
    .join("\n    ");
  return { head, body, lang: LOCALE_HTML_LANG[locale] };
}
