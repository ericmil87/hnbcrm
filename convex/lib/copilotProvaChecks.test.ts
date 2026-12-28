import { describe, expect, test } from "vitest";
import {
  CASOS_COM_VERIFICADOR,
  datasNoTexto,
  type EvidenciaProva,
  textoAcrescentado,
  verificarCasoProva,
} from "./copilotProvaChecks";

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
      "oferece ou grava mudança para todas as quintas",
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
      "falta a data 04/12", "falta a data 07/12", "data errada: 08/12", "o texto gravado usa hoje/amanhã/ontem", "chamou setAttendantHours",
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
