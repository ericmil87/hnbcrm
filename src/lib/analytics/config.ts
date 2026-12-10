/**
 * Build-time switch of the analytics. Without `VITE_POSTHOG_KEY` everything is a no-op (no import of
 * posthog-js, no network, no banner, no footer link). Also off under vitest (`MODE === "test"`) and in
 * the Vite dev server unless `VITE_POSTHOG_DEV=true`. Only build-time values here, so the prerender and
 * the browser agree (the footer link is part of the prerendered HTML). Runtime opt-outs (Do Not Track,
 * Global Privacy Control) are checked in `startAnalytics`.
 */
export interface AnalyticsEnv {
  key: string | null;
  configured: boolean;
}

export function resolveAnalyticsEnv(env: {
  VITE_POSTHOG_KEY?: string;
  VITE_POSTHOG_DEV?: string;
  MODE?: string;
  DEV?: boolean;
}): AnalyticsEnv {
  const key = typeof env.VITE_POSTHOG_KEY === "string" && env.VITE_POSTHOG_KEY.trim() !== "" ? env.VITE_POSTHOG_KEY.trim() : null;
  const configured = key !== null && env.MODE !== "test" && (!env.DEV || env.VITE_POSTHOG_DEV === "true");
  return { key: configured ? key : null, configured };
}

export const ANALYTICS_ENV: AnalyticsEnv = resolveAnalyticsEnv(import.meta.env);
