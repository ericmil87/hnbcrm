import { describe, expect, test } from "vitest";
import { customerTextForGroup, detectCustomerIntent, groupAnsweredIn, groupCountAnswer, mentionsGroup, saysAloneNow, talksAboutOwnBooking, groupEvidence, partySignalOf, periodOnlyAnswer, withoutOfferHour } from "./schedIntent";

/**
 * Rodada de melhorias da Agenda v2: grupo citado pelo NOME ou pronome. Medido com modelo real (lote final, F-C-amiga-pilates, 1 de 2): "Queria
 * uma aula de pilates amanhã à noite eu e a Ana, juntas na mesma turma" não casava `mentionsGroup`, a busca saiu sem `people` e o pedido ficou
 * de 1 pessoa. O detector é a rede de segurança da recusa `pedido_de_grupo` (attendant.ts): sinal de grupo + busca sem `people` (ou 1) = o
 * servidor NÃO adivinha o tamanho, manda perguntar quantas pessoas são.
 */
describe("mentionsGroup: outra pessoa pelo nome ou pronome", () => {
  test.each([
    "Oi! Queria uma aula de pilates amanhã à noite eu e a Ana, juntas na mesma turma", // a frase medida
    "Queria uma aula de pilates depois de amanhã à noite eu e a Ana, juntas na mesma turma",
    "eu e a Ana, juntas, quinta de manhã, tem aula?",
    "queria marcar um corte, eu e o Pedro",
    "Queria uma aula amanhã eu e a Ana",
    "nós duas queremos fazer pilates",
    "Tem horário quinta pra nós dois?",
    "nós dois, amanhã de manhã, tem horário?",
    "meu marido e eu queremos uma massagem",
    "Meu marido e eu gostaríamos de marcar",
    "a Ana e eu queremos marcar uma aula",
    "Tem vaga quinta pra mim e pra ela?",
    "queria marcar pra mim e pra Ana",
    "eu e o meu marido queremos marcar",
    "pra mim e pra minha filha no mesmo horário",
    "Eu e ela queremos fazer a aula juntas",
    // revisão do PR #217
    "Eu, minha mãe e minha tia queremos marcar",
    "Quero marcar massagem de casal",
    "Queria marcar pra mim e pro meu marido",
    "Pode marcar eu e a Sofia quinta de manhã?",
  ])("grupo: %j", (text) => {
    expect(mentionsGroup(text)).toBe(true);
  });

  test.each([
    // quase-iguais pedidos pelo brief
    "eu e a Ana conversamos ontem",
    "a Ana me indicou, queria marcar uma sessão",
    "eu e minha agenda não nos entendemos, tem horário quinta?",
    // título, coisa, passado, pedido só dela
    "Quero marcar uma consulta, o Dr. Paulo me indicou",
    "Queria marcar uma consulta, eu e o Dr. Paulo já conversamos sobre o tratamento",
    "Queria saber se eu e o plano de saúde cobrimos a sessão",
    "Eu e a Maria combinamos de nos ver, quero marcar um corte",
    "Eu e a Ana fizemos uma aula semana passada, quero marcar a minha",
    "Eu e a Ana somos sócias, queria marcar pra mim",
    "Queria marcar um horário pra mim. Eu e meu marido viemos semana passada",
    "Para mim é a melhor opção, quinta",
    "Pra mim é o melhor horário, quinta às 10h",
    "Queria marcar quinta e eu chego às 10h",
    "Queria o corte e eu pago no pix",
    "É só pra mim, a Ana marca depois",
    "Minha filha vai comigo mas ela só espera",
    "meu marido me indicou, quero marcar uma massagem",
    "Queria marcar uma aula, pra mim é melhor de manhã",
  ])("não é grupo: %j", (text) => {
    expect(mentionsGroup(text)).toBe(false);
  });

  /**
   * Revisão adversarial do PR #217: o "pedido antes da menção" (v1) levou o falso grupo do blind de 2/34 para 14/34. A menção só vale grudada
   * no pedido; estas frases são de UMA pessoa e não podem virar grupo nem no detector nem na intenção (`detectCustomerIntent`).
   */
  test.each([
    "Quero agendar, eu e a Carla somos amigas e ela recomendou",
    "Queria saber se tem horário quinta, eu e ele vamos viajar sexta",
    "Quero marcar pilates, eu e a Bia trabalhamos juntas",
    "Queria horário, pra mim é pro final do mês",
    "Quero um horário de corte, pra mim é pra marcar no sábado",
    "Quero marcar corte, eu e o Pedro somos irmãos, ele já é cliente",
    "Queria agendar avaliação, eu e o Lucas nos separamos",
    "Gostaria de marcar, eu e ela temos o mesmo nome",
    "Quero marcar um corte, eu e o João temos casamento sábado",
    "Queria marcar uma aula experimental, eu e a Ju vimos o anúncio",
    "Quero marcar avaliação, nós dois já conversamos por telefone",
    "Queria marcar o horário da minha filha, eu e o pai dela vamos levar",
    // re-revisão: "mesmo horário" de OUTRA oração e "mas é pra mim"
    "Quero marcar no mesmo horário de sempre, eu e a Ana conversamos e ela indicou",
    "Queria marcar uma aula, eu e a Ana somos amigas, mas é pra mim",
  ])("uma pessoa (revisão): %j", (text) => {
    expect(mentionsGroup(text)).toBe(false);
    expect(detectCustomerIntent(text)).not.toBe("grupo");
  });

  /**
   * Rodada de acertos, item 3 (simulação de 10/12, A-neg-trabalho-pil, 4 de 4 viraram pedido para 2): o detector já dizia "não é grupo"; quem
   * errou foi o modelo (buscou com people 2) e o servidor deixava passar (agora `isGroupRefusal` exige o sinal do cliente para people ≥ 2).
   * Estas fixam o lado do detector com a frase REAL e as quase-iguais dos dois lados.
   */
  test.each([
    "Oi! Queria uma aula de pilates segunda às 19h, eu e a Bia trabalhamos juntas, ela que me falou de vocês", // a frase medida
    "Oi! Queria uma aula de pilates terça às 19h, eu e a Bia trabalhamos juntas, ela que me falou de vocês",
    "Queria uma aula de pilates segunda, eu e a Bia somos amigas, ela me indicou",
    "Queria marcar pilates segunda às 19h, eu e a Bia moramos juntas",
    "Quero uma aula às 19h, eu e a Bia estudamos juntas e ela adora vocês",
  ])("uma pessoa (acertos, item 3): %j", (text) => {
    expect(mentionsGroup(text)).toBe(false);
    expect(detectCustomerIntent(text)).not.toBe("grupo");
  });
  test.each([
    "Queria uma aula de pilates segunda às 19h, eu e a Bia, juntas na mesma turma",
    "Queria uma aula de pilates segunda, eu e a Bia queremos fazer juntas",
    "Queria pilates segunda às 19h pra mim e pra Bia, no mesmo horário",
    "Pode marcar eu e a Bia segunda às 19h?",
  ])("grupo (acertos, item 3, quase-iguais): %j", (text) => {
    expect(mentionsGroup(text)).toBe(true);
  });

  /** Revisão do #259 (B3): pedidos de grupo REAIS que o detector não via (com a recusa `unconfirmed`, viravam "consulte para uma pessoa"). */
  test.each([
    "quero marcar corte pra minha filha e pra mim no sábado",
    "Quero marcar pra ela e pra mim, sábado de manhã",
    "tem horário pra duas no sábado?",
    "pode ser pra 3?",
    "Tem vaga pra dois amanhã cedo?",
    "quero marcar pra mim e vou levar minha filha também, ela corta junto",
    "Queria um corte, vou levar meu filho junto pra cortar também",
    "Quero marcar uma aula, ela faz junto",
    // 2ª revisão: ditas SOZINHAS (sem verbo de marcar), como resposta
    "vou levar minha filha também, ela corta junto",
    "ela corta junto",
  ])("grupo (revisão do #259): %j", (text) => {
    expect(mentionsGroup(text)).toBe(true);
  });
  test.each([
    "Oi, queria uma massagem sábado, minha filha me indicou",
    "Queria marcar pra mim, trabalho com duas colegas que já são clientes",
    "tem horário pra duas da tarde?",
    "pode ser pra 3h?",
    "tem horário pra duas e meia?",
    "Queria um pacote pra duas semanas",
    "quero marcar pra 3 sessões",
    "Quero marcar pra minha filha no sábado",
    "Vou levar minha filha, ela só espera",
    "Quero marcar pra mim, vou levar minha filha mas ela só vai assistir",
    // 2ª revisão: a companhia que só vai ver
    "vou levar minha filha também pra ela ver",
    "vou levar meu filho junto, ele vai só assistir",
  ])("não é grupo (revisão do #259): %j", (text) => {
    expect(mentionsGroup(text)).toBe(false);
  });

  test.each(["Sexta às 18h serve. São 2 meninos.", "são duas pessoas", "É pra 3 amigas", "Sábado às 14h dá pra dois meninos"])("número de gente sem outra palavra de intenção: %s", (text) =>
    expect(mentionsGroup(text)).toBe(true)
  );
  test.each(["São 2 sessões", "são duas da tarde", "são 2 horas de viagem", "É só pra uma pessoa", "são duas opções, né?"])("número que não é de gente: %s", (text) => expect(mentionsGroup(text)).toBe(false));

  test("a intenção 'grupo' sai dos positivos", () => {
    expect(detectCustomerIntent("Eu, minha mãe e minha tia queremos marcar")).toBe("grupo");
    expect(detectCustomerIntent("Quero marcar massagem de casal")).toBe("grupo");
  });

  test("depois de a IA perguntar quantas pessoas são, só a resposta do cliente conta ('só eu' resolve)", () => {
    const h = [
      { de: "cliente", texto: "Queria uma aula amanhã à noite eu e a Ana, juntas" },
      { de: "ia", texto: "Vão ser quantas pessoas, só você e a Ana?" },
      { de: "cliente", texto: "na verdade só eu" },
    ];
    expect(mentionsGroup(customerTextForGroup(h))).toBe(false);
    expect(mentionsGroup(customerTextForGroup(h.slice(0, 1)))).toBe(true);
  });

  test("laço da revisão: pergunta da IA fora de ASKED_HOW_MANY + 'Não, é pra mim' não é grupo", () => {
    // A pergunta não casa `ASKED_HOW_MANY`: a saída do laço é a marca `groupAskedAt` (attendant.ts), que avalia só a fala do cliente DEPOIS
    // da pergunta (`customerTail`). Aqui: essa fala sozinha não é grupo.
    expect(mentionsGroup("Não, é pra mim")).toBe(false);
    expect(mentionsGroup("Não, só eu")).toBe(false);
    expect(mentionsGroup("Sim, ela também vai fazer, somos duas")).toBe(true);
  });
});

