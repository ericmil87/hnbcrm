/**
 * B3 (re-revisão do PR #231): a resposta à pergunta de confirmação do cancelamento é por LISTA BRANCA fechada. Só cancela quando o texto
 * INTEIRO (normalizado, mensagens agrupadas concatenadas) é uma afirmação curta da lista, seguida no máximo de cortesia. Tudo o mais não é sim.
 */
import { describe, expect, test } from "vitest";
import { cancelConfirmAnswer } from "./schedIntent";

/** A lista branca do revisor, literal: cada uma CANCELA (também com maiúscula, acento e pontuação). */
const WHITELIST = [
  "sim",
  "s",
  "ss",
  "sim pode",
  "sim pode cancelar",
  "pode cancelar",
  "pode sim",
  "cancela",
  "cancelar",
  "pode cancelar sim",
  "quero cancelar",
  "sim quero cancelar",
  "confirmo",
  "confirmo o cancelamento",
  "isso",
  "isso mesmo",
  "isso sim",
  "sim por favor",
  "pode",
  // acabamento do PR #231: variantes seguras
  "sim cancela",
  "cancela sim",
  "sim cancele",
  "cancele",
  "sim confirmo",
  "sim sim",
  "sim quero",
];

/** As frases do revisor que o léxico antigo aceitava (e as do enunciado): NENHUMA cancela. */
const REVIEWER_NOT_YES = [
  "manter, sim",
  "pode manter",
  "pode deixar",
  "continua, por favor",
  "quero continuar com o horário",
  "vou sim",
  "ok, vou sim",
  "vou comparecer sim",
  "quero remarcar",
  "não posso mais, mas quero remarcar pra quinta",
  "sim\nquero remarcar pra quinta",
  "sim\nqual o endereço?",
  "perfeito, obrigada",
  "ok obrigado",
  "ok",
  "perfeito",
  "beleza",
  "👍",
  "",
  "não",
  "nao",
  "nunca",
  "depois",
  "talvez",
  "acho que sim",
  "sim, mas",
  "sim?",
  "pode cancelar?",
  "sim, terça",
  "pode cancelar o das 10",
  "sim 2",
  "não, quero manter",
  "sim... espera, não",
  "deixa como está",
  "pode ser",
  "tanto faz",
  "obrigada",
  "sim, não vou poder ir",
  "pode cancelar sim, não vou conseguir ir",
  "sim pode cancelar por favor muito obrigado mesmo",
  "trocar",
  "mudar pra quinta",
  "ir",
];

describe("cancelConfirmAnswer: lista branca fechada", () => {
  test.each(WHITELIST)("cancela: %s", (text) => expect(cancelConfirmAnswer(text)).toBe("sim"));
  test.each(WHITELIST.map((w) => w.toUpperCase() + "!"))("cancela com maiúscula e pontuação: %s", (text) => expect(cancelConfirmAnswer(text)).toBe("sim"));
  test.each([
    "Sim, pode cancelar, obrigada",
    "pode cancelar, obrigada",
    "sim obrigado",
    "Sim, por favor.",
    "isso, valeu",
    "pode sim, ok",
    "sim tá",
    "Sim, tá bom",
    "confirmo, obrigado!",
    "sim 🙏",
    "Sim\nobrigada",
  ])("afirmação + só cortesia: %s", (text) => expect(cancelConfirmAnswer(text)).toBe("sim"));
  test.each(REVIEWER_NOT_YES)("NÃO cancela: %s", (text) => expect(cancelConfirmAnswer(text)).not.toBe("sim"));
  test("negativa e vontade de manter/trocar são 'nao' (só muda a mensagem ao modelo)", () => {
    for (const t of ["manter, sim", "pode manter", "pode deixar", "vou sim", "quero remarcar", "não", "sim\nquero remarcar pra quinta"]) expect(cancelConfirmAnswer(t)).toBe("nao");
    for (const t of ["ok obrigado", "perfeito", "👍", "", "sim\nqual o endereço?", "acho que sim"]) expect(cancelConfirmAnswer(t)).toBe("vago");
  });
  test.each(["desisto", "sim desisto", "Sim, desisto!", "desisto, obrigada"])("'%s' só vale para DESISTIR de um pedido (intenção withdraw)", (text) => {
    expect(cancelConfirmAnswer(text, "withdraw")).toBe("sim");
    expect(cancelConfirmAnswer(text, "cancel")).not.toBe("sim");
    expect(cancelConfirmAnswer(text)).not.toBe("sim");
  });
  test("a lista branca vale igual para desistir; o que não cancela também não desiste", () => {
    for (const w of WHITELIST) expect(cancelConfirmAnswer(w, "withdraw")).toBe("sim");
    for (const t of REVIEWER_NOT_YES) expect(cancelConfirmAnswer(t, "withdraw")).not.toBe("sim");
    expect(cancelConfirmAnswer("desisto não", "withdraw")).not.toBe("sim");
    expect(cancelConfirmAnswer("desisto de remarcar", "withdraw")).not.toBe("sim");
  });
  test("teto de 6 palavras: afirmação com cortesia demais não vale", () => {
    expect(cancelConfirmAnswer("sim pode cancelar por favor obrigada")).toBe("sim");
    expect(cancelConfirmAnswer("sim pode cancelar por favor obrigada valeu")).not.toBe("sim");
  });
});
