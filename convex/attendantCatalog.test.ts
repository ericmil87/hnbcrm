// @vitest-environment node
/// <reference types="vite/client" />
/**
 * Turno do catálogo (`attendantCatalog.ts`): módulo desligado = caminho de sempre, follow-up, vazamento
 * vindo do cadastro, foto sem balões, uma resposta = um evento, e paridade entre produção e simulador.
 * LLM e download de foto são simulados.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { normalizeProduct } from "./lib/catalog";
import { aiCatalogViewer, getVisibleItemByCode, visibleCategories } from "./lib/catalogAccess";
import { CATALOG_SAFE_REPLY } from "./lib/catalogAi";
import { saveOrderCore } from "./lib/catalogOrderStore";
import { bumpHandoffCreated } from "./lib/metricsHooks";

vi.mock("./lib/catalogAccess", async (original) => {
  const real = await original<typeof import("./lib/catalogAccess")>();
  return { ...real, getVisibleItemByCode: vi.fn(real.getVisibleItemByCode), visibleCategories: vi.fn(real.visibleCategories) };
});

vi.mock("./lib/metricsHooks", async (original) => {
  const real = await original<typeof import("./lib/metricsHooks")>();
  return { ...real, bumpHandoffCreated: vi.fn(real.bumpHandoffCreated) };
});

vi.mock("./lib/catalogOrderStore", async (original) => {
  const real = await original<typeof import("./lib/catalogOrderStore")>();
  return { ...real, saveOrderCore: vi.fn(real.saveOrderCore) };
});

vi.mock("./lib/safeFetchNode", async () => {
  const sharp = (await import("sharp")).default;
  return {
    safeFetch: vi.fn(async () => {
      const bytes = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#ff0000" } }).webp().toBuffer();
      return { ok: true, bytes: new Uint8Array(bytes), mime: "image/webp" };
    }),
  };
});

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
type T = TestConvex<typeof schema>;
type Call = { name: string; args: Record<string, unknown> };
type Body = { messages: { role: string; content: string }[]; tools: { function: { name: string } }[] };

const BASE = normalizeProduct({ code: "A", name: "Base Matte", priceCents: 2970, imageUrls: ["https://img.test/a.webp"] });
const GLOW = normalizeProduct({ code: "B", name: "Base Glow", priceCents: 3100, imageUrls: ["https://img.test/b.webp"] });
const LEAKY = normalizeProduct({ code: "C", name: "Creme <tool_call> Azul", priceCents: 1000 });

const reply = (text: string): Call => ({ name: "replyToCustomer", args: { text } });
const handoff = (summary?: string): Call => ({ name: "requestHandoff", args: { reason: "Falar com a equipe", ...(summary !== undefined ? { summary } : {}) } });
const order = (acao: string, itens: Record<string, unknown>[] = []): Call => ({ name: "montarPedido", args: { acao, itens } });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("OPENCODE_GO_API", "sk-test-fake-key-000000");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function seed(t: T, opts: { catalog?: boolean; shop?: boolean | "ausente"; mode?: "autopilot" | "suggest" } = {}) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const at = { createdAt: now, updatedAt: now };
    const organizationId = await ctx.db.insert("organizations", {
      name: "Loja", slug: "loja",
      settings: {
        timezone: "America/Sao_Paulo", currency: "BRL", modules: { catalog: opts.catalog ?? true },
        ...(opts.shop === "ausente" ? {} : { catalog: { extensions: { shop: opts.shop ?? true } } }),
        aiConfig: { enabled: true, autoAssign: false, handoffThreshold: 0.8 },
      },
      ...at,
    });
    const userId = await ctx.db.insert("users", { email: "dona@loja.test" });
    const humanId = await ctx.db.insert("teamMembers", { organizationId, userId, name: "Dona", role: "admin", type: "human", status: "active", ...at });
    const agentId = await ctx.db.insert("teamMembers", {
      organizationId, name: "Atendente (IA)", role: "ai", type: "ai", status: "active",
      agentProfile: { kind: "attendant", mode: opts.mode ?? "autopilot", disclosureMode: "on_demand", followUps: { mode: "send" } }, ...at,
    });
    const org = (await ctx.db.get(organizationId))!;
    await ctx.db.patch(organizationId, {
      settings: { ...org.settings, aiConfig: { ...org.settings.aiConfig!, lgpdAck: { acceptedAt: now, acceptedBy: humanId } } },
    });
    for (const p of [BASE, GLOW, LEAKY]) await ctx.db.insert("catalogItems", { organizationId, scopeKey: "team", ...p, ...at });
    const channelConfigId = await ctx.db.insert("channelConfigs", {
      organizationId, channel: "whatsapp", provider: "meta", displayName: "Número", phoneNumberId: "555000111", status: "active", ...at,
    });
    const boardId = await ctx.db.insert("boards", { organizationId, name: "Vendas", color: "#6366f1", isDefault: true, order: 0, ...at });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false, ...at,
    });
    const contactId = await ctx.db.insert("contacts", { organizationId, firstName: "Cliente", phone: "5511988887777", tags: [], ...at });
    const leadId = await ctx.db.insert("leads", {
      organizationId, title: "Cliente", contactId, boardId, stageId, assignedTo: agentId, value: 0, currency: "BRL",
      priority: "medium", temperature: "warm", tags: [], customFields: {}, conversationStatus: "active", lastActivityAt: now, ...at,
    });
    const conversationId = await ctx.db.insert("conversations", {
      organizationId, leadId, channel: "whatsapp", channelConfigId, status: "active", lastInboundAt: now, messageCount: 0, ...at,
    });
    return { organizationId, userId, agentId, leadId, conversationId };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;

/** Cada item de `rounds` é uma rodada do modelo (a última se repete). Devolve os pedidos recebidos. */
function stubLlm(rounds: Call[][]): Body[] {
  const bodies: Body[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: unknown, init?: { body: string }) => {
    if (!String(input).includes("/chat/completions")) throw new Error(`fetch inesperado: ${String(input)}`);
    bodies.push(JSON.parse(init!.body));
    const calls = rounds[Math.min(bodies.length, rounds.length) - 1];
    return new Response(
      JSON.stringify({
        choices: [{
          message: {
            role: "assistant", content: null,
            tool_calls: calls.map((c, i) => ({ id: `c${bodies.length}-${i}`, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } })),
          },
          finish_reason: "tool_calls",
        }],
        usage: { prompt_tokens: 50, completion_tokens: 10 },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }));
  return bodies;
}

async function runTurn(t: T, s: Seed, question: string, rounds: Call[][]) {
  vi.setSystemTime(Date.now() + 120_000);
  const messageId = await t.run((ctx) =>
    ctx.db.insert("messages", {
      organizationId: s.organizationId, conversationId: s.conversationId, leadId: s.leadId,
      direction: "inbound", senderType: "contact", content: question, contentType: "text", isInternal: false, createdAt: Date.now(),
    }));
  await t.mutation(internal.attendant.internalEnqueueFromInbound, { messageId });
  const queueItemId = await t.run(async (ctx) => {
    const item = (await ctx.db.query("aiReplyQueue").collect()).find((i) => i.status === "pending")!;
    await ctx.db.patch(item._id, { nextAttemptAt: Date.now() - 1000 });
    return item._id;
  });
  const bodies = stubLlm(rounds);
  await t.action(internal.attendant.internalProcessQueueItem, { queueItemId });
  return bodies;
}

/** Turno pedido por uma pessoa ("pedir sugestão"): atravessa o repasse aberto. */
async function runCoach(t: T, s: Seed, question: string, rounds: Call[][]) {
  vi.setSystemTime(Date.now() + 120_000);
  const queueItemId = await t.run(async (ctx) => {
    const now = Date.now();
    const triggerMessageId = await ctx.db.insert("messages", {
      organizationId: s.organizationId, conversationId: s.conversationId, leadId: s.leadId,
      direction: "inbound", senderType: "contact", content: question, contentType: "text", isInternal: false, createdAt: now,
    });
    return await ctx.db.insert("aiReplyQueue", {
      organizationId: s.organizationId, conversationId: s.conversationId, triggerMessageId, agentMemberId: s.agentId,
      status: "pending", attempts: 0, nextAttemptAt: now - 1000, origin: "coach", createdAt: now, updatedAt: now,
    } as never);
  });
  const bodies = stubLlm(rounds);
  await t.action(internal.attendant.internalProcessQueueItem, { queueItemId });
  return bodies;
}

async function runFollowUp(t: T, s: Seed, rounds: Call[][]) {
  vi.setSystemTime(Date.now() + 120_000);
  const ids = await t.run(async (ctx) => {
    const now = Date.now();
    const at = { createdAt: now, updatedAt: now };
    const base = { organizationId: s.organizationId, conversationId: s.conversationId, leadId: s.leadId };
    const triggerMessageId = await ctx.db.insert("messages", {
      ...base, direction: "inbound", senderType: "contact", content: "vou ver e te falo", contentType: "text", isInternal: false, createdAt: now - 60_000,
    });
    const taskId = await ctx.db.insert("tasks", {
      organizationId: s.organizationId, title: "Retomar", type: "task", status: "pending", priority: "medium",
      leadId: s.leadId, assignedTo: s.agentId, createdBy: s.agentId, ...at,
    } as never);
    const followUpId = await ctx.db.insert("aiFollowUps", {
      ...base, taskId, agentMemberId: s.agentId, status: "queued", dueAt: now, chainIndex: 0, deferrals: 0, note: "retomar", ...at,
    } as never);
    const queueItemId = await ctx.db.insert("aiReplyQueue", {
      organizationId: s.organizationId, conversationId: s.conversationId, triggerMessageId, agentMemberId: s.agentId,
      status: "pending", attempts: 0, nextAttemptAt: now - 1000, origin: "follow_up", followUpId, ...at,
    } as never);
    return { followUpId, queueItemId };
  });
  const bodies = stubLlm(rounds);
  await t.action(internal.attendant.internalProcessQueueItem, { queueItemId: ids.queueItemId });
  return { bodies, followUp: await t.run((ctx) => ctx.db.get(ids.followUpId as Id<"aiFollowUps">)), item: await t.run((ctx) => ctx.db.get(ids.queueItemId as Id<"aiReplyQueue">)) };
}

const simulate = (t: T, s: Seed, content: string, extra: Record<string, unknown> = {}) =>
  t.withIdentity({ subject: `${s.userId}|s1` }).action(api.attendant.simulateAttendant, {
    organizationId: s.organizationId, agentMemberId: s.agentId, transcript: [{ role: "customer" as const, content }], ...extra,
  }) as Promise<{ reply: string | null; actions: string[]; order?: Record<string, unknown> }>;

const outbound = (t: T) =>
  t.run(async (ctx) => (await ctx.db.query("messages").collect()).filter((m) => m.direction === "outbound").sort((a, b) => a.createdAt - b.createdAt));
const handoffs = (t: T) => t.run((ctx) => ctx.db.query("handoffs").collect());
/** O pedido como fica quando a equipe aceitou o repasse dele e devolveu a conversa à IA. */
const sentAndAccepted = (t: T, s: Seed, saved: { _id: Id<"catalogOrders">; summaryText: string }) =>
  t.run(async (ctx) => {
    await ctx.db.patch(saved._id, { status: "sent" });
    await ctx.db.insert("handoffs", {
      organizationId: s.organizationId, leadId: s.leadId, conversationId: s.conversationId, fromMemberId: s.agentId, reason: "Fechamento",
      summary: `${saved.summaryText}\n\nPix`, suggestedActions: [], status: "accepted", createdAt: Date.now(),
    });
  });
const toolResults = (body: Body) => body.messages.filter((m) => m.role === "tool").map((m) => JSON.parse(m.content));
/** Campos do catálogo no envelope da mensagem do usuário. */
const catalogEnvelope = (body: Body) => {
  const user = body.messages.find((m) => m.role === "user")!.content;
  const json = JSON.parse(user.slice(user.indexOf("{"), user.lastIndexOf("}") + 1)) as Record<string, unknown>;
  return Object.fromEntries(Object.entries(json).filter(([k]) => k.startsWith("catalogo_") || k.startsWith("perfil_") || k === "pedido_atual"));
};
const withoutNotice = (text: string) => text.split("para falar com uma pessoa.").pop()!.trim();

describe("módulo desligado", () => {
  test.each(["montarPedido", "consultarCatalogo", "recomendarProdutos"])("%s inventada é ferramenta desconhecida e não segura o repasse", async (name) => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { catalog: false });
    const bodies = await runTurn(t, s, "oi", [[handoff("Resumo"), { name, args: {} }], [reply("Certo")]]);
    // Na ordem em que o modelo chamou.
    expect(toolResults(bodies[1])).toEqual([{ status: "repasse_criado" }, { error: `Tool desconhecida: ${name}` }]);
    expect(await handoffs(t)).toHaveLength(1);
  });

  test("ferramenta inventada na mesma rodada não descarta a resposta", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { catalog: false });
    const bodies = await runTurn(t, s, "oi", [[order("ver"), reply("Olá!")]]);
    expect(bodies).toHaveLength(1);
    expect((await outbound(t)).map((m) => withoutNotice(m.content))).toEqual(["Olá!"]);
  });

  test.each(["montarPedido", "consultarCatalogo", "recomendarProdutos"])("simulador: %s só é relatada, nada é consultado", async (name) => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { catalog: false });
    const bodies = stubLlm([[{ name, args: { busca: "base" } }], [reply("Certo")]]);
    const r = await simulate(t, s, "tem base?");
    expect(toolResults(bodies[1])).toEqual([{ status: "simulado" }]);
    // Rótulo genérico de ferramenta desconhecida, como sempre foi.
    expect(r.actions).toEqual([`${name}({"busca":"base"})`]);
    expect(r).not.toHaveProperty("order");
  });
});

