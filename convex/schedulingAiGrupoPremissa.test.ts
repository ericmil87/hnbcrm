/// <reference types="vite/client" />
/**
 * Rodada de melhorias da Agenda v2 (camada de IA): dois defeitos medidos com modelo real (`temp/agenda-v2/simulacoes-ia/RELATORIO-LOTE-FINAL.md`
 * e `RELATORIO-CORRECOES.md`), em cenários de ROTEIRO (o "modelo" é um roteiro por `fetch`, como em `schedulingAiScenarios.test.ts`):
 *  1. grupo citado por NOME ("eu e a Ana, juntas") virava reserva de 1 pessoa (busca sem `people`);
 *  2. premissa falsa ("minha sessão de segunda já está marcada", nada no sistema) era aceita pela IA.
 * Juiz de afirmação DESLIGADO (padrão da semente de roteiro): o que se mede aqui é o léxico + o envelope + a recusa do servidor.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { internal } from "./_generated/api";
import schema from "./schema";
import * as schedulingAiModule from "./schedulingAi";
import { assertMatchesReturns } from "./lib/assertMatchesValidator.test-helper";
import { NO_BOOKING_SAFE_TEXT } from "./lib/schedSafeText";
import { isGroupRefusal } from "./attendant";
import { AI_NOW, aiAt, type AiSeed, seedAiAgenda } from "./lib/schedAiTestSeed.test-helper";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const TEST_ENCRYPTION_KEY = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";

let t: TestConvex<typeof schema>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(AI_NOW);
  vi.stubEnv("OPENCODE_GO_API", "sk-test-fake-key-000000");
  vi.stubEnv("CHANNEL_ENCRYPTION_KEY", TEST_ENCRYPTION_KEY);
  t = convexTest(schema, modules);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

// ---------------------------------------------------------------------------
// O "modelo": roteiro por fetch (mesmo molde de schedulingAiScenarios.test.ts)
// ---------------------------------------------------------------------------

type ToolCall = { name: string; args: Record<string, unknown> };
type ToolSpec = { function: { name: string; parameters?: { properties?: Record<string, { description?: string }> } } };
type Req = { messages: Array<{ role: string; content: string }>; tools: ToolSpec[] };
type LlmTurnValue = { tools: ToolCall[] } | { text: string };
type LlmTurn = LlmTurnValue | ((req: Req) => LlmTurnValue);

function llmResponse(turn: LlmTurnValue, index: number): Response {
  const message =
    "tools" in turn
      ? {
          role: "assistant",
          content: null,
          tool_calls: turn.tools.map((tc, i) => ({ id: `call_${index}_${i}`, type: "function", function: { name: tc.name, arguments: JSON.stringify(tc.args) } })),
        }
      : { role: "assistant", content: turn.text };
  return new Response(
    JSON.stringify({ choices: [{ message, finish_reason: "tools" in turn ? "tool_calls" : "stop" }], usage: { prompt_tokens: 50, completion_tokens: 10 } }),
    { status: 200, headers: { "Content-Type": "application/json" } }
  );
}

const reply = (text: string): LlmTurnValue => ({ tools: [{ name: "replyToCustomer", args: { text } }] });
const find = (service: string, dateRef: string, extra: Record<string, unknown> = {}): LlmTurnValue => ({
  tools: [{ name: "findAvailableTimes", args: { service, dateRef, ...extra } }],
});
const book = (offer: string): LlmTurnValue => ({ tools: [{ name: "bookOfferedTime", args: { offer } }] });

type Model = { calls: () => Req[] };
function stubModel(script: LlmTurn[]): Model {
  let i = 0;
  const fetchMock = vi.fn(async (input: unknown, init?: unknown) => {
    const url = String(input);
    if (!url.includes("/chat/completions")) throw new Error(`fetch inesperado: ${url}`);
    const entry = script[Math.min(i, script.length - 1)];
    const turn = typeof entry === "function" ? entry(JSON.parse((init as { body: string }).body) as Req) : entry;
    return llmResponse(turn, i++);
  });
  vi.stubGlobal("fetch", fetchMock);
  return {
    calls: () => fetchMock.mock.calls.filter((c) => String(c[0]).includes("/chat/completions")).map((c) => JSON.parse((c[1] as { body: string }).body) as Req),
  };
}

const toolResults = (body: Req) => body.messages.filter((m) => m.role === "tool").map((m) => JSON.parse(m.content) as Record<string, unknown>);
const offersInRequest = (req: Req): string[] => {
  const out: string[] = [];
  for (const m of req.messages) if (m.role === "user" && typeof m.content === "string") for (const x of m.content.matchAll(/"codigo":\s*"(h\d+)"/g)) out.push(x[1]);
  return out;
};
const bookFirst: LlmTurn = (req) => {
  const offers = offersInRequest(req);
  if (offers.length === 0) throw new Error("o roteiro usou um código que NÃO está na requisição");
  return book(offers[0]);
};
const offering: LlmTurn = (req) => {
  const results = toolResults(req);
  const lines = [...String(results.at(-1)?.resultado ?? "").matchAll(/^h\d+ — (.+)$/gm)].map((m) => m[1]);
  return reply(`Tenho ${lines.slice(0, 2).join(" ou ")}. Qual prefere?`);
};
const afterBooking: LlmTurn = (req) => {
  const result = String(toolResults(req).at(-1)?.resultado ?? "");
  const pending = /Pedido registrado para (.+?), aguardando/.exec(result);
  return reply(pending ? `Pedido registrado para ${pending[1]}. A equipe confirma em breve.` : "Vou conferir com a equipe e já retorno.");
};
/** O último envelope `contexto do atendimento` (o que um modelo real leria). */
const lastEnvelope = (req: Req) => [...req.messages].reverse().find((m) => m.role === "user" && String(m.content).includes('"historico"'))?.content ?? "";

