import { describe, expect, it } from "vitest";
import {
  ALLOWED_QUERY_PARAMS,
  isIdLikeSegment,
  looksSensitive,
  maskReplayRequestUrl,
  sanitizeEvent,
  sanitizePath,
  sanitizeUrl,
} from "./sanitize";

const O = "https://hnbcrm.com";

describe("sanitizePath", () => {
  it.each([
    ["/", "/"],
    ["/precos", "/precos"],
    ["/precos/", "/precos"],
    ["/entrar", "/entrar"],
    ["/comecar", "/comecar"],
    ["/notificacoes/desativar", "/notificacoes/desativar"],
    ["/f/minha-clinica", "/f/:slug"],
    ["/f/k57abc123def456ghi789", "/f/:slug"],
    ["/app", "/app/painel"],
    ["/app/entrada", "/app/entrada"],
    ["/app/formularios/k57abc123def456ghi789/submissoes", "/app/formularios"],
    ["/app/k57abc123def456ghi789", "/app/:id"],
    ["/notificacoes/outra", "/notificacoes/:id"],
    ["/blog/k57abc123def456ghi789", "/blog/:id"],
    ["/joao@exemplo.com", "/:id"],
    ["/joao%40exemplo.com", "/:id"],
    ["/contato/+5511987654321", "/contato/:id"],
    ["/contato/11987654321", "/contato/:id"],
    ["/x/550e8400-e29b-41d4-a716-446655440000", "/x/:id"],
    ["/promo-natal", "/promo-natal"],
    ["/PRECOS", "/precos"],
    ["/F/Minha-Clinica", "/f/:slug"],
    ["/%66/minha-clinica", "/f/:slug"],
    ["/APP/Entrada/k57abc123def456ghi789", "/app/entrada"],
    ["/%61pp/%65ntrada", "/app/entrada"],
    ["/Notificacoes/Desativar", "/notificacoes/desativar"],
    ["//f/clinica", "/f/:slug"],
    ["/promo%2", "/:id"],
  ])("%s -> %s", (input, expected) => {
    expect(sanitizePath(input)).toBe(expected);
  });

  it("keeps placeholders (idempotent on templates)", () => {
    expect(sanitizePath("/f/:slug")).toBe("/f/:slug");
    expect(sanitizePath("/blog/:id")).toBe("/blog/:id");
  });
});

