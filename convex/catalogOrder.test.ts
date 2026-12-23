/// <reference types="vite/client" />
/** Pedido do atendente: o sistema escolhe o preço, multiplica, soma e escreve o resumo. */
import { describe, expect, test } from "vitest";
import { normalizeProduct } from "./lib/catalog";
import { createCatalogSession, renderCatalogReply } from "./lib/catalogAi";
import { composeOrder, mergeOrder, offerOrigins, parseOrderArgs, snapshotItems, type OrderLine } from "./lib/catalogOrder";

const CERA = normalizeProduct({ code: "C1", name: "Cera Confete 250g", priceCents: 2330 });
const LENCO = normalizeProduct({ code: "L1", name: "Lenço Depilatório", priceCents: 1390 });
const ESMALTE = normalizeProduct({
  code: "E1",
  name: "Esmalte",
  priceCents: 550,
  variants: [{ name: "Vermelho" }, { name: "Rosa Claro", priceCents: 600 }, { name: "Rosa Escuro" }, { name: "Preto", availability: "unavailable" }],
});
const GEL = normalizeProduct({ code: "G1", name: "Gel Pós", priceCents: 3300, availability: "unavailable" });

const compose = (lines: OrderLine[], delivery = false) => composeOrder(createCatalogSession(), lines, { delivery });
const textOf = (r: ReturnType<typeof compose>) => (r.ok ? r.order.text : r.problems.join(" | "));

