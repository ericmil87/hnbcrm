import { afterEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../_generated/dataModel";
import { ATTENDANT_TOOLS, COPILOT_WRITE_TOOLS, withLossReasonKey } from "./agentTools";
import { LOST_REASONS_BY_SEGMENT } from "./lostReasons";
import { lossReasonsOffered } from "./reportsAccess";

const org = { _id: "org1" as Id<"organizations">, onboardingMeta: { industry: "imobiliaria" } };
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("lossReasonKey nas tools da IA", () => {
  test.each([[""], ["orgs:outra"]])("REPORTS_V2=%j: as definições são as de antes", (flag) => {
    vi.stubEnv("REPORTS_V2", flag);
    const keys = lossReasonsOffered(org);
    expect(keys).toBeUndefined();
    expect(withLossReasonKey(ATTENDANT_TOOLS, keys)).toBe(ATTENDANT_TOOLS);
    expect(withLossReasonKey(COPILOT_WRITE_TOOLS, keys)).toBe(COPILOT_WRITE_TOOLS);
    // Texto fixo: o corpo da requisição ao modelo não muda para quem não tem a novidade.
    const move = ATTENDANT_TOOLS.find((t) => t.name === "moveThisLead")!;
    expect(move.description).toBe(
      "Move o lead deste atendimento para outro estágio do funil (use o nome exato de um estágio listado no contexto). Para um estágio de PERDA (lead perdido) o campo reason é obrigatório."
    );
    expect(move.parameters.properties).toEqual({
      stageName: { type: "string", description: "Nome exato do estágio de destino" },
      reason: {
        type: "string",
        description:
          "Motivo curto do fechamento (até 200 caracteres). OBRIGATÓRIO ao mover para um estágio de perda (ex.: 'achou caro', 'comprou com outro'); opcional nos demais. Nunca inclua telefone, link ou documento.",
      },
    });
    const copilot = COPILOT_WRITE_TOOLS.find((t) => t.name === "moveLead")!;
    expect(copilot.description).toBe(
      "Move um lead para outro estágio (mais de 5 leads: moveLeadsBatch). Para um estágio de PERDA o campo reason é obrigatório (pergunte ao usuário o motivo se ele não disse)."
    );
    expect(copilot.parameters.properties).toEqual({
      leadId: { type: "string" },
      stageName: { type: "string" },
      reason: { type: "string", description: "Motivo curto do ganho/perda (obrigatório em estágio de perda)" },
    });
  });

  test("ligada para a conta: a chave vem com a lista do ramo, e só nas tools que movem lead", () => {
    vi.stubEnv("REPORTS_V2", "orgs:org1");
    const keys = lossReasonsOffered(org);
    const cases = [[ATTENDANT_TOOLS, "moveThisLead"], [COPILOT_WRITE_TOOLS, "moveLead"], [COPILOT_WRITE_TOOLS, "moveLeadsBatch"]] as const;
    const moving = new Set<string>(cases.map(([, n]) => n));
    for (const [tools, name] of cases) {
      const offered = withLossReasonKey(tools, keys);
      const move = offered.find((t) => t.name === name)!;
      const props = move.parameters.properties as Record<string, { enum?: string[]; description?: string }>;
      expect(props.lossReasonKey.enum).toEqual([...LOST_REASONS_BY_SEGMENT.imobiliaria]);
      expect(props.lossReasonKey.description).toContain("financing_denied");
      expect(move.description).toContain("reason, lossReasonKey ou, melhor, os dois");
      expect(props.reason.description).toContain("se não houver lossReasonKey");
      expect(offered.filter((t) => !moving.has(t.name))).toEqual(tools.filter((t) => !moving.has(t.name)));
    }
  });
});
