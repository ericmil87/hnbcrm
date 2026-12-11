import { describe, expect, it, vi } from "vitest";
import { CONSENT_STORAGE_KEY, browserAsksNoTracking, type ConsentState } from "./consent";
import { resolveAnalyticsEnv } from "./config";
import { createAnalyticsCore, safeProps, type AnalyticsClient } from "./core";
import { utmProps } from "./utm";

function memoryStorage(initial: Record<string, string> = {}) {
  const data = { ...initial };
  return { data, getItem: (k: string) => data[k] ?? null, setItem: (k: string, v: string) => void (data[k] = v) };
}

function fakeClient() {
  let replaying = false;
  const client = {
    capture: vi.fn(),
    pageview: vi.fn(),
    identify: vi.fn(),
    reset: vi.fn(),
    applyConsent: vi.fn<(c: ConsentState) => void>(),
    startReplay: vi.fn(() => void (replaying = true)),
    stopReplay: vi.fn(() => void (replaying = false)),
    isReplaying: () => replaying,
  } satisfies AnalyticsClient;
  return client;
}

function setup(opts: { enabled?: boolean; consent?: ConsentState; maxQueue?: number; fail?: boolean } = {}) {
  const storage = memoryStorage(opts.consent && opts.consent !== "unset" ? { [CONSENT_STORAGE_KEY]: opts.consent } : {});
  const client = fakeClient();
  const loadClient = vi.fn(() => (opts.fail ? Promise.reject(new Error("blocked")) : Promise.resolve(client)));
  const core = createAnalyticsCore({ enabled: opts.enabled ?? true, storage, loadClient, appVersion: "0.85.0", maxQueue: opts.maxQueue });
  return { core, client, loadClient, storage };
}

describe("build-time env", () => {
  it("no key -> not configured; test mode and dev without opt-in also off", () => {
    expect(resolveAnalyticsEnv({ MODE: "production" })).toEqual({ key: null, configured: false });
    expect(resolveAnalyticsEnv({ VITE_POSTHOG_KEY: "  ", MODE: "production" }).configured).toBe(false);
    expect(resolveAnalyticsEnv({ VITE_POSTHOG_KEY: "phc_test", MODE: "test" }).configured).toBe(false);
    expect(resolveAnalyticsEnv({ VITE_POSTHOG_KEY: "phc_test", MODE: "development", DEV: true }).configured).toBe(false);
    expect(resolveAnalyticsEnv({ VITE_POSTHOG_KEY: "phc_test", MODE: "development", DEV: true, VITE_POSTHOG_DEV: "true" }).configured).toBe(true);
    expect(resolveAnalyticsEnv({ VITE_POSTHOG_KEY: "phc_test", MODE: "production" })).toEqual({ key: "phc_test", configured: true });
  });

  it("Do Not Track / Global Privacy Control", () => {
    expect(browserAsksNoTracking({ doNotTrack: "1" })).toBe(true);
    expect(browserAsksNoTracking({ globalPrivacyControl: true })).toBe(true);
    expect(browserAsksNoTracking({}, { doNotTrack: "1" })).toBe(true);
    expect(browserAsksNoTracking({ doNotTrack: "0" })).toBe(false);
    expect(browserAsksNoTracking(undefined)).toBe(false);
  });
});

describe("consent state machine", () => {
  it("disabled (no key / DNT): inert, never loads, never writes storage", async () => {
    const { core, loadClient, storage } = setup({ enabled: false });
    core.onRoute("/");
    core.track("help_opened");
    core.setConsent("granted");
    await core.load();
    expect(core.status()).toBe("off");
    expect(loadClient).not.toHaveBeenCalled();
    expect(core.queueLength()).toBe(0);
    expect(storage.data).toEqual({});
    expect(core.getConsent()).toBe("unset");
  });

  it("no choice: client gets 'unset' (cookieless, opted out by default), no replay, no identify", async () => {
    const { core, client } = setup();
    core.onRoute("/precos");
    core.identifyUser({ userId: "u1" });
    await core.load();
    expect(client.applyConsent).toHaveBeenCalledWith("unset");
    expect(client.pageview).toHaveBeenCalledWith("/precos");
    expect(client.startReplay).not.toHaveBeenCalled();
    expect(client.identify).not.toHaveBeenCalled();
  });

  it("granted (stored): opt in, replay on allowlisted page, identify with safe props only", async () => {
    const { core, client } = setup({ consent: "granted" });
    core.onRoute("/");
    await core.load();
    expect(client.applyConsent).toHaveBeenCalledWith("granted");
    expect(client.startReplay).toHaveBeenCalledTimes(1);
    core.identifyUser({ userId: "u1", organizationId: "o1", plan: "escala", billingStatus: "active", role: "admin" });
    core.identifyUser({ userId: "u1", organizationId: "o1", plan: "escala", billingStatus: "active", role: "admin" });
    expect(client.identify).toHaveBeenCalledTimes(1); // deduped
    expect(client.identify).toHaveBeenCalledWith("u1", {
      app_version: "0.85.0",
      organization_id: "o1",
      plan: "escala",
      billing_status: "active",
      role: "admin",
    });
  });

  it("denied: opt out, replay stopped, identify dropped, choice persisted", async () => {
    const { core, client, storage } = setup();
    core.onRoute("/");
    await core.load();
    core.setConsent("denied");
    expect(storage.data[CONSENT_STORAGE_KEY]).toBe("denied");
    expect(client.applyConsent).toHaveBeenLastCalledWith("denied");
    expect(client.startReplay).not.toHaveBeenCalled();
    core.identifyUser({ userId: "u1" });
    expect(client.identify).not.toHaveBeenCalled();
  });

  it("revoke (granted -> denied): replay stops at once, later identify dropped", async () => {
    const { core, client } = setup({ consent: "granted" });
    core.onRoute("/precos");
    await core.load();
    expect(client.isReplaying()).toBe(true);
    core.setConsent("denied");
    expect(client.stopReplay).toHaveBeenCalled();
    expect(client.isReplaying()).toBe(false);
    core.identifyUser({ userId: "u1" });
    expect(client.identify).not.toHaveBeenCalled();
  });

  it("granting later starts replay on an allowlisted page and notifies subscribers", async () => {
    const { core, client } = setup();
    const listener = vi.fn();
    core.subscribe(listener);
    core.onRoute("/entrar");
    await core.load();
    core.setConsent("granted");
    expect(client.startReplay).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalled();
  });
});

