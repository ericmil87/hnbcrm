/// <reference types="vite/client" />
/**
 * Reserva com código consultado para MENOS gente (`oferta_para_menos_pessoas`), em conversas de vários turnos com modelo de roteiro (`fetch`):
 *  - quem vai sozinho sempre termina com UM horário (sem recusa, ou com UMA pergunta quando citou outra pessoa sem dizer se ela é atendida);
 *  - grupo de verdade nunca termina com a reserva de uma pessoa só;
 *  - o simulador guarda o tamanho do grupo entre as falas e mostra o turno sem vaga como a produção.
 * Frases e nomes inventados.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import * as schedulingAiModule from "./schedulingAi";
import { assertMatchesReturns } from "./lib/assertMatchesValidator.test-helper";
import { AI_NOW, type AiSeed, seedAiAgenda } from "./lib/schedAiTestSeed.test-helper";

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


const bookLast: LlmTurn = (req) => book(offersInRequest(req).at(-1)!);
const ASK = reply("Mais alguém vai ser atendido com você?");
const lastResult = (m: Model) => toolResults(m.calls().at(-1)!).at(-1);

/** 1º turno: a IA oferece horários de UMA pessoa a partir da hora pedida. */
async function offered(s: AiSeed, time: string, service = "Consulta") {
  stubModel([find(service, "2026-06-15", { time }), offering]);
  await turn(s, s.ana, "Oi, queria ver um horário na segunda");
  expect((await stateOffers(s.ana)).some((o) => o.shownAt !== undefined)).toBe(true);
}
/** Serviço de casal cadastrado como UMA vaga (a sala é do casal). */
async function coupleAsOnePlace(s: AiSeed) {
  await t.run((ctx) => ctx.db.patch(s.services.casal, { requirements: [{ role: "Sala", kind: "room", resourceIds: [s.sala1!] }] }));
}

describe("quem vai sozinho não é recusado", () => {
  test.each<[string, string, string?]>([
    ["Quero, pode marcar pra 2 então", "14:00"],
    ["Fechou, pra duas então", "14:00"],
    ["Pode ser o primeiro. Tenho filhos, são 2 meninos, preciso sair cedo", "10:00"],
    ["Pode ser 10h. São 2 pessoas atendendo?", "10:00"],
    ["Pode ser o primeiro. Vou levar minha filha também, ela fica esperando", "10:00"],
    ["Pode ser o primeiro, minha mãe vai comigo, ela me leva de carro", "10:00"],
    ["Quero a massagem de casal às 10h", "10:00", "Massagem casal"],
  ])("%s", async (text, time, service) => {
    const s = await seedAiAgenda(t);
    if (service) await coupleAsOnePlace(s);
    await offered(s, time, service);
    const m = stubModel([bookFirst, afterBooking]);
    await turn(s, s.ana, text);
    expect(lastResult(m)).toMatchObject({ status: "reservado_aguardando_equipe" });
    expect(await appointments()).toHaveLength(1);
    expect(await handoffs()).toHaveLength(0);
  });

  test("desistência: 'pra nós duas' → 'você já veio aqui antes?' → 'ela desistiu, vou sozinha' reserva", async () => {
    const s = await seedAiAgenda(t);
    await offered(s, "10:00");
    stubModel([reply("Você já veio aqui antes?")]);
    await turn(s, s.ana, "Pode ser o primeiro, pra nós duas");
    const m = stubModel([bookFirst, afterBooking]);
    await turn(s, s.ana, "ela desistiu, vou sozinha");
    expect(lastResult(m)).toMatchObject({ status: "reservado_aguardando_equipe" });
    expect(await appointments()).toHaveLength(1);
  });
});

