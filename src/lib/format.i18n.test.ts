import { afterEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@lingui/core";
import { generateMessageId } from "@lingui/message-utils/generateMessageId";
import "@/i18n";
import {
  formatCount,
  formatDate,
  formatDayLabel,
  formatDueRelative,
  formatMoney,
  formatRelative,
  formatRelativeParts,
  formatUsd,
  parseDecimal,
} from "./format";

const NOW = Date.UTC(2025, 2, 9, 12, 0);
const MIN = 60_000;
const TS = Date.UTC(2025, 2, 9, 2, 30);
const UTC = { timeZone: "UTC" };

function activate(locale: "es" | "en", messages: Record<string, string> = {}) {
  const compiled: Record<string, string> = {};
  for (const [src, out] of Object.entries(messages)) compiled[generateMessageId(src)] = out;
  i18n.loadAndActivate({ locale, messages: compiled });
}

afterEach(() => {
  vi.unstubAllGlobals();
  i18n.loadAndActivate({ locale: "pt-BR", messages: {} });
});

describe("tempo relativo traduzido", () => {
  it("espanhol", () => {
    activate("es", {
      agora: "ahora",
      "há {minutes} min": "hace {minutes} min",
      "há {hours} h": "hace {hours} h",
      "há {days} dias": "hace {days} días",
      "{daysAgo}d atrás": "hace {daysAgo} d",
      Ontem: "Ayer",
      Hoje: "Hoy",
    });
    expect(formatRelative(NOW, NOW)).toBe("ahora");
    expect(formatRelative(NOW - 5 * MIN, NOW)).toBe("hace 5 min");
    expect(formatRelative(NOW - 180 * MIN, NOW)).toBe("hace 3 h");
    expect(formatRelative(NOW - 2 * 24 * 60 * MIN, NOW)).toBe("hace 2 días");
    expect(formatDueRelative(NOW - 3 * 86_400_000, NOW)).toMatch(/^hace 3 d$/);
    expect(formatDayLabel(NOW, NOW, UTC)).toBe("Hoy");
  });
  it("inglês", () => {
    activate("en", { agora: "now", "há {minutes} min": "{minutes} min ago", Ontem: "Yesterday" });
    expect(formatRelative(NOW, NOW)).toBe("now");
    expect(formatRelative(NOW - 5 * MIN, NOW)).toBe("5 min ago");
    expect(formatDayLabel(NOW - 86_400_000, NOW, UTC)).toBe("Yesterday");
  });
  it("sem tradução cai no português", () => {
    activate("en");
    expect(formatRelative(NOW - 5 * MIN, NOW)).toBe("há 5 min");
  });
});

describe("formatRelativeParts: kind independe do idioma", () => {
  const cases: [number | null, string][] = [
    [NOW, "now"],
    [NOW + 10 * MIN, "now"],
    [NOW - 5 * MIN, "ago"],
    [NOW - 3 * 60 * MIN, "ago"],
    [NOW - 6 * 24 * 60 * MIN, "ago"],
    [NOW - 8 * 24 * 60 * MIN, "date"],
    [null, "empty"],
  ];
  it.each(["pt-BR", "es", "en"] as const)("%s", (locale) => {
    if (locale === "pt-BR") i18n.loadAndActivate({ locale, messages: {} });
    else activate(locale, { agora: "XXX", "há {minutes} min": "YYY" });
    for (const [ts, kind] of cases) expect(formatRelativeParts(ts as number, NOW).kind).toBe(kind);
  });
  it("em português o texto é o de sempre", () => {
    expect(formatRelativeParts(NOW - 5 * MIN, NOW)).toEqual({ kind: "ago", text: "há 5 min" });
    expect(formatRelativeParts(null as unknown as number, NOW)).toEqual({ kind: "empty", text: "—" });
  });
});

describe("data e números seguem o idioma e a região", () => {
  it("en-US vs en-AU vs es", () => {
    activate("en");
    vi.stubGlobal("navigator", { languages: ["en-US"] });
    expect(formatDate(TS, UTC)).toBe("03/09/2025");
    vi.stubGlobal("navigator", { languages: ["en-AU"] });
    expect(formatDate(TS, UTC)).toBe("09/03/2025");
    activate("es");
    vi.stubGlobal("navigator", { languages: [] });
    expect(formatDate(TS, UTC)).toBe("09/03/2025");
  });
  it("pt-BR ignora a região do navegador", () => {
    vi.stubGlobal("navigator", { languages: ["en-US"] });
    expect(formatDate(TS, UTC)).toBe("09/03/2025");
    expect(formatCount(1234567)).toBe("1.234.567");
  });
  it("dinheiro e contagem", () => {
    activate("en");
    vi.stubGlobal("navigator", { languages: ["en-US"] });
    expect(formatCount(1234567)).toBe("1,234,567");
    expect(formatMoney(1500, "BRL")).toBe("R$1,500.00");
    expect(formatMoney(1500, "USD")).toBe("$1,500.00");
    expect(formatUsd(0.001)).toBe("menos de US$ 0,01");
  });
  it("parseDecimal aceita vírgula e ponto em qualquer idioma", () => {
    activate("en");
    expect(parseDecimal("12,5")).toBe(12.5);
    expect(parseDecimal("12.5")).toBe(12.5);
    expect(parseDecimal("1,234.5")).toBeNull();
  });
});
