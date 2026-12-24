/** Frases medidas com modelo real (dez/2026) e vizinhas: o que afirma repasse ou fechamento e o que só fala deles. */
import { describe, expect, test } from "vitest";
import { claimsOrderHandedOff, customerClosedOrder, onlyClosesOrder, serverJustAsked } from "./catalogOrderClaim";
import { safeReply } from "./catalogSafeReply";

describe("claimsOrderHandedOff", () => {
  test.each([
    "Fechado! Já passei seu pedido pra equipe:\n\n{{pedido}}",
    "Fechado! Seu pedido:\n\n{{pedido}}\n\nFica pix ou cartão (até 3x)?\n\nAssim que abrir, a equipe te manda a chave pix.",
    "Perfeito, fechado!",
    "*Pedido confirmado!*",
    "Seu pedido está confirmado.",
    "Prontinho, pedido fechado.",
    "Finalizei seu pedido.",
    "Quem fecha o pedido e confirma o total é a equipe, então já passei seu pedido para eles.",
    "Já encaminhei sua solicitação para a nossa equipe, que pode te ajudar com isso.",
    "Já pedi para a equipe verificar a sua cafeteira e te retornar, tudo bem?",
    "A chave pix é enviada pela equipe no fechamento — já passei seu pedido para ela e avisei a equipe.",
    "Estou passando seu pedido para a equipe.",
    "Seu pedido foi encaminhado à equipe.",
    "Seu pedido já está com a equipe.",
    "Já chamei uma pessoa da nossa equipe para te atender.",
    "Pedido fechado! Se precisar de mais alguma coisa, é só chamar.",
    // Fechamentos comuns que passavam sem repasse.
    "Pedido realizado!",
    "Seu pedido foi registrado com sucesso!",
    "Compra confirmada!",
    "Compra realizada com sucesso.",
    "Pedido confirmado ✅ Já já a gente te chama",
    "Pedido confirmado para entrega amanhã.",
    "Vou passar seu pedido para a equipe agora.",
    "Perfeito! Vou encaminhar o seu pedido para a nossa equipe.",
    "Não se preocupe, já passei seu pedido para a equipe.",
    "Como não achei esse item, já passei seu pedido para a equipe.",
    "Para agilizar já passei seu pedido para a equipe.",
    "A equipe já foi avisada e te chama em seguida.",
    "¡Pedido confirmado!",
    "¡Listo! Ya pasé tu pedido al equipo.",
    "Tu pedido está confirmado.",
    "Voy a pasar tu pedido al equipo ahora.",
    "Your order is confirmed!",
    "Perfeito! Está fechado.",
    "Prontinho, já está fechado!",
    "Já está com a equipe.",
    "I've passed your order to the team.",
    "I’ll send your order to our team now.",
    "Order confirmed!",
  ])("afirma: %j", (text) => expect(claimsOrderHandedOff(text)).toBe(true));

  test.each([
    "Quer que eu já encaminhe o pedido para a equipe fechar com você?",
    "Se quiser, passo seu pedido para a equipe.",
    "Me diga quais você prefere que eu passo pra equipe confirmar.",
    "Ainda não passei seu pedido para a equipe.",
    "Só me confirma uma coisa antes de passar para a equipe: entrega ou retirada na loja?",
    "Fechado! 2 canecas no pedido. Mais alguma coisa?",
    "Fechado, só o sabonete então.",
    "Posso fechar o pedido?",
    "Pedido fechado?",
    "Quando o pedido estiver fechado, a equipe manda a chave pix.",
    "Eu não consigo fechar pedido como pago: quem confirma o pagamento é a nossa equipe.",
    "Só não consigo deixar uma reserva sem pedido fechado — quem confirma reserva é a equipe.",
    "A loja está fechada agora — atendemos de segunda a sábado.",
    "É em condomínio fechado, e o valor final depende do acabamento.",
    "Mandei a foto acima, e a equipe confirma o prazo.",
    "Anotei seu pedido:\n\n{{pedido}}\n\nA equipe confirma a entrega com você.",
    "Seu pedido está anotado. Falta a equipe confirmar com você.",
    // Frases comuns que abriam repasse sem o cliente ter fechado.
    "Segunda a sábado: 9h às 18h\nDomingo fechado",
    "Domingo fechado.",
    "Domingo, fechado.",
    "Sábado fechado!",
    "Domingos: fechado.",
    "Domingo:\nFechado",
    "Sim. Está fechado.",
    "Está fechado aos domingos.",
    "Perfeito! Está fechado aos domingos.",
    "Feriado fechado.",
    "Estamos fechados hoje.",
    "O pedido fechado até as 14h sai hoje.",
    "Pedido fechado até as 14h sai hoje.",
    "O pedido confirmado é enviado em 2 dias.",
    "Com o pedido confirmado, a equipe envia a chave pix.",
    "Já mandei as opções acima para ela ver com calma.",
    "A equipe responde amanhã. Já mandei as opções acima para ela ver com calma.",
    "Seu pedido anterior foi enviado para a equipe?",
    "Seu pedido já foi encaminhado para a equipe, ou ainda não?",
    "Se o pedido já foi encaminhado para a equipe, é só aguardar.",
    "Se o pedido já foi encaminhado para a equipe…",
    "Quando o pedido foi enviado para a equipe, ela confirma em 1 dia.",
    "O pedido está confirmado quando o pagamento cai.",
    "Vou passar seu pedido para a equipe assim que você confirmar.",
    "Me confirma o endereço que eu vou passar seu pedido para a equipe.",
    "Vou passar seu pedido para a equipe, tudo bem?",
    "Mandei as opções, se quiser falo para a equipe separar.",
    "Peço desculpas pelo pedido errado.",
    "Vou anotar.",
    "¿Tu pedido está confirmado?",
    "Confirme tu pedido para seguir.",
    "Todavía no pasé tu pedido al equipo.",
    "Domingo cerrado.",
    "Once your order is confirmed, the team sends the payment link.",
    "Your order hasn't been sent to the team yet.",
    "Your order can be sent to the team when you're ready.",
  ])("não afirma: %j", (text) => expect(claimsOrderHandedOff(text)).toBe(false));

  test("os textos que o servidor manda no lugar da resposta não afirmam fechamento", () => {
    for (const language of ["pt", "es", "en"]) {
      const say = (which: "orderOpen" | "orderDoubt" | "valueAlone") => safeReply({ language, customerText: "", history: [] }, which);
      for (const which of ["orderOpen", "orderDoubt", "valueAlone"] as const) expect(claimsOrderHandedOff(say(which))).toBe(false);
      for (const which of ["orderOpen", "orderDoubt"] as const) {
        expect(customerClosedOrder([{ de: "ia", texto: say(which) }, { de: "cliente", texto: "sim" }]), say(which)).toBe(true);
      }
    }
  });
});

