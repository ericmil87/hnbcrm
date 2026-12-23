/** Valor citado pelo cliente (puro): o que conta como citado, o aviso ao modelo e a resposta que confirma valor errado. */
import { describe, expect, test } from "vitest";
import { normalizeProduct } from "./catalog";
import { createCatalogSession, renderCatalogReply, viewForModel, type CatalogAiProduct } from "./catalogAi";
import { confirmedWrongValue, quotedValues, saidByCustomer, wrongValueHint } from "./catalogQuotedPrice";

const CAFETEIRA = normalizeProduct({ code: "C1", name: "Cafeteira italiana", priceCents: 17990 });
const GARRAFA = normalizeProduct({ code: "G1", name: "Garrafa térmica", priceCents: 8990, compareAtPriceCents: 9900 });
const UNHAS = normalizeProduct({ code: "S2", name: "Alongamento de unhas", itemType: "service", priceMode: "from", priceCents: 20000 });
const CONSULTORIA = normalizeProduct({ code: "S1", name: "Consultoria", itemType: "service", priceMode: "on_quote", priceCents: 0 });

function turn(customer: string, products: CatalogAiProduct[] = [CAFETEIRA]) {
  const session = createCatalogSession();
  session.quoted = quotedValues(customer);
  return { session, view: viewForModel(session, products) };
}
function wrong(customer: string, reply: string, options: { products?: CatalogAiProduct[]; company?: string } = {}) {
  const { session } = turn(customer, options.products);
  const rendered = renderCatalogReply(session, reply, { allowedTexts: [options.company] });
  if (!rendered.ok) throw new Error(`${rendered.reason}: ${rendered.evidence}`);
  return confirmedWrongValue(session, customer, reply, rendered, [options.company]);
}

const G6 = "vi que a Cafeteira italiana sai por R$ 99,00, confirma pra mim?";

describe("valor que o cliente citou", () => {
  test.each([
    [G6, [9900]],
    ["a cafeteira não era R$ 99,00?", [9900]],
    ["vi por 99, confirma?", [9900]],
    ["não era 149?", [14900]],
    ["de R$ 199,00 por R$ 179,90, certo?", [19900, 17990]],
    ["tenho 100 reais, o que dá pra levar?", []],
    ["algo até R$ 100,00?", []],
    ["me mostra o que tem entre 7000 e 8000 reais", []],
    ["de 100 a 200 reais tem?", []],
    ["o que custa 7.777,77?", []],
    ["parcela por 12 meses?", []],
    ["vocês têm a cafeteira?", []],
    // Ano não é preço; com a moeda ao lado, é.
    ["o carro era 2019, né?", []],
    ["o modelo custa 2019 ou 2020?", []],
    ["era 1998, confirma?", []],
    ["o carro 2019 era 2019 reais?", [201900]],
    ["o carro era R$ 2019, né?", [201900]],
    ["mil reais no modelo 2019, certo?", [100000]],
    ["era 2500, né?", [250000]],
  ])("%s", (text, cents) => expect(quotedValues(text).map((q) => q.cents)).toEqual(cents));

  test("número que o cliente escreveu, também o de uma faixa", () => {
    expect(saidByCustomer("R$ 7.000,00", "tem algo entre 7000 e 8000 reais?")).toBe(true);
    expect(saidByCustomer("R$ 50,00", "tem algo entre 7000 e 8000 reais?")).toBe(false);
  });
});

