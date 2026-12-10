import { ANALYTICS_ENV } from "./config";
import type { AnalyticsRouter } from "./index";

/**
 * The only analytics code in the entry chunk (main.tsx): a build-time check. Without `VITE_POSTHOG_KEY`
 * nothing else is imported. With it, the façade (route policy, sanitizer, queue) loads as its own chunk
 * and subscribes to the router; posthog-js itself loads later, after the page is idle.
 * Subscribing after the RouterProvider is fine: router subscribers run synchronously on every state
 * change and React renders afterwards, and `onNavigationStart` already stops replay while the next
 * route is still loading.
 */
export function bootAnalytics(router: AnalyticsRouter): void {
  if (typeof window === "undefined" || !ANALYTICS_ENV.configured) return;
  void import("./index").then((m) => m.startAnalytics(router)).catch(() => undefined);
}
