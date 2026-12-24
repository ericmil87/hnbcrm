// O texto que substitui a resposta barrada sai no idioma da conversa.
import { describe, expect, test } from "vitest";
import { CATALOG_SAFE_REPLY, findMoney } from "./catalogAi";
import { orderTextIn, priceTextIn, replyLanguage, safeReply, withoutRepeatedTitle } from "./catalogSafeReply";

const ES = "¿Cuánto cuestan las expensas de este departamento, por favor?";
const EN = "How much is the monthly fee for this apartment, please?";
const PT = "Quanto é o condomínio desse apartamento, por favor?";
const say = (language: string | undefined, customerText: string, conversationLang?: string | null, before: string[] = []) =>
  safeReply({ language, conversationLang, customerText, history: [...before, customerText].map((texto) => ({ de: "cliente", texto })) });

test.each([
  ["agente em espanhol", say("es", PT), /^Voy a confirmar/],
  ["agente em inglês regional", say("en-US", PT), /^Let me confirm/],
  ["agente em português, cliente em espanhol", say("pt-BR", ES), CATALOG_SAFE_REPLY],
  ["automático, cliente em espanhol", say("auto", ES), /^Voy a confirmar/],
  ["automático, cliente em inglês", say("auto", EN), /^Let me confirm/],
  ["automático, cliente em português", say("auto", PT, "es"), CATALOG_SAFE_REPLY],
  ["automático, fala curta: idioma da conversa", say("auto", "ok?", "es"), /^Voy a confirmar/],
  ["automático, fala curta: falas anteriores", say("auto", "ok?", null, [ES]), /^Voy a confirmar/],
  ["automático, sem pista", say("auto", "ok?"), CATALOG_SAFE_REPLY],
  ["outro idioma", say("fr", PT), CATALOG_SAFE_REPLY],
  ["sem idioma", say(undefined, PT), CATALOG_SAFE_REPLY],
])("%s", (_label, text, expected) => (expected instanceof RegExp ? expect(text).toMatch(expected) : expect(text).toBe(expected)));

describe("idioma automático, sem idioma guardado", () => {
  const language = (customerText: string, ownText: string, extra: { language?: string; conversationLang?: string; before?: string } = {}) =>
    replyLanguage({ language: extra.language ?? "auto", conversationLang: extra.conversationLang, customerText, ownText, history: [extra.before ?? "", customerText].map((texto) => ({ de: "cliente", texto })) });
  const ES_REPLY = "¡Hola! Sí, tenemos la manta Trigo:\n\n{{p1.item}}\n\n{{pedido}}\n\n¿La quiere para entrega o para retirar en la tienda?";
  const EN_REPLY = "Hi! Great choices — here's what we have:\n\n{{p1.item}}\n\nYour order so far:\n\n{{pedido}}\n\nWould you like delivery or pickup?";

  test.each([
    ["Quiero la manta Trigo", ES_REPLY, "es"],
    ["I'd like the Aurora lamp and a 300 ml mug", EN_REPLY, "en"],
    ["La taza de 500 ml cuesta 54,90, ¿verdad? Quiero 3.", "Anoté tus 3 unidades:\n\n{{pedido}}\n\n¿Prefieres entrega o retiro en la tienda?", "es"],
    ["ok", "Got it! {{pedido}}", "en"],
    ["oi", "Anotei! {{pedido}}\n\nVocê prefere entrega ou retirada?", "pt"],
    // Uma palavra só, ou línguas misturadas: não decide.
    ["ok", "Delivery ok? {{pedido}}", "pt"],
    ["ok", "Temos o kit The Body and You para você: {{p1.item}}", "pt"],
    ["ok", "{{p1.item}}", "pt"],
  ])("%s → %#", (customer, own, expected) => expect(language(customer, own)).toBe(expected));

  test("a fala do cliente vem antes; o texto da própria resposta vence o idioma guardado (que nasce pt); idioma fixo no agente vence tudo", () => {
    expect(language(PT, EN_REPLY)).toBe("pt");
    expect(language("ok", EN_REPLY, { conversationLang: "pt" })).toBe("en");
    expect(language("Quiero la manta Trigo", ES_REPLY, { conversationLang: "pt-BR" })).toBe("es");
    expect(language("ok", "{{p1.item}}", { conversationLang: "es" })).toBe("es");
    expect(language("ok", EN_REPLY, { before: ES })).toBe("en");
    expect(language("ok", EN_REPLY, { language: "pt-BR" })).toBe("pt");
    expect(language("ok", ES_REPLY, { language: "en" })).toBe("en");
  });
});