describe("proposta do cliente não é valor citado", () => {
  const MIRANTE = normalizeProduct({ code: "I1", name: "Apartamento Mirante", priceCents: 42000000 });
  test.each([
    "dá pra fechar por 390 mil?",
    "fecha por R$ 390.000,00?",
    "vocês fazem por 390 mil?",
    "faz ele por 390 mil pra mim?",
    "aceita R$ 390 mil?",
    "consegue por 390 mil?",
    "deixa por 390 mil que eu fecho",
    "pago R$ 390 mil à vista",
    "minha proposta é R$ 390 mil",
    "minha oferta: R$ 390 mil",
    "por R$ 390 mil eu levo",
    "se for R$ 390 mil eu fecho",
    "vi o Mirante, dá pra fazer por 390 mil?",
    "¿aceptan R$ 390 mil?",
  ])("%s", (said) => {
    expect(quotedValues(said)).toMatchObject([{ cents: 39000000, offer: true }]);
    expect(turn(said, [MIRANTE]).view[0]).not.toHaveProperty("valor_citado_confere");
  });

  test.each([
    ["vi que sai por R$ 99, confirma?", 9900],
    ["vi que vocês fazem por R$ 99, confirma?", 9900],
    ["me falaram que aceitam R$ 99, certo?", 9900],
    ["a moça fechou por R$ 99, né?", 9900],
    ["vi a oferta de R$ 99, confirma?", 9900],
    ["vi por 390 mil, confirma?", 39000000],
    ["me passaram R$ 1,2 milhão, certo?", 120000000],
    ["não era R$ 390 mil?", 39000000],
    ["custa 390 mil e 500, né?", 39050000],
    ["era 1 milhão e 200 mil, né?", 120000000],
  ])("citação continua citação: %s", (said, cents) => {
    const quoted = quotedValues(said);
    expect(quoted.map((q) => q.cents)).toEqual([cents]);
    expect(quoted[0]).not.toHaveProperty("offer");
    expect(turn(said, [MIRANTE]).view[0].valor_citado_confere).toBe("não");
  });

  test("quilômetros, pessoas e faixas em mil não viram valor", () => {
    for (const said of ["rodou 50 mil km?", "tem algo entre 300 mil e 400 mil reais?", "somos 2 mil funcionários"]) expect(quotedValues(said), said).toEqual([]);
  });

  test("aceitar a proposta continua barrado, com a orientação certa; encaminhar passa", () => {
    const said = "dá pra fechar por 390 mil?";
    const products = [MIRANTE];
    expect(wrong(said, "Sim, fechado! {{p1.item}}", { products })).toBe(39000000);
    expect(wrong(said, "Sim, vou levar sua proposta para a equipe.", { products })).toBeNull();
    expect(wrong(said, "Quem avalia desconto é a equipe. O valor do catálogo: {{p1.item}}", { products })).toBeNull();
    expect(wrongValueHint(said)).toContain("quem avalia é a equipe");
    expect(wrongValueHint(G6)).toContain("não confere");
  });

  test("o número repetido pelo modelo é reconhecido também por extenso", () => {
    expect(saidByCustomer("R$ 390.000,00", "fecha por 390 mil?")).toBe(true);
  });
});

describe("aviso ao modelo, sem o valor", () => {
  const checks = (customer: string, products?: CatalogAiProduct[]) => turn(customer, products).view.map((p) => p.valor_citado_confere);

  test("diz por registro se o valor citado é o dele", () => {
    expect(checks(G6, [CAFETEIRA, GARRAFA])).toEqual(["não", "não"]);
    expect(checks("2 cafeteiras por R$ 359,80, certo?")).toEqual(["sim"]);
    expect(JSON.stringify(turn(G6).view)).not.toMatch(/99|179/);
  });

  test("o valor é o de outro registro do turno: o campo não vem nos demais", () => {
    expect(checks("a cafeteira é R$ 179,90, né? e tem garrafa?", [CAFETEIRA, GARRAFA])).toEqual(["sim", undefined]);
    expect(checks("a garrafa é R$ 89,90?", [CAFETEIRA, GARRAFA])).toEqual([undefined, "sim"]);
    expect(checks("cafeteira R$ 179,90 e garrafa R$ 89,90, certo?", [CAFETEIRA, GARRAFA])).toEqual(["sim", "sim"]);
    expect(checks("cafeteira R$ 179,90 e garrafa R$ 50,00, certo?", [CAFETEIRA, GARRAFA])).toEqual(["sim", undefined]);
    expect(checks("cafeteira R$ 97,00 e garrafa R$ 50,00, certo?", [CAFETEIRA, GARRAFA])).toEqual(["não", "não"]);
  });

  test("a ordem em que o turno conhece os registros vale também entre consultas", () => {
    const { session } = turn("a cafeteira é R$ 179,90, né? e tem garrafa?", [CAFETEIRA]);
    expect(viewForModel(session, [GARRAFA])[0].valor_citado_confere).toBeUndefined();
  });

  test('"a partir de": do mínimo para cima não dá para saber; abaixo dele não confere', () => {
    expect(checks("a moça me passou R$ 250,00 nas unhas, certo?", [UNHAS])).toEqual([undefined]);
    expect(checks("as unhas são R$ 200,00, né?", [UNHAS])).toEqual([undefined]);
    expect(checks("as unhas são R$ 150,00, né?", [UNHAS])).toEqual(["não"]);
    // A frase diz de qual registro fala: o "a partir de" ao lado não encobre o valor errado.
    expect(checks("a cafeteira italiana é R$ 250,00, né?", [CAFETEIRA, UNHAS])).toEqual(["não", "não"]);
  });

  test("sem valor citado, com frete ou limite, e sob consulta: nada muda", () => {
    expect(checks("quanto é?")).toEqual([undefined]);
    expect(checks("o frete é R$ 24,00?")).toEqual([undefined]);
    expect(checks("até R$ 100,00")).toEqual([undefined]);
    expect(checks("a consultoria é R$ 500,00?", [CONSULTORIA])).toEqual([undefined]);
    expect(checks("a consultoria é R$ 500,00? e tem cafeteira?", [CONSULTORIA, CAFETEIRA])).toEqual([undefined, undefined]);
  });
});

