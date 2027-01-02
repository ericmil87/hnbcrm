import { describe, expect, test } from "vitest";
import { extractAiTimes } from "./schedTimeText";

const hours = (text: string) => extractAiTimes(text).map((m) => m.timeMin / 60);

/**
 * Rodada de melhorias (grupo): "As duas no mesmo horário?" e "para vocês três" são NÚMERO DE PESSOAS, não 2h/3h (a pergunta que a recusa
 * `pedido_de_grupo` manda fazer virava texto seguro). A revisão adversarial do PR #217 achou o aperto largo demais: com crase, com dia antes
 * ou com "da tarde"/"horas" depois, continua sendo hora (o leitor alimenta o guard, `offersShownInText` e `knowledgeTimesOf`).
 */
describe("schedTimeText: número de pessoas × hora", () => {
  test.each([
    ["Quinta às duas vão ter duas vagas", 2],
    ["Às duas vem bem pra você?", 2],
    ["Quinta às duas fazem a aula juntas", 2],
    ["Quinta às duas no mesmo horário da Ana", 2],
    ["Quinta, vocês três da tarde pode?", 15],
    ["Quinta nós três da tarde", 15],
    // "Todos três da tarde" SOZINHO nem a base lia (hora por extenso sem "às" precisa de dia/substantivo antes): com o dia, lê
    ["Quinta, todos três da tarde", 15],
    ["Quinta, vocês três horas pode?", 3],
    ["Quinta as duas no mesmo horário", 2], // sem crase, mas com dia antes na oração: hora
  ])("lê a hora: %j", (text, h) => {
    expect(hours(text)).toContain(h);
  });

  test.each([
    "As duas no mesmo horário?",
    "Vão ser quantas pessoas? As duas no mesmo horário?",
    "As duas vão juntas na mesma turma?",
    "Quer que eu veja os horários da noite de quinta para vocês três?",
    "Na quinta tenho vaga para vocês três, quer ver?",
  ])("não lê hora (número de pessoas): %j", (text) => {
    expect(hours(text)).toEqual([]);
  });
});

describe("schedTimeText: duração × hora do dia", () => {
  test.each(["A sessão dura de 45 min a 1 h.", "45min–1h", "Dura cerca de 1h30.", "São 2h de antecedência.", "A sessão é de 1h.", "Dura de 1 a 2h."])("duração não é hora: %j", (t) => {
    expect(hours(t)).toEqual([]);
  });
  test.each([
    ["Tenho vaga à 1h", 1],
    ["Terça 1h da tarde", 13],
    ["A sessão dura 1h e tenho terça às 16h", 16],
    ["Tenho sessão de 2h na terça", 2],
    // oferta em formato de lista: a hora continua visível para `offersShownInText` e para o guard
    ["Terça: avaliação 45 min - 10h ou 14h?", 10],
    ["Tenho terça, sessão de 45 min (10h ou 14h)", 10],
    ["Sessão de 45 min e 10h de terça está livre", 10],
    ["Atendimento de 9h", 9],
  ])("continua hora: %j", (t, h) => {
    expect(hours(t)).toContain(h);
  });
});

describe("schedTimeText: gente e duração só somem quando nada indica hora", () => {
  const hours = (x: string) => extractAiTimes(x).map((m) => m.timeMin / 60);
  test.each([
    ["Tenho quinta às duas na mesma sala", 2],
    ["Tenho quinta as duas na mesma sala", 2],
    ["Quinta às duas já tenho vaga", 2],
    ["Quinta às quatro em salas separadas", 4],
    ["As três na mesma sala.", 3],
    ["Sessão de 45 minutos à uma hora", 1],
    ["Quinta, 45 minutos a uma hora", 1],
    ["Quinta, de 45 minutos à uma hora", 1],
    ["Sua sessão é às 14h — as duas na mesma sala", 2],
    ["Sua vaga: quinta com menos de 12h", 12],
  ])("é hora: %s", (text, hour) => expect(hours(text)).toContain(hour));
  test.each([
    "Como as duas são primeira vez",
    "Nos dois horários as duas ficam juntas",
    "Hoje a sala está com as duas na mesma sala",
    "A sessão dura de 45 minutos a uma hora",
    "Hoje a sessão é de 45 minutos a uma hora",
    "Para quinta fica R$ 130, de 45 minutos a uma hora",
    "Falta com menos de 12h não devolve o sinal",
  ])("não é hora: %s", (text) => expect(hours(text)).toEqual([]));
  test("keepTimeLike devolve a leitura sem as máscaras", () => expect(extractAiTimes("Como as duas são primeira vez", { keepTimeLike: true })).toHaveLength(1));
});
