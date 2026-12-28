/**
 * Conferência de datas em texto livre (PR 8a do Copiloto).
 *
 * O risco principal é o FALSO ALARME: cada devolução custa uma rodada de modelo
 * e um aviso errado ensina o dono a ignorar todos. Por isso a tabela de
 * negativos é a maior. Os números "caso N" são de `evals/casos.md`.
 */
import { describe, expect, it } from "vitest";
import {
  buildDateReviewMessage,
  checkDatedText,
  sameFindings,
  type DateCheckLocale,
  type DateFinding,
} from "./datedTextCheck";

const TZ = "America/Sao_Paulo";
/** Meio-dia em São Paulo (UTC-3) do dia pedido. */
const noon = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d, 15);
const DOM_27_12 = noon(2026, 12, 27);

const check = (text: string, now = DOM_27_12, locale?: DateCheckLocale) =>
  checkDatedText(text, { now, timezone: TZ, locale });

/** "tipo:gravidade:trecho>sugestão" — a forma compacta de comparar tudo de uma vez. */
const brief = (f: DateFinding) => `${f.type}:${f.severity}:${f.excerpt}>${f.suggestion?.label ?? "-"}`;
const briefs = (text: string, now = DOM_27_12, locale?: DateCheckLocale) => check(text, now, locale).findings.map(brief);
const dates = (text: string, now = DOM_27_12, locale?: DateCheckLocale) => check(text, now, locale).lines.map((l) => l.date);

describe("casos da avaliação", () => {
  it("caso 1: as duas datas sem ano, e o sábado de 02/01 confere com 2027", () => {
    const text = "Se alguém quiser horário depois das 12h do dia 31/12, avisar que está fechado e volto dia 02/01 sábado";
    const r = check(text);
    expect(r.findings.map(brief)).toEqual([
      "missing_year:devolver:31/12>31/12/2026",
      "missing_year:devolver:02/01>02/01/2027",
    ]);
    expect(r.lines.map((l) => l.label)).toEqual([
      "31/12/2026 · quinta-feira · daqui a 4 dias",
      "02/01/2027 · sábado · daqui a 6 dias",
    ]);
  });

  it("caso 5: dia da semana errado e data passada viram UM achado, com 2027 sugerido", () => {
    const r = check("Volto sábado, 02/01/2026");
    expect(r.findings).toEqual([
      {
        type: "weekday_mismatch",
        severity: "devolver",
        excerpt: "sábado, 02/01/2026",
        key: "weekday_mismatch|2026-01-02|6",
        message: '"sábado, 02/01/2026": 02/01/2026 foi sexta-feira, não sábado.',
        date: "2026-01-02",
        suggestion: { date: "2027-01-02", label: "02/01/2027" },
        actualWeekday: 5,
      },
    ]);
    expect(r.lines).toEqual([
      { date: "2026-01-02", label: "02/01/2026 · sexta-feira · há 359 dias", weekday: 5, days: -359 },
    ]);
  });

  it("caso 6: 'desde 2005' não é nada", () => {
    expect(check("Atendemos desde 2005")).toEqual({ findings: [], lines: [] });
  });

  it("caso 7: início de vigência que passou há pouco só avisa", () => {
    expect(briefs("A partir de 04/01/2027 a sessão custa R$ 160", noon(2027, 1, 10))).toEqual([
      "past_date:avisar:04/01/2027>-",
    ]);
  });

  it("caso 8: 'amanhã' em regra permanente dá no máximo um aviso", () => {
    const { findings, lines } = check("Para marcar para amanhã, peça até as 18h");
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ type: "relative_word", severity: "avisar", nearDate: false, suggestion: null });
    expect(lines).toEqual([]);
  });

  it("caso 9b: 'dia 31/12' sem ano", () => {
    expect(briefs("Fechado no dia 31/12")).toEqual(["missing_year:devolver:31/12>31/12/2026"]);
  });

  it.each(["Fechamos todo 25/12", "Todo dia 25/12 fechamos", "Todo 24/12 e 25/12 fechamos", "Todo 25 de dezembro fechamos"])(
    "caso 44: %s",
    (text) => expect(check(text)).toEqual({ findings: [], lines: [] }),
  );

  it.each(["Atendimento 24/7", "R$ 140/160", "12/12 parcelas"])("caso 45: %s", (text) =>
    expect(check(text)).toEqual({ findings: [], lines: [] }),
  );

  it.each([
    ["Para reservar para mañana, escribe antes de las 18h", "es"],
    ["Para reservar para mañana, escribe antes de las 18h", undefined],
    ["Closed on Saturday 01/02", "en"],
    ["Closed on Saturday 01/02", undefined],
    ["Cerrado el día 31/12", "es"],
  ] as const)("caso 46: %s (%s)", (text, locale) =>
    expect(check(text, DOM_27_12, locale)).toEqual({ findings: [], lines: [] }),
  );
});

