// Guarda dos catálogos de tradução (src/i18n/locales). Uma tradução com marcador diferente do
// original quebra a tela só naquele idioma, e ninguém que desenvolve em português vê:
//   - `{nome}` / `{0}` faltando ou a mais  -> variável some ou aparece crua;
//   - `<0>…</0>` diferente                  -> negrito/link some ou o React recebe tag sem par;
//   - `'{nome}'` (chave literal entre aspas ICU) alterada -> um `.replace("{nome}")` posterior não acha;
//   - ICU inválido                          -> a mensagem inteira cai no português.
// Tradução vazia é permitida (mostra o português).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import PO from "pofile";
import { compileMessage } from "@lingui/message-utils/compileMessage";

const marks = (s: string) => (s.match(/'\{[^}]*\}'|\{[^}]*\}|<\/?\d+\/?>/g) ?? []).sort().join(" ");

describe.each(["es", "en"])("catálogo %s", (locale) => {
  const po = PO.parse(readFileSync(`src/i18n/locales/${locale}/messages.po`, "utf8"));
  const translated = po.items.filter((it) => !it.obsolete && (it.msgstr[0] ?? "").trim() !== "");

  it("toda tradução tem os mesmos marcadores do texto em português", () => {
    const bad = translated
      .filter((it) => marks(it.msgstr[0]) !== marks(it.msgid))
      .map((it) => `${it.references[0] ?? "?"}: "${it.msgid}" -> "${it.msgstr[0]}"`);
    expect(bad).toEqual([]);
  });

  it("toda tradução é ICU válido", () => {
    const bad: string[] = [];
    for (const it of translated) {
      try {
        compileMessage(it.msgstr[0]);
      } catch {
        bad.push(`${it.references[0] ?? "?"}: "${it.msgstr[0]}"`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("espaço no começo e no fim é o do original (texto colado a uma tag ou variável)", () => {
    const edge = (s: string) => [/^\s*/.exec(s)![0].length > 0, /\s*$/.exec(s)![0].length > 0].join();
    const bad = translated.filter((it) => edge(it.msgstr[0]) !== edge(it.msgid)).map((it) => `"${it.msgid}"`);
    expect(bad).toEqual([]);
  });
});