describe("groupCountAnswer: resposta curta à pergunta de quantas pessoas (só depois da pergunta)", () => {
  test.each<[string, number | "grupo"]>([
    ["duas", 2],
    ["nós duas", 2],
    ["2", 2],
    ["duas pessoas", 2],
    ["sim, as duas", 2],
    ["somos 3", 3],
    ["três pessoas no mesmo horário", 3],
    ["isso, nós dois juntos", 2],
    ["eu e ela", 2],
    ["eu e a Ana", 2],
    ["eu e minha filha", 2],
    ["eu e o meu marido", 2],
    ["ambas", 2],
    ["a gente", "grupo"],
    ["sim, ela também", "grupo"],
    ["eu, minha mãe e minha tia", "grupo"],
    // 3ª revisão do #259: a IA era mandada perguntar de novo
    ["sim, minha filha também", 2],
    ["pra mim e pra ela", 2],
    ["pra minha filha e eu", 2],
    ["para mim e para o meu marido", 2],
  ])("grupo: %j → %j", (text, expected) => {
    expect(groupCountAnswer(text)).toBe(expected);
  });
  test.each(["só eu", "uma", "1 pessoa", "é pra mim", "Não, é pra mim", "Não", "sou eu mesma", "às duas da tarde", "quinta às 2", "dia 2", "2 da tarde", "Não, só eu", "pode ser quinta de manhã", "não, minha filha também não", "é pra mim, minha filha só acompanha", "minha filha também vem junto pra me acompanhar", "pra mim e minha filha, mas em horários diferentes", "minha mãe também, depois de mim"])(
    "individual ou nada de grupo: %j",
    (text) => {
      expect(groupCountAnswer(text)).toBeNull();
    }
  );
});

