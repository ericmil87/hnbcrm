import { describe, expect, it } from "vitest";
import { MODE_COPY, MODE_ORDER, moduleCountsText, releaseActionsFor, releaseConsequence } from "./adminModules";

describe("adminModules", () => {
  it("offers only the actions that change the company state", () => {
    expect(releaseActionsFor("default")).toEqual(["released", "blocked"]);
    expect(releaseActionsFor("released")).toEqual(["blocked", "default"]);
    expect(releaseActionsFor("blocked")).toEqual(["released", "default"]);
  });

  it("has copy for every mode", () => {
    expect(MODE_ORDER.map((m) => MODE_COPY[m].label)).toEqual(["Fechado", "Empresas escolhidas", "Todas as empresas"]);
  });

  it("counts in singular and plural", () => {
    expect(moduleCountsText({ organizations: 1, enabled: 1, released: 1, blocked: 1 })).toBe("1 empresa · 1 com o módulo ligado · 1 liberada · 1 bloqueada");
    expect(moduleCountsText({ organizations: 12, enabled: 0, released: 3, blocked: 0 })).toBe("12 empresas · 0 com o módulo ligado · 3 liberadas · 0 bloqueadas");
  });

  it("words the consequence by the global mode", () => {
    expect(releaseConsequence("released", "selected")).toBe("A empresa vai poder ligar o catálogo em Configurações.");
    expect(releaseConsequence("released", "closed")).toMatch(/só consegue ligar quando o modo mudar/);
    expect(releaseConsequence("default", "all")).toMatch(/vai poder ligar/);
    expect(releaseConsequence("default", "selected")).toMatch(/não vai conseguir ligar/);
    expect(releaseConsequence("blocked", "all")).toMatch(/qualquer que seja o modo geral/);
  });
});