describe("sanitizeUrl", () => {
  it("drops the hash and every non-campaign param on public pages", () => {
    expect(sanitizeUrl(`${O}/precos?plano=escala&email=a@b.com#calculadora`, O)).toBe(`${O}/precos`);
  });

  it("keeps allowlisted campaign params with safe values; ad click ids never survive", () => {
    expect(sanitizeUrl(`${O}/?utm_source=google&utm_campaign=natal&x=1&gclid=abc123`, O)).toBe(
      `${O}/?utm_source=google&utm_campaign=natal`,
    );
    expect(sanitizeUrl(`${O}/precos?fbclid=IwAR0abc&msclkid=abc&ttclid=x&ref=parceiro`, O)).toBe(`${O}/precos?ref=parceiro`);
    for (const id of ["gclid", "gbraid", "wbraid", "fbclid", "msclkid", "ttclid", "li_fat_id"]) {
      expect(ALLOWED_QUERY_PARAMS, id).not.toContain(id);
    }
  });

  it("case and percent-encoding do not bypass the /app, /f and /admin rules", () => {
    expect(sanitizeUrl(`${O}/APP/Entrada?conversation=abc&utm_source=x`, O)).toBe(`${O}/app/entrada`);
    expect(sanitizeUrl(`${O}/%61pp/contatos?q=Maria`, O)).toBe(`${O}/app/contatos`);
    expect(sanitizeUrl(`${O}/F/Clinica-X?email=a@b.com&utm_source=insta`, O)).toBe(`${O}/f/:slug`);
    expect(sanitizeUrl(`${O}/%66/clinica?utm_source=insta`, O)).toBe(`${O}/f/:slug`);
    expect(sanitizeUrl(`${O}/Admin/empresas?utm_source=x`, O)).toBe(`${O}/admin/empresas`);
    expect(sanitizeUrl(`${O}/PRECOS/?utm_source=google`, O)).toBe(`${O}/precos?utm_source=google`);
  });

  it("drops campaign params whose value looks like personal data", () => {
    expect(sanitizeUrl(`${O}/?utm_source=joao@exemplo.com&utm_medium=11987654321&ref=ok`, O)).toBe(`${O}/?ref=ok`);
    expect(sanitizeUrl(`${O}/?utm_term=${"a".repeat(200)}`, O)).toBe(`${O}/`);
  });

  it("under /app only the first tab segment survives, no query at all", () => {
    expect(sanitizeUrl(`${O}/app/entrada?conversation=k57abc123def456ghi789&utm_source=x`, O)).toBe(`${O}/app/entrada`);
    expect(sanitizeUrl(`${O}/app/contatos?contact=k57abc123&q=Maria%20Silva`, O)).toBe(`${O}/app/contatos`);
  });

  it("silent routes lose their query (unsubscribe token) and the form slug", () => {
    expect(sanitizeUrl(`${O}/notificacoes/desativar?t=abc.def.ghi`, O)).toBe(`${O}/notificacoes/desativar`);
    expect(sanitizeUrl(`${O}/f/clinica-x?email=a@b.com&utm_source=insta`, O)).toBe(`${O}/f/:slug`);
  });

  it("external URLs keep only the origin; relative paths resolve to our origin", () => {
    expect(sanitizeUrl("https://www.google.com/search?q=joao+silva+11987654321", O)).toBe("https://www.google.com/");
    expect(sanitizeUrl("/app/tarefas?task=abc", O)).toBe(`${O}/app/tarefas`);
  });

  it("rejects non-http and garbage; keeps posthog's $direct marker", () => {
    expect(sanitizeUrl("mailto:a@b.com", O)).toBeNull();
    expect(sanitizeUrl("javascript:alert(1)", O)).toBeNull();
    expect(sanitizeUrl(42, O)).toBeNull();
    expect(sanitizeUrl("$direct", O)).toBe("$direct");
  });
});

describe("maskReplayRequestUrl (session_recording.maskCapturedNetworkRequestFn)", () => {
  it("turns the replay href into the sanitized template, keeping the other fields", () => {
    const out = maskReplayRequestUrl({ name: `${O}/precos?email=a@b.com&utm_source=google#x`, initiatorType: "fetch" }, O);
    expect(out).toEqual({ name: `${O}/precos?utm_source=google`, initiatorType: "fetch" });
  });
  it("drops query, hash and ids under /app and silent routes, whatever the case", () => {
    expect(maskReplayRequestUrl({ name: `${O}/APP/entrada/k57abc123def456ghi789?conversation=x` }, O).name).toBe(`${O}/app/entrada`);
    expect(maskReplayRequestUrl({ name: `${O}/notificacoes/desativar?t=abc.def` }, O).name).toBe(`${O}/notificacoes/desativar`);
  });
  it("other origins keep only the origin; garbage and $direct collapse to our origin", () => {
    expect(maskReplayRequestUrl({ name: "https://api.example.com/v1/users/joao@x.com?token=abc" }, O).name).toBe(
      "https://api.example.com/",
    );
    expect(maskReplayRequestUrl({ name: "javascript:alert(1)" }, O).name).toBe(`${O}/`);
    expect(maskReplayRequestUrl({ name: "$direct" }, O).name).toBe(`${O}/`);
    expect(maskReplayRequestUrl({}, O).name).toBe(`${O}/`);
  });
  it("reads the deprecated `url` field too and rewrites both", () => {
    expect(maskReplayRequestUrl({ url: `${O}/?gclid=abc` }, O)).toEqual({ url: `${O}/`, name: `${O}/` });
  });
});

describe("looksSensitive / isIdLikeSegment", () => {
  it("flags e-mails, phones, documents and tokens", () => {
    for (const v of ["a@b.com", "a%40b.com", "+55 (11) 98765-4321", "123.456.789-09", "k57abc123def456ghi789jkl012"]) {
      expect(looksSensitive(v), v).toBe(true);
    }
    for (const v of ["google", "black-friday", "newsletter_dez"]) expect(looksSensitive(v), v).toBe(false);
  });
  it("plain slugs are not ids", () => {
    expect(isIdLikeSegment("formularios")).toBe(false);
    expect(isIdLikeSegment("k57abc123def456")).toBe(true);
    expect(isIdLikeSegment("2026")).toBe(true);
    expect(isIdLikeSegment("Maria Silva")).toBe(true);
  });
});

