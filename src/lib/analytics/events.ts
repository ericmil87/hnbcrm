import type { PlanKey } from "../../../convex/lib/plans";
import type { OnboardingNiche } from "../onboardingEntry";
import type { OnboardingMilestone } from "./onboardingMilestones";

/**
 * Closed catalogue of analytics events and their properties. Rules:
 * - one entry per event; never a free-form event name;
 * - properties are code-defined enums/ids, NEVER text typed by a person, names, e-mails, phones,
 *   conversation content or anything about our customers' customers;
 * - a new event = one line here + one `track(...)` call at the UI point (docs/architecture/frontend.md
 *   › "Analytics (PostHog)").
 */
export type CtaLocation =
  | "header"
  | "hero"
  | "how_it_starts"
  | "price_summary"
  | "final_cta"
  | "pricing_page"
  | "footer"
  | "features"
  | "manifesto";
export type CtaTarget = "signup" | "login" | "pricing" | "contact" | "app";
export type AnalyticsCycle = "monthly" | "annual" | "yearly";

export type ChannelKind = "whatsapp" | "instagram" | "messenger" | "meta";
export type HandoffSurface = "queue" | "inbox" | "notification";
export type MessageKind = "text" | "audio" | "image" | "file" | "note";
export type ConversationFilterKind = "mine" | "stage" | "ai" | "relation" | "label" | "channel" | "unread";
export type BulkAction = "move" | "assign" | "tag" | "archive" | "restore" | "delete";
export type ImportKind = "leads" | "contacts" | "phone_contacts";
export type ExportKind = "leads" | "contacts" | "tasks" | "full_backup";
export type AppTheme = "whatsapp" | "whatsapp-dark" | "dark" | "light";
export type UpgradeFeature = "channels" | "read_only" | "plan_limit";
export type SearchArea = "conversations" | "leads" | "contacts" | "tasks" | "settings";
export type HelpTopic = "new_ticket" | "my_tickets" | "tutorial" | "community";
/** Count buckets (see `buckets.ts`); never an exact number. */
export type SizeBucket = "1" | "2-5" | "6-20" | "21+";

export interface AnalyticsEvents {
  // Public
  cta_clicked: { location: CtaLocation; target: CtaTarget };
  pricing_plan_clicked: { plan: PlanKey; cycle: AnalyticsCycle };
  newsletter_subscribed: { source: "landing" | "manifesto" | "other" };
  contact_form_submitted: { topic: "implantacao" | "consultoria" | "empresa" };
  /** Conversa da landing (hero ou CTA final) enviada para o onboarding. `niche` só quando veio de um chip. */
  hero_chat_submitted: { location: "hero" | "final_cta"; via: "text" | "chip" | "attachment"; niche?: OnboardingNiche };
  // Funnel
  signup_started: Record<string, never>;
  signup_completed: { utm_source?: string; utm_medium?: string; utm_campaign?: string };
  login_completed: Record<string, never>;
  onboarding_started: Record<string, never>;
  onboarding_completed: Record<string, never>;
  /** Passo do /comecar concluído AO VIVO nesta visita (nunca ao reabrir). Ver `onboardingMilestones.ts`. */
  onboarding_milestone: { milestone: OnboardingMilestone };
  org_created: Record<string, never>;
  checkout_started: { plan: PlanKey; cycle: AnalyticsCycle; method: "card" | "invoice" };
  checkout_returned: { outcome: "ok" | "cancelado" | "expirado" };
  // App (explicit only; no autocapture, no replay inside /app)
  app_tab_viewed: { tab: string };
  help_opened: Record<string, never>;
  help_topic_opened: { topic: HelpTopic };

  // App: activation and channels (`meta` = one Meta login that can bring Instagram and Messenger together)
  channel_connect_started: { channel: ChannelKind };
  channel_connected: { channel: ChannelKind };
  channel_disconnected: { channel: ChannelKind };
  // App: AI
  ai_enabled: Record<string, never>;
  ai_disabled: Record<string, never>;
  ai_draft_requested: Record<string, never>;
  conversation_returned_to_ai: { with_instruction: boolean };
  handoff_accepted: { from: HandoffSurface };
  handoff_rejected: { from: HandoffSurface; with_instruction: boolean };
  // App: inbox
  conversation_started: Record<string, never>;
  message_sent: { kind: MessageKind };
  conversation_filter_used: { filter: ConversationFilterKind };
  // App: leads and pipeline
  lead_created: { source: "manual" | "quick_add" | "import" };
  lead_stage_moved: { via: "drag" | "button" | "close_dialog" };
  leads_bulk_action: { action: BulkAction; size_bucket: SizeBucket };
  leads_view_changed: { view: "kanban" | "list" };
  import_started: { kind: ImportKind; size_bucket: SizeBucket };
  export_requested: { kind: ExportKind };
  // App: campaigns and groups
  campaign_created: Record<string, never>;
  campaign_launched: { size_bucket?: SizeBucket };
  group_post_scheduled: Record<string, never>;
  // App: agenda and tasks
  appointment_created: { via: "manual" };
  agenda_view_changed: { view: "day" | "week" | "month" };
  task_created: Record<string, never>;
  task_completed: Record<string, never>;
  // App: team and settings
  member_invited: Record<string, never>;
  api_key_created: Record<string, never>;
  webhook_created: Record<string, never>;
  theme_changed: { theme: AppTheme };
  pwa_installed: Record<string, never>;
  push_enabled: Record<string, never>;
  // App: copilot
  copilot_message_sent: Record<string, never>;
  // App: desire signals (what people look for and the plan does not give them)
  upgrade_wall_shown: { feature: UpgradeFeature };
  search_no_results: { area: SearchArea };
}

export type AnalyticsEventName = keyof AnalyticsEvents;

/** Events whose props are all optional/empty can be tracked without a second argument. */
export type TrackArgs<E extends AnalyticsEventName> =
  Record<string, never> extends AnalyticsEvents[E] ? [props?: AnalyticsEvents[E]] : [props: AnalyticsEvents[E]];
