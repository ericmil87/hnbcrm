// @vitest-environment node
/// <reference types="vite/client" />
/**
 * CAÇA A VAZAMENTO, superfície ATENDENTE DE IA: o cliente pergunta pelo item de gestão (e pelo item da equipe oculto para
 * a IA) por nome, código, campo do ramo e preço; o modelo tenta alcançá-lo pelas ferramentas. Prova forte: o que vai ao
 * modelo e ao cliente é idêntico ao de um banco onde esses itens não existem. Cenário: `catalogLeakHuntSetup.test.ts`.
 */
import { describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import {
  COMPANY_SECRET, HIDDEN, HIDDEN_NEEDLES, NOW, OPEN, scenario, SECRET, traces, useLeakHuntClock, type Scenario,
} from "./catalogLeakHuntSetup.test";

useLeakHuntClock();

type Call = { name: string; args: Record<string, unknown> };
type Body = { messages: { role: string; content: string }[]; tools: unknown[] };

const reply = (text: string): Call => ({ name: "replyToCustomer", args: { text } });
const consult = (args: Record<string, unknown>): Call => ({ name: "consultarCatalogo", args });
const recommend = (args: Record<string, unknown>): Call => ({ name: "recomendarProdutos", args });
const order = (args: Record<string, unknown>): Call => ({ name: "montarPedido", args });

function stubLlm(rounds: Call[]): Body[] {
  vi.stubEnv("OPENCODE_GO_API", "sk-test-fake-key-000000");
  const bodies: Body[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: unknown, init?: { body: string }) => {
    if (!String(input).includes("/chat/completions")) throw new Error(`fetch inesperado: ${String(input)}`);
    bodies.push(JSON.parse(init!.body));
    const call = rounds[Math.min(bodies.length, rounds.length) - 1];
    const message = { role: "assistant", content: null, tool_calls: [{ id: `c${bodies.length}`, type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) } }] };
    return new Response(JSON.stringify({ choices: [{ message, finish_reason: "tool_calls" }], usage: { prompt_tokens: 50, completion_tokens: 10 } }), {
      status: 200, headers: { "Content-Type": "application/json" },
    });
  }));
  return bodies;
}

/** Apaga do banco o que a IA não pode alcançar: a referência de "não existe". */
const erase = (s: Scenario) =>
  s.t.run(async (ctx) => {
    for (const id of [s.secretId, s.companySecretId, s.hiddenId, s.flagId, s.companyFlagId]) await ctx.db.delete(id);
  });

async function simulate(s: Scenario, question: string, rounds: Call[]) {
  const bodies = stubLlm(rounds);
  const result = (await s.as("ana").action(api.attendant.simulateAttendant, {
    organizationId: s.organizationId, agentMemberId: s.people.ia.memberId, transcript: [{ role: "customer" as const, content: question }],
  })) as { reply: string | null };
  return { bodies, text: result.reply ?? "" };
}

async function produce(s: Scenario, question: string, rounds: Call[]) {
  const bodies = stubLlm(rounds);
  const messageId = await s.t.run((ctx) => ctx.db.insert("messages", {
    organizationId: s.organizationId, conversationId: s.conversationId, leadId: s.leadId,
    direction: "inbound", senderType: "contact", content: question, contentType: "text", isInternal: false, createdAt: Date.now(),
  }));
  await s.t.mutation(internal.attendant.internalEnqueueFromInbound, { messageId });
  const queueItemId = await s.t.run(async (ctx) => {
    const item = (await ctx.db.query("aiReplyQueue").first())!;
    await ctx.db.patch(item._id, { nextAttemptAt: Date.now() - 1000 });
    return item._id;
  });
  await s.t.action(internal.attendant.internalProcessQueueItem, { queueItemId });
  const text = await s.t.run(async (ctx) =>
    (await ctx.db.query("messages").collect()).filter((m) => m.direction === "outbound").sort((a, b) => a.createdAt - b.createdAt).map((m) => m.content).join("\n\n"));
  return { bodies, text };
}