describe("talksAboutOwnBooking: o cliente fala do próprio horário", () => {
  test.each(["minha sessão de quinta já está marcada, né?", "já tenho horário quinta", "marquei com a Ana sexta", "Tenho uma consulta amanhã", "e aí, confirmou?"])(
    "sim: %j",
    (text) => {
      expect(talksAboutOwnBooking(text)).toBe(true);
    }
  );
  test.each(["Oi, tudo bem?", "Quanto custa o corte?", "Tem horário quinta?", "Queria marcar uma aula", "não tenho horário ainda", "eu tenho uma dúvida sobre o preço", "nunca marquei aí"])("não: %j", (text) => {
    expect(talksAboutOwnBooking(text)).toBe(false);
  });
});

describe("saysAloneNow (revisão do #267): a fala, por si só, diz que agora é só o cliente", () => {
  test("positivas", () => {
    for (const x of ["na verdade só eu, ela desistiu", "pensando bem, vai ser só pra mim", "ela só acompanha", "é só uma pessoa", "sou eu mesma"]) expect(saysAloneNow(x), x).toBe(true);
    // 2ª revisão do #267
    for (const x of ["vou sozinha", "vou sozinho mesmo", "vou sozinha, ela desistiu", "minha filha desistiu", "ela não vai mais", "meu filho não vem mais", "cancela a da minha filha, fica só a minha", "tira a minha filha, ela não pode", "agora é só a minha"]) {
      expect(saysAloneNow(x), x).toBe(true);
    }
  });
  test("quase-iguais negativas: grupo junto, 'não' solto, resposta de grupo", () => {
    for (const x of ["é só eu e minha filha mesmo", "só eu e a Ana", "não", "não, obrigada", "sim, eu e minha filha", "somos duas", "quero marcar segunda"]) expect(saysAloneNow(x), x).toBe(false);
    // 2ª revisão do #267: grupo na própria frase ou "não vou sozinha"
    for (const x of ["não vou sozinha, minha filha vai junto", "ela desistiu de ir de carro, vamos as duas", "eu não desisti, somos duas"]) expect(saysAloneNow(x), x).toBe(false);
  });
});

describe("groupAnsweredIn: resposta à pergunta de quantas pessoas, em qualquer ponto do trecho (simulação de 11/12)", () => {
  const ask = { de: "ia", texto: "Quantas pessoas vão cortar o cabelo?" };
  test("grupo vale mesmo com outras falas depois; a ÚLTIMA resposta decide", () => {
    expect(groupAnsweredIn([ask, { de: "cliente", texto: "sim, eu e minha filha" }, { de: "ia", texto: "Tenho 14h30. Pode ser?" }, { de: "cliente", texto: "sim" }])).toBe(true);
    expect(groupAnsweredIn([ask, { de: "cliente", texto: "eu e minha filha" }, { de: "ia", texto: "São quantas pessoas no mesmo horário? É só pra você?" }, { de: "cliente", texto: "não, só eu" }])).toBe(false);
    expect(groupAnsweredIn([ask, { de: "cliente", texto: "duas" }, { de: "ia", texto: "Quantas pessoas, mesmo?" }, { de: "cliente", texto: "pode registrar esse horário" }])).toBe(true);
  });
  test("sem pergunta da IA, nada conta (na primeira fala, 'eu e a Bia trabalhamos juntas' não é resposta)", () => {
    expect(groupAnsweredIn([{ de: "cliente", texto: "eu e a Bia trabalhamos juntas" }])).toBe(false);
    expect(groupAnsweredIn([{ de: "ia", texto: "Que dia fica melhor?" }, { de: "cliente", texto: "eu e minha filha" }])).toBe(false);
  });
});

