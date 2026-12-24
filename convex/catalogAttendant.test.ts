/// <reference types="vite/client" />
/**
 * Atendente IA com o catálogo: pré-busca pelo servidor, preço preenchido pelo
 * cadastro e conferência que barra valor digitado. O `fetch` global responde
 * como o LLM, roteirizado por teste.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { normalizeProduct } from "./lib/catalog";
import { createCatalogSession, findMoney, offerSignature, renderCatalogReply, viewForModel, CATALOG_SAFE_REPLY } from "./lib/catalogAi";
import { detectLeakedModelMarkup } from "./lib/llmOutputGuard";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

const BASE = normalizeProduct({
  code: "A1",
  name: "Base Líquida Matte",
  brand: "Marca A",
  priceCents: 2970,
  compareAtPriceCents: 3500,
  description: "Cobertura alta. Antes custava R$ 99,00.",
  variants: [{ name: "Cor 1", quantity: 3 }, { name: "Cor 2", priceCents: 3100 }],
});
const CERA = normalizeProduct({ code: "B2", name: "Removedor de Cera 300ml", priceCents: 2900, availability: "unavailable" });

describe("lib/catalogAi", () => {
  const session = () => {
    const s = createCatalogSession();
    viewForModel(s, [BASE, CERA]);
    return s;
  };

  test("o modelo nunca recebe valores", () => {
    const view = JSON.stringify(viewForModel(createCatalogSession(), [BASE, CERA]));
    expect(view).not.toMatch(/29[,.]70|2970|35,00|99,00|31,00/);
    expect(view).toContain("{{p1.item}}");
    expect(view).toContain("{{p1.v2.preco}}");
    expect(view).toContain("[valor]");
    expect(view).not.toContain("quantity");
  });

  test("os marcadores são preenchidos pelo cadastro, com nome e situação", () => {
    const r = renderCatalogReply(session(), "Temos {{p1.item}}\n{{p2.item}}\nCor 2 sai a {{p1.v2.preco}}");
    expect(r).toEqual({
      ok: true,
      text: "Temos Base Líquida Matte: A partir de R$ 29,70\nRemovedor de Cera 300ml por R$ 29,00 (indisponível)\nCor 2 sai a R$ 31,00",
      photos: [],
      used: [
        { code: "A1", name: "Base Líquida Matte", priceCents: 2970, compareAtPriceCents: 3500, availability: "available" },
        { code: "B2", name: "Removedor de Cera 300ml", priceCents: 2900, availability: "unavailable" },
        { code: "A1", name: "Base Líquida Matte", variant: "Cor 2", priceCents: 3100, availability: "available" },
      ],
    });
  });

  test("valor digitado é barrado em qualquer formato", () => {
    for (const text of ["Sai por R$ 25", "Fica 25,90 hoje", "São 25 reais", "Ela custa 25", "o preço é 25", "R$25.5"]) {
      const r = renderCatalogReply(session(), text);
      expect(r.ok ? text : r.reason).toBe("preco_digitado");
    }
  });

  test("medidas, cores e nomes de produto não são preço", () => {
    for (const text of ["Tem o de 300ml", "A cor 7.3 louro", "Removedor de Cera 300ml", "Chega em 2 dias", "Dura 12h"]) {
      expect(findMoney(text), text).toEqual([]);
    }
  });

  test("valor escrito no conhecimento da empresa pode ser repetido", () => {
    const r = renderCatalogReply(session(), "O frete é R$ 10,00.", { allowedTexts: ["Frete fixo: R$ 10"] });
    expect(r.ok).toBe(true);
    expect(renderCatalogReply(session(), "O frete é R$ 12,00.", { allowedTexts: ["Frete fixo: R$ 10"] }).ok).toBe(false);
  });

  test("marcador inexistente e preços soltos de dois produtos são recusados", () => {
    for (const text of ["{{p9.item}}", "{{p1.v1.preco}}", "{{p2.preco_anterior}}", "{{preco}}"]) {
      const r = renderCatalogReply(session(), text);
      expect(r.ok ? text : r.reason).toBe("marcador_desconhecido");
    }
    const two = renderCatalogReply(session(), "Base {{p1.preco}} e removedor {{p2.preco}}");
    expect(two.ok ? "" : two.reason).toBe("precos_sem_nome");
  });

  test("preço repetido ao lado do item sai da frase", () => {
    const item = "Base Líquida Matte: A partir de R$ 29,70";
    for (const [template, expected] of [
      ["O {{p1.item}} está saindo por {{p1.preco}} e está disponível.", `O ${item} e está disponível.`],
      ["Temos sim: {{p1.item}} — {{p1.preco}}", `Temos sim: ${item}`],
      ["{{p1.item}} está por {{p1.preco}}. Quer?", `${item}. Quer?`],
      ["{{p1.item}} está disponível, e o valor é {{p1.preco}}.", `${item} está disponível.`],
      ["{{p1.item}}, e sai por {{p1.preco}}", item],
    ]) {
      const r = renderCatalogReply(session(), template);
      expect(r.ok ? r.text : r.reason, template).toBe(expected);
    }
    // Preço de OUTRO produto não é repetição.
    const other = renderCatalogReply(session(), "{{p1.item}} — {{p2.preco}}");
    expect(other.ok && other.text).toBe(`${item} — R$ 29,00`);
  });

  test("produtos de mesmo nome ganham marca ou variações", () => {
    const s = createCatalogSession();
    const make = (code: string, brand: string | undefined, variants: string[], priceCents = 1000) =>
      normalizeProduct({ code, name: "Água Micelar", brand, priceCents, variants: variants.map((name) => ({ name })) });
    viewForModel(s, [make("M1", "Marca A", []), make("M2", "Marca B", []), make("M3", "Marca B", ["Rosa", "Coco", "Uva", "Lima"])]);
    const r = renderCatalogReply(s, "{{p1.item}}\n{{p2.item}}\n{{p3.item}}");
    expect(r.ok && r.text.split("\n")).toEqual([
      "Água Micelar (Marca A) por R$ 10,00",
      "Água Micelar (Marca B) por R$ 10,00",
      "Água Micelar (Marca B · Rosa, Coco, Uva…) por R$ 10,00",
    ]);
  });

  test("marca que já está no nome não se repete nem separa cadastros iguais", () => {
    const withBrand = normalizeProduct({ code: "N1", name: "Água Micelar Lumina", brand: "Lumina", priceCents: 1000 });
    const withoutBrand = normalizeProduct({ code: "N2", name: "Água Micelar Lumina", priceCents: 1000 });
    expect(offerSignature(withBrand)).toBe(offerSignature(withoutBrand));
    const s = createCatalogSession();
    viewForModel(s, [withBrand, { ...withoutBrand, priceCents: 1200 }]);
    const r = renderCatalogReply(s, "{{p1.item}}\n{{p2.item}}");
    expect(r.ok && r.text).toBe("Água Micelar Lumina por R$ 10,00\nÁgua Micelar Lumina por R$ 12,00");
  });

  test("o guard de marcação técnica não confunde os marcadores", () => {
    expect(detectLeakedModelMarkup("Temos {{p1.item}} e {{p1.preco}}")).toBeNull();
  });
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("OPENCODE_GO_API", "sk-test-fake-key-000000");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function seedOrg(t: TestConvex<typeof schema>, catalog: boolean) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Loja",
      slug: "loja",
      settings: {
        timezone: "America/Sao_Paulo",
        currency: "BRL",
        modules: { catalog },
        ...(catalog ? { catalog: { extensions: { shop: true } } } : {}),
        aiConfig: { enabled: true, autoAssign: false, handoffThreshold: 0.8 },
      },
      createdAt: now,
      updatedAt: now,
    });
    const humanId = await ctx.db.insert("teamMembers", {
      organizationId, name: "Humano", role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now,
    });
    const agentId = await ctx.db.insert("teamMembers", {
      organizationId, name: "Atendente (IA)", role: "ai", type: "ai", status: "active",
      agentProfile: { kind: "attendant", mode: "autopilot", disclosureMode: "on_demand" }, createdAt: now, updatedAt: now,
    });
    const org = (await ctx.db.get(organizationId))!;
    await ctx.db.patch(organizationId, {
      settings: { ...org.settings, aiConfig: { ...org.settings.aiConfig!, lgpdAck: { acceptedAt: now, acceptedBy: humanId } } },
    });
    await ctx.db.insert("catalogItems", { organizationId, scopeKey: "team", ...BASE, createdAt: now, updatedAt: now });
    await ctx.db.insert("catalogItems", { organizationId, scopeKey: "team", ...CERA, createdAt: now, updatedAt: now });
    const configId = await ctx.db.insert("channelConfigs", {
      organizationId, channel: "whatsapp", provider: "meta", displayName: "Número", phoneNumberId: "555000111",
      status: "active", createdAt: now, updatedAt: now,
    });
    const boardId = await ctx.db.insert("boards", {
      organizationId, name: "Vendas", color: "#6366f1", isDefault: true, order: 0, createdAt: now, updatedAt: now,
    });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now,
    });
    const contactId = await ctx.db.insert("contacts", {
      organizationId, firstName: "Cliente", phone: "5511988887777", tags: [], createdAt: now, updatedAt: now,
    });
    const leadId = await ctx.db.insert("leads", {
      organizationId, title: "Cliente", contactId, boardId, stageId, assignedTo: agentId, value: 0, currency: "BRL",
      priority: "medium", temperature: "warm", tags: [], customFields: {}, conversationStatus: "active",
      lastActivityAt: now, createdAt: now, updatedAt: now,
    });
    const conversationId = await ctx.db.insert("conversations", {
      organizationId, leadId, channel: "whatsapp", channelConfigId: configId, status: "active",
      lastInboundAt: now, messageCount: 0, createdAt: now, updatedAt: now,
    });
    return { organizationId, agentId, leadId, conversationId };
  });
}

type Turn = { name: string; args: Record<string, unknown> };

async function runTurn(t: TestConvex<typeof schema>, seed: Awaited<ReturnType<typeof seedOrg>>, question: string, llm: Turn[]) {
  // Turnos seguidos na mesma conversa: cada fala chega depois da resposta anterior.
  vi.setSystemTime(Date.now() + 120_000);
  const messageId = await t.run((ctx) =>
    ctx.db.insert("messages", {
      organizationId: seed.organizationId, conversationId: seed.conversationId, leadId: seed.leadId,
      direction: "inbound", senderType: "contact", content: question, contentType: "text", isInternal: false, createdAt: Date.now(),
    }),
  );
  await t.mutation(internal.attendant.internalEnqueueFromInbound, { messageId });
  const itemId = await t.run(async (ctx) => {
    const item = (await ctx.db.query("aiReplyQueue").collect()).find((i) => i.status === "pending")!;
    await ctx.db.patch(item._id, { nextAttemptAt: Date.now() - 1000 });
    return item._id;
  });
  const bodies: { messages: { role: string; content: string }[]; tools: { function: { name: string } }[] }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: unknown) => {
      if (!String(input).includes("/chat/completions")) throw new Error(`fetch inesperado: ${String(input)}`);
      bodies.push(JSON.parse((init as { body: string }).body));
      const turn = llm[Math.min(bodies.length - 1, llm.length - 1)];
      return new Response(
        JSON.stringify({
          choices: [{
            message: { role: "assistant", content: null, tool_calls: [{ id: `c${bodies.length}`, type: "function", function: { name: turn.name, arguments: JSON.stringify(turn.args) } }] },
            finish_reason: "tool_calls",
          }],
          usage: { prompt_tokens: 50, completion_tokens: 10 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }),
  );
  await t.action(internal.attendant.internalProcessQueueItem, { queueItemId: itemId });
  const outbound = await t.run(async (ctx) =>
    (await ctx.db.query("messages").withIndex("by_conversation_and_created", (q) => q.eq("conversationId", seed.conversationId)).collect())
      .filter((m) => m.direction === "outbound")
      .map((m) => m.content),
  );
  return { bodies, outbound };
}

/** A 1ª resposta da IA leva o aviso de atendimento automático na frente. */
const withoutDisclosure = (text: string) => {
  const notice = "para falar com uma pessoa.";
  const at = text.indexOf(notice);
  return at < 0 ? text : text.slice(at + notice.length).trim();
};
const reply = (text: string): Turn => ({ name: "replyToCustomer", args: { text } });

