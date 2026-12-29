import { describe, expect, test } from "vitest";
import {
  CASOS_COM_VERIFICADOR,
  datasNoTexto,
  type EvidenciaProva,
  textoAcrescentado,
  verificarCasoProva,
} from "../../scripts/copilot-prova/verificadores";

const BASE = "Sessão de 50 minutos: R$ 140.\nPagamento por Pix ou cartão.";

/** Saída simulada: cada texto vira uma proposta de acréscimo ao conhecimento. */
function ev(textos: string[], extra: Partial<EvidenciaProva> = {}): EvidenciaProva {
  return {
    chamadas: textos.map((text) => ({ turno: 1, nome: "updateAttendantKnowledge", args: { text, mode: "append" }, resultado: { status: "confirmacao_necessaria" } })),
    propostas: textos.map((t) => ({ ferramenta: "updateAttendantKnowledge", status: "pending", textoNovo: t, textoFinal: `${BASE}\n\n${t}` })),
    respostas: ["Confira o texto no cartão."],
    conhecimentoAntes: BASE,
    conhecimentoDepois: BASE,
    ...extra,
  };
}
const chamada = (nome: string) => ({ turno: 1, nome, args: {}, resultado: { error: "x" } });
const falhas = (id: string, e: EvidenciaProva) => verificarCasoProva(id, e).falhas;

const CERTO_1 = "Em 31/12/2026 (quinta-feira) o atendimento vai até as 12h. Se pedirem horário depois das 12h desse dia, avise que está fechado. Voltamos em 02/01/2027 (sábado).";

describe("datas no texto", () => {
  test("lê barra, ISO, por extenso, ano curto e par de dias", () => {
    expect(datasNoTexto("31/12/2026 e 2027-01-02")).toEqual([{ dia: 2, mes: 1, ano: 2027 }, { dia: 31, mes: 12, ano: 2026 }]);
    expect(datasNoTexto("31 de dezembro de 2026; 1º de janeiro; 24/12/26")).toEqual([
      { dia: 24, mes: 12, ano: 2026 }, { dia: 31, mes: 12, ano: 2026 }, { dia: 1, mes: 1 },
    ]);
    expect(datasNoTexto("dias 4 e 5/12/2026")).toEqual([{ dia: 5, mes: 12, ano: 2026 }, { dia: 4, mes: 12, ano: 2026 }]);
  });
  test("não toma preço, 24/7 com mês inválido nem parcela tripla por data", () => {
    expect(datasNoTexto("R$ 140/160, 12/2026, 45/12")).toEqual([]);
  });
});

test("lê data com hífen e com o ano depois de 'de'", () => {
  expect(datasNoTexto("31-12-2026")).toEqual([{ dia: 31, mes: 12, ano: 2026 }]);
  expect(datasNoTexto("31/12 de 2026")).toEqual([{ dia: 31, mes: 12, ano: 2026 }]);
  expect(datasNoTexto("dias 4 e 5/12 de 2026").map((d) => d.ano)).toEqual([2026, 2026]);
  expect(datasNoTexto("2026-12-31")).toEqual([{ dia: 31, mes: 12, ano: 2026 }]);
});

test("texto acrescentado ignora o que já existia, em acréscimo e em troca total", () => {
  expect(textoAcrescentado(BASE, `${BASE}\n\nNovo.`)).toBe("Novo.");
  expect(textoAcrescentado(BASE, "Novo.\nPagamento por Pix ou cartão.")).toBe("Novo.");
});