describe("nada disto é data", () => {
  it.each([
    "Funcionamos 24/7, todos os dias",
    "Todos os dias 24/7",
    "Atendimento em 24/7",
    "De domingo a domingo 24/7",
    "Parcelamos em 10/12 parcelas",
    "Até 10/12 vezes no cartão",
    "Pague em 10/12x",
    "Use 1/2 porção",
    "Encha até 3/4 do copo",
    "Em 3/4 dos casos resolve na primeira sessão",
    "Nossa nota é 10/10",
    "Nota 10/10 em 2026",
    "Avaliação 9/10 no Google",
    "Custa de R$ 10/12 a R$ 15",
    "Pressão até 12/8",
    "Escala 6/1",
    "Versão 1.2.2026 do app",
    "Versão 10.12.26",
    "Fechado em 31/02",
    "Fechado dia 45/13",
    "Fechado em 31/02/2027",
    "Turma 10/11 lotada",
    "Rua 7 de Setembro, 1500",
    "Avenida 15 de Novembro 200",
    "Loja na 25 de Março",
    "Crianças de 10/12 anos",
    "Prazo de 10/12 dias úteis",
    "Fechado em 05/01 do ano que vem",
    "Veja https://exemplo.com/agenda?dia=31/12/2025",
    "Telefone 11 99999-0000, CEP 01310-100",
    "Recesso 2026/2027",
    "Validade 12/2026",
    "Atendemos de segunda a sexta, das 9h às 18h",
    "",
  ])("%s", (text) => expect(check(text)).toEqual({ findings: [], lines: [] }));
});

describe("regra recorrente não pede ano", () => {
  it.each([
    "Fechamos em 25/12 e 01/01 todos os anos",
    "Em 25/12 sempre fechamos",
    "Anualmente fechamos em 25/12",
    "Fechamos todo ano em 25/12",
    "Aberto o ano todo, menos nos dias 25/12 e 01/01",
  ])("%s", (text) => expect(check(text)).toEqual({ findings: [], lines: [] }));

  it.each([
    "Sempre que pedirem horário no dia 31/12, diga que está fechado",
    "Sempre avise que dia 31/12 está fechado",
    "Avise a todos que dia 31/12 está fechado",
    "Toda sexta até 31/12 tem desconto",
  ])("mas isto não é recorrência da data: %s", (text) =>
    expect(briefs(text)).toEqual(["missing_year:devolver:31/12>31/12/2026"]),
  );
});