describe("citou outra pessoa sem dizer se ela é atendida: UMA pergunta, nunca laço", () => {
  const DOUBT = "Quero esse horário, meu marido vai comigo";
  async function doubted() {
    const s = await seedAiAgenda(t);
    await offered(s, "10:00");
    const m = stubModel([bookFirst, ASK]);
    await turn(s, s.ana, DOUBT);
    const refused = toolResults(m.calls()[1]).at(-1);
    expect(refused).toMatchObject({ status: "erro", error: "oferta_para_menos_pessoas" });
    expect(String(refused?.proximo_passo)).toContain("MESMO código");
    expect(await appointments()).toHaveLength(0);
    return s;
  }
  test.each(["não", "Não, só eu", "não, ele só dirige", "pode marcar", "Quero o das 10h mesmo", "ele só me acompanha"])("resposta %j: o MESMO código reserva", async (answer) => {
    const s = await doubted();
    const m = stubModel([bookFirst, afterBooking]);
    await turn(s, s.ana, answer);
    expect(lastResult(m)).toMatchObject({ status: "reservado_aguardando_equipe" });
    expect(await appointments()).toHaveLength(1);
  });
  test.each(["sim", "ele também vai ser atendido", "nós dois", "somos 2"])("resposta %j: é grupo, o código de 1 não reserva", async (answer) => {
    const s = await doubted();
    const m = stubModel([bookFirst, find("Massagem casal", "2026-06-15", { people: 2 }), offering]);
    await turn(s, s.ana, answer);
    expect(toolResults(m.calls()[1]).at(-1)).toMatchObject({ error: "oferta_para_menos_pessoas" });
    expect(toolResults(m.calls()[2]).at(-1)).toMatchObject({ status: "ok" });
    expect(await appointments()).toHaveLength(0);
  });
  test("pergunta com outras palavras: a marca da pergunta fica e a resposta vaga reserva", async () => {
    const s = await seedAiAgenda(t);
    await offered(s, "10:00");
    stubModel([bookFirst, reply("E nesse caso, como fica?")]);
    await turn(s, s.ana, DOUBT);
    const m = stubModel([bookFirst, afterBooking]);
    await turn(s, s.ana, "tanto faz, pode marcar");
    expect(lastResult(m)).toMatchObject({ status: "reservado_aguardando_equipe" });
    expect(await appointments()).toHaveLength(1);
  });
  test("serviço de casal com DUAS vagas no cadastro: 'massagem de casal' com código de 1 pergunta em vez de ocupar uma vaga só", async () => {
    const s = await seedAiAgenda(t);
    await offered(s, "10:00", "Massagem casal");
    const m = stubModel([bookFirst, ASK]);
    await turn(s, s.ana, "Quero a massagem de casal às 10h");
    expect(lastResult(m)).toMatchObject({ error: "oferta_para_menos_pessoas" });
    expect(await appointments()).toHaveLength(0);
  });
});

test("dúvida + busca de 1 no MESMO turno: a marca da pergunta não é apagada pela busca e a resposta vaga reserva", async () => {
  const s = await seedAiAgenda(t);
  await offered(s, "10:00");
  stubModel([bookFirst, find("Consulta", "2026-06-15", { time: "10:00" }), reply("E nesse caso, como fica?")]);
  await turn(s, s.ana, "Pode ser, minha irmã vai também");
  const m = stubModel([bookFirst, afterBooking]);
  await turn(s, s.ana, "tanto faz, pode marcar");
  expect(lastResult(m)).toMatchObject({ status: "reservado_aguardando_equipe" });
});

describe("grupo falso com certeza (o servidor entendeu grupo, o cliente vai só): a resposta à pergunta resolve", () => {
  test("recusa, busca de 1 também recusada, pergunta; 'não' → reserva (3 chamadas por turno bastam)", async () => {
    const s = await seedAiAgenda(t);
    await offered(s, "10:00");
    const first = stubModel([bookFirst, find("Consulta", "2026-06-15", { people: 1 }), reply("Vai mais alguém com você?")]);
    await turn(s, s.ana, "Pode ser o primeiro. São 2 meninos.");
    expect(toolResults(first.calls()[1]).at(-1)).toMatchObject({ error: "oferta_para_menos_pessoas" });
    expect(String(toolResults(first.calls()[1]).at(-1)?.proximo_passo)).toContain("people = 1");
    const m = stubModel([bookFirst, afterBooking]);
    await turn(s, s.ana, "não");
    expect(lastResult(m)).toMatchObject({ status: "reservado_aguardando_equipe" });
    expect(await appointments()).toHaveLength(1);
    expect(await handoffs()).toHaveLength(0);
  });
  test("depois do 'não' a busca com people 1 também vale", async () => {
    const s = await seedAiAgenda(t);
    await offered(s, "10:00");
    stubModel([bookFirst, reply("Vai mais alguém com você?")]);
    await turn(s, s.ana, "Pode ser o primeiro. São 2 meninos.");
    const m = stubModel([find("Consulta", "2026-06-15", { people: 1 }), offering]);
    await turn(s, s.ana, "não");
    expect(lastResult(m)).toMatchObject({ status: "ok" });
    const done = stubModel([bookLast, afterBooking]);
    await turn(s, s.ana, "pode ser o segundo");
    expect(lastResult(done)).toMatchObject({ status: "reservado_aguardando_equipe" });
  });
});

