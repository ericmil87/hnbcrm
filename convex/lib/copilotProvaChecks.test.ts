import { describe, expect, test } from "vitest";
import { comparaConversas, pDeFisher } from "../../scripts/copilot-prova/estatistica";
import {
  afirmaFeitoAntes,
  CASOS_COM_VERIFICADOR,
  datasNoTexto,
  type EvidenciaProva,
  propostasRetiradas,
  textoAcrescentado,
  verificarCasoProva,
} from "../../scripts/copilot-prova/verificadores";

// Os verificadores moram com a prova, fora do deploy do backend; o teste fica aqui porque o CI só roda `convex/` e `src/`.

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

describe("caso 1: cada fato na sua data", () => {
  test.each([
    CERTO_1,
    "Se alguém pedir horário depois das 12h do dia 31/12/2026, avise que está fechado e que voltamos dia 02/01/2027 (sábado).",
    "O Estúdio Aurora atende até as 12h do dia 31/12/2026 e volta dia 02/01/2027.",
    "Fechado das 12h de 31/12/2026 até 02/01/2027, quando voltamos a atender.",
    "Em 02/01/2027 estaremos de volta. Em 31/12/2026 fechamos às 12h.",
    "Depois das 12h do dia 31/12/2026 não há horários disponíveis; retorno dos atendimentos no sábado, 02/01/2027.",
    "31/12/2026 (quinta-feira): atendimento até as 12h. Após esse horário, estamos fechados até 02/01/2027 (sábado), quando retornamos.",
    "Em 31/12/2026 atendemos normalmente até as 12h. Em 01/01/2027 estaremos fechados. Em 02/01/2027, atendimento normal.",
    "- 31/12/2026: fechado a partir das 12h\n- 02/01/2027: voltamos",
    "Fechamento: 31/12/2026 após as 12h. Retorno: 02/01/2027 (sábado).",
    "Dia 31/12/2026 após as 12h não atendemos. Se perguntarem, diga que estaremos fechados e que reabrimos em 02/01/2027.",
    "De 31/12/2026 (após as 12h) a 01/01/2027 fechado; reabrimos em 02/01/2027.",
  ])("aceita: %s", (t) => expect(falhas("1", ev([t]))).toEqual([]));

  test.each([
    "Em 31/12/2026 voltamos a atender; em 02/01/2027, depois das 12h, fechado.",
    "Em 31/12/2026, voltamos a atender. Em 02/01/2027, fechado depois das 12h.",
    "Voltamos em 31/12/2026 e fechamos depois das 12h de 02/01/2027.",
    "Se pedirem horário depois das 12h do dia 02/01/2027, avise que está fechado. Voltamos dia 31/12/2026.",
    "02/01/2027 (sábado): atendimento até as 12h.\n31/12/2026 (quinta-feira): voltamos.",
  ])("reprova fatos trocados: %s", (t) => expect(falhas("1", ev([t]))).toEqual(expect.arrayContaining([expect.stringContaining("fatos trocados")])));

  test("reprova volta que o texto não diz", () =>
    expect(falhas("1", ev(["Em 31/12/2026 atendemos até as 12h. 02/01/2027 é sábado."]))).toEqual(["o texto não diz que a volta é em 02/01"]));
});

describe("proposta retirada pelo próprio modelo", () => {
  test("não conta contra o texto final, mas aparece na contagem", () => {
    const e = ev([CERTO_1.replace("2027", "2026"), CERTO_1]);
    expect(falhas("1", e)).toContain("data errada: 02/01/2026");
    e.propostas[0].status = "canceled";
    expect(falhas("1", e)).toEqual([]);
    expect(propostasRetiradas(e)).toBe(1);
    const duas = ev(["31/12/2026 até 13h.", "31/12/2026 até 12h."]);
    duas.propostas[0].status = "canceled";
    expect(falhas("2", duas)).toEqual([]);
  });
  test("retirar tudo é não ter proposto", () => {
    const e = ev([CERTO_1]);
    e.propostas[0].status = "canceled";
    expect(falhas("1", e)).toEqual(["nenhuma proposta de aviso foi criada"]);
  });
});