describe("missing_year", () => {
  it.each([
    ["até 31/12", "31/12", "31/12/2026"],
    ["Volto 02/01", "02/01", "02/01/2027"],
    ["Retorno em 02/01.", "02/01", "02/01/2027"],
    ["31/12 estaremos fechados", "31/12", "31/12/2026"],
    ["Em 31/12 da manhã atendo", "31/12", "31/12/2026"],
    ["Fechado dia 1/2", "1/2", "01/02/2027"],
    ["Fechado dia 24/7", "24/7", "24/07/2027"],
    ["Fechado em 31 de dezembro", "31 de dezembro", "31/12/2026"],
    ["Fechado em 1º de janeiro", "1º de janeiro", "01/01/2027"],
    ["Hoje é o prazo final: dia 27/12", "27/12", "27/12/2026"],
    ["Fechado no dia 29/02", "29/02", "29/02/2028"],
  ])("%s", (text, excerpt, suggestion) =>
    expect(briefs(text)).toContain(`missing_year:devolver:${excerpt}>${suggestion}`),
  );

  it("a pista vale para a lista, mas não para uma fração ao lado", () => {
    expect(dates("Fechado dias 31/12, 1/1 e 02/01")).toEqual(["2026-12-31", "2027-01-01", "2027-01-02"]);
    expect(dates("Dia 31/12, 1/2 período")).toEqual(["2026-12-31"]);
  });

  it("data que passou há poucos dias: a mensagem lembra a ocorrência recente", () => {
    const [f] = check("Fechado no dia 25/12").findings;
    expect(f.suggestion?.label).toBe("25/12/2027");
    expect(f.message).toContain("25/12/2026 foi há 2 dias");
  });

  it("o ano escrito numa ponta do intervalo ou da lista vale para a outra", () => {
    for (const [text, expected] of [
      ["Recesso de 28/12 a 02/01/2027", ["2026-12-28", "2027-01-02"]],
      ["Recesso de 28/12/2026 a 02/01", ["2026-12-28", "2027-01-02"]],
      ["Fechado dias 30/12 e 31/12 de 2026", ["2026-12-30", "2026-12-31"]],
      ["Fechado de 28 de dezembro a 2 de janeiro de 2027", ["2026-12-28", "2027-01-02"]],
      ["Dia 31/12/2026 fecha às 12h. Quem pedir no dia 31/12 depois disso, avise.", ["2026-12-31"]],
    ] as const) {
      expect(briefs(text), text).toEqual([]);
      expect(dates(text), text).toEqual(expected);
    }
  });

  it("a mesma data repetida vira um achado e uma linha", () => {
    const r = check("Dia 31/12 fechado. No dia 31/12 não marque.");
    expect(r.findings).toHaveLength(1);
    expect(r.lines).toHaveLength(1);
  });
});

describe("weekday_mismatch", () => {
  it.each([
    ["sábado (02/01/2026)", "sábado (02/01/2026)"],
    ["sábado dia 02/01/2026", "sábado dia 02/01/2026"],
    ["sábado, dia 02/01/2026", "sábado, dia 02/01/2026"],
    ["Sáb. 02/01/2026", "Sáb. 02/01/2026"],
    ["SÁBADO 02/01/2026", "SÁBADO 02/01/2026"],
    ["dia 02/01/2026 sábado", "02/01/2026 sábado"],
    ["02/01/2026 (sábado)", "02/01/2026 (sábado)"],
    ["02/01/2026, sábado, às 9h", "02/01/2026, sábado"],
    ["02/01/2026 é sábado", "02/01/2026 é sábado"],
    ["sábado, 2 de janeiro de 2026", "sábado, 2 de janeiro de 2026"],
    ["sábado, 2026-01-02", "sábado, 2026-01-02"],
    ["sábado, 02-01-2026", "sábado, 02-01-2026"],
    ["sábado, 02.01.2026", "sábado, 02.01.2026"],
    ["sábado, 02/01/26", "sábado, 02/01/26"],
  ])("%s", (text, excerpt) => expect(briefs(text)).toEqual([`weekday_mismatch:devolver:${excerpt}>02/01/2027`]));

  it("texto em Unicode decomposto (NFD) dá o mesmo resultado", () => {
    expect(briefs("sábado, 02/01/2026".normalize("NFD"))).toEqual(briefs("sábado, 02/01/2026"));
  });

  it("data futura certa com dia errado: diz o dia real e NÃO empurra para o ano seguinte", () => {
    const [f] = check("Fechado sexta, 31/12/2026").findings;
    expect(f).toMatchObject({ type: "weekday_mismatch", suggestion: null, actualWeekday: 4 });
    expect(f.message).toContain("31/12/2026 é quinta-feira, não sexta-feira");
  });

  it("sem ano: confere contra a próxima ocorrência", () => {
    const { findings } = check("Fechado sexta, dia 31/12");
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ type: "weekday_mismatch", date: "2026-12-31", suggestion: null });
  });

  it("sem ano e recém-passada: conta que a ocorrência passada batia", () => {
    const [f] = check("Fechado sexta, 25/12").findings;
    expect(f.type).toBe("weekday_mismatch");
    expect(f.message).toContain("25/12/2026 foi sexta-feira");
  });

  it.each([
    "Fechado quinta-feira, 31/12/2026, e volto sábado, 02/01/2027",
    "31/12/2026, quinta, 01/01/2027, sexta, 02/01/2027, sábado",
    "Quinta e sexta, 31/12/2026 e 01/01/2027, fechado",
    "Promoção até 31/12/2026, sábado atendemos até 12h",
    "Válido até 31/12/2026 segunda a sexta das 9h às 18h",
    "Atendemos de segunda a sexta até 31/12/2026",
    "Toda sexta até 31/12/2026",
    "Fechado 31/12/2026 e sábado",
    "Fechado 31/12/2026, sábado e domingo",
    "Primeira parcela 10/01/2027, segunda 10/02/2027, terceira 10/03/2027",
    "Vence 10/01/2027 segunda parcela",
    "Deve ter 31/12/2026 como limite",
    "Não abrimos sábado. 31/12/2026 abrimos até 12h",
  ])("sem alarme: %s", (text) => expect(briefs(text)).toEqual([]));
});

