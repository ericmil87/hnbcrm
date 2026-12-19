import { describe, expect, it } from "vitest";
import {
  accountLocaleAction,
  enabledLocales,
  isForeignLocalLocale,
  localeFixedByPath,
  localeFromPathPrefix,
  localeToAdoptOnLeave,
  matchUiLocale,
  planLocaleSync,
  resolveLocale,
  shouldPushLocalLocaleToServer,
  suggestLocale,
} from "./locale";

const ALL = ["pt-BR", "es", "en"] as const;

describe("enabledLocales", () => {
  it("sem a variável só existe o português", () => {
    expect(enabledLocales(undefined)).toEqual(["pt-BR"]);
    expect(enabledLocales("")).toEqual(["pt-BR"]);
  });
  it("lê a lista, ignora lixo e mantém o português primeiro", () => {
    expect(enabledLocales("en, es")).toEqual(["pt-BR", "es", "en"]);
    expect(enabledLocales("es,fr,")).toEqual(["pt-BR", "es"]);
    expect(enabledLocales("pt-BR")).toEqual(["pt-BR"]);
  });
});

describe("matchUiLocale", () => {
  it("casa pelo idioma, não pela região", () => {
    expect(matchUiLocale("es-MX")).toBe("es");
    expect(matchUiLocale("en-AU")).toBe("en");
    expect(matchUiLocale("pt-PT")).toBe("pt-BR");
    expect(matchUiLocale("EN_us")).toBe("en");
  });
  it("idioma sem suporte ou valor inválido não casa", () => {
    expect(matchUiLocale("fr-FR")).toBeUndefined();
    expect(matchUiLocale("")).toBeUndefined();
    expect(matchUiLocale(null)).toBeUndefined();
  });
});

describe("idioma pela URL", () => {
  it("prefixo /es e /en", () => {
    expect(localeFromPathPrefix("/es")).toBe("es");
    expect(localeFromPathPrefix("/en/pricing")).toBe("en");
    expect(localeFromPathPrefix("/entrar")).toBeUndefined();
    expect(localeFromPathPrefix("/essencial")).toBeUndefined();
    expect(localeFromPathPrefix("/")).toBeUndefined();
  });
  it("página pública pré-renderizada sem prefixo é sempre português", () => {
    expect(localeFixedByPath("/")).toBe("pt-BR");
    expect(localeFixedByPath("/precos")).toBe("pt-BR");
    expect(localeFixedByPath("/app/inbox")).toBeUndefined();
    expect(localeFixedByPath("/entrar")).toBeUndefined();
  });
  it("formulário público de uma organização não segue o idioma do aparelho", () => {
    expect(localeFixedByPath("/f/contato")).toBe("pt-BR");
    expect(resolveLocale({ enabled: ALL, pathname: "/f/contato", local: "es" })).toBe("pt-BR");
    expect(localeFixedByPath("/funcionalidades-x")).toBeUndefined();
  });
});

describe("resolveLocale", () => {
  it("URL vence conta e aparelho", () => {
    expect(resolveLocale({ enabled: ALL, pathname: "/es/precios", server: "en", local: "en" })).toBe("es");
    expect(resolveLocale({ enabled: ALL, pathname: "/precos", server: "en", local: "es" })).toBe("pt-BR");
  });
  it("conta vence aparelho; aparelho vence o padrão", () => {
    expect(resolveLocale({ enabled: ALL, pathname: "/app", server: "en", local: "es" })).toBe("en");
    expect(resolveLocale({ enabled: ALL, pathname: "/app", local: "es" })).toBe("es");
    expect(resolveLocale({ enabled: ALL, pathname: "/app" })).toBe("pt-BR");
  });
  it("idioma não liberado nunca é escolhido (fundação publicada sem tradução)", () => {
    expect(resolveLocale({ enabled: ["pt-BR"], pathname: "/app", server: "es", local: "en" })).toBe("pt-BR");
    expect(resolveLocale({ enabled: ["pt-BR"], pathname: "/es/precios" })).toBe("pt-BR");
    expect(resolveLocale({ enabled: ["pt-BR", "es"], pathname: "/app", server: "en", local: "es" })).toBe("es");
  });
  it("valor inválido é ignorado", () => {
    expect(resolveLocale({ enabled: ALL, pathname: "/app", server: 42, local: "fr" })).toBe("pt-BR");
  });
});

describe("suggestLocale", () => {
  it("sugere o primeiro idioma do navegador que temos, se for outro", () => {
    expect(suggestLocale({ enabled: ALL, current: "pt-BR", navigatorLanguages: ["es-AR", "en"] })).toBe("es");
    expect(suggestLocale({ enabled: ALL, current: "pt-BR", navigatorLanguages: ["fr", "en-AU"] })).toBe("en");
  });
  it("não sugere o idioma atual, nem um não liberado", () => {
    expect(suggestLocale({ enabled: ALL, current: "pt-BR", navigatorLanguages: ["pt-BR", "en"] })).toBeUndefined();
    expect(suggestLocale({ enabled: ["pt-BR"], current: "pt-BR", navigatorLanguages: ["es"] })).toBeUndefined();
    expect(suggestLocale({ enabled: ALL, current: "pt-BR", navigatorLanguages: [] })).toBeUndefined();
  });
});

