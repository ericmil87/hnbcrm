import { describe, expect, it } from "vitest";
import { memberListPath, memberSheetPath } from "./teamLinks";

describe("links da equipe", () => {
  it("ficha, com ou sem instante e período", () => {
    expect(memberSheetPath("m1")).toBe("/app/equipe/m1");
    expect(memberSheetPath("m1", { now: 60_000 })).toBe("/app/equipe/m1?em=60000");
    expect(memberSheetPath("m1", { period: "7d" })).toBe("/app/equipe/m1?periodo=7d");
  });

  it("lista leva o balde, a etapa e o mesmo now da leitura", () => {
    expect(memberListPath("none", { bucket: "open", now: 123 })).toBe("/app/equipe/none/lista?balde=open&em=123");
    expect(memberListPath("m1", { bucket: "stage", stageId: "s2", now: 5 })).toBe("/app/equipe/m1/lista?balde=stage&etapa=s2&em=5");
  });
});
