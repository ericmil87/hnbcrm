// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { LOST_REASON_KEYS } from "../../convex/lib/lostReasons";
import { LOST_REASON_TEXT, lostReasonLine } from "../../convex/lib/lostReasonText";
import { LOST_REASON_LABELS, lostReasonDisplay } from "./lostReasonLabels";

/** msgid → msgstr do catálogo (a entrada sem contexto e a do contexto "motivo de perda"). */
function catalog(locale: "es" | "en"): Map<string, string> {
  const po = readFileSync(new URL(`../i18n/locales/${locale}/messages.po`, import.meta.url), "utf8");
  const out = new Map<string, string>();
  for (const block of po.split("\n\n")) {
    const id = block.match(/^msgid "(.*)"$/m)?.[1];
    const str = block.match(/^msgstr "(.*)"$/m)?.[1];
    const context = block.match(/^msgctxt "(.*)"$/m)?.[1];
    if (id && str && (context === undefined || context === "motivo de perda")) {
      if (context !== undefined || !out.has(id)) out.set(id, str);
    }
  }
  return out;
}

describe("rótulos dos motivos de perda", () => {
  test("o texto do servidor é o mesmo das telas, nos três idiomas", () => {
    const es = catalog("es");
    const en = catalog("en");
    for (const key of LOST_REASON_KEYS) {
      const pt = LOST_REASON_LABELS[key];
      expect(LOST_REASON_TEXT["pt-BR"][key]).toBe(pt);
      expect(LOST_REASON_TEXT.es[key]).toBe(es.get(pt));
      expect(LOST_REASON_TEXT.en[key]).toBe(en.get(pt));
    }
    // Rótulos pt-BR únicos: a Central agrupa e lista por eles.
    expect(new Set(Object.values(LOST_REASON_TEXT["pt-BR"])).size).toBe(LOST_REASON_KEYS.length);
  });

  test("rótulo + detalhe; sem chave, o texto; rótulo de reserva não se repete", () => {
    expect(lostReasonDisplay("price", "queria 10% de desconto")).toBe("Preço · queria 10% de desconto");
    expect(lostReasonDisplay("price", "Preço")).toBe("Preço");
    expect(lostReasonDisplay(undefined, " sumiu ")).toBe("sumiu");
    expect(lostReasonDisplay("inexistente", null)).toBe("");
    expect(lostReasonLine("price", null, "en")).toBe("Price");
    expect(lostReasonLine("price", "Preço", "es")).toBe("Precio");
    expect(lostReasonLine(undefined, undefined)).toBe("");
  });
});
