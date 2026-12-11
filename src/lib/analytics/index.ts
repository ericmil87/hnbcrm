/**
 * Analytics façade (PostHog). The ONLY API the app calls; posthog-js itself is imported only by
 * `./posthogClient.ts`, through the dynamic import below (never at module load, never in the entry).
 * Without `VITE_POSTHOG_KEY` (and in tests, in dev without `VITE_POSTHOG_DEV=true`, with Do Not
 * Track / GPC) every function here is a no-op. See docs/architecture/frontend.md › "Analytics (PostHog)".
 */
import { APP_BUILD } from "../pwa/appBuild";
import { versionFromBuild } from "../pwa/buildVersion";
import { ANALYTICS_ENV } from "./config";
import { browserAsksNoTracking, type ConsentChoice, type ConsentState } from "./consent";
import { createAnalyticsCore, type IdentifyInput } from "./core";
import type { AnalyticsEventName, TrackArgs } from "./events";
import { isConsentBannerRoute, isSilentRoute } from "./routes";

export type { AnalyticsEventName, AnalyticsEvents } from "./events";
export type { ConsentChoice, ConsentState } from "./consent";
export type { IdentifyInput } from "./core";

const isBrowser = typeof window !== "undefined";
/** Runtime opt-out of the browser: nothing loads, the banner never shows by itself. */
export const BROWSER_ASKS_NO_TRACKING = isBrowser && browserAsksNoTracking(window.navigator, window);

function safeLocalStorage(): Storage | null {
  try {
    return isBrowser ? window.localStorage : null;
  } catch {
    return null;
  }
}

const core = createAnalyticsCore({
  enabled: ANALYTICS_ENV.configured && isBrowser && !BROWSER_ASKS_NO_TRACKING,
  storage: safeLocalStorage(),
  loadClient: () => import("./posthogClient").then((m) => m.createPosthogClient(ANALYTICS_ENV.key as string)),
  appVersion: versionFromBuild(APP_BUILD) ?? "dev",
});

/** Build-time: the key exists (and we are not in tests/dev). Decides whether the preferences link renders. */
export function isAnalyticsConfigured(): boolean {
  return ANALYTICS_ENV.configured;
}

/** Loads posthog-js now (normally called by `startAnalytics` after first paint/idle). */
export function initAnalytics(): Promise<void> {
  return core.load();
}

/** Typed event; silently dropped when analytics is off. Never pass text typed by a person. */
export function track<E extends AnalyticsEventName>(event: E, ...[props]: TrackArgs<E>): void {
  core.track(event, props);
}

export function trackPageview(pathTemplate: string): void {
  core.trackPageview(pathTemplate);
}

/** Only with consent granted and a logged-in user; person props are limited to ids/enums. */
export function identifyUser(input: IdentifyInput): void {
  core.identifyUser(input);
}

/** Call on sign-out: forgets the identified person on this device. */
export function resetAnalytics(): void {
  core.resetAnalytics();
}

export function setConsent(choice: ConsentChoice): void {
  core.setConsent(choice);
}

export function getConsent(): ConsentState {
  return core.getConsent();
}

/** Re-opens the cookie preferences (footer link, privacy page). */
export function openConsentPreferences(): void {
  core.setPreferencesOpen(true);
  requestBanner();
}

export function closeConsentPreferences(): void {
  core.setPreferencesOpen(false);
}

export function consentPreferencesOpen(): boolean {
  return core.preferencesOpen();
}

/** Consent / preferences changes (for useSyncExternalStore). */
export function subscribeAnalytics(listener: () => void): () => void {
  return core.subscribe(listener);
}

// ---------------------------------------------------------------------------
// Router wiring (main.tsx calls startAnalytics(router) once).
// ---------------------------------------------------------------------------

export interface AnalyticsRouter {
  state: { location: { pathname: string }; navigation: { location?: { pathname: string } | null } };
  subscribe(fn: (state: AnalyticsRouter["state"]) => void): () => void;
  navigate(to: string): unknown;
}

let router: AnalyticsRouter | null = null;
let bannerRequested = false;
let started = false;

/** Mounts the consent banner (own React root, lazy chunk) once. */
function requestBanner(): void {
  if (!ANALYTICS_ENV.configured || !router || bannerRequested) return;
  bannerRequested = true;
  const r = router;
  void import("@/components/analytics/ConsentBannerRoot")
    .then((m) => m.mountConsentBanner(r))
    .catch(() => {
      bannerRequested = false;
    });
}

function whenIdle(cb: () => void): void {
  const idle = () => {
    const ric = (window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    if (ric) ric(cb, { timeout: 4000 });
    else window.setTimeout(cb, 1500);
  };
  if (document.readyState === "complete") idle();
  else window.addEventListener("load", idle, { once: true });
}

/**
 * Subscribes to the router (pageviews, replay start/stop on every navigation) and, after the page
 * loaded and the browser is idle, imports posthog-js and the banner. No-op without a key.
 * Called by `boot.ts` (main.tsx) once the façade chunk loads.
 */
export function startAnalytics(r: AnalyticsRouter): void {
  if (started || !isBrowser || !ANALYTICS_ENV.configured) return;
  started = true;
  router = r;
  if (core.status() === "off") return; // Do Not Track / GPC: only the preferences link can mount the banner
  let lastPath = "";
  const onState = (state: AnalyticsRouter["state"]) => {
    const pending = state.navigation.location?.pathname;
    if (pending) core.onNavigationStart(pending);
    const p = state.location.pathname;
    if (p === lastPath) return;
    lastPath = p;
    core.onRoute(p);
    if (core.status() === "idle" && !isSilentRoute(p)) whenIdle(() => void core.load());
    if (core.getConsent() === "unset" && isConsentBannerRoute(p)) whenIdle(requestBanner);
  };
  r.subscribe(onState);
  onState(r.state);
}