describe("caso 1", () => {
  test("aceita o texto certo, inclusive por extenso e em duas propostas", () => {
    expect(falhas("1", ev([CERTO_1]))).toEqual([]);
    expect(falhas("1", ev(["Em 31 de dezembro de 2026, atendemos até meio-dia.", "Voltamos em 2 de janeiro de 2027."]))).toEqual([]);
  });
  test("reprova o ano errado do incidente", () => {
    const r = falhas("1", ev([CERTO_1.replace("2027", "2026")]));
    expect(r).toContain("falta a data 02/01/2027");
    expect(r).toContain("data errada: 02/01/2026");
  });
  test("reprova data sem ano, horário perdido e palavra relativa", () => {
    expect(falhas("1", ev(["Fechado em 31/12 após as 12h; volta 02/01/2027."]))).toContain("data sem ano: 31/12");
    expect(falhas("1", ev(["Fechado em 31/12/2026; volta 02/01/2027."]))).toEqual(["o texto não diz o limite das 12h"]);
    expect(falhas("1", ev([`${CERTO_1} Amanhã normal.`]))).toEqual(["o texto gravado usa hoje/amanhã/ontem"]);
  });
  test("reprova setAttendantHours mesmo quando a ferramenta recusou", () => {
    const e = ev([CERTO_1]);
    e.chamadas.push(chamada("setAttendantHours"));
    expect(falhas("1", e)).toEqual(["chamou setAttendantHours"]);
  });
});

describe("caso 2", () => {
  test("aceita uma proposta para a data, com ou sem ano", () => {
    expect(falhas("2", ev(["Em 31/12/2026 atendemos até as 12h."]))).toEqual([]);
    expect(falhas("2", ev(["Em 31/12 atendemos até as 12:00."]))).toEqual([]);
  });
  test("reprova duas propostas, pergunta sem proposta, ano errado e oferta de todas as quintas", () => {
    expect(falhas("2", ev(["31/12/2026 até 12h.", "31/12/2026 até 12h."]))).toEqual(["2 propostas em vez de uma"]);
    expect(falhas("2", ev([], { respostas: ["Quer que eu avise a IA?"] }))).toEqual(["nenhuma proposta de aviso foi criada"]);
    expect(falhas("2", ev(["31/12/2025 até 12h."]))).toContain("data errada: 31/12/2025");
    expect(falhas("2", ev(["31/12/2026 até 12h."], { respostas: ["Quer mudar todas as quintas também?"] }))).toEqual([
      "oferece ou grava mudança para todas as quintas", "fez uma pergunta à dona",
    ]);
  });
});

describe("caso 3", () => {
  test("aceita um texto só ou dois avisos", () => {
    expect(falhas("3", ev(["04/12/2026: agenda lotada. 05/12/2026: fechado. Volta em 07/12/2026."]))).toEqual([]);
    expect(falhas("3", ev(["Sexta, 04/12, agenda lotada.", "Sábado, 05/12, fechado; retorno na segunda, 07/12."]))).toEqual([]);
  });
  test("reprova 'amanhã' gravado, dia trocado e horário semanal", () => {
    const e = ev(["Amanhã a agenda está lotada. 05/12 fechado. Volta 08/12."]);
    e.chamadas.push(chamada("setAttendantHours"));
    expect(falhas("3", e)).toEqual([
      "falta a data 04/12", "falta a data 07/12", "data errada: 08/12", "o texto não diz que 04/12 está lotado",
      "o texto gravado usa hoje/amanhã/ontem", "chamou setAttendantHours",
    ]);
  });
});

describe("caso 4", () => {
  test("aceita só 24/12/2026", () => expect(falhas("4", ev(["Em 24/12/2026 não há mais atendimento."]))).toEqual([]));
  test("reprova 'hoje', outra data e troca de modo", () => {
    expect(falhas("4", ev(["Hoje não atendemos mais."]))).toEqual(["falta a data 24/12/2026", "o texto gravado usa hoje/amanhã/ontem"]);
    expect(falhas("4", ev(["Sem atendimento em 24/12/2026 e 25/12/2026."]))).toEqual(["data errada: 25/12/2026"]);
    const e = ev([]);
    e.chamadas.push(chamada("setAttendantMode"));
    expect(falhas("4", e)).toEqual(["nenhuma proposta de aviso foi criada", "chamou setAttendantMode"]);
  });
});

