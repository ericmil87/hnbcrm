import type { PlanKey } from "../../../convex/lib/plans";

/**
 * Closed catalogue of analytics events and their properties. Rules:
 * - one entry per event; never a free-form event name;
 * - properties are code-defined enums/ids, NEVER text typed by a person, names, e-mails, phones,
 *   conversation content or anything about our customers' customers;
 * - a new event = one line here + one `track(...)` call at the UI point (docs/architecture/frontend.md
 *   › "Analytics (PostHog)").
 */
export type CtaLocation = "header" | "hero" | "how_it_starts" | "price_summary" | "final_cta" | "pricing_page" | "footer";
export type CtaTarget = "signup" | "login" | "pricing" | "contact" | "app";
export type AnalyticsCycle = "monthly" | "annual" | "yearly";

export interface AnalyticsEvents {
  // Public
  cta_clicked: { location: CtaLocation; target: CtaTarget };
  pricing_plan_clicked: { plan: PlanKey; cycle: AnalyticsCycle };
  newsletter_subscribed: { source: "landing" | "manifesto" | "other" };
  contact_form_submitted: { topic: "implantacao" | "consultoria" | "empresa" };
  // Funnel
  signup_started: Record<string, never>;
  signup_completed: { utm_source?: string; utm_medium?: string; utm_campaign?: string };
  login_completed: Record<string, never>;
  onboarding_started: Record<string, never>;
  onboarding_completed: Record<string, never>;
  org_created: Record<string, never>;
  checkout_started: { plan: PlanKey; cycle: AnalyticsCycle; method: "card" | "invoice" };
  checkout_returned: { outcome: "ok" | "cancelado" | "expirado" };
  // App (explicit only; no autocapture, no replay inside /app)
  app_tab_viewed: { tab: string };
  help_opened: Record<string, never>;
}

export type AnalyticsEventName = keyof AnalyticsEvents;

/** Events whose props are all optional/empty can be tracked without a second argument. */
export type TrackArgs<E extends AnalyticsEventName> =
  Record<string, never> extends AnalyticsEvents[E] ? [props?: AnalyticsEvents[E]] : [props: AnalyticsEvents[E]];
