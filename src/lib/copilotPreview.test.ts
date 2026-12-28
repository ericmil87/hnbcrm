import { describe, expect, it } from "vitest";
import { COPILOT_WRITE_TOOLS } from "../../convex/lib/agentTools";
import { isConfigCopilotWriteTool } from "../../convex/lib/copilotConfigTools";
import { MESSAGE_CARD_TOOLS } from "../../convex/lib/pendingPreview";
import {
  CONFIG_TOOLS,
  MESSAGE_TOOLS,
  estimateVisualLines,
  previewKindOf,
  splitMessagePreview,
} from "./copilotPreview";

describe("previewKindOf", () => {
  it.each([
    "updateAttendantKnowledge",
    "updateAttendantPersona",
    "setAttendantMode",
    "setAttendantHours",
    "setFollowUpSettings",
    "setAiFeatures",
    "setHandoffRules",
  ])("%s é configuração", (tool) => {
    expect(previewKindOf(tool)).toBe("config");
  });

  it.each(["sendCustomerReply", "sendGroupMessage", "instructAttendant", "regenerateAiReply"])("%s é mensagem", (tool) => {
    expect(previewKindOf(tool)).toBe("message");
  });

  it.each(["deleteLead", "cancelCampaign", "activateGroupPost", "ferramentaNova", "toString"])(
    "%s é texto simples",
    (tool) => {
      expect(previewKindOf(tool)).toBe("plain");
    }
  );
});

describe("listas iguais às do backend", () => {
  it("mensagem: MESSAGE_CARD_TOOLS", () => {
    expect([...MESSAGE_TOOLS].sort()).toEqual([...MESSAGE_CARD_TOOLS].sort());
  });

  it("configuração: as ferramentas de escrita de copilotConfigTools", () => {
    const backend = COPILOT_WRITE_TOOLS.map((tool) => tool.name).filter(isConfigCopilotWriteTool);
    expect([...CONFIG_TOOLS].sort()).toEqual(backend.sort());
  });
});

describe("splitMessagePreview", () => {
  it("separa no primeiro par de quebras e mantém o corpo literal", () => {
    expect(splitMessagePreview("Enviar para Bia\nAviso\n\nOi!\n\n- roupa leve")).toEqual({
      header: "Enviar para Bia\nAviso",
      body: "Oi!\n\n- roupa leve",
    });
  });

  it("sem linha em branco, tudo é cabeçalho", () => {
    expect(splitMessagePreview("Instruir a IA\nresumo")).toEqual({ header: "Instruir a IA\nresumo", body: null });
  });
});

describe("estimateVisualLines", () => {
  it("conta quebras de linha, inclusive linhas em branco", () => {
    expect(estimateVisualLines("a\n\nb")).toBe(3);
  });

  it("linha longa conta uma a cada 40 caracteres", () => {
    expect(estimateVisualLines("x".repeat(40))).toBe(1);
    expect(estimateVisualLines("x".repeat(41))).toBe(2);
    expect(estimateVisualLines("x".repeat(400) + "\ny")).toBe(11);
  });
});
