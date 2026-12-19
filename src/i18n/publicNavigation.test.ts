import { describe, expect, it, vi } from "vitest";
import { installPublicNavigationGuard, publicNavigationReload } from "./publicNavigation";
import type { UiLocale } from "./locale";

const ALL: readonly UiLocale[] = ["pt-BR", "es", "en"];

describe("publicNavigationReload", () => {
  it("app em espanhol indo para a página inicial abre /es com carga completa", () => {
    expect(publicNavigationReload({ pathname: "/", active: "es", enabled: ALL })).toBe("/es");
    expect(publicNavigationReload({ pathname: "/precos", search: "?a=1", hash: "#planos", active: "en", enabled: ALL })).toBe(
      "/en/precos?a=1#planos",
    );
  });

  it("português na página em português segue sem recarregar", () => {
    expect(publicNavigationReload({ pathname: "/", active: "pt-BR", enabled: ALL })).toBeUndefined();
    expect(publicNavigationReload({ pathname: "/precos", active: "pt-BR", enabled: ALL })).toBeUndefined();
  });

  it("telas que seguem o idioma da pessoa não recarregam", () => {
    for (const pathname of ["/app", "/app/inbox", "/entrar", "/comecar", "/admin"]) {
      expect(publicNavigationReload({ pathname, active: "es", enabled: ALL })).toBeUndefined();
    }
  });

  it("formulário público só existe em português: recarrega a mesma URL", () => {
    expect(publicNavigationReload({ pathname: "/f/abc", search: "?x=1", active: "es", enabled: ALL })).toBe("/f/abc?x=1");
  });

  it("idioma ativo que o build não oferece recarrega a própria página em português", () => {
    expect(publicNavigationReload({ pathname: "/precos", active: "es", enabled: ["pt-BR"] })).toBe("/precos");
  });
});

describe("installPublicNavigationGuard", () => {
  function fakeRouter(pathname: string) {
    const listeners: Array<(s: ReturnType<typeof state>) => void> = [];
    const state = (path: string, pending?: string) => ({
      location: { pathname: path, search: "", hash: "" },
      navigation: { location: pending ? { pathname: pending, search: "", hash: "" } : undefined },
    });
    return {
      state: state(pathname),
      subscribe(fn: (s: ReturnType<typeof state>) => void) {
        listeners.push(fn);
        return () => undefined;
      },
      emit: (path: string, pending?: string) => listeners.forEach((fn) => fn(state(path, pending))),
    };
  }

  it("age na navegação anunciada, uma vez só", () => {
    const router = fakeRouter("/app");
    const assign = vi.fn();
    installPublicNavigationGuard(router, { active: () => "es", enabled: ALL, assign });
    router.emit("/app", "/");
    router.emit("/");
    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith("/es");
  });

  it("não age dentro do app nem em português", () => {
    const router = fakeRouter("/app");
    const assign = vi.fn();
    installPublicNavigationGuard(router, { active: () => "es", enabled: ALL, assign });
    router.emit("/app/inbox");
    expect(assign).not.toHaveBeenCalled();
    const pt = fakeRouter("/app");
    installPublicNavigationGuard(pt, { active: () => "pt-BR", enabled: ALL, assign });
    pt.emit("/");
    expect(assign).not.toHaveBeenCalled();
  });
});
