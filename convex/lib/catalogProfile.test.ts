/** Perfil do produto: vocabulário livre por empresa, leitura/escrita nos atributos, recomendação. */
import { describe, expect, test } from "vitest";
import {
  detectProfile,
  matchProfile,
  mergeTemplate,
  normalizeTrait,
  PROFILE_TEMPLATES,
  readProfile,
  resolveWanted,
  validateProfileReply,
  writeProfile,
  ProfileValidationError,
  type Trait,
} from "./catalogProfile";

const OCASIAO = normalizeTrait({
  name: "Ocasião",
  values: [{ value: "dia" }, { value: "noite", synonyms: ["balada"] }, { value: "academia", synonyms: ["treino"] }],
});
const FAMILIA = normalizeTrait({ name: "Família olfativa", values: [{ value: "amadeirado", synonyms: ["madeira"] }, { value: "cítrico" }] });
const INTENSIDADE = normalizeTrait({ name: "Intensidade", multi: false, values: [{ value: "suave" }, { value: "marcante", synonyms: ["forte"] }] });
const TRAITS: Trait[] = [OCASIAO, FAMILIA, INTENSIDADE];

describe("vocabulário", () => {
  test("normaliza nome, tira repetidos ignorando acento e caixa e guarda a chave", () => {
    const trait = normalizeTrait({ name: "  Ocasião ", values: [{ value: "Noite" }, { value: "noite" }, { value: "  " }, { value: "Dia", synonyms: ["dia", "manhã"] }] });
    expect(trait).toEqual({
      name: "Ocasião",
      key: "ocasiao",
      multi: true,
      values: [{ value: "Noite", synonyms: [] }, { value: "Dia", synonyms: ["manhã"] }],
    });
  });

  test("recusa vazio, ponto e vírgula e textos longos", () => {
    expect(() => normalizeTrait({ name: "X", values: [] })).toThrow(ProfileValidationError);
    expect(() => normalizeTrait({ name: "X", values: [{ value: "a;b" }] })).toThrow("ponto e vírgula");
    expect(() => normalizeTrait({ name: "x".repeat(61), values: [{ value: "a" }] })).toThrow("60");
  });

  test("todos os modelos prontos são válidos e somar um modelo não duplica", () => {
    for (const template of PROFILE_TEMPLATES) for (const trait of template.traits) expect(() => normalizeTrait(trait)).not.toThrow();
    const perfumaria = PROFILE_TEMPLATES.find((t) => t.id === "perfumaria")!;
    const first = mergeTemplate([OCASIAO], perfumaria);
    expect(first.added).toBe(3);
    expect(first.extended).toBe(1); // Ocasião ganhou trabalho e encontro
    expect(first.traits.find((t) => t.key === "ocasiao")!.values.map((x) => x.value)).toEqual(["dia", "noite", "academia", "trabalho", "encontro"]);
    expect(mergeTemplate(first.traits, perfumaria)).toMatchObject({ added: 0, extended: 0 });
  });
});

describe("perfil nos atributos", () => {
  const attributes = [
    { name: "Ocasião", value: "Noite; treino; praia" },
    { name: "Família olfativa", value: "madeira" },
    { name: "Volume", value: "100ml" },
  ];

  test("lê valores e sinônimos como canônicos; o que não está na lista vai para unknown", () => {
    const { profile, unknown } = readProfile(attributes, TRAITS);
    expect(profile).toEqual({ ocasiao: ["noite", "academia"], "familia olfativa": ["amadeirado"] });
    expect(unknown).toEqual([{ name: "Ocasião", value: "praia" }]);
  });

  test("grava trocando só as características citadas e mantém os outros atributos", () => {
    const next = writeProfile(attributes, { ocasiao: ["dia"], intensidade: ["forte", "suave"] }, TRAITS);
    expect(next).toEqual([
      { name: "Família olfativa", value: "madeira" },
      { name: "Volume", value: "100ml" },
      { name: "Ocasião", value: "dia" },
      { name: "Intensidade", value: "marcante" },
    ]);
  });

  test("somar não repete e característica de um valor só fica com o novo", () => {
    const base = [{ name: "Ocasião", value: "noite" }, { name: "Intensidade", value: "suave" }];
    expect(writeProfile(base, { ocasiao: ["balada", "dia"], intensidade: ["marcante"] }, TRAITS, "add")).toEqual([
      { name: "Ocasião", value: "noite; dia" },
      { name: "Intensidade", value: "marcante" },
    ]);
    // Valor fora da lista não entra; característica sem valor some.
    expect(writeProfile(base, { ocasiao: ["praia"] }, TRAITS)).toEqual([{ name: "Intensidade", value: "suave" }]);
  });
});

describe("recomendação", () => {
  test("o pedido do modelo vale só dentro do vocabulário", () => {
    const { wanted, ignored } = resolveWanted(
      [
        { caracteristica: "ocasiao", valores: ["balada", "praia"] },
        { caracteristica: "Família Olfativa", valores: ["madeira"] },
        { caracteristica: "Cor", valores: ["azul"] },
      ],
      TRAITS,
    );
    expect(wanted).toEqual([{ key: "ocasiao", values: ["noite"] }, { key: "familia olfativa", values: ["amadeirado"] }]);
    expect(ignored).toEqual(["Ocasião: praia", "Cor"]);
  });

  test("motivo escrito pelo sistema a partir do que o produto atende", () => {
    const profile = { ocasiao: ["noite", "dia"], "familia olfativa": ["cítrico"] };
    expect(
      matchProfile(profile, [{ key: "ocasiao", values: ["noite"] }, { key: "familia olfativa", values: ["amadeirado"] }], TRAITS),
    ).toEqual({ matched: 1, reasons: ["Ocasião: noite"] });
  });

  test("acha característica citada na fala do cliente, inclusive 'noite' e sinônimos", () => {
    expect(detectProfile("quero um perfume amadeirado pra usar a noite, bem forte", TRAITS)).toEqual([
      { key: "ocasiao", values: ["noite"] },
      { key: "familia olfativa", values: ["amadeirado"] },
      { key: "intensidade", values: ["marcante"] },
    ]);
    // Palavra dentro de outra não conta ("diamante" não é "dia").
    expect(detectProfile("tem anel de diamante?", TRAITS)).toEqual([]);
  });
});

describe("sugestão da IA", () => {
  test("só códigos pedidos, só valores do vocabulário, um valor quando a característica pede", () => {
    const reply = JSON.stringify({
      produtos: [
        { codigo: "P1", perfil: { "Ocasião": ["noite", "praia"], Intensidade: ["forte", "suave"], Cor: ["azul"] } },
        { codigo: "XX", perfil: { "Ocasião": ["dia"] } },
        { codigo: "P2", perfil: { "Família olfativa": "madeira" } },
      ],
    });
    const out = validateProfileReply(reply, TRAITS, ["P1", "P2"]);
    expect(Object.fromEntries(out)).toEqual({
      P1: { ocasiao: ["noite"], intensidade: ["marcante"] },
      P2: { "familia olfativa": ["amadeirado"] },
    });
    expect(validateProfileReply("não é json", TRAITS, ["P1"]).size).toBe(0);
  });
});