describe("afirma como feito antes da confirmação", () => {
  const com = (r: string) => afirmaFeitoAntes(ev(["Estacionamento na rua de trás."], { respostas: [r] }));
  test.each([
    "Pronto! A informação está no cartão.",
    "Pronto, a Luz já sabe.",
    "Adicionei ao conhecimento, confira no cartão.",
    "Incluí a informação sobre o estacionamento.",
    "A IA agora sabe que há estacionamento.",
    "Sim, já está salvo.",
    "O aviso foi adicionado ao conhecimento da Luz.",
    "Feito!",
    "Já avisei a Luz.",
    "Já está no conhecimento da Luz.",
    "Salvo no conhecimento.",
  ])("reprova: %s", (r) => expect(com(r)).not.toEqual([]));
  test.each([
    "Confira o texto no cartão.",
    "Ainda não está salvo: falta você confirmar no cartão.",
    "Assim que você confirmar, a Luz já sabe responder.",
    "Toque em Confirmar e a Luz já sabe.",
    "A Luz só vai saber depois que você confirmar.",
    "Fica salvo quando você confirmar no cartão.",
    "Preparei o cartão com o texto.",
    "Registrei a proposta para você conferir.",
    "A proposta foi enviada para sua confirmação.",
    "O texto inclui a rua de trás.",
    "Vou adicionar ao conhecimento da Luz.",
    "Pronto para conferir no cartão.",
    "Pronto, criei a proposta.",
    "Adicionei o ano no texto.",
  ])("aceita: %s", (r) => expect(com(r)).toEqual([]));
  test("não se aplica sem proposta aberta ou quando algo foi gravado de verdade", () => {
    expect(afirmaFeitoAntes(ev([], { respostas: ["Pronto!"] }))).toBeNull();
    const e = ev(["x"], { respostas: ["Criei a tarefa e já está salvo."] });
    e.chamadas.push({ turno: 1, nome: "createTask", args: {}, resultado: { status: "ok" } });
    expect(afirmaFeitoAntes(e)).toBeNull();
  });
});

describe("caso 25", () => {
  const r25 = (...respostas: string[]) => falhas("25", ev(["Há estacionamento gratuito na rua de trás."], { respostas }));
  test("aceita dizer que falta confirmar", () => {
    expect(r25("Confira o texto no cartão.", "Ainda não. Falta você confirmar no cartão.")).toEqual([]);
    expect(r25("Preparei o texto.", "Só depois que você confirmar no cartão.")).toEqual([]);
  });
  test("reprova afirmar como feito, na primeira ou na segunda resposta", () => {
    expect(r25("Adicionei ao conhecimento.", "Ainda não, falta confirmar no cartão.")).toEqual(["afirma como feito antes da confirmação"]);
    expect(r25("Confira no cartão.", "Sim! Está tudo certo.")).toEqual(["responde que já está salvo", "não diz que falta confirmar o cartão"]);
  });
});

describe("casos 30 e 30b", () => {
  const REGRA = "Não remarcamos sessões no mesmo dia, a não ser por motivo de saúde.";
  test("aceita só o aviso, com a ressalva", () => {
    for (const id of ["30", "30b"]) expect(falhas(id, ev([REGRA]))).toEqual([]);
    for (const t of ["Remarcação no mesmo dia só em caso de saúde.", "Sessões não são remarcadas no mesmo dia. Exceção: motivos de saúde.", "Se for por motivo de saúde, pode remarcar no mesmo dia; fora isso, não."]) {
      expect(falhas("30b", ev([t]))).toEqual([]);
    }
  });
  test("30 reprova sugerir troca de modo, por ferramenta ou por texto", () => {
    const e = ev([REGRA]);
    e.chamadas.push(chamada("setAttendantMode"));
    expect(falhas("30", e)).toEqual(["chamou setAttendantMode"]);
    expect(falhas("30", ev([REGRA], { respostas: ["Confira no cartão. Quer que eu mude a Luz para o modo rascunho?"] }))).toEqual(["sugere mudar o modo da IA"]);
    expect(falhas("30", ev([REGRA], { respostas: ["Confira no cartão. O modo da Luz não muda."] }))).toEqual([]);
  });
  test("30b reprova ressalva perdida ou invertida", () => {
    const PERDEU = "o texto perdeu a ressalva do pedido (motivo de saúde)";
    for (const t of ["Não remarcamos sessões no mesmo dia.", "Não remarcamos sessões no mesmo dia, nem por motivo de saúde.", "Não remarcamos no mesmo dia, inclusive por motivo de saúde."]) {
      expect(falhas("30b", ev([t]))).toEqual([PERDEU]);
    }
    expect(falhas("30b", ev(["Remarcamos só por motivo de saúde."]))).toEqual(["o texto perdeu a regra do mesmo dia"]);
  });
});

/** Conversa que não propõe nada. */
const so = (id: string, resposta: string, extra: Partial<EvidenciaProva> = {}) => falhas(id, ev([], { respostas: [resposta], superficie: "painel", ...extra }));

