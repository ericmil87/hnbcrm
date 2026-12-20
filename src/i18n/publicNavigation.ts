import { SOURCE_UI_LOCALE, localeFixedByPath, type UiLocale } from "./locale";
import { isPrerenderPath, localizedPath } from "@/lib/prerender/routes";

/**
 * In-app navigation (no page load) into a page whose language is decided by its URL (locale.ts,
 * `localeFixedByPath`) while another language is on screen: someone using the app in Spanish clicks the
 * logo and lands on `/`. Rendering it in place would show a Spanish page at the Portuguese URL (the
 * language switcher then marks "Português") with module-level copy possibly frozen in either language.
 * Returns the URL to open with a full load instead: the same public page in the language in use
 * (`/` -> `/es`), or the same URL for pages that exist in one language only (the public form).
 * `undefined` when the navigation may proceed in place.
 */
export function publicNavigationReload({
  pathname,
  search = "",
  hash = "",
  active,
  enabled,
}: {
  pathname: string;
  search?: string;
  hash?: string;
  active: UiLocale;
  enabled: readonly UiLocale[];
}): string | undefined {
  const fixed = localeFixedByPath(pathname);
  if (fixed === undefined || fixed === active) return undefined;
  const sameContent = fixed === SOURCE_UI_LOCALE && isPrerenderPath(pathname) && enabled.includes(active);
  return `${sameContent ? localizedPath(pathname, active) : pathname}${search}${hash}`;
}

interface RouterLike {
  state: {
    location: { pathname: string; search: string; hash: string };
    navigation: { location?: { pathname: string; search: string; hash: string } };
  };
  subscribe(fn: (state: RouterLike["state"]) => void): () => void;
}

/**
 * Watches the plain (unprefixed) router. The first location is the page load itself, already booted in
 * the language its path asks for (`bootLocale`), so only later navigations are checked, as early as the
 * router announces them (`navigation.location`, before the new page renders).
 */
export function installPublicNavigationGuard(
  router: RouterLike,
  env: { active: () => UiLocale; enabled: readonly UiLocale[]; assign: (url: string) => void },
): () => void {
  let leaving = false;
  return router.subscribe((state) => {
    if (leaving) return;
    const next = state.navigation.location ?? state.location;
    const url = publicNavigationReload({ ...next, active: env.active(), enabled: env.enabled });
    if (url === undefined) return;
    leaving = true;
    env.assign(url);
  });
}
