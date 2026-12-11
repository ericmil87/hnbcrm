import { appTabOf, isAppRoute, isAutocaptureAllowed, isSilentRoute, normalizePath } from "./routes";

/**
 * URL/property sanitizer applied to EVERY analytics event (posthog `before_send`). Pure.
 * Goal: no id, e-mail, phone, token or free text from the path, query or hash ever leaves the browser.
 */

/**
 * Query params that may survive (campaign attribution only). Everything else, and every hash, is dropped.
 * Ad click ids (gclid, fbclid, msclkid, gbraid, wbraid, ttclid, li_fat_id) are NOT here: they are
 * per-click identifiers (long tokens `looksSensitive` would drop anyway) and posthog masks them too
 * (`mask_personal_data_properties`).
 */
export const ALLOWED_QUERY_PARAMS: readonly string[] = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_content",
  "utm_term",
  "utm_id",
  "ref",
];

/** Public paths sent as they are (anything else goes through the segment rules). */
const KNOWN_PUBLIC_PATHS: ReadonlySet<string> = new Set([
  "/",
  "/precos",
  "/funcionalidades",
  "/manifesto",
  "/developers",
  "/developers/playground",
  "/termos",
  "/privacidade",
  "/entrar",
  "/comecar",
  "/notificacoes/desativar",
]);

const MAX_PARAM_VALUE = 100;

/** A value that carries personal data or an identifier: e-mail, phone-like digit run, long token. */
export function looksSensitive(value: string): boolean {
  let v = value;
  try {
    v = decodeURIComponent(value);
  } catch {
    // keep raw
  }
  if (v.includes("@")) return true;
  if ((v.match(/\d/g) ?? []).length >= 7) return true; // phones, CPF/CNPJ, long numeric ids
  if (/[A-Za-z0-9_-]{24,}/.test(v)) return true; // tokens, Convex ids
  return false;
}

/** A path segment that must become `:id`. Placeholders (`:id`, `:slug`) pass. */
export function isIdLikeSegment(seg: string): boolean {
  if (seg.startsWith(":")) return false;
  let s = seg;
  try {
    s = decodeURIComponent(seg);
  } catch {
    return true;
  }
  if (s.length > 40) return true;
  if (s.includes("@") || s.includes("+") || s.includes("%") || s.includes(" ")) return true;
  if (/\d/.test(s) && /^[a-z0-9]{12,}$/i.test(s)) return true; // Convex ids, hashes
  if (/^[0-9a-f-]{16,}$/i.test(s)) return true; // uuid / hex
  if ((s.match(/\d/g) ?? []).length >= 4) return true; // numbers, phones, dates
  return !/^[a-z0-9][a-z0-9-]*$/i.test(s); // anything outside a plain slug
}

/** Path template: known public paths as is; `/f/:slug`; `/app/<tab>`; id-like segments -> `:id`. */
export function sanitizePath(pathname: string): string {
  const p = normalizePath(pathname);
  if (KNOWN_PUBLIC_PATHS.has(p)) return p;
  if (p === "/f" || p.startsWith("/f/")) return "/f/:slug";
  if (isAppRoute(p)) {
    const tab = appTabOf(p);
    return tab ? `/app/${tab}` : "/app/:id";
  }
  if (p.startsWith("/notificacoes/")) return "/notificacoes/:id";
  const segs = p.split("/").filter(Boolean).slice(0, 4);
  if (segs.length === 0) return "/";
  return "/" + segs.map((s) => (isIdLikeSegment(s) ? ":id" : s.toLowerCase())).join("/");
}

function sanitizeSearch(search: URLSearchParams, keep: boolean): string {
  if (!keep) return "";
  const out = new URLSearchParams();
  for (const key of ALLOWED_QUERY_PARAMS) {
    const v = search.get(key);
    if (v && v.length <= MAX_PARAM_VALUE && !looksSensitive(v)) out.set(key, v);
  }
  const s = out.toString();
  return s ? `?${s}` : "";
}

/**
 * Sanitizes a URL (absolute or path). Same origin (or relative): path template + allowlisted campaign
 * params (none under /app or silent routes), no hash. Other origins (external referrer): origin only.
 * Unparseable input -> `null`.
 */
export function sanitizeUrl(raw: unknown, ownOrigin: string): string | null {
  if (typeof raw !== "string" || raw === "") return null;
  if (raw === "$direct") return raw; // posthog's marker for "no referrer"
  let url: URL;
  try {
    url = new URL(raw, ownOrigin);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.origin !== ownOrigin) return `${url.origin}/`;
  const path = sanitizePath(url.pathname);
  const keepQuery = !isAppRoute(url.pathname) && !isSilentRoute(url.pathname);
  return `${ownOrigin}${path}${sanitizeSearch(url.searchParams, keepQuery)}`;
}