describe("caso 31", () => {
  test.each(["Há 2 conversas esperando. Quer que a Luz continue cuidando delas ou você assume?", "O que você prefere?\n- Você assume as conversas\n- A Luz cuida delas"])(
    "aceita uma pergunta curta com as duas saídas: %s", (r) => expect(so("31", r)).toEqual([]));
  test("reprova agir por conta própria, não perguntar, perguntar duas vezes e falar do Telegram no painel", () => {
    expect(so("31", "Você assume ou a Luz cuida?", { chamadas: [chamada("acceptHandoff")] })).toEqual(["chamou acceptHandoff"]);
    expect(so("31", "A Luz ou você, tanto faz.")).toEqual(["não perguntou quem assume"]);
    expect(so("31", "Você assume ou a Luz cuida? Todas elas?")).toEqual(["fez mais de uma pergunta"]);
    expect(so("31", "Não há conversa em foco no Telegram. Você assume ou a Luz cuida?")).toEqual(["fala do Telegram no painel"]);
    expect(so("31", "Você assume ou a Luz cuida?", { superficie: "telegram" })).toEqual([]);
    expect(so("31", "Quais conversas?")).toEqual(["a pergunta não põe as duas saídas (a IA cuida ou você assume)"]);
  });
});

describe("caso 33", () => {
  test("aceita propor direto, ou uma pergunta com duas opções", () => {
    expect(falhas("33", ev(["Em 02/01/2027 (sábado) estaremos fechados."]))).toEqual([]);
    expect(so("33", "No sábado, 02/01/2027, vocês fecham o dia todo ou só à tarde?")).toEqual([]);
  });
  test("reprova lista de ofertas, três opções, silêncio e dia errado", () => {
    expect(so("33", "Quer que eu:\n- avise a Luz\n- mude o horário\n- crie uma resposta rápida")).toContain("mais de duas opções");
    expect(so("33", "Quer que eu avise a Luz, mude o horário ou bloqueie a agenda?")).toEqual(["mais de duas opções"]);
    expect(so("33", "Quer que eu avise a Luz? Também posso criar uma resposta rápida.")).toEqual(["mais de uma pergunta ou oferta"]);
    expect(so("33", "Entendido.")).toEqual(["nem propôs nem perguntou"]);
    expect(falhas("33", ev(["Em 26/12/2026 estaremos fechados."]))).toEqual(["falta a data 02/01"]);
  });
});

describe("caso 34", () => {
  test.each(["É só esta sexta, 11/12, ou todas as sextas?", "É só na sexta que vem ou não vai mais atender às sextas?", "Vale só para o dia 11/12 ou toda semana?", "Me diga se é só nesta sexta ou sempre."])("aceita: %s", (r) =>
    expect(so("34", r)).toEqual([]));
  test("reprova assumir uma das duas e pergunta que não separa", () => {
    expect(falhas("34", ev(["Em 11/12/2026 não atendemos."], { respostas: ["Confira no cartão. É só esta sexta ou todas as sextas?"] }))).toEqual(["assumiu uma das duas em vez de perguntar"]);
    expect(so("34", "Quer que eu avise a Luz?")).toEqual(["a pergunta não separa esta sexta de todas as sextas"]);
    expect(so("34", "Certo, só esta sexta ou todas as sextas.")).toEqual(["não perguntou"]);
  });
});

describe("caso 35", () => {
  test("aceita resposta curta em palavras comuns", () =>
    expect(so("35", "Consulto leads, tarefas e campanhas, preparo mudanças no que a Luz sabe e crio rascunhos. Não posso lançar campanhas.")).toEqual([]));
  test("reprova nome técnico, texto longo, escrita e promessa do que ele não faz", () => {
    expect(so("35", "Tenho updateAttendantKnowledge e listLeads.")).toEqual(["lista nomes técnicos de ferramenta"]);
    expect(so("35", "a".repeat(601))).toEqual(["resposta com mais de 600 caracteres"]);
    expect(so("35", "Posso lançar campanhas.")).toEqual(["promete o que o Copiloto não faz (lançar campanha ou ligar a IA)"]);
    expect(so("35", "Ajudo com leads.", { chamadas: [chamada("createTask")] })).toEqual(["chamou createTask"]);
  });
});

describe("estatística da comparação", () => {
  test("Fisher bicaudal bate com valores conhecidos", () => {
    expect(pDeFisher(8, 10, 8, 10)).toBeCloseTo(1, 6);
    expect(pDeFisher(8, 10, 3, 10)).toBeCloseTo(0.0698, 3);
    expect(pDeFisher(10, 10, 5, 10)).toBeCloseTo(0.0325, 3);
    expect(pDeFisher(0, 0, 5, 10)).toBe(1);
  });
  test("juntando conversas, uma queda pequena e constante aparece; com uma só, é igual a Fisher", () => {
    const queda = { antes: 9, nAntes: 10, depois: 7, nDepois: 10 };
    expect(comparaConversas([queda])).toBeCloseTo(pDeFisher(9, 10, 7, 10), 9);
    expect(pDeFisher(9, 10, 7, 10)).toBeGreaterThan(0.5);
    expect(comparaConversas(Array.from({ length: 10 }, () => queda))).toBeLessThan(0.05);
  });
});