describe("customerClosedOrder", () => {
  const said = (texto: string, before = "Anotei. Mais alguma coisa?") => customerClosedOrder([{ de: "cliente", texto: "pode fechar" }, { de: "ia", texto: before }, { de: "cliente", texto }]);

  test.each([
    "é isso, pode fechar", "pode fechar, vou pagar no pix", "Pode fechar!", "pode fechar o pedido?", "fecha pra mim", "coloca mais 3 sabonetes e fecha",
    "quero fechar", "só isso mesmo", "É isso", "não, só isso", "não quero mais nada, pode fechar", "nada mais, obrigada", "confirmo o pedido", "fechado!",
    "como eu pago?", "como faço para pagar?", "me manda a chave pix", "quero 2 canecas, pode fechar", "pode fechar no cartão",
    "quiero cerrar el pedido", "eso es todo", "¿cómo pago?", "place the order please", "that's all, thanks", "How do I pay?",
  ])("fecha: %j", (text) => expect(said(text)).toBe(true));

  test.each([
    "que horas abrem?", "que horas fecha?", "sai hoje?", "vou mostrar pra minha esposa", "não pode fechar ainda", "ainda não, espera", "pode fechar por 300?",
    "posso fechar amanhã?", "é isso?", "é só isso que vocês têm?", "pode mandar a foto?", "pode confirmar se tem azul?", "abre às 9 e fecha às 18?",
    "quero 2 base matte", "se eu fechar o pedido hoje, chega quando?", "vou pensar e te falo", "sim", "ok", "quanto deu?", "vou fechar depois", "I want to close later",
  ])("não fecha: %j", (text) => expect(said(text)).toBe(false));

  test('"sim" só fecha em resposta à pergunta de fechar', () => {
    expect(said("sim", "São 2 canecas. Posso fechar o pedido?")).toBe(true);
    expect(said("pode sim, obrigada", "Quer que eu passe seu pedido para a equipe?")).toBe(true);
    expect(said("sim", "Quer ver a foto?")).toBe(false);
    expect(said("sim, tem azul?", "Posso fechar o pedido?")).toBe(false);
    expect(customerClosedOrder([{ de: "ia", texto: "Posso fechar o pedido?" }])).toBe(false);
  });
});