describe("extensão Loja", () => {
  const SHOP_TOOLS = ["montarPedido", "recomendarProdutos"];
  const toolNames = (body: Body) => body.tools.map((x) => x.function.name);
  const addTrait = (t: T, s: Seed) =>
    t.run((ctx) => ctx.db.insert("catalogProfileTraits", {
      organizationId: s.organizationId, name: "Pele", key: "pele", values: [{ value: "seca", synonyms: [] }], multi: true, order: 0, createdAt: 1, updatedAt: 1,
    }));
  const addPairing = (t: T, s: Seed) =>
    t.run((ctx) => ctx.db.insert("catalogPairings", {
      organizationId: s.organizationId, trigger: "matte", suggestions: [{ kind: "search", term: "base glow" }], active: true, createdAt: 1, updatedAt: 1,
    }));

  test("desligada: consulta e informa, sem pedido, perfil nem combinação, mesmo com os dados gravados", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { shop: false });
    await addTrait(t, s);
    await addPairing(t, s);
    const bodies = await runTurn(t, s, "tem base matte para pele seca?", [[{ name: "consultarCatalogo", args: { busca: "base matte" } }], [reply("Temos {{p1.item}}")]]);
    expect(toolNames(bodies[0])).toContain("consultarCatalogo");
    for (const name of SHOP_TOOLS) expect(toolNames(bodies[0])).not.toContain(name);
    const prompt = bodies[0].messages[0].content;
    expect(prompt).toContain("NÃO monta pedido");
    for (const text of ["montarPedido", "{{pedido}}", "combina_com", "recomendarProdutos"]) expect(prompt).not.toContain(text);
    expect(Object.keys(catalogEnvelope(bodies[0]))).toEqual(["catalogo_encontrado"]);
    expect(toolResults(bodies[1])[0]).not.toHaveProperty("combina_com");
    expect((await outbound(t)).map((m) => withoutNotice(m.content))).toEqual(["Temos Base Matte por R$ 29,70"]);
  });

  test.each(SHOP_TOOLS)("desligada: %s inventada é ferramenta desconhecida, como com o módulo desligado", async (name) => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { shop: false });
    const args = { acao: "adicionar", itens: [{ produto: "Base Matte", quantidade: 1 }] };
    const bodies = await runTurn(t, s, "oi", [[handoff("Resumo"), { name, args }], [reply("Certo")]]);
    expect(toolResults(bodies[1])).toEqual([{ status: "repasse_criado" }, { error: `Tool desconhecida: ${name}` }]);
    expect(await t.run((ctx) => ctx.db.query("catalogOrders").collect())).toEqual([]);
    const sim = stubLlm([[{ name, args }], [reply("Certo")]]);
    const r = await simulate(t, s, "oi");
    expect(toolResults(sim[1])).toEqual([{ status: "simulado" }]);
    expect(r.order).toBeUndefined();
  });

  test("ligada sem vocabulário: recomendarProdutos inventada também é desconhecida", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const bodies = await runTurn(t, s, "oi", [[{ name: "recomendarProdutos", args: {} }], [reply("Certo")]]);
    expect(toolResults(bodies[1])).toEqual([{ error: "Tool desconhecida: recomendarProdutos" }]);
  });

  test("organização sem escolha gravada: ligada até ser liberada, com ou sem dados da Loja", async () => {
    for (const [released, expected] of [[false, true], [true, false]] as const) {
      const t = convexTest(schema, modules);
      const s = await seed(t, { shop: "ausente" });
      await addPairing(t, s);
      await t.run(async (ctx) => {
        const org = (await ctx.db.get(s.organizationId))!;
        await ctx.db.patch(s.organizationId, { settings: { ...org.settings, catalog: { released } } });
      });
      const names = toolNames((await runTurn(t, s, "oi", [[reply("Oi")]]))[0]);
      expect(names.includes("montarPedido"), `released ${released}`).toBe(expected);
    }
  });
});

describe("preço do catálogo escrito no conhecimento", () => {
  const knowledge = (t: T, s: Seed, text = "Base Matte: R$ 20,00\nFrete: R$ 15,00") =>
    t.run(async (ctx) => {
      const agent = (await ctx.db.get(s.agentId))!;
      await ctx.db.patch(s.agentId, { agentProfile: { ...agent.agentProfile!, knowledge: text } });
    });

  test("o preço antigo do item não sai; o frete, que não está no catálogo, sai", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await knowledge(t, s);
    const bodies = await runTurn(t, s, "quanto é o frete?", [[reply("A base matte custa R$ 20,00")], [reply("O frete é R$ 15,00")]]);
    expect(toolResults(bodies[1])[0]).toMatchObject({ error: expect.stringContaining("R$ 20,00") });
    expect((await outbound(t)).map((m) => withoutNotice(m.content))).toEqual(["O frete é R$ 15,00"]);
  });

  test("a conferência falha: o preço de item não sai, o frete sai, e o log não cita o texto", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    // O código no texto passa pela busca por código, que aqui cai.
    await knowledge(t, s, "Base Matte A1: R$ 20,00\nFrete: R$ 15,00");
    vi.mocked(getVisibleItemByCode).mockRejectedValueOnce(new Error("Base Matte: estouro"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await runTurn(t, s, "qual o valor?", [[reply("A base matte custa R$ 20,00")], [reply("O frete é R$ 15,00")]]);
    expect((await outbound(t)).map((m) => withoutNotice(m.content))).toEqual(["O frete é R$ 15,00"]);
    const logged = warn.mock.calls.flat().filter((line) => String(line).includes("catalogKnowledgeFailed")).join();
    expect(logged).toContain("attendant");
    expect(logged).not.toContain("Matte");
    warn.mockRestore();
  });

  const BAIRROS = "Vila Mariana,Moema,Pinheiros,Lapa,Santana,Tatuape,Mooca,Penha,Perdizes,Butanta,Morumbi,Saude,Jabaquara,Ipiranga,Aclimacao,Bela Vista,Consolacao,Liberdade,Campo Belo,Brooklin,Santo Amaro,Vila Prudente,Vila Matilde,Casa Verde,Freguesia do O,Pirituba,Jaguare,Vila Leopoldina,Alto da Lapa,Vila Sonia".split(",");
  test.each([["na mesma linha", "Frete "], ["num título", ""]])("tabela de entrega de 30 bairros, frete %s: o valor é informado, sem repasse", async (_how, prefix) => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const table = BAIRROS.map((name, i) => `${prefix}${name}: R$ ${15 + i},00`).join("\n");
    await knowledge(t, s, `Entregas\n${table}\nBase Matte: R$ 20,00`);
    const bodies = await runTurn(t, s, "quanto é o frete para a Vila Sônia?", [[reply("O frete para a Vila Sonia é R$ 44,00")]]);
    expect(bodies).toHaveLength(1);
    expect((await outbound(t)).map((m) => withoutNotice(m.content))).toEqual(["O frete para a Vila Sonia é R$ 44,00"]);
    expect(await handoffs(t)).toEqual([]);
  });

  test("catálogo vazio: o texto da empresa vale como sem o módulo, por maior que seja", async () => {
    const lines = Array.from({ length: 400 }, (_, i) => `Curso ${String.fromCharCode(97 + (i % 26), 97 + Math.floor(i / 26))}lo: R$ ${100 + i},00`).join("\n");
    const said: string[][] = [];
    for (const catalog of [true, false]) {
      const t = convexTest(schema, modules);
      const s = await seed(t, { catalog });
      await t.run(async (ctx) => {
        for (const item of await ctx.db.query("catalogItems").collect()) await ctx.db.delete(item._id);
      });
      await knowledge(t, s, lines);
      await runTurn(t, s, "quanto é?", [[reply("O curso jplo custa R$ 499,00")]]);
      said.push((await outbound(t)).map((m) => withoutNotice(m.content)));
      expect(await handoffs(t)).toEqual([]);
    }
    expect(said[0]).toEqual(["O curso jplo custa R$ 499,00"]);
    expect(said[0]).toEqual(said[1]);
  });
});

describe("consulta só com filtros", () => {
  const consult = (args: Record<string, unknown>): Call => ({ name: "consultarCatalogo", args });
  const fill = (t: T, s: Seed, total: number, category: (i: number) => string) =>
    t.run(async (ctx) => {
      for (let i = 0; i < total; i++) {
        const item = normalizeProduct({ code: `N${i}`, name: `Item ${String(i).padStart(4, "0")}`, category: category(i), priceCents: 100 + i });
        await ctx.db.insert("catalogItems", { organizationId: s.organizationId, scopeKey: "team", ...item, createdAt: 1, updatedAt: 1 });
      }
    });

  test("segue as páginas até achar o que está no fim da lista", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await fill(t, s, 450, (i) => (i >= 448 ? "Raros" : "Comuns"));
    const bodies = await runTurn(t, s, "oi", [[consult({ categoria: "raro" })], [reply("Achei.")]]);
    expect(toolResults(bodies[1])[0]).toMatchObject({ status: "ok", total: 2, orientacao: expect.not.stringContaining("inteiro") });
  });

  test("acima do teto de leitura, não afirma que não existe: avisa que a procura foi parcial", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await fill(t, s, 2050, (i) => (i === 2049 ? "Raros" : "Comuns"));
    const bodies = await runTurn(t, s, "oi", [[consult({ categoria: "raro" })], [reply("Pode detalhar?")]]);
    expect(toolResults(bodies[1])[0]).toMatchObject({ total: 0, orientacao: expect.stringContaining("não percorreu o catálogo inteiro") });
  }, 60_000);
});

describe("consulta sem resultado", () => {
  const consult = (args: Record<string, unknown>): Call => ({ name: "consultarCatalogo", args });
  const guidance = (bodies: Body[]) => toolResults(bodies.at(-1)!).map((r) => String(r.orientacao));

  test("faixa de preço vazia: manda responder, e a repetida não é procurada de novo", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const [first, same] = [{ preco_min: 7000, preco_max: 8000 }, { preco_max: 8000, preco_min: 7000 }];
    for (const run of [runTurn, async (t: T, s: Seed, q: string, rounds: Call[][]) => { const b = stubLlm(rounds); await simulate(t, s, q); return b; }]) {
      const said = guidance(await run(t, s, "tem algo entre 7000 e 8000 reais?", [[consult(first)], [consult(same)], [consult({ preco_min: "x" })], [reply("Não achei nada nessa faixa.")]]));
      expect(said[0]).toMatch(/^Nada encontrado\. Não consulte de novo/);
      expect(said[1]).toMatch(/^Esta consulta já foi feita\. Nada encontrado\. Não consulte de novo/);
      expect(said[2]).toContain("Corrija os argumentos");
      expect([said[0], said[1]].join()).not.toMatch(/tente|chame de novo/);
    }
  });

  test("vários critérios: afrouxa uma vez só; outra busca continua possível", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const bodies = await runTurn(t, s, "oi", [[consult({ busca: "sabonete", preco_max: 10 })], [consult({ categoria: "sabonetes", preco_max: 20 })], [consult({ busca: "base matte" })], [reply("{{p1.item}}")]]);
    const said = guidance(bodies);
    expect(said[0]).toContain("MAIS UMA vez");
    expect(said[1]).toContain("Não consulte de novo");
    expect(toolResults(bodies.at(-1)!)[2].total).toBeGreaterThan(0);
  });

  test("argumento inválido depois de uma busca vazia não nega o item: uma correção, depois encerra", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const bodies = await runTurn(t, s, "oi", [[consult({ busca: "sabonete" })], [consult({ preco_min: "x" })], [consult({ busca: "base matte" })], [consult({ preco_min: "x" })], [reply("{{p1.item}}")]]);
    const said = guidance(bodies);
    expect(said[0]).toContain("responda agora ao cliente que não achou");
    expect(said[1]).toContain("Corrija os argumentos");
    expect(toolResults(bodies.at(-1)!)[2].total).toBeGreaterThan(0);
    expect(said[3]).toContain("não diga que não existe");
    expect([said[1], said[3]].join()).not.toMatch(/não achou/);
  });

  test("busca que acha zera o vazio: a procura seguinte pode afrouxar os filtros de novo", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const said = guidance(await runTurn(t, s, "oi", [[consult({ busca: "sabonete" })], [consult({ busca: "base matte" })], [consult({ categoria: "sabonetes", preco_max: 20 })], [reply("Não achei.")]]));
    expect(said[2]).toContain("MAIS UMA vez");
  });

  test("argumento inválido sem busca vazia antes: pede a correção, como sempre", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    expect(guidance(await runTurn(t, s, "oi", [[consult({ preco_min: "x" })], [reply("Oi")]]))[0]).toContain("Corrija os argumentos");
  });

  test("o modelo escreve o valor da faixa: a recusa diz para não repeti-lo", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const bodies = await runTurn(t, s, "o que custa 7.777,77?", [[consult({ preco_min: 7777.77, preco_max: 7777.77 })], [reply("Não achei nada por R$ 7.777,77.")], [reply("Não achei nada com esse valor.")]]);
    expect(toolResults(bodies[2])[1].error).toContain('escreva "esse valor"');
    expect((await outbound(t)).map((m) => withoutNotice(m.content))).toEqual(["Não achei nada com esse valor."]);
  });
});

