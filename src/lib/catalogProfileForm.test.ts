import { describe, expect, test } from "vitest";
import { normalizeTrait } from "../../convex/lib/catalogProfile";
import {
  attributesFromText,
  profileEntries,
  profileFromText,
  profileSummary,
  setTraitInText,
  toggleValue,
  traitValuesFromText,
  traitValuesToText,
} from "./catalogProfileForm";

const TRAITS = [
  normalizeTrait({ name: "Ocasião", values: [{ value: "dia" }, { value: "noite" }] }),
  normalizeTrait({ name: "Intensidade", multi: false, values: [{ value: "suave" }, { value: "marcante" }] }),
];

describe("perfil no formulário do produto", () => {
  test("lê o perfil do texto de atributos", () => {
    expect(attributesFromText("Volume: 100ml\nlinha ruim\nOcasião: noite; dia")).toEqual([
      { name: "Volume", value: "100ml" },
      { name: "Ocasião", value: "noite; dia" },
    ]);
    expect(profileFromText("Ocasião: noite; dia", TRAITS)).toEqual({ ocasiao: ["noite", "dia"] });
  });

  test("troca uma característica e mantém as outras linhas, inclusive as inválidas", () => {
    const text = "Volume: 100ml\nOcasião: dia\nlinha ruim";
    expect(setTraitInText(text, TRAITS, "ocasiao", ["dia", "noite"])).toBe("Volume: 100ml\nOcasião: dia; noite\nlinha ruim");
    expect(setTraitInText(text, TRAITS, "ocasiao", [])).toBe("Volume: 100ml\nlinha ruim");
    expect(setTraitInText("", TRAITS, "intensidade", ["marcante"])).toBe("Intensidade: marcante");
  });

  test("um valor só troca; vários somam ou tiram", () => {
    expect(toggleValue(["suave"], "marcante", false)).toEqual(["marcante"]);
    expect(toggleValue(["dia"], "noite", true)).toEqual(["dia", "noite"]);
    expect(toggleValue(["dia", "noite"], "dia", true)).toEqual(["noite"]);
  });

  test("lista para enviar e resumo para mostrar", () => {
    const profile = { ocasiao: ["noite"], intensidade: [] as string[] };
    expect(profileEntries(profile)).toEqual([{ key: "ocasiao", values: ["noite"] }]);
    expect(profileSummary({ ocasiao: ["noite", "dia"], intensidade: ["marcante"] }, TRAITS)).toBe("Ocasião: noite, dia · Intensidade: marcante");
  });
});

describe("valores da característica em texto", () => {
  test("um por linha, sinônimos depois de dois-pontos; vai e volta", () => {
    const values = traitValuesFromText("dia\n noite: balada, noturno \n\n: sem nome\nacademia:");
    expect(values).toEqual([
      { value: "dia", synonyms: [] },
      { value: "noite", synonyms: ["balada", "noturno"] },
      { value: "academia", synonyms: [] },
    ]);
    expect(traitValuesToText(values)).toBe("dia\nnoite: balada, noturno\nacademia");
  });
});
