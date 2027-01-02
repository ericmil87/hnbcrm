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
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import * as schedulingAiModule from "./schedulingAi";
import { assertMatchesReturns } from "./lib/assertMatchesValidator.test-helper";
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
  test.each(["10h pra mim e pro meu filho", "pode ser às 10h, vamos eu e meu cunhado", "às 10h, eu e a Lívia"])("resposta sem verbo de marcar: %s", async (said) => {
    const s = await seedAiAgenda(t);
    await offered(s, "10:00");
    const m = stubModel([bookFirst, ASK]);
    await turn(s, s.ana, said);
    expect(lastResult(m)).toMatchObject({ error: "oferta_para_menos_pessoas" });
    expect(await appointments()).toHaveLength(0);
  });

  test("consultado para 2 e chega mais uma ('minha mãe também quer'): o código de 2 é recusado", async () => {
    const s = await seedAiAgenda(t);
    stubModel([find("Massagem casal", "2026-06-15", { people: 2 }), offering]);
    await turn(s, s.ana, "Queria uma massagem segunda pra 2 pessoas");
    const m = stubModel([bookFirst, reply("Vou ver com a equipe.")]);
    await turn(s, s.ana, "Pode ser o primeiro. Minha mãe também quer");
    expect(toolResults(m.calls()[1]).at(-1)).toMatchObject({ error: "oferta_para_menos_pessoas" });
    expect(String(toolResults(m.calls()[1]).at(-1)?.proximo_passo)).toContain("people = 3");
    expect(await appointments()).toHaveLength(0);
  });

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

  /** O simulador com a pergunta já feita (`groupAsked`) e uma oferta de 1 mostrada. */
  async function askedInSim(s: AiSeed) {
    stubModel([find("Consulta", "2026-06-15"), offering]);
    const a = await sim(s, [["customer", "Oi, tem horário segunda?"]]);
    const talk: Array<["customer" | "agent", string]> = [["customer", "Oi, tem horário segunda?"], ["agent", a.reply!], ["customer", "Quero esse horário, meu marido vai comigo"]];
    stubModel([bookFirst, ASK]);
    const b = await sim(s, talk, a.schedState, AI_NOW + 60_000);
    expect(b.schedState).toMatchObject({ groupAsked: true });
    return { talk: [...talk, ["agent", b.reply!]] as typeof talk, state: b.schedState! };
  }
  test("a marca da pergunta sai com a busca aceita e com a reserva do turno seguinte, como na produção", async () => {
    const s = await seedAiAgenda(t);
    const { talk, state } = await askedInSim(s);
    const next: typeof talk = [...talk, ["customer", "não, só eu"]];
    stubModel([find("Consulta", "2026-06-15"), offering]);
    expect((await sim(s, next, state, AI_NOW + 120_000)).schedState).not.toHaveProperty("groupAsked");
    stubModel([bookFirst, reply("A equipe confirma em seguida.")]);
    const booked = await sim(s, next, state, AI_NOW + 120_000);
    expect(booked.actions.some((x) => x.startsWith("Simulou a reserva"))).toBe(true);
    expect(booked.schedState).not.toHaveProperty("groupAsked");
  });
  test("busca no MESMO turno da recusa não apaga a marca", async () => {
    const s = await seedAiAgenda(t);
    stubModel([find("Consulta", "2026-06-15"), offering]);
    const a = await sim(s, [["customer", "Oi, tem horário segunda?"]]);
    stubModel([bookFirst, find("Consulta", "2026-06-15"), ASK]);
    const b = await sim(s, [["customer", "Oi, tem horário segunda?"], ["agent", a.reply!], ["customer", "Quero esse horário, meu marido vai comigo"]], a.schedState, AI_NOW + 60_000);
    expect(b.schedState).toMatchObject({ groupAsked: true });
  });
  test.each([[true, true], [false, false]])("serviço de casal em UMA vaga (%s): o simulador lê os recursos e reserva (%s)", async (onePlace, books) => {
    const s = await seedAiAgenda(t);
    if (onePlace) await coupleAsOnePlace(s);
    stubModel([find("Massagem casal", "2026-06-15"), offering]);
    const a = await sim(s, [["customer", "Oi, tem horário segunda?"]]);
    stubModel([bookFirst, ASK]);
    const b = await sim(s, [["customer", "Oi, tem horário segunda?"], ["agent", a.reply!], ["customer", "Quero a massagem de casal no primeiro"]], a.schedState, AI_NOW + 60_000);
    expect(b.actions.some((x) => x.startsWith("Simulou a reserva"))).toBe(books);
  });
  test("turno solto e tamanho certo: o simulador decide como a produção", async () => {
    const s = await seedAiAgenda(t);
    for (const people of [1, 2]) {
      const m = stubModel([find("Massagem casal", "2026-06-15"), find("Massagem casal", "2026-06-15", { people }), offering]);
      await sim(s, [["customer", "Eu e meu marido queremos ir segunda"]]);
      const [refused, accepted] = toolResults(m.calls().at(-1)!);
      expect(String(refused.proximo_passo)).toMatch(/"people":2.*people = 1/);
      expect(accepted).toMatchObject({ status: "ok" });
      expect(String(accepted.resultado).includes("para 2 pessoas")).toBe(people === 2);
    }
    stubModel([find("Consulta", "2026-06-15", { time: "14:00", period: "tarde" }), offering]);
    const a = await sim(s, [["customer", "Oi, tem horário segunda?"]]);
    const b = stubModel([bookFirst, bookFirst, reply("Qual desses da tarde você prefere?")]);
    const out = await sim(s, [["customer", "Oi, tem horário segunda?"], ["agent", a.reply!], ["customer", "Tarde"]], a.schedState, AI_NOW + 60_000);
    expect(toolResults(b.calls().at(-1)!).map((r) => r.error)).toEqual(["escolha_de_horario", "escolha_de_horario"]);
    expect(out.actions.some((x) => x.startsWith("Simulou a reserva"))).toBe(false);
  });
  test("busca de grupo sem tamanho é recusada também no simulador, e a marca vai para a próxima fala", async () => {
    const s = await seedAiAgenda(t);
    const m = stubModel([find("Massagem casal", "2026-06-15"), reply("Quantas pessoas são ao todo?")]);
    const a = await sim(s, [["customer", "Queria uma massagem segunda, minha irmã vai comigo"]]);
    expect(toolResults(m.calls()[1]).at(-1)).toMatchObject({ error: "pedido_de_grupo" });
    expect(a.schedState).toMatchObject({ groupAsked: true });
    // a resposta vale na próxima fala: a busca com o tamanho é aceita
    const next = stubModel([find("Massagem casal", "2026-06-15", { people: 2 }), offering]);
    await sim(s, [["customer", "Queria uma massagem segunda, minha irmã vai comigo"], ["agent", a.reply!], ["customer", "duas"]], a.schedState, AI_NOW + 60_000);
    expect(toolResults(next.calls()[1]).at(-1)).toMatchObject({ status: "ok" });
  });
  test("modelo que só consulta e nunca responde: sai o texto seguro, como na produção", async () => {
    const s = await seedAiAgenda(t);
    stubModel([find("Consulta", "2026-06-15")]);
    const a = await sim(s, [["customer", "Oi, tem horário segunda?"]]);
    expect(a.reply).toBeTruthy();
    expect(a.actions.some((x) => x.includes("não respondeu"))).toBe(true);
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

describe("o cliente só diz o turno e mais de um horário ofertado cabe nele", () => {
  const answer = async (s: AiSeed, text: string, next: LlmTurn = reply("Qual desses da tarde você prefere?")) => {
    const m = stubModel([bookFirst, next]);
    await turn(s, s.ana, text);
    return m;
  };
  const openTwo = async () => {
    const s = await seedAiAgenda(t);
    stubModel([find("Consulta", "2026-06-15", { time: "14:00", period: "tarde" }), offering]);
    await turn(s, s.ana, "Oi, queria ver um horário na segunda");
    expect((await stateOffers(s.ana)).filter((o) => o.shownAt !== undefined)).toHaveLength(2);
    return s;
  };
  test("recusa UMA vez e manda perguntar qual; a escolha reserva", async () => {
    const s = await openTwo();
    const m = await answer(s, "Tarde");
    const r = lastResult(m);
    expect(r).toMatchObject({ status: "erro", error: "escolha_de_horario" });
    expect(String(r?.proximo_passo).match(/às \d{2}:\d{2}/g)).toHaveLength(2);
    expect(await appointments()).toHaveLength(0);
    await answer(s, "à tarde mesmo", afterBooking); // repetiu o turno: não vira laço
    expect(await appointments()).toHaveLength(1);
  });
  test("na mesma rodada, insistir não reserva: só a resposta do cliente libera", async () => {
    const s = await openTwo();
    const m = stubModel([bookFirst, bookFirst, reply("Qual desses da tarde você prefere?")]);
    await turn(s, s.ana, "Tarde");
    expect(toolResults(m.calls().at(-1)!).map((r) => r.error ?? r.status)).toEqual(["escolha_de_horario", "escolha_de_horario"]);
    expect(await appointments()).toHaveLength(0);
  });
  test.each(["Tarde, às 14h", "à tarde, o primeiro que tiver", "qualquer um da tarde"])("disse qual: %s", async (text) => {
    const s = await openTwo();
    await answer(s, text, afterBooking);
    expect(await appointments()).toHaveLength(1);
  });
  test("só um cabe no turno: reserva", async () => {
    const s = await openTwo();
    await t.run(async (ctx) => {
      const st = (await ctx.db.query("schedConversationState").collect())[0];
      await ctx.db.patch(st._id, { offers: st.offers.map((o, i) => (i === 1 ? { ...o, startTime: aiAt(9, 0, 15) } : o)) });
    });
    await answer(s, "Tarde", afterBooking);
    expect(await appointments()).toHaveLength(1);
  });
});

describe("tamanho dito e busca sem `people`: o servidor nunca preenche; a IA decide entre N e 1", () => {
  const COUNT_ASK = reply("Quantas pessoas vão ser atendidas nesse horário?");
  test.each<[string, string]>([
    ["Eu e meu marido queremos marcar pro nosso filho, segunda", "só ele"],
    ["Eu e minha mãe queremos ver um horário pra ela na segunda", "só pra ela"],
    ["Somos 2 sócios, quero marcar uma consulta pra mim segunda", "só eu"],
    ["Quero marcar com a Carla segunda. Eu e ela", "uma"],
    ...["só um", "só um mesmo", "é só um, o Davi", "1 só", "só o Davi", "o Davi, meu filho", "já disse, só o Davi", "a criança", "só a criança", "só o menino", "uma criança", "já falei, é pro meu filho", "uma só, meu filho", "só ele, a gente só acompanha", "nosso filho"].map(
      (answer): [string, string] => ["Eu e meu marido queremos marcar pro nosso filho, segunda", answer]
    ),
  ])("%s: com people 1, UMA pergunta e UM agendamento", async (said, answer) => {
    const s = await seedAiAgenda(t);
    const m = stubModel([find("Massagem casal", "2026-06-15"), find("Massagem casal", "2026-06-15", { people: 1 }), offering]);
    await turn(s, s.ana, said);
    const [refused, accepted] = toolResults(m.calls().at(-1)!);
    expect(refused).toMatchObject({ error: "pedido_de_grupo" });
    expect(String(refused.proximo_passo)).toMatch(/"people":2.*people = 1/);
    expect(accepted).toMatchObject({ status: "ok" });
    expect(String(accepted.resultado)).not.toContain("para 2 pessoas");
    const ask = stubModel([bookFirst, COUNT_ASK]);
    await turn(s, s.ana, "pode ser o primeiro");
    expect(lastResult(ask)).toMatchObject({ error: "oferta_para_menos_pessoas" });
    // a pergunta vem ANTES de qualquer busca para 2 (seriam duas reservas para uma criança)
    expect(String(lastResult(ask)?.proximo_passo)).toMatch(/Quantas pessoas vão ser atendidas.*MESMO código.*Só se ele disser 2 ou mais, chame findAvailableTimes/);
    expect(await appointments()).toHaveLength(0);
    stubModel([bookFirst, afterBooking]);
    await turn(s, s.ana, answer);
    expect(await appointments()).toHaveLength(1);
    expect(await handoffs()).toHaveLength(0);
  });
  test.each(["Quem vai ser atendido?", "É só para o seu filho ou para mais alguém?"])("a IA pergunta com outras palavras (%s): um agendamento", async (question) => {
    for (const answer of ["só ele", "nosso filho", "é pra ele"]) {
      const s = await seedAiAgenda(t);
      const before = (await appointments()).length;
      stubModel([find("Massagem casal", "2026-06-15", { people: 1 }), find("Massagem casal", "2026-06-15", { people: 1 }), offering]);
      await turn(s, s.ana, "Eu e meu marido queremos marcar pro nosso filho, segunda");
      stubModel([bookFirst, reply(question)]);
      await turn(s, s.ana, "pode ser o primeiro");
      stubModel([bookFirst, afterBooking]);
      await turn(s, s.ana, answer);
      expect((await appointments()).length - before, answer).toBe(1);
    }
  });
  test.each(["Eu e meu marido queremos ir segunda", "Somos 2, queremos ir segunda", "Queremos marcar segunda, eu e ela", "Tem horário segunda pra nós dois?"])(
    "grupo de verdade com people 1: %s: resposta que não diz uma pessoa nunca fecha UMA reserva",
    async (said) => {
      const s = await seedAiAgenda(t);
      const one = find("Massagem casal", "2026-06-15", { people: 1 });
      stubModel([one, one, offering]);
      await turn(s, s.ana, said);
      for (const answer of ["pode ser o primeiro", "ok", "às 10h", "nós dois"]) {
        const m = stubModel([bookFirst, reply("Quantas pessoas vão ser atendidas nesse horário?")]);
        await turn(s, s.ana, answer);
        expect(lastResult(m), answer).toMatchObject({ error: "oferta_para_menos_pessoas" });
      }
      expect(await appointments()).toHaveLength(0);
    }
  );
  test("busca já com people 1: recusada uma vez com a mesma orientação, depois aceita", async () => {
    const s = await seedAiAgenda(t);
    const one = find("Consulta", "2026-06-15", { people: 1 });
    const m = stubModel([one, one, offering]);
    await turn(s, s.ana, "Eu e meu marido queremos marcar pro nosso filho, segunda");
    expect(toolResults(m.calls().at(-1)!).map((r) => r.error ?? r.status)).toEqual(["pedido_de_grupo", "ok"]);
  });
  test("'Eu e meu marido queremos ir': com people 2, dois agendamentos e nenhuma pergunta", async () => {
    const s = await seedAiAgenda(t);
    const m = stubModel([find("Massagem casal", "2026-06-15"), find("Massagem casal", "2026-06-15", { people: 2 }), offering]);
    await turn(s, s.ana, "Eu e meu marido queremos ir segunda");
    expect(toolResults(m.calls().at(-1)!).map((r) => r.error ?? r.status)).toEqual(["pedido_de_grupo", "ok"]);
    stubModel([bookFirst, afterBooking]);
    await turn(s, s.ana, "o primeiro");
    expect(await appointments()).toHaveLength(2);
    expect((await outbound(s.ana)).map((x) => x.content).join(" ")).not.toMatch(/quantas pessoas|mais alguém/i);
  });
  test("recusar a HORA ('não' a 'pode ser às…?') não desfaz o grupo", async () => {
    const s = await seedAiAgenda(t);
    stubModel([find("Massagem casal", "2026-06-15"), find("Massagem casal", "2026-06-15", { people: 2 }), offering]);
    await turn(s, s.ana, "Eu e meu marido queremos ir segunda");
    const m = stubModel([find("Massagem casal", "2026-06-16"), find("Massagem casal", "2026-06-16", { people: 2 }), offering]);
    await turn(s, s.ana, "não");
    expect(toolResults(m.calls().at(-1)!).map((r) => r.error ?? r.status)).toEqual(["pedido_de_grupo", "ok"]);
  });
  test("sozinho com DOIS serviços ('encaixar os dois'): UMA reserva", async () => {
    const s = await seedAiAgenda(t);
    const m = stubModel([find("Consulta", "2026-06-15"), offering]);
    await turn(s, s.ana, "Queria uma consulta segunda. Dá pra encaixar os dois, consulta e retorno?");
    expect(lastResult(m)).toMatchObject({ status: "ok" });
    stubModel([bookFirst, afterBooking]);
    await turn(s, s.ana, "o primeiro");
    expect(await appointments()).toHaveLength(1);
  });
  test("sozinho perguntando o preço de dois pacotes: a IA pergunta, o cliente diz que é só ele, UMA reserva", async () => {
    const s = await seedAiAgenda(t);
    const m = stubModel([find("Massagem casal", "2026-06-15"), ASK]);
    await turn(s, s.ana, "Quanto fica pra 2 pacotes? Quero marcar segunda");
    expect(lastResult(m)).toMatchObject({ error: "pedido_de_grupo" });
    stubModel([find("Massagem casal", "2026-06-15"), offering]);
    await turn(s, s.ana, "não, só eu");
    stubModel([bookFirst, afterBooking]);
    await turn(s, s.ana, "o primeiro");
    expect(await appointments()).toHaveLength(1);
  });
  test("um depois do outro: continua recusada", async () => {
    const s = await seedAiAgenda(t);
    const m = stubModel([find("Massagem casal", "2026-06-15"), reply("Vou ver com a equipe.")]);
    await turn(s, s.ana, "Eu e meu marido queremos ir segunda, um depois do outro");
    expect(lastResult(m)).toMatchObject({ error: "pedido_de_grupo" });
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

describe("laço da recusa de grupo: tem fim e o cliente sempre recebe resposta", () => {
  const BIA = "Queria uma massagem segunda, eu e a Rita trabalhamos juntas";
  test("a mesma busca recusada duas vezes passa na terceira e a IA responde", async () => {
    const s = await seedAiAgenda(t);
    const two = find("Massagem casal", "2026-06-15", { people: 2 });
    const m = stubModel([two, two, two, offering]);
    await turn(s, s.ana, BIA);
    const results = toolResults(m.calls().at(-1)!);
    expect(results.map((r) => r.error ?? r.status)).toEqual(["pedido_de_grupo", "pedido_de_grupo", "ok"]);
    expect(String(results[1].proximo_passo)).toContain("responda ao cliente agora");
    expect(await outbound(s.ana)).toHaveLength(1);
    expect(await handoffs()).toHaveLength(0);
  });
  test("modelo que só chama a busca, sem parar: texto seguro ao cliente e UM repasse, sem falhar o turno", async () => {
    const s = await seedAiAgenda(t);
    const m = stubModel([find("Massagem casal", "2026-06-15", { people: 2 })]);
    await turn(s, s.ana, BIA);
    expect(await outbound(s.ana)).toHaveLength(1);
    expect(await handoffs()).toHaveLength(1);
    expect(m.calls().length).toBeLessThanOrEqual(5);
  });
});

describe("por que não dá para marcar: o motivo vai à IA (produção e simulador)", () => {
  /** Sexta 12/06, 09:00; antecedência de 1 h; funcionamento 08:00–18:00. */
  async function seedNotice(noticeMin = 60) {
    const s = await seedAiAgenda(t);
    await t.run(async (ctx) => ctx.db.patch((await ctx.db.query("schedSettings").collect())[0]._id, { minNoticeMin: noticeMin }));
    return s;
  }
  async function fill(s: AiSeed, service: "consulta" | "casal", hour: number, day: number, resourceIds: Id<"schedResources">[]) {
    await t.run(async (ctx) => {
      const { bookAppointmentCore } = await import("./lib/schedBookingOps");
      const r = await bookAppointmentCore(ctx, {
        organizationId: s.organizationId, actor: { type: "human", member: (await ctx.db.get(s.adminId))!, via: "app" }, origin: "staff",
        serviceId: s.services[service], startTime: aiAt(hour, 0, day), contactId: s.bia.contactId, resourceIds, now: Date.now(),
      });
      expect(r.ok).toBe(true);
    });
  }
  /** A mesma busca pela produção e pelo simulador: o texto tem de ser o mesmo. */
  async function both(s: AiSeed, args: Record<string, unknown>): Promise<{ status: string; text: string; next: string }> {
    const argsJson = JSON.stringify({ service: "Consulta", ...args });
    const out = await t.mutation(internal.schedulingAi.internalFindAvailableTimes, { organizationId: s.organizationId, agentMemberId: s.agentId, conversationId: s.ana.conversationId, argsJson });
    const raw = await t.query(internal.schedulingAi.internalSimulateFind, { organizationId: s.organizationId, agentMemberId: s.agentId, argsJson, now: Date.now() });
    assertMatchesReturns(raw, schedulingAiModule.internalSimulateFind);
    const m = stubModel([{ tools: [{ name: "findAvailableTimes", args: { service: "Consulta", ...args } }] }, reply("Vou ver com a equipe.")]);
    await t.withIdentity({ subject: `${s.adminUserId}|s1` }).action(api.attendant.simulateAttendant, {
      organizationId: s.organizationId, agentMemberId: s.agentId, simulatedNow: Date.now(), transcript: [{ role: "customer", content: args.people === 2 ? "Somos 2 pessoas, tem horário?" : "Tem horário?" }],
    });
    const plain = (x: unknown) => String(x).replace(/^h\d+ —/gm, "h —"); // o simulador numera do zero
    expect(plain(toolResults(m.calls()[1]).at(-1)?.resultado)).toBe(plain(out.result.resultado));
    expect(out.result.resultado).not.toMatch(/Helena|Rosa|Dupla|Bia/);
    return { status: out.result.status, text: String(out.result.resultado), next: String(out.result.proximo_passo) };
  }

  test("em cima da hora: nunca 'ocupado', manda repassar o encaixe e oferece os próximos", async () => {
    const r = await both(await seedNotice(), { dateRef: "hoje", time: "09:30" });
    expect(r.text).toContain("MOTIVO: em cima da hora");
    expect(r.text).toMatch(/NÃO está ocupado.*requestHandoff/);
    expect(r.text).toMatch(/^h1 — .*às 10:00/m);
  });
  test("em cima da hora MAS ocupado: é cheio, não encaixe", async () => {
    const s = await seedNotice(180);
    await fill(s, "consulta", 10, 12, [s.p1!]);
    expect((await both(s, { dateRef: "hoje", time: "10:00" })).text).toContain("MOTIVO: sem vaga");
    expect((await both(s, { dateRef: "hoje", time: "11:00" })).text).toContain("MOTIVO: em cima da hora");
  });
  test("cheio, fechado, já passou e minuto fora da grade", async () => {
    const s = await seedNotice();
    await fill(s, "consulta", 10, 15, [s.p1!]);
    for (const [args, reason] of [
      [{ dateRef: "2026-06-15", time: "10:00" }, "MOTIVO: sem vaga"],
      [{ dateRef: "2026-06-15", time: "20:00" }, "MOTIVO: não há atendimento"],
      [{ dateRef: "2026-06-14", time: "10:00" }, "MOTIVO: não há atendimento"],
      [{ dateRef: "hoje", time: "08:00" }, "já passou"],
      [{ dateRef: "2026-06-15", time: "14:07" }, "MOTIVO: não se começa atendimento exatamente nesse minuto"],
    ] as const) expect((await both(s, args)).text, JSON.stringify(args)).toContain(reason);
  });
  test("além do limite de dias", async () => {
    const s = await seedNotice();
    await t.run(async (ctx) => ctx.db.patch((await ctx.db.query("schedSettings").collect())[0]._id, { maxAdvanceDays: 3 }));
    expect((await both(s, { dateRef: "2026-06-15", time: "14:00" })).text).toContain("além do limite de dias");
  });
  test("cabe uma pessoa, não cabe o grupo", async () => {
    const s = await seedNotice();
    await fill(s, "casal", 10, 15, [s.dupla!]);
    const r = await both(s, { service: "Massagem casal", dateRef: "2026-06-15", time: "10:00", people: 2 });
    expect(r.text).toContain("não cabe o grupo todo");
    expect(r.text).toContain("salas separadas");
  });
  test("o dia de hoje sem hora pedida: o que sobrou está em cima da hora, não cheio", async () => {
    const s = await seedNotice();
    vi.setSystemTime(aiAt(16, 30, 12)); // só 17:00 ainda cabe, e a antecedência de 1 h corta
    const r = await both(s, { dateRef: "hoje" });
    expect(r.status).toBe("sem_horarios");
    expect(r.text).toContain("MOTIVO: em cima da hora");
    expect(r.next).toContain("requestHandoff");
  });
  test("turno: 'hoje de manhã' cortado pela antecedência oferece a tarde e diz por quê", async () => {
    const r = await both(await seedNotice(240), { dateRef: "hoje", period: "manha" });
    expect(r.text).toContain("mas há em OUTRO turno");
    expect(r.text).toContain("MOTIVO: antecedência mínima");
  });
  describe("antecedência longa é regra da casa, não encaixe: nada de repasse", () => {
    const day = async () => seedNotice(24 * 60);
    test("hora pedida, com alternativas no mesmo dia (antecedência de 4 h)", async () => {
      const r = await both(await seedNotice(240), { dateRef: "hoje", time: "10:00" });
      expect(r.text).toContain("4 horas de antecedência");
      expect(r.text).toMatch(/NÃO está ocupado/);
      expect(r.text + r.next).not.toMatch(/em cima da hora|chame requestHandoff|encaixe/);
      expect(r.text).toMatch(/^h1 — .*às 13:00/m);
    });
    test("'tem hoje?' com 24 h: diz a regra e oferece a próxima data", async () => {
      const s = await day();
      for (const args of [{ dateRef: "hoje" }, { dateRef: "hoje", time: "15:00" }, { dateRef: "hoje", period: "tarde" }]) {
        const r = await both(s, args);
        expect(r.status).toBe("sem_horarios");
        expect(r.text).toContain("1 dia de antecedência");
        expect(r.text).toContain("A próxima data com horário livre é");
        expect(r.next).toContain("data sugerida");
        expect(r.text + r.next).not.toMatch(/em cima da hora|requestHandoff|encaixe/);
      }
    });
    test("parte do dia cortada: o aviso diz a regra, sem repasse", async () => {
      const r = await both(await seedNotice(240), { dateRef: "hoje" });
      expect(r.text).toContain("não diga que o começo está cheio");
      expect(r.text).toContain("4 horas de antecedência");
      expect(r.text).not.toMatch(/requestHandoff/);
    });
    test("3 h ainda é encaixe", async () => expect((await both(await seedNotice(180), { dateRef: "hoje", time: "10:00" })).text).toMatch(/requestHandoff/));
    test("a antecedência do SERVIÇO vence a da casa", async () => {
      const s = await seedNotice(60);
      await t.run((ctx) => ctx.db.patch(s.services.consulta, { minNoticeMin: 24 * 60 }));
      expect((await both(s, { dateRef: "hoje", time: "15:00" })).text).toContain("1 dia de antecedência");
    });
    test("ponta a ponta: a resposta com a regra passa nas travas e sai sem repasse", async () => {
      const s = await day();
      const TEXT = "Para marcar por aqui é preciso pelo menos 1 dia de antecedência. Posso ver a segunda-feira para você?";
      stubModel([find("Consulta", "hoje"), reply(TEXT)]);
      await turn(s, s.ana, "Tem hoje?");
      expect((await outbound(s.ana)).map((x) => x.content)).toEqual([TEXT]);
      expect(await handoffs()).toHaveLength(0);
    });
  });
  test("encaixe: diz o limite e que as ofertas abaixo dele PODEM ser marcadas; repasse só se o cliente insistir", async () => {
    const s = await seedNotice(); // 09:00 + 1 h
    for (const args of [{ dateRef: "hoje" }, { dateRef: "hoje", time: "09:30" }]) {
      const r = await both(s, args);
      expect(r.text).toContain("antes das 10:00");
      expect(r.text).toContain("PODEM ser marcados normalmente");
      expect(r.text).toMatch(/[Ss]ó se o cliente insistir em algo antes das 10:00, chame requestHandoff/);
    }
  });
  test("parte do dia cortada: as ofertas vêm com o aviso de que o começo não está cheio; amanhã em diante, sem aviso", async () => {
    const s = await seedNotice();
    const today = await both(s, { dateRef: "hoje" });
    expect(today.text).toContain("não diga que o começo está cheio");
    expect((await both(s, { dateRef: "2026-06-15" })).text).not.toMatch(/em cima da hora|MOTIVO/);
  });
  test("com o profissional pedido honrado, 'cheio' e 'fechado' não são contados", async () => {
    const s = await seedNotice();
    await fill(s, "consulta", 10, 15, [s.p1!]);
    const find = async (time: string) =>
      (await t.mutation(internal.schedulingAi.internalFindAvailableTimes, { organizationId: s.organizationId, agentMemberId: s.agentId, conversationId: s.ana.conversationId, argsJson: JSON.stringify({ service: "Consulta", dateRef: "2026-06-15", time, professional: "Helena" }) })).result.resultado!;
    for (const time of ["10:00", "20:00"]) {
      expect(await find(time)).toContain("O motivo não foi informado");
      expect(await find(time)).not.toContain("MOTIVO");
    }
  });
  test("ponta a ponta: a resposta que o motivo pede (em cima da hora, encaixe com a equipe, repasse) passa nas travas e sai", async () => {
    const s = await seedNotice();
    const TEXT = "Esse horário está muito em cima da hora para marcar por aqui. A equipe vai ver se consegue um encaixe e te responde.";
    stubModel([find("Consulta", "hoje", { time: "09:30" }), { tools: [{ name: "requestHandoff", args: { reason: "Encaixe em cima da hora", summary: "Pediu hoje cedo" } }, { name: "replyToCustomer", args: { text: TEXT } }] }]);
    await turn(s, s.ana, "Tem hoje às 9h30?");
    expect((await outbound(s.ana)).map((x) => x.content)).toEqual([TEXT]);
    expect(await handoffs()).toHaveLength(1);
  });
});
