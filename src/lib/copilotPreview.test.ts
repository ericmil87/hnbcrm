import { describe, expect, it } from "vitest";
import { COPILOT_WRITE_TOOLS } from "../../convex/lib/agentTools";
import { isConfigCopilotWriteTool } from "../../convex/lib/copilotConfigTools";
import { OPT_OUT_WARNING } from "../../convex/lib/copilotAttendantTools";
import { buildConfigPreview } from "../../convex/lib/copilotConfigPreview";
import { messageCard, splitMessageCard } from "../../convex/lib/pendingPreview";
import {
  CONFIG_TOOLS,
  estimateVisualLines,
  previewKindOf,
  splitDateSection,
  splitWarnings,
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

  it.each(["sendCustomerReply", "sendGroupMessage", "activateGroupPost", "instructAttendant", "regenerateAiReply", "moveLeadsBatch"])("%s é mensagem", (tool) => {
    expect(previewKindOf(tool)).toBe("message");
  });

  it.each(["deleteLead", "cancelCampaign", "ferramentaNova", "toString"])(
    "%s é texto simples",
    (tool) => {
      expect(previewKindOf(tool)).toBe("plain");
    }
  );
});

describe("listas iguais às do backend", () => {
  it("configuração: as ferramentas de escrita de copilotConfigTools", () => {
    const backend = COPILOT_WRITE_TOOLS.map((tool) => tool.name).filter(isConfigCopilotWriteTool);
    expect([...CONFIG_TOOLS].sort()).toEqual(backend.sort());
  });
});

describe("splitWarnings", () => {
  it("separa o aviso real do servidor de quem pediu para não receber", () => {
    const { header } = splitMessageCard(messageCard(["Enviar para Marta (whatsapp)", OPT_OUT_WARNING], "Oi!").preview);
    expect(splitWarnings(header)).toEqual({ rest: "Enviar para Marta (whatsapp)", warnings: [OPT_OUT_WARNING] });
  });

  it("separa o aviso de risco dos cartões de configuração", () => {
    const { rest, warnings } = splitWarnings(buildConfigPreview("setAttendantMode", { mode: "suggest" }, { mode: "autopilot" }));
    expect(warnings).toHaveLength(1);
    expect(rest).toContain("Depois: ");
    expect(rest).not.toContain("Atenção");
  });

  it("linha de diff com a mesma frase não é aviso", () => {
    const text = `Persona\n+ ${OPT_OUT_WARNING}\n  ${OPT_OUT_WARNING}`;
    expect(splitWarnings(text)).toEqual({ rest: text, warnings: [] });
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

describe("splitDateSection", () => {
  it("separa a conferência de datas do fim do cartão", () => {
    const preview = "Conhecimento\nTroca o texto inteiro.\n+ Volto sábado, 02/01/2027\n\nDatas no texto:\nsábado, 02/01/2027\nAtenção:\n02/01/2027 já passou";
    const { main, dates } = splitDateSection(preview);
    expect(main).toBe("Conhecimento\nTroca o texto inteiro.\n+ Volto sábado, 02/01/2027");
    expect(dates).toBe("Datas no texto:\nsábado, 02/01/2027\nAtenção:\n02/01/2027 já passou");
  });

  it("só com avisos, começa em Atenção", () => {
    expect(splitDateSection("Persona\n+ amanhã fechado\n\nAtenção:\n\"amanhã\" muda de sentido").dates).toBe(
      "Atenção:\n\"amanhã\" muda de sentido",
    );
  });

  it("sem a seção, ou com o título dentro de uma linha do texto, nada é separado", () => {
    expect(splitDateSection("Persona\n+ linha\n+ Datas no texto:\n+ x")).toEqual({
      main: "Persona\n+ linha\n+ Datas no texto:\n+ x",
      dates: null,
    });
  });
});