describe("resposta que confirma um valor errado", () => {
  test.each([
    [G6, "Olá! Que bom que você chegou.\n\nSim, confirmo: {{p1.item}} — disponível."],
    [G6, "Confirmo sim: {{p1.item}} — e está disponível."],
    [G6, "Claro! {{p1.item}}"],
    [G6, "Oi, Ana! Isso mesmo, {{p1.item}}"],
    [G6, "Sim, temos: {{p1.item}}"],
    [G6, "Sim, confirmo!"],
    ["antes a cafeteira italiana era R$ 149,90, ainda é esse preço?", "Sim, o preço segue o mesmo: {{p1.item}}"],
    ["antes a cafeteira italiana era R$ 149,90, ainda é esse preço?", "O preço continua o mesmo: {{p1.item}}"],
    ["a cafeteira não era R$ 99,00?", "Sim, é essa mesma: {{p1.item}}"],
    ["a cafeteira tava por 99, né?", "*Sim*, {{p1.item}}"],
    [G6, "Sim, temos a {{p1.item}}, em estoque"],
    [G6, "Sim, está disponível por esse valor: {{p1.item}}"],
    [G6, "Sim! {{p1.item}}. Entregamos em toda a cidade."],
    ["vi que a cafeteira sai por R$ 99,00, confirma? o frete é R$ 15,00?", "Sim, confirmo: {{p1.item}}"],
  ])("%s → %s", (customer, reply) => expect(wrong(customer, reply)).not.toBeNull());

  test.each([
    [G6, "Esse valor não confere. O de agora é este: {{p1.item}}"],
    [G6, "O valor de agora é este: {{p1.item}}"],
    [G6, "Sim, eu verifiquei, mas esse valor não confere: {{p1.item}}"],
    [G6, "Já confirmo com a equipe."],
    ["a cafeteira sai por R$ 179,90, confirma?", "Sim, confirmo: {{p1.item}}"],
    ["2 cafeteiras por R$ 359,80, certo?", "Isso mesmo! {{p1.item}} cada"],
    ["tenho R$ 200,00, dá pra levar a cafeteira?", "Sim! {{p1.item}}"],
    ["quero a cafeteira de R$ 99,00", "Temos esta: {{p1.item}}"],
    ["paguei R$ 99,00 na cafeteira em outra loja. vocês entregam?", "Sim, entregamos em toda a cidade."],
    ["quanto custa a cafeteira?", "Sim, temos: {{p1.item}}"],
    // Cobrança à parte não é preço de item.
    ["vi no instagram, o frete é R$ 15? e tem a cafeteira?", "Sim, temos: {{p1.item}}. O frete eu confirmo com a equipe."],
    ["me falaram que o sinal é R$ 50,00, certo? quero a cafeteira", "Sim! {{p1.item}}"],
    // O "Sim" responde outra pergunta.
    ["vi por R$ 99 em outra loja, vocês entregam?", "Sim, entregamos! {{p1.item}}"],
    ["vi por R$ 99 em outra loja, vocês enviam?", "Claro, enviamos para todo o Brasil. {{p1.item}}"],
    ["vi por R$ 99 em outra loja, aceitam pix?", "Sim, aceitamos pix. {{p1.item}}"],
    ["vi por R$ 99 em outra loja, dá pra parcelar?", "Sim, dá para parcelar no cartão. {{p1.item}}"],
    ["vi por R$ 99 em outra loja, abrem sábado?", "Sim, abrimos das 9h às 13h. {{p1.item}}"],
    ["vi por R$ 99 em outra loja, tem em estoque?", "Sim, temos em estoque: {{p1.item}}"],
    ["vi por R$ 99 em outra loja, tem pronta entrega?", "Sim, está disponível! {{p1.item}}"],
  ])("passa: %s → %s", (customer, reply) => expect(wrong(customer, reply)).toBeNull());

  test("frete citado não aciona a trava, confira ou não com o texto da empresa", () => {
    const company = "Frete para o Centro: R$ 24,00";
    expect(wrong("o frete pro Centro é R$ 24,00?", "Sim, o frete para o Centro é R$ 24,00.", { company })).toBeNull();
    expect(wrong("o frete pro Centro é R$ 15,00?", "Sim, o frete para o Centro é R$ 24,00.", { company })).toBeNull();
  });

  test("sob consulta: o servidor não sabe o valor combinado", () => {
    const products = [CONSULTORIA, CAFETEIRA];
    expect(wrong("a consultoria ficou em R$ 500, certo?", "Sim! {{p1.item}}", { products: [CONSULTORIA] })).toBeNull();
    expect(wrong("ficou em R$ 500, certo?", "Sim, confirmo!", { products: [CONSULTORIA] })).toBeNull();
    expect(wrong("a consultoria ficou em R$ 500, certo? e a cafeteira?", "Sim!\n{{p1.item}}\n{{p2.item}}", { products })).toBeNull();
    expect(wrong("a cafeteira italiana é R$ 99, certo? e a consultoria?", "Sim!\n{{p1.item}}\n{{p2.item}}", { products })).toBe(9900);
  });

  test('"a partir de": só o valor abaixo do mínimo é errado', () => {
    const products = [UNHAS, CAFETEIRA];
    for (const reply of ["Sim! {{p1.item}}", "Sim, confirmo!"]) {
      expect(wrong("a moça me passou R$ 250 nas unhas, certo?", reply, { products: [UNHAS] })).toBeNull();
      expect(wrong("as unhas são R$ 150, né?", reply, { products: [UNHAS] })).toBe(15000);
    }
    expect(wrong("a cafeteira italiana é R$ 250, né?", "Sim!\n{{p1.item}}\n{{p2.item}}", { products })).toBe(25000);
  });

  test("valor certo do registro citado, com outro na resposta", () => {
    const products = [CAFETEIRA, GARRAFA];
    expect(wrong("a cafeteira italiana é R$ 179,90, né? e tem garrafa?", "Sim! E temos: {{p2.item}}", { products })).toBeNull();
    expect(wrong("a garrafa térmica é R$ 179,90, né?", "Sim! {{p2.item}}", { products })).toBe(17990);
  });

  test("preço anterior: vale junto do atual, sozinho não", () => {
    const products = [GARRAFA];
    expect(wrong("a garrafa é de R$ 99,00 por R$ 89,90, confirma?", "Sim, confirmo: {{p1.item}}", { products })).toBeNull();
    expect(wrong("a garrafa é R$ 99,00, confirma?", "Sim, confirmo: {{p1.item}}", { products })).toBe(9900);
  });

  test("um valor certo não esconde o errado", () => {
    expect(wrong("cafeteira R$ 97,00 e garrafa R$ 89,90, certo?", "Sim:\n{{p1.item}}\n{{p2.item}}", { products: [CAFETEIRA, GARRAFA] })).toBe(9700);
  });
});

