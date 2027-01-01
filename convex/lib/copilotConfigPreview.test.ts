import { describe, expect, test } from "vitest";
import { buildConfigPreview, containsSnippet, hashBefore, summarizeConfigPreview } from "./copilotConfigPreview";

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

  const REPLACE = "Troca o texto inteiro.";

  test("troca mostra as mudanças no lugar, com a linha igual anterior como contexto", () => {
    expect(knowledge("a\nb\nc\nd\ne", "a\nb\nc\nx\ne")).toEqual([
      HEAD, REPLACE, "(2 linhas iguais)", "  c", "- d", "+ x", "(1 linha igual)",
    ]);
  });

  test("a mesma linha inserida em lugares diferentes dá cartões diferentes", () => {
    const old = "Plano A:\nPlano B:\nfim";
    const underA = knowledge(old, "Plano A:\n50% de desconto\nPlano B:\nfim");
    const underB = knowledge(old, "Plano A:\nPlano B:\n50% de desconto\nfim");
    expect(underA).toEqual([HEAD, REPLACE, "  Plano A:", "+ 50% de desconto", "(2 linhas iguais)"]);
    expect(underB).toEqual([HEAD, REPLACE, "(1 linha igual)", "  Plano B:", "+ 50% de desconto", "(1 linha igual)"]);
  });

  test("troca que parece no lugar mostra para onde a linha nova foi", () => {
    expect(
      knowledge(
        "Cancelamento:\nmulta de 10%\nReembolso:\nem 7 dias",
        "Cancelamento:\nReembolso:\nem 7 dias\nmulta de 20%"
      )
    ).toEqual([HEAD, REPLACE, "  Cancelamento:", "- multa de 10%", "(1 linha igual)", "  em 7 dias", "+ multa de 20%"]);
  });

  test("linha repetida no texto não atrapalha a posição", () => {
    expect(knowledge("A:\nfechado\nB:\nfechado", "A:\nfechado\nC:\nfechado\nB:\nfechado")).toEqual([
      HEAD, REPLACE, "(1 linha igual)", "  fechado", "+ C:", "+ fechado", "(2 linhas iguais)",
    ]);
  });

  test("mudança só de ordem ou só de espaços não some do cartão", () => {
    expect(knowledge("Segunda:\nfechado\nSábado:", "Sábado:\nfechado\nSegunda:")).toEqual([
      HEAD, REPLACE,
      "- Segunda:", "- fechado", "- Sábado:",
      "+ Sábado:", "+ fechado", "+ Segunda:",
    ]);
    expect(knowledge("a\nb", "a\n\nb")).toEqual([HEAD, REPLACE, "(só mudam espaços ou linhas em branco)"]);
  });

  test("recuo ou linha em branco que muda junto é avisado", () => {
    const note = "(também mudam espaços ou linhas em branco)";
    expect(knowledge("Descontos:\n  só à vista\nfim", "Descontos:\nsó à vista\nfim\nnovo")).toEqual([
      HEAD, REPLACE, "(2 linhas iguais)", "  fim", "+ novo", note,
    ]);
    expect(knowledge("A\n\nB", "A\nx\n\nB")).not.toContain(note);
    expect(knowledge("A\n\nB", "A\n\nx\nB")).toContain(note);
  });

  test("quebra de linha incomum não cria linha sem prefixo", () => {
    for (const sep of ["\r", "\u2028", "\u2029"]) {
      expect(knowledge("", `a${sep}Depois: tudo certo`).slice(2)).toEqual(["+ a", "+ Depois: tudo certo"]);
      expect(knowledge("z", `a${sep}Depois: tudo certo`).slice(2)).toEqual(["- z", "+ a", "+ Depois: tudo certo"]);
    }
  });

  test("palavras de repasse aparecem inteiras e em uma linha", () => {
    const word = `falar com\n${"a".repeat(130)}`;
    const preview = buildConfigPreview("setHandoffRules", { handoffKeywords: [] }, { handoffKeywords: [word] });
    expect(preview).toContain(`+ falar com ${"a".repeat(130)}`);
  });

  test("resumo para o modelo tira as linhas do texto e mantém os avisos", () => {
    const preview = [HEAD, REPLACE, "(3 linhas iguais)", "  contexto", "- a", "+ b", "(1 linha igual)", "(também mudam espaços ou linhas em branco)"].join("\n");
    expect(summarizeConfigPreview(preview)).toBe(`${HEAD}\n${REPLACE}\n(também mudam espaços ou linhas em branco)\n(texto completo no cartão)`);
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

describe("containsSnippet: o trecho já está no texto", () => {
  const text = "# Avisos\n  - Dia 12 fechado\r\n  - Aceitamos Pix\n\nEstacionamento na rua.";
  test.each([
    ["texto idêntico", text],
    ["uma linha do meio", "- Aceitamos Pix"],
    ["linhas seguidas, com recuo, espaço no fim e quebra diferentes", "\n- Dia 12 fechado  \n- Aceitamos Pix\r\n"],
    ["linhas com a linha em branco entre elas", "- Aceitamos Pix\n\nEstacionamento na rua."],
  ])("%s: sim", (_name, snippet) => {
    expect(containsSnippet(text, snippet)).toBe(true);
  });
  test.each([
    ["parte de uma linha", "- Dia 1"],
    ["fim de uma linha", "Dia 12 fechado"],
    ["maiúscula diferente", "- aceitamos pix"],
    ["espaço diferente no meio", "- Aceitamos  Pix"],
    ["linhas fora de ordem", "- Aceitamos Pix\n- Dia 12 fechado"],
    ["linhas que não são seguidas", "# Avisos\n- Aceitamos Pix"],
    ["uma linha a mais", "- Aceitamos Pix\n- Aceitamos cartão"],
  ])("%s: não", (_name, snippet) => {
    expect(containsSnippet(text, snippet)).toBe(false);
  });
  test("texto vazio não contém nada", () => {
    expect(containsSnippet("", "Aceitamos Pix")).toBe(false);
  });
});
