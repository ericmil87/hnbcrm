import { describe, expect, test } from "vitest";
import { customerTextForGroup, mentionsGroup } from "./schedIntent";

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

  test("depois de a IA perguntar quantas pessoas são, só a resposta do cliente conta ('só eu' resolve)", () => {
    const h = [
      { de: "cliente", texto: "Queria uma aula amanhã à noite eu e a Ana, juntas" },
      { de: "ia", texto: "Vão ser quantas pessoas, só você e a Ana?" },
      { de: "cliente", texto: "na verdade só eu" },
    ];
    expect(mentionsGroup(customerTextForGroup(h))).toBe(false);
    expect(mentionsGroup(customerTextForGroup(h.slice(0, 1)))).toBe(true);
  });
});
