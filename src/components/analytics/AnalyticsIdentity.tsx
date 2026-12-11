import { useEffect, useSyncExternalStore } from "react";
import { useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { getConsent, identifyUser, isAnalyticsConfigured, subscribeAnalytics } from "@/lib/analytics";

interface AnalyticsIdentityProps {
  userId: string;
  organizationId: Id<"organizations">;
  role: string | undefined;
}

/**
 * Identifies the logged-in person in the analytics, only with consent granted (the façade checks again).
 * Person properties: org id, plan, billing status, role, app version. Never name, e-mail, phone or org name.
 * `getMyEntitlements` with the same args is already subscribed by the AppShell banner (one subscription).
 */
export function AnalyticsIdentity({ userId, organizationId, role }: AnalyticsIdentityProps) {
  const consent = useSyncExternalStore(subscribeAnalytics, getConsent, () => "unset" as const);
  const active = isAnalyticsConfigured() && consent === "granted";
  const ent = useQuery(api.billing.getMyEntitlements, active ? { organizationId } : "skip");
  const plan = ent?.planId ?? null;
  const billingStatus = ent?.mode ?? null;
  useEffect(() => {
    if (!active || ent === undefined) return;
    identifyUser({ userId, organizationId, plan, billingStatus, role });
  }, [active, ent, userId, organizationId, plan, billingStatus, role]);
  return null;
}