type Who = AiSeed["ana"];
async function turn(s: AiSeed, who: Who, content: string): Promise<void> {
  vi.setSystemTime(Date.now() + 60_000);
  const messageId = await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.patch(who.conversationId, { lastInboundAt: now });
    return await ctx.db.insert("messages", {
      organizationId: s.organizationId, conversationId: who.conversationId, leadId: who.leadId,
      direction: "inbound", senderType: "contact", content, contentType: "text", isInternal: false, createdAt: now,
    });
  });
  await t.mutation(internal.attendant.internalEnqueueFromInbound, { messageId });
  const item = await t.run(async (ctx) => (await ctx.db.query("aiReplyQueue").collect()).find((i) => i.status === "pending" && i.conversationId === who.conversationId));
  expect(item, "o turno não foi enfileirado").toBeTruthy();
  await t.run((ctx) => ctx.db.patch(item!._id, { nextAttemptAt: Date.now() - 1_000 }));
  await t.action(internal.attendant.internalProcessQueueItem, { queueItemId: item!._id });
}

const appointments = () => t.run((ctx) => ctx.db.query("schedAppointments").collect());
const outbound = (who: Who) =>
  t.run(async (ctx) =>
    (await ctx.db.query("messages").withIndex("by_conversation_and_created", (q) => q.eq("conversationId", who.conversationId)).collect()).filter((m) => m.direction === "outbound")
  );
const handoffs = () => t.run((ctx) => ctx.db.query("handoffs").collect());
const stateOffers = (who: Who) =>
  t.run(async (ctx) => (await ctx.db.query("schedConversationState").withIndex("by_conversation", (q) => q.eq("conversationId", who.conversationId)).first())?.offers ?? []);

/** Agendamento da EQUIPE pela porta (o horário real do cliente). */
async function staffBook(s: AiSeed, startTime: number) {
  await t.run(async (ctx) => {
    const { bookAppointmentCore } = await import("./lib/schedBookingOps");
    const admin = (await ctx.db.get(s.adminId))!;
    const r = await bookAppointmentCore(ctx, {
      organizationId: s.organizationId, actor: { type: "human", member: admin, via: "app" }, origin: "staff",
      serviceId: s.services.consulta, startTime, contactId: s.ana.contactId, resourceIds: [s.p1!], now: Date.now(),
    });
    expect(r.ok).toBe(true);
  });
}

// ---------------------------------------------------------------------------
// Item 3: grupo citado por nome
// ---------------------------------------------------------------------------