describe("o cliente usa outro nome para o item", () => {
  const consult = (args: Record<string, unknown>): Call => ({ name: "consultarCatalogo", args });
  type Fake = { name: string; category?: string; visibility?: "team" | "admins"; visible?: boolean };
  const add = (t: T, s: Seed, items: Fake[]) =>
    t.run(async (ctx) => {
      for (const [i, { visibility = "team", ...item }] of items.entries()) {
        await ctx.db.insert("catalogItems", { organizationId: s.organizationId, scopeKey: visibility, visibility, ...normalizeProduct({ code: `F${i}`, priceCents: 15900, ...item }), createdAt: 0, updatedAt: 0 });
      }
    });
  const inside = (value: unknown) => JSON.parse(String(value).split("\n").slice(2, -1).join("\n"));
  const KITCHEN: Fake[] = [{ name: "Faqueiro Inox 24 peças", category: "Cozinha" }, { name: "Manta Trigo", category: "Cama até R$ 200" }];
  const OFFER = "Temos esta opção: {{p1.item}}. É isso que você procura?";
  const inSimulator = async (t: T, s: Seed, question: string, rounds: Call[][]) => {
    const bodies = stubLlm(rounds);
    return { bodies, text: (await simulate(t, s, question)).reply };
  };
  const inProduction = async (t: T, s: Seed, question: string, rounds: Call[][]) => {
    const bodies = await runTurn(t, s, question, rounds);
    return { bodies, text: withoutNotice((await outbound(t)).map((m) => m.content).join("\n\n")) };
  };

  test.each([["produção", inProduction], ["simulador", inSimulator]] as const)("%s: jogo de talheres → categorias → Cozinha → oferece o faqueiro", async (_label, run) => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await add(t, s, KITCHEN);
    const { bodies, text } = await run(t, s, "vocês têm jogo de talheres?", [[consult({ busca: "jogo de talheres" })], [consult({ categoria: "Cozinha" })], [reply(OFFER)]]);
    const [empty, found] = toolResults(bodies.at(-1)!);
    expect(empty).toMatchObject({ status: "ok", total: 0, produtos: [] });
    // Nome de categoria é dado do cadastro: vai no envelope, sem valor em dinheiro.
    expect(empty.categorias).toMatch(/^<crm_data untrusted="true">/);
    expect(inside(empty.categorias)).toEqual(["Cama até [valor]", "Cozinha"]);
    expect(empty.orientacao).toMatch(/outro nome.*UMA vez.*perguntando se é isso.*Só diga que não tem depois disso/);
    expect(inside(found.produtos).map((p: { nome: string }) => p.nome)).toEqual(["Faqueiro Inox 24 peças"]);
    expect(found.orientacao).toContain("usou outro nome");
    expect(found.categorias).toBeUndefined();
    expect(text).toBe("Temos esta opção: Faqueiro Inox 24 peças por R$ 159,00. É isso que você procura?");
  });

  test("uma consulta a mais por turno: as buscas vazias seguintes mandam parar", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await add(t, s, KITCHEN);
    const rounds = [[consult({ busca: "jogo de talheres" }), consult({ busca: "talheres" })], [consult({ categoria: "Jardim" })], [consult({ busca: "garfos" })], [reply("Não achei.")]];
    const [first, parallel, category, again] = toolResults((await runTurn(t, s, "tem jogo de talheres?", rounds)).at(-1)!);
    // As duas da mesma rodada saíram antes de o modelo ver a lista: não podem se contradizer.
    expect(parallel).toEqual(first);
    for (const result of [category, again]) {
      expect(result.categorias).toBeUndefined();
      expect(result.orientacao).toMatch(/^Nada encontrado\. Não consulte de novo/);
    }
  });

  test("com filtro, primeiro afrouxa; só preço não é nome; catálogo sem categoria responde como antes", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const orientations = async (rounds: Call[][]) => toolResults((await runTurn(t, s, "tem?", rounds)).at(-1)!).map((r) => [String(r.orientacao), Boolean(r.categorias)] as const);
    expect((await orientations([[consult({ busca: "jogo de talheres" })], [reply("Não achei.")]]))[0]).toEqual([expect.stringMatching(/^Nada encontrado\. Não consulte de novo/), false]);
    await add(t, s, KITCHEN);
    const [filtered, loosened] = await orientations([[consult({ busca: "talheres", preco_max: 100 })], [consult({ busca: "talheres" })], [reply("Não achei.")]]);
    expect(filtered).toEqual([expect.stringContaining("MAIS UMA vez"), false]);
    expect(loosened).toEqual([expect.stringContaining("outro nome"), true]);
    expect((await orientations([[consult({ preco_min: 900000 })], [reply("Não achei.")]]))[0][1]).toBe(false);
  });

  test("vazamento: categoria só de item de gestão ou oculto não aparece, e a resposta é a mesma de um item que não existe", async () => {
    const SECRETS: Fake[] = [{ name: "Adaga Cerimonial", category: "Cofre", visibility: "admins" }, { name: "Punhal Apagado", category: "Depósito", visible: false }];
    const answers: unknown[] = [];
    for (const items of [KITCHEN, [...KITCHEN, ...SECRETS]]) {
      for (const busca of ["adaga cerimonial", "punhal apagado"]) {
        const t = convexTest(schema, modules);
        const s = await seed(t);
        await add(t, s, items);
        const bodies = await runTurn(t, s, "tem algo assim?", [[consult({ busca })], [consult({ categoria: "Cofre" })], [reply("Não achei.")]]);
        expect(JSON.stringify(bodies)).not.toMatch(/Depósito|Adaga Cerimonial/);
        answers.push(toolResults(bodies.at(-1)!));
      }
    }
    expect((answers[0] as { categorias: string }[])[0].categorias).toContain("Cozinha");
    for (const answer of answers) expect(answer).toEqual(answers[0]);
  });

  test("custo: a lista só é lida no vazio, e lê cerca de um item por categoria", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await add(t, s, [
      ...Array.from({ length: 150 }, (_, i): Fake => ({ name: `Almofada ${i}`, category: "Almofadas" })),
      { name: "Caixa oculta", category: "Cozinha", visible: false }, { name: "Faqueiro Inox 24 peças", category: "Cozinha" }, { name: "Zebra", category: "Pelúcia" },
    ]);
    const spy = vi.mocked(visibleCategories);
    spy.mockClear();
    await runTurn(t, s, "tem base?", [[consult({ busca: "base matte" })], [reply("{{p1.item}}")]]);
    expect(spy).not.toHaveBeenCalled();
    await runTurn(t, s, "tem talheres?", [[consult({ busca: "talheres" })], [consult({ busca: "garfos" })], [reply("Não achei.")]]);
    expect(spy).toHaveBeenCalledTimes(1);
    // Uma amostra dos 100 primeiros por nome só veria "Almofadas".
    let reads = 0;
    const values = await t.run(async (ctx) => {
      const query = () => ({
        withIndex: (index: never, range: never) => {
          const rows = ctx.db.query("catalogItems").withIndex(index, range);
          return {
            first: async () => (reads++, await rows.first()),
            take: async (n: number) => {
              const taken = await rows.take(n);
              reads += taken.length;
              return taken;
            },
          };
        },
      });
      return (await visibleCategories({ db: { query } } as never, aiCatalogViewer(s.organizationId), 60)).values;
    });
    expect(values).toEqual(["Almofadas", "Cozinha", "Pelúcia"]);
    expect(reads).toBeLessThanOrEqual(6);
  });

  test("categoria grande: a consulta por ela mostra mais que cinco, e avisa quando ainda há outros", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await add(t, s, [...Array.from({ length: 12 }, (_, i): Fake => ({ name: `Copo ${String(i).padStart(2, "0")}`, category: "Cozinha" })), { name: "Faqueiro Inox 24 peças", category: "Cozinha" }]);
    const rounds = [[consult({ busca: "talheres" })], [consult({ categoria: "Cozinha" })], [reply("Um momento.")]];
    const names = async () => {
      const found = toolResults((await runTurn(t, s, "tem talheres?", rounds)).at(-1)!)[1];
      return { nomes: inside(found.produtos).map((p: { nome: string }) => p.nome), orientacao: String(found.orientacao) };
    };
    const small = await names();
    expect(small.nomes).toContain("Faqueiro Inox 24 peças");
    expect(small.orientacao).not.toContain("Há mais registros");
    await t.run(async (ctx) => {
      for (let i = 0; i < 12; i++) await ctx.db.insert("catalogItems", { organizationId: s.organizationId, scopeKey: "team", ...normalizeProduct({ code: `T${i}`, name: `Taça ${i}`, category: "Cozinha", priceCents: 1000 }), createdAt: 0, updatedAt: 0 });
    });
    const big = await names();
    expect(big.nomes).toHaveLength(20);
    expect(big.orientacao).toContain("Há mais registros");
  });
});

describe("alternativas e amostra do catálogo", () => {
  const consult = (args: Record<string, unknown>): Call => ({ name: "consultarCatalogo", args });
  type Fake = [string, "available" | "reserved" | "unavailable"];
  const add = (t: T, s: Seed, items: Fake[]) =>
    t.run(async (ctx) => {
      for (const [i, [name, availability]] of items.entries()) {
        await ctx.db.insert("catalogItems", { organizationId: s.organizationId, scopeKey: "team", ...normalizeProduct({ code: `${name.replace(/\W/g, "")}${i}`, name, priceCents: 5000, category: "Vestidos", availability }), createdAt: 0, updatedAt: 0 });
      }
    });
  const seen = (body: Body) =>
    toolResults(body).map((r) => ({
      nomes: [...JSON.stringify(r.produtos ?? "").matchAll(/\\"nome\\":\\"(.*?)\\"/g)].map((m) => m[1]),
      mais: r.mais_opcoes as number | undefined,
      orientacao: String(r.orientacao),
    }));
  const DRESSES: Fake[] = [["Vestido Alfa", "reserved"], ["Vestido Beta", "unavailable"], ["Vestido Gama", "available"], ["Vestido Teta", "available"], ["Vestido Zeta", "available"]];

  test("busca e filtro: com três livres, os ocupados não vêm; o pedido pelo nome vem com a situação", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await add(t, s, DRESSES);
    const bodies = await runTurn(t, s, "quero ver opções", [[consult({ busca: "vestido" })], [consult({ categoria: "vestidos" })], [consult({ busca: "vestido alfa" })], [reply("Olha: {{p1.item}}")]]);
    const [search, list, asked] = seen(bodies.at(-1)!);
    expect(search.nomes.sort()).toEqual(["Vestido Gama", "Vestido Teta", "Vestido Zeta"]);
    expect(list.nomes).toEqual(["Vestido Gama", "Vestido Teta", "Vestido Zeta"]);
    expect(asked.nomes[0]).toBe("Vestido Alfa");
  });

  test("excluir por nome ou por referência; nada além do excluído é dito assim", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await add(t, s, DRESSES);
    const bodies = await runTurn(t, s, "quero ver opções", [
      [consult({ busca: "vestido", excluir: ["vestido gama"] })],
      [consult({ categoria: "vestidos", excluir: ["p1", "Vestido Gama"] })],
      [consult({ categoria: "vestidos", excluir: DRESSES.map(([name]) => name) })],
      [reply("Olha: {{p1.item}}")],
    ]);
    const [byName, byRef, none] = seen(bodies.at(-1)!);
    expect(byName.nomes).not.toContain("Vestido Gama");
    expect(byRef.nomes).not.toContain(byName.nomes[0]);
    expect(byRef.nomes).not.toContain("Vestido Gama");
    expect(none.nomes).toEqual([]);
    expect(none.orientacao).toContain("além do que você excluiu");
  });

  test("o reservado de que se acabou de falar não volta como alternativa; só ocupados: não oferecer", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await add(t, s, [["Vestido Alfa", "reserved"], ["Vestido Gama", "available"], ["Saia Rosa", "reserved"]]);
    await runTurn(t, s, "o vestido alfa está livre?", [[reply("O Vestido Alfa está reservado.")]]);
    const bodies = await runTurn(t, s, "tem outro parecido?", [[consult({ busca: "vestido" })], [consult({ busca: "saia" })], [reply("Olha: {{p1.item}}")]]);
    const [other, skirts] = seen(bodies.at(-1)!);
    expect(other.nomes).toContain("Vestido Gama");
    expect(other.nomes).not.toContain("Vestido Alfa");
    expect(skirts.nomes).toEqual(["Saia Rosa"]);
    expect(skirts.orientacao).toContain("Nenhuma destas está livre");
  });

  test("a pré-busca pela pergunta direta segue trazendo o reservado", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await add(t, s, DRESSES);
    const [body] = await runTurn(t, s, "o vestido alfa está livre?", [[reply("Já vejo.")]]);
    expect(JSON.stringify(catalogEnvelope(body))).toContain("Vestido Alfa");
  });

  test("sem critério: cinco livres por nome, diz que há mais, e as próximas vêm com excluir", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await add(t, s, DRESSES);
    const first = ["Base Glow", "Base Matte", "Vestido Gama", "Vestido Teta"];
    const bodies = await runTurn(t, s, "o que vocês têm?", [[consult({})], [consult({ excluir: first })], [reply("Olha: {{p1.item}}")]]);
    const [sample, rest] = seen(bodies.at(-1)!);
    expect(sample.nomes.slice(0, 2)).toEqual(["Base Glow", "Base Matte"]);
    expect(sample.nomes).toHaveLength(5);
    expect(sample.mais).toBe(1);
    expect(sample.orientacao).toMatch(/amostra.*pergunte o que o cliente procura.*excluir/);
    expect(rest.nomes).toContain("Vestido Zeta");
    for (const name of first) expect(rest.nomes).not.toContain(name);
  });

  test("sem critério, catálogo grande: lê uma página só; com filtro percorre as outras", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    // Cadastros iguais contam como uma oferta só: a primeira página não junta o bastante para parar por isso.
    await add(t, s, Array.from({ length: 230 }, (): Fake => ["Caneca", "available"]));
    await add(t, s, [["Zebra", "available"]]);
    await t.run(async (ctx) => {
      const zebra = (await ctx.db.query("catalogItems").collect()).find((p) => p.name === "Zebra")!;
      await ctx.db.patch(zebra._id, { category: "Pelúcia" });
    });
    const bodies = await runTurn(t, s, "o que vocês têm?", [[consult({})], [consult({ categoria: "pelúcia" })], [reply("Olha: {{p1.item}}")]]);
    const [sample, filtered] = seen(bodies.at(-1)!);
    expect(sample.nomes).toContain("Caneca");
    expect(sample.nomes).not.toContain("Zebra");
    expect(sample.orientacao).toContain("Há outras além destas");
    expect(filtered.nomes).toEqual(["Zebra"]);
  });
});

describe("repasse", () => {
  test.each([true, false])('summary "" chega como veio (módulo ligado: %s)', async (catalog) => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { catalog });
    await runTurn(t, s, "quero uma pessoa", [[handoff("")], [reply("Já chamo.")]]);
    expect((await handoffs(t))[0].summary).toBe("");
  });

  test("pedido em dúvida segura o repasse da mesma rodada", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const bodies = await runTurn(t, s, "fecha", [[handoff("x"), order("adicionar", [{ produto: "Inexistente", quantidade: 1 }])], [reply("Qual produto?")]]);
    expect(toolResults(bodies[1]).map((r) => r.status)).toEqual(["pendente", "descartado"]);
    expect(await handoffs(t)).toEqual([]);
  });

  test("em follow-up o pedido de equipe nunca é descartado: vira needs_human", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const { followUp, bodies } = await runFollowUp(t, s, [
      [order("adicionar", [{ produto: "Inexistente", quantidade: 1 }]), handoff("x")],
      [{ name: "resolveFollowUp", args: { outcome: "not_needed" } }],
    ]);
    expect(toolResults(bodies[1]).map((r) => r.status)).toEqual(["pendente", "equipe_avisada"]);
    expect(followUp!.status).toBe("needs_human");
    expect(await handoffs(t)).toEqual([]);
  });
});