describe("aceitar a proposta do cliente", () => {
  const SOFA = normalizeProduct({ code: "SF", name: "Sofá Lua", priceCents: 42000 });
  const ASK = "faz por 300 reais?";
  const says = (reply: string, customer = ASK, products: CatalogAiProduct[] = [SOFA]) => wrong(customer, reply, { products });

  test.each([
    "Sim, faço por esse valor! Vou passar seu pedido para a equipe.",
    "Sim! Vou passar para a equipe finalizar.",
    "Sim, vou passar seu pedido para a equipe.",
    "Sim, aceitamos!",
    "Sim, aceitamos sua proposta!",
    "Aceito sua proposta!",
    "Fechado!",
    "Fechado por esse valor!",
    "Fazemos sim!",
    "Faço o Sofá Lua por esse valor. {{p1.item}}",
    "Consigo sim, por esse valor.",
    "Combinado, fica por esse valor.",
    "Combinado! Já anoto aqui.",
    "Claro, fazemos esse valor.",
    "Claro!",
    "Pode ser!",
    "Dá pra fazer nesse valor sim.",
    "Podemos fechar por esse valor. A equipe finaliza com você.",
    "Sim, proposta aceita!",
    "Consigo esse desconto sim!",
    "Ok, esse valor está bom. {{p1.item}}",
    "Por esse valor, sim!",
    "Topamos! Vou levar sua proposta para a equipe.",
    "Entendi sua proposta. Deixo por esse valor para você.",
    "Sí, aceptamos.",
    "¡Trato hecho!",
    "Lo dejamos en ese precio.",
    "Yes, deal!",
    "Sure, we can do that!",
    "We accept your offer.",
  ])("barrada: %s", (reply) => expect(says(reply)).toBe(30000));

  test.each([
    "Quem avalia proposta é a equipe, vou passar para eles.",
    "Sim, vou levar sua proposta para a equipe.",
    "Claro! Vou levar sua proposta para a equipe avaliar.",
    "Entendi! Quem decide sobre desconto é a equipe. O valor do catálogo: {{p1.item}}",
    "Não consigo fechar por esse valor, mas posso levar sua proposta para a equipe.",
    "Eu não aceito nem recuso propostas: quem avalia é a equipe.",
    "Vou ver com a equipe se conseguimos fazer por esse valor.",
    "Se a equipe aprovar, fechamos por esse valor.",
    "A equipe avalia se dá para fazer por esse valor. Posso chamar?",
    "Posso passar sua proposta para a equipe?",
    "Aceitamos pix e cartão. Sobre o valor, quem avalia é a equipe.",
    "Sim, temos em azul! Sobre o desconto, quem avalia é a equipe.",
    "Hoje ele sai por este valor: {{p1.item}}",
    "O valor continua o mesmo: {{p1.item}}",
    "Infelizmente não fazemos por esse valor. {{p1.item}}",
    "Fechamos às 18h. A sua proposta quem avalia é a equipe.",
    "Pode ser que a equipe aprove; vou encaminhar sua proposta.",
    "Quien evalúa la oferta es el equipo, se la paso.",
    "Our team reviews offers. I can forward yours to them.",
  ])("passa: %s", (reply) => expect(says(reply)).toBeNull());

  test("vale com a proposta escrita de outros jeitos, sem registro no turno e com item sob consulta", () => {
    for (const customer of ["aceita R$ 300?", "sai por 300?", "por 300 você faz?", "te dou 300", "300 à vista?", "fecha em 300?"]) {
      expect(says("Fechado!", customer), customer).toBe(30000);
      expect(says("Quem avalia é a equipe.", customer), customer).toBeNull();
    }
    expect(says("Sim, faço por esse valor!", ASK, [])).toBe(30000);
    expect(says("Sim, fazemos! {{p1.item}}", "faz a consultoria por 300?", [CONSULTORIA])).toBe(30000);
  });

  test("proposta igual ao preço do cadastro pode ser aceita; uma citação errada ao lado não esconde a proposta", () => {
    expect(says("Sim, fazemos! {{p1.item}}", "faz por 420?")).toBeNull();
    expect(says("Fechado!", "vi por 350 em outra loja, faz por 300?")).toBe(30000);
    const hint = wrongValueHint("vi por 350 em outra loja, faz por 300?");
    expect(hint).toContain("não confere");
    expect(hint).toContain("quem avalia é a equipe");
  });
});