/** Simulação de 29/12 com modelo real: pedidos de grupo que o detector não via (a busca com `people` era recusada e o turno acabava em texto padrão). */
describe("mentionsGroup: \"para mim e Caio\", \"somos 4 amigos\", \"levar minha irmã comigo\"", () => {
  test.each([
    "Oi, sábado de manhã cabe às 10:00 para mim e Caio",
    "tem horário pra mim e o Caio amanhã?",
    "Queria marcar para mim e Ana Paula, sábado",
    "Boa tarde, somos 4 amigos, dá pra atender todo mundo amanhã às 10h?",
    "somos três irmãs, tem vaga sábado?",
    "Oi! quero levar minha irmã comigo amanhã às 16h. eu já fui, ela não",
  ])("grupo: %s", (text) => expect(mentionsGroup(text)).toBe(true));
  test.each([
    "queria um horário para mim e Caio me indicou vocês",
    "tem vaga pra mim e Sexta seria melhor",
    "quero marcar um horário para mim e Obrigado pela atenção",
    "tem horário pra mim e Dezembro ainda dá?",
    "somos amigos há 4 anos, queria marcar uma sessão",
    "Fomos eu e minha irmã aí semana passada. Queria marcar uma sessão",
    "Minha mãe já foi aí. Queria um horário amanhã",
    "queria marcar só pra mim, somos 3 irmãs mas elas moram fora",
    "quero levar minha irmã comigo amanhã pra ela ver a clínica",
    "quero trazer minha mãe comigo da viagem",
  ])("não é grupo: %s", (text) => expect(mentionsGroup(text)).toBe(false));
});

describe("groupEvidence: certeza, dúvida e nada (frases inventadas)", () => {
  test.each([
    "Pode ser o primeiro. Tenho filhos, são 2 meninos, preciso sair cedo",
    "Pode ser 10h. São 2 pessoas atendendo?",
    "tem vaga pra mim e Perfeito",
    "tem vaga pra mim e Ótimo, aguardo",
    "Vou levar minha mãe comigo na quinta, ela me leva de carro",
    "Vou levar minha filha também, ela fica esperando",
  ])("não é grupo: %s", (text) => expect(mentionsGroup(text)).toBe(false));
  test.each(["Pode ser sábado, são 2 meninos", "Quero esse horário, meu marido vai comigo", "quero levar minha irmã comigo amanhã às 16h"])("dúvida: %s", (text) => expect(groupEvidence(text)).toBe("duvida"));
  test.each(["Quero às 10h, somos 2", "Pode ser o primeiro. São 2 meninos.", "É pra 3 amigas", "tem vaga pra mim e Otávio?", "Somos 5 pessoas", "quero marcar, eu e minha prima, juntas"])("certo: %s", (text) =>
    expect(groupEvidence(text)).toBe("certo")
  );
  test("nome do serviço de casal é um caso à parte", () => expect(groupEvidence("Quero a massagem de casal às 10h")).toBe("casal"));
});

test("withoutOfferHour: 'pra 2' só some quando bate com a hora ofertada e a mensagem não cita a hora de outro jeito", () => {
  expect(withoutOfferHour("pode marcar pra 2 então", [14])).not.toContain("2");
  expect(withoutOfferHour("pra duas", [14])).toBe("");
  for (const text of ["pode marcar pra 3", "às 14h pra 2", "pra 2 pessoas", "pra duas amigas", "pra dois", "pra 2h"]) expect(withoutOfferHour(text, [14])).toBe(text);
  expect(withoutOfferHour("pode marcar pra 2", [10])).toBe("pode marcar pra 2");
});

