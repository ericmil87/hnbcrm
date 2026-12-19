import { useHref, useLocation } from "react-router";
import { SOURCE_UI_LOCALE, type UiLocale } from "@/i18n/locale";
import { splitLocalePath } from "@/lib/prerender/routes";

/**
 * Language of the public page from its URL prefix, and the page path without it. Under `/es/precos` the
 * router has `basename: "/es"` (appRoutes.tsx, `routingFor`): `useLocation` gives `/precos` and
 * `useHref("/")` gives `/es`. Same value at build time and on the client (no hydration mismatch).
 */
export function usePublicPage(): { locale: UiLocale; path: string } {
  const { pathname } = useLocation();
  const root = useHref("/");
  return { locale: splitLocalePath(root).locale ?? SOURCE_UI_LOCALE, path: pathname };
}