describe("aparelho × conta", () => {
  it("idioma deixado por outra conta no aparelho não é desta pessoa", () => {
    expect(isForeignLocalLocale({ owner: "u1", userId: "u2" })).toBe(true);
    expect(isForeignLocalLocale({ owner: "u1", userId: "u1" })).toBe(false);
    expect(isForeignLocalLocale({ owner: null, userId: "u1" })).toBe(false);
  });
  it("sobe o idioma do aparelho uma vez, só se a conta não tem e não é de outra pessoa", () => {
    expect(shouldPushLocalLocaleToServer({ local: "es", userId: "u1" })).toBe(true);
    expect(shouldPushLocalLocaleToServer({ local: "es", owner: "u1", userId: "u1" })).toBe(true);
    expect(shouldPushLocalLocaleToServer({ local: "es", owner: "u2", userId: "u1" })).toBe(false);
    expect(shouldPushLocalLocaleToServer({ server: "en", local: "es", userId: "u1" })).toBe(false);
    expect(shouldPushLocalLocaleToServer({ local: "pt-BR", userId: "u1" })).toBe(false);
    expect(shouldPushLocalLocaleToServer({ local: "xx", userId: "u1" })).toBe(false);
  });
  it("valor da conta diferente do que está na tela pede recarga; igual, vazio ou não liberado, não", () => {
    expect(accountLocaleAction({ enabled: ALL, server: "es", active: "pt-BR" })).toBe("reload");
    expect(accountLocaleAction({ enabled: ALL, server: "pt-BR", active: "es" })).toBe("reload");
    expect(accountLocaleAction({ enabled: ALL, server: "es", active: "es" })).toBe("keep");
    expect(accountLocaleAction({ enabled: ALL, server: undefined, active: "es" })).toBe("keep");
    expect(accountLocaleAction({ enabled: ["pt-BR"], server: "es", active: "pt-BR" })).toBe("keep");
  });
});

describe("planLocaleSync", () => {
  const base = { enabled: ALL, userId: "u1", active: "pt-BR" as const };
  it("só português liberado: não faz nada, mesmo com valores gravados", () => {
    expect(planLocaleSync({ ...base, enabled: ["pt-BR"], server: "es", local: "en", owner: "u2" })).toEqual({ clearLocal: false });
  });
  it("conta sem idioma e aparelho sem idioma: nada", () => {
    expect(planLocaleSync(base)).toEqual({ clearLocal: false });
  });
  it("conta diz espanhol e a tela está em português: grava no aparelho e recarrega", () => {
    expect(planLocaleSync({ ...base, server: "es" })).toEqual({ clearLocal: false, writeLocal: "es", reloadTo: "es" });
  });
  it("conta e tela iguais, aparelho já com dono: nada", () => {
    expect(planLocaleSync({ ...base, server: "es", local: "es", owner: "u1", active: "es" })).toEqual({ clearLocal: false });
  });
  it("escolheu deslogado (sem dono): sobe para a conta, sem recarregar", () => {
    expect(planLocaleSync({ ...base, local: "es", active: "es" })).toEqual({ clearLocal: false, push: "es" });
  });
  it("idioma deixado por outra conta: limpa e volta ao português", () => {
    expect(planLocaleSync({ ...base, local: "es", owner: "u2", active: "es" })).toEqual({ clearLocal: true, reloadTo: "pt-BR" });
  });
  it("idioma de outra conta no aparelho, mas a minha conta tem o dela: vale o da conta", () => {
    expect(planLocaleSync({ ...base, server: "en", local: "es", owner: "u2", active: "es" })).toEqual({
      clearLocal: true,
      writeLocal: "en",
      reloadTo: "en",
    });
  });
  it("conta voltou para português em outro aparelho: recarrega em português", () => {
    expect(planLocaleSync({ ...base, server: "pt-BR", local: "es", owner: "u1", active: "es" })).toEqual({
      clearLocal: false,
      writeLocal: "pt-BR",
      reloadTo: "pt-BR",
    });
  });
});

describe("localeToAdoptOnLeave", () => {
  it("leaving /es for the sign-up adopts the language when the device has no choice", () => {
    expect(localeToAdoptOnLeave({ enabled: ALL, from: "es", to: "/comecar", stored: null })).toBe("es");
    expect(localeToAdoptOnLeave({ enabled: ALL, from: "en", to: "/comecar", stored: "fr" })).toBe("en");
  });
  it("never towards the login: an existing account must not change language by navigation", () => {
    expect(localeToAdoptOnLeave({ enabled: ALL, from: "es", to: "/entrar", stored: null })).toBeUndefined();
    expect(localeToAdoptOnLeave({ enabled: ALL, from: "es", to: "/developers/playground", stored: undefined })).toBeUndefined();
    expect(localeToAdoptOnLeave({ enabled: ALL, from: "es", to: "/comecarx", stored: null })).toBeUndefined();
  });
  it("never over an existing choice", () => {
    expect(localeToAdoptOnLeave({ enabled: ALL, from: "es", to: "/comecar", stored: "pt-BR" })).toBeUndefined();
    expect(localeToAdoptOnLeave({ enabled: ALL, from: "es", to: "/comecar", stored: "en" })).toBeUndefined();
  });
  it("never towards the app or the admin (would be pushed to the account)", () => {
    expect(localeToAdoptOnLeave({ enabled: ALL, from: "es", to: "/app", stored: null })).toBeUndefined();
    expect(localeToAdoptOnLeave({ enabled: ALL, from: "es", to: "/app/painel", stored: null })).toBeUndefined();
    expect(localeToAdoptOnLeave({ enabled: ALL, from: "es", to: "/admin/uso", stored: null })).toBeUndefined();
  });
  it("nothing from a Portuguese page or from a language not enabled", () => {
    expect(localeToAdoptOnLeave({ enabled: ALL, from: undefined, to: "/comecar", stored: null })).toBeUndefined();
    expect(localeToAdoptOnLeave({ enabled: ALL, from: "pt-BR", to: "/comecar", stored: null })).toBeUndefined();
    expect(localeToAdoptOnLeave({ enabled: ["pt-BR"], from: "es", to: "/comecar", stored: null })).toBeUndefined();
  });
});