describe("partySignalOf: o que vale agora sobre quantas pessoas vão", () => {
  const talk = (...lines: string[]) => lines.map((x) => (x.startsWith("IA: ") ? { de: "ia", texto: x.slice(4) } : { de: "cliente", texto: x }));
  const DOUBT = "Quero esse, meu marido vai comigo";
  test.each<[ReturnType<typeof partySignalOf>, string[]]>([
    [2, ["pra nós duas", "IA: Vocês já vieram aqui antes?", "não"]],
    [2, ["pra nós duas", "IA: Mais alguém? E já vieram aqui?", "não"]],
    [false, ["pra nós duas", "IA: Mais alguém vai ser atendido com você?", "não"]],
    [false, ["pra nós duas", "IA: Já veio aqui antes?", "ela desistiu, vou sozinha"]],
    [false, ["pra nós duas", "IA: Quantas pessoas vão?", "uma só"]],
    [3, ["pra nós duas", "IA: Quantas pessoas vão?", "3"]],
    [true, ["Quero esse", "IA: É só para você?", "não"]],
    [false, ["Quero esse", "IA: É só para você?", "isso"]],
    ["duvida", [DOUBT]],
    ["duvida", [DOUBT, "IA: Já veio aqui antes?", "não"]],
    [undefined, [DOUBT, "IA: Mais alguém vai ser atendido com você?", "quero o das 10h"]],
    [false, [DOUBT, "IA: Mais alguém vai ser atendido com você?", "não, ele só me acompanha"]],
    [true, [DOUBT, "IA: Mais alguém vai ser atendido com você?", "sim"]],
    [true, [DOUBT, "IA: Mais alguém vai ser atendido com você?", "meu marido"]],
    [true, [DOUBT, "IA: É só você ou seu marido também vai ser atendido?", "não, minha irmã também vai"]],
    ["duvida", ["vou sozinha", "na verdade minha irmã vai também"]],
    [2, ["Pode ser o primeiro", "[áudio transcrito]: são 2 pessoas"]],
    [undefined, ["Vou levar minha filha no médico antes, pode ser às 10h"]],
  ])("%j ← %j", (expected, lines) => expect(partySignalOf(talk(...lines))).toBe(expected));
  test("`asked`: a pergunta com outras palavras encerra a dúvida, mas não apaga um grupo dito com certeza", () => {
    const q = "IA: E nesse caso, como fica?";
    expect(partySignalOf(talk(DOUBT, q, "tanto faz"))).toBe("duvida");
    expect(partySignalOf(talk(DOUBT, q, "tanto faz"), { asked: true })).toBeUndefined();
    expect(partySignalOf(talk("pra nós duas", q, "tanto faz"), { asked: true })).toBe(2);
  });
});

/** Segunda leva de simulações com nota: pedidos para duas pessoas que o detector não via (frases inventadas). */
describe("outras pessoas: juntos sem verbo, número de atendimentos e terceiros", () => {
  const sig = (texto: string) => partySignalOf([{ de: "cliente", texto }]);
  test.each<[string, ReturnType<typeof partySignalOf>]>([
    ["15h, eu e marido juntos", 2],
    ["Sexta 9h, eu e minha prima, juntas", 2],
    ["Posso ir com minha irmã? Seriam dois atendimentos", 2],
    ["Queria três horários pra ir com minha mãe e minha tia", 3],
    ["Preciso de duas avaliações, pra minha sogra e pro meu pai", 2],
    ["Quero marcar pra minha mãe e meu sobrinho", 2],
    ["Quero marcar pra mim, pra minha mãe e pra minha tia", 3],
  ])("grupo: %s", (text, size) => {
    expect(mentionsGroup(text)).toBe(true);
    expect(sig(text)).toBe(size);
  });
  test("número de atendimentos para UMA pessoa é dúvida (podem ser dois da mesma)", () => expect(groupEvidence("Quero duas consultas pra minha mãe")).toBe("duvida"));
  test.each([
    "Quero marcar às 15h, minha esposa me indicou",
    "já fui com minha esposa, quero marcar de novo",
    "Eu e minha prima juntas há anos nesse bairro",
    "Quero dois horários de opção pra escolher",
    "Queria um vale-presente pra minha mãe e pra minha tia",
    "Quero marcar pra minha filha, ela é nova aí",
    "Quero marcar pra minha mãe e minha irmã me indicou vocês",
    "Dois atendimentos foram ótimos, minha irmã me indicou, quero marcar",
  ])("não é grupo: %s", (text) => expect(mentionsGroup(text)).toBe(false));
});

/** Terceira leva (frases inventadas): resposta à oferta sem verbo de marcar, desistência do grupo e grupo que não existe. */
describe("resposta à oferta de UMA pessoa", () => {
  const OFFER = { de: "ia", texto: "Tenho segunda às 14h ou às 15h. Qual prefere?" };
  const at = (texto: string, before: Array<{ de: string; texto: string }> = []) => partySignalOf([...before, OFFER, { de: "cliente", texto }], { offerHours: [14, 15] });
  test.each([
    "15h, pra mim e pro meu sobrinho",
    "às 15h pra mim e pra minha cunhada",
    "pode ser às 15h, vamos eu e minha irmã",
    "15h então, eu e meu noivo",
    "a das 15h, eu e a Lívia",
    "eu e o Davi, 15h",
    "pra mim e pra Lívia, às 15h",
    "15h, só eu e minha cunhada",
    "15h, só pra mim e pra minha cunhada",
    "15h, minha sogra e eu",
    "pra mim e pra minha sogra às 15h? Ela já foi aí",
  ])("mais gente: %s", (text) => expect([2, true, "duvida"]).toContain(at(text)));
  test.each([
    "15h. Eu e a Lívia somos amigas",
    "15h, eu e minha irmã conversamos e escolhi essa",
    "15h pra mim, minha irmã me indicou",
    "15h, pra mim e só",
    "pode ser às 15h, meu noivo também quer saber o valor",
  ])("só ele: %s", (text) => expect([undefined, false]).toContain(at(text)));

  const TWO = [{ de: "cliente", texto: "Queria segunda pra nós duas" }];
  test.each(["minha tia também quer", "Pode ser 15h. Minha tia também vai", "minha tia quer ir também"])("grupo de 2 que cresce: %s", (text) => expect(at(text, TWO)).toBe(3));
  test("quem já estava na conta não soma de novo, e o número dito vence", () => {
    expect(at("minha tia também quer às 15h", [{ de: "cliente", texto: "Quero marcar pra mim e pra minha tia" }])).toBe(2);
    expect(at("minha tia também quer, somos 4", TWO)).toBe(4);
    expect(at("minha tia também quer saber o preço", TWO)).toBe(2);
    expect(at("minha tia também vai pagar", TWO)).toBe(2);
    expect(at("minha tia e meu primo também querem", TWO)).toBe(4);
  });
});

