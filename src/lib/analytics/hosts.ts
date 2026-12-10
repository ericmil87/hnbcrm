/**
 * PostHog region / host. THESE THREE VALUES ARE ALL THAT CHANGE when the region (EU <-> US) or the
 * host (PostHog Cloud -> self-hosted) changes:
 *
 *   - POSTHOG_UI_HOST      -> `ui_host` passed to posthog.init (links from the toolbar/UI).
 *   - POSTHOG_INGEST_HOST  -> destination of the `/ingest/:path(.*)` rewrite in vercel.json.
 *   - POSTHOG_ASSETS_HOST  -> destination of the `/ingest/static/...` and `/ingest/array/...` rewrites.
 *
 * vercel.json is strict JSON (no comments, unknown keys are rejected by Vercel), so its two
 * destinations cannot point here; `hosts.test.ts` fails when vercel.json and these constants disagree.
 * US Cloud: https://us.posthog.com, https://us.i.posthog.com, https://us-assets.i.posthog.com.
 * Self-hosted: usually the same origin for all three (your PostHog URL).
 * The browser never talks to these hosts directly: it uses the first-party proxy `POSTHOG_API_PATH`.
 */
export const POSTHOG_UI_HOST = "https://eu.posthog.com";
export const POSTHOG_INGEST_HOST = "https://eu.i.posthog.com";
export const POSTHOG_ASSETS_HOST = "https://eu-assets.i.posthog.com";

/** Same-origin reverse proxy (vercel.json rewrites; vite.config.ts proxy in dev). */
export const POSTHOG_API_PATH = "/ingest";