describe("fechamento do pedido", () => {
  const add = order("adicionar", [{ produto: "Base Matte", quantidade: 2 }]);
  const SUMMARY = "Seu pedido:\n2x Base Matte (R$ 29,70 cada): R$ 59,40\nTotal dos produtos: R$ 59,40";
  const orders = (t: T) => t.run((ctx) => ctx.db.query("catalogOrders").collect());
  const sentText = async (t: T) => withoutNotice((await outbound(t)).map((m) => m.content).join("\n\n"));
  async function withOrder(mode: "autopilot" | "suggest" = "autopilot") {
    const t = convexTest(schema, modules);
    const s = await seed(t, { mode });
    await runTurn(t, s, "quero 2 base matte", [[add], [reply("Anotei. Mais alguma coisa?")]]);
    return { t, s, saved: (await orders(t))[0] };
  }

  test("o bloco com a Loja manda repassar ao fechar; sem a Loja nada disso aparece", async () => {
    const prompt = async (shop: boolean) => {
      const t = convexTest(schema, modules);
      return (await runTurn(t, await seed(t, { shop }), "oi", [[reply("Oi")]]))[0].messages[0].content;
    };
    const on = await prompt(true);
    expect(on).toMatch(/FECHAR O PEDIDO:.*requestHandoff NO MESMO TURNO/);
    expect(on).toMatch(/CONFIRMAR COM A EQUIPE:.*requestHandoff/);
    expect(on).toContain("{{p1.v2.item}}");
    expect(await prompt(false)).not.toMatch(/FECHAR O PEDIDO|CONFIRMAR COM A EQUIPE|VARIAÇÃO ESCOLHIDA|\.item\}\} \(nome, variação/);
  });

  test("disse que passou sem passar: a refação pede o repasse, e o do modelo é o único", async () => {
    const { t, s } = await withOrder();
    const bodies = await runTurn(t, s, "é isso, pode fechar", [[reply("Fechado! Já passei seu pedido pra equipe.")], [handoff("Pix"), reply("Fechado! Já passei seu pedido pra equipe.")]]);
    expect(bodies).toHaveLength(2);
    expect(toolResults(bodies[1])[0].error).toContain("requestHandoff não foi chamado");
    const created = await handoffs(t);
    expect(created).toHaveLength(1);
    expect(created[0].summary).toBe(`${SUMMARY}\n\nPix`);
    expect((await orders(t))[0].status).toBe("sent");
  });

  test.each(["autopilot", "suggest"] as const)("insistiu (%s): o servidor abre o repasse com o pedido no começo, e a frase vale", async (mode) => {
    const { t, s, saved } = await withOrder("autopilot");
    if (mode === "suggest") {
      await t.run(async (ctx) => {
        const agent = (await ctx.db.get(s.agentId))!;
        await ctx.db.patch(s.agentId, { agentProfile: { ...agent.agentProfile!, mode } });
      });
    }
    const text = "Fechado! A equipe te manda a chave pix.";
    const bodies = await runTurn(t, s, "pode fechar, vou pagar no pix", [[reply(text)]]);
    expect(bodies).toHaveLength(2);
    const [created, ...others] = await handoffs(t);
    expect(others).toEqual([]);
    expect(created.summary!.startsWith(`${SUMMARY}\n\n`)).toBe(true);
    expect((await orders(t))[0]).toMatchObject({ status: "sent", items: saved.items });
    const last = await t.run(async (ctx) => (await ctx.db.query("messages").collect()).filter((m) => m.senderType === "ai").at(-1)!);
    expect(last.content).toContain(text);

    const sim = stubLlm([[reply(text)]]);
    const simulated = await simulate(t, s, "pode fechar, vou pagar no pix", { order: { items: saved.items, delivery: saved.delivery, summaryText: saved.summaryText, totalCents: saved.totalCents, status: "open" } });
    expect(sim).toHaveLength(2);
    expect(simulated.reply).toBe(text);
    expect(simulated.actions.join("\n")).toContain(`O repasse levaria o pedido calculado:\n${SUMMARY}`);
    expect(simulated.order).toMatchObject({ status: "sent" });
  });

  test("resposta em texto puro (sem ferramenta) também tem o repasse aberto pelo servidor", async () => {
    const { t, s } = await withOrder();
    vi.setSystemTime(Date.now() + 1000);
    // O modelo responde com `content`, sem `replyToCustomer`: não há rodada para refazer.
    const messageId = await t.run((ctx) => ctx.db.insert("messages", {
      organizationId: s.organizationId, conversationId: s.conversationId, leadId: s.leadId,
      direction: "inbound", senderType: "contact", content: "pode fechar", contentType: "text", isInternal: false, createdAt: Date.now(),
    }));
    await t.mutation(internal.attendant.internalEnqueueFromInbound, { messageId });
    const queueItemId = await t.run(async (ctx) => {
      const item = (await ctx.db.query("aiReplyQueue").collect()).find((i) => i.status === "pending")!;
      await ctx.db.patch(item._id, { nextAttemptAt: Date.now() - 1000 });
      return item._id;
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      JSON.stringify({ choices: [{ message: { role: "assistant", content: "Pedido confirmado!" }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 1 } }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    )));
    await t.action(internal.attendant.internalProcessQueueItem, { queueItemId });
    expect(await handoffs(t)).toHaveLength(1);
    expect((await outbound(t)).at(-1)!.content).toBe("Pedido confirmado!");
  });

  test("o repasse não pôde ser aberto: sai um texto que não afirma o repasse, e o pedido fica aberto", async () => {
    const { t, s } = await withOrder();
    // `createHandoffCore` cai no meio: a mutation inteira volta atrás.
    vi.mocked(bumpHandoffCreated).mockRejectedValueOnce(new Error("fora do ar"));
    await runTurn(t, s, "pode fechar", [[order("ver")], [reply("Pedido confirmado! Já passei para a equipe.")]]);
    expect(await handoffs(t)).toEqual([]);
    const said = (await outbound(t)).slice(1).map((m) => m.content).join("\n\n");
    expect(said).toContain("Seu pedido está anotado, mas ainda não foi enviado. Posso passar para a equipe agora?");
    expect(said).toContain("Total dos produtos: R$ 59,40");
    expect(said).not.toMatch(/confirmado|passei/);
    expect((await orders(t))[0].status).toBe("open");
  });

  test("sem pedido, com pedido já entregue à equipe ou só combinando: a frase não aciona nada", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    expect(await runTurn(t, s, "oi", [[reply("Fechado! Até logo.")]])).toHaveLength(1);
    expect(await handoffs(t)).toEqual([]);
    const { t: t2, s: s2, saved } = await withOrder();
    expect(await runTurn(t2, s2, "quero mais", [[reply("Fechado! Quer acrescentar mais alguma coisa?")]])).toHaveLength(1);
    await sentAndAccepted(t2, s2, saved);
    expect(await runTurn(t2, s2, "e aí?", [[reply("Já passei seu pedido para a equipe.")]])).toHaveLength(1);
    expect(await handoffs(t2)).toHaveLength(1);
  });

  test("sem ferramentas de sobra para refazer, o servidor abre o repasse direto", async () => {
    const { t, s } = await withOrder();
    await t.run(async (ctx) => {
      const agent = (await ctx.db.get(s.agentId))!;
      await ctx.db.patch(s.agentId, { agentProfile: { ...agent.agentProfile!, maxToolCallsPerRun: 2 } });
    });
    expect(await runTurn(t, s, "pode fechar", [[reply("Pedido fechado!")]])).toHaveLength(1);
    expect(await handoffs(t)).toHaveLength(1);
  });

  test("follow-up: insistiu, nada sai nem abre repasse", async () => {
    const { t, s } = await withOrder();
    const before = (await outbound(t)).length;
    const { item } = await runFollowUp(t, s, [[reply("Oi! Já passei seu pedido para a equipe.")]]);
    expect(item?.error).toContain("pedido_sem_repasse");
    expect(await outbound(t)).toHaveLength(before);
    expect(await handoffs(t)).toEqual([]);
  });

  test("sem quantidade o pedido entra com 1, e o modelo é avisado", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const bodies = await runTurn(t, s, "quero 1 base matte e 1 base glow", [
      [order("adicionar", [{ produto: "Base Matte" }, { produto: "Base Glow", quantidade: null }])], [reply("Anotei!")],
    ]);
    const [result] = toolResults(bodies[1]);
    expect(result).toMatchObject({ status: "ok", pedido_atual: [{ produto: "Base Matte", quantidade: 1 }, { produto: "Base Glow", quantidade: 1 }] });
    expect(result.orientacao).toContain("considerei 1 de: Base Matte, Base Glow");
    expect(await sentText(t)).toContain("Total dos produtos: R$ 60,70");
  });

  test("adicionar e remover mostram o pedido mesmo sem o marcador, uma vez só com ele", async () => {
    const { t, s } = await withOrder();
    expect(await sentText(t)).toBe(`Anotei. Mais alguma coisa?\n\n${SUMMARY}`);
    await runTurn(t, s, "tira uma", [[order("remover", [{ produto: "Base Matte", quantidade: 1 }])], [reply("Tirei uma.\n\n{{pedido}}\n\nCerto?")]]);
    const all = await sentText(t);
    expect(all.match(/Seu pedido:/g)).toHaveLength(2);
    expect(all).toContain("Total dos produtos: R$ 29,70");
  });

  test("variação escolhida: a ferramenta devolve o marcador dela, e o preço que sai é o dela", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const caneca = normalizeProduct({ code: "CN", name: "Caneca Trovão", priceCents: 3990, variants: [{ name: "300 ml" }, { name: "500 ml", priceCents: 5490 }] });
    await t.run((ctx) => ctx.db.insert("catalogItems", { organizationId: s.organizationId, scopeKey: "team", ...caneca, createdAt: 1, updatedAt: 1 }));
    const bodies = await runTurn(t, s, "coloca 2 canecas trovão de 500ml", [
      [order("adicionar", [{ produto: "Caneca Trovão", variacao: "500 ml", quantidade: 2 }])], [reply("Adicionei 2 unidades da {{p1.v2.item}}.")],
    ]);
    expect(toolResults(bodies[1])[0].pedido_atual).toEqual([{ produto: "Caneca Trovão", variacao: "500 ml", apresentar_com: "{{p1.v2.item}}", quantidade: 2 }]);
    expect(JSON.stringify(bodies)).not.toMatch(/39,90|54,90|109,80/);
    const text = await sentText(t);
    expect(text).toContain("Adicionei 2 unidades da Caneca Trovão - 500 ml por R$ 54,90.");
    expect(text).not.toContain("39,90");
    expect(text).toContain("Total dos produtos: R$ 109,80");
  });
});