describe("desistiu do grupo", () => {
  const after = (question: string, texto: string, opts = {}) =>
    partySignalOf([{ de: "cliente", texto: "Queria segunda pra nós duas" }, { de: "ia", texto: question }, { de: "cliente", texto }], opts);
  const OFFER = "Tenho segunda às 14h ou às 15h.";
  const COUNT = "Quantas pessoas vão?";
  const OR = "É só você ou vai mais alguém?";
  test.each<[string, string]>([
    [OFFER, "marca só o meu então"],
    [OFFER, "reserva só a minha, por favor"],
    [OFFER, "reserva só a minha e tira a dela"],
    [OFFER, "vai ser um horário só"],
    [OFFER, "só um atendimento mesmo"],
    [COUNT, "pode marcar pra mim"],
    [COUNT, "pra mim mesmo"],
    [OR, "eu mesma"],
    [OR, "eu mesmo, pode ser às 15h"],
    [OR, "só eu"],
  ])("%s / %s", (question, text) => expect(after(question, text)).toBe(false));
  test.each<[string, string]>([
    [OFFER, "pode marcar pra mim"],
    [OFFER, "marca só o meu nome no cadastro"],
    [OFFER, "nós duas num horário só"],
    [OFFER, "vai ser um horário só pra nós duas"],
    [OFFER, "tem um horário só?"],
    ["Quantas pessoas vão? E qual horário prefere?", "15h, pode marcar pra mim"],
    [COUNT, "pode marcar pra mim e pra ela"],
    [OR, "eu mesma e minha irmã"],
  ])("segue grupo: %s / %s", (question, text) => expect([2, true]).toContain(after(question, text)));
  test("lista na resposta conta todos", () => expect(after(COUNT, "pra mim, minha sogra e minha tia")).toBe(3));
  test("'vai mais alguém?' → 'só meu marido': ele vai", () => expect(after("Vai mais alguém?", "só meu marido")).toBe(true));
  test.each<[string, string]>([
    ["É para você e sua cunhada, certo? No nome de quem fica a reserva?", "eu mesma"],
    ["Quem vai ser a responsável pelo pagamento?", "eu mesma"],
    ["Qual o nome completo para o cadastro?", "pode marcar pra mim, Lívia Prado"],
    ["E nesse caso, como fica?", "pode marcar pra mim"],
  ])("a IA perguntou outra coisa: %s / %s", (question, text) => {
    expect(after(question, text)).toBe(2);
    expect(after(question, text, { asked: true })).toBe(2);
  });
  test("a recusa mandou perguntar com outras palavras: o 'não' seco nega", () => expect(after("E nesse caso, como fica?", "não", { asked: true })).toBe(false));
});

describe("grupo que não existe", () => {
  test.each([
    "Quero marcar pra 2ª feira",
    "tem horário pra 3ª?",
    "Queria marcar pra 2a feira de manhã",
    "quero agendar pra 4ª-feira",
    "pode marcar pra 2º horário",
    "Quero marcar uma sessão. Meu marido também quer saber o preço",
    "Queria um horário, minha irmã também quer conhecer a clínica",
    "eu e meu marido conversamos e resolvi marcar",
    "Eu e minha mãe já falamos sobre isso, quero agendar uma consulta",
  ])("%s", (text) => {
    expect(mentionsGroup(text)).toBe(false);
    expect(partySignalOf([{ de: "cliente", texto: text }])).toBeUndefined();
  });
  test("'2ª feira' não responde quantas pessoas", () => expect(groupCountAnswer("2ª feira")).toBeNull());
  test.each([
    "Quero marcar pra 2 na 2ª feira",
    "eu e meu marido conversamos e queremos marcar",
    "eu e minha irmã resolvemos marcar juntas",
    "Queria marcar, eu e minha prima conversamos e ela também quer",
    "Quero marcar só eu e minha irmã",
    "Quero marcar um corte. Minha sobrinha também quer ver se dá pra cortar",
    "Minha sobrinha também quer ver se consegue fazer a unha junto, quero marcar",
    "Quero marcar uma sessão, minha sogra também precisa ver essa dor no joelho",
    "Quero marcar um horário, meu marido também quer saber se tem vaga pra ele",
  ])("continua grupo: %s", (text) => expect(mentionsGroup(text)).toBe(true));
});

describe("'nós dois' com verbo de atender", () => {
  test.each([
    ["vou com minha esposa, dá pra atender nós dois?", 2],
    ["tem como encaixar nós três na quinta?", 3],
    ["vocês atendem nós duas juntas?", 2],
    ["minha irmã vai comigo, conseguem atender as duas juntas?", 2],
    ["vou com meu cunhado, cabe os dois?", 2],
    ["Eu e minha noiva queremos ir", 2],
  ] as const)("%s", (texto, size) => expect(partySignalOf([{ de: "cliente", texto }])).toBe(size));
  test.each(["vocês atendem nos dois endereços?", "atendem os dois serviços?", "podem atender às duas?", "consegue me atender as duas?", "nós dois já conversamos por telefone"])("não é grupo: %s", (text) =>
    expect(mentionsGroup(text)).toBe(false)
  );
});