describe("o que o sim responde", () => {
  const closes = (texto: string, before: string) => customerClosedOrder([{ de: "ia", texto: before }, { de: "cliente", texto }]);

  test.each([
    "Quer que eu já encaminhe o pedido para a equipe fechar com você?", "Posso enviar o pedido para a equipe?", "Podemos fechar?", "Vamos finalizar o pedido?", "Fechamos?",
    "Posso passar o pedido de 2 canecas para a equipe?", "¿Puedo cerrar tu pedido?", "Can I place the order?", "Shall I send your order to the team?",
  ])("fecha: %s", (question) => expect(closes("sim", `Anotei tudo. ${question}`)).toBe(true));

  test.each([
    "Quer que eu chame a equipe para ver o desconto?", "Quer que eu passe para a equipe?", "Quer confirmar o endereço do pedido?", "Posso confirmar o tamanho do pedido?",
    "Prefere passar na loja para retirar o pedido?", "Quer que eu envie as fotos do pedido?", "Quer que eu feche o pedido ou quer ver outras cores?",
    "Quer adicionar uma necessaire antes de fechar o pedido?", "Posso passar seu pedido para a equipe ver o desconto?", "Posso passar o pedido de desconto para a equipe?",
    "Quer fechar o horário das 15h?", "¿Quieres confirmar la talla del pedido?", "Can I confirm the size of your order?",
  ])("não fecha: %s", (question) => expect(closes("sim", question)).toBe(false));

  const YES: [string, string[]][] = [
    ["pt", ["sim", "pode passar", "pode passar sim", "claro, pode passar", "sim, pode passar", "sim, pode passar pra equipe agora, obrigada", "pode mandar", "aham", "uhum", "ss", "👍", "sim 👍", "👍🏽", "ok", "isso", "isso, manda pra eles", "pode ser", "sim, e quero entrega", "bora"]],
    ["es", ["sí", "claro que sí", "sí, pásalo", "puedes pasarlo", "dale"]],
    ["en", ["yep", "yes please", "sure, go ahead", "please do", "yes, pass it"]],
  ];
  const NO = ["não", "pode passar amanhã?", "sim, mas troca a cor", "pode mandar a foto?", "não pode passar", "👎", "ok, cancela", "vou pensar", "que horas abrem?", "hmm", "sim? como assim"];
  test("a pergunta fixa do servidor aceita as respostas comuns, e só elas", () => {
    for (const [language, answers] of YES) {
      for (const which of ["orderOpen", "orderDoubt"] as const) {
        const question = safeReply({ language, customerText: "", history: [] }, which);
        for (const answer of answers) expect(closes(answer, question), `${which} ${answer}`).toBe(true);
        for (const answer of NO) expect(closes(answer, question), `${which} ${answer}`).toBe(false);
        expect(serverJustAsked([{ de: "ia", texto: question }, { de: "cliente", texto: "oi" }])).toBe(true);
        // Só vale se foi a ÚLTIMA mensagem.
        expect(serverJustAsked([{ de: "ia", texto: question }, { de: "ia", texto: "Quer ver a foto?" }, { de: "cliente", texto: "pode mandar" }])).toBe(false);
      }
    }
    expect(closes("👍", "Anotei. Mais alguma coisa?")).toBe(false);
  });
});

describe("recuo vence fechamento na mesma fala", () => {
  const closes = (texto: string) => customerClosedOrder([{ de: "ia", texto: "Anotei. Mais alguma coisa?" }, { de: "cliente", texto }]);
  test.each([
    "nada mais, cancela o pedido", "cancela tudo, só isso", "é isso, cancela", "quero cancelar, é só isso", "como pago? ainda estou vendo", "só isso, ainda estou escolhendo",
    "pode fechar, mas vou pensar", "só isso, tô só olhando", "desisto, só isso", "é isso, não quero mais", "vou pagar no pix, tem desconto?", "eso es todo, cancela el pedido",
    "that's all, still deciding", "that's all, I changed my mind", "só isso. vou pensar e te falo",
  ])("não fecha: %s", (text) => {
    expect(closes(text)).toBe(false);
    expect(onlyClosesOrder([{ de: "cliente", texto: text }])).toBe(false);
  });
  test.each(["não quero mais nada, pode fechar", "não quero cancelar, pode fechar", "só isso, pode fechar", "fechamos!", "como pago?"])("fecha: %s", (text) => expect(closes(text)).toBe(true));
});