describe("lib/catalogOrder", () => {
  test("multiplica, soma e escreve o resumo", () => {
    const r = compose([{ product: CERA, quantity: 2 }, { product: LENCO, quantity: 1 }]);
    expect(textOf(r)).toBe(
      "Seu pedido:\n2x Cera Confete 250g (R$ 23,30 cada): R$ 46,60\n1x Lenço Depilatório: R$ 13,90\nTotal dos produtos: R$ 60,50",
    );
    expect(r.ok && r.order.used.map((u) => u.priceCents)).toEqual([2330, 1390]);
  });

  test("com entrega, o frete fica fora da soma; item repetido é somado numa linha", () => {
    const r = compose([{ product: LENCO, quantity: 1 }, { product: LENCO, quantity: 2 }], true);
    expect(textOf(r)).toBe(
      "Seu pedido:\n3x Lenço Depilatório (R$ 13,90 cada): R$ 41,70\nTotal dos produtos: R$ 41,70\nFrete: a combinar",
    );
  });

  test("variação: usa o preço dela; sem escolha ou com escolha ambígua não há total", () => {
    expect(textOf(compose([{ product: ESMALTE, variant: "rosa claro", quantity: 2 }]))).toContain("2x Esmalte - Rosa Claro (R$ 6,00 cada): R$ 12,00");
    expect(textOf(compose([{ product: ESMALTE, variant: "verm", quantity: 1 }]))).toContain("Total dos produtos: R$ 5,50");
    for (const variant of [undefined, "rosa", "azul"]) {
      const r = compose([{ product: CERA, quantity: 1 }, { product: ESMALTE, variant, quantity: 1 }]);
      expect(r.ok, String(variant)).toBe(false);
      expect(textOf(r)).toContain("pergunte qual variação");
    }
  });

  test("indisponível fica de fora e é avisado; só indisponíveis não gera pedido", () => {
    const r = compose([{ product: CERA, quantity: 1 }, { product: GEL, quantity: 1 }, { product: ESMALTE, variant: "Preto", quantity: 1 }]);
    expect(textOf(r)).toContain("Total dos produtos: R$ 23,30\nNão entrou (indisponível): Gel Pós, Esmalte - Preto");
    expect(compose([{ product: GEL, quantity: 1 }]).ok).toBe(false);
  });

  test("quantidade inválida não gera total", () => {
    for (const quantity of [0, -1, 1.5, Number.NaN, 5000]) {
      expect(compose([{ product: CERA, quantity }]).ok, String(quantity)).toBe(false);
    }
  });

  test("argumentos do modelo", () => {
    expect(parseOrderArgs('{"itens":[{"produto":"Cera","quantidade":"2"}],"entrega":true}')).toEqual({
      action: "definir",
      items: [{ produto: "Cera", quantidade: 2 }],
      delivery: true,
    });
    expect(parseOrderArgs("{}")).toEqual({ action: "ver", items: [] });
    expect(parseOrderArgs('{"acao":"limpar","itens":[{"produto":"x"}]}')).toEqual({ action: "limpar", items: [] });
    for (const raw of ["x", '{"acao":"apagar"}', '{"acao":"adicionar","itens":[]}', '{"itens":[{"quantidade":1}]}', '{"itens":"cera"}']) {
      expect(parseOrderArgs(raw), raw).toBeNull();
    }
  });

  test("quantidade ausente vale 1 (em remover, sai tudo); a inválida segue como veio, para ser recusada", () => {
    const parsed = (acao: string, item: object) => parseOrderArgs(JSON.stringify({ acao, itens: [{ produto: "Cera", ...item }] }))!.items[0];
    for (const acao of ["adicionar", "definir"]) {
      for (const item of [{}, { quantidade: null }]) expect(parsed(acao, item)).toEqual({ produto: "Cera", quantidade: 1, assumida: true });
      for (const quantidade of [0, -1, 1.5, 5000]) {
        expect(parsed(acao, { quantidade })).toEqual({ produto: "Cera", quantidade });
        expect(mergeOrder([], acao as "adicionar", [{ product: CERA, quantity: quantidade }])).toEqual({ ok: false, problems: ["Cera Confete 250g: pergunte a quantidade."] });
      }
      expect(parsed(acao, { quantidade: "muitas" }).quantidade).toBeNaN();
    }
    expect(parsed("remover", {})).toEqual({ produto: "Cera", quantidade: Number.NaN });
  });

  const TABLE = "1x Cera Confete 250g: R$ 23,30\nTotal dos produtos: R$ 23,30";
  test.each([
    ["Seu pedido:\n\n{{pedido}}", `Seu pedido:\n${TABLE}`],
    ["Pronto!\n\n*Aqui está o seu pedido:*\n{{pedido}}\n\nCerto?", `Pronto!\n\nSeu pedido:\n${TABLE}\n\nCerto?`],
    ["Pedido:\n{{pedido}}", `Seu pedido:\n${TABLE}`],
    ["Seu pedido ficou assim: {{pedido}}", `Seu pedido:\n${TABLE}`],
    ["Anotado! Seu pedido:\n\n{{pedido}}", `Anotado!\n\nSeu pedido:\n${TABLE}`],
    // Sem o marcador vale o mesmo.
    ["Seu pedido:\n\nMais alguma coisa?", `Seu pedido:\n${TABLE}\n\nMais alguma coisa?`],
    // Mais que um título: a frase do modelo fica.
    ["Anotei seu pedido:\n\n{{pedido}}", `Anotei seu pedido:\n\n${TABLE}`],
    ["Já passei seu pedido pra equipe:\n\n{{pedido}}", `Já passei seu pedido pra equipe:\n\nSeu pedido:\n${TABLE}`],
  ])("o título do resumo não sai duas vezes: %j", (template, expected) => {
    const session = createCatalogSession();
    const composed = composeOrder(session, [{ product: CERA, quantity: 1 }]);
    if (!composed.ok) throw new Error("sem pedido");
    session.order = composed.order;
    const r = renderCatalogReply(session, template);
    expect(r.ok && r.text).toBe(expected);
  });

  test("o resumo entra no marcador, ou antes do último bloco se o modelo esquecer", () => {
    const session = createCatalogSession();
    const composed = composeOrder(session, [{ product: CERA, quantity: 1 }]);
    if (!composed.ok) throw new Error("sem pedido");
    session.order = composed.order;
    const marked = renderCatalogReply(session, "Anotado:\n\n{{pedido}}\n\nEstá certo?");
    expect(marked.ok && marked.text).toBe(`Anotado:\n\n${composed.order.text}\n\nEstá certo?`);
    expect(marked.ok && marked.used).toHaveLength(1);
    const forgotten = renderCatalogReply(session, "Anotado.\n\nEstá certo?");
    expect(forgotten.ok && forgotten.text).toBe(`Anotado.\n\n${composed.order.text}\n\nEstá certo?`);
    expect(renderCatalogReply(session, "Total R$ 23,30\n\n{{pedido}}").ok).toBe(false);
    expect(renderCatalogReply(createCatalogSession(), "{{pedido}}").ok).toBe(false);
    const single = renderCatalogReply(session, "Anotei.");
    expect(single.ok && single.text).toBe(`Anotei.\n\n${composed.order.text}`);
  });
});