describe("replay stop on navigation (the SPA trap)", () => {
  it("stops the moment the path leaves the allowlist, restarts when it comes back", async () => {
    const { core, client } = setup({ consent: "granted" });
    core.onRoute("/precos");
    await core.load();
    expect(client.isReplaying()).toBe(true);
    for (const leave of ["/app/entrada", "/comecar", "/f/x"]) {
      core.onRoute("/precos");
      expect(client.isReplaying()).toBe(true);
      core.onRoute(leave);
      expect(client.isReplaying(), leave).toBe(false);
    }
    const stops = client.stopReplay.mock.calls.length;
    expect(stops).toBeGreaterThanOrEqual(3);
  });

  it("stops already when a navigation to /app starts (before it commits)", async () => {
    const { core, client } = setup({ consent: "granted" });
    core.onRoute("/entrar");
    await core.load();
    core.onNavigationStart("/app/painel");
    expect(client.stopReplay).toHaveBeenCalled();
    expect(client.isReplaying()).toBe(false);
  });

  it("never starts replay inside /app even with consent", async () => {
    const { core, client } = setup({ consent: "granted" });
    core.onRoute("/app/entrada");
    await core.load();
    core.onRoute("/app/contatos");
    expect(client.startReplay).not.toHaveBeenCalled();
  });
});

describe("pageviews, app tabs, silent routes", () => {
  it("public pageviews deduped by template; /app sends app_tab_viewed per tab change only", async () => {
    const { core, client } = setup();
    await core.load();
    core.onRoute("/precos");
    core.onRoute("/precos/");
    core.onRoute("/app/entrada");
    core.onRoute("/app/entrada/");
    core.onRoute("/app/contatos");
    expect(client.pageview.mock.calls).toEqual([["/precos"]]);
    expect(client.capture.mock.calls).toEqual([
      ["app_tab_viewed", { tab: "entrada" }],
      ["app_tab_viewed", { tab: "contatos" }],
    ]);
  });

  it("silent routes send nothing, not even explicit events", async () => {
    const { core, client } = setup({ consent: "granted" });
    await core.load();
    core.onRoute("/f/clinica");
    core.track("help_opened");
    core.trackPageview("/f/clinica");
    expect(client.pageview).not.toHaveBeenCalled();
    expect(client.capture).not.toHaveBeenCalled();
  });
});

describe("queue and flush", () => {
  it("queues before load, flushes in order after load", async () => {
    const { core, client } = setup();
    core.onRoute("/");
    core.track("cta_clicked", { location: "header", target: "signup" });
    core.track("signup_started");
    expect(core.queueLength()).toBe(3);
    expect(client.capture).not.toHaveBeenCalled();
    await core.load();
    expect(core.queueLength()).toBe(0);
    expect(client.pageview).toHaveBeenCalledWith("/");
    expect(client.capture.mock.calls.map((c) => c[0])).toEqual(["cta_clicked", "signup_started"]);
  });

  it("is bounded: overflow is dropped, never grows past the limit", async () => {
    const { core, client } = setup({ maxQueue: 3 });
    for (let i = 0; i < 10; i++) core.track("help_opened");
    expect(core.queueLength()).toBe(3);
    await core.load();
    expect(client.capture).toHaveBeenCalledTimes(3);
  });

  it("load failure (blocked script): queue dropped, everything becomes a no-op", async () => {
    const { core } = setup({ fail: true });
    core.track("help_opened");
    await core.load();
    expect(core.status()).toBe("failed");
    core.track("help_opened");
    expect(core.queueLength()).toBe(0);
  });

  it("loads only once", async () => {
    const { core, loadClient } = setup();
    await Promise.all([core.load(), core.load()]);
    await core.load();
    expect(loadClient).toHaveBeenCalledTimes(1);
  });

  it("reset after sign-out reaches the client and allows a new identify", async () => {
    const { core, client } = setup({ consent: "granted" });
    await core.load();
    core.identifyUser({ userId: "u1" });
    core.resetAnalytics();
    core.identifyUser({ userId: "u1" });
    expect(client.reset).toHaveBeenCalledTimes(1);
    expect(client.identify).toHaveBeenCalledTimes(2);
  });
});

describe("property safety", () => {
  it("safeProps keeps primitives and drops personal-data-looking strings and objects", () => {
    expect(safeProps({ tab: "entrada", n: 2, ok: true, email: "a@b.com", phone: "11987654321", obj: { a: 1 }, long: "x".repeat(65) })).toEqual({
      tab: "entrada",
      n: 2,
      ok: true,
    });
  });

  it("utmProps keeps safe stored values only", () => {
    expect(utmProps({ utmSource: "google", utmMedium: "cpc", utmCampaign: "joao@x.com" })).toEqual({ utm_source: "google", utm_medium: "cpc" });
    expect(utmProps({})).toEqual({});
  });
});