test("nenhum texto de reserva traz valor", () => {
  for (const language of ["pt", "es", "en"]) expect(findMoney(say(language, PT))).toEqual([]);
});

test("resumo do pedido: só os rótulos mudam de idioma, nunca o nome do item", () => {
  const text = [
    "Seu pedido:", "2x Kit Frete: a combinar cada (R$ 10,00 cada): R$ 20,00 (sob encomenda)", "1x Montagem: a partir de R$ 50,00", "3x Corte: a partir de R$ 5,00 cada", "1x Projeto: valor sob consulta",
    "Total com preço fixo: R$ 20,00", "Valor dos itens sem preço fixo: a equipe confirma com você", "Frete: a combinar", "Não entrou (indisponível): Vela",
  ].join("\n");
  expect(orderTextIn("pt", text)).toBe(text);
  expect(orderTextIn("en", text).split("\n")).toEqual([
    "Your order:", "2x Kit Frete: a combinar cada (R$ 10,00 each): R$ 20,00 (made to order)", "1x Montagem: from R$ 50,00", "3x Corte: from R$ 5,00 each", "1x Projeto: price on request",
    "Fixed-price total: R$ 20,00", "Items without a fixed price: the team will confirm the amount with you", "Shipping: to be arranged", "Not included (unavailable): Vela",
  ]);
  expect(orderTextIn("es", text)).not.toMatch(/Seu pedido|sob consulta|Não entrou|a partir de|preço/);
});

test("título repetido sai só depois de frase que já apresenta o pedido", () => {
  expect(withoutRepeatedTitle("Anotei 3 no seu pedido:\n\nSeu pedido:\n3x Caneca")).toBe("Anotei 3 no seu pedido:\n\n3x Caneca");
  expect(withoutRepeatedTitle("Anoté tu pedido:\n\nTu pedido:\n3x Caneca")).toBe("Anoté tu pedido:\n\n3x Caneca");
  for (const kept of ["Anotei.\n\nSeu pedido:\n3x Caneca", "Seu pedido:\n3x Caneca"]) expect(withoutRepeatedTitle(kept)).toBe(kept);
});

test("preço do item: só o que cerca o valor muda de idioma", () => {
  const text = "Kit por R$ 89,90 (de R$ 99,00) (reservado)\nCaneca: A partir de R$ 39,90\nProjeto: Valor sob consulta (sob encomenda)\nPago por fora";
  expect(priceTextIn("en", text)).toBe("Kit for R$ 89,90 (was R$ 99,00) (reserved)\nCaneca: From R$ 39,90\nProjeto: Price on request (made to order)\nPago por fora");
  expect(priceTextIn("es", text)).toBe("Kit por R$ 89,90 (antes R$ 99,00) (reservado)\nCaneca: Desde R$ 39,90\nProjeto: Precio a consultar (por encargo)\nPago por fora");
  expect(priceTextIn("pt", text)).toBe(text);
});

test("depois do repasse a IA fica retida: nenhum texto que o acompanha pergunta", () => {
  for (const language of ["pt", "es", "en"]) {
    for (const which of ["value", "orderDoubtSent", "orderSent", "withTeam"] as const) expect(safeReply({ language, customerText: "", history: [] }, which)).not.toContain("?");
  }
});