describe("pedido guardado", () => {
  const base = [{ code: "C1", quantity: 2 }, { code: "L1", quantity: 1 }];
  const items = (r: ReturnType<typeof mergeOrder>) => (r.ok ? r.items : r.problems.join(" | "));

  test("adicionar soma; remover tira parte ou o item todo; ver e limpar", () => {
    expect(items(mergeOrder(base, "adicionar", [{ product: CERA, quantity: 1 }]))).toEqual([{ code: "C1", quantity: 3 }, base[1]]);
    expect(items(mergeOrder(base, "remover", [{ product: CERA, quantity: 1 }]))).toEqual([{ code: "C1", quantity: 1 }, base[1]]);
    expect(items(mergeOrder(base, "remover", [{ product: CERA, quantity: Number.NaN }]))).toEqual([base[1]]);
    expect(items(mergeOrder(base, "ver", []))).toBe(base);
    expect(items(mergeOrder(base, "limpar", []))).toEqual([]);
    expect(items(mergeOrder([base[1]], "remover", [{ product: CERA, quantity: 1 }]))).toContain("não está no pedido");
  });

  test("lista inteira reenviada como adicionar não dobra o pedido", () => {
    const resent = [{ product: CERA, quantity: 2 }, { product: LENCO, quantity: 1 }];
    expect(items(mergeOrder(base, "adicionar", resent))).toEqual(base);
    expect(items(mergeOrder([base[0]], "adicionar", [{ product: CERA, quantity: 2 }]))).toEqual([{ code: "C1", quantity: 4 }]);
  });

  test("variação em dúvida não muda o pedido", () => {
    expect(mergeOrder(base, "adicionar", [{ product: ESMALTE, quantity: 1 }]).ok).toBe(false);
    const two = [{ code: "E1", variant: "Rosa Claro", quantity: 1 }, { code: "E1", variant: "Vermelho", quantity: 1 }];
    expect(mergeOrder(two, "remover", [{ product: ESMALTE, quantity: 1 }]).ok).toBe(false);
    expect(items(mergeOrder(two, "remover", [{ product: ESMALTE, variant: "vermelho", quantity: 1 }]))).toEqual([two[0]]);
  });
});

describe("foto do item (nome e preço do momento)", () => {
  test("grava nome e preço unitário por produto e variação; indisponível fica só com o nome", () => {
    const lines: OrderLine[] = [
      { product: ESMALTE, variant: "Rosa Claro", quantity: 2 },
      { product: ESMALTE, variant: "Vermelho", quantity: 1 },
      { product: GEL, quantity: 1 },
    ];
    const r = compose(lines);
    if (!r.ok) throw new Error(r.problems.join(" | "));
    const saved = [
      { code: "E1", variant: "Rosa Claro", quantity: 2 },
      { code: "E1", variant: "Vermelho", quantity: 1 },
      { code: "G1", quantity: 1, name: "velho", unitPriceCents: 1 },
    ];
    const products = new Map([ESMALTE, GEL].map((p) => [p.code, p]));
    expect(snapshotItems(saved, r.order.used, products)).toEqual([
      { code: "E1", variant: "Rosa Claro", quantity: 2, name: "Esmalte", unitPriceCents: 600 },
      { code: "E1", variant: "Vermelho", quantity: 1, name: "Esmalte", unitPriceCents: 550 },
      // Indisponível não entrou na soma: sem preço, e a foto antiga não sobrevive.
      { code: "G1", quantity: 1, name: "Gel Pós" },
    ]);
  });

  test("a foto não muda a chave do pedido: adicionar soma no mesmo item", () => {
    const withSnapshot = [{ code: "C1", quantity: 2, name: "Cera Confete 250g", unitPriceCents: 2330 }];
    const merged = mergeOrder(withSnapshot, "adicionar", [{ product: CERA, quantity: 1 }]);
    expect(merged.ok && merged.items.map((i) => [i.code, i.quantity])).toEqual([["C1", 3]]);
  });

  test("origem do item: recomendação vence combinação e uma vez marcada fica", () => {
    const origins = offerOrigins([
      { code: "C1", origin: "recommendation" }, { code: "C1", origin: "pairing" }, { code: "L1", origin: "recommendation" }, { code: "E1", origin: "pairing" },
    ]);
    expect(Object.fromEntries(origins)).toEqual({ C1: "recommendation", L1: "recommendation", E1: "pairing" });
    const r = compose([{ product: CERA, quantity: 1 }, { product: LENCO, quantity: 1 }]);
    if (!r.ok) throw new Error("pedido");
    const items = snapshotItems(
      [{ code: "C1", quantity: 1, origin: "pairing" }, { code: "L1", quantity: 1 }],
      r.order.used,
      new Map([CERA, LENCO].map((p) => [p.code, p])),
      new Map([["L1", "recommendation"]]),
    );
    expect(items.map((i) => [i.code, i.origin])).toEqual([["C1", "pairing"], ["L1", "recommendation"]]);
  });
});

describe("preço com vigência no pedido", () => {
  const item = normalizeProduct({ code: "V1", name: "Curso Azul", priceCents: 10000 });
  const scheduled = { ...item, scheduledPrices: [{ priceCents: 8000, startsAt: 1000, endsAt: 2000 }] };

  test.each([
    [1999, 8000],
    [2000, 10000],
  ])("total e preço unitário guardado seguem o instante do turno (%i)", (now, unit) => {
    const composed = composeOrder(createCatalogSession(now), [{ product: scheduled, quantity: 2 }]);
    expect(composed.ok && composed.order.totalCents).toBe(2 * unit);
    const saved = snapshotItems([{ code: "V1", quantity: 2 }], composed.ok ? composed.order.used : [], new Map());
    expect(saved[0].unitPriceCents).toBe(unit);
  });
});
