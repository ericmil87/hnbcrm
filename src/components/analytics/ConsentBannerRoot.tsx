import { useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import {
  BROWSER_ASKS_NO_TRACKING,
  closeConsentPreferences,
  consentPreferencesOpen,
  getConsent,
  setConsent,
  subscribeAnalytics,
  type AnalyticsRouter,
} from "@/lib/analytics";
import { isConsentBannerRoute } from "@/lib/analytics/routes";
import { ConsentBannerView } from "./ConsentBannerView";

/** What the host shows (pure; tested). */
export function bannerMode(input: {
  pathname: string;
  consent: ReturnType<typeof getConsent>;
  preferencesOpen: boolean;
  noTracking: boolean;
}): "hidden" | "choice" | "no-tracking" {
  if (input.preferencesOpen) return input.noTracking ? "no-tracking" : "choice";
  if (input.noTracking || input.consent !== "unset") return "hidden";
  return isConsentBannerRoute(input.pathname) ? "choice" : "hidden";
}

function ConsentBannerHost({ router }: { router: AnalyticsRouter }) {
  const pathname = useSyncExternalStore(
    (cb) => router.subscribe(cb),
    () => router.state.location.pathname,
  );
  const consent = useSyncExternalStore(subscribeAnalytics, getConsent);
  const preferencesOpen = useSyncExternalStore(subscribeAnalytics, consentPreferencesOpen);
  const mode = bannerMode({ pathname, consent, preferencesOpen, noTracking: BROWSER_ASKS_NO_TRACKING });
  if (mode === "hidden") return null;

  const choose = (choice: "granted" | "denied") => {
    setConsent(choice);
    closeConsentPreferences();
  };
  return (
    <ConsentBannerView
      mode={mode}
      current={consent}
      reopened={preferencesOpen}
      onAccept={() => choose("granted")}
      onReject={() => choose("denied")}
      onClose={closeConsentPreferences}
      onOpenPrivacy={() => {
        closeConsentPreferences();
        void router.navigate("/privacidade#medicao-de-uso");
      }}
    />
  );
}

/**
 * Own React root, created after the page hydrated (lazy chunk, never in the prerendered HTML): the
 * banner can never cause a hydration mismatch. Outside the RouterProvider, so it reads the router directly.
 */
export function mountConsentBanner(router: AnalyticsRouter): void {
  const el = document.createElement("div");
  el.setAttribute("data-consent-banner", "");
  document.body.appendChild(el);
  createRoot(el).render(<ConsentBannerHost router={router} />);
}
