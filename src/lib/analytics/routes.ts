/**
 * Route policy of the analytics (pure; no posthog import). Paths are `location.pathname` values.
 * Every list here is an ALLOWLIST: an unknown route gets the most private treatment.
 */

/** Session replay may run ONLY on these exact paths (with consent). Never /app, /comecar, /f, /notificacoes. */
export const REPLAY_ROUTE_ALLOWLIST: readonly string[] = [
  "/",
  "/precos",
  "/funcionalidades",
  "/manifesto",
  "/developers",
  "/termos",
  "/privacidade",
  "/entrar",
];

/** Paths where replay also masks ALL text (not only inputs). */
export const REPLAY_MASK_ALL_TEXT_ROUTES: readonly string[] = ["/entrar"];

/** Public marketing pages: the only ones where autocapture is allowed. */
export const AUTOCAPTURE_ROUTE_ALLOWLIST: readonly string[] = [
  "/",
  "/precos",
  "/funcionalidades",
  "/manifesto",
  "/developers",
  "/developers/playground",
  "/termos",
  "/privacidade",
];

/**
 * Routes where NOTHING is captured (no pageview, no event, posthog-js is not even loaded when the visit
 * starts there): public forms of our customers (`/f/*`, filled by THEIR customers, often in an iframe on
 * a third-party site), the tokenized unsubscribe page and the platform admin panel (`/admin`, data of
 * every organization).
 */
export const SILENT_ROUTE_PREFIXES: readonly string[] = ["/f/", "/notificacoes/", "/admin/"];

/** Routes where the consent banner never shows (the app; the onboarding chat, whose composer sits at the bottom). */
const NO_BANNER_PREFIXES: readonly string[] = ["/app", "/comecar", ...SILENT_ROUTE_PREFIXES];

/**
 * Canonical form every predicate compares against: query/hash cut, percent-decoded (when valid),
 * lower-cased, repeated slashes collapsed and one trailing slash stripped
 * ("/APP/%65ntrada/" -> "/app/entrada"); "/" stays.
 * React Router matches case-insensitively and decodes, so "/Admin" or "/%61pp" render the same
 * screens as "/admin" and "/app": the policy must see them the same way.
 */
export function normalizePath(pathname: string): string {
  let p = (pathname || "/").split(/[?#]/)[0] || "/";
  try {
    p = decodeURIComponent(p);
  } catch {
    // malformed escape: compare the raw text
  }
  p = `/${p.toLowerCase()}`.replace(/\/{2,}/g, "/"); // leading slash, no empty segments ("//f/x")
  return p.length > 1 && p.endsWith("/") ? p.slice(0, -1) : p;
}

function underPrefix(path: string, prefix: string): boolean {
  const base = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
  return path === base || path.startsWith(`${base}/`);
}

export function isReplayAllowed(pathname: string): boolean {
  return REPLAY_ROUTE_ALLOWLIST.includes(normalizePath(pathname));
}

export function replayMasksAllText(pathname: string): boolean {
  return REPLAY_MASK_ALL_TEXT_ROUTES.includes(normalizePath(pathname));
}

export function isAutocaptureAllowed(pathname: string): boolean {
  return AUTOCAPTURE_ROUTE_ALLOWLIST.includes(normalizePath(pathname));
}

export function isSilentRoute(pathname: string): boolean {
  const p = normalizePath(pathname);
  return SILENT_ROUTE_PREFIXES.some((prefix) => underPrefix(p, prefix));
}

export function isAppRoute(pathname: string): boolean {
  return underPrefix(normalizePath(pathname), "/app");
}

export function isConsentBannerRoute(pathname: string): boolean {
  const p = normalizePath(pathname);
  return !NO_BANNER_PREFIXES.some((prefix) => underPrefix(p, prefix));
}

const TAB_SEGMENT = /^[a-z][a-z-]{1,39}$/;

/** First tab segment under /app ("/app/entrada/x" -> "entrada"); `null` outside /app or for an id-like segment. */
export function appTabOf(pathname: string): string | null {
  const p = normalizePath(pathname);
  if (!isAppRoute(p)) return null;
  const seg = p.split("/")[2] ?? "";
  if (seg === "") return "painel";
  return TAB_SEGMENT.test(seg) ? seg : null;
}

/** Regexes over the full href for posthog's `autocapture.url_allowlist` (matched at event time). */
export function autocaptureUrlAllowlist(): RegExp[] {
  return AUTOCAPTURE_ROUTE_ALLOWLIST.map((path) => {
    const escaped = path === "/" ? "" : path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`^https?://[^/]+${escaped}/?(?:[?#].*)?$`);
  });
}