describe("sanitizeEvent (before_send)", () => {
  const base = (event: string, properties: Record<string, unknown>) => ({ event, properties });

  it("ad click-id properties are always dropped (posthog's <masked> included); utm_* stay", () => {
    const out = sanitizeEvent(
      base("cta_clicked", { gclid: "abc", $initial_fbclid: "<masked>", utm_source: "google", $set_once: { $initial_msclkid: "x" } }),
      O,
      "/",
    )!;
    expect(out.properties).toMatchObject({ gclid: null, $initial_fbclid: null, utm_source: "google" });
    expect(out.properties.$set_once).toEqual({ $initial_msclkid: null });
  });

  it("case and percent-encoding do not escape the silent routes", () => {
    for (const path of ["/F/clinica", "/%66/clinica", "/Admin/empresas", "/NOTIFICACOES/desativar"]) {
      expect(sanitizeEvent(base("cta_clicked", { $pathname: path }), O, path), path).toBeNull();
    }
  });

  it("sanitizes every URL/path property, including $set/$set_once, and drops the page title", () => {
    const out = sanitizeEvent(
      base("$pageview", {
        $current_url: `${O}/app/entrada?conversation=abc`,
        $pathname: "/app/entrada/k57abc123def456ghi789",
        $referrer: "https://mail.example.com/inbox/joao@x.com",
        $session_entry_url: `${O}/?utm_source=a@b.com`,
        $session_entry_pathname: "/f/clinica",
        $session_entry_utm_source: "joao@x.com",
        utm_source: "google",
        title: "Maria Silva · HNBCRM",
        $set: { $current_url: `${O}/app/contatos?contact=x` },
        $set_once: { $initial_current_url: `${O}/precos?email=a@b.com`, $initial_utm_source: "11987654321" },
      }),
      O,
      "/app/entrada",
    )!;
    expect(out.properties).toMatchObject({
      $current_url: `${O}/app/entrada`,
      $pathname: "/app/entrada",
      $referrer: "https://mail.example.com/",
      $session_entry_url: `${O}/`,
      $session_entry_pathname: "/f/:slug",
      $session_entry_utm_source: null,
      utm_source: "google",
    });
    expect(out.properties).not.toHaveProperty("title");
    expect((out.properties.$set as Record<string, unknown>).$current_url).toBe(`${O}/app/contatos`);
    expect(out.properties.$set_once).toEqual({ $initial_current_url: `${O}/precos`, $initial_utm_source: null });
    expect(JSON.stringify(out)).not.toMatch(/@|Maria|11987654321|conversation=/);
  });

  it("drops every event on silent routes", () => {
    expect(sanitizeEvent(base("app_tab_viewed", { tab: "x" }), O, "/admin/empresas")).toBeNull();
    expect(sanitizeEvent(base("pricing_plan_clicked", { $pathname: "/precos" }), O, "/f/clinica")).toBeNull();
    expect(sanitizeEvent(base("$pageview", { $pathname: "/notificacoes/desativar" }), O, "/notificacoes/desativar")).toBeNull();
  });

  it("drops autocapture-type events outside the marketing allowlist, keeps them on marketing pages", () => {
    for (const path of ["/app/entrada", "/entrar", "/comecar"]) {
      expect(sanitizeEvent(base("$autocapture", { $pathname: path }), O, path), path).toBeNull();
      expect(sanitizeEvent(base("$rageclick", { $pathname: path }), O, path), path).toBeNull();
    }
    expect(sanitizeEvent(base("$autocapture", { $pathname: "/precos" }), O, "/precos")).not.toBeNull();
    // Stale $pathname from a marketing page while the live URL is /app: still dropped.
    expect(sanitizeEvent(base("$autocapture", { $pathname: "/precos" }), O, "/app/painel")).toBeNull();
  });

  it("passes explicit events in /app (sanitized) and null through", () => {
    expect(sanitizeEvent(base("app_tab_viewed", { tab: "entrada" }), O, "/app/entrada")).not.toBeNull();
    expect(sanitizeEvent(null, O, "/")).toBeNull();
  });
});
