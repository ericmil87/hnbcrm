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
    expect(releaseConsequence("released", "selected", false)).toBe("A empresa vai poder ligar o catálogo em Configurações.");
    expect(releaseConsequence("released", "closed", false)).toMatch(/só consegue ligar quando o modo mudar/);
    expect(releaseConsequence("default", "all", false)).toMatch(/vai poder ligar/);
    expect(releaseConsequence("default", "selected", false)).toMatch(/não vai conseguir ligar/);
    expect(releaseConsequence("blocked", "all", false)).toMatch(/qualquer que seja o modo geral/);
  });

  it("does not speak as if the module were off when it is already on", () => {
    expect(releaseConsequence("released", "selected", true)).toBe(
      "O catálogo já está ligado. A liberação garante que a empresa consiga ligar de novo se desligar.",
    );
    expect(releaseConsequence("released", "closed", true)).toMatch(/fica registrada.*quando o modo mudar/);
    expect(releaseConsequence("default", "all", true)).toMatch(/Se desligar o catálogo, consegue ligar de novo/);
    for (const mode of ["selected", "closed"] as const) {
      expect(releaseConsequence("default", mode, true)).toMatch(/Se desligar o catálogo, não consegue ligar de novo/);
    }
  });
});