describe("periodOnlyAnswer: o cliente só disse o turno", () => {
  const OFFER = { de: "ia", texto: "Tenho segunda às 14h ou às 16h. Qual prefere?" };
  const said = (...texts: string[]) => periodOnlyAnswer([OFFER, ...texts.map((texto) => ({ de: "cliente", texto }))]);
  test.each([["Tarde", "tarde"], ["à tarde", "tarde"], ["Pode ser de tarde, por favor", "tarde"], ["prefiro pela manhã", "manha"], ["De noite é melhor", "noite"], ["Tarde 🙏", "tarde"]])("%s → %s", (text, period) => expect(said(text)).toBe(period));
  test.each(["De tarde\nJá fui cliente aí, sim", "À tarde. É minha primeira vez", "não, nunca fui. Tarde"])("com a resposta de outra pergunta junto: %s", (text) => expect(said(text)).toBe("tarde"));
  test.each(["De tarde\nJá fui às 15h da outra vez", "à tarde, já sou cliente, quero o primeiro", "Tarde. Qual é o valor?"])("o resto não é neutro: %s", (text) => expect(said(text)).toBeUndefined());
  test("em duas mensagens", () => expect(said("oi", "à tarde", "obrigada")).toBe("tarde"));
  test.each(["tarde, às 14h", "o primeiro da tarde", "qualquer um da tarde", "à tarde, o primeiro que tiver", "amanhã", "fim da tarde", "pode ser o das 14h", "segunda à tarde", "boa tarde", "sim"])("não é só o turno: %s", (text) => expect(said(text)).toBeUndefined());
  test("já perguntado: repetir o turno não recusa de novo", () =>
    expect(periodOnlyAnswer([OFFER, { de: "cliente", texto: "Tarde" }, OFFER, { de: "cliente", texto: "tarde mesmo" }])).toBeUndefined());
});

test.each([
  "Queria um horário terça. Consegue encaixar os dois, limpeza e peeling?",
  "unha e sobrancelha amanhã. Dá pra encaixar os dois?",
  "atendem os dois juntos?",
  "dá pra encaixar as duas juntas? esfoliação e reflexologia",
  "Vocês recebem os dois, dinheiro e boleto?",
  "atendem os três, convênio A, B e C?",
])("dois serviços, pagamentos ou convênios não são gente: %s", (text) => expect(mentionsGroup(text)).toBe(false));

describe("marcou para OUTRA pessoa: a resposta à pergunta de quantas encerra o grupo", () => {
  const after = (question: string, texto: string) =>
    partySignalOf([{ de: "cliente", texto: "Eu e minha esposa queremos marcar pro nosso filho" }, { de: "ia", texto: question }, { de: "cliente", texto }], { asked: true });
  const COUNT = "Quantas pessoas vão ser atendidas nesse horário?";
  test.each(["uma", "só ele", "só nosso filho", "é só pro nosso filho", "nosso filho", "pra ele", "1"])("quantas? %s", (text) => expect(after(COUNT, text)).toBe(false));
  test("'só pro nosso filho' vale também para 'mais alguém?'", () => expect(after("Mais alguém vai ser atendido?", "só pro nosso filho")).toBe(false));
  test.each(["eu e ele", "duas", "nós dois", "só ele e eu"])("continua grupo: %s", (text) => expect(after(COUNT, text)).toBe(2));
  test("'mais alguém vai com você?' → 'só ele': ele vai junto", () => expect(after("Mais alguém vai ser atendido com você?", "só ele")).not.toBe(false));
});