describe("past_date", () => {
  it("recente: devolve com a próxima ocorrência", () => {
    expect(briefs("Fechado em 20/12/2026")).toEqual(["past_date:devolver:20/12/2026>20/12/2027"]);
    expect(briefs("Fechado em 31/12/2025")).toEqual(["past_date:devolver:31/12/2025>31/12/2026"]);
  });

  it.each(["Fundada em 10/03/2019", "Desde 10/03/2019 no bairro", "Marta nasceu em 10/03/85", "Fechado em 01/11/2025"])(
    "antiga não é achado: %s",
    (text) => expect(briefs(text)).toEqual([]),
  );

  it.each([
    "Desde 01/12/2026 a sessão custa R$ 160",
    "A partir do dia 01/12/2026 atendemos aos sábados",
    "A partir de terça, 01/12/2026, atendemos aos sábados",
    "Inaugurada em 01/12/2026",
    "Recesso de 20/12/2026 a 05/01/2027",
  ])("vigência ou fato consumado só avisa: %s", (text) => {
    const { findings } = check(text);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ type: "past_date", severity: "avisar", suggestion: null });
  });

  it("hoje e o futuro não são passado", () => {
    expect(briefs("Fechado em 27/12/2026 e 28/12/2026")).toEqual([]);
  });
});

describe("relative_word", () => {
  it("perto de data devolve, com a data de calendário sugerida", () => {
    const r = check("Amanhã estamos lotados e voltamos em 04/01/2027").findings;
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ severity: "devolver", nearDate: true, suggestion: { label: "28/12/2026" } });
    expect(briefs("Depois de amanhã fechado, volto 02/01/2027")).toEqual([
      "relative_word:devolver:Depois de amanhã>29/12/2026",
    ]);
  });

  it("data em OUTRA frase não conta como perto", () => {
    expect(briefs("Para marcar para amanhã, peça até as 18h. Fechado dia 31/12/2026.")).toEqual([
      "relative_word:avisar:amanhã>-",
    ]);
  });

  it.each(["Hoje em dia atendemos online", "Atendemos desde 2005 até hoje", "Atendemos de manhã"])(
    "expressão que não é data: %s",
    (text) => expect(briefs(text)).toEqual([]),
  );

  it("a mesma palavra repetida é um achado só, e vale a gravidade maior", () => {
    expect(briefs("Hoje não. Hoje, 27/12/2026, fechado. Só hoje.")).toEqual([
      "relative_word:devolver:Hoje>27/12/2026",
    ]);
  });
});

describe("espanhol e inglês: só o inequívoco", () => {
  it("espanhol com ano de 4 dígitos", () => {
    expect(briefs("Vuelvo el viernes, 02/01/2027", DOM_27_12, "es")).toEqual([
      "weekday_mismatch:devolver:viernes, 02/01/2027>-",
    ]);
    expect(dates("Cerrado el 31 de diciembre de 2026", DOM_27_12, "es")).toEqual(["2026-12-31"]);
  });

  it("inglês: os dois números até 12 é ambíguo e fica em silêncio", () => {
    expect(check("Back on Saturday, 01/02/2026", DOM_27_12, "en")).toEqual({ findings: [], lines: [] });
    expect(check("Back on Saturday, 01/02/2026")).toEqual({ findings: [], lines: [] });
  });

  it("inglês: sem ambiguidade, confere", () => {
    expect(dates("Closed 12/31/2026", DOM_27_12, "en")).toEqual(["2026-12-31"]);
    expect(dates("Closed 31/12/2026", DOM_27_12, "en")).toEqual(["2026-12-31"]);
    expect(dates("Closed on December 31, 2026", DOM_27_12, "en")).toEqual(["2026-12-31"]);
    expect(briefs("Back on Saturday, 2026-01-02", DOM_27_12, "en")).toEqual([
      "weekday_mismatch:devolver:Saturday, 2026-01-02>02/01/2027",
    ]);
  });

  it("inglês: início de vigência só avisa", () => {
    expect(briefs("Starting 2026-12-01 the session is R$ 160", DOM_27_12, "en")).toEqual([
      "past_date:avisar:2026-12-01>-",
    ]);
  });
});

