import { describe, expect, it } from "vitest";
import { catalogVocab, itemLabel, labelsOf } from "./catalogItemLabel";

describe("itemLabel", () => {
  it("singular sem número e com um; plural no resto, inclusive zero", () => {
    expect(itemLabel()).toBe("item");
    expect(itemLabel(1)).toBe("item");
    expect(itemLabel(0)).toBe("itens");
    expect(itemLabel(7)).toBe("itens");
  });
});

describe("nomes da organização", () => {
  const labels = { singular: "Índice", plural: "Índices" };

  it("só valem quando a organização salvou os dela", () => {
    expect(labelsOf({ labels, customLabels: true })).toEqual(labels);
    expect(labelsOf({ labels: { singular: "Item", plural: "Itens" }, customLabels: false })).toBeUndefined();
    expect(labelsOf(undefined)).toBeUndefined();
    expect(labelsOf(null)).toBeUndefined();
  });

  it("no meio da frase em minúscula, em título com maiúscula (com acento)", () => {
    const vocab = catalogVocab(labels);
    expect([vocab.one, vocab.many, vocab.One, vocab.Many]).toEqual(["índice", "índices", "Índice", "Índices"]);
    expect([vocab.of(1), vocab.of(3)]).toEqual(["índice", "índices"]);
  });

  it("sigla fica como foi digitada", () => {
    expect(itemLabel(2, { singular: "SKU", plural: "SKUs" })).toBe("SKUs");
  });

  it("sem nomes, item e itens", () => {
    const vocab = catalogVocab();
    expect([vocab.One, vocab.Many]).toEqual(["Item", "Itens"]);
  });
});
