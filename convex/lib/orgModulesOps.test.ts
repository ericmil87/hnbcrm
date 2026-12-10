import { describe, expect, test } from "vitest";
import { describeModuleChange } from "./orgModulesOps";

describe("describeModuleChange", () => {
  test("diz qual módulo mudou e o estado novo", () => {
    expect(describeModuleChange({ memberScope: false, central: true }, { memberScope: true, central: true })).toBe(
      "Alterou os módulos da organização (Carteira por responsável: ligado)",
    );
    expect(describeModuleChange({ memberScope: true, units: undefined }, { memberScope: false, units: true })).toBe(
      "Alterou os módulos da organização (Unidades: ligado; Carteira por responsável: desligado)",
    );
  });

  test("sem mudança não lista módulo", () => {
    expect(describeModuleChange({ central: true }, { central: true })).toBe("Alterou os módulos da organização");
  });
});