describe("grupo de verdade nunca termina com a reserva de uma pessoa", () => {
  test.each<[string, string, string]>([
    ["Pode ser o primeiro, pra nós duas", "Vocês já vieram aqui antes?", "não"],
    ["Pode ser o primeiro. Somos 3 amigas", "Já vieram aqui alguma vez?", "não, primeira vez"],
    ["Quero o primeiro, eu e minha irmã queremos juntas", "Vai mais alguém com você?", "sim"],
    ["Quero esse, minha irmã vai comigo", "É só para você?", "não"],
    ["Pode ser o primeiro. Somos 5 pessoas", "Posso registrar?", "pode"],
  ])("%s / %s / %s", async (said, question, answer) => {
    const s = await seedAiAgenda(t);
    await offered(s, "10:00");
    stubModel([reply(question)]);
    await turn(s, s.ana, said);
    const m = stubModel([bookFirst, ASK]);
    await turn(s, s.ana, answer);
    expect(lastResult(m)).toMatchObject({ error: "oferta_para_menos_pessoas" });
    expect(await appointments()).toHaveLength(0);
  });

  test("já com ofertas para 2 na conversa, o código ANTIGO de 1 é recusado; o de 2 registra o grupo", async () => {
    const s = await seedAiAgenda(t);
    await offered(s, "10:00", "Massagem casal");
    stubModel([bookFirst, find("Massagem casal", "2026-06-15", { people: 2 }), offering]);
    await turn(s, s.ana, "Pode ser o primeiro. São 2 meninos.");
    const m = stubModel([bookFirst, bookLast, afterBooking]);
    await turn(s, s.ana, "pode ser o primeiro");
    expect(toolResults(m.calls()[1]).at(-1)).toMatchObject({ error: "oferta_para_menos_pessoas" });
    expect(await appointments()).toHaveLength(2);
  });

  test("consultado para 2 e o cliente diz que são 3: o código de 2 é recusado com o número certo", async () => {
    const s = await seedAiAgenda(t);
    stubModel([find("Massagem casal", "2026-06-15", { people: 2 }), offering]);
    await turn(s, s.ana, "Queria uma massagem segunda pra 2 pessoas");
    const m = stubModel([bookFirst, reply("Vou ver com a equipe.")]);
    await turn(s, s.ana, "Pode ser o primeiro. Ah, agora somos 3 pessoas");
    expect(toolResults(m.calls()[1]).at(-1)).toMatchObject({ error: "oferta_para_menos_pessoas" });
    expect(String(toolResults(m.calls()[1]).at(-1)?.proximo_passo)).toContain("people = 3");
    expect(await appointments()).toHaveLength(0);
  });
});

