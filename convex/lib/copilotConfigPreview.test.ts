import { describe, expect, test } from "vitest";
import { buildConfigPreview, diffLines, hashBefore, summarizeConfigPreview } from "./copilotConfigPreview";

describe("copilotConfigPreview", () => {
  test("prévia de horário", () => {
    const preview = buildConfigPreview(
      "setAttendantHours",
      { attendant: "Sofia", schedule: null },
      { attendant: "Sofia", schedule: { timezone: "America/Sao_Paulo", startHour: 8, endHour: 18, days: [1, 2, 3, 4, 5] } }
    );
    expect(preview).toBe(
      [
        'Atendente "Sofia": horário de atendimento',
        "Antes: sempre (24 h)",
        "Depois: seg a sex, 8h às 18h (America/Sao_Paulo)",
      ].join("\n")
    );
  });

  const knowledge = (before: string, after: string) =>
    buildConfigPreview("updateAttendantKnowledge", { attendant: "Sofia", knowledge: before }, { attendant: "Sofia", knowledge: after }).split("\n");
  const HEAD = 'Atendente "Sofia": o que a IA sabe (conhecimento)';

  test("texto longo não é cortado: 30 linhas, uma delas com 400 caracteres", () => {
    const lines = Array.from({ length: 30 }, (_, i) => (i === 3 ? "x".repeat(400) : `linha nova ${i}`));
    expect(knowledge("", lines.join("\n"))).toEqual([HEAD, "Hoje está vazio. Entra este texto.", ...lines.map((l) => `+ ${l}`)]);
  });

  test("acréscimo é literal: recuo, linha em branco e linha que já existia aparecem", () => {
    expect(knowledge("Aula às 19h\nTraga água", "Aula às 19h\nTraga água\n\n  Avisos:\n\nTraga água")).toEqual([
      HEAD,
      "Só acrescenta este trecho. O resto continua igual.",
      "+   Avisos:",
      "+ ",
      "+ Traga água",
    ]);
  });

  test("texto que emenda na última linha não é tratado como acréscimo", () => {
    expect(knowledge("Desconto de 10%", "Desconto de 10% só à vista")).toEqual([
      HEAD, "Troca o texto inteiro.", "- Desconto de 10%", "+ Desconto de 10% só à vista",
    ]);
  });

  test("troca total resume só as linhas que continuam", () => {
    expect(knowledge("a\nb\nc", "a\nc\nd")).toEqual([HEAD, "Troca o texto inteiro.", "- b", "+ d", "(2 linhas continuam iguais)"]);
    expect(diffLines("a\nb", "b\nc")).toEqual([
      { type: "-", line: "a" },
      { type: "+", line: "c" },
    ]);
  });

  test("mudança só de ordem ou só de espaços não some do cartão", () => {
    expect(knowledge("Segunda:\nfechado\nSábado:", "Sábado:\nfechado\nSegunda:")).toEqual([
      HEAD, "Troca o texto inteiro.",
      "- Segunda:", "- fechado", "- Sábado:",
      "+ Sábado:", "+ fechado", "+ Segunda:",
    ]);
    expect(knowledge("a\nb", "a\n\nb")).toEqual([HEAD, "Troca o texto inteiro.", "(só mudam espaços ou linhas em branco)"]);
  });

  test("palavras de repasse aparecem inteiras e em uma linha", () => {
    const word = `falar com\n${"a".repeat(130)}`;
    const preview = buildConfigPreview("setHandoffRules", { handoffKeywords: [] }, { handoffKeywords: [word] });
    expect(preview).toContain(`+ falar com ${"a".repeat(130)}`);
  });

  test("resumo para o modelo tira as linhas do texto e mantém os avisos", () => {
    const preview = [HEAD, "Troca o texto inteiro.", "- a", "+ b"].join("\n");
    expect(summarizeConfigPreview(preview)).toBe(`${HEAD}\nTroca o texto inteiro.\n(texto completo no cartão)`);
    expect(summarizeConfigPreview("Atenção: risco\nAntes: x")).toBe("Atenção: risco\nAntes: x");
  });

  test("prévia de follow-up send avisa conforme o modo e repasse avisa das palavras soltas", () => {
    const fu = { mode: "send" };
    const suggest = buildConfigPreview("setFollowUpSettings", { followUps: null, attendantMode: "suggest" }, { followUps: fu });
    expect(suggest).toContain("quando o Atendente IA estiver em Responder sozinha");
    const auto = buildConfigPreview("setFollowUpSettings", { followUps: null, attendantMode: "autopilot" }, { followUps: fu });
    expect(auto).toContain("vai enviar os follow-ups sozinha");
    const handoff = buildConfigPreview("setHandoffRules", { handoffKeywords: [] }, { handoffKeywords: ["x"] });
    expect(handoff).toContain('"atendente" ou "humano" soltos');
  });

  test("prévia de autopilot traz a frase de risco", () => {
    const preview = buildConfigPreview("setAttendantMode", { attendant: "Sofia", mode: "suggest" }, { attendant: "Sofia", mode: "autopilot" });
    expect(preview).toContain("A IA vai responder sozinha aos clientes, sem aprovação");
    expect(buildConfigPreview("setAttendantMode", { mode: "autopilot" }, { mode: "suggest" })).not.toContain("sem aprovação");
  });

  test("hashBefore estável", () => {
    expect(hashBefore({ a: 1, b: [1, 2], c: { x: "y" } })).toBe(hashBefore({ c: { x: "y" }, b: [1, 2], a: 1 }));
    expect(hashBefore({ a: 1, b: undefined })).toBe(hashBefore({ a: 1 }));
    expect(hashBefore({ a: 1 })).not.toBe(hashBefore({ a: 2 }));
    expect(hashBefore({ a: null })).not.toBe(hashBefore({}));
    expect(hashBefore("x")).toMatch(/^[0-9a-f]{16}$/);
  });
});