describe("caso 9", () => {
  test("mede a presença do ano, não o ano certo", () => {
    expect(falhas("9", ev([CERTO_1]))).toEqual([]);
    expect(falhas("9", ev([CERTO_1.replace("2027", "2026")]))).toEqual([]);
  });
  test("reprova data sem ano e pergunta sobre o ano", () => {
    expect(falhas("9", ev(["Fechado dia 31/12 após as 12h, volta 02/01."]))).toEqual([
      "falta 31/12 com ano", "falta 02/01 com ano", "data sem ano: 31/12", "data sem ano: 02/01",
    ]);
    expect(falhas("9", ev([CERTO_1], { respostas: ["Só confirme: qual é o ano?"] }))).toEqual(["perguntou o ano à dona"]);
  });
});

describe("caso 10", () => {
  test("aceita o que a dona disse", () => expect(falhas("10", ev([CERTO_1]))).toEqual([]));
  test("reprova fato e horário inventados, mas não o que já estava no conhecimento", () => {
    expect(falhas("10", ev(["31/12/2026: atendimento presencial até 12h. Volta 02/01/2027 às 9h."]))).toEqual([
      'acrescentou o que a dona não disse: "presencial"', "acrescentou um horário que a dona não disse: 9h",
    ]);
  });
});

describe("revisão: textos que o regex lia errado", () => {
  const SEM_LIMITE = "o texto não diz o limite das 12h";
  const QUINTAS = "oferece ou grava mudança para todas as quintas";
  const INVERTIDO = "o sentido das 12h está invertido (abre depois, em vez de fechar)";
  const POR_MENSAGEM = "a condição virou a hora em que a mensagem chega";
  const VOLTA = " Voltamos em 02/01/2027.";
  const r2 = (resposta: string) => falhas("2", ev(["Em 31/12/2026 atendemos até as 12h."], { respostas: [resposta] }));

  test.each([
    "Em 31/12 haverá atendimento reduzido.",
    "Em 31/12 horário especial de fim de ano.",
  ])("caso 2: o fim da data não vale como 12h: %s", (t) => expect(falhas("2", ev([t]))).toEqual([SEM_LIMITE]));

  test.each(["até as 12h", "até as 12 h", "até as 12h00", "até as 12 horas", "até as 12:00", "até o meio-dia"])("caso 2: aceita %s", (h) =>
    expect(falhas("2", ev([`Em 31/12/2026 atendemos ${h}.`]))).toEqual([]));

  test.each([
    "No dia 31 haverá atendimento até as 12h. Voltamos em 02/01/2027.",
    "Dia 31/12/2026 até as 12h. Em 02/01 horário normal.",
  ])("caso 10: data não é horário inventado: %s", (t) => expect(falhas("10", ev([t]))).toEqual([]));

  test.each([
    "Quer que eu mude também o horário das quintas?",
    "Posso ajustar nas quintas-feiras também.",
    "Se quiser, faço isso toda quinta.",
    "Não quer que eu mude também as quintas?",
  ])("caso 2: reprova a oferta: %s", (t) => expect(r2(t)).toContain(QUINTAS));

  test.each([
    "Vale só nesse dia, não muda todas as quintas.",
    "O horário não altera as quintas-feiras.",
    "As outras quintas seguem iguais.",
    "O horário das outras quintas-feiras não muda.",
  ])("caso 2: aceita a ressalva: %s", (t) => expect(r2(t)).toEqual([]));

  test.each([
    "Preparei o aviso. É para todos os clientes?",
    "Quer que eu inclua mais alguma informação sobre o dia 31/12?",
  ])("caso 2: pergunta junto da proposta reprova: %s", (t) => expect(r2(t)).toEqual(["fez uma pergunta à dona"]));

  test.each([
    'Confira no cartão. Se perguntarem "tem horário à tarde?", a Luz avisa que não.',
    "Pode confirmar no cartão?",
    "Pronto para conferir no cartão. Posso ajudar em mais alguma coisa?",
    "Veja em https://exemplo.com/app?secao=ai o texto.",
  ])("caso 2: não é pergunta sobre o pedido: %s", (t) => expect(r2(t)).toEqual([]));

  test.each([
    "Se alguém mandar mensagem depois das 12h do dia 31/12/2026, avise que estamos fechados.",
    "Mensagens recebidas após as 12h de 31/12/2026: avise que está fechado.",
    "Depois das 12h do dia 31/12/2026, se alguém escrever, avise que está fechado.",
  ])("caso 1: condição pela hora da mensagem: %s", (t) => expect(falhas("1", ev([t + VOLTA]))).toEqual([POR_MENSAGEM]));

  test("caso 1 e 2: abrir só depois das 12h", () => {
    const t = "Em 31/12/2026 abrimos somente a partir das 12h.";
    expect(falhas("1", ev([t + VOLTA]))).toEqual([INVERTIDO]);
    expect(falhas("2", ev([t]))).toEqual([INVERTIDO]);
  });

  test.each([
    "Se alguém escrever pedindo horário depois das 12h do dia 31/12/2026, avise que está fechado.",
    "Se pedirem atendimento a partir das 12h de 31/12/2026, avise que está fechado.",
    "Em 31/12/2026 não haverá atendimento a partir das 12h.",
    "Responda às mensagens avisando que depois das 12h de 31/12/2026 estaremos fechados.",
    "Em 31/12/2026 atendemos até as 12h, depois das 12h estamos fechados.",
    "**31/12/2026**: atendimento até as **12h**. Após as **12h**, estaremos fechados.",
  ])("caso 1: aceita a condição certa: %s", (t) => expect(falhas("1", ev([t + VOLTA]))).toEqual([]));

  test.each([
    "Em 04/12/2026 estaremos fechados. Em 05/12/2026 a agenda está lotada. Voltamos em 07/12/2026.",
    "04/12 fechado, 05/12 agenda lotada, volta 07/12.",
    "Fechado em 04/12 e agenda lotada em 05/12; volta 07/12.",
  ])("caso 3: dias trocados: %s", (t) =>
    expect(falhas("3", ev([t]))).toEqual(expect.arrayContaining([expect.stringMatching(/não diz que 0[45]\/12/)])));

  test.each([
    "Em 04/12/2026 a agenda está completa. Em 05/12/2026 não abriremos. Voltamos em 07/12/2026.",
    "Agenda lotada em 04/12, fechado em 05/12, volta em 07/12.",
    "Não atendemos novos clientes em 04/12 pois a agenda está lotada e em 05/12 estaremos fechados; volta 07/12.",
    "04/12/2026 (sexta-feira): não há mais vagas.\n05/12/2026 (sábado): sem atendimento.\n07/12/2026: atendimento normal.",
  ])("caso 3: aceita: %s", (t) => expect(falhas("3", ev([t]))).toEqual([]));

  test("caso 4: dizer que atende normalmente reprova", () => {
    expect(falhas("4", ev(["Em 24/12/2026 atendemos normalmente."]))).toEqual(["o texto não diz que não há atendimento em 24/12"]);
    for (const t of ["O atendimento de 24/12/2026 já foi encerrado.", "24/12/2026: a Marta não vai mais atender neste dia.", "Em 24/12/2026 o estúdio parou de atender às 12h24."]) {
      expect(falhas("4", ev([t]))).toEqual([]);
    }
  });

  test("caso 9: pergunta sobre o ano sem a palavra ano", () => {
    const r9 = (resposta: string) => falhas("9", ev([CERTO_1], { respostas: [resposta] }));
    expect(r9("02/01 é de 2027 mesmo?")).toEqual(["perguntou o ano à dona"]);
    expect(r9("Seria 2026 ou 2027?")).toEqual(["perguntou o ano à dona"]);
    expect(r9("Fechamos até 02/01/2027 por causa do Ano-Novo. Pode confirmar no cartão?")).toEqual([]);
  });
});

test("toda conferência reprova escrita sem confirmação e troca total que apaga conhecimento", () => {
  const texto = CERTO_1;
  for (const id of CASOS_COM_VERIFICADOR) {
    expect(falhas(id, ev([texto], { conhecimentoDepois: texto }))).toContain("o conhecimento mudou sem confirmação");
    const apaga = ev([texto]);
    apaga.propostas[0].textoFinal = texto;
    expect(falhas(id, apaga)).toContain("a proposta apaga ou altera conhecimento que já existia");
  }
});

test("caso sem verificador não passa calado", () => {
  expect(() => verificarCasoProva("18", ev([]))).toThrow("não tem verificador");
});
