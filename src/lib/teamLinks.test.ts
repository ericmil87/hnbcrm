import { describe, expect, it } from "vitest";
import { memberPath, teamListPath } from "./teamLinks";

describe("links da equipe", () => {
  it("ficha, com ou sem período", () => {
    expect(memberPath("m1")).toBe("/app/equipe/m1");
    expect(memberPath("m1", "7d")).toBe("/app/equipe/m1?periodo=7d");
  });

  it("lista leva o balde, a etapa e o mesmo now da leitura", () => {
    expect(teamListPath({ memberKey: "none", bucket: "open", now: 123 })).toBe("/app/equipe/none/lista?balde=open&now=123");
    expect(teamListPath({ memberKey: "m1", bucket: "stage", stageId: "s2", now: 5 })).toBe("/app/equipe/m1/lista?balde=stage&etapa=s2&now=5");
  });
});
