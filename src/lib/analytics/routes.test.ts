import { describe, expect, it } from "vitest";
import {
  REPLAY_ROUTE_ALLOWLIST,
  appTabOf,
  autocaptureUrlAllowlist,
  isAutocaptureAllowed,
  isConsentBannerRoute,
  isReplayAllowed,
  isAppRoute,
  isSilentRoute,
  normalizePath,
  replayMasksAllText,
} from "./routes";

describe("normalizePath", () => {
  it.each([
    ["", "/"],
    ["/", "/"],
    ["/precos/", "/precos"],
    ["/PRECOS", "/precos"],
    ["/App/Entrada?conversation=x#y", "/app/entrada"],
    ["/%61pp/%65ntrada", "/app/entrada"],
    ["/%46/clinica", "/f/clinica"],
    ["//f//clinica/", "/f/clinica"],
    ["/promo%2", "/promo%2"],
  ])("%j -> %s", (input, expected) => {
    expect(normalizePath(input)).toBe(expected);
  });
});

describe("case and percent-encoding never bypass the policy", () => {
  it("silent routes", () => {
    for (const p of ["/F/minha-loja", "/%66/minha-loja", "/Admin/empresas", "/ADMIN", "/%61dmin/online", "/Notificacoes/desativar"]) {
      expect(isSilentRoute(p), p).toBe(true);
      expect(isConsentBannerRoute(p), p).toBe(false);
    }
  });
  it("/app is the app (no replay, no autocapture, no banner)", () => {
    for (const p of ["/APP/entrada", "/%61pp/entrada", "/App"]) {
      expect(isAppRoute(p), p).toBe(true);
      expect(isReplayAllowed(p), p).toBe(false);
      expect(isAutocaptureAllowed(p), p).toBe(false);
      expect(isConsentBannerRoute(p), p).toBe(false);
    }
    expect(appTabOf("/APP/Entrada")).toBe("entrada");
    expect(appTabOf("/%61pp")).toBe("painel");
  });
  it("/comecar keeps no banner and no replay in any case", () => {
    expect(isConsentBannerRoute("/Comecar")).toBe(false);
    expect(isReplayAllowed("/COMECAR")).toBe(false);
  });
  it("public pages are recognised in any case (same masking on /ENTRAR)", () => {
    expect(isReplayAllowed("/PRECOS/")).toBe(true);
    expect(replayMasksAllText("/Entrar")).toBe(true);
  });
});

describe("replay allowlist", () => {
  it("is exactly the public pages of the brief", () => {
    expect([...REPLAY_ROUTE_ALLOWLIST].sort()).toEqual(
      ["/", "/precos", "/funcionalidades", "/manifesto", "/developers", "/termos", "/privacidade", "/entrar"].sort(),
    );
  });

  it.each(["/", "/precos", "/precos/", "/entrar", "/privacidade"])("allows %s", (p) => {
    expect(isReplayAllowed(p)).toBe(true);
  });

  it.each([
    "/app",
    "/app/",
    "/app/entrada",
    "/app/configuracoes",
    "/comecar",
    "/f/x",
    "/f/clinica-x",
    "/notificacoes/desativar",
    "/admin",
    "/admin/empresas",
    "/developers/playground",
    "/precos/extra",
    "/apple",
    "/qualquer",
  ])("refuses %s", (p) => {
    expect(isReplayAllowed(p)).toBe(false);
  });

  it("/entrar masks all text; other public pages only inputs", () => {
    expect(replayMasksAllText("/entrar")).toBe(true);
    expect(replayMasksAllText("/")).toBe(false);
  });
});

describe("autocapture allowlist", () => {
  it("only marketing pages", () => {
    for (const p of ["/", "/precos", "/manifesto", "/developers/playground"]) expect(isAutocaptureAllowed(p), p).toBe(true);
    for (const p of ["/app/entrada", "/entrar", "/comecar", "/f/x", "/notificacoes/desativar"]) {
      expect(isAutocaptureAllowed(p), p).toBe(false);
    }
  });

  it("url regexes match marketing hrefs only (any query/hash), never /app or /entrar", () => {
    const res = autocaptureUrlAllowlist();
    const ok = (href: string) => res.some((r) => r.test(href));
    expect(ok("https://hnbcrm.com/")).toBe(true);
    expect(ok("https://hnbcrm.com/?utm_source=x")).toBe(true);
    expect(ok("https://hnbcrm.com/precos#calculadora")).toBe(true);
    expect(ok("https://hnbcrm.com/app/entrada")).toBe(false);
    expect(ok("https://hnbcrm.com/entrar")).toBe(false);
    expect(ok("https://hnbcrm.com/precos/extra")).toBe(false);
    expect(ok("https://hnbcrm.com/comecar")).toBe(false);
  });
});

describe("silent routes, banner routes, app tabs", () => {
  it("silent: customer forms and unsubscribe", () => {
    expect(isSilentRoute("/f/x")).toBe(true);
    expect(isSilentRoute("/notificacoes/desativar")).toBe(true);
    expect(isSilentRoute("/admin")).toBe(true);
    expect(isSilentRoute("/admin/empresas/k57abc123")).toBe(true);
    expect(isSilentRoute("/administracao")).toBe(false);
    expect(isSilentRoute("/precos")).toBe(false);
    expect(isSilentRoute("/forms")).toBe(false);
  });

  it("banner: public pages and /entrar; never /app, /comecar, /f, /notificacoes", () => {
    for (const p of ["/", "/precos", "/entrar", "/privacidade", "/pagina-que-nao-existe"]) expect(isConsentBannerRoute(p), p).toBe(true);
    for (const p of ["/app", "/app/painel", "/admin", "/admin/online", "/comecar", "/f/x", "/notificacoes/desativar"]) expect(isConsentBannerRoute(p), p).toBe(false);
  });

  it("appTabOf", () => {
    expect(appTabOf("/app")).toBe("painel");
    expect(appTabOf("/app/entrada")).toBe("entrada");
    expect(appTabOf("/app/formularios/abc/submissoes")).toBe("formularios");
    expect(appTabOf("/app/k57abc123")).toBeNull();
    expect(appTabOf("/apple")).toBeNull();
    expect(appTabOf("/precos")).toBeNull();
  });
});
