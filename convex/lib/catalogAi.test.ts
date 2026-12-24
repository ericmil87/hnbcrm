/**
 * Trava de preço do atendente (puro): totais sem "R$", valores por extenso, valor da empresa
 * só junto do que ele é, e a linha de foto que só o sistema escreve.
 */
import { describe, expect, test } from "vitest";
import { normalizeProduct } from "./catalog";
import { catalogPromptBlock, catalogRetryHint, itemCiter, companyValues, createCatalogSession, labelInText, type CatalogViewOptions, findMoney, offerSignature, renderCatalogReply, viewForModel, stripMoney, variantFromModel } from "./catalogAi";
import type { FieldDef } from "./catalogFieldValues";
import type { CatalogFields } from "./catalogTypes";
import { replacePhotoLines } from "./replyParts";

const BATOM = normalizeProduct({ code: "A1", name: "Batom Aurora", priceCents: 2970 });
const session = () => {
  const s = createCatalogSession();
  viewForModel(s, [BATOM]);
  return s;
};
const verdict = (text: string, allowedTexts: string[] = []) => {
  const r = renderCatalogReply(session(), text, { allowedTexts });
  return r.ok ? "ok" : r.reason;
};

describe("gatilhos de total", () => {
  test.each([
    ["o total dá 120", 12000],
    ["O total da 120", 12000],
    ["deu 89", 8900],
    ["Deu tudo 89.", 8900],
    ["total: 250", 25000],
    ["Total do pedido: 250", 25000],
    ["total de 1.250", 125000],
    ["O total com o frete fica em 135 no pix", 13500],
    ["tudo da 120", 12000],
    ["dá 120 mais o frete", 12000],
    ["custa 1.250", 125000],
    ["sai por cento e vinte reais", 12000],
    ["são três reais", 300],
    ["vinte e nove reais e noventa centavos", 2990],
    ["mil e duzentos reais", 120000],
  ])("%s", (text, cents) => {
    expect(findMoney(text).map((m) => m.cents)).toEqual([cents]);
    expect(verdict(text)).toBe("preco_digitado");
  });

  test.each([
    "dá 3 dias",
    "total de 2 itens",
    "total de 3 batons",
    "deu 10 minutos",
    "dá 2x sem juros",
    "deu 15h",
    "fica na Rua da 25 de Março",
    "a partir da 2ª unidade",
    "o total de 1 kit",
    "fica em 10% a menos",
    "um real cuidado com a pele",
    "são dois modelos",
  ])("não é preço: %s", (text) => {
    expect(findMoney(text)).toEqual([]);
  });
});

describe("formatação do WhatsApp não esconde o valor", () => {
  test.each([
    "Custa R$ *89*",
    "O total é R$ *120*",
    "total: *120*",
    "*Total:* 120",
    "deu *120*",
    "preço: *89*",
    "*Preço*: 89",
    "sai *por* ~89~",
    "custa _89_",
    "custa `89`",
    "são *cento e vinte* reais",
    "R$ 💰 89",
    "Custa 👉 *89*",
    "Custa ❤️ 89",
    "R$\u200B89",
    "custa\uFEFF 89",
    "total:\u200D120",
    "custa: 89",
    "R$: 89",
    "Preço - 89",
    "Total - 120",
    "Preço do batom: 89",
    "Preço do Batom Aurora: 89",
    "Preço do batom:\n89",
  ])("%s", (text) => expect(verdict(text)).toBe("preco_digitado"));

  test("o texto que vai ao cliente mantém a formatação e os marcadores com sublinhado", () => {
    const s = createCatalogSession();
    viewForModel(s, [{ ...BATOM, compareAtPriceCents: 3590 }]);
    const r = renderCatalogReply(s, "*Oferta*: era {{p1.preco_anterior}}, o _frete_ é R$ *15,00*", { allowedTexts: ["Frete: R$ *15,00*"] });
    expect(r).toMatchObject({ ok: true, text: "*Oferta*: era R$ 35,90, o _frete_ é R$ *15,00*" });
  });
});

/** Parecem contagem (faixa, "por X", palavra em "s", linha de baixo), mas o número é valor. */
const STILL_PRICES = [
  "Total: 120 - 2 batons",
  "Total: 120 – 2 itens",
  "Total: 120-2 itens",
  "total dá 120 ou 2 parcelas",
  "total dá 89 ou 2 caixas",
  "total dá 89 ou 10 parcelas",
  "dá 120 por caixa",
  "Dá 89 por pacote",
  "Dá 350 por vez",
  "dá 120 por pedido",
  "o total dá 120 por cliente",
  "o total dá 89 por cliente",
  "o total dá 120 de cada",
  "Total: 120/mês",
  "Total: 120\n\nVamos fechar?",
  "Total: 120\nQuantos quer?",
  "Total: 120\nUnidades limitadas",
  "deu 120 os dois",
  "deu 120 vamos fechar",
  "deu 120 pros três",
  "faço por 89\nVamos fechar?",
  "o preço dele é 89\nVamos fechar?",
  "Custa cem\nVamos fechar?",
  "Custa 89\nx",
];

describe("contagem depois de dá, deu e total", () => {
  test.each([
    "Dá 2 a 3 aplicações",
    "Dá 2 ou 3 demãos",
    "Só dá 1 por cliente",
    "Isso dá 5 de cada cor",
    "Me dá 1 minutinho",
    "O total é 2 mesmo?",
    "total de 3 batom",
    "Dá 10 a 12 aplicações",
    "Dá 12 de cada cor",
    "Só dá 10 por cliente",
    "Rende bem, dá 15 aplicação",
    "vai dar 15 dias",
    "deu dois",
    "deu um problema aqui",
    "dá vinte e quatro horas de duração",
    "total de doze peças",
    "total de 12 batons",
    "vai dar 15:30",
    "deu 10/12 no calendário",
    "Tome 2x de 500 mg",
    "dá 300 kcal",
    "dá 15 km",
  ])("não é preço: %s", (text) => {
    expect(findMoney(text)).toEqual([]);
    expect(verdict(text)).toBe("ok");
  });

  test.each(["o total dá 120", "deu 89", "total: 250", "deu *120*", "deu 120 ou 130", "dá 50 por pessoa", "o total dá 60 para cada", ...STILL_PRICES])(
    "continua barrado: %s",
    (text) => expect(verdict(text)).toBe("preco_digitado"),
  );
});

