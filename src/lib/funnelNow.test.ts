import { describe, expect, it } from "vitest";
import { funnelOf } from "./funnelNow";

const stage = (stageId: string, boardId: string, openValue?: { currency: string; total: number }[]) => ({ stageId, name: stageId, color: "#000", boardId, boardName: boardId, openValue });
const counts = {
  open: 6,
  openValue: [{ currency: "BRL", total: 300 }, { currency: "USD", total: 50 }],
  byStage: [{ stageId: "a", count: 3 }, { stageId: "b", count: 1 }, { stageId: "c", count: 2 }],
};
const stages = [
  stage("a", "vendas", [{ currency: "BRL", total: 100 }]),
  stage("b", "vendas", [{ currency: "BRL", total: 200 }, { currency: "USD", total: 50 }]),
  stage("c", "locacao", []),
];

describe("funnelOf", () => {
  it("sem filtro: o total da conta, e as etapas por funil", () => {
    const funnel = funnelOf(counts, stages);
    expect(funnel).toMatchObject({ open: 6, value: counts.openValue });
    expect(funnel.boards.map((b) => [b.boardId, b.stages.map((s) => s.count)])).toEqual([["vendas", [3, 1]], ["locacao", [2]]]);
  });

  it("com um funil: soma só as etapas dele, cada moeda à parte", () => {
    expect(funnelOf(counts, stages, "vendas")).toMatchObject({ open: 4, value: [{ currency: "BRL", total: 300 }, { currency: "USD", total: 50 }] });
    expect(funnelOf(counts, stages, "locacao")).toMatchObject({ open: 2, value: [] });
    expect(funnelOf(counts, stages, "outro")).toEqual({ boards: [], open: 0, value: [] });
  });

  it("servidor que não separa por etapa: valor do funil desconhecido, não zero", () => {
    expect(funnelOf(counts, [stage("a", "vendas")], "vendas").value).toBeUndefined();
  });
});