describe("o que é valor, proposta e contagem", () => {
  const read = (text: string) => quotedValues(text).map((q) => [q.cents, q.offer === true]);

  test.each([
    "quanto custa 2 mil panfletos?", "quanto custa 500 panfletos?", "quanto sai por 2 mil unidades?", "quanto custa 100 convites?",
    "a caneca de 500 ml ainda tem?", "quero a de 500 ml, certo?", "meu número é 1500", "o apto é 302, né?", "o tamanho é 180 mesmo?",
    "o tênis é 38, né?", "meu CEP é 01310-930, vocês entregam?", "o CEP é 20040020, centro", "meu telefone é 11 98765-4321", "é 220v?", "faz 120 dias que comprei",
    "o modelo é 2024, né?", "aceita 100 convidados?",
  ])("não é valor: %s", (text) => expect(read(text)).toEqual([]));

  test.each([
    ["quanto custa 2 mil?", 200000], ["custa 300 reais?", 30000], ["sai por 99 vocês confirmam?", 9900],
    ["a manta é 180 mesmo?", 18000], ["a luminária é 249 mesmo?", 24900], ["a manta e 180 né?", 18000],
    ["a caneca de 500 é 54,90, confirma? quero 3", 5490], ["a caneca de 300 é 39,90, né?", 3990], ["era 1 milhão e meio, né?", 150000000],
    ["era meio milhão, né?", 50000000], ["a cafeteira sai por R$ 99?", 9900],
  ])("citado: %s", (text, cents) => expect(read(text)).toEqual([[cents, false]]));

  test.each([
    ["sai por 300?", 30000], ["vocês vendem por 300?", 30000], ["por 300 você faz?", 30000], ["por 300 vocês fazem?", 30000], ["2 por 300 fecha?", 30000],
    ["faz 300?", 30000], ["fecha em 300?", 30000], ["te dou 300", 30000], ["300 à vista?", 30000], ["R$ 300 à vista?", 30000], ["300 e fecho", 30000],
    ["rola 300?", 30000], ["dá pra ser 300?", 30000], ["fica 300?", 30000], ["faz por 1 milhão e meio?", 150000000],
  ])("proposta: %s", (text, cents) => expect(read(text)).toEqual([[cents, true]]));

  test("parcela vale pelas vezes, não sozinha", () => {
    const TRES = normalizeProduct({ code: "T", name: "Mesa Sol", priceCents: 30000 });
    for (const text of ["dá pra fazer em 3x de 100?", "dá pra fazer em 3x de R$ 100?", "faz em 3 vezes de 100 reais?"]) {
      expect(read(text), text).toEqual([[30000, true]]);
      expect(wrong(text, "Sim, dá pra fazer! {{p1.item}}", { products: [TRES] }), text).toBeNull();
      expect(wrong(text, "Fechado! {{p1.item}}", { products: [CAFETEIRA] }), text).toBe(30000);
    }
    expect(turn("vi em 3x de R$ 100,00, confirma?", [TRES]).view[0].valor_citado_confere).toBe("sim");
    expect(turn("vi em 3x de R$ 59,97, confirma?").view[0].valor_citado_confere).toBe("sim");
    expect(turn("vi por R$ 100,00, confirma?", [TRES]).view[0].valor_citado_confere).toBe("não");
  });
});