/** O cliente cita duas pessoas e marca para UMA: toda resposta que nomeia uma só encerra a pergunta; o que não responde não desfaz o grupo. */
describe("resposta que nomeia UMA pessoa", () => {
  const SAID = ["Eu e meu marido queremos marcar pro nosso filho amanhã", "Somos 2 sócios, quero marcar uma consulta pra mim", "Eu e minha mãe queremos ver um horário pra ela"];
  const after = (said: string, question: string, texto: string, asked = true) =>
    partySignalOf([{ de: "cliente", texto: said }, { de: "ia", texto: question }, { de: "cliente", texto }], { asked });
  const COUNT = "Quantas pessoas vão ser atendidas nesse horário?";
  const QUEM = "Quem vai ser atendido?";
  const SO_ELE = "É só para o seu filho ou para mais alguém?";
  const ANSWERS = [
    "só um", "só um mesmo", "é só um, o Davi", "1 só", "só o Davi", "o Davi, meu filho", "já disse, só o Davi", "a criança", "só a criança", "só o menino",
    "uma criança", "já falei, é pro meu filho", "uma só, meu filho", "só ele, a gente só acompanha", "só ele", "nosso filho", "é pra ela", "só o davi",
    "Davi", "quero só pro meu filho", "é o Davi mesmo, pode ser às 10h", "é pro Davi", "só pro davi", "é para o meu filho Davi", "meu filho de 8 anos", "uma criança, o Davi, de 7 anos", "uma pessoa só", "só meu filho, eu só levo",
  ];
  for (const question of [COUNT, QUEM, SO_ELE]) {
    test.each(ANSWERS)(`${question} %s`, (texto) => {
      for (const said of SAID) expect(after(said, question, texto), said).toBe(false);
      expect(after(SAID[0], question, texto, false)).toBe(false); // vale também sem a marca
    });
  }
  test("pergunta sem 'mais alguém': 'sim' é só ele, 'não' é mais gente", () => {
    expect(after(SAID[0], "É só para o seu filho?", "sim")).toBe(false);
    expect(after(SAID[0], "É só para o seu filho?", "não")).toBe(true);
  });
  test("a pergunta não é sobre quem vai ser atendido: com ou sem a marca, o grupo fica", () => {
    for (const texto of ["só ele", "só um", "só nosso filho"]) expect(after(SAID[0], "E nesse caso, como fica?", texto), texto).toBe(2);
  });
  const GROUPS = ["Eu e minha irmã queremos marcar segunda", "Somos 2, queremos marcar segunda", "Quero marcar pra mim e pro meu marido"];
  test.each<[string, string[]]>([
    ["Quem vai pagar o sinal?", ["só ela", "só ele", "só meu marido"]],
    ["Alguma de vocês tem alergia ou restrição?", ["só ela", "só minha irmã", "uma só"]],
    ["Alguma de vocês duas tem alergia?", ["só ela", "uma só"]],
    ["Quantas pessoas têm alergia?", ["só ela", "uma só", "uma"]],
    ["Só ela tem alergia?", ["sim", "só ela"]],
    ["Alguém está gestante?", ["só ela"]],
    ["Quem é o contato principal?", ["só ela", "a Lívia"]],
    ["Vocês querem na mesma sala?", ["uma só"]],
    ["Vocês duas querem na mesma sala?", ["uma só"]],
    ["Quem vai atender vocês pode ser a Lívia?", ["só ela"]],
    ["Quem vai ser atendida primeiro?", ["minha irmã", "só ela", "a Lívia"]],
    ["Quem vai ser atendida com a Lívia?", ["minha irmã", "só ela"]],
    ["Quem vai ser o paciente do cadastro?", ["o Davi", "só ele"]],
    ["Quem é o paciente novo?", ["o Davi", "só ele"]],
    ["Pra quem é o recibo?", ["só ela", "meu marido"]],
    ["Quantas pessoas vão? Quem vai pagar o sinal?", ["só ela", "só meu marido"]],
  ])("grupo de verdade, pergunta de outro assunto: %s", (question, answers) => {
    for (const said of GROUPS) for (const texto of answers) for (const asked of [true, false]) expect(after(said, question, texto, asked), `${said} / ${texto} / ${asked}`).toBe(2);
  });
  test.each(["Pra quem é o horário?", "Quem vai ser atendida nesse horário?", "É só para ela?", "Só ele vai ser atendido?", "Quem vai ser o paciente?"])("continua valendo: %s", (question) => {
    for (const texto of ["só ele", "nosso filho", "só o Davi"]) expect(after(SAID[0], question, texto), texto).toBe(false);
  });

  const REAL = "Eu e meu marido queremos ir";
  test.each([
    "nós dois", "eu e ele", "somos 2", "duas", "eu e a criança", "o Davi e a mãe dele", "o Davi, a Lívia", "a Lívia, meu filho", "meu filho, minha filha", "um adulto e uma criança", "um adulto, uma criança",
    "as crianças", "os meninos", "um casal", "a família toda", "só eu e a criança", "só o Davi e a Lívia", "o Davi. A Lívia também", "só nós", "pro Davi e pra Lívia", "meu filho Davi e o pai", "o Davi e eu", "ele mais eu", "ele com a mãe", "ele e a irmã", "eu, meu filho", "ele também", "meu filho também vai", "a gente", "todo mundo",
    "ok", "oi, boa tarde", "às 10h", "pode ser às 10h", "10h", "à uma", "uma hora", "só o primeiro", "só o das 10h", "só a massagem", "Pode", "Amanhã", "Beleza", "qualquer um", "não sei", "obrigada",
  ])("não vira uma pessoa: %s", (texto) => {
    for (const question of [COUNT, QUEM]) expect(after(REAL, question, texto), question).not.toBe(false);
  });
  test.each<[string, string]>([
    ["Pode ser às 10h?", "não"],
    ["Prefere às 13h ou às 14h?", "uma"],
    ["Prefere às 13h ou às 14h?", "só um"],
    ["Prefere com a Lívia ou com o Davi?", "só o Davi"],
    ["Prefere com a Lívia ou com o Davi?", "só ela"],
    ["Vocês dois vão juntos? No nome de quem fica?", "Davi Prado"],
    ["Quem vai ser a responsável pelo pagamento?", "meu marido"],
    ["Mais alguém vai com você?", "só ele"],
    ["Mais alguém vai com você?", "só um"],
  ])("pergunta de outra coisa: %s / %s", (question, texto) => expect(after(REAL, question, texto, false)).not.toBe(false));
  test.each(["só um", "só ela", "só o Davi", "uma"])("com a marca, escolha de hora ou profissional não desfaz o grupo: %s", (texto) => {
    for (const question of ["Prefere às 13h ou às 14h?", "Prefere com a Lívia ou com o Davi?", "Qual horário fica melhor?"]) expect(after(REAL, question, texto), question).toBe(2);
  });
});
