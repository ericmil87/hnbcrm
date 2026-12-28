import { describe, expect, it } from "vitest";
import { estimateVisualLines, previewKindOf, splitMessagePreview } from "./copilotPreview";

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

  it.each(["sendCustomerReply", "sendGroupMessage", "instructAttendant"])("%s é mensagem", (tool) => {
    expect(previewKindOf(tool)).toBe("message");
  });

  it.each(["deleteLead", "cancelCampaign", "activateGroupPost", "ferramentaNova", "toString"])(
    "%s é texto simples",
    (tool) => {
      expect(previewKindOf(tool)).toBe("plain");
    }
  );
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
