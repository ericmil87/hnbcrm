// @vitest-environment node
// Build guard: posthog-js is imported ONLY by src/lib/analytics/posthogClient.ts, which is reached only
// through a dynamic import (never the entry chunk, never the prerender). Also pins the region/host
// constants to vercel.json (strict JSON, cannot hold a comment) and the defense-in-depth attributes.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { POSTHOG_API_PATH, POSTHOG_ASSETS_HOST, POSTHOG_INGEST_HOST, POSTHOG_UI_HOST } from "./hosts";

const root = resolve(__dirname, "../../..");
const read = (rel: string) => readFileSync(resolve(root, rel), "utf8");
const FACADE_CLIENT = "src/lib/analytics/posthogClient.ts";

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx|mts|js|jsx)$/.test(name)) out.push(full);
  }
  return out;
}

const IMPORT_POSTHOG = /(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)["']posthog-js(?:\/[^"']*)?["']/;

describe("posthog-js single import point", () => {
  it("no file under src/ imports posthog-js except the façade client", () => {
    const offenders = walk(resolve(root, "src"))
      .map((f) => relative(root, f).split("\\").join("/"))
      .filter((f) => f !== FACADE_CLIENT && !/\.test\.tsx?$/.test(f))
      .filter((f) => IMPORT_POSTHOG.test(read(f)));
    expect(offenders, "import posthog-js only in src/lib/analytics/posthogClient.ts; call track()/… from @/lib/analytics").toEqual([]);
    expect(read(FACADE_CLIENT)).toMatch(IMPORT_POSTHOG);
  });

  it("the façade reaches the client only through a dynamic import; entry files never touch posthog", () => {
    const index = read("src/lib/analytics/index.ts");
    expect(index).toContain(`import("./posthogClient")`);
    expect(index).not.toMatch(/from\s+["']\.\/posthogClient["']/);
    // The entry only holds the build-time check; the façade is a dynamic import.
    const main = read("src/main.tsx");
    expect(main).toContain(`from "./lib/analytics/boot"`);
    expect(main).not.toMatch(/from ["']\.\/lib\/analytics["']/);
    expect(read("src/lib/analytics/boot.ts")).toContain(`import("./index")`);
    expect(read("src/lib/analytics/boot.ts")).not.toMatch(/^import \{[^}]*\} from ["']\.\/index["']/m);
    for (const f of ["src/main.tsx", "src/appRoutes.tsx", "src/lib/analytics/boot.ts", "src/lib/analytics/core.ts", "src/lib/analytics/routes.ts", "src/lib/analytics/sanitize.ts"]) {
      expect(read(f), f).not.toContain("posthogClient");
      expect(IMPORT_POSTHOG.test(read(f)), f).toBe(false);
    }
  });

  it("posthog-js is pinned to an exact version", () => {
    const pkg = JSON.parse(read("package.json")) as { dependencies: Record<string, string> };
    expect(pkg.dependencies["posthog-js"]).toMatch(/^\d+\.\d+\.\d+$/);
  });
});

describe("region / host: one place (hosts.ts) mirrored in vercel.json", () => {
  const vercel = JSON.parse(read("vercel.json")) as { rewrites: { source: string; destination: string }[] };
  const dest = (source: string) => vercel.rewrites.find((r) => r.source === source)?.destination;

  it("vercel.json rewrites point at POSTHOG_INGEST_HOST / POSTHOG_ASSETS_HOST", () => {
    expect(dest(`${POSTHOG_API_PATH}/static/:path(.*)`)).toBe(`${POSTHOG_ASSETS_HOST}/static/:path`);
    expect(dest(`${POSTHOG_API_PATH}/array/:path(.*)`)).toBe(`${POSTHOG_ASSETS_HOST}/array/:path`);
    expect(dest(`${POSTHOG_API_PATH}/:path(.*)`)).toBe(`${POSTHOG_INGEST_HOST}/:path`);
  });

  it("init uses the proxy path and the single ui_host constant (no host literal elsewhere in src)", () => {
    const client = read(FACADE_CLIENT);
    expect(client).toContain("api_host: POSTHOG_API_PATH");
    expect(client).toContain("ui_host: POSTHOG_UI_HOST");
    expect(POSTHOG_UI_HOST).toMatch(/^https:\/\//);
    const literal = /[a-z-]+\.i\.posthog\.com|(?:eu|us)\.posthog\.com/;
    const offenders = walk(resolve(root, "src"))
      .map((f) => relative(root, f).split("\\").join("/"))
      .filter((f) => f !== "src/lib/analytics/hosts.ts" && !/\.test\.tsx?$/.test(f) && !f.startsWith("src/pages/PrivacyPage"))
      .filter((f) => literal.test(read(f)));
    expect(offenders).toEqual([]);
  });

  it("the CSP needs no third-party PostHog host (everything goes through the same-origin proxy)", () => {
    const v = JSON.parse(read("vercel.json")) as { headers: { headers: { key: string; value: string }[] }[] };
    const csp = v.headers.flatMap((r) => r.headers).filter((h) => h.key.startsWith("Content-Security-Policy"));
    expect(csp.length).toBeGreaterThan(0);
    for (const h of csp) expect(h.value).not.toMatch(/posthog/);
  });
});

describe("defense in depth: recording blocked on /app and /comecar, text masked on /entrar", () => {
  it("wrapper-level ph-no-capture on the /app layout and the onboarding chat", () => {
    expect(read("src/components/layout/AuthLayout.tsx")).toMatch(/className="ph-no-capture contents"/);
    expect(read("src/components/onboarding-chat/OnboardingChatPage.tsx")).toMatch(/className="ph-no-capture contents"/);
  });
  it("/entrar root carries the mask-text attribute used by session_recording.maskTextSelector", () => {
    expect(read("src/components/AuthPage.tsx")).toContain("data-ph-mask-text");
    expect(read(FACADE_CLIENT)).toContain(`MASK_TEXT_ATTRIBUTE = "data-ph-mask-text"`);
    expect(read(FACADE_CLIENT)).toMatch(/disable_session_recording: true/);
    expect(read(FACADE_CLIENT)).toMatch(/maskAllInputs: true/);
  });

  it("replay URLs go through the sanitizer and network capture stays off", () => {
    const src = read(FACADE_CLIENT);
    // The recorder maps EVERY replay href (Meta, $url_changed, $pageview) through this option.
    expect(src).toMatch(/maskCapturedNetworkRequestFn: \(request\) => maskReplayRequestUrl\(request, window\.location\.origin\)/);
    expect(src).toMatch(/mask_personal_data_properties: true/);
    expect(src).toMatch(/recordHeaders: false/);
    expect(src).toMatch(/recordBody: false/);
    expect(src).toMatch(/capture_performance: false/);
  });

  it("feature flags off without killing remote config (replay depends on it)", () => {
    const src = read(FACADE_CLIENT);
    expect(src).toMatch(/advanced_disable_feature_flags: true/);
    expect(src).not.toMatch(/advanced_disable_flags\s*:/);
  });
});