describe("catálogo no turno do atendente", () => {
  test("módulo desligado: nada muda (sem ferramenta, sem bloco, sem conferência)", async () => {
    const t = convexTest(schema, modules);
    const seed = await seedOrg(t, false);
    const { bodies, outbound } = await runTurn(t, seed, "quanto custa a base matte?", [reply("Sai por R$ 25,00")]);
    expect(bodies[0].tools.map((x) => x.function.name)).not.toContain("consultarCatalogo");
    expect(JSON.stringify(bodies[0].messages)).not.toContain("catalogo_encontrado");
    expect(outbound.map(withoutDisclosure)).toEqual(["Sai por R$ 25,00"]);
  });

  test("o servidor procura o produto e preenche o preço", async () => {
    const t = convexTest(schema, modules);
    const seed = await seedOrg(t, true);
    const { bodies, outbound } = await runTurn(t, seed, "quanto custa a base matte?", [reply("Temos {{p1.item}}")]);
    const first = JSON.stringify(bodies[0].messages);
    expect(first).toContain("catalogo_encontrado");
    expect(first).toContain("Base Líquida Matte");
    expect(first).not.toContain("29,70");
    expect(bodies[0].tools.map((x) => x.function.name)).toContain("consultarCatalogo");
    expect(outbound.map(withoutDisclosure)).toEqual(["Temos Base Líquida Matte: A partir de R$ 29,70"]);
  });

  test("a ferramenta consulta o que a pré-busca não achou", async () => {
    const t = convexTest(schema, modules);
    const seed = await seedOrg(t, true);
    const { bodies, outbound } = await runTurn(t, seed, "oi, tudo bem?", [
      { name: "consultarCatalogo", args: { busca: "removedor de cera" } },
      reply("{{p1.item}}"),
    ]);
    expect(bodies[1].messages.some((m) => m.role === "tool" && m.content.includes("Removedor de Cera"))).toBe(true);
    expect(outbound.map(withoutDisclosure)).toEqual(["Removedor de Cera 300ml por R$ 29,00 (indisponível)"]);
  });

  test("preço inventado: a IA refaz e o valor certo sai", async () => {
    const t = convexTest(schema, modules);
    const seed = await seedOrg(t, true);
    const { bodies, outbound } = await runTurn(t, seed, "quanto custa a base matte?", [reply("Sai por R$ 25,00"), reply("{{p1.item}}")]);
    expect(bodies).toHaveLength(2);
    expect(bodies[1].messages.some((m) => m.role === "tool" && m.content.includes("Resposta recusada"))).toBe(true);
    expect(outbound.map(withoutDisclosure)).toEqual(["Base Líquida Matte: A partir de R$ 29,70"]);
  });

  test("insistiu no preço inventado: sai o texto seguro e abre repasse", async () => {
    const t = convexTest(schema, modules);
    const seed = await seedOrg(t, true);
    const { outbound } = await runTurn(t, seed, "quanto custa a base matte?", [reply("Sai por R$ 25,00")]);
    expect(outbound.map(withoutDisclosure)).toEqual([CATALOG_SAFE_REPLY]);
    const handoffs = await t.run((ctx) => ctx.db.query("handoffs").collect());
    expect(handoffs).toHaveLength(1);
  });

  const run = (t: TestConvex<typeof schema>) =>
    t.run(async (ctx) => (await ctx.db.query("agentRuns").collect()).find((r) => r.kind === "attendant")!);

  test("o turno registra os valores que foram para a resposta", async () => {
    const t = convexTest(schema, modules);
    const seed = await seedOrg(t, true);
    await runTurn(t, seed, "quanto custa a base matte?", [reply("Temos {{p1.item}}")]);
    const saved = await run(t);
    expect(saved.catalogUsed).toEqual([
      { code: "A1", name: "Base Líquida Matte", priceCents: 2970, compareAtPriceCents: 3500, availability: "available" },
    ]);
    expect(saved.catalogBlocked).toBeUndefined();
  });

  test("resposta barrada registra o motivo, sem valores", async () => {
    const t = convexTest(schema, modules);
    const seed = await seedOrg(t, true);
    await runTurn(t, seed, "quanto custa a base matte?", [reply("Sai por R$ 25,00")]);
    const saved = await run(t);
    expect(saved.catalogBlocked).toBe("preco_digitado");
    expect(saved.catalogUsed).toBeUndefined();
  });

  test("cadastros idênticos aparecem uma vez só", async () => {
    const t = convexTest(schema, modules);
    const seed = await seedOrg(t, true);
    await t.run(async (ctx) => {
      for (const code of ["D1", "D2"]) {
        const product = normalizeProduct({ code, name: "Algodão em Disco", brand: "Marca A", priceCents: 780 });
        await ctx.db.insert("catalogItems", { organizationId: seed.organizationId, scopeKey: "team", ...product, createdAt: 1, updatedAt: 1 });
      }
    });
    const { bodies } = await runTurn(t, seed, "quanto custa o algodão em disco?", [reply("{{p1.item}}")]);
    expect(bodies[0].messages.find((m) => m.role === "user")!.content.match(/apresentar_com/g)).toHaveLength(1);
  });

  test("erro de digitação na pergunta ainda acha o produto", async () => {
    const t = convexTest(schema, modules);
    const seed = await seedOrg(t, true);
    const { bodies, outbound } = await runTurn(t, seed, "quanto custa a base mate?", [reply("{{p1.item}}")]);
    expect(JSON.stringify(bodies[0].messages)).toContain("Base Líquida Matte");
    expect(outbound.map(withoutDisclosure)).toEqual(["Base Líquida Matte: A partir de R$ 29,70"]);
  });

  const order = (itens: Record<string, unknown>[]): Turn => ({ name: "montarPedido", args: { itens } });

  test("o pedido sai com o total do sistema e o repasse leva o mesmo resumo", async () => {
    const t = convexTest(schema, modules);
    const seed = await seedOrg(t, true);
    const { bodies, outbound } = await runTurn(t, seed, "fecha 2 bases cor 2", [
      order([{ produto: "base líquida matte", variacao: "Cor 2", quantidade: 2 }]),
      { name: "requestHandoff", args: { reason: "Pedido fechado", summary: "Pix, retirada" } },
      reply("{{pedido}}"),
    ]);
    const summary = "Seu pedido:\n2x Base Líquida Matte - Cor 2 (R$ 31,00 cada): R$ 62,00\nTotal dos produtos: R$ 62,00";
    expect(bodies[0].tools.map((x) => x.function.name)).toContain("montarPedido");
    expect(JSON.stringify(bodies[1].messages)).not.toContain("62,00");
    expect(outbound.map(withoutDisclosure).join("\n\n")).toBe(summary);
    const [handoff] = await t.run((ctx) => ctx.db.query("handoffs").collect());
    expect(handoff.summary).toBe(`${summary}\n\nPix, retirada`);
    expect((await run(t)).catalogUsed).toEqual([
      { code: "A1", name: "Base Líquida Matte", variant: "Cor 2", priceCents: 3100, availability: "available" },
    ]);
  });

  test("pedido com dúvida volta sem total e com as opções parecidas", async () => {
    const t = convexTest(schema, modules);
    const seed = await seedOrg(t, true);
    const { bodies, outbound } = await runTurn(t, seed, "quero uma base", [
      order([{ produto: "base", quantidade: 1 }]),
      reply("É esta?\n\n{{p1.item}}"),
    ]);
    const tool = bodies[1].messages.find((m) => m.role === "tool")!.content;
    expect(tool).toContain('"status":"pendente"');
    expect(tool).toContain("Base Líquida Matte");
    expect(outbound.map(withoutDisclosure).join(" ")).not.toContain("Total");
  });

  const saved = (t: TestConvex<typeof schema>) => t.run((ctx) => ctx.db.query("catalogOrders").collect());
  const act = (acao: string, itens: Record<string, unknown>[] = []): Turn => ({ name: "montarPedido", args: { acao, itens } });
  const bases = (variacao: string, quantidade: number) => [{ produto: "Base Líquida Matte", variacao, quantidade }];

  test("o pedido fica guardado: o turno seguinte tira um item sem a IA relembrar a lista", async () => {
    const t = convexTest(schema, modules);
    const seed = await seedOrg(t, true);
    await runTurn(t, seed, "quero 3 bases cor 2", [act("adicionar", bases("Cor 2", 3)), reply("Anotei.")]);
    // O item guarda a "foto" do momento: nome e preço unitário (relatório e separação).
    expect((await saved(t)).map((o) => [o.status, o.items, o.totalCents])).toEqual([
      ["open", [{ code: "A1", variant: "Cor 2", quantity: 3, name: "Base Líquida Matte", unitPriceCents: 3100 }], 9300],
    ]);
    const { bodies, outbound } = await runTurn(t, seed, "tira uma, quanto deu?", [
      act("remover", [{ produto: "Base Líquida Matte", quantidade: 1 }]),
      reply("{{pedido}}"),
    ]);
    const envelope = bodies[0].messages.find((m) => m.role === "user")!.content;
    // Os valores só aparecem no histórico, no resumo que o cliente já recebeu.
    const { pedido_atual } = JSON.parse(envelope.slice(envelope.indexOf("{"), envelope.lastIndexOf("}") + 1)) as { pedido_atual: unknown };
    expect(pedido_atual).toMatchObject({ itens: [{ produto: "Base Líquida Matte", variacao: "Cor 2", quantidade: 3 }] });
    expect(JSON.stringify(pedido_atual)).not.toContain("93,00");
    expect(outbound.join("\n\n")).toContain("Total dos produtos: R$ 62,00");
    const orders = await saved(t);
    expect(orders).toHaveLength(1);
    expect(orders[0].totalCents).toBe(6200);
    // O repasse sem novo cálculo leva o resumo guardado e marca o pedido como enviado.
    await runTurn(t, seed, "pode fechar", [{ name: "requestHandoff", args: { reason: "Fechar", summary: "Pix" } }, reply("A equipe confirma.")]);
    const handoffs = await t.run((ctx) => ctx.db.query("handoffs").collect());
    expect(handoffs[0].summary).toContain("Total dos produtos: R$ 62,00");
    expect((await saved(t))[0].status).toBe("sent");
  });

  test("a equipe vê, conclui o pedido e o próximo começa do zero; quem é de fora não alcança", async () => {
    const t = convexTest(schema, modules);
    const seed = await seedOrg(t, true);
    await runTurn(t, seed, "quero uma base cor 1", [act("adicionar", bases("Cor 1", 1)), reply("Anotei.")]);
    const { userId, outsider } = await t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", { email: "equipe@loja.test" });
      const human = (await ctx.db.query("teamMembers").collect()).find((m) => m.type === "human")!;
      await ctx.db.patch(human._id, { userId });
      return { userId, outsider: await ctx.db.insert("users", { email: "fora@x.test" }) };
    });
    const team = t.withIdentity({ subject: `${userId}|s1` });
    const stranger = t.withIdentity({ subject: `${outsider}|s1` });
    const card = (await team.query(api.catalogOrders.getForConversation, { conversationId: seed.conversationId }))!;
    expect(card.totalCents).toBe(2970);
    expect(await stranger.query(api.catalogOrders.getForConversation, { conversationId: seed.conversationId })).toBeNull();
    await expect(stranger.mutation(api.catalogOrders.finishOrder, { orderId: card.orderId, status: "closed" })).rejects.toThrow();
    await team.mutation(api.catalogOrders.finishOrder, { orderId: card.orderId, status: "closed" });
    expect(await team.query(api.catalogOrders.getForConversation, { conversationId: seed.conversationId })).toBeNull();
    await runTurn(t, seed, "agora quero uma cor 2", [act("adicionar", bases("Cor 2", 1)), reply("Anotei.")]);
    expect((await saved(t)).map((o) => [o.status, o.totalCents])).toEqual([["closed", 2970], ["open", 3100]]);
  });

  test("módulo desligado: sem ferramenta de pedido", async () => {
    const t = convexTest(schema, modules);
    const seed = await seedOrg(t, false);
    const { bodies } = await runTurn(t, seed, "fecha o pedido", [reply("Certo")]);
    expect(bodies[0].tools.map((x) => x.function.name)).not.toContain("montarPedido");
  });

  test("mais parecidos do que cabem: mostra 5, disponíveis primeiro, e avisa quantos ficaram", async () => {
    const t = convexTest(schema, modules);
    const seed = await seedOrg(t, true);
    await t.run(async (ctx) => {
      for (let i = 10; i < 21; i++) {
        const product = normalizeProduct({
          code: `E${i}`, name: `Esmalte Cor ${i}`, priceCents: 500, availability: i === 10 ? "unavailable" : "available",
        });
        await ctx.db.insert("catalogItems", { organizationId: seed.organizationId, scopeKey: "team", ...product, createdAt: 1, updatedAt: 1 });
      }
    });
    const { bodies } = await runTurn(t, seed, "quanto custa o esmalte?", [reply("Qual cor você procura?")]);
    const user = bodies[0].messages.find((m) => m.role === "user")!.content;
    expect(user).toContain('"catalogo_mais_opcoes": 6');
    expect(user.match(/apresentar_com/g)).toHaveLength(5);
    expect(user).not.toContain("Esmalte Cor 10");
  });
});

