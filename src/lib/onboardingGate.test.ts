import { describe, expect, it } from "vitest";
import { isWizardEntryPath, wizardGate } from "./onboardingGate";

describe("wizardGate", () => {
  it("abre em tela cheia só na entrada do app", () => {
    for (const p of ["/app", "/app/", "/app/painel", "/app/painel/", "/app/configuracao-inicial"]) {
      expect(isWizardEntryPath(p)).toBe(true);
      expect(wizardGate(true, p)).toBe("fullscreen");
    }
  });
  it("deep link vira aviso, não wizard", () => {
    for (const p of ["/app/configuracoes", "/app/entrada", "/app/pipeline", "/app/configuracoes/x"]) {
      expect(wizardGate(true, p)).toBe("banner");
    }
  });
  it("sem pendência nunca mostra nada", () => {
    expect(wizardGate(false, "/app/painel")).toBe("none");
    expect(wizardGate(false, "/app/configuracoes")).toBe("none");
  });
});
