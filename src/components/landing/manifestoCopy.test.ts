// @vitest-environment node
// O manifesto só diz o que o servidor sustenta hoje, nas três línguas. Se uma destas frases passar a ser
// verdade, mude a regra no código primeiro e este teste depois.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import PO from "pofile";
import { MANIFESTO_CHAPTERS } from "./manifestoCopy";

const chapter = MANIFESTO_CHAPTERS.find((c) => c.id === "agente-de-fora")!;
const source = [chapter.title, ...chapter.paragraphs];

function translate(locale: string): string[] {
  const po = PO.parse(readFileSync(`src/i18n/locales/${locale}/messages.po`, "utf8"));
  return source.map((text) => po.items.find((it) => it.msgid === text && !it.obsolete)?.msgstr[0] ?? "");
}

describe("capítulos do manifesto", () => {
  it("ids únicos, e cada capítulo tem título e texto", () => {
    const ids = MANIFESTO_CHAPTERS.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const c of MANIFESTO_CHAPTERS) {
      expect(c.title.trim()).not.toBe("");
      expect(c.paragraphs.length).toBeGreaterThan(0);
    }
  });

  it("\"Traga o seu agente\" vem logo depois de \"tempo-real\" e antes de \"equipe-inteira\"", () => {
    const ids = MANIFESTO_CHAPTERS.map((c) => c.id);
    const at = ids.indexOf("agente-de-fora");
    expect(ids.slice(at - 1, at + 2)).toEqual(["tempo-real", "agente-de-fora", "equipe-inteira"]);
  });

  it.each(["es", "en"])("o capítulo está inteiro traduzido em %s", (locale) => {
    const texts = translate(locale);
    texts.forEach((text, i) => {
      expect(text.trim(), source[i]).not.toBe("");
      expect(text).not.toBe(source[i]);
    });
  });

  it.each([
    ["pt-BR", /sempre tem a palavra|por cima|assum|celular|prazo|comunidade|tudo o que faz/i],
    ["es", /siempre tiene la palabra|por encima|asum|celular|plazo|comunidad|todo lo que hace/i],
    ["en", /always has the (floor|last word)|talk over|takes? over|phone|deadline|community|everything it does/i],
  ])("não promete o que o servidor ainda não garante (%s)", (locale, forbidden) => {
    const text = locale === "pt-BR" ? source.join(" ") : translate(locale).join(" ");
    expect(text).not.toMatch(forbidden);
  });
});
