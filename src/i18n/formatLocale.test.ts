import { afterEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@lingui/core";
import { formatLocale, formatLocaleFor } from "./formatLocale";
import "./index";

afterEach(() => {
  vi.unstubAllGlobals();
  i18n.loadAndActivate({ locale: "pt-BR", messages: {} });
});

describe("formatLocaleFor", () => {
  it("pt-BR é sempre pt-BR, qualquer que seja o navegador", () => {
    expect(formatLocaleFor("pt-BR", ["en-AU", "es-MX"])).toBe("pt-BR");
    expect(formatLocaleFor("pt-BR")).toBe("pt-BR");
  });
  it("en/es pegam a primeira região do navegador no mesmo idioma", () => {
    expect(formatLocaleFor("en", ["pt-BR", "en-AU", "en-US"])).toBe("en-AU");
    expect(formatLocaleFor("es", ["en-US", "es-MX"])).toBe("es-MX");
  });
  it("sem tag do idioma, usa o padrão", () => {
    expect(formatLocaleFor("en", ["pt-BR", "es-ES"])).toBe("en-US");
    expect(formatLocaleFor("es", [])).toBe("es");
    expect(formatLocaleFor("en", ["en", "en-GB"])).toBe("en");
  });
  it("ignora tag malformada", () => {
    expect(formatLocaleFor("en", ["en-!!", "en-GB"])).toBe("en-GB");
  });
});

describe("formatLocale", () => {
  it("lê o idioma ativo e navigator.languages", () => {
    vi.stubGlobal("navigator", { languages: ["en-AU"] });
    expect(formatLocale()).toBe("pt-BR");
    i18n.loadAndActivate({ locale: "en", messages: {} });
    expect(formatLocale()).toBe("en-AU");
    i18n.loadAndActivate({ locale: "es", messages: {} });
    expect(formatLocale()).toBe("es");
  });
  it("sem navigator usa o padrão", () => {
    vi.stubGlobal("navigator", undefined);
    i18n.loadAndActivate({ locale: "en", messages: {} });
    expect(formatLocale()).toBe("en-US");
  });
});