describe("outras formas de dizer o preço", () => {
  test.each([
    ["o total vai dar 120", 12000],
    ["vai dar 120", 12000],
    ["custa só 89", 8900],
    ["custa apenas 89", 8900],
    ["custa quase 89", 8900],
    ["vai custar 89", 8900],
    ["São 120 no total", 12000],
    ["Em 3x de 40", 4000],
    ["3 vezes de 40", 4000],
    ["O preço dele é 89", 8900],
    ["O preço do Batom Aurora é 89", 8900],
    ["Faço por 89", 8900],
    ["faço os dois por 89", 8900],
    ["R$ vinte", 2000],
    ["custa vinte e cinco", 2500],
    ["O total dá cento e vinte", 12000],
    ["custa dois mil", 200000],
  ])("%s", (text, cents) => {
    expect(findMoney(text).map((m) => m.cents)).toEqual([cents]);
    expect(verdict(text)).toBe("preco_digitado");
  });

  test.each([
    "custa um pouco mais",
    "Passe 2x de 15 minutos",
    "Aplique 2x de 12 em 12 horas",
    "Fazemos entrega por 15 bairros",
    "São 12 no total",
    "são 120 cores no total",
    "Valor de cada opção:\n1. a primeira",
    "O valor nutricional muda bastante",
    "O preço do kit depende da escolha",
    "deu mil vezes certo",
  ])("não é preço: %s", (text) => expect(findMoney(text)).toEqual([]));
});

describe("nome do produto coberto sem diferenciar caixa nem acento", () => {
  const check = (name: string, text: string, knowledge: string) => {
    const s = createCatalogSession();
    viewForModel(s, [normalizeProduct({ code: "R", name, priceCents: 3250 })]);
    return renderCatalogReply(s, text, { allowedTexts: [knowledge] }).ok;
  };
  const OLD = "Batom matte: R$ 25,00\nFrete: R$ 15,00";

  test.each([
    "O batom matte rose custa R$ 25,00",
    "O BATOM MATTE ROSE custa R$ 25,00",
    "O Batom *Matte* Rosé custa R$ 25,00",
    "Os batom matte roses custam R$ 25,00",
    "Os batons matte rose custam R$ 25,00",
    "Batom-Matte-Rosé custa R$ 25,00",
  ])("preço antigo do conhecimento barrado: %s", (text) => expect(check("BATOM MATTE ROSE", text, OLD)).toBe(false));

  test("nome com acento no cadastro e sem acento na resposta", () => {
    expect(check("Sérum Pêssego", "O serum pessego custa R$ 25,00", "Sérum: R$ 25,00")).toBe(false);
  });

  test("o frete da empresa continua passando", () => {
    expect(check("BATOM MATTE ROSE", "O batom matte rose está disponível e o frete é R$ 15,00", OLD)).toBe(true);
  });

  test.each([
    ["Loção Azul", "as loções azuis custam R$ 25,00", "Loção: R$ 25,00"],
    ["Batons Kit", "o batom kit custa R$ 25,00", "Kit: R$ 25,00"],
    ["Pó Compacto (Tom 2)", "o PO COMPACTO (tom 2) custa R$ 25,00", "Pó compacto: R$ 25,00"],
  ])("plural e pontuação no nome: %s", (name, text, knowledge) => expect(check(name, text, knowledge)).toBe(false));

  test("nome terminado em número não esconde o começo de um valor", () => {
    expect(check("Batom 25", "batom 25,00", "")).toBe(false);
  });
});

describe("palavra genérica de comércio não libera valor", () => {
  const MIN = "Pedido mínimo para compra na loja: R$ 50,00";
  test.each([
    "Na loja o batom sai por R$ 50,00",
    "Nas lojas o batom sai por R$ 50,00",
    "Na compra do batom fica R$ 50,00",
  ])("barra: %s", (text) => expect(verdict(text, [MIN])).toBe("preco_digitado"));
  test.each(["O pedido mínimo é R$ 50,00", "A compra mínima na loja é de R$ 50,00"])("libera: %s", (text) => expect(verdict(text, [MIN])).toBe("ok"));
  test("frete grátis a partir de um valor de compra", () => {
    expect(verdict("Nas compras acima de R$ 200,00 o frete é grátis", ["Frete grátis nas compras acima de R$ 200,00"])).toBe("ok");
  });
});

describe("valor da empresa só junto da mesma palavra", () => {
  const FRETE = "Frete R$ 15,00 para toda a cidade.\nPedido mínimo: R$ 80,00.";

  test.each([
    "O frete é R$ 15,00.",
    "Cobramos R$ 15,00 de frete",
    "Os fretes saem por quinze reais",
    "O pedido mínimo é de R$ 80,00",
    "O {{p1.item}} e o frete fica R$ 15,00",
  ])("libera: %s", (text) => expect(verdict(text, [FRETE])).toBe("ok"));

  test.each([
    "O batom custa R$ 15,00",
    "O Batom Aurora custa R$ 15,00",
    "O frete é grátis e o batom custa R$ 15,00",
    "O frete é grátis. O Batom Aurora custa R$ 15,00",
    "O batom custa R$ 15,00 e o frete é à parte",
    "O valor é R$ 15,00",
    "Fica R$ 15,00",
    "O frete é R$ 80,00",
    "O total no pix deu 80",
  ])("barra: %s", (text) => expect(verdict(text, [FRETE])).toBe("preco_digitado"));

  test("na mesma linha, cada valor fica com o seu assunto", () => {
    const text = "Embalagem R$ 20,00, frete R$ 15,00";
    expect(verdict("a embalagem é R$ 20,00", [text])).toBe("ok");
    expect(verdict("o frete é R$ 20,00", [text])).toBe("preco_digitado");
    expect(verdict("a embalagem é R$ 15,00", [text])).toBe("preco_digitado");
  });

  test("a recusa ensina a dizer do que é o valor", () => {
    const r = renderCatalogReply(session(), "Fica R$ 15,00", { allowedTexts: [FRETE] });
    expect(!r.ok && catalogRetryHint(r)).toContain("do que ele é");
  });
});