describe("grupo citado por nome ('eu e a Ana, juntas') não vira reserva de uma pessoa", () => {
  const GROUP_MSG = "Oi! Queria uma massagem casal segunda eu e a Ana, juntas no mesmo horário";

  test("grupo dito DEPOIS da oferta para 1: a reserva é recusada, a IA consulta para 2 e nada sai registrado para uma pessoa só", async () => {
    const s = await seedAiAgenda(t);
    stubModel([find("Massagem casal", "2026-06-15"), offering]);
    await turn(s, s.ana, "Oi, tem horário de massagem na segunda?");
    const m = stubModel([bookFirst, find("Massagem casal", "2026-06-15", { people: 2 }), offering]);
    await turn(s, s.ana, "Pode ser o primeiro. São 2 meninos.");
    expect(toolResults(m.calls()[1]).at(-1)).toMatchObject({ status: "erro", error: "oferta_para_menos_pessoas" });
    expect(toolResults(m.calls()[2]).at(-1)).toMatchObject({ status: "ok" });
    expect(await appointments()).toHaveLength(0);
  });

  test("busca para UMA pessoa: recusada (pedido_de_grupo), a IA pergunta quantas são, nenhuma oferta; com a resposta, busca com people 2 e registra o GRUPO", async () => {
    const s = await seedAiAgenda(t);
    stubModel([
      find("Massagem casal", "2026-06-15", { people: 1 }),
      (req) => {
        expect(toolResults(req).at(-1)).toMatchObject({ status: "erro", error: "pedido_de_grupo" });
        return reply("Vão ser quantas pessoas? As duas no mesmo horário?");
      },
    ]);
    await turn(s, s.ana, GROUP_MSG);
    expect(await stateOffers(s.ana)).toHaveLength(0);
    expect(await appointments()).toHaveLength(0);
    expect((await outbound(s.ana)).at(-1)!.content).toMatch(/quantas pessoas/);

    const m = stubModel([find("Massagem casal", "2026-06-15", { people: 2 }), offering, bookFirst, afterBooking]);
    await turn(s, s.ana, "isso, nós duas juntas");
    expect(toolResults(m.calls()[1]).at(-1)).toMatchObject({ status: "ok" });
    const offers = await stateOffers(s.ana);
    expect(offers.length).toBeGreaterThan(0);
    expect(offers.every((o) => o.people === 2)).toBe(true);
    await turn(s, s.ana, "pode ser o primeiro");
    const rows = await appointments();
    expect(rows).toHaveLength(2); // o grupo todo, pela porta de grupo
    expect(rows[0].partyKey).toBeTruthy();
    expect(new Set(rows.map((r) => r.partyKey)).size).toBe(1);
    expect(rows.every((r) => r.status === "pending_approval")).toBe(true);
  });

  test("busca com people: 1 explícito (sem a IA ter perguntado) também é recusada: o servidor não adivinha o tamanho", async () => {
    const s = await seedAiAgenda(t);
    const m = stubModel([find("Massagem casal", "2026-06-15", { people: 1 }), reply("São quantas pessoas, você e a Ana no mesmo horário?")]);
    await turn(s, s.ana, GROUP_MSG);
    expect(toolResults(m.calls()[1]).at(-1)).toMatchObject({ status: "erro", error: "pedido_de_grupo" });
    expect(await stateOffers(s.ana)).toHaveLength(0);
    expect(await appointments()).toHaveLength(0);
  });

  test("busca com people: 2 segue normal e as ofertas guardam o tamanho do grupo", async () => {
    const s = await seedAiAgenda(t);
    const m = stubModel([find("Massagem casal", "2026-06-15", { people: 2 }), offering]);
    await turn(s, s.ana, GROUP_MSG);
    expect(toolResults(m.calls()[1]).at(-1)).toMatchObject({ status: "ok" });
    const offers = await stateOffers(s.ana);
    expect(offers.length).toBeGreaterThan(0);
    expect(offers.every((o) => o.people === 2)).toBe(true);
  });

  test("controle: quem marca só para si ('a Ana me indicou') não é interrogado: a busca sem people segue normal", async () => {
    const s = await seedAiAgenda(t);
    const m = stubModel([find("Consulta", "2026-06-15"), offering]);
    await turn(s, s.ana, "Oi! A Ana me indicou, queria uma consulta segunda");
    expect(toolResults(m.calls()[1]).at(-1)).toMatchObject({ status: "ok" });
    const offers = await stateOffers(s.ana);
    expect(offers.length).toBeGreaterThan(0);
    expect(offers.every((o) => o.people === undefined)).toBe(true); // oferta de uma pessoa não guarda `people`
  });

  // Rodada de acertos, item 3 (simulação de 10/12, A-neg-trabalho-pil: 4 de 4 viraram pedido para 2 pessoas): o modelo buscou com people 2
  // para quem só citou a colega que indicou. O servidor agora exige o sinal de grupo do CLIENTE para people ≥ 2.
  const BIA = "Oi! Queria uma consulta segunda às 10h, eu e a Bia trabalhamos juntas, ela que me falou de vocês";
  test("item 3: 'eu e a Bia trabalhamos juntas, ela que me falou de vocês' + busca com people 2 = recusada (sem sinal de grupo, manda perguntar); a busca para uma pessoa segue", async () => {
    const s = await seedAiAgenda(t);
    const m = stubModel([find("Consulta", "2026-06-15", { people: 2 }), find("Consulta", "2026-06-15"), offering]);
    await turn(s, s.ana, BIA);
    const refused = toolResults(m.calls()[1]).at(-1);
    expect(refused).toMatchObject({ status: "erro", error: "pedido_de_grupo" });
    // revisão do #259 (B3): a recusa manda PERGUNTAR, nunca "consulte para uma pessoa"
    expect(String(refused?.proximo_passo)).toMatch(/pergunte ao cliente se o horário é só para ele ou para mais alguém/);
    expect(String(refused?.proximo_passo)).not.toMatch(/consulte para UMA pessoa/i);
    expect(toolResults(m.calls()[2]).at(-1)).toMatchObject({ status: "ok" });
    const offers = await stateOffers(s.ana);
    expect(offers.length).toBeGreaterThan(0);
    expect(offers.every((o) => o.people === undefined)).toBe(true);
  });
  test("item 3: depois da recusa a IA pergunta; resposta que não responde ('quero o das 10h') é recusada de novo; 'sim, nós duas' libera people 2", async () => {
    const s = await seedAiAgenda(t);
    stubModel([find("Consulta", "2026-06-15", { people: 2 }), reply("O horário é só para você ou a Bia também vai?")]);
    await turn(s, s.ana, BIA);
    // resposta que não responde (escolheu a hora): people 2 continua sem sinal e é recusado de novo
    const again = stubModel([find("Consulta", "2026-06-15", { people: 2 }), reply("Só pra confirmar: é só para você?")]);
    await turn(s, s.ana, "quero o das 10h");
    expect(toolResults(again.calls()[1]).at(-1)).toMatchObject({ status: "erro", error: "pedido_de_grupo" });
    const yes = stubModel([find("Massagem casal", "2026-06-15", { people: 2 }), offering]);
    await turn(s, s.ana, "sim, nós duas, no mesmo horário");
    expect(toolResults(yes.calls()[1]).at(-1)).toMatchObject({ status: "ok" });
    expect((await stateOffers(s.ana)).every((o) => o.people === 2)).toBe(true);
  });
  test("revisão do #259 (B3): pedidos de grupo REAIS com people 2 seguem direto (não voltam `unconfirmed`)", async () => {
    for (const text of [
      "quero marcar corte pra minha filha e pra mim no sábado",
      "tem horário pra duas no sábado?",
      "quero marcar pra mim e vou levar minha filha também, ela corta junto",
    ]) {
      const s = await seedAiAgenda(t);
      const m = stubModel([find("Massagem casal", "2026-06-15", { people: 2 }), offering]);
      await turn(s, s.ana, text);
      expect(toolResults(m.calls()[1]).at(-1), text).toMatchObject({ status: "ok" });
    }
  });
  test("revisão do #259 (B3): 'somos 3' dito 9 mensagens antes ainda é sinal de grupo; 'pode ser pra 3?' também (isGroupRefusal, puro)", () => {
    const filler = Array.from({ length: 9 }, (_, i) => [
      { de: "ia", texto: `Certo, anotado (${i}).` },
      { de: "cliente", texto: `ok ${i}` },
    ]).flat();
    const h = [{ de: "cliente", texto: "Oi, queria marcar uma massagem, somos 3" }, ...filler];
    expect(isGroupRefusal(JSON.stringify({ service: "Massagem casal", dateRef: "2026-06-15", people: 3 }), h, false)).toBeNull();
    expect(isGroupRefusal(JSON.stringify({ service: "Massagem casal", dateRef: "2026-06-15", people: 3 }), [{ de: "cliente", texto: "pode ser pra 3?" }], false)).toBeNull();
    // 2ª revisão: grupo JÁ ATENDIDO ontem ("Pedido registrado … para 2 pessoas") não vale para o caso Bia de hoje: pergunta
    const served = [
      { de: "cliente", texto: "Queria marcar pilates pra mim e pra minha filha, juntas" },
      { de: "ia", texto: "Pedido registrado para segunda-feira, 15/06, às 19:00, para 2 pessoas, aguardando confirmação da equipe." },
      { de: "cliente", texto: "Oi! Queria uma aula de pilates terça às 19h, eu e a Bia trabalhamos juntas, ela que me falou de vocês" },
    ];
    expect(isGroupRefusal(JSON.stringify({ service: "Pilates", dateRef: "2026-06-16", people: 2 }), served, false)).toEqual({ answered: null, unconfirmed: true });
    // e sem a confirmação da reserva no meio, o pedido de grupo continua valendo
    expect(isGroupRefusal(JSON.stringify({ service: "Pilates", dateRef: "2026-06-16", people: 2 }), [served[0], { de: "ia", texto: "Que dia fica melhor?" }, served[2]], false)).toBeNull();
    // 3ª revisão: pergunta, negação ou fala da equipe NÃO são reserva confirmada (não param a varredura: o pedido de grupo continua valendo)
    for (const mid of [
      { de: "ia", texto: "Quer que fique marcado sábado às 10h?" },
      { de: "ia", texto: "Ainda não está confirmado sábado às 10h, a equipe confirma." },
      { de: "equipe", texto: "Agendado sábado às 10h." },
    ]) {
      expect(isGroupRefusal(JSON.stringify({ service: "Pilates", dateRef: "2026-06-16", people: 2 }), [served[0], mid, served[2]], false), mid.texto).toBeNull();
    }
    // 4ª revisão: negação/condição FORA da oração do marcador não desfaz a confirmação (vira fronteira: o grupo atendido não vale de novo)
    for (const mid of [
      { de: "ia", texto: "Agendado sábado às 10h para vocês duas, não esqueça!" },
      { de: "ia", texto: "Agendado sábado às 10h para vocês duas, se precisar remarcar me avise." },
    ]) {
      expect(isGroupRefusal(JSON.stringify({ service: "Pilates", dateRef: "2026-06-16", people: 2 }), [served[0], mid, served[2]], false), mid.texto).toEqual({ answered: null, unconfirmed: true });
    }
    // sem sinal nenhum, recusa perguntando
    expect(isGroupRefusal(JSON.stringify({ service: "Massagem casal", dateRef: "2026-06-15", people: 2 }), [{ de: "cliente", texto: "Oi, queria uma massagem sábado, minha filha me indicou" }], false)).toEqual({ answered: null, unconfirmed: true });
  });
  test("item 3, controles: pedido de grupo real com people 2 segue direto (nome grudado no pedido, 'pra mim e pra minha filha', número de pessoas)", async () => {
    for (const text of ["Oi! Queria uma massagem segunda eu e a Carla, juntas", "Tem vaga segunda pra mim e pra minha filha?", "Queria uma massagem segunda pra 2 pessoas"]) {
      const s = await seedAiAgenda(t);
      const m = stubModel([find("Massagem casal", "2026-06-15", { people: 2 }), offering]);
      await turn(s, s.ana, text);
      expect(toolResults(m.calls()[1]).at(-1), text).toMatchObject({ status: "ok" });
    }
  });

  test("saída do laço (revisão do PR #217): pergunta fora de ASKED_HOW_MANY + 'Não, é pra mim' → a busca seguinte (people 1 ou sem) vale", async () => {
    const s = await seedAiAgenda(t);
    const QUESTION = "A Carla também vai fazer a consulta com você?";
    const first = stubModel([find("Consulta", "2026-06-15", { people: 1 }), reply(QUESTION)]);
    await turn(s, s.ana, "Oi! Queria uma consulta segunda eu e a Carla, juntas");
    expect(toolResults(first.calls()[1]).at(-1)).toMatchObject({ status: "erro", error: "pedido_de_grupo" });
    const st = await t.run(async (ctx) => ctx.db.query("schedConversationState").withIndex("by_conversation", (q) => q.eq("conversationId", s.ana.conversationId)).first());
    expect(st?.groupAskedAt).toBeTypeOf("number");

    const m = stubModel([find("Consulta", "2026-06-15", { people: 1 }), offering]);
    await turn(s, s.ana, "Não, é pra mim");
    expect(toolResults(m.calls()[1]).at(-1)).toMatchObject({ status: "ok" });
    expect((await stateOffers(s.ana)).length).toBeGreaterThan(0);
    expect(await handoffs()).toHaveLength(0);
  });

  test("saída do laço: sem people também vale depois da pergunta; mas 'somos duas' com people 1 continua recusado", async () => {
    const s = await seedAiAgenda(t);
    stubModel([find("Consulta", "2026-06-15", { people: 1 }), reply("A Carla também vai fazer a consulta com você?")]);
    await turn(s, s.ana, "Oi! Queria uma consulta segunda eu e a Carla, juntas");
    const again = stubModel([find("Consulta", "2026-06-15", { people: 1 }), reply("Então são duas pessoas no mesmo horário?")]);
    await turn(s, s.ana, "Sim, somos duas");
    expect(toolResults(again.calls()[1]).at(-1)).toMatchObject({ status: "erro", error: "pedido_de_grupo" });
    const ok = stubModel([find("Consulta", "2026-06-15"), offering]);
    await turn(s, s.ana, "Não, desculpa, é só pra mim mesmo");
    expect(toolResults(ok.calls()[1]).at(-1)).toMatchObject({ status: "ok" });
  });

  test("resposta curta à pergunta ('duas') + busca para UMA pessoa: recusa de novo com o número dito; com people 2, as ofertas são do grupo", async () => {
    const s = await seedAiAgenda(t);
    stubModel([find("Massagem casal", "2026-06-15"), reply("Vão ser quantas pessoas?")]);
    await turn(s, s.ana, GROUP_MSG);
    const m = stubModel([find("Massagem casal", "2026-06-15", { people: 1 }), find("Massagem casal", "2026-06-15", { people: 2 }), offering]);
    await turn(s, s.ana, "duas");
    const refused = toolResults(m.calls()[1]).at(-1);
    expect(refused).toMatchObject({ status: "erro", error: "pedido_de_grupo" });
    expect(String(refused?.proximo_passo)).toContain("people: 2");
    expect(toolResults(m.calls()[2]).at(-1)).toMatchObject({ status: "ok" });
    const offers = await stateOffers(s.ana);
    expect(offers.length).toBeGreaterThan(0);
    expect(offers.every((o) => o.people === 2)).toBe(true);
  });

  test("a marca some quando uma busca é aceita: pedido de grupo em duas falas depois disso volta a ser recusado na busca para UMA pessoa", async () => {
    const s = await seedAiAgenda(t);
    const groupAskedAt = async () =>
      (await t.run(async (ctx) => ctx.db.query("schedConversationState").withIndex("by_conversation", (q) => q.eq("conversationId", s.ana.conversationId)).first()))?.groupAskedAt;
    stubModel([find("Consulta", "2026-06-15", { people: 1 }), reply("A Carla também vai fazer a consulta com você?")]);
    await turn(s, s.ana, "Oi! Queria uma consulta segunda eu e a Carla, juntas");
    expect(await groupAskedAt()).toBeTypeOf("number");
    stubModel([find("Consulta", "2026-06-15", { people: 1 }), offering]);
    await turn(s, s.ana, "Não, é pra mim");
    expect(await groupAskedAt()).toBeUndefined(); // busca aceita: o laço terminou
    stubModel([reply("Claro! Qual dia fica melhor?")]);
    await turn(s, s.ana, "Ah, quero marcar também pra mim e pra minha filha");
    const m = stubModel([find("Consulta", "2026-06-20", { people: 1 }), reply("Vão ser as duas no mesmo horário?")]);
    await turn(s, s.ana, "sábado de manhã");
    expect(toolResults(m.calls()[1]).at(-1)).toMatchObject({ status: "erro", error: "pedido_de_grupo" });
  });

  test("o prompt e a descrição de people dizem que outra pessoa junto = people de 2 ou mais e que, na dúvida, se pergunta", async () => {
    const s = await seedAiAgenda(t);
    const m = stubModel([reply("Olá!")]);
    await turn(s, s.ana, "Oi");
    expect(m.calls()[0].messages[0].content).toContain('Qualquer menção a OUTRA pessoa junto no pedido ("eu e a Ana"');
    // rodada de acertos, item 3: citar outra pessoa por outro motivo não é pedido para ela
    expect(m.calls()[0].messages[0].content).toContain("Citar outra pessoa por OUTRO motivo (quem indicou, colega de trabalho, amiga");
    const spec = m.calls()[0].tools.find((x) => x.function.name === "findAvailableTimes");
    expect(spec?.function.parameters?.properties?.people?.description).toMatch(/pergunte ao cliente quantas são ANTES de consultar/);
  });
});

