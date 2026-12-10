import { describe, expect, it } from "vitest";
import {
  channelStepperBounds,
  channelsSummaryText,
  cheaperPlanHint,
  clampExtraChannels,
  extraChannelsCostText,
  UNCAPPED_EXTRA_STEPPER_MAX,
} from "./channelsPlan";
import { extrasPreservingTotal } from "./channelsPlan";
import { channelLimitReached } from "./channelLimit";

describe("canais no checkout", () => {
  it("limites por plano: incluído até incluído + máximo de extras", () => {
    expect(channelStepperBounds("essencial")).toEqual({ included: 1, maxExtra: 2 });
    expect(channelStepperBounds("profissional")).toEqual({ included: 3, maxExtra: 3 });
    expect(channelStepperBounds("escala")).toEqual({ included: 6, maxExtra: UNCAPPED_EXTRA_STEPPER_MAX });
  });
  it("clamp: nunca abaixo de 0 nem acima do teto; lixo vira 0", () => {
    expect(clampExtraChannels("essencial", -2)).toBe(0);
    expect(clampExtraChannels("essencial", 9)).toBe(2);
    expect(clampExtraChannels("essencial", 1.7)).toBe(1);
    expect(clampExtraChannels("essencial", Number.NaN)).toBe(0);
  });
  it("textos de resumo e custo", () => {
    expect(channelsSummaryText("profissional", 0)).toBe("3 canais (todos incluídos)");
    expect(channelsSummaryText("profissional", 2)).toBe("5 canais (3 incluídos + 2 extras)");
    expect(channelsSummaryText("essencial", 1)).toBe("2 canais (1 incluído + 1 extra)");
    expect(extraChannelsCostText(0)).toBe("Sem custo extra");
    expect(extraChannelsCostText(2)).toBe("+ R$ 158/mês (R$ 79 por canal extra)");
  });
  it("dica quando outro plano sai igual ou mais barato", () => {
    // Essencial com 2 extras (3 canais) = 197 + 158 = 355 < Profissional 497: sem dica
    expect(cheaperPlanHint("essencial", 2, false)).toBeNull();
    // Essencial com 2 extras + Grupos = 454; Profissional (3 canais) = 497: sem dica
    expect(cheaperPlanHint("essencial", 2, true)).toBeNull();
    // Profissional com 3 extras (6 canais) = 497 + 237 = 734; Escala (6) = 997: sem dica
    expect(cheaperPlanHint("profissional", 3, false)).toBeNull();
    // Escala com 0 extras (6 canais) = 997; Profissional com 3 extras (6) = 734: dica
    const hint = cheaperPlanHint("escala", 0, false);
    expect(hint?.plan).toBe("profissional");
    expect(hint?.text).toBe("O plano Profissional comporta 6 canais por R$ 734/mês, R$ 263 a menos.");
  });
  it("trocar de plano preserva o total de canais (nos limites do plano novo)", () => {
    expect(extrasPreservingTotal("essencial", 2, "profissional")).toBe(0); // 3 canais = incluído do Profissional
    expect(extrasPreservingTotal("essencial", 2, "escala")).toBe(0);
    expect(extrasPreservingTotal("profissional", 3, "essencial")).toBe(2); // 6 -> teto 3 canais
    expect(extrasPreservingTotal("profissional", 3, "escala")).toBe(0);
    expect(extrasPreservingTotal("escala", 4, "profissional")).toBe(3); // 10 -> teto 6
    expect(extrasPreservingTotal("essencial", 0, "profissional")).toBe(0);
  });
  it("limite de canais atingido", () => {
    expect(channelLimitReached(1, 1)).toBe(true);
    expect(channelLimitReached(0, 1)).toBe(false);
    expect(channelLimitReached(5, null)).toBe(false);
    expect(channelLimitReached(5, undefined)).toBe(false);
  });
});
