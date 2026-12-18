// Roda no projeto `backend-e-lib` (edge-runtime, sem o plugin do React): prova também que as macros
// do Lingui são expandidas em arquivos .ts puros (scripts/linguiVite.ts, linguiMacroOnly).
import { afterEach, describe, expect, it } from "vitest";
import { i18n } from "@lingui/core";
import { plural, t } from "@lingui/core/macro";
import { generateMessageId } from "@lingui/message-utils/generateMessageId";
import { defineCopy } from "./defineCopy";
import "./index";

const COPY = defineCopy(() => ({
  title: t`Conversas`,
  nested: { empty: t`Nenhuma conversa ainda` },
  count: (n: number) => plural(n, { one: "# conversa", other: "# conversas" }),
}));
const STEPS = defineCopy(() => [t`Primeiro`, t`Segundo`]);

function useSpanish() {
  i18n.loadAndActivate({
    locale: "es",
    messages: {
      [generateMessageId("Conversas")]: "Conversaciones",
      [generateMessageId("Nenhuma conversa ainda")]: "Aún no hay conversaciones",
      [generateMessageId("Primeiro")]: "Primero",
      [generateMessageId("{n, plural, one {# conversa} other {# conversas}}")]: "{n, plural, one {# conversación} other {# conversaciones}}",
    },
  });
}

afterEach(() => i18n.loadAndActivate({ locale: "pt-BR", messages: {} }));

describe("macros sem catálogo", () => {
  it("devolvem o texto em português (os asserts dos testes existentes continuam valendo)", () => {
    const nome = "Ana";
    expect(t`Olá, ${nome}`).toBe("Olá, Ana");
    expect(plural(1, { one: "# conversa", other: "# conversas" })).toBe("1 conversa");
    expect(plural(3, { one: "# conversa", other: "# conversas" })).toBe("3 conversas");
  });
});

describe("defineCopy", () => {
  it("lê como o objeto comum", () => {
    expect(COPY.title).toBe("Conversas");
    expect(COPY.nested.empty).toBe("Nenhuma conversa ainda");
    expect(COPY.count(2)).toBe("2 conversas");
    expect(Object.keys(COPY)).toEqual(["title", "nested", "count"]);
    expect("title" in COPY).toBe(true);
    expect({ ...COPY }.title).toBe("Conversas");
    expect(JSON.stringify(COPY.nested)).toBe('{"empty":"Nenhuma conversa ainda"}');
  });

  it("lê como o array comum", () => {
    expect(Array.isArray(STEPS)).toBe(true);
    expect(STEPS.length).toBe(2);
    expect(STEPS.map((s) => s.toUpperCase())).toEqual(["PRIMEIRO", "SEGUNDO"]);
    expect([...STEPS]).toEqual(["Primeiro", "Segundo"]);
    expect(STEPS[1]).toBe("Segundo");
    expect(JSON.stringify(STEPS)).toBe('["Primeiro","Segundo"]');
  });

  it("acompanha o idioma ativo; sem tradução, mostra o português", () => {
    useSpanish();
    expect(COPY.title).toBe("Conversaciones");
    expect(COPY.nested.empty).toBe("Aún no hay conversaciones");
    expect(COPY.count(1)).toBe("1 conversación");
    expect(STEPS.map((s) => s)).toEqual(["Primero", "Segundo"]);
    i18n.loadAndActivate({ locale: "pt-BR", messages: {} });
    expect(COPY.title).toBe("Conversas");
  });

  it("valor lido fora de função fica preso ao idioma do momento (por isso se lê dentro da função)", () => {
    const frozen = COPY.title;
    useSpanish();
    expect(frozen).toBe("Conversas");
    expect(COPY.title).toBe("Conversaciones");
  });

  it("seção guardada no nível de módulo continua viva (const t = COPY.nested)", () => {
    const section = COPY.nested;
    expect(section).toBe(COPY.nested);
    expect(section.empty).toBe("Nenhuma conversa ainda");
    useSpanish();
    expect(section.empty).toBe("Aún no hay conversaciones");
    expect({ ...section }).toEqual({ empty: "Aún no hay conversaciones" });
    expect(Object.keys(section)).toEqual(["empty"]);
  });

  it("lista dentro de objeto continua sendo array e acompanha o idioma", () => {
    const LISTS = defineCopy(() => ({ steps: [{ label: t`Primeiro` }, { label: t`Segundo` }] }));
    const steps = LISTS.steps;
    expect(Array.isArray(steps)).toBe(true);
    expect(steps.map((s) => s.label)).toEqual(["Primeiro", "Segundo"]);
    useSpanish();
    expect(steps[0].label).toBe("Primero");
    expect(JSON.stringify(steps)).toBe('[{"label":"Primero"},{"label":"Segundo"}]');
  });

  it("é somente leitura", () => {
    expect(() => {
      (COPY as { title: string }).title = "x";
    }).toThrow(TypeError);
  });
});