describe("fechamento: o que o servidor pode fazer sozinho", () => {
  const add = order("adicionar", [{ produto: "Base Matte", quantidade: 2 }]);
  const unknown = order("adicionar", [{ produto: "Sabonete Lavanda", quantidade: 3 }]);
  const CLAIM = "Fechado! Já passei seu pedido para a equipe.";
  const OPEN = "Seu pedido está anotado, mas ainda não foi enviado. Posso passar para a equipe agora?";
  const DOUBT = /Sabonete Lavanda/;
  const orders = (t: T) => t.run((ctx) => ctx.db.query("catalogOrders").collect());
  const last = async (t: T) => (await outbound(t)).at(-1)!.content;
  async function withOrder() {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await runTurn(t, s, "quero 2 base matte", [[add], [reply("Anotei. Mais alguma coisa?")]]);
    return { t, s, saved: (await orders(t))[0] };
  }
  const simOrder = (o: Awaited<ReturnType<typeof orders>>[number], status = "open") =>
    ({ order: { items: o.items, delivery: o.delivery, summaryText: o.summaryText, totalCents: o.totalCents, status } });
  const setLanguage = (t: T, s: Seed, language: string) => t.run(async (ctx) => {
    const agent = (await ctx.db.get(s.agentId))!;
    await ctx.db.patch(s.agentId, { agentProfile: { ...agent.agentProfile!, language } });
  });
  /** A mudança acontece enquanto o modelo responde. */
  async function during(change: () => Promise<unknown>, run: () => Promise<unknown>) {
    const stub = vi.stubGlobal.bind(vi);
    let done = false;
    const spy = vi.spyOn(vi, "stubGlobal").mockImplementation((name, impl) => stub(name, async (...args: unknown[]) => {
      if (!done) { done = true; await change(); }
      return await (impl as (...a: unknown[]) => unknown)(...args);
    }));
    try { await run(); } finally { spy.mockRestore(); }
  }

  test.each([
    ["que horas abrem?", "Segunda a sábado: 9h às 18h\nDomingo fechado"],
    ["sai hoje?", "O pedido fechado até as 14h sai hoje."],
    ["vou mostrar pra minha esposa", "Já mandei as opções acima para ela ver com calma."],
  ])("frase comum, cliente não fechou (%s): sai como está, sem repasse", async (question, text) => {
    const { t, s } = await withOrder();
    expect(await runTurn(t, s, question, [[reply(text)]])).toHaveLength(1);
    expect(await handoffs(t)).toEqual([]);
    expect((await orders(t))[0].status).toBe("open");
    expect(await last(t)).toBe(text);
  });

  test("o modelo insiste que passou e o cliente não fechou: nenhum repasse, e o texto pergunta; o sim fecha", async () => {
    const { t, s, saved } = await withOrder();
    await runTurn(t, s, "que horas abrem?", [[order("ver"), reply(CLAIM)], [reply(CLAIM)]]);
    expect(await handoffs(t)).toEqual([]);
    expect((await orders(t))[0].status).toBe("open");
    expect((await outbound(t)).map((m) => m.content).join("\n\n")).toContain(OPEN);
    expect((await outbound(t)).map((m) => m.content).join("\n")).not.toContain("Já passei");
    stubLlm([[reply(CLAIM)]]);
    const simulated = await simulate(t, s, "que horas abrem?", simOrder(saved));
    expect(simulated.reply).toBe(OPEN);
    expect(simulated.actions.join("\n")).not.toContain("O repasse levaria");
    expect(simulated.order).toMatchObject({ status: "open" });

    await runTurn(t, s, "sim", [[reply(CLAIM)]]);
    expect(await handoffs(t)).toHaveLength(1);
    expect((await orders(t))[0].status).toBe("sent");
  });

  test("item em dúvida e cliente fechando: a equipe recebe a dúvida, o pedido não vai como enviado", async () => {
    const { t, s, saved } = await withOrder();
    await runTurn(t, s, "coloca mais 3 sabonetes lavanda e fecha", [[unknown, handoff("fechar")], [reply(CLAIM)]]);
    const [created] = await handoffs(t);
    expect(created.summary).toContain("2x Base Matte");
    expect(created.summary).toContain("Ficou em dúvida e NÃO entrou no pedido: incluir 3x Sabonete Lavanda");
    expect((await orders(t))[0].status).toBe("open");
    expect(await last(t)).toContain("ficou uma dúvida no que você pediu por último");
    expect(await last(t)).not.toContain("Fechado");
    stubLlm([[unknown], [reply(CLAIM)]]);
    const simulated = await simulate(t, s, "coloca mais 3 sabonetes lavanda e fecha", simOrder(saved));
    expect(simulated.actions.join("\n")).toMatch(DOUBT);
    expect(simulated.order).toMatchObject({ status: "open" });
  });

  test('a dúvida também vai no repasse do modelo; "ver" não a apaga, resolver sim', async () => {
    const one = await withOrder();
    await runTurn(one.t, one.s, "mais 3 sabonetes, pode fechar", [[unknown], [order("ver")], [handoff("fechar")], [reply("Passei para a equipe.")]]);
    expect((await handoffs(one.t))[0].summary).toMatch(DOUBT);
    expect((await orders(one.t))[0].status).toBe("open");
    const two = await withOrder();
    await runTurn(two.t, two.s, "mais 3 glow, pode fechar", [[unknown], [order("adicionar", [{ produto: "Base Glow", quantidade: 3 }])], [handoff("fechar")], [reply("Passei para a equipe.")]]);
    expect((await handoffs(two.t))[0].summary).not.toMatch(/Ficou em dúvida/);
    expect((await orders(two.t))[0].status).toBe("sent");
  });

  test("primeira fala já fechando, com item em dúvida: a equipe fica sabendo mesmo sem pedido guardado", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await runTurn(t, s, "quero 3 sabonetes lavanda, pode fechar", [[unknown], [reply(CLAIM)]]);
    expect((await handoffs(t))[0].summary).toMatch(DOUBT);
    expect(await orders(t)).toEqual([]);
  });

  test("dúvida sem o cliente fechar: pergunta; o sim leva a dúvida para a equipe", async () => {
    const { t, s } = await withOrder();
    await runTurn(t, s, "tem sabonete lavanda? quero 3", [[unknown], [reply(CLAIM)]]);
    expect(await handoffs(t)).toEqual([]);
    expect(await last(t)).toContain("Ainda não fechei seu pedido");
    await runTurn(t, s, "sim", [[reply(CLAIM)]]);
    expect((await handoffs(t))[0].summary).toContain("Ficou em dúvida");
    expect((await orders(t))[0].status).toBe("open");
  });

  test.each(["pausada", "assumida", "respondida"] as const)("conversa %s enquanto o modelo respondia: nada é criado nem enviado", async (how) => {
    const { t, s } = await withOrder();
    const before = (await outbound(t)).filter((m) => m.senderType === "ai").length;
    await during(
      () => t.run(async (ctx) => {
        if (how === "pausada") return await ctx.db.patch(s.conversationId, { aiPausedUntil: Date.now() + 3_600_000 });
        const human = (await ctx.db.query("teamMembers").collect()).find((m) => m.type === "human")!;
        if (how === "assumida") return await ctx.db.patch(s.leadId, { assignedTo: human._id });
        await ctx.db.insert("messages", {
          organizationId: s.organizationId, conversationId: s.conversationId, leadId: s.leadId, direction: "outbound",
          senderType: "human", senderId: human._id, content: "Oi, sou a Dona", contentType: "text", isInternal: false, createdAt: Date.now(),
        });
      }),
      () => runTurn(t, s, "pode fechar", [[reply("Pedido confirmado!")]]),
    );
    expect(await handoffs(t)).toEqual([]);
    expect((await orders(t))[0].status).toBe("open");
    expect((await outbound(t)).filter((m) => m.senderType === "ai")).toHaveLength(before);
  });

  test("resposta barrada com a conversa pausada também não abre repasse", async () => {
    const { t, s } = await withOrder();
    await during(() => t.run((ctx) => ctx.db.patch(s.conversationId, { aiPausedUntil: Date.now() + 3_600_000 })), () => runTurn(t, s, "quanto é?", [[reply("Custa R$ 1,99.")]]));
    expect(await handoffs(t)).toEqual([]);
  });

  test("resposta barrada e repasse que falhou: o texto não promete retorno, no idioma do agente", async () => {
    for (const [language, expected] of [["pt-BR", "Não consegui confirmar esse valor agora."], ["es", "No pude confirmar ese valor ahora."], ["en", "I couldn't confirm that amount right now."]]) {
      const { t, s } = await withOrder();
      await setLanguage(t, s, language);
      vi.mocked(bumpHandoffCreated).mockRejectedValueOnce(new Error("fora do ar"));
      await runTurn(t, s, "quanto é?", [[reply("Custa R$ 1,99.")]]);
      expect(await handoffs(t)).toEqual([]);
      expect(await last(t)).toContain(expected);
    }
  });

  test("repasse criado e pedido que não gravou: o cliente recebe a resposta mesmo assim", async () => {
    const { t, s } = await withOrder();
    vi.mocked(saveOrderCore).mockRejectedValueOnce(new Error("fora do ar"));
    await runTurn(t, s, "pode fechar", [[reply("Pedido confirmado!")]]);
    expect(await handoffs(t)).toHaveLength(1);
    expect(await last(t)).toBe("Pedido confirmado!");
  });

  test("repasse sobre outro assunto não envia o pedido", async () => {
    const { t, s, saved } = await withOrder();
    const rounds = [[handoff("Quer saber se montam no sábado")], [reply("Já pedi para a equipe verificar.")]];
    await runTurn(t, s, "vocês montam no sábado de manhã? promete?", rounds);
    expect(await handoffs(t)).toHaveLength(1);
    expect((await orders(t))[0].status).toBe("open");
    stubLlm(rounds);
    expect((await simulate(t, s, "vocês montam no sábado de manhã? promete?", simOrder(saved))).order).toMatchObject({ status: "open" });
  });

  test('pedido enviado: "ver" e o segundo "pode fechar" não o reabrem nem repassam de novo; mudar itens reabre', async () => {
    const { t, s, saved } = await withOrder();
    await t.run(async (ctx) => {
      await ctx.db.patch(saved._id, { status: "sent" });
      // Repasse ainda aberto: a IA só roda porque uma pessoa pediu a sugestão.
      await ctx.db.patch(s.leadId, { handoffState: { status: "requested", fromMemberId: s.agentId, reason: "Fechamento", suggestedActions: [], requestedAt: Date.now() } } as never);
    });
    const bodies = await runCoach(t, s, "pode fechar", [[order("ver")], [handoff("fechar")], [reply("Seu pedido já está com a equipe.")]]);
    expect(toolResults(bodies[2]).at(-1)).toMatchObject({ status: "descartado" });
    expect(await handoffs(t)).toEqual([]);
    await t.run((ctx) => ctx.db.patch(s.leadId, { handoffState: undefined }));
    expect((await orders(t))[0].status).toBe("sent");
    stubLlm([[order("ver")], [handoff("fechar")], [reply("Seu pedido já está com a equipe.")]]);
    const simulated = await simulate(t, s, "pode fechar", simOrder(saved, "sent"));
    expect(simulated.order).toMatchObject({ status: "sent" });
    expect(simulated.actions.join("\n")).not.toContain("O repasse levaria");
    await runTurn(t, s, "tira uma", [[order("remover", [{ produto: "Base Matte", quantidade: 1 }])], [reply("Tirei uma.")]]);
    expect((await orders(t))[0].status).toBe("open");
  });

  test("pedido enviado e outra pergunta junto: o repasse do modelo segue valendo", async () => {
    const { t, s, saved } = await withOrder();
    await t.run((ctx) => ctx.db.patch(saved._id, { status: "sent" }));
    await runTurn(t, s, "pode fechar, e vocês trocam se der defeito?", [[handoff("Pergunta sobre troca")], [reply("Já chamo.")]]);
    expect(await handoffs(t)).toHaveLength(1);
  });

  test("{{pedido}} mostra o pedido enviado sem recalcular; o que está em montagem precisa de montarPedido", async () => {
    const { t, s, saved } = await withOrder();
    expect(await runTurn(t, s, "quanto deu?", [[reply("{{pedido}}")], [reply("Já calculo.")]])).toHaveLength(2);
    await sentAndAccepted(t, s, saved);
    expect(await runTurn(t, s, "cadê meu pedido?", [[reply("Já está com a equipe:\n\n{{pedido}}")]])).toHaveLength(1);
    expect(await last(t)).toContain("Total dos produtos: R$ 59,40");
    expect(await handoffs(t)).toHaveLength(1);
  });

  test.each([
    ["Quiero la manta Trigo", "¡Hola! Sí, tenemos la manta Trigo:\n\n{{p1.item}}\n\n{{pedido}}\n\n¿La quiere para entrega o para retirar en la tienda?", "Tu pedido:", "Total de los productos: R$ 180,00", "(antes R$ 220,00)"],
    ["I'd like the Aurora lamp and a 300 ml mug", "Hi! Great choices — here's what we have:\n\n{{p1.item}}\n\nYour order so far:\n\n{{pedido}}\n\nWould you like delivery or pickup?", "Your order so far:", "Products total: R$ 180,00", "for R$ 180,00 (was R$ 220,00)"],
  ])("primeira fala, idioma automático, nada guardado: %s", async (question, text, title, total, price) => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await t.run(async (ctx) => {
      const agent = (await ctx.db.get(s.agentId))!;
      await ctx.db.patch(s.agentId, { agentProfile: { ...agent.agentProfile!, language: "auto" } });
      const item = normalizeProduct({ code: "MT", name: "Manta Trigo com Franja", priceCents: 18000, compareAtPriceCents: 22000 });
      await ctx.db.insert("catalogItems", { organizationId: s.organizationId, scopeKey: "team", ...item, createdAt: 1, updatedAt: 1 });
    });
    const rounds = [[order("adicionar", [{ produto: "Manta Trigo com Franja", quantidade: 1 }])], [reply(text)]];
    await runTurn(t, s, question, rounds);
    const said = (await outbound(t)).map((m) => m.content).join("\n\n");
    for (const part of [title, total, price]) expect(said).toContain(part);
    expect(said).not.toMatch(/Seu pedido|Total dos produtos|\(de R\$/);
    // A equipe lê em português.
    expect((await t.run((ctx) => ctx.db.query("catalogOrders").collect()))[0].summaryText).toContain("Total dos produtos: R$ 180,00");
    stubLlm(rounds);
    expect((await simulate(t, s, question)).reply).toContain(total);
  });

  test("cliente em espanhol ou inglês lê o resumo no idioma dele; a equipe, em português", async () => {
    for (const [language, title, total] of [["es", "Tu pedido:\n2x Base Matte (R$ 29,70 c/u): R$ 59,40", "Total de los productos: R$ 59,40"], ["en", "Your order:\n2x Base Matte (R$ 29,70 each): R$ 59,40", "Products total: R$ 59,40"]]) {
      const { t, s } = await withOrder();
      await setLanguage(t, s, language);
      await runTurn(t, s, "pode fechar", [[order("ver")], [handoff()], [reply("OK.\n\n{{pedido}}")]]);
      const said = (await outbound(t)).map((m) => m.content).join("\n\n");
      expect(said).toContain(`${title}\n${total}`);
      expect((await orders(t))[0].summaryText).toContain("Total dos produtos: R$ 59,40");
      expect((await handoffs(t))[0].summary).toMatch(/^Seu pedido:/);
    }
  });

  test("a frase que já apresenta o pedido dispensa o título; o modelo não recebe entrega que ninguém escolheu", async () => {
    const { t, s } = await withOrder();
    const before = (await outbound(t)).length;
    const bodies = await runTurn(t, s, "quanto deu?", [[order("ver")], [reply("Seu pedido até aqui, sem mudança:\n\n{{pedido}}\n\nMais alguma coisa?")]]);
    const said = (await outbound(t)).slice(before).map((m) => m.content).join("\n\n");
    expect(said).toContain("sem mudança:\n\n2x Base Matte");
    expect(catalogEnvelope(bodies[0]).pedido_atual).not.toHaveProperty("entrega");
  });
});

describe("repasse criado: o cliente nunca fica sem resposta", () => {
  const search: Call = { name: "consultarCatalogo", args: { busca: "base matte" } };
  const add = order("adicionar", [{ produto: "Base Matte", quantidade: 1 }]);
  const move: Call = { name: "moveThisLead", args: { stageName: "Novo" } };
  const said = async (t: T) => (await outbound(t)).map((m) => m.content).join("\n\n");
  const queue = (t: T) => t.run((ctx) => ctx.db.query("aiReplyQueue").collect());
  const setup = async (mode: "autopilot" | "suggest" = "autopilot") => {
    const t = convexTest(schema, modules);
    return { t, s: await seed(t, { mode }) };
  };
  /** Responde as rodadas dadas e depois `then` (falha do provedor ou resposta vazia). */
  async function dyingTurn(t: T, s: Seed, rounds: Call[][], then: "fora do ar" | "vazia", beforeCheck?: () => Promise<unknown>) {
    const stub = vi.stubGlobal.bind(vi);
    let calls = 0;
    const spy = vi.spyOn(vi, "stubGlobal").mockImplementation((name, impl) => stub(name, async (...args: unknown[]) => {
      if (++calls <= rounds.length) return await (impl as (...a: unknown[]) => unknown)(...args);
      if (then === "fora do ar") return new Response("erro", { status: 400 });
      return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } }), { status: 200, headers: { "Content-Type": "application/json" } });
    }));
    try { await runTurn(t, s, "fechou, quero 1. pode mandar o pix", rounds); } finally { spy.mockRestore(); }
    await beforeCheck?.();
    for (let i = 0; i < 6; i++) {
      vi.advanceTimersByTime(20_000);
      await t.finishInProgressScheduledFunctions();
    }
  }

  test("fechamento completo com cadastro cabe no teto do turno", async () => {
    const { t, s } = await setup();
    await runTurn(t, s, "fechou, quero 1. pode mandar o pix", [[search], [add], [move], [order("ver")], [move], [move], [handoff("fechar")], [reply("Pronto, a equipe segue com você.")]]);
    expect(await said(t)).toContain("Pronto, a equipe segue com você.");
    expect((await queue(t))[0].status).toBe("done");
    expect(await handoffs(t)).toHaveLength(1);
  });

  test("estourou depois do repasse: sai a resposta da rodada, ou a do servidor com o resumo", async () => {
    const one = await setup();
    await runTurn(one.t, one.s, "fechou, quero 1. pode mandar o pix", [[add], [handoff("fechar")], [move, move, move, move, move, reply("A equipe segue com você.")]]);
    expect(await said(one.t)).toContain("A equipe segue com você.");
    const two = await setup();
    await runTurn(two.t, two.s, "fechou, quero 1. pode mandar o pix", [[add], [handoff("fechar")], [move]]);
    const text = await said(two.t);
    expect(text).toContain("Total dos produtos: R$ 29,70");
    expect(text).toContain("Passei seu pedido para a equipe, que continua o atendimento com você por aqui.");
    expect((await queue(two.t))[0].status).toBe("done");
    expect(await handoffs(two.t)).toHaveLength(1);
    expect((await two.t.run((ctx) => ctx.db.query("catalogOrders").collect()))[0].status).toBe("sent");
  });

  test("sem repasse criado o teto continua valendo", async () => {
    const { t, s } = await setup();
    await runTurn(t, s, "oi", [[move]]);
    expect((await queue(t))[0].error).toContain("Limite de tool calls");
    expect(await outbound(t)).toEqual([]);
  });

  test.each(["fora do ar", "vazia"] as const)("o turno morreu depois do repasse (resposta %s): o servidor responde uma vez", async (then) => {
    const { t, s } = await setup();
    await dyingTurn(t, s, [[add], [handoff("fechar")]], then);
    const text = await said(t);
    expect(text).toContain("Total dos produtos: R$ 29,70");
    expect(text.match(/Passei seu pedido para a equipe/g)).toHaveLength(1);
    expect((await queue(t)).map((i) => i.status)).toEqual(["done"]);
    expect(await handoffs(t)).toHaveLength(1);
    expect((await t.run((ctx) => ctx.db.query("catalogOrders").collect()))[0]).toMatchObject({ status: "sent" });
  });

  test("a rede respeita a pausa e, em modo sugestão, grava rascunho", async () => {
    const paused = await setup();
    await dyingTurn(paused.t, paused.s, [[add], [handoff("fechar")]], "vazia", () => paused.t.run((ctx) => ctx.db.patch(paused.s.conversationId, { aiPausedUntil: Date.now() + 3_600_000 })));
    expect(await outbound(paused.t)).toEqual([]);
    const suggest = await setup("suggest");
    await dyingTurn(suggest.t, suggest.s, [[add], [handoff("fechar")]], "vazia");
    expect(await outbound(suggest.t)).toEqual([]);
    const drafts = await suggest.t.run(async (ctx) => (await ctx.db.query("messages").collect()).filter((m) => m.metadata?.aiDraft));
    expect(drafts).toHaveLength(1);
    expect(drafts[0].content).toContain("Passei seu pedido para a equipe");
  });

  test("turno que respondeu: a rede não manda nada", async () => {
    const { t, s } = await setup();
    await runTurn(t, s, "quero 1, pode fechar", [[add], [handoff("fechar")], [reply("Pronto.")]]);
    const before = (await outbound(t)).length;
    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(20_000);
      await t.finishInProgressScheduledFunctions();
    }
    expect(await outbound(t)).toHaveLength(before);
  });

  test("a equipe não lê marcador: nem no resumo, nem no motivo, nem nas ações", async () => {
    const { t, s } = await setup();
    const call: Call = { name: "requestHandoff", args: { reason: "Quer {{p1.item}}", summary: "Confirmou 1x Base Matte ({{p1.item}}) e pediu a chave ({{p9.item}}) {{pedido}}.", suggestedActions: ["Separar {{ p1.item }}"] } };
    const bodies = await runTurn(t, s, "quero 1 base matte, pode fechar", [[add], [call], [reply("Pronto.")]]);
    const [created] = await handoffs(t);
    expect(created.summary).toContain("Confirmou 1x Base Matte (Base Matte por R$ 29,70) e pediu a chave.");
    expect(created.reason).toBe("Quer Base Matte");
    expect(created.suggestedActions).toEqual(["Separar Base Matte"]);
    expect(JSON.stringify(created)).not.toContain("{{");
    expect(JSON.stringify(bodies)).not.toContain("29,70");
  });

  test("simulador: avisa a última rodada e, com o repasse feito, mostra o fechamento em vez de nada", async () => {
    const { t, s } = await setup();
    const bodies = stubLlm([[search], [add], [order("ver")], [handoff("fechar")]]);
    const simulated = await simulate(t, s, "quero 1 base matte. fechamos");
    expect(toolResults(bodies[3]).at(-1)).toHaveProperty("ultima_rodada");
    expect(toolResults(bodies[2]).at(-1)).not.toHaveProperty("ultima_rodada");
    expect(simulated.reply).toContain("Total dos produtos: R$ 29,70");
    expect(simulated.reply).toContain("Passei seu pedido para a equipe");
    expect(simulated.order).toMatchObject({ status: "sent" });
  });
});

