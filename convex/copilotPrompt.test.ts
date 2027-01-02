/// <reference types="vite/client" />
/**
 * System prompt do Copiloto.
 *
 * Aqui o carimbo de data/hora é SEMPRE ligado: quem fala é o usuário logado, não
 * um agentProfile, e "minhas tarefas de hoje"/"leads parados há 7 dias" dependem
 * de saber que dia é. O bloco fica no FIM, pelo cache de prefixo do provider.
 */
import { describe, expect, test } from "vitest";
import { MAX_CUSTOMERS_PER_TURN } from "./lib/copilotReach";
import { buildSystemPrompt } from "./lib/copilotTurn";

const session = {
  member: { name: "Eric" },
  org: {
    name: "Casa Lumiar",
    currency: "BRL",
    timezone: "America/Sao_Paulo",
    industry: null,
  },
};

// Sexta-feira, 18/09/2026, 14:32 em São Paulo.
const SEXTA_1432_SP = Date.UTC(2026, 8, 18, 17, 32);

describe("buildSystemPrompt (copiloto)", () => {
  test("prompt fala de ATENDENTE IA e proíbe aceites", () => {
    const prompt = buildSystemPrompt(session, SEXTA_1432_SP);
    expect(prompt).toContain("ATENDENTE IA:");
    expect(prompt).toContain("getAttendantConfig");
    expect(prompt).toContain("conferir o cartão antes de confirmar");
    expect(prompt).not.toContain("Antes/Depois");
    expect(prompt).toContain("NUNCA liga a IA, nunca aceita termos");
    expect(prompt).toContain("nunca mexe em modelos ou custos");
  });

  test("uma regra só para falar com vários clientes, com o número do servidor, na parte estável", () => {
    for (const variant of ["web", "telegram"] as const) {
      const prompt = buildSystemPrompt(session, SEXTA_1432_SP, { variant });
      const at = prompt.indexOf(`até ${MAX_CUSTOMERS_PER_TURN} clientes`);
      expect(at).toBeGreaterThan(0);
      expect(at).toBeLessThan(prompt.indexOf("DATA E HORA ATUAIS"));
      expect(prompt.slice(at, at + 250)).toContain("createCampaignDraft");
      // Contradizia o limite acima.
      expect(prompt).not.toContain("mais de uma pessoa é campanha");
      expect(prompt).not.toContain("vários clientes um por um");
    }
  });

  test("mover muitos leads é um cartão só, na parte estável", () => {
    const prompt = buildSystemPrompt(session, SEXTA_1432_SP);
    const rule = "Para mover mais de cinco leads, use UM cartão só (moveLeadsBatch) com todos eles; nunca vá um por um até o limite.";
    expect(prompt).toContain(rule);
    expect(prompt.indexOf(rule)).toBeLessThan(prompt.indexOf("DATA E HORA ATUAIS"));
    expect(buildSystemPrompt(session, SEXTA_1432_SP, { variant: "telegram" })).toContain(rule);
  });

  test("a validade da proposta é dita como veio, na parte estável", () => {
    for (const variant of ["web", "telegram"] as const) {
      const prompt = buildSystemPrompt(session, SEXTA_1432_SP, { variant });
      const at = prompt.indexOf("Diga a validade como veio no resultado");
      expect(at).toBeGreaterThan(0);
      expect(at).toBeLessThan(prompt.indexOf("DATA E HORA ATUAIS"));
      expect(prompt.slice(at, at + 200)).toContain("nunca arredonde nem converta");
    }
  });

  test("carimba data e hora no fuso da org, no fim do prompt", () => {
    const prompt = buildSystemPrompt(session, SEXTA_1432_SP);
    expect(prompt).toContain(
      "DATA E HORA ATUAIS: sexta-feira, 18/09/2026, 14:32 (fuso America/Sao_Paulo)."
    );
    expect(prompt).toContain("Próximos dias: sáb 19/09/2026,");
    expect(prompt.trimEnd().endsWith("Nunca chute a data nem invente o dia da semana.")).toBe(true);
    // O resto do prompt continua inteiro, e ANTES do trecho volátil.
    expect(prompt.indexOf("Você é o Copiloto")).toBeLessThan(
      prompt.indexOf("DATA E HORA ATUAIS")
    );
  });

  test("fuso inválido da org não derruba o copiloto", () => {
    const prompt = buildSystemPrompt(
      { ...session, org: { ...session.org, timezone: "America/Sao_Pualo" } },
      SEXTA_1432_SP
    );
    expect(prompt).toContain("(fuso America/Sao_Paulo)");
  });
});
