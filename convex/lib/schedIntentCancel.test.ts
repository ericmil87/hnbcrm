/**
 * B3 (revisão do PR #231): léxico determinístico da confirmação do cancelamento. Só "sim" claro deixa `confirmCancel` cancelar; a pergunta só
 * vale como pergunta quando a mensagem da IA é de fato o pedido de confirmação (citar o horário não basta).
 */
import { describe, expect, test } from "vitest";
import { cancelConfirmAnswer, isCancelConfirmQuestion } from "./schedIntent";

describe("cancelConfirmAnswer: resposta do cliente à pergunta de confirmação", () => {
  test.each([
    ["sim", "sim"],
    ["Sim, pode cancelar", "sim"],
    ["confirmo", "sim"],
    ["pode", "sim"],
    ["isso mesmo", "sim"],
    ["ok", "sim"],
    ["sim, manda", "sim"],
    ["Pode cancelar sim, não vou conseguir ir", "sim"],
    ["sim, não vou poder ir", "sim"],
    ["quero desistir sim", "sim"],
  ])("sim claro: %s", (text, want) => expect(cancelConfirmAnswer(text)).toBe(want));
  test.each([
    ["não, quero manter", "nao"],
    ["nao", "nao"],
    ["melhor não", "nao"],
    ["sim... espera, não", "nao"],
    ["deixa como está", "nao"],
  ])("negativa: %s", (text, want) => expect(cancelConfirmAnswer(text)).toBe(want));
  test.each([
    ["acho que sim", "vago"],
    ["pode ser", "vago"],
    ["tanto faz", "vago"],
    ["hmm", "vago"],
    ["qual horário?", "vago"],
    ["beleza, obrigada", "vago"],
    ["não vou poder ir", "vago"],
    ["", "vago"],
    ["👍", "vago"],
  ])("vaga (na dúvida não cancela): %s", (text, want) => expect(cancelConfirmAnswer(text)).toBe(want));
});

describe("isCancelConfirmQuestion: a mensagem que saiu é a pergunta?", () => {
  test("a frase canônica de `cancelQuestionResult` e variações de confirmação", () => {
    expect(isCancelConfirmQuestion("Você confirma o cancelamento do seu horário de terça-feira, 16/06, às 10:00?")).toBe(true);
    expect(isCancelConfirmQuestion("Você confirma que quer desistir do pedido de quinta-feira, 18/06, às 14:00?")).toBe(true);
    expect(isCancelConfirmQuestion("Quer mesmo cancelar o horário de terça às 10h?")).toBe(true);
  });
  test("citar o horário, prometer ver ou negar o cancelamento não é a pergunta", () => {
    expect(isCancelConfirmQuestion("Seu horário de terça às 10:00 está confirmado, viu?")).toBe(false);
    expect(isCancelConfirmQuestion("Deixa eu ver.")).toBe(false);
    expect(isCancelConfirmQuestion("Não vou cancelar seu horário de terça, confirma que quer manter?")).toBe(false);
    expect(isCancelConfirmQuestion("Posso te mandar o endereço da clínica?")).toBe(false);
  });
});