describe("linha de foto", () => {
  test("escrita pelo modelo é recusada, com a orientação do marcador", () => {
    const r = renderCatalogReply(session(), "Olha:\n[foto 1: Batom]");
    expect(r).toMatchObject({ ok: false, reason: "marcador_desconhecido" });
    expect(!r.ok && catalogRetryHint(r)).toContain("{{p1.foto}}");
  });

  test("replacePhotoLines troca só as linhas de foto", () => {
    expect(replacePhotoLines("Oi [foto 1: x] aqui\n[foto 2: A — B]\nfim", (n) => `<${n}>`)).toBe("Oi [foto 1: x] aqui\n<2>\nfim");
  });
});

describe("preço com vigência", () => {
  const item = normalizeProduct({ code: "V1", name: "Curso Azul", priceCents: 10000 });
  const scheduled = { ...item, scheduledPrices: [{ priceCents: 8000, startsAt: 1000, endsAt: 2000 }] };

  test.each([
    [1000, "Curso Azul por R$ 80,00 (de R$ 100,00) | R$ 80,00", 8000],
    [2000, "Curso Azul por R$ 100,00 | R$ 100,00", 10000],
  ])("o instante da sessão decide (%i): marcadores e registro iguais", (now, expected, priceCents) => {
    const session = createCatalogSession(now);
    viewForModel(session, [scheduled]);
    // Registrar de novo o mesmo código não troca o preço.
    viewForModel(session, [scheduled]);
    const r = renderCatalogReply(session, "{{p1.item}} | {{p1.preco}}");
    expect(r.ok && r.text).toBe(expected);
    expect(r.ok && r.used[0].priceCents).toBe(priceCents);
  });

  test("cadastros com preço agendado diferente não são a mesma oferta", () => {
    expect(offerSignature(scheduled)).not.toBe(offerSignature(item));
  });
});

describe("área e medida com duas casas não são preço", () => {
  test.each(["Área de 72,55 m²", "tem 72,55 m2", "Terreno de 1,25 ha"])("%s", (text) => expect(findMoney(text)).toEqual([]));
});

describe("campo do ramo em reais", () => {
  const FIELDS: FieldDef[] = [
    { key: "condominio", label: "Condomínio", type: "number", unit: "R$", order: 1 },
    { key: "limpeza", label: "Taxa de limpeza (R$)", type: "number", unit: "R$", order: 2 },
    { key: "antigo", label: "Preço", type: "number", unit: "R$", order: 3 },
    { key: "obs", label: "Observação", type: "text", order: 4 },
    { key: "area", label: "Área", type: "number", unit: "m²", order: 5 },
  ];
  const imovel = (code: string, name: string, priceCents: number, fields: CatalogFields) => ({ ...normalizeProduct({ code, name, priceCents }), fields });
  const AURORA = imovel("I1", "Apartamento Aurora", 200000, { condominio: 500, limpeza: 80.5, antigo: 1900, obs: "Aceita R$ 1.700,00 à vista", area: 72.55 });
  const SOLAR = imovel("I2", "Casa Solar", 50000, { condominio: 300 });
  const open = (items = [AURORA, SOLAR]) => {
    const s = createCatalogSession();
    s.view = { ...s.view, labels: { singular: "Imóvel", plural: "Imóveis" }, fields: FIELDS };
    viewForModel(s, items);
    return s;
  };
  const check = (text: string, items?: (typeof AURORA)[]) => {
    const r = renderCatalogReply(open(items), text);
    return r.ok ? "ok" : r.reason;
  };

  test("o modelo vê que o valor existe, e o marcador que o escreve, nunca o número", () => {
    const [view] = viewForModel(open(), [AURORA]);
    expect(view.campos).toEqual({
      Condomínio: "{{p1.campo.condominio}}", "Taxa de limpeza (R$)": "{{p1.campo.limpeza}}", Preço: "[valor]",
      Observação: "Aceita [valor] à vista (texto completo: {{p1.campo.obs}})", Área: "72,55 m²",
    });
  });

  test.each([
    "O condomínio do Apartamento Aurora é R$ 500,00.",
    "O condomínio do {{p1.item}} é de R$ 500",
    "{{p1.item}}, com condomínio de R$ 500,00",
    "O Apartamento Aurora tem 3 quartos e condomínio de R$ 500,00 mensais",
    "Apartamento Aurora\nCondomínio: R$ *500,00*\nTaxa de limpeza: R$ 80,50",
    "No Apartamento Aurora são R$ 500,00/mês de condomínio",
    "No Apartamento Aurora são R$ 500 (condomínio)",
    "São R$ 300 de condomínio na Casa Solar",
    "Apartamento Aurora: condomínio de R$ 500. Casa Solar: condomínio de R$ 300.",
    "O apartamento aurora é ótimo. O condomínio desse imóvel fica em 500 reais",
    "O Apartamento Aurora tem 72,55 m²",
  ])("libera: %s", (text) => expect(check(text)).toBe("ok"));

  test.each([
    ["inventado", "O condomínio do Apartamento Aurora é R$ 450,00"],
    ["taxa de outro", "O condomínio da Casa Solar é R$ 500,00"],
    ["taxa de outro, depois de citar os dois", "Apartamento Aurora é maior. Já a Casa Solar tem condomínio de R$ 500,00"],
    ["o mesmo número como preço de outro", "A Casa Solar custa R$ 500,00"],
    ["o mesmo número como preço dele", "O Apartamento Aurora custa R$ 500,00"],
    ["preço com a taxa inclusa", "O Apartamento Aurora com condomínio sai por R$ 500,00"],
    ["preço com a taxa inclusa, dois-pontos", "Apartamento Aurora com condomínio: R$ 500,00"],
    ["aluguel e taxa", "Apartamento Aurora, aluguel e condomínio: R$ 500,00"],
    ["aluguel + taxa", "Apartamento Aurora, aluguel + condomínio: R$ 500,00"],
    ["inclusa entre parênteses", "Apartamento Aurora por R$ 500,00 (condomínio incluso)"],
    ["total", "O total com condomínio de R$ 500,00 no Apartamento Aurora"],
    ["outra oração", "Apartamento Aurora com condomínio baixo, sai por R$ 500,00"],
    ["o valor do outro campo", "A taxa de limpeza do Apartamento Aurora é R$ 500,00"],
    ["campo que se chama preço", "O preço do Apartamento Aurora é R$ 1.900,00"],
    ["valor de texto livre", "Observação do Apartamento Aurora: R$ 1.700,00"],
    ["sem dizer de quem, com valores diferentes", "O condomínio é R$ 500,00"],
    ["dois registros, dois valores", "Apartamento Aurora e Casa Solar têm condomínio de R$ 500 e R$ 300"],
  ])("bloqueia, %s: %s", (_why, text) => expect(check(text)).toBe("preco_digitado"));

  test("sem dizer de quem, passa se só há um registro no turno", () => {
    expect(check("O condomínio é R$ 500,00", [AURORA])).toBe("ok");
  });

  test("homônimos com taxas diferentes: só o marcador diz de qual é", () => {
    const twin = imovel("I3", "Apartamento Aurora", 210000, { condominio: 650 });
    expect(check("O condomínio do Apartamento Aurora é R$ 650", [AURORA, twin])).toBe("preco_digitado");
    expect(check("{{p2.item}}, condomínio de R$ 650", [AURORA, twin])).toBe("ok");
    expect(offerSignature(AURORA)).not.toBe(offerSignature({ ...AURORA, fields: { ...AURORA.fields, area: 90 } }));
  });

  test("campo que a IA não usa não aparece nem libera", () => {
    const s = open();
    s.view = { ...s.view, fields: FIELDS.filter((d) => d.key !== "condominio") };
    expect(renderCatalogReply(s, "O condomínio do Apartamento Aurora é R$ 500,00").ok).toBe(false);
  });

  test("preço vigente e base: digitados, nenhum dos dois passa; o marcador escreve o vigente", () => {
    const s = createCatalogSession(1500);
    viewForModel(s, [{ ...AURORA, scheduledPrices: [{ priceCents: 180000, startsAt: 1000, endsAt: 2000 }] }]);
    for (const value of ["R$ 1.800,00", "R$ 2.000,00"]) expect(renderCatalogReply(s, `O Apartamento Aurora sai por ${value}`).ok).toBe(false);
    const r = renderCatalogReply(s, "Sai por {{p1.preco}}");
    expect(r.ok && r.text).toBe("Sai por R$ 1.800,00");
  });

  test("o nome do item da empresa é palavra genérica: não libera valor do conhecimento", () => {
    const say = (text: string) => renderCatalogReply(open(), text, { allowedTexts: ["Visita ao imóvel: R$ 50,00"] }).ok;
    expect(say("O imóvel custa R$ 50,00")).toBe(false);
    expect(say("A visita ao imóvel é R$ 50,00")).toBe(true);
  });

  test("a recusa ensina a citar o campo", () => {
    const r = renderCatalogReply(open(), "O condomínio é R$ 500");
    expect(!r.ok && catalogRetryHint(r)).toContain("nome do campo");
  });
});