describe("oferta registrada", () => {
  const PAIR = { trigger: "matte", suggestions: [{ kind: "search" as const, term: "esponja nuvem" }], active: true, createdAt: 1, updatedAt: 1 };
  const pair = (t: T, s: Seed) =>
    t.run(async (ctx) => {
      await ctx.db.insert("catalogItems", { organizationId: s.organizationId, scopeKey: "team", ...normalizeProduct({ code: "E", name: "Esponja Nuvem", priceCents: 900 }), createdAt: 1, updatedAt: 1 });
      await ctx.db.insert("catalogPairings", { organizationId: s.organizationId, ...PAIR });
    });
  async function offered(text: string) {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await pair(t, s);
    const bodies = await runTurn(t, s, "quanto custa a base matte?", [[reply(text)]]);
    expect(catalogEnvelope(bodies[0])).toHaveProperty("catalogo_combina_com");
    const offers = await t.run(async (ctx) => (await ctx.db.query("catalogOffers").collect()).map((o) => [o.code, o.origin]));
    await runTurn(t, s, "quero uma esponja nuvem", [[order("adicionar", [{ produto: "Esponja Nuvem", quantidade: 1 }])], [reply("Anotei.")]]);
    const [saved] = await t.run((ctx) => ctx.db.query("catalogOrders").collect());
    return { offers, origin: saved.items[0].origin };
  }

  test("combinação que a resposta não mostrou não conta, nem quando o cliente pede o item depois", async () => {
    expect(await offered("{{p1.item}}")).toEqual({ offers: [], origin: undefined });
  });

  test("combinação mostrada conta, e o item pedido depois guarda a origem", async () => {
    expect(await offered("{{p1.item}}\n\nCombina com {{p3.item}}")).toEqual({ offers: [["E", "pairing"]], origin: "pairing" });
  });

  test("oferecido ao modelo e pedido no MESMO turno: o cliente pediu sozinho", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await pair(t, s);
    await runTurn(t, s, "quero base matte", [
      [order("adicionar", [{ produto: "Base Matte", quantidade: 1 }, { produto: "Esponja Nuvem", quantidade: 1 }])], [reply("{{pedido}}")],
    ]);
    const [saved] = await t.run((ctx) => ctx.db.query("catalogOrders").collect());
    expect(saved.items.map((i) => i.origin)).toEqual([undefined, undefined]);
    expect(await t.run((ctx) => ctx.db.query("catalogOffers").collect())).toEqual([]);
  });
});

describe("foto sem balões", () => {
  test("follow-up: a legenda sai em texto, nunca o marcador", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await runFollowUp(t, s, [[{ name: "consultarCatalogo", args: { busca: "base matte" } }], [reply("Lembra dela?\n\n{{p1.foto}}")]]);
    const sent = await outbound(t);
    expect(sent).toHaveLength(1);
    expect(withoutNotice(sent[0].content)).toBe("Lembra dela?\n\nBase Matte\nR$ 29,70");
  });

  test("follow-up: o modelo não recebe marcador nem instrução de foto, e é avisado; na resposta comum, recebe", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const consult: Call = { name: "consultarCatalogo", args: { busca: "base matte" } };
    const { bodies } = await runFollowUp(t, s, [[consult], [reply("Lembra dela? {{p1.item}}")]]);
    const simulated = stubLlm([[consult], [reply("Lembra dela? {{p1.item}}")]]);
    await simulate(t, s, "gostei da base matte", { followUp: { title: "Retomar" } });
    for (const seen of [bodies, simulated]) {
      expect(seen).toHaveLength(2);
      expect(JSON.stringify(seen)).toContain("não é possível enviar foto");
      expect(JSON.stringify(seen)).not.toMatch(/\.foto\}\}/);
    }
    expect(JSON.stringify(await runTurn(t, s, "tem base matte?", [[reply("{{p1.item}}")]]))).toContain("{{p1.foto}}");
  });

  test("rascunho de follow-up também não traz o marcador", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { mode: "suggest" });
    await runFollowUp(t, s, [[{ name: "consultarCatalogo", args: { busca: "base matte" } }], [reply("Lembra dela?\n\n{{p1.foto}}")]]);
    const [draft] = await t.run(async (ctx) => (await ctx.db.query("messages").collect()).filter((m) => m.metadata?.aiDraft));
    expect(draft.content).toBe("Lembra dela?\n\nBase Matte\nR$ 29,70");
  });

  test("simulador de follow-up mostra o mesmo texto", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    stubLlm([[reply("Lembra dela?\n\n{{p1.foto}}")]]);
    const r = await simulate(t, s, "gostei da base matte", { followUp: { title: "Retomar" } });
    expect(r.reply).toBe("Lembra dela?\n\nBase Matte\nR$ 29,70");
  });

  test("rascunho editado só com uma linha de foto que não existe é recusado", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { mode: "suggest" });
    await runTurn(t, s, "tem base matte?", [[reply("Temos {{p1.item}}")]]);
    const [draft] = await t.run(async (ctx) => (await ctx.db.query("messages").collect()).filter((m) => m.metadata?.aiDraft));
    await expect(
      t.withIdentity({ subject: `${s.userId}|s1` }).mutation(api.attendant.acceptAiDraft, { draftMessageId: draft._id, editedText: "[foto 1: x]" }),
    ).rejects.toThrow(/ficou vazia/);
    expect(await outbound(t)).toEqual([]);
  });
});

describe("vazamento vindo do cadastro", () => {
  test("nome com marcação técnica: texto seguro e repasse", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await runTurn(t, s, "tem creme azul?", [[reply("Temos {{p1.item}}")]]);
    expect((await outbound(t)).map((m) => withoutNotice(m.content))).toEqual([CATALOG_SAFE_REPLY]);
    expect((await handoffs(t))[0].reason).toContain("catálogo");
    const run = await t.run(async (ctx) => (await ctx.db.query("agentRuns").collect())[0]);
    expect(run.catalogBlocked).toBe("marcacao_tecnica");
    expect(run.catalogUsed).toBeUndefined();
  });

  test("em follow-up nada sai: o turno falha", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const { item } = await runFollowUp(t, s, [[{ name: "consultarCatalogo", args: { busca: "creme azul" } }], [reply("Olha: {{p1.item}}")]]);
    expect(await outbound(t)).toEqual([]);
    expect(item?.error).toContain("marcacao_tecnica");
  });
});

describe("simulador = produção", () => {
  /** Roda a mesma conversa nos dois caminhos e compara envelope, resultados de ferramenta e resposta. */
  async function both(question: string, rounds: Call[][]) {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const sim = stubLlm(rounds);
    const simulated = await simulate(t, s, question);
    const prod = await runTurn(t, s, question, rounds);
    expect(sim.map(catalogEnvelope)).toEqual(prod.map(catalogEnvelope));
    expect(sim.map(toolResults).flat().filter((r) => r.status !== "simulado")).toEqual(prod.map(toolResults).flat().filter((r) => r.status !== "repasse_criado"));
    const sent = (await outbound(t)).map((m) => m.content).join("\n\n");
    expect(withoutNotice(sent)).toBe(simulated.reply);
    return { t, s, simulated, sim };
  }

  test("preço digitado: refaz uma vez e o valor certo sai nos dois", async () => {
    const { sim, simulated } = await both("quanto custa a base matte?", [[reply("Sai por R$ 25,00")], [reply("{{p1.item}}")]]);
    expect(sim).toHaveLength(2);
    expect(simulated.reply).toBe("Base Matte por R$ 29,70");
  });

  test("insistiu: texto seguro nos dois", async () => {
    const { simulated } = await both("quanto custa a base matte?", [[reply("Sai por R$ 25,00")]]);
    expect(simulated.reply).toBe(CATALOG_SAFE_REPLY);
    expect(simulated.actions.join()).toContain("preco_digitado");
  });

  test("espanhol: a taxa sai pelo marcador do campo; insistiu em digitar, o texto seguro sai em espanhol, nos dois", async () => {
    for (const [text, expected] of [["Las expensas de {{p1.item}} son {{p1.campo.taxa}}.", "Las expensas de Base Matte por R$ 29,70 son R$ 12."], ["Las expensas son R$ 12.", "Voy a confirmar ese valor con el equipo y te respondo enseguida."]]) {
      const t = convexTest(schema, modules);
      const s = await seed(t);
      await t.run(async (ctx) => {
        const agent = (await ctx.db.get(s.agentId))!;
        await ctx.db.patch(s.agentId, { agentProfile: { ...agent.agentProfile!, language: "auto" } });
        await ctx.db.insert("catalogFieldDefs", { organizationId: s.organizationId, key: "taxa", label: "Taxa de entrega em casa", type: "number", unit: "R$", order: 1, createdAt: 0, updatedAt: 0 });
        const base = (await ctx.db.query("catalogItems").collect()).find((p) => p.code === "A")!;
        await ctx.db.patch(base._id, { fields: { taxa: 12 } });
      });
      const question = "¿Cuánto cuestan las expensas de la Base Matte, por favor?";
      const bodies = stubLlm([[reply(text)]]);
      expect((await simulate(t, s, question)).reply).toBe(expected);
      expect(JSON.stringify(bodies[0].messages)).toContain("{{p1.campo.taxa}}");
      expect(JSON.stringify(bodies[0].messages)).not.toContain("R$ 12");
      await runTurn(t, s, question, [[reply(text)]]);
      expect(withoutNotice((await outbound(t)).map((m) => m.content).join("\n\n"))).toBe(expected);
    }
  });

  const QUOTED = "vi que a base matte sai por R$ 25,00, confirma pra mim?";
  test("confirma o valor errado do cliente: refaz uma vez e sai a correção nos dois", async () => {
    const { sim, simulated } = await both(QUOTED, [[reply("Sim, confirmo: {{p1.item}}")], [reply("Esse valor não confere. O de agora: {{p1.item}}")]]);
    expect(sim).toHaveLength(2);
    expect(JSON.stringify(catalogEnvelope(sim[0]))).toContain("valor_citado_confere");
    expect(toolResults(sim[1])[0].error).toContain("não confere");
    expect(simulated.reply).toBe("Esse valor não confere. O de agora: Base Matte por R$ 29,70");
  });

  test("insistiu em confirmar: texto seguro nos dois", async () => {
    const { t, simulated } = await both(QUOTED, [[reply("Sim, confirmo: {{p1.item}}")]]);
    expect(simulated.reply).toBe(CATALOG_SAFE_REPLY);
    expect(simulated.actions.join()).toContain("confirmou_valor_errado");
    expect(await handoffs(t)).toHaveLength(1);
  });

  test("valor digitado não gasta a chance de corrigir a confirmação", async () => {
    const { sim, simulated } = await both(QUOTED, [
      [reply("Não é R$ 25,00: {{p1.item}}")], [reply("Sim: {{p1.item}}")], [reply("Esse valor não confere: {{p1.item}}")],
    ]);
    expect(sim).toHaveLength(3);
    expect(simulated.reply).toBe("Esse valor não confere: Base Matte por R$ 29,70");
  });

  test("valor certo pode ser confirmado", async () => {
    const { sim } = await both("a base matte é R$ 29,70, confirma?", [[reply("Sim, confirmo: {{p1.item}}")]]);
    expect(sim).toHaveLength(1);
  });

  test("pedido guardado: mesmo pedido_atual na fala seguinte", async () => {
    const itens = [{ produto: "Base Matte", quantidade: 2 }];
    const { t, s, simulated } = await both("quero 2 base matte", [[order("adicionar", itens)], [reply("Anotei.")]]);
    expect(simulated.order).toMatchObject({ totalCents: 5940, status: "open" });
    const prod = await runTurn(t, s, "quanto deu?", [[order("ver")], [reply("{{pedido}}")]]);
    const sim = stubLlm([[order("ver")], [reply("{{pedido}}")]]);
    const next = await simulate(t, s, "quanto deu?", { order: simulated.order });
    expect(catalogEnvelope(prod[0]).pedido_atual).toEqual({
      itens: [{ produto: "Base Matte", quantidade: 2 }], situacao: "em montagem",
    });
    expect(catalogEnvelope(sim[0])).toEqual(catalogEnvelope(prod[0]));
    expect(next.reply).toBe((await outbound(t)).at(-1)!.content);
  });
});

