/**
 * THE ONLY FILE THAT IMPORTS posthog-js (guard: analyticsGuard.test.ts). Loaded through a dynamic
 * import by `./index.ts` after the first paint, so posthog never reaches the entry chunk nor the
 * prerender. Privacy model: docs/architecture/frontend.md › "Analytics (PostHog)".
 */
import posthog from "posthog-js";
import type { AnalyticsClient } from "./core";
import type { ConsentState } from "./consent";
import { POSTHOG_API_PATH, POSTHOG_UI_HOST } from "./hosts";
import { autocaptureUrlAllowlist } from "./routes";
import { maskReplayRequestUrl, sanitizeEvent, type SanitizableEvent } from "./sanitize";

/** Replay masks text inside this attribute (set on the /entrar root); inputs are always masked. */
export const MASK_TEXT_ATTRIBUTE = "data-ph-mask-text";

export function createPosthogClient(key: string): AnalyticsClient {
  posthog.init(key, {
    api_host: POSTHOG_API_PATH,
    ui_host: POSTHOG_UI_HOST,
    defaults: "2026-08-30",
    // Consent: before a choice the visitor is treated as opted out and counted WITHOUT cookies or
    // storage (server-side hash); "Aceitar" = opt_in_capturing (cookies); "Recusar" = opt_out, still
    // cookieless. Needs "Cookieless tracking" enabled in the project, otherwise events are discarded.
    cookieless_mode: "on_reject",
    opt_out_capturing_by_default: true,
    person_profiles: "identified_only",
    // Second layer under before_send / the replay URL mapper: posthog masks ad click ids
    // (gclid, fbclid, msclkid, ...) as "<masked>" in event properties AND in replay URLs. utm_* are
    // not on its list, so campaign attribution keeps working.
    mask_personal_data_properties: true,
    // No feature flags in this project: skip the /flags request. NOT `advanced_disable_flags`: in
    // posthog-js 1.458 that one also turns off remote config, and replay only starts when the remote
    // config says recording is enabled (`SessionRecording._isRecordingEnabled`).
    advanced_disable_feature_flags: true,
    // Pageviews are manual (path templates, `app_tab_viewed` inside /app).
    capture_pageview: false,
    capture_pageleave: false,
    // Autocapture only on the public marketing pages (matched against the live URL per event);
    // `before_send` drops any autocapture-type event elsewhere as a second layer.
    autocapture: { url_allowlist: autocaptureUrlAllowlist() },
    rageclick: false,
    capture_dead_clicks: false,
    enable_heatmaps: false,
    capture_heatmaps: false,
    capture_exceptions: false,
    capture_performance: false,
    disable_surveys: true,
    disable_product_tours: true,
    disable_conversations: true,
    disable_web_experiments: true,
    // Replay never starts by itself: core.ts starts/stops it per route (allowlist) and consent.
    disable_session_recording: true,
    session_recording: {
      maskAllInputs: true,
      maskTextSelector: `[${MASK_TEXT_ATTRIBUTE}], [${MASK_TEXT_ATTRIBUTE}] *`,
      blockClass: "ph-no-capture",
      // Network capture stays off (headers/body false here, `capture_performance: false` above wins
      // over the remote config). The mapper below is what the recorder runs on EVERY replay URL:
      // rrweb Meta `href`, `$url_changed`, `$pageview` href (and network entries, were they on), so
      // no query string, hash or id-like path segment reaches a recording.
      recordHeaders: false,
      recordBody: false,
      maskCapturedNetworkRequestFn: (request) => maskReplayRequestUrl(request, window.location.origin),
    },
    before_send: (event) =>
      sanitizeEvent(event as unknown as SanitizableEvent | null, window.location.origin, window.location.pathname) as unknown as typeof event,
  });

  return {
    capture: (event, props) => {
      posthog.capture(event, props);
    },
    pageview: (path) => {
      posthog.capture("$pageview", { $current_url: `${window.location.origin}${path}`, $pathname: path });
    },
    identify: (userId, props) => posthog.identify(userId, props),
    reset: () => posthog.reset(),
    applyConsent: (consent: ConsentState) => {
      const current = posthog.get_explicit_consent_status();
      if (consent === "granted" && current !== "granted") posthog.opt_in_capturing({ captureEventName: false });
      else if (consent === "denied" && current !== "denied") posthog.opt_out_capturing();
      else if (consent === "unset" && current !== "pending") posthog.clear_opt_in_out_capturing();
    },
    startReplay: () => posthog.startSessionRecording(),
    stopReplay: () => posthog.stopSessionRecording(),
    isReplaying: () => posthog.sessionRecordingStarted(),
  };
}
