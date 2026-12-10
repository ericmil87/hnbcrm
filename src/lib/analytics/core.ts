import { readConsent, writeConsent, type ConsentChoice, type ConsentState, type ConsentStorage } from "./consent";
import type { AnalyticsEventName, AnalyticsEvents } from "./events";
import { appTabOf, isAppRoute, isReplayAllowed, isSilentRoute, normalizePath } from "./routes";
import { looksSensitive, sanitizePath } from "./sanitize";

/**
 * Analytics state machine, without posthog-js (the client is injected; tests pass a fake).
 * States: "off" (no key / test / dev / Do Not Track) -> everything is a no-op; "idle" -> calls are
 * queued (bounded) until `load()`; "loading" -> still queued; "ready" -> calls go straight to the
 * client; "failed" -> no-op (the queue is dropped).
 */
export interface AnalyticsClient {
  capture(event: string, props: Record<string, string | number | boolean>): void;
  pageview(pathTemplate: string): void;
  identify(userId: string, props: Record<string, string>): void;
  reset(): void;
  /** granted -> opt in (cookies); denied -> opt out (cookieless); unset -> back to the default (cookieless). */
  applyConsent(consent: ConsentState): void;
  startReplay(): void;
  stopReplay(): void;
  isReplaying(): boolean;
}

export interface IdentifyInput {
  /** Convex `users` id. */
  userId: string;
  organizationId?: string;
  plan?: string | null;
  billingStatus?: string | null;
  role?: string | null;
}

export interface AnalyticsCoreDeps {
  enabled: boolean;
  storage: ConsentStorage | null;
  loadClient: () => Promise<AnalyticsClient>;
  appVersion: string;
  maxQueue?: number;
}

export type AnalyticsStatus = "off" | "idle" | "loading" | "ready" | "failed";

type Op =
  | { kind: "capture"; event: string; props: Record<string, string | number | boolean> }
  | { kind: "pageview"; path: string }
  | { kind: "identify"; input: IdentifyInput }
  | { kind: "reset" };

export const DEFAULT_MAX_QUEUE = 50;

/** Keeps only primitive values; drops strings that look like personal data (defense in depth). */
export function safeProps(props: object | undefined): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  if (!props) return out;
  for (const [k, v] of Object.entries(props)) {
    if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
    else if (typeof v === "boolean") out[k] = v;
    else if (typeof v === "string" && v.length <= 64 && !looksSensitive(v)) out[k] = v;
  }
  return out;
}

/** Person properties allowed on identify (never name, e-mail, phone, org name). */
export function identifyProps(input: IdentifyInput, appVersion: string): Record<string, string> {
  const props: Record<string, string> = { app_version: appVersion };
  if (input.organizationId) props.organization_id = input.organizationId;
  if (input.plan) props.plan = input.plan;
  if (input.billingStatus) props.billing_status = input.billingStatus;
  if (input.role) props.role = input.role;
  return props;
}

export function createAnalyticsCore(deps: AnalyticsCoreDeps) {
  const maxQueue = deps.maxQueue ?? DEFAULT_MAX_QUEUE;
  let status: AnalyticsStatus = deps.enabled ? "idle" : "off";
  let client: AnalyticsClient | null = null;
  let consent: ConsentState = deps.enabled ? readConsent(deps.storage) : "unset";
  let queue: Op[] = [];
  let path = "/";
  let lastPageview: string | null = null;
  let lastTab: string | null = null;
  let identifiedKey: string | null = null;
  let preferencesOpen = false;
  const listeners = new Set<() => void>();

  const notify = () => listeners.forEach((l) => l());

  function run(op: Op): void {
    if (!client) return;
    switch (op.kind) {
      case "capture":
        if (!isSilentRoute(path)) client.capture(op.event, op.props);
        return;
      case "pageview":
        if (!isSilentRoute(path)) client.pageview(op.path);
        return;
      case "identify": {
        if (consent !== "granted") return; // never identify without consent
        const props = identifyProps(op.input, deps.appVersion);
        const key = `${op.input.userId}|${JSON.stringify(props)}`;
        if (key === identifiedKey) return;
        identifiedKey = key;
        client.identify(op.input.userId, props);
        return;
      }
      case "reset":
        identifiedKey = null;
        client.reset();
        return;
    }
  }

  function dispatch(op: Op): void {
    if (status === "off" || status === "failed") return;
    if (status === "ready") return run(op);
    if (queue.length < maxQueue) queue.push(op);
  }

  /** Starts or stops replay for the current path and consent. Stop is unconditional (idempotent). */
  function evaluateReplay(): void {
    if (!client) return;
    const want = consent === "granted" && isReplayAllowed(path);
    if (!want) client.stopReplay();
    else if (!client.isReplaying()) client.startReplay();
  }

  return {
    status: () => status,
    queueLength: () => queue.length,

    /** Loads the client once; flushes the queue in order. */
    load(): Promise<void> {
      if (status !== "idle") return Promise.resolve();
      status = "loading";
      return deps.loadClient().then(
        (c) => {
          client = c;
          status = "ready";
          c.applyConsent(consent);
          const pending = queue;
          queue = [];
          pending.forEach(run);
          evaluateReplay();
        },
        () => {
          status = "failed";
          queue = [];
        },
      );
    },

    track<E extends AnalyticsEventName>(event: E, props?: AnalyticsEvents[E]): void {
      dispatch({ kind: "capture", event, props: safeProps(props) });
    },

    /** Manual pageview with a path template (`/precos`, `/f/:slug`). */
    trackPageview(pathTemplate: string): void {
      dispatch({ kind: "pageview", path: sanitizePath(pathTemplate) });
    },

    identifyUser(input: IdentifyInput): void {
      dispatch({ kind: "identify", input });
    },

    resetAnalytics(): void {
      identifiedKey = null;
      dispatch({ kind: "reset" });
    },

    /**
     * Router hook, on EVERY committed navigation. Re-evaluates replay first (the stop happens before the
     * next page renders), then sends the pageview (public pages) or `app_tab_viewed` (inside /app).
     */
    onRoute(pathname: string): void {
      if (status === "off") return;
      path = normalizePath(pathname);
      evaluateReplay();
      if (isSilentRoute(path)) {
        lastPageview = null;
        return;
      }
      if (isAppRoute(path)) {
        lastPageview = null;
        const tab = appTabOf(path);
        if (tab && tab !== lastTab) {
          lastTab = tab;
          dispatch({ kind: "capture", event: "app_tab_viewed", props: { tab } });
        }
        return;
      }
      lastTab = null;
      const template = sanitizePath(path);
      if (template === lastPageview) return;
      lastPageview = template;
      dispatch({ kind: "pageview", path: template });
    },

    /** A navigation STARTED towards `pathname` (still loading): stop replay right away if it will not be allowed there. */
    onNavigationStart(pathname: string): void {
      if (client && !isReplayAllowed(pathname)) client.stopReplay();
    },

    getConsent: (): ConsentState => consent,

    setConsent(choice: ConsentChoice): void {
      if (status === "off") return;
      consent = choice;
      writeConsent(deps.storage, choice);
      if (choice === "denied") identifiedKey = null;
      if (client) {
        client.applyConsent(choice);
        evaluateReplay();
      }
      notify();
    },

    preferencesOpen: () => preferencesOpen,
    setPreferencesOpen(open: boolean): void {
      if (preferencesOpen === open) return;
      preferencesOpen = open;
      notify();
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export type AnalyticsCore = ReturnType<typeof createAnalyticsCore>;