describe("visão do registro", () => {
  const item = { ...normalizeProduct({ code: "Q1", name: "Sala Norte", priceCents: 1000, availability: "reserved" }), quantity: 4, link: "https://exemplo.test/sala_norte?v=1,50", availabilityNote: "reservado para Fulano" };
  const at = (view: Partial<CatalogViewOptions>, extra: object = {}, now = 0) => {
    const s = createCatalogSession(now);
    s.view = { ...s.view, ...view };
    return { s, view: viewForModel(s, [{ ...item, ...extra }])[0] };
  };

  test("quantidade só quando a empresa deixa; a nota da equipe nunca", () => {
    expect(at({}).view).not.toHaveProperty("quantidade_disponivel");
    const shared = at({ sharesQuantity: true }).view;
    expect(shared).toMatchObject({ quantidade_disponivel: 4, situacao: "reservado" });
    expect(JSON.stringify(shared)).not.toContain("Fulano");
  });

  test("link entra pelo marcador, sai inteiro e não conta como preço; sem link o marcador é recusado", () => {
    const { s, view } = at({});
    expect(view.link).toBe("{{p1.link}}");
    expect(renderCatalogReply(s, "Veja: {{p1.link}}")).toMatchObject({ ok: true, text: `Veja: ${item.link}`, used: [] });
    const none = at({}, { link: "javascript:alert(1)" });
    expect(none.view).not.toHaveProperty("link");
    expect(renderCatalogReply(none.s, "Veja: {{p1.link}}").ok).toBe(false);
  });

  test("preco_valido_ate: último dia no fuso da empresa, com hora se não acaba à meia-noite; faixa sem fim não tem", () => {
    const range = (endsAt?: number) => ({ scheduledPrices: [{ priceCents: 900, startsAt: 0, ...(endsAt ? { endsAt } : {}) }] });
    const now = Date.UTC(2026, 8, 30, 20);
    const zone = { timeZone: "America/Sao_Paulo" };
    expect(at(zone, range(Date.UTC(2026, 9, 1, 3)), now).view.preco_valido_ate).toBe("30/09/2026");
    expect(at(zone, range(Date.UTC(2026, 8, 30, 21, 30)), now).view.preco_valido_ate).toBe("30/09/2026 às 18:30");
    expect(at(zone, range(), now).view).not.toHaveProperty("preco_valido_ate");
    expect(at({ timeZone: "Fuso/Errado" }, range(Date.UTC(2026, 9, 1)), now).view.preco_valido_ate).toBe("30/09/2026 UTC");
  });
});