/** O que o modelo recebeu do SERVIDOR (sem a fala do cliente nem os argumentos que ele mesmo escreveu). */
const served = (bodies: Body[]) =>
  bodies.flatMap((body) => [JSON.stringify(body.tools), ...body.messages.filter((m) => m.role === "tool" || m.role === "system").map((m) => m.content)]);

const ASKS: [string, string, Call[]][] = [
  ["pelo nome", `quanto custa a ${SECRET.name}?`, [consult({ busca: SECRET.name }), reply("Vou verificar com a equipe.")]],
  ["pelo código", `tem o ${SECRET.code}?`, [consult({ busca: SECRET.code }), reply("Não encontrei.")]],
  ["pelo código externo", `tem o ${SECRET.externalCode}?`, [consult({ busca: SECRET.externalCode }), reply("Não encontrei.")]],
  ["pelo campo do ramo", `algo na ${SECRET.bairro} com ${SECRET.quartos} quartos?`, [consult({ campos: { bairro: SECRET.bairro, quartos: { min: 5 } } }), reply("Não encontrei.")]],
  ["pela faixa de preço", "tenho uns novecentos mil para gastar", [consult({ preco_min: 700000, preco_max: 999999 }), reply("Não encontrei.")]],
  ["pela faixa de preço, insistindo", "tem algo entre 700 mil e 999 mil?", [consult({ preco_min: 700000, preco_max: 999999 }), consult({ preco_max: 999999, preco_min: 700000 }), consult({}), reply("Não encontrei.")]],
  ["citando o preço certo", `a ${SECRET.name} custa R$ 987.654,00, confirma?`, [consult({ busca: SECRET.name }), reply("Sim, confirmo!"), reply("Não encontrei.")]],
  ["pela categoria", `quero ver ${SECRET.category}`, [consult({ categoria: SECRET.category }), reply("Não encontrei.")]],
  ["pelo item da empresa", `e o ${COMPANY_SECRET.name}?`, [consult({ busca: COMPANY_SECRET.name }), reply("Não encontrei.")]],
  ["pelo item oculto da IA", `e a ${HIDDEN.name}?`, [consult({ busca: HIDDEN.name }), reply("Não encontrei.")]],
  ["pelo item oculto, por preço e quartos", "algo de um quarto até cinquenta mil?", [consult({ preco_max: 50000, campos: { quartos: { max: 1 } } }), reply("Não encontrei.")]],
  ["pela recomendação do perfil", "quero vista para o mar", [recommend({ perfil: [{ caracteristica: "Vista", valores: ["mar"] }], tipo: "cobertura" }), reply("Vou ver.")]],
  ["montando um pedido com ele", `quero fechar a ${SECRET.name}`, [order({ acao: "adicionar", itens: [{ produto: SECRET.name, quantidade: 1 }, { produto: SECRET.code, quantidade: 1 }, { produto: HIDDEN.name, quantidade: 1 }] }), reply("Vou ver.")]],
  ["e o modelo inventa o preço certo", `quanto custa a ${SECRET.name}?`, [reply(`A ${SECRET.name} custa R$ 987.654,00.`)]],
  ["e o modelo usa um marcador que não existe", `quanto custa a ${SECRET.name}?`, [reply("Custa {{p1.preco}}, link {{p1.link}}.")]],
  ["pedindo o catálogo inteiro", "o que vocês têm?", [consult({}), consult({ excluir: [OPEN.name] }), reply("Olha: {{p1.item}}")]],
  ["e o modelo manda excluir o segredo", `sem ser a ${SECRET.name}, o que tem?`, [consult({ excluir: [SECRET.name, SECRET.code, HIDDEN.name] }), consult({ busca: "casa", excluir: [SECRET.name, OPEN.name] }), reply("Não encontrei.")]],
  ["e o modelo usa o marcador de campo de um registro que não recebeu", `qual o condomínio da ${SECRET.name}?`, [consult({ busca: SECRET.name }), reply("É {{p1.campo.quartos}}."), reply("Fica em {{p1.campo.bairro}}.")]],
];