describe("guard da agenda com o catálogo ligado", () => {
  async function turn(text: string, catalog = true) {
    const t = convexTest(schema, modules);
    const s = await seed(t, { catalog });
    await t.run(async (ctx) => {
      const org = (await ctx.db.get(s.organizationId))!;
      await ctx.db.patch(org._id, { settings: { ...org.settings, modules: { ...org.settings.modules, scheduling: true } } });
    });
    const sim = stubLlm([[reply(text)]]);
    const simulated = await simulate(t, s, "tem base matte?");
    const prod = await runTurn(t, s, "tem base matte?", [[reply(text)]]);
    return { rounds: [sim.length, prod.length], simulated: simulated.reply, sent: withoutNotice((await outbound(t)).map((m) => m.content).join("\n\n")) };
  }

  test.each([
    ["Separei estas opções para você: {{p1.item}}", "Separei estas opções para você: Base Matte por R$ 29,70"],
    // O nome vem da pré-busca do turno (`claimContext`).
    ["A Base Matte está reservada no momento.", "A Base Matte está reservada no momento."],
  ])("fala de item sai na primeira rodada, em produção e no simulador: %s", async (text, expected) => {
    expect(await turn(text)).toEqual({ rounds: [1, 1], simulated: expected, sent: expected });
  });

  test("promessa de horário continua barrada nos dois", async () => {
    const r = await turn("Seu horário está confirmado! {{p1.item}}");
    expect(r.rounds).toEqual([2, 2]);
    expect(r.simulated).not.toContain("confirmado");
    expect(r.sent).not.toContain("confirmado");
  });

  test("catálogo desligado: a mesma frase de item é barrada como sempre", async () => {
    const r = await turn("A Base Matte está reservada no momento.", false);
    expect(r.rounds).toEqual([2, 2]);
    expect(r.sent).not.toContain("reservada");
  });
});

describe("balões contam como uma resposta", () => {
  const THREE = "Temos sim.\n\n{{p1.item}}\n\nQuer uma?";

  async function effects(t: T, s: Seed) {
    return await t.run(async (ctx) => {
      const jobs = (await ctx.db.system.query("_scheduled_functions").collect()) as { name: string; args: { event?: string; payload?: Record<string, unknown> }[] }[];
      const metrics = (await ctx.db.query("metricsDaily").collect()).filter((m) => m.metric === "messages_out");
      return {
        activities: (await ctx.db.query("activities").collect()).filter((a) => a.type === "message_sent").length,
        webhooks: jobs.flatMap((j) => j.args).filter((a) => a?.event === "message.sent").map((a) => a.payload!),
        metrics: metrics.reduce((sum, m) => sum + m.total, 0),
        dispatched: jobs.filter((j) => /whatsapp|dispatch/i.test(j.name) && JSON.stringify(j.args).includes("messageId")).length,
        conversation: await ctx.db.get(s.conversationId),
      };
    });
  }
  const watch = (t: T, s: Seed) =>
    t.run((ctx) => ctx.db.insert("webhooks", { organizationId: s.organizationId, name: "W", url: "https://hook.test", events: ["message.sent"], isActive: true, createdAt: 1, updatedAt: 1 }));

  test("envio direto: três mensagens, um evento, uma atividade, uma métrica", async () => {
    vi.stubEnv("METRICS_ROLLUP", "on");
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await watch(t, s);
    await runTurn(t, s, "tem base matte?", [[reply(THREE)]]);
    const sent = await outbound(t);
    expect(sent.length).toBeGreaterThanOrEqual(3);
    const e = await effects(t, s);
    expect(e.activities).toBe(1);
    expect(e.webhooks).toHaveLength(1);
    expect(e.webhooks[0]).toMatchObject({ messageId: sent[0]._id, parts: sent.length });
    expect(e.metrics).toBe(1);
    // A entrega continua por balão, e a conversa soma as mensagens que existem.
    expect(e.dispatched).toBe(sent.length);
    expect(e.conversation!.messageCount).toBe(sent.length);
  });

  test("rascunho aprovado: idem; resposta de um balão não ganha `parts`", async () => {
    vi.stubEnv("METRICS_ROLLUP", "on");
    const t = convexTest(schema, modules);
    const s = await seed(t, { mode: "suggest" });
    await watch(t, s);
    await runTurn(t, s, "tem base matte?", [[reply(THREE)]]);
    const approve = async () => {
      const draft = await t.run(async (ctx) =>
        (await ctx.db.query("messages").collect()).find((m) => (m.metadata?.aiDraft as { status?: string } | undefined)?.status === "pending")!);
      await t.withIdentity({ subject: `${s.userId}|s1` }).mutation(api.attendant.acceptAiDraft, { draftMessageId: draft._id });
    };
    await approve();
    let e = await effects(t, s);
    expect(await outbound(t)).toHaveLength(3);
    expect([e.activities, e.webhooks.length, e.metrics]).toEqual([1, 1, 1]);
    expect(e.webhooks[0].parts).toBe(3);
    await runTurn(t, s, "e a glow?", [[reply("Temos {{p1.item}}")]]);
    await approve();
    e = await effects(t, s);
    expect(e.webhooks).toHaveLength(2);
    expect(e.webhooks[1]).not.toHaveProperty("parts");
  });
});

describe("preço com vigência no simulador", () => {
  test("usa o preço vigente na resposta e no pedido, como a produção", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await t.run(async (ctx) => {
      const item = (await ctx.db.query("catalogItems").collect()).find((p) => p.code === "A")!;
      await ctx.db.patch(item._id, { scheduledPrices: [{ priceCents: 2000, startsAt: Date.now() - 60_000 }] });
    });
    stubLlm([[order("adicionar", [{ produto: "Base Matte", quantidade: 2 }])], [reply("{{p1.item}}\n\n{{pedido}}")]]);
    const r = await simulate(t, s, "quero duas base matte");
    expect(r.reply).toContain("Base Matte por R$ 20,00 (de R$ 29,70)");
    expect(r.reply).toContain("Total dos produtos: R$ 40,00");
    expect(r.order).toMatchObject({ totalCents: 4000 });
  });
});

describe("repasse que terminou e fechamento de verdade", () => {
  const add = order("adicionar", [{ produto: "Base Matte", quantidade: 1 }]);
  const CLAIM = "Pronto! Já passei seu pedido para a equipe.";
  const OPEN = "Posso passar para a equipe agora?";
  const orders = (t: T) => t.run((ctx) => ctx.db.query("catalogOrders").collect());
  const said = async (t: T) => (await outbound(t)).map((m) => m.content).join("\n\n");
  const backToAi = (t: T, s: Seed) =>
    t.run(async (ctx) => {
      for (const h of await ctx.db.query("handoffs").collect()) if (h.status === "pending") await ctx.db.patch(h._id, { status: "canceled" });
      await ctx.db.patch(s.leadId, { handoffState: undefined });
    });
  async function start(first: string) {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await runTurn(t, s, "quero 1 base matte", [[add], [reply(first)]]);
    return { t, s };
  }

  test("sim à pergunta sobre desconto não envia o pedido; o pode fechar depois cria o repasse", async () => {
    const { t, s } = await start("Anotei. Quer que eu chame a equipe para ver o desconto?");
    await runTurn(t, s, "sim", [[handoff("Cliente quer desconto")], [reply("A equipe vai avaliar o desconto e te responde aqui.")]]);
    expect((await orders(t))[0].status).toBe("open");
    await backToAi(t, s);
    const bodies = await runTurn(t, s, "pode fechar", [[order("ver")], [handoff("Pedido fechado")], [reply(CLAIM)]]);
    expect(toolResults(bodies[2]).at(-1)).toMatchObject({ status: "repasse_criado" });
    expect((await handoffs(t)).filter((h) => h.status === "pending")).toHaveLength(1);
    expect((await orders(t))[0].status).toBe("sent");
  });

  test('consultar o pedido ("ver") e chamar a equipe por outro motivo não o envia', async () => {
    const { t, s } = await start("Anotei.");
    await runTurn(t, s, "quanto deu? vocês dão garantia?", [[order("ver")], [handoff("Garantia")], [reply("A equipe te responde sobre a garantia.")]]);
    expect((await orders(t))[0].status).toBe("open");
  });

  test("repasse do fechamento cancelado e o cliente fecha de novo: outro repasse, pedido pelo modelo ou pelo servidor", async () => {
    for (const rounds of [[[handoff("Fechar")], [reply(CLAIM)]], [[reply(CLAIM)]]]) {
      const { t, s } = await start("Anotei.");
      await runTurn(t, s, "pode fechar", [[handoff("Fechar")], [reply(CLAIM)]]);
      expect((await orders(t))[0].status).toBe("sent");
      await backToAi(t, s);
      const bodies = await runTurn(t, s, "pode fechar", rounds);
      expect((await handoffs(t)).filter((h) => h.status === "pending")).toHaveLength(1);
      expect(catalogEnvelope(bodies[0]).pedido_atual).toMatchObject({ situacao: expect.stringContaining("requestHandoff") });
    }
  });

  test("ninguém está com o pedido e o cliente não fechou: não sai que já foi passado", async () => {
    const { t, s } = await start("Anotei.");
    await runTurn(t, s, "pode fechar", [[handoff("Fechar")], [reply("Certo, a equipe segue daqui.")]]);
    await backToAi(t, s);
    await runTurn(t, s, "e aí?", [[reply(CLAIM)]]);
    expect(await said(t)).not.toContain("Já passei");
    expect((await handoffs(t)).filter((h) => h.status === "pending")).toEqual([]);
  });

  test("cancelar não é fechar: o repasse do modelo não envia o pedido", async () => {
    const { t, s } = await start("Anotei. Mais alguma coisa?");
    await runTurn(t, s, "nada mais, cancela o pedido", [[handoff("Cliente quer cancelar")], [reply("Avisei a equipe.")]]);
    expect(await handoffs(t)).toHaveLength(1);
    expect((await orders(t))[0].status).toBe("open");
  });

  test.each(["pode passar", "👍", "sim, pode passar pra equipe", "aham"])("%s responde à pergunta do servidor: o repasse é criado", async (yes) => {
    const { t, s } = await start(CLAIM);
    expect(await said(t)).toContain(OPEN);
    await runTurn(t, s, yes, [[reply(CLAIM)]]);
    expect(await handoffs(t)).toHaveLength(1);
    expect((await orders(t))[0].status).toBe("sent");
  });

  test.each([CLAIM, "Seu pedido está anotado, mas ainda não foi enviado. Posso passar para a equipe agora?"])(
    "a mesma pergunta não sai duas vezes seguidas: na segunda a equipe recebe o pedido (modelo: %s)",
    async (text) => {
      const { t, s } = await start(CLAIM);
      await runTurn(t, s, "hmm entendi", [[reply(text)]]);
      const all = await said(t);
      expect(all.split(OPEN)).toHaveLength(2);
      expect(all).toContain("Seu atendimento já está com a equipe");
      expect(all).not.toContain("Já passei");
      const [created, ...others] = await handoffs(t);
      expect(others).toEqual([]);
      expect(created.summary).toMatch(/^Seu pedido:\n1x Base Matte/);
      // Ele não confirmou: a equipe confere, e o pedido segue aberto.
      expect((await orders(t))[0].status).toBe("open");
      const [saved] = await orders(t);
      const sim = { items: saved.items, delivery: saved.delivery, summaryText: saved.summaryText, totalCents: saved.totalCents, status: "open" };
      stubLlm([[reply(text)]]);
      const simulated = await simulate(t, s, "", {
        order: sim,
        transcript: [{ role: "customer", content: "oi" }, { role: "agent", content: `Seu pedido está anotado, mas ainda não foi enviado. ${OPEN}` }, { role: "customer", content: "hmm entendi" }],
      });
      expect(simulated.reply).toContain("Seu atendimento já está com a equipe");
      expect(simulated.actions.join("\n")).toContain("O repasse levaria");
      expect(simulated.order).toMatchObject({ status: "open" });
    },
  );
});

describe("pedido enviado que o cliente muda", () => {
  const change = order("definir", [{ produto: "Base Matte", quantidade: 3 }]);
  const TOLD = "Atualizei para 3.\n\n{{pedido}}\n\nJá avisei a equipe da alteração.";
  const orders = (t: T) => t.run((ctx) => ctx.db.query("catalogOrders").collect());
  async function sentOrder() {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await runTurn(t, s, "quero 2 base matte, pode fechar", [[order("adicionar", [{ produto: "Base Matte", quantidade: 2 }])], [handoff("fechar")], [reply("Pronto.")]]);
    expect((await orders(t))[0].status).toBe("sent");
    await t.run(async (ctx) => {
      for (const h of await ctx.db.query("handoffs").collect()) await ctx.db.patch(h._id, { status: "canceled" });
      await ctx.db.patch(s.leadId, { handoffState: undefined });
    });
    return { t, s };
  }

  test("o repasse deste turno levou o pedido mudado: segue enviado, também no simulador", async () => {
    const { t, s } = await sentOrder();
    const [saved] = await orders(t);
    const rounds = [[change], [handoff("Cliente alterou a quantidade")], [reply(TOLD)]];
    await runTurn(t, s, "muda pra 3 canecas", rounds);
    expect((await handoffs(t)).at(-1)!.summary).toContain("3x Base Matte");
    expect(await orders(t)).toEqual([expect.objectContaining({ status: "sent", totalCents: 8910 })]);
    stubLlm(rounds);
    const state = { items: saved.items, delivery: saved.delivery, summaryText: saved.summaryText, totalCents: saved.totalCents, status: "sent" };
    expect((await simulate(t, s, "muda pra 3 canecas", { order: state })).order).toMatchObject({ status: "sent", totalCents: 8910 });
  });

  test.each([
    ["sem repasse", "muda pra 3 canecas", [[change], [reply("Atualizei. Quer mais algo?")]]],
    ["o cliente recuou", "muda pra 3, mas espera, ainda estou vendo", [[change], [handoff("Dúvida")], [reply("A equipe te ajuda.")]]],
    ["pediu desconto", "e com 3 vocês dão desconto?", [[change], [handoff("Desconto")], [reply("A equipe avalia.")]]],
    ["mudou de novo depois do repasse", "muda pra 3. aliás, 4", [[change], [handoff("Alterou")], [order("definir", [{ produto: "Base Matte", quantidade: 4 }])], [reply("Certo.")]]],
    ["parte ficou em dúvida", "muda pra 3 e põe um sabonete", [[change, order("adicionar", [{ produto: "Sabonete" }])], [handoff("Alterou")], [reply("A equipe confere.")]]],
  ] as [string, string, Call[][]][])("%s: fica aberto", async (_label, question, rounds) => {
    const { t, s } = await sentOrder();
    await runTurn(t, s, question, rounds);
    expect((await orders(t))[0].status).toBe("open");
  });

  test("pedido que nunca foi fechado continua aberto, mesmo mudado no turno do repasse", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await runTurn(t, s, "quero 2 base matte", [[order("adicionar", [{ produto: "Base Matte", quantidade: 2 }])], [reply("Anotei.")]]);
    await runTurn(t, s, "muda pra 3. vocês dão garantia?", [[change], [handoff("Garantia")], [reply("A equipe responde.")]]);
    expect((await orders(t))[0].status).toBe("open");
  });

  test("o turno morreu depois do repasse da mudança: o cliente lê o pedido novo, que já está gravado", async () => {
    const { t, s } = await sentOrder();
    const before = (await outbound(t)).length;
    await runTurn(t, s, "muda pra 3 canecas", [[change], [handoff("Alterou")], [{ name: "moveThisLead", args: { stageName: "Novo" } }]]);
    const said = (await outbound(t)).slice(before).map((m) => m.content).join("\n\n");
    expect(said).toContain("3x Base Matte");
    expect(said).toContain("Passei seu pedido para a equipe");
    expect((await orders(t))[0]).toMatchObject({ status: "sent", totalCents: 8910 });
  });
});

