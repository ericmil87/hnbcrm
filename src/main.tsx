import { createRoot, hydrateRoot } from "react-dom/client";
import { createBrowserRouter, RouterProvider } from "react-router";
import { HelmetProvider } from 'react-helmet-async';
import "./index.css";
import { ROUTES, routingFor } from "./appRoutes";
import { ThemedToaster } from "./components/ui/ThemedToaster";
import { installPreloadErrorHandler } from "./lib/pwa/preloadError";
import { isPrerenderedUrl, splitLocalePath } from "./lib/prerender/routes";
import { installPublicScroll } from "./lib/publicScroll";
import { bootAnalytics } from "./lib/analytics/boot";
import { ENABLED_LOCALES, activeLocale, bootLocale } from "./i18n";
import { installPublicNavigationGuard } from "./i18n/publicNavigation";

// Entry = router + public shells only (routes in appRoutes.tsx). Convex and the app shell load on demand.
installPreloadErrorHandler();

// Interface language (src/i18n): Portuguese needs nothing and returns undefined, so the common case
// mounts synchronously exactly as before; another language waits for its catalog before any render.
const localeReady = bootLocale(window.location.pathname);

// A public page under a language prefix (/es, /en/precos) gets a router with that basename, so its links
// keep the prefix (appRoutes.tsx, `routingFor`). Only for a language enabled in this build: otherwise
// the plain table answers (/es/... is then just an unknown path).
const urlLocale = splitLocalePath(window.location.pathname).locale;
const localized = urlLocale && ENABLED_LOCALES.includes(urlLocale) ? routingFor(urlLocale) : undefined;
const router = localized
  ? createBrowserRouter(localized.routes, { basename: localized.basename })
  : createBrowserRouter(ROUTES);
// From the app (or /entrar) in Spanish or English into a public page: full load of that page in the same
// language instead of rendering it in place at the Portuguese URL (src/i18n/publicNavigation.ts).
if (!localized && ENABLED_LOCALES.length > 1) {
  installPublicNavigationGuard(router, {
    active: activeLocale,
    enabled: ENABLED_LOCALES,
    assign: (url) => window.location.assign(url),
  });
}
// Páginas públicas abrem no topo (ou na âncora); /app tem o ScrollRestoration do AuthLayout.
installPublicScroll(router);
// Analytics (PostHog): no-op without VITE_POSTHOG_KEY; the façade, posthog-js and the consent banner
// load as lazy chunks (src/lib/analytics/boot.ts).
bootAnalytics(router);

const container = document.getElementById("root")!;
const app = (
  <HelmetProvider>
    <RouterProvider router={router} />
  </HelmetProvider>
);

function mount() {
  // Toasts live in their own root: sonner always renders a <section>, which the build-time render of
  // the prerendered pages does not have (it would break hydration). sonner's store is global, so
  // toast() works from any tree.
  const toasterContainer = document.createElement("div");
  document.body.appendChild(toasterContainer);
  createRoot(toasterContainer).render(<ThemedToaster />);

  // Hydrate only a page that really is prerendered at this path; anything else in #root (stale cache,
  // an extension, a proxy) is cleared and the app renders from scratch.
  if (container.firstElementChild && isPrerenderedUrl(window.location.pathname, ENABLED_LOCALES)) {
    // Prerendered public page (scripts/prerenderPlugin.ts): hydrate the static HTML, keeping its DOM
    // nodes (replacing them with createRoot made the hero <h1> a new, later LCP candidate: 1.7 s ->
    // 5.0 s on throttled 4G). Hydration starts once the route module is loaded, so the first client
    // render is the same page; until then the static HTML stays on screen. Values that differ per
    // visitor (media queries, reduced motion) use a `false` server snapshot and update right after;
    // an unexpected mismatch still recovers (React re-renders the root on the client).
    const start = () => hydrateRoot(container, app);
    if (router.state.initialized) {
      start();
    } else {
      const unsubscribe = router.subscribe((state) => {
        if (!state.initialized) return;
        unsubscribe();
        start();
      });
    }
  } else {
    // SPA fallback (empty #root): render now, so the route's hydrateFallbackElement shows the spinner.
    container.replaceChildren();
    createRoot(container).render(app);
  }
}

if (localeReady) void localeReady.then(mount);
else mount();
