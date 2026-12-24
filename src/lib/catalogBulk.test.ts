import { describe, expect, it } from "vitest";
import { describeChange, type BulkRow, type ScreenChange } from "./catalogBulk";

const row: BulkRow = { name: "Vaso", priceCents: 1000, priceMode: "fixed" };
const describeWith = (change: ScreenChange, count: number, labels?: { singular: string; plural: string }) =>
  describeChange(change, Array<BulkRow>(count).fill(row), String, undefined, labels);

describe("concordância das confirmações em massa", () => {
  it.each<[ScreenChange, string, string]>([
    [{ kind: "delete" }, "1 item sai do catálogo. Não dá para desfazer.", "2 itens saem do catálogo. Não dá para desfazer."],
    [{ kind: "visible", visible: true }, "1 item: passa a aparecer no atendimento.", "2 itens: passam a aparecer no atendimento."],
    [{ kind: "visible", visible: false }, "1 item: sai do atendimento.", "2 itens: saem do atendimento."],
  ])("%o", (change, one, many) => {
    expect(describeWith(change, 1)).toBe(one);
    expect(describeWith(change, 2)).toBe(many);
  });

  it("usa o nome que a organização deu ao item", () => {
    const labels = { singular: "consulta", plural: "consultas" };
    expect(describeWith({ kind: "delete" }, 1, labels)).toBe("1 consulta sai do catálogo. Não dá para desfazer.");
  });
});