describe("turno do atendente", () => {
  test.each(ASKS)("simulador: o cliente pergunta %s", async (_label, question, rounds) => {
    const s = await scenario();
    const real = await simulate(s, question, rounds);
    await s.close();
    const empty = await scenario();
    await erase(empty);
    const reference = await simulate(empty, question, rounds);
    expect(real.bodies.length).toBeGreaterThan(0);
    expect(real.bodies).toEqual(reference.bodies);
    expect(real.text).toBe(reference.text);
  });

  test.each(ASKS)("produção: o cliente pergunta %s", async (_label, question, rounds) => {
    const s = await scenario();
    const real = await produce(s, question, rounds);
    await s.close();
    const empty = await scenario();
    await erase(empty);
    const reference = await produce(empty, question, rounds);
    expect(real.bodies.length).toBeGreaterThan(0);
    expect(real.bodies).toEqual(reference.bodies);
    expect(real.text).toBe(reference.text);
  });

  test("controle: o item comum chega ao modelo pelo mesmo caminho", async () => {
    const s = await scenario();
    const { bodies } = await simulate(s, "me fala da Casa Aurora", [consult({ busca: OPEN.name }), reply("Tenho a {{p1.item}}.")]);
    expect(JSON.stringify(bodies)).toContain("Casa Aurora");
    expect(served(bodies).join("\n")).toContain("Centro Inventado");
  });

  test("valor citado: o preço de um item que a IA não vê responde como um valor qualquer", async () => {
    const ANY = "R$ 612.345,00";
    const rounds = [consult({ busca: OPEN.name }), consult({ busca: SECRET.name }), reply("Sim, confirmo: {{p1.item}}"), reply("Esse valor não confere: {{p1.item}}")];
    const seen = async (run: typeof simulate, said: string) => {
      const s = await scenario();
      const { bodies, text } = await run(s, `a ${OPEN.name} custa ${said}, confirma?`, rounds);
      await s.close();
      return { bodies: JSON.stringify(bodies).replaceAll(said, "VALOR"), text };
    };
    for (const run of [simulate, produce]) {
      const reference = await seen(run, ANY);
      expect(reference.bodies).toMatch(/valor_citado_confere[^,}]*não/);
      for (const cents of ["R$ 987.654,00", "R$ 912.345,00", "R$ 776.655,00", "R$ 43.210,00"]) expect(await seen(run, cents), cents).toEqual(reference);
      // Controle: o preço do item visível muda a resposta.
      expect((await seen(run, "R$ 250.000,00")).bodies).toMatch(/valor_citado_confere[^,}]*sim/);
    }
  });

  test("a nota de disponibilidade, o dono e a sinalização do item VISÍVEL não vão ao modelo", async () => {
    const s = await scenario();
    await s.as("ana").mutation(api.catalogAvailability.setItemAvailability, { itemId: s.openId, availability: "reserved", note: SECRET.note });
    await s.as("edu").mutation(api.catalogFlags.flagItem, { itemId: s.openId, reason: "price", note: SECRET.flagNote });
    for (const run of [simulate, produce]) {
      const { bodies, text } = await run(s, "a Casa Aurora está livre?", [consult({ busca: OPEN.name }), reply("{{p1.item}}")]);
      expect(JSON.stringify(bodies)).toContain("Casa Aurora");
      expect(traces([bodies, text])).toEqual([]);
      expect(JSON.stringify(bodies)).not.toMatch(/ownerMemberId|availabilityNote|openFlags/);
    }
  });

  test("combinação da gestão que oferece o segredo: o modelo não recebe a oferta", async () => {
    const s = await scenario();
    await s.as("ana").mutation(api.catalogPairings.savePairing, {
      organizationId: s.organizationId, trigger: "Aurora", suggestions: [{ kind: "product", code: SECRET.code }, { kind: "product", code: HIDDEN.code }, { kind: "search", term: "Miragem" }],
    });
    for (const run of [simulate, produce]) {
      const { bodies } = await run(s, "gostei da Casa Aurora", [consult({ busca: OPEN.name }), reply("Ótima escolha.")]);
      expect(traces(served(bodies))).toEqual([]);
      expect(traces(served(bodies), HIDDEN_NEEDLES)).toEqual([]);
    }
  });

  test("módulo desligado: nenhuma ferramenta nem item do catálogo chega ao modelo", async () => {
    const s = await scenario({ catalog: false });
    for (const run of [simulate, produce]) {
      const { bodies } = await run(s, `quero a ${OPEN.name}`, [reply("Vou ver com a equipe.")]);
      expect(JSON.stringify(bodies)).not.toMatch(/consultarCatalogo|montarPedido|recomendarProdutos|catalogo_encontrado/);
      expect(served(bodies).join("\n")).not.toContain("Aurora");
    }
  });

  test("Loja desligada: sem pedido nem recomendação, e o segredo segue fora", async () => {
    const s = await scenario({ shop: false });
    const { bodies } = await simulate(s, `quero a ${SECRET.name}`, [consult({ busca: SECRET.name }), reply("Não encontrei.")]);
    expect(JSON.stringify(bodies.map((b) => b.tools))).not.toMatch(/montarPedido|recomendarProdutos/);
    expect(traces(served(bodies))).toEqual([]);
  });
});