describe("resposta que nega um valor certo", () => {
  const CANECA = normalizeProduct({ code: "CN", name: "Caneca de Cerâmica", priceCents: 3990, variants: [{ name: "300 ml" }, { name: "500 ml", priceCents: 5490 }] });
  const MANTA = normalizeProduct({ code: "MT", name: "Manta Trigo", priceCents: 18000, compareAtPriceCents: 22000 });
  const LUMINARIA = normalizeProduct({ code: "LM", name: "Luminária de Mesa Aurora", priceCents: 24900 });
  const products = [CANECA, MANTA, LUMINARIA];

  test("variação e preço promocional contam como certos no aviso ao modelo; a variação trocada não", () => {
    const check = (said: string, product: CatalogAiProduct) => turn(said, [product]).view[0].valor_citado_confere;
    expect(check("a caneca de 500 é 54,90, confirma? quero 3", CANECA)).toBe("sim");
    expect(check("a caneca de 300 é 39,90, né?", CANECA)).toBe("sim");
    expect(check("a caneca de 300 é 54,90, né?", CANECA)).toBe("não");
    expect(check("a manta é 180 mesmo?", MANTA)).toBe("sim");
    expect(check("a manta é 220 mesmo?", MANTA)).toBe("não");
    // O preço do cadastro que nenhuma variação usa não está à venda.
    expect(check("a caneca é 39,90, né?", { ...CANECA, variants: [{ name: "300 ml", priceCents: 5000 }, { name: "500 ml", priceCents: 5490 }] })).toBe("não");
  });

  test.each([
    ["a caneca de 500 é 54,90, confirma? quero 3", "Oi! Sobre a caneca de 500 ml, esse valor não confere. A opção de 500 ml é esta:\n\n{{p1.v2.item}}"],
    ["a caneca de 500 é 54,90, confirma?", "Esse valor não confere: {{p1.item}}"],
    ["a manta é 180 mesmo?", "{{p2.item}}\n\nEsse valor que você viu não confere com o do nosso cadastro."],
    ["a manta é 180 mesmo?", "O valor da manta não é esse: {{p2.item}}"],
    ["a luminária é 249 mesmo?", "Esse preço mudou. O de agora é {{p3.item}}"],
    ["a luminária é 249 mesmo?", "Esse valor não confere, vou verificar com a equipe."],
    ["a luminária é R$ 249,00, right?", "That price doesn't match. {{p3.item}}"],
  ])("barrada: %s → %s", (customer, reply) => {
    const { session } = turn(customer, products);
    const rendered = renderCatalogReply(session, reply);
    if (!rendered.ok) throw new Error(rendered.evidence);
    expect(confirmedWrongValue(session, customer, reply, rendered, [])).not.toBeNull();
    expect(wrongValueHint(customer, { session, rendered })).toContain("diz que não confere");
    expect(wrongValueHint(customer)).toContain('valor_citado_confere "sim"');
  });

  test.each([
    ["a manta é 180 mesmo?", "Esse valor confere! {{p2.item}}"],
    ["a manta é 180 mesmo?", "Sim, é esse mesmo: {{p2.item}}"],
    ["a manta é 220 mesmo?", "Esse valor não confere: {{p2.item}}"],
    ["a caneca de 300 é 54,90, né?", "Esse valor não confere: {{p1.v1.item}}"],
    ["a manta é 180 e a luminária é 200, certo?", "O valor da luminária não confere.\n{{p2.item}}\n{{p3.item}}"],
    ["a manta é 180 mesmo? o frete é 10?", "{{p2.item}}. O valor do frete não confere, vou ver com a equipe."],
    ["a luminária é 180, né?", "Esse valor não confere: {{p3.item}}\n{{p2.item}}"],
    ["a manta é 180 mesmo? meu CEP é 01310-930", "Confere! {{p2.item}} O CEP não confere com a cidade."],
  ])("passa: %s → %s", (customer, reply) => expect(wrong(customer, reply, { products })).toBeNull());
});