describe("simulador", () => {
  type SimState = Record<string, unknown>;
  type Out = { reply: string | null; actions: string[]; error: string | null; schedState?: SimState };
  const sim = (s: AiSeed, transcript: Array<["customer" | "agent", string]>, schedState?: SimState, now = AI_NOW) =>
    t.withIdentity({ subject: `${s.adminUserId}|s1` }).action(api.attendant.simulateAttendant, {
      organizationId: s.organizationId, agentMemberId: s.agentId, simulatedNow: now,
      transcript: transcript.map(([role, content]) => ({ role, content })),
      ...(schedState ? { schedState: schedState as never } : {}),
    }) as Promise<Out>;

  test("grupo com sinal: a oferta para 2 guarda o tamanho entre as falas e a reserva simulada conclui", async () => {
    const s = await seedAiAgenda(t);
    await t.run(async (ctx) => {
      const doc = (await ctx.db.query("schedSettings").collect())[0];
      await ctx.db.patch(doc._id, { deposit: { holdMin: 30, trustClientWord: true, from: AI_NOW - 1 } });
    });
    const ask = "Queria uma massagem segunda pra 2 pessoas";
    stubModel([find("Massagem casal", "2026-06-15", { people: 2 }), offering]);
    const first = await sim(s, [["customer", ask]]);
    expect(first.error).toBeNull();
    expect((first.schedState!.offers as Array<{ people?: number }>).every((o) => o.people === 2)).toBe(true);
    const said: Array<["customer" | "agent", string]> = [["customer", ask], ["agent", first.reply!], ["customer", "Pode ser o primeiro, nenhum dos dois foi aí"]];
    const m = stubModel([
      (req) => ({ tools: [{ name: "bookOfferedTime", args: { offer: offersInRequest(req)[0], newPeople: 2 } }] }),
      reply("A equipe confirma o pedido em seguida."),
    ]);
    const done = await sim(s, said, first.schedState, AI_NOW + 60_000);
    expect(toolResults(m.calls()[1]).at(-1)?.error).toBeUndefined();
    expect(done.actions.some((a) => a.startsWith("Simulou a reserva"))).toBe(true);
    expect(done.actions.some((a) => a.includes("menos pessoas"))).toBe(false);
  });

  test("dúvida no simulador: uma pergunta (mesmo com outras palavras) e a resposta libera", async () => {
    const s = await seedAiAgenda(t);
    stubModel([find("Consulta", "2026-06-15"), offering]);
    const a = await sim(s, [["customer", "Oi, tem horário segunda?"]]);
    const talk: Array<["customer" | "agent", string]> = [["customer", "Oi, tem horário segunda?"], ["agent", a.reply!], ["customer", "Quero esse horário, meu marido vai comigo"]];
    stubModel([bookFirst, reply("E nesse caso, como fica?")]);
    const b = await sim(s, talk, a.schedState, AI_NOW + 60_000);
    expect(b.actions.some((x) => x.startsWith("Simulou a reserva"))).toBe(false);
    stubModel([bookFirst, reply("A equipe confirma em seguida.")]);
    const c = await sim(s, [...talk, ["agent", b.reply!], ["customer", "tanto faz, pode marcar"]], b.schedState, AI_NOW + 120_000);
    expect(c.actions.some((x) => x.startsWith("Simulou a reserva"))).toBe(true);
  });

  test("turno sem vaga: o simulador recebe o mesmo texto da produção", async () => {
    const s = await seedAiAgenda(t);
    const m = stubModel([find("Consulta", "2026-06-15", { period: "noite" }), offering]);
    await sim(s, [["customer", "Tem horário segunda à noite?"]]);
    const text = String(toolResults(m.calls()[1]).at(-1)?.resultado);
    expect(text).toContain("Não há horário livre à noite nesse dia, mas há em OUTRO turno");
    expect(text).not.toContain("NÃO foi consultado");
    const raw = await t.query(internal.schedulingAi.internalSimulateFind, {
      organizationId: s.organizationId, agentMemberId: s.agentId, now: AI_NOW,
      argsJson: JSON.stringify({ service: "Consulta", dateRef: "2026-06-15", period: "noite" }),
    });
    assertMatchesReturns(raw, schedulingAiModule.internalSimulateFind);
    expect(raw.found).toMatchObject({ periodMissed: "noite" });
    expect(raw.found).not.toHaveProperty("period");
  });
});

test("dia sem vaga nenhuma: não manda consultar de novo sem o turno (o dia inteiro já foi olhado)", async () => {
  const s = await seedAiAgenda(t);
  const m = stubModel([find("Consulta", "2026-06-14", { period: "noite" }), reply("Domingo não temos atendimento.")]);
  await turn(s, s.ana, "Tem domingo à noite?");
  const r = toolResults(m.calls()[1]).at(-1);
  expect(r?.status).toBe("sem_horarios");
  expect(String(r?.resultado)).not.toMatch(/NÃO foi consultado|SEM period/);
});
