import type { AnalyticsEvents } from "./events";
import { looksSensitive } from "./sanitize";
import { resolveUtmParams, type UtmData } from "../utmPersistence";

type UtmProps = AnalyticsEvents["signup_completed"];

/** Pure: first-touch campaign values already stored by utmPersistence -> event props (sensitive values dropped). */
export function utmProps(data: UtmData): UtmProps {
  const out: UtmProps = {};
  const pick = (v: string | undefined) => (v && v.length <= 100 && !looksSensitive(v) ? v : undefined);
  const source = pick(data.utmSource);
  const medium = pick(data.utmMedium);
  const campaign = pick(data.utmCampaign);
  if (source) out.utm_source = source;
  if (medium) out.utm_medium = medium;
  if (campaign) out.utm_campaign = campaign;
  return out;
}

/**
 * READ-ONLY: `resolveUtmParams` with empty params only reads sessionStorage/cookie (it writes only when
 * the given params carry UTMs), so the analytics never adds a storage write of its own.
 */
export function storedUtm(): UtmProps {
  if (typeof window === "undefined") return {};
  return utmProps(resolveUtmParams(new URLSearchParams()));
}