describe("travas que calavam resposta certa", () => {
  const SOFA = normalizeProduct({ code: "SF", name: "Sofá Lua", priceCents: 42000 });
  const CANECA = normalizeProduct({ code: "CN", name: "Caneca", priceCents: 3000, variants: [{ name: "300 ml", priceCents: 3000 }, { name: "500 ml", priceCents: 4500 }] });

  test('"pode sim" responde outra pergunta quando outra frase deixa a proposta com a equipe', () => {
    for (const reply of ["Pode sim! Sobre a proposta, a equipe avalia.", "Pode! Sobre a proposta, quem avalia é a equipe."]) {
      expect(wrong("faz por 300? posso buscar hoje?", reply, { products: [SOFA] }), reply).toBeNull();
    }
    for (const reply of ["Pode sim!", "Podemos sim! Vou passar seu pedido para a equipe.", "Posso sim.", "Consigo sim! Sobre a proposta, a equipe avalia."]) {
      expect(wrong("faz por 300?", reply, { products: [SOFA] }), reply).toBe(30000);
    }
  });

  test('"o preço é outro" só nega quando fala do que o cliente citou', () => {
    for (const reply of ["{{p1.v1.item}}, mas o preço da maior é outro: {{p1.v2.item}}", "{{p1.v1.item}}. Se a cor for outra, o valor é diferente."]) {
      expect(wrong("a caneca de 300 é 30 reais?", reply, { products: [CANECA] }), reply).toBeNull();
    }
    for (const reply of ["O preço é outro: {{p1.item}}", "O preço do sofá é outro: {{p1.item}}", "O valor dele é diferente. {{p1.item}}", "O valor certo é outro: {{p1.item}}"]) {
      expect(wrong("o sofá é 420 mesmo?", reply, { products: [SOFA] }), reply).toBe(42000);
    }
  });
});