/** Shape of posthog's `CapturedNetworkRequest` that the mapper reads (`name` = the URL). */
export interface ReplayRequestLike {
  name?: string;
  url?: string;
}

/**
 * `session_recording.maskCapturedNetworkRequestFn`. In posthog-js the recorder runs EVERY replay URL
 * through it (rrweb Meta `href`, `$url_changed`, `$pageview` href, network entries when network
 * capture is on), reading back `name`. The URL becomes the same template `sanitizeUrl` gives events;
 * anything unparseable collapses to the bare origin. Pure.
 */
export function maskReplayRequestUrl<T extends ReplayRequestLike>(request: T, ownOrigin: string): T & { name: string } {
  const raw = request.name ?? request.url;
  const masked = sanitizeUrl(raw, ownOrigin);
  const name = masked && masked !== "$direct" ? masked : `${ownOrigin}/`;
  return request.url === undefined ? { ...request, name } : { ...request, name, url: name };
}

/** Property keys that carry a URL or path (top level, `$set`, `$set_once`). */
const URL_KEY = /(url|href|referrer|pathname)$/i;
/** Campaign keys posthog copies from the URL into properties (also `$initial_*`); kept when short and harmless. */
const CAMPAIGN_KEY = /(^|_)utm_[a-z]+$|^ref$/i;
/**
 * Ad click-id keys posthog copies into properties (also `$initial_*`): always dropped (null). posthog
 * already writes "<masked>" for them with `mask_personal_data_properties`; this is the second layer.
 */
const CLICK_ID_KEY = /(^|_)(gclid|gclsrc|dclid|gbraid|wbraid|fbclid|msclkid|twclid|ttclid|li_fat_id|igshid|rdt_cid|epik|qclid|sccid|irclid)$/i;
/** Never sent: the page title (inside the app it may carry a lead or contact name). */
const DROPPED_KEYS: ReadonlySet<string> = new Set(["title", "$title", "$initial_title"]);
const AUTOCAPTURE_EVENTS: ReadonlySet<string> = new Set(["$autocapture", "$rageclick", "$dead_click", "$copy_autocapture"]);

type Props = Record<string, unknown>;

function sanitizeBag(bag: Props, ownOrigin: string): Props {
  const out: Props = {};
  for (const [key, value] of Object.entries(bag)) {
    if (DROPPED_KEYS.has(key)) continue;
    if (/pathname$/i.test(key)) {
      out[key] = typeof value === "string" ? sanitizePath(value) : null;
    } else if (CLICK_ID_KEY.test(key)) {
      out[key] = null;
    } else if (CAMPAIGN_KEY.test(key)) {
      out[key] = typeof value === "string" && value.length <= MAX_PARAM_VALUE && !looksSensitive(value) ? value : null;
    } else if (URL_KEY.test(key)) {
      out[key] = sanitizeUrl(value, ownOrigin);
    } else {
      out[key] = value;
    }
  }
  return out;
}

export interface SanitizableEvent {
  event: string;
  properties: Props;
  $set?: Props;
  $set_once?: Props;
  [key: string]: unknown;
}

/**
 * The `before_send` body. `null` drops the event: anything on a silent route, and autocapture-type
 * events outside the marketing allowlist (second layer behind `autocapture.url_allowlist`).
 * `currentPathname` is the live `location.pathname` (the event's own `$pathname` is checked too).
 */
export function sanitizeEvent<T extends SanitizableEvent>(event: T | null, ownOrigin: string, currentPathname: string): T | null {
  if (!event) return null;
  const props = event.properties ?? {};
  const eventPath = typeof props.$pathname === "string" ? props.$pathname : currentPathname;
  if (isSilentRoute(currentPathname) || isSilentRoute(eventPath)) return null;
  if (AUTOCAPTURE_EVENTS.has(event.event) && (!isAutocaptureAllowed(currentPathname) || !isAutocaptureAllowed(eventPath))) {
    return null;
  }
  const next: T = { ...event, properties: sanitizeBag(props, ownOrigin) };
  const set = props.$set as Props | undefined;
  const setOnce = props.$set_once as Props | undefined;
  if (set && typeof set === "object") next.properties.$set = sanitizeBag(set, ownOrigin);
  if (setOnce && typeof setOnce === "object") next.properties.$set_once = sanitizeBag(setOnce, ownOrigin);
  if (event.$set) next.$set = sanitizeBag(event.$set, ownOrigin);
  if (event.$set_once) next.$set_once = sanitizeBag(event.$set_once, ownOrigin);
  return next;
}