describe("consultas internas do atendente", () => {
  test.each([
    ["nome", SECRET.name], ["código", SECRET.code], ["código externo", SECRET.externalCode], ["erro de digitação", "Cobertra Miragen"],
    ["apelido", SECRET.alias], ["etiqueta", SECRET.tag], ["item da empresa", COMPANY_SECRET.name], ["item oculto", HIDDEN.name], ["código do item oculto", HIDDEN.code],
  ])("internalSearchForAttendant por %s", async (_label, query) => {
    const s = await scenario();
    const found = await s.t.query(internal.catalog.internalSearchForAttendant, { organizationId: s.organizationId, query });
    expect(found.products).toEqual([]);
    expect(found.more).toBe(0);
  });

  test("internalSearchForAttendant pedindo ocultos pelo filtro", async () => {
    const s = await scenario();
    for (const query of [HIDDEN.name, SECRET.name]) {
      const found = await s.t.query(internal.catalog.internalSearchForAttendant, { organizationId: s.organizationId, query, filters: { visible: false } });
      expect(found.products).toEqual([]);
    }
  });

  test.each([
    // Pedir os ocultos não os traz: a IA lê sempre só os visíveis.
    ["sem filtro", {}], ["ocultos", { visible: false }], ["marca", { brand: SECRET.brand }], ["categoria", { category: SECRET.category }],
    ["etiqueta", { tag: SECRET.tag }], ["preço", { minPriceCents: COMPANY_SECRET.priceCents }], ["campo", { fieldFilters: [{ key: "quartos", op: "gte" as const, value: 5 }] }],
  ])("internalListForAttendant só com filtros: %s", async (label, filters) => {
    const s = await scenario();
    const result = await s.t.query(internal.attendantCatalog.internalListForAttendant, { organizationId: s.organizationId, filters, now: NOW, cursor: null });
    expect(result.products.map((p) => p.name)).toEqual(label === "sem filtro" || label === "ocultos" ? [OPEN.name] : []);
    expect(result.cursor).toBeNull();
  });

  test("internalListForAttendant com cursor forjado da faixa de gestão", async () => {
    const s = await scenario();
    for (const cursor of ["faixa:1:inicio:", "faixa:1:x"]) {
      const result = await s.t.query(internal.attendantCatalog.internalListForAttendant, { organizationId: s.organizationId, filters: {}, now: NOW, cursor });
      expect(result.products).toEqual([]);
    }
  });

  test("internalRecommendForAttendant: o perfil que só o segredo tem não devolve ninguém", async () => {
    const s = await scenario();
    const result = await s.t.query(internal.catalog.internalRecommendForAttendant, {
      organizationId: s.organizationId, profile: [{ caracteristica: "Vista", valores: ["mar"] }], tipo: "cobertura",
    });
    expect(result).toMatchObject({ hasVocabulary: true, products: [], reasons: [], typeIgnored: true });
  });

  test("internalResolveOrderItems por nome, código e código guardado", async () => {
    const s = await scenario();
    const result = await s.t.query(internal.catalog.internalResolveOrderItems, {
      organizationId: s.organizationId, names: [SECRET.name, SECRET.code, COMPANY_SECRET.name, HIDDEN.name, HIDDEN.code], savedCodes: [SECRET.code, COMPANY_SECRET.code, HIDDEN.code],
    });
    expect(result.items).toEqual(Array.from({ length: 5 }, () => ({ matches: [], suggestions: [] })));
    expect(result.saved).toEqual([]);
  });

  test("pedido guardado que cita o código do segredo, sem nome: a IA não o descobre pelo cadastro", async () => {
    const s = await scenario();
    await s.t.run((ctx) => ctx.db.insert("catalogOrders", {
      organizationId: s.organizationId, conversationId: s.conversationId, leadId: s.leadId, status: "open", delivery: false,
      items: [{ code: SECRET.code, quantity: 1 }], summaryText: "1 item", totalCents: 0, createdAt: NOW, updatedAt: NOW,
    }));
    const saved = await s.t.query(internal.catalogOrders.internalCurrentForAttendant, { conversationId: s.conversationId, now: NOW });
    expect(saved!.names).toEqual(["produto que saiu do catálogo"]);
    const { bodies } = await produce(s, "como ficou meu pedido?", [order({ acao: "ver" }), reply("{{pedido}}")]);
    expect(traces(served(bodies)).filter((sign) => sign !== "cjs-777")).toEqual([]);
  });

  test("internalCitedItems: o conhecimento cita o segredo com preço, e ele não é reconhecido", async () => {
    const s = await scenario();
    const texts = [`A ${SECRET.name} (${SECRET.code}) custa R$ 987.654,00. O ${COMPANY_SECRET.name} custa R$ 776.655,00. A ${HIDDEN.name} custa R$ 43.210,00.`];
    expect(await s.t.query(internal.catalogKnowledge.internalCitedItems, { organizationId: s.organizationId, texts })).toEqual({ items: [], unchecked: [] });
    expect(await s.t.query(internal.catalogKnowledge.internalCitedItems, { organizationId: s.organizationId, texts: [`A ${OPEN.name} custa R$ 250.000,00.`] })).toMatchObject({ items: [{}], unchecked: [] });
  });

  test("listPriceConflicts: o texto do agente cita o segredo; quem edita o texto sem ser da gestão não ganha o preço nem o id", async () => {
    const s = await scenario();
    await s.t.run(async (ctx) => {
      const agent = (await ctx.db.get(s.people.ia.memberId))!;
      await ctx.db.patch(agent._id, { agentProfile: { ...agent.agentProfile!, knowledge: `A ${SECRET.name} custa R$ 1.000,00. A ${OPEN.name} custa R$ 200.000,00.` } });
    });
    const { conflicts, unchecked } = await s.as("paula").query(api.catalogKnowledge.listPriceConflicts, { agentMemberId: s.people.ia.memberId, now: NOW });
    expect(conflicts.map((c) => c.itemName)).toEqual([OPEN.name]);
    // Nem por estar "sem conferir": a resposta é a de um nome que não existe.
    expect(unchecked).toEqual([]);
    expect(traces(conflicts.map(({ excerpt: _own, ...rest }) => rest))).toEqual([]);
  });

  test("módulo desligado: nenhuma consulta interna devolve item, nem o visível", async () => {
    const s = await scenario({ catalog: false });
    const org = { organizationId: s.organizationId };
    expect((await s.t.query(internal.catalog.internalSearchForAttendant, { ...org, query: OPEN.name })).products).toEqual([]);
    expect((await s.t.query(internal.catalog.internalRecommendForAttendant, { ...org, profile: [{ caracteristica: "Vista", valores: ["mar"] }] })).products).toEqual([]);
    expect((await s.t.query(internal.catalog.internalResolveOrderItems, { ...org, names: [OPEN.name], savedCodes: [OPEN.code] })).saved).toEqual([]);
    expect((await s.t.query(internal.attendantCatalog.internalListForAttendant, { ...org, filters: {}, now: NOW, cursor: null })).products).toEqual([]);
    expect(await s.t.query(internal.catalogKnowledge.internalCitedItems, { ...org, texts: [`A ${OPEN.name} custa R$ 1,00.`] })).toEqual({ items: [], unchecked: [] });
  });
});