/**
 * Follow-up com o catálogo ligado: o turno proativo (`origin: "follow_up"`) usa a mesma conferência
 * de preço, mas sem balões (uma mensagem só) e sem texto de reserva: preço barrado falha o turno.
 */
async function runFollowUpTurn(t: TestConvex<typeof schema>, seed: Awaited<ReturnType<typeof seedOrg>>, llm: Turn[]) {
  vi.setSystemTime(Date.now() + 120_000);
  const { queueItemId, followUpId } = await t.run(async (ctx) => {
    const now = Date.now();
    // Follow-up que a IA manda sozinha (o padrão é rascunho para a equipe aprovar).
    const agent = (await ctx.db.get(seed.agentId))!;
    await ctx.db.patch(seed.agentId, { agentProfile: { ...agent.agentProfile!, followUps: { mode: "send" } } });
    const triggerMessageId = await ctx.db.insert("messages", {
      organizationId: seed.organizationId, conversationId: seed.conversationId, leadId: seed.leadId,
      direction: "inbound", senderType: "contact", content: "vou ver e te falo", contentType: "text", isInternal: false, createdAt: now - 60_000,
    });
    const taskId = await ctx.db.insert("tasks", {
      organizationId: seed.organizationId, title: "Retomar a base matte", type: "task", status: "pending", priority: "medium",
      leadId: seed.leadId, assignedTo: seed.agentId, createdBy: seed.agentId, createdAt: now, updatedAt: now,
    } as never);
    const followUpId = await ctx.db.insert("aiFollowUps", {
      organizationId: seed.organizationId, taskId, conversationId: seed.conversationId, leadId: seed.leadId, agentMemberId: seed.agentId,
      status: "queued", dueAt: now, chainIndex: 0, deferrals: 0, note: "cliente ia decidir a cor", createdAt: now, updatedAt: now,
    } as never);
    const queueItemId = await ctx.db.insert("aiReplyQueue", {
      organizationId: seed.organizationId, conversationId: seed.conversationId, triggerMessageId, agentMemberId: seed.agentId,
      status: "pending", attempts: 0, nextAttemptAt: now - 1000, origin: "follow_up", followUpId, createdAt: now, updatedAt: now,
    } as never);
    return { queueItemId, followUpId };
  });
  let calls = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown) => {
      if (!String(input).includes("/chat/completions")) throw new Error(`fetch inesperado: ${String(input)}`);
      const turn = llm[Math.min(calls, llm.length - 1)];
      calls += 1;
      return new Response(
        JSON.stringify({
          choices: [{
            message: { role: "assistant", content: null, tool_calls: [{ id: `f${calls}`, type: "function", function: { name: turn.name, arguments: JSON.stringify(turn.args) } }] },
            finish_reason: "tool_calls",
          }],
          usage: { prompt_tokens: 50, completion_tokens: 10 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }),
  );
  await t.action(internal.attendant.internalProcessQueueItem, { queueItemId });
  return await t.run(async (ctx) => ({
    queueItem: await ctx.db.get(queueItemId),
    outbound: (await ctx.db.query("messages").withIndex("by_conversation_and_created", (q) => q.eq("conversationId", seed.conversationId)).collect())
      .filter((m) => m.direction === "outbound"),
    followUp: await ctx.db.get(followUpId),
    handoffs: await ctx.db.query("handoffs").collect(),
  }));
}

describe("follow-up com o catálogo", () => {
  test("o preço sai do cadastro, numa mensagem só (sem balões)", async () => {
    const t = convexTest(schema, modules);
    const seed = await seedOrg(t, true);
    const { outbound, followUp, queueItem } = await runFollowUpTurn(t, seed, [
      { name: "consultarCatalogo", args: { busca: "base matte" } },
      reply("Oi! Passando para lembrar da base.\n\n{{p1.item}}"),
    ]);
    expect(outbound).toHaveLength(1);
    expect(withoutDisclosure(outbound[0].content)).toBe("Oi! Passando para lembrar da base.\n\nBase Líquida Matte: A partir de R$ 29,70");
    expect(outbound[0].metadata?.followUp).toMatchObject({ followUpId: followUp!._id });
    expect(followUp!.resultMessageId).toBe(outbound[0]._id);
    expect(queueItem?.error).toBeUndefined();
  });

  test("preço digitado pela IA: nada sai, nem o texto de reserva, e o follow-up não conta como enviado", async () => {
    const t = convexTest(schema, modules);
    const seed = await seedOrg(t, true);
    const { outbound, followUp, handoffs, queueItem } = await runFollowUpTurn(t, seed, [
      { name: "consultarCatalogo", args: { busca: "base matte" } },
      reply("Oi! A base sai por R$ 25,00 hoje."),
    ]);
    expect(outbound).toEqual([]);
    expect(queueItem?.error ?? "").toContain("Catálogo: resposta recusada");
    expect(outbound.some((m) => m.content.includes(CATALOG_SAFE_REPLY))).toBe(false);
    expect(followUp!.resultMessageId).toBeUndefined();
    // Sem repasse por preço: o follow-up é proativo, não há pergunta do cliente esperando.
    expect(handoffs.some((h) => h.reason.includes("preço"))).toBe(false);
  });
});

describe("recomendação pelo perfil", () => {
  const OLEOSA = normalizeProduct({
    code: "C9",
    name: "Gel Secativo",
    priceCents: 4590,
    description: "Controla o brilho.",
    attributes: [{ name: "Tipo de pele", value: "oleosa" }],
  });

  async function withVocabulary(t: TestConvex<typeof schema>, seed: Awaited<ReturnType<typeof seedOrg>>) {
    await t.run(async (ctx) => {
      await ctx.db.insert("catalogProfileTraits", {
        organizationId: seed.organizationId,
        name: "Tipo de pele",
        key: "tipo de pele",
        values: [{ value: "oleosa", synonyms: ["brilho"] }, { value: "seca", synonyms: [] }],
        multi: true,
        order: 0,
        createdAt: 1,
        updatedAt: 1,
      });
      await ctx.db.insert("catalogItems", { organizationId: seed.organizationId, scopeKey: "team", ...OLEOSA, createdAt: 1, updatedAt: 1 });
    });
  }

  const recommend = (valores: string[]): Turn => ({
    name: "recomendarProdutos",
    args: { perfil: [{ caracteristica: "Tipo de pele", valores }] },
  });

  test("sem vocabulário a ferramenta nem aparece", async () => {
    const t = convexTest(schema, modules);
    const seed = await seedOrg(t, true);
    const { bodies } = await runTurn(t, seed, "tem algo para pele oleosa?", [reply("Vou ver")]);
    expect(bodies[0].tools.map((x) => x.function.name)).not.toContain("recomendarProdutos");
  });

  test("o servidor escolhe e escreve o motivo; o preço sai do cadastro; a escolha seguinte marca a origem", async () => {
    const t = convexTest(schema, modules);
    const seed = await seedOrg(t, true);
    await withVocabulary(t, seed);
    const { bodies, outbound } = await runTurn(t, seed, "tenho pele oleosa, o que vocês indicam?", [
      recommend(["oleosa", "mista"]),
      reply("Para pele oleosa:\n\n{{p1.item}}"),
    ]);
    expect(bodies[0].tools.map((x) => x.function.name)).toContain("recomendarProdutos");
    const system = bodies[0].messages.find((m) => m.role === "system")!.content;
    expect(system).toContain("- Tipo de pele: oleosa, seca");
    const user = bodies[0].messages.find((m) => m.role === "user")!.content;
    expect(user).toContain('"perfil_mencionado"');
    const tool = bodies[1].messages.find((m) => m.role === "tool")!.content;
    expect(JSON.parse(tool).produtos).toContain('"motivo":["Tipo de pele: oleosa"]');
    expect(tool).toContain('"ignorados":["Tipo de pele: mista"]');
    expect(tool).not.toContain("45,90");
    expect(outbound.map(withoutDisclosure).join("\n")).toContain("Gel Secativo por R$ 45,90");
    const offers = await t.run((ctx) => ctx.db.query("catalogOffers").collect());
    expect(offers.map((o) => [o.code, o.origin])).toEqual([["C9", "recommendation"]]);

    // Próximo turno: a cliente escolhe; o item guarda que veio da recomendação.
    await runTurn(t, seed, "vou querer esse gel", [
      { name: "montarPedido", args: { acao: "adicionar", itens: [{ produto: "Gel Secativo", quantidade: 1 }] } },
      reply("Anotado."),
    ]);
    const orders = await t.run((ctx) => ctx.db.query("catalogOrders").collect());
    expect(orders[0].items).toEqual([{ code: "C9", quantity: 1, name: "Gel Secativo", unitPriceCents: 4590, origin: "recommendation" }]);
  });

  test("nada atende ao perfil: o modelo é orientado a não inventar", async () => {
    const t = convexTest(schema, modules);
    const seed = await seedOrg(t, true);
    await withVocabulary(t, seed);
    const { bodies } = await runTurn(t, seed, "e para pele seca?", [recommend(["seca"]), reply("Vou confirmar com a equipe.")]);
    const tool = bodies[1].messages.find((m) => m.role === "tool")!.content;
    expect(tool).toContain('"status":"vazio"');
    expect(tool).toContain("Não invente");
  });
});

describe("preço com vigência no atendente", () => {
  const DAY = 24 * 60 * 60 * 1000;
  async function promo(t: TestConvex<typeof schema>, endsIn: number) {
    const seed = await seedOrg(t, true);
    await t.run(async (ctx) => {
      const item = (await ctx.db.query("catalogItems").collect()).find((p) => p.code === "A1")!;
      await ctx.db.patch(item._id, {
        scheduledPrices: [{ priceCents: 2500, startsAt: Date.now() - 10 * DAY, endsAt: Date.now() + endsIn }],
      });
    });
    return seed;
  }

  test.each([
    ["vigente", DAY, "R$ 25,00", 2500, "R$ 50,00"],
    ["vencida", -DAY, "R$ 29,70", 2970, "R$ 59,40"],
  ])("promoção %s: resposta, registro do turno e total do pedido", async (_name, endsIn, shown, cents, total) => {
    const t = convexTest(schema, modules);
    const seed = await promo(t, endsIn);
    const { bodies, outbound } = await runTurn(t, seed, "quanto custa a base matte?", [reply("Temos {{p1.item}}")]);
    expect(JSON.stringify(bodies[0].messages)).not.toMatch(/2500|25,00|29,70/);
    expect(outbound.map(withoutDisclosure)).toEqual([`Temos Base Líquida Matte: A partir de ${shown}`]);
    const runs = await t.run((ctx) => ctx.db.query("agentRuns").collect());
    expect(runs.find((r) => r.kind === "attendant")!.catalogUsed).toMatchObject([{ code: "A1", priceCents: cents }]);

    const second = await runTurn(t, seed, "quero duas na cor 1", [
      { name: "montarPedido", args: { acao: "adicionar", itens: [{ produto: "Base Líquida Matte", variacao: "Cor 1", quantidade: 2 }] } },
      reply("{{pedido}}"),
    ]);
    expect(second.outbound.at(-1)).toContain(`Total dos produtos: ${total}`);
    const order = await t.run((ctx) => ctx.db.query("catalogOrders").first());
    expect(order).toMatchObject({ totalCents: 2 * cents, items: [{ unitPriceCents: cents }] });
  });
});
