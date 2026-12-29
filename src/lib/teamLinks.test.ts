import { describe, expect, it } from "vitest";
import { NOW } from "@/test/teamFixture";
import { memberListPath, memberSheetPath } from "./teamLinks";

const days = { fromDay: "2026-12-01", toDay: "2026-12-30" };

describe("memberSheetPath", () => {
  it("leva o instante e o período", () => {
    expect(memberSheetPath("m1")).toBe("/app/equipe/m1");
    expect(memberSheetPath("m1", { now: NOW })).toBe(`/app/equipe/m1?em=${NOW}`);
    expect(memberSheetPath("m1", { now: NOW, period: { preset: "month" } })).toBe(`/app/equipe/m1?periodo=mes&em=${NOW}`);
    expect(memberSheetPath("m1", { period: { preset: "custom", ...days } })).toBe(
      "/app/equipe/m1?periodo=datas&de=2026-12-01&ate=2026-12-30"
    );
  });
});

describe("memberListPath", () => {
  it("foto de agora", () => {
    expect(memberListPath("none", { bucket: "stalled", now: NOW })).toBe(`/app/equipe/none/lista?balde=stalled&em=${NOW}`);
    expect(memberListPath("m1", { bucket: "stage", stageId: "s1", now: NOW })).toBe(
      `/app/equipe/m1/lista?balde=stage&etapa=s1&em=${NOW}`
    );
  });
  it("campo da conta: a chave do grupo vai inteira, mesmo com espaço e símbolo", () => {
    const path = memberListPath("m1", { bucket: "field", fieldKey: "imovel", fieldGroup: "opt:Casa & lote", now: NOW });
    const params = new URLSearchParams(path.split("?")[1]);
    expect(Object.fromEntries(params)).toEqual({ balde: "field", campo: "imovel", opcao: "opt:Casa & lote", em: String(NOW) });
  });
  it("período: os mesmos dias e, quando vem da equipe, a origem", () => {
    expect(memberListPath("m1", { bucket: "won", now: NOW, period: days })).toBe(
      `/app/equipe/m1/lista?balde=won&de=2026-12-01&ate=2026-12-30&em=${NOW}`
    );
    expect(memberListPath("all", { bucket: "received", period: { ...days, from: "team" } })).toBe(
      "/app/equipe/all/lista?balde=received&de=2026-12-01&ate=2026-12-30&origem=equipe"
    );
  });
});