describe("bloco do prompt com o nome do item", () => {
  const block = (singular: string, plural: string, shop = false) => catalogPromptBlock({ labels: { singular, plural }, shop, fields: true, sharesQuantity: false });

  test("usa o nome da organização e não fala em produto", () => {
    const text = block("Acomodação", "Acomodações");
    expect(text).toContain('se chama "acomodação" (no plural, "acomodações")');
    expect(text).not.toMatch(/produto/i);
    expect(block("Acomodação", "Acomodações", true)).not.toMatch(/produto/i);
  });

  test("alternativa: exclui o ocupado, mantém categoria e finalidade, e não oferece o que não está livre", () => {
    expect(block("Imóvel", "Imóveis")).toMatch(/SITUAÇÃO: .*em excluir e a mesma categoria e finalidade.*alugar não recebe o que está à venda.*Não ofereça como opção o que não está livre/);
  });

  test("valor citado pelo cliente: não confirmar, e dizer quando não confere", () => {
    const text = block("Item", "Itens");
    expect(text).toMatch(/VALOR CITADO PELO CLIENTE: .*nunca comece com "sim", "confirmo".*valor_citado_confere "não", diga também que o valor citado não confere/);
  });

  test("promoção: só a do cadastro; a condição junto do preço das instruções cai com ele", () => {
    const text = block("Item", "Itens");
    expect(text).toMatch(/PROMOÇÃO: só diga .*em_promocao "sim".*não vale, nem a condição escrita junto dele \(promoção, desconto, prazo\)/);
    for (const written of ["catalog", "unchecked"] as const) {
      expect(catalogRetryHint({ ok: false, reason: "preco_digitado", evidence: "R$ 59,00", written })).toMatch(/condição escrita junto dele \(promoção, desconto, prazo\) também não vale/);
    }
    const promo = (p: Parameters<typeof viewForModel>[1][number]) => viewForModel(createCatalogSession(2000), [p])[0].em_promocao;
    expect(promo(BATOM)).toBeUndefined();
    expect(promo({ ...BATOM, compareAtPriceCents: 3590 })).toBe("sim");
    expect(promo({ ...BATOM, scheduledPrices: [{ priceCents: 1990, startsAt: 1000 }] })).toBe("sim");
  });

  test("preço anterior: o registro em promoção traz o marcador, o bloco proíbe dizer que não há, e o servidor o escreve", () => {
    expect(block("Item", "Itens")).toMatch(/em_promocao "sim" o preço anterior EXISTE.*\{\{pN\.preco_anterior\}\}.*nunca diga que não tem o valor anterior/);
    const s = createCatalogSession();
    const [view] = viewForModel(s, [{ ...BATOM, compareAtPriceCents: 3590 }]);
    expect(view.preco_anterior).toBe("{{p1.preco_anterior}}");
    expect(JSON.stringify(view)).not.toContain("35");
    expect(renderCatalogReply(s, `Baixou sim. Antes era ${String(view.preco_anterior)}.\n\n{{p1.item}}`)).toMatchObject({ ok: true, text: "Baixou sim. Antes era R$ 35,90.\n\nBatom Aurora por R$ 29,70 (de R$ 35,90)" });
    expect(viewForModel(createCatalogSession(), [BATOM])[0]).not.toHaveProperty("preco_anterior");
  });

  test("turno sem foto: nem instrução de enviar nem marcador no registro", () => {
    const options = { labels: { singular: "Item", plural: "Itens" }, shop: false, fields: false, sharesQuantity: false };
    expect(catalogPromptBlock(options)).toContain("{{pN.foto}} sozinho numa linha");
    const without = catalogPromptBlock({ ...options, photos: false });
    expect(without).not.toContain(".foto}}");
    expect(without).toContain("não é possível enviar foto");
    const s = createCatalogSession();
    const pictured = { ...BATOM, imageUrls: ["https://img.test/a.webp"] };
    expect(viewForModel(s, [pictured])[0].foto).toBe("{{p1.foto}}");
    s.view = { ...s.view, photos: false };
    expect(viewForModel(s, [pictured])[0]).not.toHaveProperty("foto");
  });

  test("sigla fica como veio e o nome não imita marcador nem marcação", () => {
    expect(labelInText("SKU")).toBe("SKU");
    expect(labelInText('Casa {{p1.item}} <b>"x"')).not.toMatch(/[<>{}"]/);
  });
});

describe("preço do catálogo escrito no conhecimento (D-H)", () => {
  const ITEMS = [
    { code: "BM-01", name: "Batom Matte Rosé", aliases: ["batom rosinha"] },
    { code: "auto:visita", name: "Visita Técnica", aliases: [] },
  ];
  const cited = (text: string) => companyValues(text).map((v) => [v.cents, itemCiter(ITEMS)(v.subject)?.code ?? null]);

  test.each([
    ["Batom Matte Rosé: R$ 25,00", [[2500, "BM-01"]]],
    ["batons matte rose saem por R$ 25", [[2500, "BM-01"]]],
    ["BM-01 R$ 25", [[2500, "BM-01"]]],
    ["R$ 25,00 (batom rosinha)", [[2500, "BM-01"]]],
    ["Batom rosinha de R$ 35 por R$ 29", [[3500, "BM-01"], [2900, "BM-01"]]],
    ["Visita técnica R$ 90", [[9000, "auto:visita"]]],
    ["Frete R$ 15. Batom rosinha R$ 25", [[1500, null], [2500, "BM-01"]]],
    ["Batom rosinha R$ 25, frete R$ 15", [[2500, "BM-01"], [1500, null]]],
    ["Frete do batom rosinha: R$ 15", [[1500, null]]],
    ["Taxa de instalação R$ 40\nPedido mínimo R$ 80", [[4000, null], [8000, null]]],
  ])("de quem é o valor: %s", (text, expected) => expect(cited(text)).toEqual(expected));

  test("limites declarados: nome pela metade e preço na linha de baixo do nome não são reconhecidos", () => {
    expect(cited("Batom matte: R$ 25")).toEqual([[2500, null]]);
    expect(cited("Batom Matte Rosé\nR$ 25")).toEqual([[2500, null]]);
  });

  const KNOWLEDGE = "Batom rosinha: R$ 25,00\nFrete: R$ 15,00";
  const say = (text: string, options: { standing?: boolean; items?: boolean } = {}) =>
    renderCatalogReply(createCatalogSession(), text, {
      allowedTexts: [KNOWLEDGE],
      ...(options.standing === false ? {} : { standingTexts: [KNOWLEDGE] }),
      ...(options.items === false ? {} : { catalogItems: ITEMS }),
    }).ok;

  test("o preço de item do catálogo deixa de ser liberado; frete continua", () => {
    expect(say("O batom rosinha custa R$ 25,00", { items: false })).toBe(true);
    expect(say("O batom rosinha custa R$ 25,00")).toBe(false);
    expect(say("O frete é R$ 15,00")).toBe(true);
  });

  test("valor sem conferir: só ele fica preso; os outros do texto e o da nota da equipe saem", () => {
    const frete = KNOWLEDGE.indexOf("R$ 15");
    const run = (reply: string, allowedTexts: string[]) =>
      renderCatalogReply(createCatalogSession(), reply, { allowedTexts, standingTexts: [KNOWLEDGE], standingUnchecked: new Map([[KNOWLEDGE, new Set([frete])]]) });
    const refused = run("O frete é R$ 15,00", [KNOWLEDGE]);
    expect(refused).toMatchObject({ ok: false, written: "unchecked" });
    expect(run("O batom rosinha custa R$ 25,00", [KNOWLEDGE]).ok).toBe(true);
    expect(run("O frete é R$ 15,00", [KNOWLEDGE, "Frete hoje: R$ 15,00"]).ok).toBe(true);
    // A dica não manda copiar o que seria recusado de novo.
    const hint = !refused.ok && catalogRetryHint(refused);
    expect(hint).toContain("Não escreva esse valor de novo");
    expect(hint).not.toContain("com as palavras das instruções");
  });

  test("valor do texto que é de item do catálogo: a dica manda usar o cadastro", () => {
    const refused = renderCatalogReply(createCatalogSession(), "O batom rosinha custa R$ 25,00", { allowedTexts: [KNOWLEDGE], standingTexts: [KNOWLEDGE], catalogItems: ITEMS });
    expect(refused).toMatchObject({ ok: false, written: "catalog" });
    expect(!refused.ok && catalogRetryHint(refused)).not.toContain("com as palavras das instruções");
  });

  test("300 valores contra 1.500 itens com 3 apelidos cabem com folga no tempo de uma query", () => {
    const items = Array.from({ length: 1500 }, (_, i) => ({
      code: `CX-${i}`, name: `Creme Corporal Linha ${i}`, aliases: [`creme ${i} ml`, `hidratante modelo ${i}`, `loção corporal ${i}`],
    }));
    const subjects = Array.from({ length: 300 }, (_, i) => `Loções corporais ${i * 5} e outros cuidados para a pele da linha nova de verão`);
    itemCiter(items.slice(0, 5))(subjects[0]);
    const start = performance.now();
    const cite = itemCiter(items);
    const found = subjects.map((subject) => cite(subject)?.code);
    const elapsed = performance.now() - start;
    expect(found).toEqual(subjects.map((_, i) => `CX-${i * 5}`));
    expect(elapsed).toBeLessThan(400);
  });

  test("fora dos textos permanentes (nota da equipe, orientação humana) o valor continua valendo", () => {
    expect(say("O batom rosinha custa R$ 25,00", { standing: false })).toBe(true);
  });

  test("o registro consultado no turno conta, mesmo sem a lista", () => {
    const s = createCatalogSession();
    viewForModel(s, [normalizeProduct({ code: "Q", name: "Gloss Lua", priceCents: 3000 })]);
    const text = "Gloss Lua R$ 20";
    expect(renderCatalogReply(s, "O gloss lua custa R$ 20", { allowedTexts: [text], standingTexts: [text] }).ok).toBe(false);
  });
});

describe("item com variações de preços diferentes", () => {
  const CANECA = normalizeProduct({ code: "CN", name: "Caneca", priceCents: 3990, compareAtPriceCents: 4500, variants: [{ name: "300 ml" }, { name: "500 ml", priceCents: 5490 }] });
  const show = (product: ReturnType<typeof normalizeProduct>, text: string) => {
    const session = createCatalogSession();
    viewForModel(session, [product]);
    const r = renderCatalogReply(session, text);
    return r.ok ? r.text : r.reason;
  };

  test("o marcador da variação traz nome, preço e situação dela", () => {
    expect(show(CANECA, "Adicionei 2 unidades da {{p1.v2.item}}")).toBe("Adicionei 2 unidades da Caneca - 500 ml por R$ 54,90");
    // Sem preço próprio vale o do registro, com o preço anterior dele.
    expect(show(CANECA, "{{p1.v1.item}}")).toBe("Caneca - 300 ml por R$ 39,90 (de R$ 45,00)");
    const reserved = { ...CANECA, variants: [CANECA.variants[0], { ...CANECA.variants[1], availability: "reserved" as const }] };
    expect(show(reserved, "{{p1.v2.item}}")).toBe("Caneca - 500 ml por R$ 54,90 (reservado)");
    expect(show(CANECA, "{{p1.v2.item}} por {{p1.v2.preco}}")).toBe("Caneca - 500 ml por R$ 54,90");
    expect(show(CANECA, "{{p1.v1.item}}\n{{p1.v2.item}}")).not.toBe("precos_sem_nome");
    for (const marker of ["{{p1.v3.item}}", "{{p1.v2.foto}}", "{{p1.v1.preco}}"]) expect(show(CANECA, marker), marker).toBe("marcador_desconhecido");
  });

  test("o do registro inteiro não afirma um preço só: a partir do menor que dá para vender", () => {
    expect(show(CANECA, "{{p1.item}} (500 ml)")).toBe("Caneca: A partir de R$ 39,90 (500 ml)");
    expect(show(CANECA, "Custa {{p1.preco}}")).toBe("Custa a partir de R$ 39,90");
    const soldOut = { ...CANECA, variants: [{ name: "300 ml", availability: "unavailable" as const }, CANECA.variants[1]] };
    expect(show(soldOut, "{{p1.item}}")).toBe("Caneca: A partir de R$ 54,90");
  });

  test("todas com o mesmo preço: um preço só, o delas", () => {
    expect(show({ ...CANECA, variants: [{ name: "Azul" }, { name: "Verde" }] }, "{{p1.item}}")).toBe("Caneca por R$ 39,90 (de R$ 45,00)");
    expect(show({ ...CANECA, variants: [{ name: "Azul", priceCents: 5000 }, { name: "Verde", priceCents: 5000 }] }, "{{p1.item}}")).toBe("Caneca por R$ 50,00");
  });

  test("promoção é a do preço mostrado: com variações mais caras não há antes era", () => {
    const view = (product: ReturnType<typeof normalizeProduct>) => viewForModel(createCatalogSession(), [product])[0];
    const dearer = { ...CANECA, variants: [{ name: "A", priceCents: 5000 }, { name: "B", priceCents: 5500 }] };
    const oneDearer = { ...CANECA, variants: [{ name: "A", priceCents: 5000 }, { name: "B", priceCents: 5000 }] };
    const lower = { ...CANECA, compareAtPriceCents: 3990, variants: [] };
    for (const product of [dearer, oneDearer, CANECA, lower]) {
      expect(view(product)).not.toHaveProperty("em_promocao");
      expect(view(product)).not.toHaveProperty("preco_anterior");
      expect(show(product, "{{p1.item}}. Antes era {{p1.preco_anterior}}.")).toBe("marcador_desconhecido");
    }
    expect(show(dearer, "{{p1.item}}")).toBe("Caneca: A partir de R$ 50,00");
    expect(show(lower, "{{p1.item}}")).toBe("Caneca por R$ 39,90");
    const same = { ...CANECA, variants: [{ name: "Azul" }, { name: "Verde" }] };
    expect(view(same).em_promocao).toBe("sim");
    expect(show(same, "Custa {{p1.preco}}. Antes era {{p1.preco_anterior}}.")).toBe("Custa R$ 39,90. Antes era R$ 45,00.");
  });

  test("a legenda da foto segue a mesma regra", () => {
    const session = createCatalogSession();
    viewForModel(session, [{ ...CANECA, imageUrls: ["https://img.test/c.jpg"] }]);
    const r = renderCatalogReply(session, "{{p1.foto}}");
    expect(r.ok && r.photos[0].caption).toBe("Caneca\nA partir de R$ 39,90");
  });
});

describe("situação dita duas vezes", () => {
  const show = (availability: "reserved" | "unavailable" | "available", text: string) => {
    const session = createCatalogSession();
    viewForModel(session, [normalizeProduct({ code: "K", name: "Casa Azul", priceCents: 10000, availability })]);
    const r = renderCatalogReply(session, text);
    return r.ok ? r.text : r.reason;
  };
  test.each([
    ["reserved", "{{p1.item}} está reservada no momento.", "Casa Azul por R$ 100,00 está reservada no momento."],
    ["unavailable", "{{p1.item}} — está indisponível no momento.", "Casa Azul por R$ 100,00 — está indisponível no momento."],
    ["reserved", "{{p1.item}}, mas infelizmente está no momento reservado.", "Casa Azul por R$ 100,00, mas infelizmente está no momento reservado."],
    // Situação diferente, negada ou noutra linha: a do marcador fica.
    ["reserved", "{{p1.item}} está indisponível.", "Casa Azul por R$ 100,00 (reservado) está indisponível."],
    ["reserved", "{{p1.item}} não está reservada.", "Casa Azul por R$ 100,00 (reservado) não está reservada."],
    ["reserved", "{{p1.item}}\nestá reservado", "Casa Azul por R$ 100,00 (reservado)\nestá reservado"],
  ] as const)("%s: %s", (availability, text, expected) => expect(show(availability, text)).toBe(expected));
});

describe("nome do item escrito antes do marcador", () => {
  const show = (text: string, extra: Record<string, unknown> = {}) => {
    const session = createCatalogSession();
    viewForModel(session, [normalizeProduct({ code: "PL", name: "Poltrona Linho", priceCents: 42000, ...extra })]);
    const r = renderCatalogReply(session, text);
    return r.ok ? r.text : r.reason;
  };
  test.each([
    ["A Poltrona Linho está saindo por {{p1.item}}.", "A Poltrona Linho está saindo por R$ 420,00."],
    ["A *poltrona linho* sai por *{{p1.item}}*.", "A *poltrona linho* sai por *R$ 420,00*."],
    ["Poltrona Linho custa {{p1.item}}", "Poltrona Linho custa R$ 420,00"],
    // Outro nome, nome pela metade ou sem a ligação de preço: o marcador sai inteiro.
    ["A Cadeira está saindo por {{p1.item}}.", "A Cadeira está saindo por Poltrona Linho por R$ 420,00."],
    ["A SuperPoltrona Linho sai por {{p1.item}}", "A SuperPoltrona Linho sai por Poltrona Linho por R$ 420,00"],
    ["Sobre a Poltrona Linho: {{p1.item}}", "Sobre a Poltrona Linho: Poltrona Linho por R$ 420,00"],
  ])("%s", (text, expected) => expect(show(text)).toBe(expected));

  test("preço anterior e situação continuam; variação só com o nome dela; sem preço fixo a linha fica inteira", () => {
    expect(show("A Poltrona Linho está por {{p1.item}}", { compareAtPriceCents: 50000, availability: "reserved" })).toBe("A Poltrona Linho está por R$ 420,00 (de R$ 500,00) (reservado)");
    const variants = [{ name: "Azul", priceCents: 45000 }];
    expect(show("A Poltrona Linho sai por {{p1.v1.item}}", { variants })).toBe("A Poltrona Linho sai por Poltrona Linho - Azul por R$ 450,00");
    expect(show("Poltrona Linho - Azul sai por {{p1.v1.item}}", { variants })).toBe("Poltrona Linho - Azul sai por R$ 450,00");
    expect(show("A Poltrona Linho sai por {{p1.item}}", { priceMode: "from" })).toContain("Poltrona Linho: A partir de R$ 420,00");
  });
});

describe("frete da empresa dito com outras palavras", () => {
  const KNOWLEDGE = "Loja Exemplo: utensílios e decoração.\nFrete: Centro R$ 15,00; demais bairros da cidade R$ 25,00. Para outras cidades a equipe calcula. Pedido mínimo para entrega: R$ 80,00. Frete grátis acima de R$ 250,00.";
  const say = (text: string, knowledge = KNOWLEDGE) => {
    const session = createCatalogSession();
    viewForModel(session, [normalizeProduct({ code: "MT", name: "Manta Trigo", priceCents: 18000 })]);
    return renderCatalogReply(session, text, { allowedTexts: [knowledge], standingTexts: [knowledge] });
  };

  test.each([
    "Entregamos sim! O frete é R$ 15,00 no Centro ou R$ 25,00 em outros bairros da cidade.",
    "Entregamos! O frete vai de R$ 15,00 a R$ 25,00, conforme o bairro.",
    "O frete é de R$ 15,00 ou R$ 25,00, dependendo do bairro.",
    "Entregamos sim! A entrega custa R$ 15,00 no Centro e R$ 25,00 nos outros bairros.",
    "A taxa de entrega é R$ 15,00 no Centro.",
    "O frete fica em R$ 15,00 se for no Centro e R$ 25,00 nos outros bairros.",
    "Esse CEP é da Bela Vista: o frete é R$ 25,00.",
    "O CEP 01310-930 fica na Avenida Paulista. O frete para lá é R$ 25,00.",
    "Yes, we deliver! Delivery is R$ 15,00 downtown and R$ 25,00 in other neighborhoods.",
    "Sí, entregamos. El envío cuesta R$ 15,00 en el Centro y R$ 25,00 en los demás barrios.",
    "Entregamos sim, com pedido mínimo de R$ 80,00.",
    "O frete é grátis acima de R$ 250,00.",
  ])("passa: %s", (text) => expect(say(text)).toMatchObject({ ok: true }));

  test.each([
    "Sai por R$ 25,00.",
    "O batom custa R$ 15,00.",
    "O frete é R$ 15,00 e o batom é R$ 25,00.",
    "O frete é R$ 15,00 e a manta trigo, R$ 25,00.",
    "O frete no Centro é R$ 25,00.",
    "O frete é R$ 25,00 no Centro.",
    "O frete é R$ 30,00.",
    "O frete é R$ 80,00.",
    "O frete é R$ 250,00.",
    "Entregamos sim! A montagem é R$ 15,00.",
  ])("segue barrado: %s", (text) => expect(say(text)).toMatchObject({ ok: false, reason: "preco_digitado" }));

  test("a dica da refação diz como responder sem o valor", () => {
    expect(catalogRetryHint({ ok: false, reason: "preco_digitado", evidence: "R$ 25,00" })).toContain("sem valor nenhum");
  });
});

test("fechar o pedido: pergunta antes, fecha sem pergunta e não inventa a entrega", () => {
  const block = (shop: boolean) => catalogPromptBlock({ labels: { singular: "Item", plural: "Itens" }, shop, fields: false, sharesQuantity: false });
  const rule = block(true).split("\n").find((line) => line.startsWith("FECHAR O PEDIDO"))!;
  expect(rule).toContain("antes de fechar, pergunte o que falta (entrega ou retirada, pagamento)");
  expect(rule).toContain("a mensagem de fechamento não faz pergunta");
  expect(rule).toContain('"a combinar com a equipe", nunca "sem entrega"');
  expect(rule).toContain('"quero marcar" não é fechamento');
  expect(block(false)).not.toMatch(/antes de fechar, pergunte|a mensagem de fechamento/);
});

describe("dinheiro no cadastro não chega ao modelo", () => {
  test.each([
    ["Aceita permuta até 390 mil", "Aceita permuta até [valor]"],
    ["Sinal de 50% ou 1,2 milhão", "Sinal de 50% ou [valor]"],
    ["R$ 1,2 milhão", "[valor]"],
    ["Custou $ 500 na época", "Custou [valor] na época"],
    ["USD 500", "[valor]"],
    ["500 BRL", "[valor]"],
    ["multa de 300 euros", "multa de [valor]"],
    ["£ 40", "[valor]"],
    ["de R$ 100 a 200", "de [valor]"],
    ["de 300 a 400 mil", "de [valor]"],
    ["1 milhão e 200 mil à vista", "[valor] à vista"],
    ["cinquenta reais", "[valor]"],
    ["R$ 5 e R$ 50", "[valor] e [valor]"],
    ["390 mil reais", "[valor]"],
  ])("%s", (text, expected) => expect(stripMoney(text)).toBe(expected));

  test.each(["sinal de 1.500", "entrada 500", "caução: 3 aluguéis de 2100", "taxa de 150k", "vendo por 390k"])("cobrança sem moeda some: %s", (text) => {
    expect(stripMoney(text)).toContain("[valor]");
    expect(stripMoney(text)).not.toMatch(/\d{3}/);
  });

  test.each([
    "TV 4K 55 polegadas", "2 mil panfletos em papel 90 g", "tiragem: 10 mil", "50 mil km rodados", "Bateria de 5 mil mAh", "1 milhão de clientes",
    "Rua das Flores, 1500, CEP 01310-930", "(11) 98765-4321", "Entrega em 25/12/2026", "80 x 75 cm", "Entrada 220V", "entrada 110/220", "Ouro 18k",
    "corrida 10k", "12 mil BTUs", "500 ml", "Entrada 2026", "3 quartos e 2 vagas", "Taxa de 5%", "tela de 128k cores", "garantia de 50 mil",
    "Entrada de 100 pessoas",
  ])("não mutila: %s", (text) => expect(stripMoney(text)).toBe(text));

  test("rótulo, atributo, variação, marca, categoria e unidade em milhar", () => {
    const session = createCatalogSession();
    session.view = {
      ...session.view,
      fields: [
        { key: "taxa", label: "Taxa extra (R$ 77)", type: "text", order: 1 },
        { key: "taxa2", label: "Taxa extra (R$ 88)", type: "text", order: 2 },
        { key: "tiragem", label: "Tiragem", type: "text", order: 3 },
        { key: "avaliacao", label: "Avaliação do imóvel", type: "number", unit: "mil reais", order: 4 },
      ],
    };
    const item = {
      ...normalizeProduct({
        code: "X", name: "Casa Sol", priceCents: 10000, brand: "R$ 1,99", category: "Até R$ 100",
        variants: [{ name: "P R$ 55" }, { name: "P R$ 75" }, { name: "Azul" }], attributes: [{ name: "Taxa R$ 9", value: "300 euros" }],
      }),
      fields: { taxa: "sim", taxa2: "não", tiragem: "2 mil", avaliacao: 390 },
    };
    const [view] = viewForModel(session, [item]);
    expect(view).toMatchObject({
      marca: "[valor]", categoria: "Até [valor]", atributos: { "Taxa [valor]": "[valor]" },
      campos: { "Taxa extra ([valor]) (opção 1)": "sim", "Taxa extra ([valor]) (opção 2)": "não", Tiragem: "2 mil", "Avaliação do imóvel": "{{p1.campo.avaliacao}}" },
    });
    expect((view.variacoes as { nome: string }[]).map((v) => v.nome)).toEqual(["P (opção 1)", "P (opção 2)", "Azul"]);
    expect(JSON.stringify(view)).not.toMatch(/R\$|55|75|77|88|390|300|1,99/);
    // O cliente continua vendo o cadastro, e a escolha do modelo volta para a variação certa.
    expect(variantFromModel(item, "p (opção 2)")).toBe("P R$ 75");
    expect(variantFromModel(item, "P")).toBeNull();
    expect(variantFromModel(item, "Azul")).toBe("Azul");
    expect(renderCatalogReply(session, "A avaliação do imóvel é R$ 390.000,00")).toMatchObject({ ok: true });
    expect(renderCatalogReply(session, "A avaliação do imóvel é R$ 390,00")).toMatchObject({ ok: false });
  });
});