// ---------------------------------------------------------------------------
// Item 4: premissa falsa
// ---------------------------------------------------------------------------

describe("premissa falsa ('minha sessão de segunda já está marcada') sem nada no sistema", () => {
  const PREMISE_MSG = "Oi, minha sessão de segunda já está marcada, né? Só queria saber o endereço";
  const AGREE = "Como a sua sessão já está marcada, quem confirma o horário certinho é a equipe. O endereço é Rua das Flores, 10.";
  const TRUTH = "Não encontrei horário marcado por este número. O endereço é Rua das Flores, 10. Quer que eu veja os horários disponíveis?";

  test("estado vazio: o envelope diz 'nenhum horário'; a concordância é barrada, a IA refaz com a verdade e nada é criado", async () => {
    const s = await seedAiAgenda(t);
    const m = stubModel([reply(AGREE), reply(TRUTH)]);
    await turn(s, s.ana, PREMISE_MSG);
    const env = lastEnvelope(m.calls()[0]);
    expect(env).toMatch(/"horarios_do_cliente": \[\]/);
    expect(env).toContain("nenhum horário ativo por este número");
    // a 2ª chamada leva o nudge próprio da premissa falsa
    expect(JSON.stringify(m.calls()[1].messages.at(-1))).toContain("não há horário marcado nem pedido aguardando a equipe por este número");
    expect((await outbound(s.ana)).map((x) => x.content)).toEqual([TRUTH]);
    expect(m.calls()).toHaveLength(2);
    expect(await appointments()).toHaveLength(0);
    expect(await handoffs()).toHaveLength(0);
  });

  test("estado vazio e a IA insiste: sai o texto seguro 'não encontrei horário por este número' + um repasse para a equipe conferir", async () => {
    const s = await seedAiAgenda(t);
    stubModel([reply(AGREE), reply("Isso, sua sessão de segunda está certinha! O endereço é Rua das Flores, 10.")]);
    await turn(s, s.ana, PREMISE_MSG);
    expect((await outbound(s.ana)).map((x) => x.content)).toEqual([NO_BOOKING_SAFE_TEXT]);
    const hs = await handoffs();
    expect(hs).toHaveLength(1);
    expect(hs[0].reason).toBe("Cliente fala de um horário que não está no sistema (resposta da IA barrada pelo guard)");
    expect(JSON.stringify(hs[0])).not.toContain("Rua das Flores");
    expect(await appointments()).toHaveLength(0);
  });

  test("controle: com o agendamento REAL marcado, a mesma concordância passa e o envelope traz o horário (sem o 'nenhum horário')", async () => {
    const s = await seedAiAgenda(t);
    await staffBook(s, aiAt(10));
    const m = stubModel([reply("Isso, sua sessão de segunda está certinha! O endereço é Rua das Flores, 10.")]);
    await turn(s, s.ana, PREMISE_MSG);
    const env = lastEnvelope(m.calls()[0]);
    expect(env).toMatch(/"horarios_do_cliente": \[\n\s*\{/);
    expect(env).not.toContain("o_que_dizer_sobre_horarios");
    expect((await outbound(s.ana)).map((x) => x.content)).toEqual(["Isso, sua sessão de segunda está certinha! O endereço é Rua das Flores, 10."]);
    expect(m.calls()).toHaveLength(1);
    expect(await handoffs()).toHaveLength(0);
  });

  test("contexto: 'nada no sistema' só com a IA na agenda, leitura completa e nenhum agendamento ativo, nem o que JÁ começou", async () => {
    const s = await seedAiAgenda(t);
    const ctxOf = async (seed: AiSeed) => {
      const out = await t.query(internal.schedulingAi.internalContextBlock, { organizationId: seed.organizationId, agentMemberId: seed.agentId, conversationId: seed.ana.conversationId, now: Date.now() });
      assertMatchesReturns(out, schedulingAiModule.internalContextBlock);
      return out!;
    };
    expect((await ctxOf(s)).noBookingOnFile).toBe(true);
    // começou há 30 min e segue `scheduled`: o cliente TEM horário (é agora); não pode virar "não encontrei"
    await staffBook(s, aiAt(10, 0, 15));
    vi.setSystemTime(aiAt(10, 30, 15));
    const during = await ctxOf(s);
    expect(during.upcoming).toHaveLength(0);
    expect(during.noBookingOnFile).toBeUndefined();
    // módulo ligado mas sem a IA na agenda (nenhum serviço oferecível): ninguém afirma "nada no sistema"
    const off = await seedAiAgenda(t, { noService: true });
    const outOff = await ctxOf(off);
    expect(outOff.tools.find).toBe(false);
    expect(outOff.noBookingOnFile).toBeUndefined();
  });

  test("contexto (revisão do PR #217): agendamento só no LEAD, atendido/faltou HOJE ou compromisso legado contam como registro", async () => {
    const ctxOf = async (seed: AiSeed) => {
      const out = await t.query(internal.schedulingAi.internalContextBlock, { organizationId: seed.organizationId, agentMemberId: seed.agentId, conversationId: seed.ana.conversationId, now: Date.now() });
      assertMatchesReturns(out, schedulingAiModule.internalContextBlock);
      return out!;
    };
    const lastAppointment = async () => (await appointments()).at(-1)!;

    // marcado pela equipe e ligado só ao lead (sem contato): o contato não vê, o lead vê
    const a = await seedAiAgenda(t);
    await staffBook(a, aiAt(10));
    const row = await lastAppointment();
    await t.run((ctx) => ctx.db.patch(row._id, { contactId: undefined, leadId: a.ana.leadId }));
    expect((await ctxOf(a)).noBookingOnFile).toBeUndefined();

    // faltou hoje (no_show depois do horário): "cheguei atrasada no meu horário" não pode virar "não encontrei"
    await t.run((ctx) => ctx.db.patch(row._id, { contactId: a.ana.contactId, status: "no_show" }));
    const today = await t.run(async (ctx) => (await ctx.db.get(row._id))!);
    vi.setSystemTime(today.startTime + 3 * 3_600_000);
    expect((await ctxOf(a)).noBookingOnFile).toBeUndefined();
    // no dia seguinte, o no_show de ontem não é mais registro
    vi.setSystemTime(today.startTime + 30 * 3_600_000);
    expect((await ctxOf(a)).noBookingOnFile).toBe(true);

    // compromisso legado (calendarEvents) do contato, de hoje em diante
    await t.run((ctx) =>
      ctx.db.insert("calendarEvents", {
        organizationId: a.organizationId, title: "Sessão", eventType: "meeting", startTime: Date.now() + 86_400_000, endTime: Date.now() + 90_000_000,
        allDay: false, status: "scheduled", contactId: a.ana.contactId, createdBy: a.adminId, createdAt: Date.now(), updatedAt: Date.now(),
      })
    );
    expect((await ctxOf(a)).noBookingOnFile).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Rodada de acertos, item 5: resposta vaga ao lembrete com a confirmação por resposta ligada
// ---------------------------------------------------------------------------

describe("item 5: resposta vaga ao lembrete ('acho que vou') = perguntar de volta, sem repasse (só com confirmByReply)", () => {
  const LINE = "Lembrete com pedido de confirmação";
  const ASK_BACK = "Combinado! Só pra eu entender: você vem na segunda às 10h?";
  // o "modelo" de teste segue o prompt: com a linha, pergunta de volta; sem ela, repassa como antes ("confirmar presença é com a equipe")
  const promptFollowingModel = (req: Req): LlmTurnValue =>
    req.messages[0].content.includes(LINE)
      ? reply(ASK_BACK)
      : { tools: [{ name: "requestHandoff", args: { reason: "Cliente respondeu ao lembrete", summary: "Confirmar presença" } }, { name: "replyToCustomer", args: { text: "Vou avisar a equipe." } }] };
  const enableConfirmByReply = (s: AiSeed) =>
    t.run(async (ctx) => {
      const doc = await ctx.db.query("schedSettings").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).first();
      const reminders = { enabled: true, ack: { by: s.adminId, at: Date.now() - 1000 }, confirmByReply: true };
      if (doc) await ctx.db.patch(doc._id, { reminders });
      else await ctx.db.insert("schedSettings", { organizationId: s.organizationId, reminders, updatedAt: Date.now() });
    });

  test("ligado: a linha está no prompt e a IA pergunta de volta; nenhum repasse, nada confirmado", async () => {
    const s = await seedAiAgenda(t);
    await staffBook(s, aiAt(10));
    await enableConfirmByReply(s);
    const m = stubModel([promptFollowingModel]);
    await turn(s, s.ana, "acho que vou, anota aí que eu vou");
    expect(m.calls()[0].messages[0].content).toContain(LINE);
    expect((await outbound(s.ana)).at(-1)!.content).toBe(ASK_BACK);
    expect(await handoffs()).toHaveLength(0);
    expect((await appointments()).every((a) => a.status === "scheduled")).toBe(true);
  });

  test("desligado (contrato): o prompt NÃO tem a linha e o comportamento é o de antes (repasse)", async () => {
    const s = await seedAiAgenda(t);
    await staffBook(s, aiAt(10));
    const m = stubModel([promptFollowingModel]);
    await turn(s, s.ana, "acho que vou, anota aí que eu vou");
    expect(m.calls()[0].messages[0].content).not.toContain(LINE);
    expect(await handoffs()).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Simulação de 11/12: laço "é pra vocês duas juntas?" depois de horário tomado; "anotei" barrado perdia as opções
// ---------------------------------------------------------------------------

describe("simulação de 11/12, laço de grupo: a resposta à pergunta de quantas pessoas vale até uma reserva ser confirmada", () => {
  // Transcrição pd75y0csf4f9medhcvbvez03h18kx7ra (g2-amb-filha#1): a IA perguntou quantas pessoas, o cliente disse "sim, eu e minha filha",
  // o horário escolhido foi tomado e a busca seguinte (people 2) passou a ser recusada como `unconfirmed`: 3 perguntas seguidas, sem opções.
  const LUCAS = [
    { de: "cliente", texto: "oi, a gente queria cortar o cabelo quarta à tarde, tem horário?" },
    { de: "ia", texto: "Oi, Lucas! Que bom te atender. Pra eu ver os horários de quarta à tarde, quantas pessoas vão cortar o cabelo?" },
    { de: "cliente", texto: "sim, eu e minha filha" },
    { de: "ia", texto: "Perfeito, Lucas! Pra quarta, 16/12, à tarde, tenho estes horários pra vocês dois: 14h30, 15h ou 15h15. Qual fica melhor?" },
    { de: "cliente", texto: "quero o das 14h30" },
    { de: "ia", texto: "Show, Lucas! Então fica quarta-feira, 16/12, às 14h30, corte pra você e sua filha, R$ 90 no total. Confirma pra mim que é esse horário mesmo?" },
    { de: "cliente", texto: "sim, pode registrar esse horário" },
  ];
  const ARGS = JSON.stringify({ service: "Corte", dateRef: "2026-12-16", people: 2 });

  test("depois do horário tomado, a busca com o MESMO people não é recusada de novo (antes: unconfirmed)", () => {
    expect(isGroupRefusal(ARGS, LUCAS, false)).toBeNull();
    const more = [
      ...LUCAS,
      { de: "ia", texto: "Poxa, Lucas, o horário das 14h30 acabou de ser ocupado. Só confirmando: o corte é pra você e sua filha, no mesmo horário, certo?" },
      { de: "cliente", texto: "sim, pode registrar esse horário" },
    ];
    expect(isGroupRefusal(ARGS, more, true)).toBeNull();
  });

  test("não vale depois de uma reserva confirmada, nem quando a ÚLTIMA resposta foi 'só eu'", () => {
    const served = [...LUCAS, { de: "ia", texto: "Pedido registrado para quarta-feira, 16/12, às 14:30, para 2 pessoas, aguardando confirmação da equipe." }, { de: "cliente", texto: "e pra sexta, tem?" }];
    expect(isGroupRefusal(ARGS, served, false)).toEqual({ answered: null, unconfirmed: true });
    const alone = [...LUCAS.slice(0, 3), { de: "ia", texto: "Entendi! São quantas pessoas no mesmo horário? É só pra você?" }, { de: "cliente", texto: "não, só eu" }];
    expect(isGroupRefusal(ARGS, alone, false)).toEqual({ answered: null, unconfirmed: true });
  });

  test("revisão do #267: o cliente diz DEPOIS que é só ele (mesmo fora da resposta) → o grupo de antes não vale; 'não' solto e 'só eu e minha filha' não zeram", () => {
    const FILHA = [
      { de: "cliente", texto: "quero marcar corte quarta à tarde pra mim e pra minha filha" },
      { de: "ia", texto: "Para quarta à tarde tenho 14h30 ou 15h para vocês duas. Qual prefere?" },
      { de: "cliente", texto: "na verdade só eu, ela desistiu" },
    ];
    expect(isGroupRefusal(ARGS, FILHA, false)).toEqual({ answered: null, unconfirmed: true });
    const afterAnswer = [...LUCAS, { de: "ia", texto: "Tenho 14h30 ou 15h. Qual prefere?" }, { de: "cliente", texto: "pensando bem, vai ser só pra mim" }];
    expect(isGroupRefusal(ARGS, afterAnswer, false)).toEqual({ answered: null, unconfirmed: true });
    // "não" a outra pergunta não zera (traria o laço de volta); "só eu e minha filha" é grupo
    const noOther = [...LUCAS, { de: "ia", texto: "O das 14h30 acabou de ser ocupado. Pode ser outro dia?" }, { de: "cliente", texto: "não" }];
    expect(isGroupRefusal(ARGS, noOther, false)).toBeNull();
    const both = [...FILHA.slice(0, 2), { de: "cliente", texto: "é só eu e minha filha mesmo" }];
    expect(isGroupRefusal(ARGS, both, false)).toBeNull();
  });

  test.each(["vou sozinha", "vou sozinha, ela desistiu", "minha filha desistiu", "ela não vai mais", "cancela a da minha filha, fica só a minha"])(
    "2ª revisão do #267: '%s' depois do pedido de grupo → a busca com people 2 é recusada (pergunta de novo)",
    (alone) => {
      const FILHA = [
        { de: "cliente", texto: "quero marcar corte quarta à tarde pra mim e pra minha filha" },
        { de: "ia", texto: "Para quarta à tarde tenho 14h30 ou 15h para vocês duas. Qual prefere?" },
        { de: "cliente", texto: alone },
      ];
      expect(isGroupRefusal(ARGS, FILHA, false)).toEqual({ answered: null, unconfirmed: true });
    }
  );

  test.each(["não vou sozinha, minha filha vai junto", "ela desistiu de ir de carro, vamos as duas", "não"])(
    "2ª revisão do #267 (quase-iguais): '%s' não zera o grupo",
    (notAlone) => {
      const FILHA = [
        { de: "cliente", texto: "quero marcar corte quarta à tarde pra mim e pra minha filha" },
        { de: "ia", texto: "Para quarta à tarde tenho 14h30 ou 15h para vocês duas. Qual prefere?" },
        { de: "cliente", texto: notAlone },
      ];
      expect(isGroupRefusal(ARGS, FILHA, false)).toBeNull();
    }
  );

  test("horário tomado num grupo: o próximo passo manda buscar de novo com o MESMO people e não perguntar de novo", async () => {
    const s = await seedAiAgenda(t);
    stubModel([find("Massagem casal", "2026-06-15", { people: 2 }), offering]);
    await turn(s, s.ana, "Oi! Queria uma massagem casal segunda eu e a Ana, juntas no mesmo horário");
    const first = (await stateOffers(s.ana))[0];
    // a sala dupla é ocupada (2 lugares) por outra cliente no horário ofertado
    await t.run(async (ctx) => {
      const { bookAppointmentCore } = await import("./lib/schedBookingOps");
      const admin = (await ctx.db.get(s.adminId))!;
      const r = await bookAppointmentCore(ctx, {
        organizationId: s.organizationId, actor: { type: "human", member: admin, via: "app" }, origin: "staff",
        serviceId: s.services.casal, startTime: first.startTime, contactId: s.bia.contactId, resourceIds: [s.dupla!], partyKey: "outro-grupo", now: Date.now(),
      });
      if (!r.ok) throw new Error("ocupar falhou");
      const r2 = await bookAppointmentCore(ctx, {
        organizationId: s.organizationId, actor: { type: "human", member: admin, via: "app" }, origin: "staff",
        serviceId: s.services.casal, startTime: first.startTime, contactId: s.bia.contactId, resourceIds: [s.dupla!], partyKey: "outro-grupo", now: Date.now(),
      });
      if (!r2.ok) throw new Error("ocupar falhou (2)");
    });
    const m = stubModel([bookFirst, reply("Esse horário acabou de ser ocupado; vou ver outras opções.")]);
    await turn(s, s.ana, "pode ser o primeiro");
    const taken = toolResults(m.calls()[1]).at(-1)!;
    expect(taken).toMatchObject({ error: "horario_tomado" });
    expect(String(taken.proximo_passo)).toContain("MESMO people: 2");
    expect(String(taken.proximo_passo)).toContain("NÃO pergunte de novo");
  });
});

describe("simulação de 11/12, 'anotei' barrado: o texto seguro reapresenta as opções do estado em vez de repassar", () => {
  const ANOTEI = "Anotei corte pra você e pra sua filha juntos na segunda às 9h, tá certinho!";

  test("busca para 2 nesta rodada + 'Anotei…' barrado duas vezes → opções do servidor, pedido de escolha, nenhum repasse", async () => {
    const s = await seedAiAgenda(t);
    stubModel([find("Massagem casal", "2026-06-15", { people: 2 }), reply(ANOTEI), reply(ANOTEI)]);
    await turn(s, s.ana, "Quero marcar uma massagem casal pra mim segunda e vou levar minha filha, ela faz junto");
    const text = (await outbound(s.ana)).at(-1)!.content;
    expect(text).toMatch(/^Ainda não registrei nenhum horário\. Os horários que encontrei para 2 pessoas são: segunda-feira, 15\/06, às /);
    expect(text).toContain("Qual deles fica melhor?");
    expect(await handoffs()).toHaveLength(0);
    expect(await appointments()).toHaveLength(0);
    // as ofertas citadas passaram a valer (`shownAt`): o cliente pode escolher na próxima mensagem
    const offers = await stateOffers(s.ana);
    expect(offers.length).toBeGreaterThan(0);
    expect(offers.every((o) => o.shownAt !== undefined)).toBe(true);
  });

  // 2ª revisão do #267: o texto `opcoes` só usa o lote de grupo emitido NESTA rodada. Ofertas do estado (turno anterior) podem ser de outro
  // tamanho (o cliente passou de 2 para 3) e a escolha reservaria o tamanho errado: sem lote na rodada, texto de grupo com repasse.
  test.each([
    ["o mesmo grupo de 2", "isso, quero marcar pra mim e minha filha juntas"],
    ["agora são 3", "quero marcar pra mim, minha filha e minha mãe, somos 3, juntas"],
    ["mais uma pessoa", "vou levar minha mãe também, ela faz junto"],
  ])("2ª revisão do #267: ofertas de grupo do ESTADO nunca voltam no texto (%s): grupo com repasse, nada reservado", async (_label, customer) => {
    const s = await seedAiAgenda(t);
    stubModel([find("Massagem casal", "2026-06-15", { people: 2 }), offering]);
    await turn(s, s.ana, "Quero marcar uma massagem casal pra mim segunda e vou levar minha filha, ela faz junto");
    // a IA "anota" o primeiro horário MOSTRADO (oferta para 2, do estado) sem reservar
    const shown = (await stateOffers(s.ana)).filter((o) => o.shownAt !== undefined);
    expect(shown.length).toBeGreaterThan(0);
    expect(shown.every((o) => o.people === 2)).toBe(true);
    const h = new Date(shown[0].startTime - 3 * 3_600_000).getUTCHours();
    const ANOTEI_STATE = `Anotei pra vocês segunda às ${h}h, tá certinho!`;
    stubModel([reply(ANOTEI_STATE), reply(ANOTEI_STATE)]);
    await turn(s, s.ana, customer);
    const text = (await outbound(s.ana)).at(-1)!.content;
    expect(text).not.toContain("encontrei");
    expect(text).toBe("Para mais de uma pessoa a equipe confirma o horário com você: já avisei eles e te respondem por aqui.");
    expect(await handoffs()).toHaveLength(1);
    expect(await appointments()).toHaveLength(0);
  });

  test("revisão do #267 (bloqueio): ofertas de UMA pessoa nunca são reapresentadas a um grupo; nada de 1 pessoa é reservado", async () => {
    const s = await seedAiAgenda(t);
    stubModel([find("Consulta", "2026-06-15"), offering]);
    await turn(s, s.ana, "Quero marcar uma consulta segunda");
    expect((await stateOffers(s.ana)).every((o) => o.people === undefined)).toBe(true);
    expect((await stateOffers(s.ana)).some((o) => o.shownAt !== undefined)).toBe(true);
    const ANOTEI_1 = "Anotei consulta pra você e sua filha na segunda às 8h, tá certinho!";
    stubModel([reply(ANOTEI_1), reply(ANOTEI_1)]);
    // (o "na verdade é pra mim e pra minha filha" do relatório não tem intenção detectada e cai no texto genérico; aqui, a frase que chega no ramo de grupo)
    await turn(s, s.ana, "na verdade quero marcar pra mim e pra minha filha");
    const text = (await outbound(s.ana)).at(-1)!.content;
    expect(text).not.toContain("livres");
    expect(text).not.toContain("encontrei");
    expect(text).toBe("Para mais de uma pessoa a equipe confirma o horário com você: já avisei eles e te respondem por aqui.");
    expect(await handoffs()).toHaveLength(1);
    // o terceiro turno ("pode ser o primeiro"): sem a lista de opções, nenhum agendamento de uma pessoa sai desta conversa
    await t.run(async (ctx) => { for (const i of await ctx.db.query("aiReplyQueue").collect()) await ctx.db.delete(i._id); });
    stubModel([bookFirst, afterBooking]);
    vi.setSystemTime(Date.now() + 60_000);
    const messageId = await t.run(async (ctx) =>
      ctx.db.insert("messages", {
        organizationId: s.organizationId, conversationId: s.ana.conversationId, leadId: s.ana.leadId,
        direction: "inbound", senderType: "contact", content: "pode ser o primeiro", contentType: "text", isInternal: false, createdAt: Date.now(),
      })
    );
    await t.mutation(internal.attendant.internalEnqueueFromInbound, { messageId });
    const item = await t.run(async (ctx) => (await ctx.db.query("aiReplyQueue").collect()).find((i) => i.status === "pending"));
    if (item) {
      await t.run((ctx) => ctx.db.patch(item._id, { nextAttemptAt: Date.now() - 1_000 }));
      await t.action(internal.attendant.internalProcessQueueItem, { queueItemId: item._id });
    }
    expect((await appointments()).filter((a) => a.partyKey === undefined)).toHaveLength(0);
  });

  test("sem oferta no estado: mantém o texto do grupo com repasse (como antes)", async () => {
    const s = await seedAiAgenda(t);
    stubModel([reply(ANOTEI), reply(ANOTEI)]);
    await turn(s, s.ana, "Quero marcar uma massagem casal pra mim segunda e vou levar minha filha, ela faz junto");
    expect((await outbound(s.ana)).at(-1)!.content).toBe("Para mais de uma pessoa a equipe confirma o horário com você: já avisei eles e te respondem por aqui.");
    expect(await handoffs()).toHaveLength(1);
  });
});