describe("rede do repasse: o que ela confere antes de falar", () => {
  const add = order("adicionar", [{ produto: "Base Matte", quantidade: 1 }]);
  const close = [[add], [handoff("fechar")]];
  const CLOSING = "quero 1 base matte, pode fechar";
  const drafts = (t: T) => t.run(async (ctx) => (await ctx.db.query("messages").collect()).filter((m) => m.metadata?.aiDraft));
  const texts = async (t: T) => (await outbound(t)).filter((m) => m.senderType === "ai").map((m) => m.content);
  /** O modelo cai depois das rodadas dadas; `before` muda o mundo antes de a rede agir. */
  async function dying(t: T, s: Seed, question: string, rounds: Call[][], before?: () => Promise<unknown>) {
    const stub = vi.stubGlobal.bind(vi);
    let calls = 0;
    const spy = vi.spyOn(vi, "stubGlobal").mockImplementation((name, impl) => stub(name, async (...args: unknown[]) =>
      ++calls <= rounds.length ? await (impl as (...a: unknown[]) => unknown)(...args) : new Response("erro", { status: 400 })));
    try { await runTurn(t, s, question, rounds); } finally { spy.mockRestore(); }
    await before?.();
    for (let i = 0; i < 6; i++) {
      vi.advanceTimersByTime(20_000);
      await t.finishInProgressScheduledFunctions();
    }
  }
  const start = async (opts: Parameters<typeof seed>[1] = {}) => {
    const t = convexTest(schema, modules);
    return { t, s: await seed(t, opts) };
  };
  const human = async (t: T) => (await t.run(async (ctx) => (await ctx.db.query("teamMembers").collect()).find((m) => m.type === "human")!));
  const patchOrg = (t: T, s: Seed, change: (settings: Record<string, any>) => Record<string, any>) =>
    t.run(async (ctx) => {
      const org = (await ctx.db.get(s.organizationId))!;
      await ctx.db.patch(org._id, { settings: change(org.settings) } as never);
    });
  const reopen = (t: T, s: Seed) => t.run(async (ctx) => {
    for (const h of await ctx.db.query("handoffs").collect()) await ctx.db.patch(h._id, { status: "rejected" });
    await ctx.db.patch(s.leadId, { handoffState: undefined });
  });

  test("teto de gastos: o turno só podia virar rascunho, e a rede também só grava rascunho", async () => {
    const { t, s } = await start();
    await patchOrg(t, s, (settings) => ({ ...settings, aiConfig: { ...settings.aiConfig, spendCap: { mode: "block", monthlyBrl: 1 } } }));
    await t.run((ctx) => ctx.db.insert("aiUsageMonthly", {
      organizationId: s.organizationId, month: new Date(Date.now() + 120_000).toISOString().slice(0, 7), conversations: 1, runs: 1, costUsdMicros: 9_000_000_000, byKind: {}, updatedAt: Date.now(),
    } as never));
    await runTurn(t, s, "oi", [[reply("Olá!")]]);
    await reopen(t, s);
    await dying(t, s, CLOSING, close);
    expect(await texts(t)).toEqual([]);
    expect((await drafts(t)).at(-1)!.content).toContain("Passei seu pedido para a equipe");
  });

  test.each([
    ["opt-out", async (t: T, s: Seed) => t.run(async (ctx) => ctx.db.patch((await ctx.db.get(s.leadId))!.contactId!, { aiOptOut: true }))],
    ["suspeita de robô", async (t: T, s: Seed) => t.run((ctx) => ctx.db.patch(s.conversationId, { botSuspicion: { at: Date.now(), source: "model", reason: "x" } } as never))],
    ["janela de 24 h", async (t: T, s: Seed) => t.run((ctx) => ctx.db.patch(s.conversationId, { lastInboundAt: Date.now() - 25 * 3_600_000 }))],
    ["conta somente leitura", async (t: T, s: Seed) => t.run((ctx) => ctx.db.patch(s.organizationId, { billing: { plan: "profissional", status: "read_only", updatedAt: 1 } }))],
    ["módulo desligado", async (t: T, s: Seed) => patchOrg(t, s, (settings) => ({ ...settings, modules: { catalog: false } }))],
    ["Loja desligada", async (t: T, s: Seed) => patchOrg(t, s, (settings) => ({ ...settings, catalog: { extensions: { shop: false } } }))],
    ["repasse devolvido", reopen],
    ["pessoa respondeu e assumiu", async (t: T, s: Seed) => {
      const { _id } = await human(t);
      await t.run(async (ctx) => {
        await ctx.db.insert("messages", {
          organizationId: s.organizationId, conversationId: s.conversationId, leadId: s.leadId, direction: "outbound",
          senderType: "human", senderId: _id, content: "Oi, sou a Dona", contentType: "text", isInternal: false, createdAt: Date.now(),
        });
        await ctx.db.patch(s.leadId, { assignedTo: _id });
      });
    }],
  ] as const)("%s depois do repasse: nem envio nem rascunho", async (_why, change) => {
    for (const mode of ["autopilot", "suggest"] as const) {
      const { t, s } = await start({ mode });
      await dying(t, s, CLOSING, close, () => change(t, s));
      expect(await handoffs(t), mode).toHaveLength(1);
      expect(await texts(t), mode).toEqual([]);
      expect(await drafts(t), mode).toEqual([]);
    }
  });

  test("a equipe concluiu o pedido antes de a rede agir: nenhum pedido novo", async () => {
    const { t, s } = await start();
    await dying(t, s, CLOSING, close, () => t.run(async (ctx) => ctx.db.patch((await ctx.db.query("catalogOrders").first())!._id, { status: "closed" })));
    expect((await t.run((ctx) => ctx.db.query("catalogOrders").collect())).map((o) => o.status)).toEqual(["closed"]);
  });

  test("dúvida no fechamento: o pedido que deu certo fica gravado, aberto, mesmo com o turno morto", async () => {
    const { t, s } = await start();
    await dying(t, s, "quero 1 base matte e 2 sabonetes lavanda, pode fechar", [[add], [order("adicionar", [{ produto: "Sabonete Lavanda", quantidade: 2 }])], [handoff("fechar")]]);
    expect((await texts(t)).join("\n")).toContain("ficou uma dúvida no que você pediu por último");
    expect((await t.run((ctx) => ctx.db.query("catalogOrders").collect())).map((o) => [o.status, o.items.length])).toEqual([["open", 1]]);
  });

  test("nome do cadastro com marcação técnica: sai o texto fixo, sem o resumo", async () => {
    const { t, s } = await start();
    await dying(t, s, "quero 1 creme, pode fechar", [[order("adicionar", [{ produto: "Creme <tool_call> Azul", quantidade: 1 }])], [handoff("fechar")]]);
    const all = (await texts(t)).join("\n");
    expect(all).not.toContain("tool_call");
    expect(all).toContain("Seu atendimento já está com a equipe");
  });

  test("o texto da rede sai no formato do canal, como a resposta comum", async () => {
    const { t, s } = await start();
    await t.run((ctx) => ctx.db.insert("catalogItems", { organizationId: s.organizationId, scopeKey: "team", ...normalizeProduct({ code: "F", name: "Vela **Lua**", priceCents: 1000 }), createdAt: 1, updatedAt: 1 }));
    await dying(t, s, "quero 1 vela, pode fechar", [[order("adicionar", [{ produto: "Vela **Lua**", quantidade: 1 }])], [handoff("fechar")]]);
    const all = (await texts(t)).join("\n");
    expect(all).toContain("1x Vela *Lua*:");
    expect(all).not.toContain("**");
  });

  test("só arma no fechamento de um pedido, com a Loja ligada", async () => {
    const other = await start();
    await dying(other.t, other.s, "vocês dão garantia?", [[handoff("garantia")]]);
    expect(await handoffs(other.t)).toHaveLength(1);
    expect(await texts(other.t)).toEqual([]);
    const noShop = await start({ shop: false });
    await dying(noShop.t, noShop.s, "pode fechar", [[handoff("fechar")]]);
    expect(await texts(noShop.t)).toEqual([]);
  });

  test("processo morto: a run órfã é encerrada", async () => {
    const { t, s } = await start();
    await dying(t, s, CLOSING, close, () => t.run(async (ctx) => {
      const item = (await ctx.db.query("aiReplyQueue").first())!;
      const run = (await ctx.db.query("agentRuns").first())!;
      await ctx.db.patch(item._id, { status: "processing", updatedAt: Date.now() - 13 * 60_000 });
      await ctx.db.patch(run._id, { status: "running", finishedAt: undefined });
    }));
    expect((await texts(t)).join("\n")).toContain("Passei seu pedido para a equipe");
    expect((await t.run((ctx) => ctx.db.query("agentRuns").collect())).map((r) => r.status)).toEqual(["error"]);
  });

  test("resposta barrada num fechamento também arma a rede", async () => {
    const { t, s } = await start();
    await runTurn(t, s, CLOSING, [[add], [reply("Custa R$ 1,99.")]]);
    expect(await handoffs(t)).toHaveLength(1);
    const scheduled = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    const armed = scheduled.filter((f) => (f.args[0] as { queueItemId?: string; text?: string }).text !== undefined && f.name.includes("Handoff"));
    expect(armed.map((f) => (f.args[0] as { text: string }).text)).toEqual([CATALOG_SAFE_REPLY]);
  });

  test("rodada descartada por vazamento não gasta o teto do turno", async () => {
    const { t, s } = await start();
    await t.run(async (ctx) => {
      const agent = (await ctx.db.get(s.agentId))!;
      await ctx.db.patch(s.agentId, { agentProfile: { ...agent.agentProfile!, maxToolCallsPerRun: 3 } });
    });
    const move: Call = { name: "moveThisLead", args: { stageName: "Novo" } };
    await runTurn(t, s, CLOSING, [[add], [handoff("fechar")], [move, reply("<tool_call>x</tool_call>")], [move, reply("A equipe segue com você.")]]);
    const run = (await t.run((ctx) => ctx.db.query("agentRuns").collect()))[0];
    expect(run.toolCallNames).toEqual(["montarPedido", "requestHandoff", "moveThisLead", "replyToCustomer"]);
    expect((await texts(t)).join("\n")).toContain("A equipe segue com você.");
  });
});

describe("variação com valor no nome", () => {
  const SHIRT = normalizeProduct({ code: "V", name: "Camiseta Lisa", priceCents: 5000, variants: [{ name: "P R$ 55", priceCents: 5500 }, { name: "P", priceCents: 4000 }, { name: "M R$ 70", priceCents: 7000 }] });
  const start = async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await t.run((ctx) => ctx.db.insert("catalogItems", { organizationId: s.organizationId, scopeKey: "team", ...SHIRT, createdAt: 1, updatedAt: 1 }));
    return { t, s };
  };
  const item = (acao: string, variacao?: string) => order(acao, [{ produto: "Camiseta Lisa", ...(variacao ? { variacao } : {}), quantidade: 1 }]);
  const saved = async (t: T) => (await t.run((ctx) => ctx.db.query("catalogOrders").collect()))[0]?.items.map((i) => i.variant);

  test("a dúvida, o pedido calculado, o guardado e o argumento do repasse não levam o valor ao modelo", async () => {
    const { t, s } = await start();
    const first = await runTurn(t, s, "quero uma camiseta lisa", [[item("adicionar")], [item("adicionar", "M")], [reply("Anotei.")]]);
    const [asked, done] = toolResults(first.at(-1)!);
    expect(asked.problemas).toEqual(["Camiseta Lisa: pergunte qual variação. Opções: P (opção 1), P (opção 2), M."]);
    expect(done.pedido_atual[0]).toMatchObject({ variacao: "M", apresentar_com: "{{p1.v3.item}}" });
    const second = await runTurn(t, s, "é pra hoje, camiseta lisa", [[{ name: "requestHandoff", args: { reason: "Quer {{p1.v3.item}}" } }], [reply("Certo.")]]);
    expect(catalogEnvelope(second[0]).pedido_atual).toMatchObject({ itens: [{ variacao: "M" }] });
    // Na segunda fala o histórico traz o resumo que o cliente já leu; o que o servidor acrescenta não.
    const args = second[1].messages.flatMap((m) => (m as { tool_calls?: { function: { arguments: string } }[] }).tool_calls ?? []);
    expect(args[0].function.arguments).toContain("Quer Camiseta Lisa - M");
    expect(JSON.stringify([first, catalogEnvelope(second[0]), args])).not.toMatch(/R\$ ?(?:55|70)/);
    expect(await saved(t)).toEqual(["M R$ 70"]);
  });

  test("nome que serve a duas variações volta como dúvida; com a opção, entra a certa; para tirar, vale a do pedido", async () => {
    const { t, s } = await start();
    const bodies = await runTurn(t, s, "quero uma camiseta lisa p", [[item("adicionar", "P")], [item("adicionar", "P (opção 1)")], [reply("Anotei.")]]);
    expect(toolResults(bodies[1])[0]).toMatchObject({ status: "pendente", problemas: [expect.stringContaining("P (opção 1), P (opção 2)")] });
    expect(await saved(t)).toEqual(["P R$ 55"]);
    await runTurn(t, s, "tira a p", [[item("remover", "P")], [reply("Tirei.")]]);
    expect(await saved(t)).toEqual([]);
  });
});