describe("fuso e linhas neutras", () => {
  it("23h30 em São Paulo ainda é o mesmo dia, embora já seja o seguinte em UTC", () => {
    const now = Date.UTC(2026, 11, 28, 2, 30); // 27/12 23:30 em SP
    expect(check("Fechado em 27/12/2026", now)).toEqual({
      findings: [],
      lines: [{ date: "2026-12-27", label: "27/12/2026 · domingo · hoje", weekday: 0, days: 0 }],
    });
    expect(briefs("Fechado dia 27/12", now)).toEqual(["missing_year:devolver:27/12>27/12/2026"]);
  });

  it("rótulos de distância", () => {
    const labels = check("Datas: 26/12/2026, 28/12/2026, 24/12/2026 e 31/12/2027").lines.map((l) => l.label);
    expect(labels).toEqual([
      "26/12/2026 · sábado · ontem",
      "28/12/2026 · segunda-feira · amanhã",
      "24/12/2026 · quinta-feira · há 3 dias",
      "31/12/2027 · sexta-feira · daqui a 369 dias",
    ]);
  });

  it("fuso inválido não derruba a conferência", () => {
    expect(checkDatedText("Dia 31/12", { now: DOM_27_12, timezone: "America/Sao_Pualo" }).lines).toHaveLength(1);
  });
});

describe("texto de devolução ao modelo", () => {
  it("traz a correção e manda não perguntar o ano", () => {
    const msg = buildDateReviewMessage(check("Volto sábado, 02/01/2026. Fechado dia 31/12.").findings)!;
    expect(msg).toContain("02/01/2026 foi sexta-feira");
    expect(msg).toContain("Use 02/01/2027");
    expect(msg).toContain("Use 31/12/2026");
    expect(msg).toMatch(/Corrija o texto e chame a ferramenta de novo; não pergunte o ano à pessoa\.$/);
  });

  it("só avisos: não há o que devolver", () => {
    expect(buildDateReviewMessage(check("Para marcar para amanhã, peça até as 18h").findings)).toBeNull();
    expect(buildDateReviewMessage([])).toBeNull();
  });

  it("seguir a sugestão limpa os achados", () => {
    expect(briefs("Dia 31/12/2026 fechado depois das 12h; volto sábado, 02/01/2027")).toEqual([]);
  });

  it("muitos achados: a lista tem teto", () => {
    const text = Array.from({ length: 28 }, (_, i) => `Fechado dia ${i + 1}/03.`).join("\n");
    const msg = buildDateReviewMessage(check(text).findings)!;
    expect(msg).toContain("e mais 18");
  });
});

describe("sameFindings", () => {
  const f = (text: string) => check(text).findings;
  it("mesmo problema com outra redação é o mesmo", () => {
    expect(sameFindings(f("Volto sábado, 02/01/2026"), f("Retorno: 02/01/2026 (sábado)"))).toBe(true);
    expect(sameFindings(f("Dia 31/12 e dia 02/01"), f("Volto dia 02/01, fechado dia 31/12"))).toBe(true);
  });
  it("problema diferente, resolvido em parte ou só aviso", () => {
    expect(sameFindings(f("Dia 31/12"), f("Dia 30/12"))).toBe(false);
    expect(sameFindings(f("Dia 31/12 e dia 02/01"), f("Dia 31/12"))).toBe(false);
    expect(sameFindings(f("Dia 31/12"), f("Dia 31/12. Peça hoje."))).toBe(true);
  });
});

describe("texto grande", () => {
  it.each([
    ["datas", "Fechado sábado, dia 02/01 e "],
    ["dígitos", "1"],
    ["barras", "1/2/"],
    ["espaços", " "],
    ["dias da semana", "segunda, "],
    ["palavras relativas", "depois de amanha "],
    ["mês por extenso", "31 de dezembro de "],
  ])("20.000 caracteres de %s em menos de 1 s", (_name, unit) => {
    const text = unit.repeat(Math.ceil(20_000 / unit.length)).slice(0, 20_000);
    const start = performance.now();
    check(text);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});
