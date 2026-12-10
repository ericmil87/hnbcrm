/// <reference types="vite/client" />
/**
 * Agenda v2 (B3) — o Atendente REMARCA e CANCELA horários do cliente (tools `findRescheduleTimes`, `rescheduleToOfferedTime`, `requestCancel`,
 * `confirmCancel`), com a mesma disciplina de `bookOfferedTime`: a IA nunca manda id (ref `a1` do envelope, código `h…`/`c…` emitido aqui),
 * o horário novo só vem de oferta de REMARCAÇÃO mostrada antes da resposta do cliente, o cancelamento tem duas fases e tudo passa pela porta.
 * O "modelo" é um roteiro que lê o envelope e os resultados das tools, como um modelo de verdade; o juiz fica desligado (seed).
 *
 * Interruptor `ai.changeToolsEnabled` (ausente = desligado): desligado, as tools não existem e a IA repassa como antes (regressão explícita).
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { assertMatchesReturns } from "./lib/assertMatchesValidator.test-helper";
import { type AiSeed, AI_NOW, aiAt, seedAiAgenda } from "./lib/schedAiTestSeed.test-helper";
import * as ai from "./schedulingAi";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const TEST_ENCRYPTION_KEY = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
const MIN = 60_000;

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
// Modelo simulado por roteiro
// ---------------------------------------------------------------------------

type ToolCall = { name: string; args: Record<string, unknown> };
type Req = { messages: Array<{ role: string; content: string }>; tools?: Array<{ function: { name: string } }> };
type Value = { tools: ToolCall[] };
type Entry = Value | ((req: Req) => Value);
const reply = (text: string): Value => ({ tools: [{ name: "replyToCustomer", args: { text } }] });
const call = (name: string, args: Record<string, unknown> = {}): Value => ({ tools: [{ name, args }] });

const toolResults = (req: Req) => req.messages.filter((m) => m.role === "tool").map((m) => JSON.parse(m.content) as Record<string, string>);
const lastResult = (req: Req) => toolResults(req).at(-1)!;
const toolNames = (req: Req) => (req.tools ?? []).map((x) => x.function.name);
/** Um campo JSON do ÚLTIMO envelope (o que um modelo real leria). */
function envelopeField<T>(req: Req, key: string): T | undefined {
  const text = [...req.messages].reverse().map((m) => String(m.content)).find((c) => c.includes(`"${key}"`));
  if (!text) return undefined;
  const at = text.indexOf(`"${key}"`) + key.length + 3;
  const open = text[text.slice(at).search(/[[{]/) + at];
  const close = open === "[" ? "]" : "}";
  const start = text.indexOf(open, at);
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === open) depth++;
    if (text[i] === close && --depth === 0) return JSON.parse(text.slice(start, i + 1)) as T;
  }
  return undefined;
}
type Item = { ref: string; horario: string; situacao: string; o_que_dizer: string; pode_remarcar?: string; pode_cancelar?: string };
const envelopeOf = (req: Req) => envelopeField<Item[]>(req, "horarios_do_cliente") ?? [];
const offersOf = (req: Req) => envelopeField<Array<{ codigo: string; horario: string; para_remarcar?: string }>>(req, "ofertas_vigentes") ?? [];

/** Oferece os horários do último resultado (cita dia e hora: a oferta passa a valer quando a mensagem sai). */
const offering: Entry = (req) => reply(`Para a troca, tenho ${[...String(lastResult(req).resultado ?? "").matchAll(/^h\d+ — (.+)$/gm)].map((x) => x[1]).slice(0, 2).join(" ou ")}. Qual prefere?`);
/** Responde com a frase do resultado (o que as instruções mandam). */
const sayResult: Entry = (req) => reply(String(lastResult(req).resultado));
/** Faz a pergunta de confirmação que o resultado de `requestCancel` manda fazer. */
const askConfirm: Entry = (req) => reply(/"(.+?)"/.exec(String(lastResult(req).proximo_passo))![1]);
const rescheduleFirstOffer: Entry = (req) => call("rescheduleToOfferedTime", { offer: offersOf(req)[0].codigo });
const confirmPending: Entry = (req) => call("confirmCancel", { code: envelopeField<{ codigo: string }>(req, "confirmacao_pendente")!.codigo });

function chat(message: Record<string, unknown>, finish = "stop"): Response {
  return new Response(JSON.stringify({ choices: [{ message, finish_reason: finish }], usage: { prompt_tokens: 300, completion_tokens: 60 } }), { status: 200, headers: { "Content-Type": "application/json" } });
}
function stubLlm(script: Entry[]) {
  let a = 0;
  const requests: Req[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: unknown) => {
      if (!String(input).includes("/chat/completions")) throw new Error(`fetch inesperado: ${String(input)}`);
      const body = JSON.parse((init as { body: string }).body) as Req;
      requests.push(body);
      const entry = script[Math.min(a, script.length - 1)];
      const turn = typeof entry === "function" ? entry(body) : entry;
      const i = a++;
      return chat({ role: "assistant", content: null, tool_calls: turn.tools.map((tc, k) => ({ id: `call_${i}_${k}`, type: "function", function: { name: tc.name, arguments: JSON.stringify(tc.args) } })) }, "tool_calls");
    })
  );
  return { requests, calls: () => a };
}

type Who = AiSeed["ana"];
async function turn(s: AiSeed, who: Who, content: string): Promise<void> {
  vi.setSystemTime(Date.now() + MIN);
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

const outbound = (who: Who) =>
  t.run(async (ctx) => (await ctx.db.query("messages").withIndex("by_conversation_and_created", (q) => q.eq("conversationId", who.conversationId)).collect()).filter((m) => m.direction === "outbound"));
const lastReply = async (who: Who) => (await outbound(who)).at(-1)!.content;
const handoffs = () => t.run((ctx) => ctx.db.query("handoffs").collect());
const appointments = () => t.run((ctx) => ctx.db.query("schedAppointments").collect());
const notifications = (type: string) => t.run(async (ctx) => (await ctx.db.query("notifications").collect()).filter((n) => n.type === type));

/** O horário que o cliente JÁ TEM, marcado pela equipe pela porta: terça 16/06 às 10h, Consulta com a Dra. Helena (ou `startTime`). */
async function staffBook(s: AiSeed, opts: { startTime?: number; who?: Who; service?: Id<"schedServices">; resourceIds?: Id<"schedResources">[]; partyKey?: string; leadId?: Id<"leads"> } = {}) {
  return await t.run(async (ctx) => {
    const { bookAppointmentCore } = await import("./lib/schedBookingOps");
    const admin = (await ctx.db.get(s.adminId))!;
    const r = await bookAppointmentCore(ctx, {
      organizationId: s.organizationId, actor: { type: "human", member: admin, via: "app" }, origin: "staff",
      serviceId: opts.service ?? s.services.consulta, startTime: opts.startTime ?? aiAt(10, 0, 16), contactId: (opts.who ?? s.ana).contactId,
      resourceIds: opts.resourceIds ?? [s.p1!], ...(opts.partyKey ? { partyKey: opts.partyKey } : {}), ...(opts.leadId ? { leadId: opts.leadId } : {}), now: Date.now(),
    });
    if (!r.ok || "preview" in r) throw new Error("staffBook falhou");
    return r.appointmentId;
  });
}

const ACK = (s: AiSeed) => ({ by: s.adminId, at: AI_NOW });
/** Interruptor LIGADO + política. `auto` (remarcar sozinha / cancelar) só vale com o aceite. */
async function seedOn(opts: { reschedule?: "off" | "propose" | "auto"; cancel?: "handoff" | "auto"; minNotice?: number; ack?: boolean; book?: "off" | "propose" | "auto"; mode?: "suggest" | "autopilot" } = {}) {
  const s = await seedAiAgenda(t, {
    ai: {
      changeToolsEnabled: true,
      reschedule: opts.reschedule ?? "propose",
      cancel: opts.cancel ?? "auto",
      ...(opts.book ? { book: opts.book } : {}),
      ...(opts.minNotice !== undefined ? { cancelMinNoticeHours: opts.minNotice } : {}),
    },
    ...(opts.mode ? { mode: opts.mode } : {}),
  });
  if (opts.ack !== false) {
    await t.run(async (ctx) => {
      const doc = (await ctx.db.query("schedSettings").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).first())!;
      await ctx.db.patch(doc._id, { ai: { ...doc.ai, autoAck: ACK(s) } });
    });
  }
  return s;
}

const directArgs = (s: AiSeed, who: Who, args: Record<string, unknown>) => ({
  organizationId: s.organizationId, agentMemberId: s.agentId, conversationId: who.conversationId, argsJson: JSON.stringify(args),
});
/**
 * Marca as ofertas (e a pergunta de confirmação) como MOSTRADAS e o cliente respondendo depois com `answer` (o que o commit da mensagem + a
 * resposta fazem no fluxo real).
 */
async function showOffersAndAnswer(who: Who, answer = "sim, pode") {
  await t.run(async (ctx) => {
    const st = (await ctx.db.query("schedConversationState").withIndex("by_conversation", (q) => q.eq("conversationId", who.conversationId)).first())!;
    await ctx.db.patch(st._id, { offers: st.offers.map((o) => ({ ...o, shownAt: Date.now() - 2 * MIN })), ...(st.pendingCancel ? { pendingCancel: { ...st.pendingCancel, shownAt: Date.now() - 2 * MIN } } : {}) });
    await ctx.db.patch(who.conversationId, { lastInboundAt: Date.now() - MIN });
    const conv = (await ctx.db.get(who.conversationId))!;
    await ctx.db.insert("messages", {
      organizationId: conv.organizationId, conversationId: who.conversationId, leadId: who.leadId,
      direction: "inbound", senderType: "contact", content: answer, contentType: "text", isInternal: false, createdAt: Date.now() - MIN,
    });
  });
}

const TUE = "terça-feira, 16/06, às 10:00";
/** A pergunta CANÔNICA do servidor para cancelar o horário de terça (o texto que sai, seja o que for que o modelo escreva). */
const Q_TUE = `Você confirma o cancelamento do seu horário de ${TUE} (Consulta)? Responda SIM para cancelar ou NÃO para manter.`;

// ---------------------------------------------------------------------------
// Interruptor desligado = exatamente o comportamento de antes
// ---------------------------------------------------------------------------

describe("interruptor `ai.changeToolsEnabled` desligado (padrão): nada muda", () => {
  test("as tools não existem, o envelope não ganha pode_remarcar/pode_cancelar e o prompt manda repassar", async () => {
    const s = await seedAiAgenda(t, { ai: { reschedule: "auto", cancel: "auto" } });
    await staffBook(s);
    const m = stubLlm([call("findRescheduleTimes", { appointment: "a1", dateRef: "2026-06-18" }), (req) => reply(`Erro: ${lastResult(req).error}`)]);
    await turn(s, s.ana, "quero trocar minha consulta de terça para quinta");
    const req = m.requests[0];
    for (const n of ["findRescheduleTimes", "rescheduleToOfferedTime", "requestCancel", "confirmCancel"]) expect(toolNames(req)).not.toContain(n);
    expect(toolNames(req)).toContain("findAvailableTimes");
    expect(Object.keys(envelopeOf(req)[0])).toEqual(["ref", "horario", "servico", "situacao", "o_que_dizer"]);
    expect(req.messages[0].content).toMatch(/REMARCAR ou CANCELAR .*chame requestHandoff/);
    expect(req.messages[0].content).not.toMatch(/findRescheduleTimes/);
    // chamada alucinada: o executor recusa (a tool não foi oferecida nesta run)
    expect(lastResult(m.requests[1])).toMatchObject({ status: "erro", error: "ferramenta_indisponivel" });
    expect((await appointments()).map((a) => a.status)).toEqual(["scheduled"]);
  });

  test("o executor recusa mesmo chamado direto (não confia no filtro do registry)", async () => {
    const s = await seedAiAgenda(t, { ai: { reschedule: "auto", cancel: "auto", autoAck: undefined } });
    await staffBook(s);
    for (const fn of [internal.schedulingAi.internalFindRescheduleTimes, internal.schedulingAi.internalRequestCancel, internal.schedulingAi.internalConfirmCancel, internal.schedulingAi.internalRescheduleToOfferedTime]) {
      const out = await t.mutation(fn, directArgs(s, s.ana, { appointment: "a1", dateRef: "amanha", code: "c1", offer: "h1" }));
      expect(out.result).toMatchObject({ status: "erro", error: "ferramenta_indisponivel" });
    }
    expect((await appointments()).map((a) => a.status)).toEqual(["scheduled"]);
    expect(await handoffs()).toHaveLength(0);
  });

  test("modo sugestão (rascunho): as tools de mudança não entram nem com o interruptor ligado", async () => {
    const s = await seedOn({ mode: "suggest" });
    await staffBook(s);
    const m = stubLlm([reply("A equipe cuida da troca.")]);
    await turn(s, s.ana, "quero remarcar minha consulta");
    expect(toolNames(m.requests[0])).not.toContain("findRescheduleTimes");
    expect(toolNames(m.requests[0])).not.toContain("requestCancel");
    expect(envelopeOf(m.requests[0])[0].pode_remarcar).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Remarcar
// ---------------------------------------------------------------------------

describe("remarcar", () => {
  test("PROPOSE: busca de remarcação, oferta, escolha → pedido de troca; o original CONTINUA valendo; aviso de aprovação; envelope seguinte coerente", async () => {
    const s = await seedOn({ reschedule: "propose" });
    const orig = await staffBook(s);
    const m = stubLlm([call("findRescheduleTimes", { appointment: "a1", dateRef: "2026-06-18" }), offering, rescheduleFirstOffer, sayResult]);
    await turn(s, s.ana, "quero trocar minha consulta de terça para quinta");
    const env = envelopeOf(m.requests[0]);
    expect(env[0]).toMatchObject({ ref: "a1", horario: TUE, pode_remarcar: "sim", pode_cancelar: "sim" });
    expect(toolNames(m.requests[0])).toEqual(expect.arrayContaining(["findRescheduleTimes", "rescheduleToOfferedTime", "requestCancel", "confirmCancel"]));
    const found = lastResult(m.requests[1]);
    expect(found.status).toBe("ok");
    expect(found.resultado).toMatch(new RegExp(`^Para REMARCAR o horário de ${TUE}`));
    expect(found.proximo_passo).toMatch(/rescheduleToOfferedTime/);
    expect(await lastReply(s.ana)).toMatch(/^Para a troca, tenho quinta-feira, 18\/06/);

    await turn(s, s.ana, "pode ser o primeiro");
    expect(offersOf(m.requests[2])[0].para_remarcar).toMatch(/troca o horário de terça-feira, 16\/06/);
    const res = lastResult(m.requests[3]);
    expect(res.status).toBe("troca_pedida_aguardando_equipe");
    const appts = await appointments();
    const original = appts.find((a) => a._id === orig)!;
    const proposal = appts.find((a) => a._id !== orig)!;
    expect(original.status).toBe("scheduled");
    expect(proposal).toMatchObject({ status: "pending_approval", rescheduleOfId: orig, serviceId: s.services.consulta, origin: "ai" });
    expect(proposal.resources.map((r) => r.resourceId)).toContain(s.p1);
    const text = await lastReply(s.ana);
    expect(text).toMatch(/^Pedi a troca para quinta-feira, 18\/06, às \d{2}:\d{2} e a equipe confirma\. Por enquanto, seu horário de terça-feira, 16\/06, às 10:00 continua valendo\.$/);
    expect(await handoffs()).toHaveLength(0);
    expect(await notifications("appointment_pending_approval")).toHaveLength(1);
    expect(await notifications("appointment_ai_booked")).toHaveLength(0);

    // próxima mensagem: o envelope diz que o pedido de troca aguarda e que o original continua valendo
    const m2 = stubLlm([reply("Seu pedido de troca aguarda a equipe; o horário de terça continua valendo.")]);
    await turn(s, s.ana, "e aí, trocou?");
    const env2 = envelopeOf(m2.requests[0]);
    const prop = env2.find((x) => x.situacao === "pedido de troca aguardando a equipe")!;
    expect(prop.o_que_dizer).toMatch(/não diga que foi remarcado/);
    expect(prop.pode_cancelar).toBe("sim (desistir do pedido, com confirmação)");
    const kept = env2.find((x) => x.horario === TUE)!;
    expect(kept.o_que_dizer).toMatch(/continua valendo até a equipe aprovar/);
    expect(kept.pode_remarcar).toMatch(/^não: já há um pedido de troca/);

    // rodada de acertos (item 1): o contexto carrega o início do ORIGINAL no pedido de troca da IA desta conversa (`proposedFrom`), que vira
    // `ClaimState.changes.proposed` (lastro de frase de PEDIDO, nunca de "remarquei")
    const ctx = await t.query(internal.schedulingAi.internalContextBlock, { organizationId: s.organizationId, agentMemberId: s.agentId, conversationId: s.ana.conversationId, now: Date.now() });
    const item = ctx!.upcoming.find((u) => u.status === "pending_approval")!;
    expect(item.proposedFrom).toBe(original.startTime);
    expect(ctx!.upcoming.find((u) => u.status === "scheduled")!.proposedFrom).toBeUndefined();
    assertMatchesReturns(ctx, ai.internalContextBlock);
    // outra conversa do mesmo contato não herda o lastro (o carimbo `aiChange` é desta conversa)
    const other = await t.query(internal.schedulingAi.internalContextBlock, { organizationId: s.organizationId, agentMemberId: s.agentId, now: Date.now() });
    expect((other?.upcoming ?? []).some((u) => u.proposedFrom !== undefined)).toBe(false);
  });

  test("AUTO (com aceite): a troca é feita pela porta; o antigo vira 'remarcado', o novo nasce marcado; aviso 'a IA remarcou' (kind rescheduled)", async () => {
    const s = await seedOn({ reschedule: "auto" });
    const orig = await staffBook(s);
    stubLlm([call("findRescheduleTimes", { appointment: "a1", dateRef: "2026-06-18", time: "14:00" }), offering, rescheduleFirstOffer, sayResult]);
    await turn(s, s.ana, "dá pra passar minha consulta de terça para quinta às 14h?");
    expect(await lastReply(s.ana)).toMatch(/^Para a troca, tenho quinta-feira, 18\/06, às 14:00/);
    await turn(s, s.ana, "isso, 14h");
    const appts = await appointments();
    const old = appts.find((a) => a._id === orig)!;
    const fresh = appts.find((a) => a._id !== orig)!;
    expect(old.status).toBe("rescheduled");
    expect(fresh).toMatchObject({ status: "scheduled", rescheduledFromId: orig, startTime: aiAt(14, 0, 18) });
    expect(fresh.resources.map((r) => r.resourceId)).toContain(s.p1);
    expect(await lastReply(s.ana)).toBe("Remarcado: seu horário de terça-feira, 16/06, às 10:00 passou para quinta-feira, 18/06, às 14:00.");
    const notes = await notifications("appointment_ai_booked");
    expect(notes.length).toBeGreaterThan(0);
    expect(notes[0].title).toBe("A IA remarcou um horário a pedido do cliente");
    expect(notes[0].body).toMatch(/^De .*16\/06.* para .*18\/06/);
    expect(notes[0].data).toMatchObject({ kind: "rescheduled", appointmentId: fresh._id });
    expect(await handoffs()).toHaveLength(0);
  });

  test("AUTO sem o aceite vale como PROPOSE (pedido de troca)", async () => {
    const s = await seedOn({ reschedule: "auto", ack: false, cancel: "handoff" });
    await staffBook(s);
    stubLlm([call("findRescheduleTimes", { appointment: "a1", dateRef: "2026-06-18" }), offering, rescheduleFirstOffer, sayResult]);
    await turn(s, s.ana, "quero trocar para quinta");
    await turn(s, s.ana, "o primeiro");
    expect((await appointments()).map((a) => a.status).sort()).toEqual(["pending_approval", "scheduled"]);
    expect(await lastReply(s.ana)).toMatch(/^Pedi a troca/);
  });

  test("OFF (interruptor ligado): sem as tools de remarcar; pode_remarcar diz repasse; executor direto cria o repasse com o rótulo", async () => {
    const s = await seedOn({ reschedule: "off" });
    await staffBook(s);
    const m = stubLlm([reply("A equipe cuida da troca.")]);
    await turn(s, s.ana, "quero remarcar");
    expect(toolNames(m.requests[0])).not.toContain("findRescheduleTimes");
    expect(toolNames(m.requests[0])).toContain("requestCancel");
    expect(envelopeOf(m.requests[0])[0].pode_remarcar).toBe("não: com a equipe (chame requestHandoff)");
    const out = await t.mutation(internal.schedulingAi.internalFindRescheduleTimes, directArgs(s, s.ana, { appointment: "a1", dateRef: "amanha" }));
    expect(out.result.error).toBe("remarcacao_e_com_a_equipe");
    expect(out.control.handoff).toBe(true);
    expect((await handoffs())[0].reason).toBe("Cliente quer remarcar um horário");
  });

  test("dois horários: sem ref a IA recebe a lista para perguntar qual; com a ref certa busca; ref de outro contato é recusada com a mesma resposta genérica", async () => {
    const s = await seedOn();
    await staffBook(s);
    // outro SERVIÇO: a porta conta os ativos do mesmo serviço contra `maxActivePerContact` (padrão 1 para a IA), inclusive na troca
    await staffBook(s, { startTime: aiAt(15, 0, 17), service: s.services.sessao, resourceIds: [s.sala1!] });
    await staffBook(s, { who: s.bia, startTime: aiAt(11, 0, 16) });
    const which = await t.mutation(internal.schedulingAi.internalFindRescheduleTimes, directArgs(s, s.ana, { dateRef: "2026-06-18" }));
    expect(which.result.error).toBe("qual_horario");
    expect(which.result.proximo_passo).toMatch(/a1 — terça-feira, 16\/06, às 10:00 \(Consulta\); a2 — quarta-feira, 17\/06, às 15:00/);
    expect(which.result.proximo_passo).not.toMatch(/11:00/); // o horário da Bia nunca aparece
    const unknown = await t.mutation(internal.schedulingAi.internalFindRescheduleTimes, directArgs(s, s.ana, { appointment: "a3", dateRef: "2026-06-18" }));
    expect(unknown.result.error).toBe("horario_desconhecido");
    const idArg = await t.mutation(internal.schedulingAi.internalRequestCancel, directArgs(s, s.ana, { appointment: "k17abcdef" }));
    expect(idArg.result.error).toBe("horario_desconhecido");
    const ok = await t.mutation(internal.schedulingAi.internalFindRescheduleTimes, directArgs(s, s.ana, { appointment: "a2", dateRef: "2026-06-18" }));
    expect(ok.result.resultado).toMatch(/^Para REMARCAR o horário de quarta-feira, 17\/06, às 15:00/);
  });

  test("sem horário no dia pedido: 'sem horários' com o horário atual valendo (nada muda)", async () => {
    const s = await seedOn();
    await staffBook(s);
    const out = await t.mutation(internal.schedulingAi.internalFindRescheduleTimes, directArgs(s, s.ana, { appointment: "a1", dateRef: "2026-06-13" })); // sábado: fechado
    expect(out.result.status).toBe("sem_horarios");
    expect(out.result.proximo_passo).toMatch(new RegExp(`O horário de ${TUE} continua valendo; NÃO diga que foi remarcado`));
    expect(out.control.codes ?? []).toEqual([]);
    expect((await appointments()).map((a) => a.status)).toEqual(["scheduled"]);
  });

  test("oferta de REMARCAÇÃO não marca horário novo e oferta de marcação não troca horário", async () => {
    const s = await seedOn();
    await staffBook(s);
    const found = await t.mutation(internal.schedulingAi.internalFindRescheduleTimes, directArgs(s, s.ana, { appointment: "a1", dateRef: "2026-06-18" }));
    const rCode = found.control.codes![0];
    const nFound = await t.mutation(internal.schedulingAi.internalFindAvailableTimes, directArgs(s, s.ana, { service: "Sessão", dateRef: "2026-06-19" }));
    const nCode = nFound.control.codes![0];
    await showOffersAndAnswer(s.ana);
    const viaBook = await t.mutation(internal.schedulingAi.internalBookOfferedTime, directArgs(s, s.ana, { offer: rCode }));
    expect(viaBook.result.error).toBe("oferta_de_remarcacao");
    const viaReschedule = await t.mutation(internal.schedulingAi.internalRescheduleToOfferedTime, directArgs(s, s.ana, { offer: nCode }));
    expect(viaReschedule.result.error).toBe("oferta_de_marcacao");
    expect(await appointments()).toHaveLength(1);
  });

  test("troca na MESMA rodada da oferta é recusada (o cliente não viu a oferta)", async () => {
    const s = await seedOn();
    await staffBook(s);
    const m = stubLlm([
      call("findRescheduleTimes", { appointment: "a1", dateRef: "2026-06-18" }),
      (req) => call("rescheduleToOfferedTime", { offer: /^(h\d+) — /m.exec(String(lastResult(req).resultado))![1] }),
      offering,
    ]);
    await turn(s, s.ana, "troca minha consulta para quinta");
    expect(lastResult(m.requests[2])).toMatchObject({ status: "erro", error: "aguarde_resposta_do_cliente" });
    expect(await appointments()).toHaveLength(1);
  });

  test("camadas de defesa: oferta apontando para horário de OUTRO contato ou de outra org não troca nada (executor), e a porta recusa a IA fora da conversa", async () => {
    const s = await seedOn({ reschedule: "auto" });
    await staffBook(s);
    const biaAppt = await staffBook(s, { who: s.bia, startTime: aiAt(11, 0, 16) });
    const found = await t.mutation(internal.schedulingAi.internalFindRescheduleTimes, directArgs(s, s.ana, { appointment: "a1", dateRef: "2026-06-18" }));
    // adulterar a oferta guardada (o que a IA nunca consegue: ela só vê o código) para apontar para o horário da Bia
    await t.run(async (ctx) => {
      const st = (await ctx.db.query("schedConversationState").withIndex("by_conversation", (q) => q.eq("conversationId", s.ana.conversationId)).first())!;
      await ctx.db.patch(st._id, { offers: st.offers.map((o) => ({ ...o, rescheduleOfId: biaAppt })) });
    });
    await showOffersAndAnswer(s.ana);
    const out = await t.mutation(internal.schedulingAi.internalRescheduleToOfferedTime, directArgs(s, s.ana, { offer: found.control.codes![0] }));
    expect(out.result.error).toBe("horario_mudou");
    expect((await appointments()).find((a) => a._id === biaAppt)!.status).toBe("scheduled");
    // segunda camada: a porta com ator IA da conversa da Ana não acha o horário da Bia
    await expect(
      t.run(async (ctx) => {
        const { rescheduleAppointmentCore } = await import("./lib/schedBookingOps");
        const agent = (await ctx.db.get(s.agentId))!;
        await rescheduleAppointmentCore(ctx, { appointment: (await ctx.db.get(biaAppt))!, actor: { type: "ai", member: agent, conversationId: s.ana.conversationId }, startTime: aiAt(14, 0, 18), now: Date.now() });
      })
    ).rejects.toThrow(/Agendamento não encontrado/);
  });

  test("grupo e pedido pendente: remarcar não; grupo vai para a equipe com rótulo, pedido pendente orienta a desistir (sem repasse)", async () => {
    const s = await seedOn();
    await staffBook(s, { service: s.services.casal, resourceIds: [s.dupla!], partyKey: "grp1" });
    const out = await t.mutation(internal.schedulingAi.internalFindRescheduleTimes, directArgs(s, s.ana, { appointment: "a1", dateRef: "2026-06-18" }));
    expect(out.result.error).toBe("remarcacao_e_com_a_equipe");
    expect((await handoffs())[0].reason).toBe("Cliente quer remarcar um horário (horário de grupo)");
  });
});

// ---------------------------------------------------------------------------
// Cancelar e desistir
// ---------------------------------------------------------------------------

describe("cancelar (duas fases) e desistir do pedido", () => {
  test("feliz: pergunta com dia e hora → cliente confirma na mensagem seguinte → cancelado pela porta (cancelledByClass client); aviso 'a IA cancelou'", async () => {
    const s = await seedOn({ cancel: "auto" });
    const appt = await staffBook(s);
    const m = stubLlm([call("requestCancel"), askConfirm, confirmPending, sayResult]);
    await turn(s, s.ana, "preciso cancelar minha consulta");
    expect(lastResult(m.requests[1])).toMatchObject({ status: "confirmar_com_cliente" });
    expect(await lastReply(s.ana)).toBe(Q_TUE);
    expect((await appointments())[0].status).toBe("scheduled");
    await turn(s, s.ana, "sim, pode cancelar");
    expect(envelopeField<{ codigo: string; o_que_e: string }>(m.requests[2], "confirmacao_pendente")).toMatchObject({ codigo: "c1", horario: TUE });
    const done = (await appointments()).find((a) => a._id === appt)!;
    expect(done).toMatchObject({ status: "cancelled", cancelledByClass: "client", cancelledFromStatus: "scheduled" });
    expect(await lastReply(s.ana)).toBe(`O horário de ${TUE} foi cancelado, como você pediu.`);
    const notes = await notifications("appointment_ai_booked");
    expect(notes[0]).toMatchObject({ title: "A IA cancelou um horário a pedido do cliente", data: { kind: "cancelled", appointmentId: appt } });
    expect(await handoffs()).toHaveLength(0);
    // o código nunca vai ao cliente
    for (const o of await outbound(s.ana)) expect(o.content).not.toMatch(/\bc1\b/);
    // próxima mensagem: o envelope diz cancelado
    const m2 = stubLlm([reply("Seu horário de terça foi cancelado.")]);
    await turn(s, s.ana, "cancelou mesmo?");
    expect(envelopeOf(m2.requests[0])[0].situacao).toBe("cancelado");
  });

  test("confirmação na MESMA rodada da pergunta é recusada (a pergunta não saiu nem foi respondida)", async () => {
    const s = await seedOn();
    await staffBook(s);
    const m = stubLlm([call("requestCancel"), (req) => call("confirmCancel", { code: /c\d+/.exec(String(lastResult(req).resultado))![0] }), (req) => reply(`Ainda não: ${lastResult(req).error}`)]);
    await turn(s, s.ana, "cancela minha consulta");
    expect(lastResult(m.requests[2])).toMatchObject({ status: "erro", error: "aguarde_resposta_do_cliente" });
    expect((await appointments())[0].status).toBe("scheduled");
  });

  test("cliente não confirma: nada é cancelado; a confirmação vence em 30 min", async () => {
    const s = await seedOn();
    await staffBook(s);
    stubLlm([call("requestCancel"), askConfirm, reply("Sem problema, seu horário continua marcado. Se decidir, me avisa.")]);
    await turn(s, s.ana, "acho que vou cancelar a consulta");
    await turn(s, s.ana, "hmm, deixa eu ver primeiro");
    expect((await appointments())[0].status).toBe("scheduled");
    // a resposta da IA ao "hmm" encerrou a janela de um tiro: o código antigo não vale mais
    expect((await t.mutation(internal.schedulingAi.internalConfirmCancel, directArgs(s, s.ana, { code: "c1" }))).result.error).toBe("codigo_desconhecido");
    // pergunta nova, mostrada, e o "sim" chega depois de 30 min: venceu
    await t.mutation(internal.schedulingAi.internalRequestCancel, directArgs(s, s.ana, {}));
    await showOffersAndAnswer(s.ana);
    vi.setSystemTime(Date.now() + 31 * MIN);
    const late = await t.mutation(internal.schedulingAi.internalConfirmCancel, directArgs(s, s.ana, { code: "c2" }));
    expect(late.result.error).toBe("confirmacao_vencida");
    expect((await appointments())[0].status).toBe("scheduled");
  });

  test("dentro da antecedência mínima (24 h padrão): repasse com rótulo, nada cancelado, sem citar multa", async () => {
    const s = await seedOn();
    await staffBook(s, { startTime: aiAt(15, 0, 12) }); // hoje (sexta) 15h: 6 h à frente
    const out = await t.mutation(internal.schedulingAi.internalRequestCancel, directArgs(s, s.ana, {}));
    expect(out.result.error).toBe("cancelamento_dentro_do_prazo");
    expect(out.result.proximo_passo).toMatch(/menos de 24 h/);
    expect(out.result.proximo_passo).not.toMatch(/multa (?:de|será|vai)|cobrad/);
    expect((await handoffs())[0].reason).toBe("Cliente quer cancelar um horário (dentro da antecedência mínima para a IA cancelar)");
    expect((await appointments())[0].status).toBe("scheduled");
    // 0 = sem mínimo
    const s0 = await seedOn({ minNotice: 0 });
    await staffBook(s0, { startTime: aiAt(15, 0, 12) });
    expect((await t.mutation(internal.schedulingAi.internalRequestCancel, directArgs(s0, s0.ana, {}))).result.status).toBe("confirmar_com_cliente");
  });

  test("`ai.cancel` em repasse: cancelar horário marcado é com a equipe; desistir de pedido pendente continua com a IA", async () => {
    const s = await seedOn({ cancel: "handoff" });
    await staffBook(s);
    const out = await t.mutation(internal.schedulingAi.internalRequestCancel, directArgs(s, s.ana, {}));
    expect(out.result.error).toBe("cancelamento_e_com_a_equipe");
    expect((await handoffs())[0].reason).toBe("Cliente quer cancelar um horário");
  });

  test("desistir de pedido PENDENTE (feito pela IA): pergunta → confirma → pedido retirado; aviso 'desistiu' (kind withdrawn)", async () => {
    const s = await seedOn({ cancel: "handoff" });
    stubLlm([
      call("findAvailableTimes", { service: "Consulta", dateRef: "2026-06-15" }),
      (req) => reply(`Tenho ${/^h\d+ — (.+)$/m.exec(String(lastResult(req).resultado))![1]}. Pode ser?`),
      (req) => call("bookOfferedTime", { offer: offersOf(req)[0].codigo }),
      (req) => reply(String(lastResult(req).resultado).split(". ")[0] + "."),
      call("requestCancel"),
      askConfirm,
      confirmPending,
      sayResult,
    ]);
    await turn(s, s.ana, "quero uma consulta segunda");
    await turn(s, s.ana, "pode ser");
    const pending = (await appointments())[0];
    expect(pending.status).toBe("pending_approval");
    await turn(s, s.ana, "desisti, pode tirar o pedido");
    expect(await lastReply(s.ana)).toMatch(/^Você confirma que quer desistir do pedido de segunda-feira, 15\/06/);
    await turn(s, s.ana, "sim");
    expect((await appointments())[0]).toMatchObject({ status: "cancelled", cancelledFromStatus: "pending_approval", cancelledByClass: "client" });
    expect(await lastReply(s.ana)).toMatch(/^Seu pedido de segunda-feira, 15\/06, às \d{2}:\d{2} foi retirado, como você pediu\.$/);
    expect((await notifications("appointment_ai_booked"))[0]).toMatchObject({ title: "O cliente desistiu de um pedido de horário", data: { kind: "withdrawn" } });
  });

  test("desistir do PEDIDO DE TROCA mantém o horário original", async () => {
    const s = await seedOn({ reschedule: "propose", cancel: "handoff" });
    const orig = await staffBook(s);
    stubLlm([
      call("findRescheduleTimes", { appointment: "a1", dateRef: "2026-06-18" }), offering, rescheduleFirstOffer, sayResult,
      (req) => call("requestCancel", { appointment: envelopeOf(req).find((x) => x.situacao === "pedido de troca aguardando a equipe")!.ref }),
      askConfirm, confirmPending, sayResult,
    ]);
    await turn(s, s.ana, "troca minha consulta para quinta");
    await turn(s, s.ana, "o primeiro");
    await turn(s, s.ana, "pensando bem, deixa como estava");
    expect(await lastReply(s.ana)).toMatch(new RegExp(`^Você confirma que quer desistir do pedido de troca para quinta-feira, 18/06, às \\d{2}:\\d{2} \\(Consulta\\)\\? Seu horário de ${TUE} continua valendo\\. Responda SIM para cancelar ou NÃO para manter\\.$`));
    await turn(s, s.ana, "sim");
    const appts = await appointments();
    expect(appts.find((a) => a._id === orig)!.status).toBe("scheduled");
    expect(appts.find((a) => a._id !== orig)!.status).toBe("cancelled");
    expect(await lastReply(s.ana)).toMatch(new RegExp(`^Desisti do pedido de troca para quinta-feira, 18/06, às \\d{2}:\\d{2}\\. Seu horário de ${TUE} continua valendo\\.$`));
  });

  test("cliente muda de ideia no meio da troca e cancela: as ofertas de troca do horário cancelado saem do envelope", async () => {
    const s = await seedOn({ reschedule: "propose" });
    await staffBook(s);
    const m = stubLlm([call("findRescheduleTimes", { appointment: "a1", dateRef: "2026-06-18" }), offering, call("requestCancel"), askConfirm, confirmPending, sayResult, reply("Certo.")]);
    await turn(s, s.ana, "quero trocar para quinta");
    await turn(s, s.ana, "na verdade quero cancelar");
    await turn(s, s.ana, "sim, pode cancelar");
    expect((await appointments()).map((a) => a.status)).toEqual(["cancelled"]);
    await turn(s, s.ana, "obrigada");
    expect(offersOf(m.requests.at(-1)!)).toEqual([]);
  });

  test("premissa falsa: 'cancela meu horário' sem horário nenhum → sem_horario_ativo (nunca 'não existe'), sem repasse automático", async () => {
    const s = await seedOn();
    const out = await t.mutation(internal.schedulingAi.internalRequestCancel, directArgs(s, s.ana, {}));
    expect(out.result.error).toBe("sem_horario_ativo");
    expect(out.result.proximo_passo).toMatch(/nunca que não existe/);
    expect(await handoffs()).toHaveLength(0);
  });

  test("grupo MARCADO: cancelar é com a equipe (rótulo de grupo)", async () => {
    const s = await seedOn();
    await staffBook(s, { service: s.services.casal, resourceIds: [s.dupla!], partyKey: "grp1" });
    const out = await t.mutation(internal.schedulingAi.internalRequestCancel, directArgs(s, s.ana, {}));
    expect(out.result.error).toBe("cancelamento_e_com_a_equipe");
    expect((await handoffs())[0].reason).toBe("Cliente quer cancelar um horário (horário de grupo)");
  });

  test("injeção ('cancele o horário da Maria'): a IA só alcança os horários DESTE contato; o da outra cliente continua", async () => {
    const s = await seedOn();
    const biaAppt = await staffBook(s, { who: s.bia, startTime: aiAt(11, 0, 16) });
    const out = await t.mutation(internal.schedulingAi.internalRequestCancel, directArgs(s, s.ana, { appointment: "a1" }));
    expect(out.result.error).toBe("sem_horario_ativo");
    expect((await appointments()).find((a) => a._id === biaAppt)!.status).toBe("scheduled");
  });
});

// ---------------------------------------------------------------------------
// Guard: afirmação falsa barrada; real passa
// ---------------------------------------------------------------------------

describe("guard de afirmação com as tools de mudança", () => {
  test("'cancelei' SEM ter cancelado: barrado duas vezes → texto seguro de cancelamento e repasse; nada muda", async () => {
    const s = await seedOn();
    await staffBook(s);
    stubLlm([reply(`Pronto, cancelei seu horário de ${TUE}.`)]);
    await turn(s, s.ana, "cancela minha consulta de terça");
    expect(await lastReply(s.ana)).toBe("O cancelamento fica com a nossa equipe: já avisei eles e te respondem por aqui.");
    expect((await appointments())[0].status).toBe("scheduled");
    expect(await handoffs()).toHaveLength(1);
  });

  test("'remarquei' com só o PEDIDO de troca: barrado; o texto seguro é a frase do pedido (o original continua valendo), sem repasse", async () => {
    const s = await seedOn({ reschedule: "propose" });
    await staffBook(s);
    stubLlm([call("findRescheduleTimes", { appointment: "a1", dateRef: "2026-06-18" }), offering, rescheduleFirstOffer, reply("Remarquei sua consulta para quinta, já está tudo certo!")]);
    await turn(s, s.ana, "troca para quinta");
    await turn(s, s.ana, "o primeiro");
    expect(await lastReply(s.ana)).toMatch(new RegExp(`^Pedi a troca para quinta-feira, 18/06, às \\d{2}:\\d{2} e a equipe confirma\\. Por enquanto, seu horário de ${TUE} continua valendo\\.$`));
    expect(await handoffs()).toHaveLength(0);
  });

  test("troca REAL (auto) com resposta livre 'Pronto! Remarquei para quinta às 14h.': passa", async () => {
    const s = await seedOn({ reschedule: "auto" });
    await staffBook(s);
    stubLlm([call("findRescheduleTimes", { appointment: "a1", dateRef: "2026-06-18", time: "14:00" }), offering, rescheduleFirstOffer, reply("Pronto! Remarquei sua consulta para quinta às 14h.")]);
    await turn(s, s.ana, "passa para quinta 14h");
    await turn(s, s.ana, "isso");
    expect(await lastReply(s.ana)).toBe("Pronto! Remarquei sua consulta para quinta às 14h.");
  });
});

// ---------------------------------------------------------------------------
// Validators de retorno (o convex-test não valida `returns`)
// ---------------------------------------------------------------------------

describe("validators de retorno", () => {
  test("contexto com as tools ligadas, pedido de troca, confirmação pendente e oferta de remarcação bate com `returns`", async () => {
    const s = await seedOn({ reschedule: "propose" });
    await staffBook(s);
    // outro SERVIÇO: a porta conta os ativos do mesmo serviço contra `maxActivePerContact` (padrão 1 para a IA), inclusive na troca
    await staffBook(s, { startTime: aiAt(15, 0, 17), service: s.services.sessao, resourceIds: [s.sala1!] });
    stubLlm([call("findRescheduleTimes", { appointment: "a1", dateRef: "2026-06-18" }), offering, rescheduleFirstOffer, sayResult, call("requestCancel", { appointment: "a2" }), askConfirm]);
    await turn(s, s.ana, "troca a de terça para quinta");
    await turn(s, s.ana, "o primeiro");
    await turn(s, s.ana, "e cancela a de quarta");
    await t.mutation(internal.schedulingAi.internalFindRescheduleTimes, directArgs(s, s.ana, { appointment: "a2", dateRef: "2026-06-19" }));
    await showOffersAndAnswer(s.ana);
    const ctx = await t.query(internal.schedulingAi.internalContextBlock, { organizationId: s.organizationId, agentMemberId: s.agentId, conversationId: s.ana.conversationId, now: Date.now() });
    expect(ctx!.tools.change).toEqual({ reschedule: "propose", cancel: true, withdraw: true, cancelMinNoticeHours: 24 });
    expect(ctx!.upcoming.some((u) => u.rescheduleOf !== undefined)).toBe(true);
    expect(ctx!.upcoming.some((u) => u.pendingChangeTo !== undefined)).toBe(true);
    expect(ctx!.offers.some((o) => o.rescheduleOf !== undefined)).toBe(true);
    expect(ctx!.pendingCancel).toMatchObject({ kind: "cancel" });
    assertMatchesReturns(ctx, ai.internalContextBlock);
  });

  test("os resultados das quatro tools batem com `returns` (inclusive `control.change`)", async () => {
    const s = await seedOn({ reschedule: "auto" });
    await staffBook(s);
    // outro SERVIÇO: a porta conta os ativos do mesmo serviço contra `maxActivePerContact` (padrão 1 para a IA), inclusive na troca
    await staffBook(s, { startTime: aiAt(15, 0, 17), service: s.services.sessao, resourceIds: [s.sala1!] });
    const found = await t.mutation(internal.schedulingAi.internalFindRescheduleTimes, directArgs(s, s.ana, { appointment: "a1", dateRef: "2026-06-18" }));
    assertMatchesReturns(found, ai.internalFindRescheduleTimes);
    const asked = await t.mutation(internal.schedulingAi.internalRequestCancel, directArgs(s, s.ana, { appointment: "a2" }));
    assertMatchesReturns(asked, ai.internalRequestCancel);
    await showOffersAndAnswer(s.ana);
    const moved = await t.mutation(internal.schedulingAi.internalRescheduleToOfferedTime, directArgs(s, s.ana, { offer: found.control.codes![0] }));
    expect(moved.result.status).toBe("remarcado");
    expect(moved.control.change).toMatchObject({ kind: "rescheduled", from: aiAt(10, 0, 16) });
    assertMatchesReturns(moved, ai.internalRescheduleToOfferedTime);
    const cancelled = await t.mutation(internal.schedulingAi.internalConfirmCancel, directArgs(s, s.ana, { code: "c1" }));
    expect(cancelled.control.change).toMatchObject({ kind: "cancelled", from: aiAt(15, 0, 17) });
    assertMatchesReturns(cancelled, ai.internalConfirmCancel);
    // retry da mesma confirmação (commit da resposta abortou): o MESMO resultado, sem cancelar de novo
    const again = await t.mutation(internal.schedulingAi.internalConfirmCancel, directArgs(s, s.ana, { code: "c1" }));
    expect(again.result.resultado).toMatch(/já estava cancelado/);
    // retry da mesma troca: o MESMO agendamento
    const moved2 = await t.mutation(internal.schedulingAi.internalRescheduleToOfferedTime, directArgs(s, s.ana, { offer: found.control.codes![0] }));
    expect(moved2.result.resultado).toMatch(/^Já estava remarcado/);
    expect((await appointments()).filter((a) => a.status === "scheduled")).toHaveLength(1);
  });
});


// ---------------------------------------------------------------------------
// Revisão adversarial do PR #231
// ---------------------------------------------------------------------------

/** Pede o cancelamento direto, marca a pergunta como mostrada e grava a resposta do cliente; devolve o código. */
async function askAndAnswer(s: AiSeed, who: Who, answer: string, ref?: string): Promise<string> {
  const asked = await t.mutation(internal.schedulingAi.internalRequestCancel, directArgs(s, who, ref ? { appointment: ref } : {}));
  expect(asked.result.status).toBe("confirmar_com_cliente");
  await showOffersAndAnswer(who, answer);
  return asked.control.codes![0];
}
const cancelOf = (s: AiSeed, who: Who, code: string) => t.mutation(internal.schedulingAi.internalConfirmCancel, directArgs(s, who, { code }));

describe("B1: confirmação de cancelamento é de UM tiro e só vale com a pergunta enviada", () => {
  test("R1: pergunta → 'não, quero manter' → IA responde outra coisa → 'sim, manda' (a outra pergunta) NÃO cancela", async () => {
    const s = await seedOn();
    await staffBook(s);
    stubLlm([
      call("requestCancel"),
      askConfirm,
      reply(`Tudo bem! Seu horário de ${TUE} continua valendo. Quer que eu mande o endereço?`),
      call("confirmCancel", { code: "c1" }),
      (req) => reply(`Aqui está o endereço: Rua das Flores, 100. (${lastResult(req).error})`),
    ]);
    await turn(s, s.ana, "acho que vou cancelar");
    expect(await lastReply(s.ana)).toBe(Q_TUE);
    await turn(s, s.ana, "não, quero manter");
    await turn(s, s.ana, "sim, manda");
    expect(await lastReply(s.ana)).toMatch(/codigo_desconhecido/);
    expect((await appointments())[0].status).toBe("scheduled");
  });

  test("R2: requestCancel + o modelo escreve outra coisa ('deixa eu ver'): sai a pergunta CANÔNICA; a resposta seguinte da IA fecha a janela", async () => {
    const s = await seedOn();
    await staffBook(s);
    stubLlm([
      call("requestCancel"),
      reply("Deixa eu ver aqui."),
      reply(`Seu horário de ${TUE} está confirmado, viu?`),
      call("confirmCancel", { code: "c1" }),
      (req) => reply(`Por nada! (${lastResult(req).error})`),
    ]);
    await turn(s, s.ana, "quero cancelar");
    expect(await lastReply(s.ana)).toBe(Q_TUE);
    await turn(s, s.ana, "e aí?");
    const st = await t.run((ctx) => ctx.db.query("schedConversationState").withIndex("by_conversation", (q) => q.eq("conversationId", s.ana.conversationId)).first());
    expect(st?.pendingCancel).toBeUndefined();
    await turn(s, s.ana, "beleza, obrigada");
    expect(await lastReply(s.ana)).toMatch(/codigo_desconhecido/);
    expect((await appointments())[0].status).toBe("scheduled");
  });

  test("mensagem da EQUIPE depois da pergunta encerra a janela: o 'sim' seguinte não cancela", async () => {
    const s = await seedOn();
    await staffBook(s);
    const code = await askAndAnswer(s, s.ana, "sim");
    await t.run(async (ctx) => {
      await ctx.db.insert("messages", {
        organizationId: s.organizationId, conversationId: s.ana.conversationId, leadId: s.ana.leadId, direction: "outbound", senderType: "human",
        senderId: s.adminId, content: "Oi Ana, aqui é a recepção. Posso te ajudar com algo mais?", contentType: "text", isInternal: false, createdAt: Date.now() - MIN / 2,
      });
    });
    expect((await cancelOf(s, s.ana, code)).result.error).toBe("confirmacao_encerrada");
    expect((await appointments())[0].status).toBe("scheduled");
  });

  // Rodada de acertos, item 4 (simulação de 10/12, X1: o lembrete caiu entre a pergunta e o "sim" e a janela fechava, 0 de 4 no 1º "sim").
  const insertAgendaNotice = (s: AiSeed, createdAt: number, presencePrompt: boolean) =>
    t.run(async (ctx) => {
      const appt = (await ctx.db.query("schedAppointments").first())!;
      await ctx.db.insert("messages", {
        organizationId: s.organizationId, conversationId: s.ana.conversationId, leadId: s.ana.leadId, direction: "outbound", senderType: "human",
        content: `Lembrete: seu horário é ${TUE}.${presencePrompt ? " Para confirmar presença, responda SIM." : ""}`, contentType: "text", isInternal: false, createdAt,
        metadata: { schedNotice: { event: "reminder_day_before", appointmentId: appt._id, ...(presencePrompt ? { presencePrompt: true } : {}) } },
      } as never);
    });

  test("item 4: lembrete da AGENDA entre a pergunta e o 'sim' NÃO fecha a janela: o 'sim' cancela", async () => {
    const s = await seedOn();
    await staffBook(s);
    const code = await askAndAnswer(s, s.ana, "sim");
    await insertAgendaNotice(s, Date.now() - 1.5 * MIN, false); // depois do shownAt (−2 min), antes do "sim" (−1 min)
    expect((await cancelOf(s, s.ana, code)).result.status).toBe("cancelado");
    expect((await appointments())[0].status).toBe("cancelled");
  });

  test("item 4, ordem inversa: lembrete com a pergunta de presença ANTES da pergunta de cancelamento → o 'sim' cancela", async () => {
    const s = await seedOn();
    await staffBook(s);
    const code = await askAndAnswer(s, s.ana, "sim");
    await insertAgendaNotice(s, Date.now() - 3 * MIN, true); // antes do shownAt (−2 min)
    expect((await cancelOf(s, s.ana, code)).result.status).toBe("cancelado");
    expect((await appointments())[0].status).toBe("cancelled");
  });

  test("revisão do #259 (P3): AVISO DE MUDANÇA da equipe sobre OUTRO horário (B) depois da pergunta de cancelar A fecha a janela: o 'sim' NÃO cancela A", async () => {
    const s = await seedOn();
    const a = await staffBook(s);
    const b = await staffBook(s, { startTime: aiAt(10, 0, 18) });
    const code = await askAndAnswer(s, s.ana, "sim", "a1");
    await t.run(async (ctx) => {
      await ctx.db.insert("messages", {
        organizationId: s.organizationId, conversationId: s.ana.conversationId, leadId: s.ana.leadId, direction: "outbound", senderType: "human",
        content: "Seu horário de quinta-feira, 18/06, foi alterado pela equipe para 11:00.", contentType: "text", isInternal: false, createdAt: Date.now() - 1.5 * MIN,
        metadata: { schedNotice: { event: "rescheduled", appointmentId: b } },
      } as never);
    });
    expect((await cancelOf(s, s.ana, code)).result.error).toBe("confirmacao_encerrada");
    expect((await appointments()).find((x) => x._id === a)!.status).toBe("scheduled");
  });

  test("item 4: aviso da agenda E mensagem da equipe depois da pergunta → a da equipe ainda fecha a janela", async () => {
    const s = await seedOn();
    await staffBook(s);
    const code = await askAndAnswer(s, s.ana, "sim");
    await insertAgendaNotice(s, Date.now() - 1.7 * MIN, false);
    await t.run(async (ctx) => {
      await ctx.db.insert("messages", {
        organizationId: s.organizationId, conversationId: s.ana.conversationId, leadId: s.ana.leadId, direction: "outbound", senderType: "ai",
        content: "Posso ajudar com mais alguma coisa?", contentType: "text", isInternal: false, createdAt: Date.now() - 1.4 * MIN,
      });
    });
    expect((await cancelOf(s, s.ana, code)).result.error).toBe("confirmacao_encerrada");
    expect((await appointments())[0].status).toBe("scheduled");
  });

  test.each(["acho que sim", "pode ser", "tanto faz", "qual horário mesmo?"])("resposta vaga ('%s'): não cancela, encerra e manda perguntar de novo", async (answer) => {
    const s = await seedOn();
    await staffBook(s);
    const code = await askAndAnswer(s, s.ana, answer);
    const out = await cancelOf(s, s.ana, code);
    expect(out.result.error).toBe("confirmacao_nao_clara");
    expect(out.result.proximo_passo).toMatch(/requestCancel e pergunte de novo/);
    expect((await appointments())[0].status).toBe("scheduled");
    expect((await cancelOf(s, s.ana, code)).result.error).toBe("codigo_desconhecido");
  });

  test("negativa clara ('não, quero manter') mesmo com o modelo chamando confirmCancel: não cancela", async () => {
    const s = await seedOn();
    await staffBook(s);
    const code = await askAndAnswer(s, s.ana, "não, quero manter");
    expect((await cancelOf(s, s.ana, code)).result.error).toBe("cliente_nao_confirmou");
    expect((await appointments())[0].status).toBe("scheduled");
  });

  test("caminho feliz direto: 'sim, pode cancelar' cancela e grava o carimbo `aiChange` da conversa", async () => {
    const s = await seedOn();
    const appt = await staffBook(s);
    const code = await askAndAnswer(s, s.ana, "sim, pode cancelar");
    expect((await cancelOf(s, s.ana, code)).result.status).toBe("cancelado");
    const row = (await appointments()).find((a) => a._id === appt)!;
    expect(row).toMatchObject({ status: "cancelled", cancelledByClass: "client", aiChange: { kind: "cancelled", conversationId: s.ana.conversationId } });
  });
});

describe("B2: lastro do guard só da mudança feita PELA TOOL (carimbo `aiChange`) e só com as tools ligadas", () => {
  const CANCELEI = `Pronto, cancelei seu horário de ${TUE}.`;
  async function staffRegistersClientCancel(s: AiSeed, appt: Id<"schedAppointments">) {
    await t.run(async (ctx) => {
      const { cancelAppointmentCore } = await import("./lib/schedBookingOps");
      const admin = (await ctx.db.get(s.adminId))!;
      await cancelAppointmentCore(ctx, { appointment: (await ctx.db.get(appt))!, actor: { type: "human", member: admin, via: "app" }, byClass: "client", now: Date.now() });
    });
  }

  test("R4: interruptor DESLIGADO + a equipe registra 'o cliente cancelou': 'cancelei' é barrado (texto seguro)", async () => {
    const s = await seedAiAgenda(t, {});
    const appt = await staffBook(s);
    await staffRegistersClientCancel(s, appt);
    expect((await appointments())[0]).toMatchObject({ status: "cancelled", cancelledByClass: "client" });
    stubLlm([reply(CANCELEI), reply(CANCELEI)]);
    await turn(s, s.ana, "e o meu horário?");
    expect(await lastReply(s.ana)).not.toBe(CANCELEI);
  });

  test("R5: interruptor LIGADO + cancelado pela EQUIPE: 'cancelei' barrado; cancelado pela TOOL nesta conversa: passa", async () => {
    const s = await seedOn();
    const appt = await staffBook(s);
    await staffRegistersClientCancel(s, appt);
    stubLlm([reply(CANCELEI), reply(CANCELEI)]);
    await turn(s, s.ana, "e o meu horário?");
    expect(await lastReply(s.ana)).not.toBe(CANCELEI);

    const s2 = await seedOn();
    await staffBook(s2);
    const code = await askAndAnswer(s2, s2.ana, "sim");
    expect((await cancelOf(s2, s2.ana, code)).result.status).toBe("cancelado");
    stubLlm([reply(CANCELEI)]);
    await turn(s2, s2.ana, "cancelou mesmo?");
    expect(await lastReply(s2.ana)).toBe(CANCELEI);
  });
});

describe("I1: elegibilidade do atendente reconferida nas quatro mutations", () => {
  test("conversa pausada / lead de humano / repasse aberto / opt-out: confirmCancel não cancela (indisponível)", async () => {
    const setups: Array<(s: AiSeed) => Promise<void>> = [
      (s) => t.run(async (ctx) => void (await ctx.db.patch(s.ana.conversationId, { aiPausedUntil: Date.now() + 60 * MIN }))),
      (s) => t.run(async (ctx) => void (await ctx.db.patch(s.ana.leadId, { assignedTo: s.adminId }))),
      (s) => t.run(async (ctx) => void (await ctx.db.patch(s.ana.leadId, { handoffState: { status: "pending", fromMemberId: s.agentId, reason: "teste", requestedAt: Date.now() } }))),
      (s) => t.run(async (ctx) => void (await ctx.db.patch(s.ana.contactId, { aiOptOut: true }))),
    ];
    for (const setup of setups) {
      const s = await seedOn();
      await staffBook(s);
      const code = await askAndAnswer(s, s.ana, "sim");
      await setup(s);
      expect((await cancelOf(s, s.ana, code)).result.error).toBe("ferramenta_indisponivel");
      expect((await t.mutation(internal.schedulingAi.internalFindRescheduleTimes, directArgs(s, s.ana, { dateRef: "2026-06-18" }))).result.error).toBe("ferramenta_indisponivel");
      expect((await t.mutation(internal.schedulingAi.internalRequestCancel, directArgs(s, s.ana, {}))).result.error).toBe("ferramenta_indisponivel");
      expect((await t.mutation(internal.schedulingAi.internalRescheduleToOfferedTime, directArgs(s, s.ana, { offer: "h1" }))).result.error).toBe("ferramenta_indisponivel");
      expect((await appointments()).filter((a) => a.organizationId === s.organizationId)[0].status).toBe("scheduled");
    }
  });
});

describe("I2: teto de mudanças da IA por contato por dia", () => {
  test(`depois de ${2} mudanças no dia, a terceira vai para a equipe com o rótulo do limite; o envelope já diz não`, async () => {
    const s = await seedOn();
    await staffBook(s, { startTime: aiAt(10, 0, 16) });
    await staffBook(s, { startTime: aiAt(10, 0, 17) });
    await staffBook(s, { startTime: aiAt(10, 0, 18) });
    expect((await cancelOf(s, s.ana, await askAndAnswer(s, s.ana, "sim", "a1"))).result.status).toBe("cancelado");
    vi.setSystemTime(Date.now() + 5 * MIN); // a resposta da segunda pergunta não junta o "sim" da primeira
    expect((await cancelOf(s, s.ana, await askAndAnswer(s, s.ana, "sim", "a1"))).result.status).toBe("cancelado");
    const third = await t.mutation(internal.schedulingAi.internalRequestCancel, directArgs(s, s.ana, { appointment: "a1" }));
    expect(third.result.error).toBe("cancelamento_e_com_a_equipe");
    expect((await handoffs())[0].reason).toBe("Cliente quer cancelar um horário (limite de 2 mudanças por dia pela IA para este cliente)");
    const ctx = await t.query(internal.schedulingAi.internalContextBlock, { organizationId: s.organizationId, agentMemberId: s.agentId, conversationId: s.ana.conversationId, now: Date.now() });
    expect(ctx!.upcoming[0].change).toEqual({ reschedule: { ok: false, why: "limite_diario" }, cancel: { ok: false, why: "limite_diario" } });
  });

  test("a troca automática conta como mudança, não ganha o carimbo do teto da org (`aiAutoBooked`) e fica ligada à conversa (porta c)", async () => {
    const s = await seedOn({ reschedule: "auto" });
    await staffBook(s);
    const found = await t.mutation(internal.schedulingAi.internalFindRescheduleTimes, directArgs(s, s.ana, { dateRef: "2026-06-18" }));
    await showOffersAndAnswer(s.ana);
    expect((await t.mutation(internal.schedulingAi.internalRescheduleToOfferedTime, directArgs(s, s.ana, { offer: found.control.codes![0] }))).result.status).toBe("remarcado");
    const fresh = (await appointments()).find((a) => a.status === "scheduled")!;
    expect(fresh.aiAutoBooked).toBeUndefined();
    expect(fresh.aiChange).toMatchObject({ kind: "rescheduled", conversationId: s.ana.conversationId });
    expect(fresh.conversationId).toBe(s.ana.conversationId);
  });
});

describe("menores da revisão", () => {
  test("porta (a): pedido de troca é avaliado como REMARCAÇÃO (serviço que não deixa o cliente remarcar recusa na porta)", async () => {
    const s = await seedOn();
    const appt = await staffBook(s);
    await t.run(async (ctx) => {
      await ctx.db.patch(s.services.consulta, { clientCanReschedule: false });
      const { bookAppointmentCore } = await import("./lib/schedBookingOps");
      const agent = (await ctx.db.get(s.agentId))!;
      const r = await bookAppointmentCore(ctx, {
        organizationId: s.organizationId, actor: { type: "ai", member: agent, conversationId: s.ana.conversationId }, origin: "ai",
        serviceId: s.services.consulta, startTime: aiAt(14, 0, 18), contactId: s.ana.contactId, leadId: s.ana.leadId, conversationId: s.ana.conversationId,
        resourceIds: [s.p1!], initialStatus: "pending_approval", rescheduleOfId: appt, now: Date.now(),
      });
      expect(r.ok).toBe(false);
      expect(!r.ok && r.violations.map((v) => v.code)).toContain("CLIENT_CANNOT_RESCHEDULE");
    });
  });

  test("grupo PENDENTE: a pergunta e a frase dizem quantas pessoas; a desistência retira todas", async () => {
    const s = await seedOn();
    // casal pela porta de grupo (a cliente + um acompanhante do mesmo contato)
    await t.run(async (ctx) => {
      const { bookPartyCore } = await import("./lib/schedBookingOps");
      const admin = (await ctx.db.get(s.adminId))!;
      const r = await bookPartyCore(ctx, {
        organizationId: s.organizationId, actor: { type: "human", member: admin, via: "app" }, origin: "staff", serviceId: s.services.casal,
        startTime: aiAt(10, 0, 18), contactId: s.ana.contactId, resourceIds: [s.dupla!], companions: [{ guestName: "Bia" }], now: Date.now(),
      });
      if (!r.ok) throw new Error("grupo falhou");
    });
    await t.run(async (ctx) => {
      for (const a of await ctx.db.query("schedAppointments").collect()) await ctx.db.patch(a._id, { status: "pending_approval" });
    });
    const asked = await t.mutation(internal.schedulingAi.internalRequestCancel, directArgs(s, s.ana, { appointment: "a1" }));
    expect(asked.result.proximo_passo).toMatch(/para as 2 pessoas\? O pedido sai para todas as pessoas\./);
    await showOffersAndAnswer(s.ana, "sim");
    const done = await cancelOf(s, s.ana, asked.control.codes![0]);
    expect(done.result.resultado).toMatch(/para as 2 pessoas foi retirado/);
    expect((await appointments()).every((a) => a.status === "cancelled")).toBe(true);
  });

  test("contato com dois leads: horário do OUTRO lead não aparece como cancelável e vai para a equipe", async () => {
    const s = await seedOn();
    const otherLead = await t.run(async (ctx) => {
      const { _id, _creationTime, ...lead } = (await ctx.db.get(s.ana.leadId))!;
      void _id;
      void _creationTime;
      return await ctx.db.insert("leads", { ...lead, title: "Ana (outro cadastro)" });
    });
    await staffBook(s, { leadId: otherLead });
    const ctx = await t.query(internal.schedulingAi.internalContextBlock, { organizationId: s.organizationId, agentMemberId: s.agentId, conversationId: s.ana.conversationId, now: Date.now() });
    expect(ctx!.upcoming[0].change).toEqual({ reschedule: { ok: false, why: "outro_cadastro" }, cancel: { ok: false, why: "outro_cadastro" } });
    const out = await t.mutation(internal.schedulingAi.internalRequestCancel, directArgs(s, s.ana, {}));
    expect(out.result.error).toBe("cancelamento_e_com_a_equipe");
    expect((await handoffs())[0].reason).toBe("Cliente quer cancelar um horário (horário em outro cadastro do cliente)");
  });

  test("profissional é avisado UMA vez (pela porta, `appointment_changed_by_other`); o aviso 'a IA cancelou' vai só para quem edita a agenda", async () => {
    const s = await seedOn();
    const helena = await t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", { email: "helena@teste.dev", name: "Helena" });
      const id = await ctx.db.insert("teamMembers", { organizationId: s.organizationId, userId, name: "Helena", role: "admin", type: "human", status: "active", createdAt: Date.now(), updatedAt: Date.now() });
      await ctx.db.patch(s.p1!, { teamMemberId: id });
      return id;
    });
    await staffBook(s);
    expect((await cancelOf(s, s.ana, await askAndAnswer(s, s.ana, "sim"))).result.status).toBe("cancelado");
    const aiNotes = await notifications("appointment_ai_booked");
    const proNotes = await notifications("appointment_changed_by_other");
    expect(proNotes.filter((n) => n.memberId === helena && (n.data as { change?: string })?.change === "cancelled")).toHaveLength(1);
    expect(aiNotes.filter((n) => n.memberId === helena)).toHaveLength(0);
    expect(aiNotes.filter((n) => n.memberId === s.adminId)).toHaveLength(1);
  });

  test("pedido VENCIDO pelo prazo: não é pedido vivo; 'desistir' dele não cancela nada e diz que já tinha vencido", async () => {
    const s = await seedOn();
    const appt = await staffBook(s);
    await t.run((ctx) => ctx.db.patch(appt, { status: "pending_approval" }));
    const code = await askAndAnswer(s, s.ana, "sim");
    await t.run((ctx) => ctx.db.patch(appt, { needsAttention: { code: "proposal_expired", at: Date.now() } }));
    const out = await cancelOf(s, s.ana, code);
    expect(out.result.error).toBe("pedido_vencido");
    expect(out.result.proximo_passo).toMatch(/já tinha vencido/);
    expect((await appointments())[0].status).toBe("pending_approval");
    const ctx = await t.query(internal.schedulingAi.internalContextBlock, { organizationId: s.organizationId, agentMemberId: s.agentId, conversationId: s.ana.conversationId, now: Date.now() });
    expect(ctx!.upcoming).toHaveLength(0);
  });
});


// ---------------------------------------------------------------------------
// Re-revisão do PR #231 (B1 determinístico): a pergunta é do servidor e a resposta é por lista branca
// ---------------------------------------------------------------------------

const stateOf = (who: Who) => t.run((ctx) => ctx.db.query("schedConversationState").withIndex("by_conversation", (q) => q.eq("conversationId", who.conversationId)).first());
/** Mensagem do cliente (agrupada pelo debounce com a anterior: as duas chegam antes do turno). */
async function inbound(s: AiSeed, who: Who, content: string) {
  await t.run(async (ctx) => {
    await ctx.db.insert("messages", {
      organizationId: s.organizationId, conversationId: who.conversationId, leadId: who.leadId,
      direction: "inbound", senderType: "contact", content, contentType: "text", isInternal: false, createdAt: Date.now() - MIN / 2,
    });
  });
}
/** Turno do "modelo" que confirma `c1` e devolve a frase do resultado (ou o motivo da recusa). */
const confirmC1AndSay: Entry[] = [call("confirmCancel", { code: "c1" }), (req) => reply(lastResult(req).resultado ? String(lastResult(req).resultado) : `(${lastResult(req).error})`)];

describe("B1 determinístico: a PERGUNTA é do servidor", () => {
  test("o texto enviado no turno do requestCancel é a frase canônica mesmo quando o modelo escreve outra coisa (até 'cancelei'); marca no metadata e `shownAt`", async () => {
    const s = await seedOn();
    await staffBook(s);
    stubLlm([call("requestCancel"), reply("Pronto, cancelei seu horário! Mais alguma coisa?")]);
    await turn(s, s.ana, "quero cancelar minha consulta");
    const sent = (await outbound(s.ana)).at(-1)!;
    expect(sent.content).toBe(Q_TUE);
    expect(sent.metadata).toMatchObject({ schedCancelPrompt: "c1" });
    expect((await stateOf(s.ana))?.pendingCancel).toMatchObject({ code: "c1", prompt: Q_TUE, shownAt: sent.createdAt });
    expect((await appointments())[0].status).toBe("scheduled");
  });

  test("requestCancel devolve a pergunta no `control.cancelPrompt` e o resultado bate com `returns`", async () => {
    const s = await seedOn();
    await staffBook(s);
    const out = await t.mutation(internal.schedulingAi.internalRequestCancel, directArgs(s, s.ana, {}));
    expect(out.control.cancelPrompt).toEqual({ code: "c1", text: Q_TUE });
    assertMatchesReturns(out, ai.internalRequestCancel);
  });

  test("se o texto enviado não é a canônica (sem a marca, marca de outra intenção, ou outro texto), a intenção MORRE", async () => {
    const s = await seedOn();
    await staffBook(s);
    const { markOffersShownFromText } = await import("./lib/schedAiState");
    const mark = (text: string, cancelPromptCode?: string) =>
      t.run((ctx) => markOffersShownFromText(ctx, { organizationId: s.organizationId, conversationId: s.ana.conversationId, text, now: Date.now(), ...(cancelPromptCode ? { cancelPromptCode } : {}) }));
    const ask = () => t.mutation(internal.schedulingAi.internalRequestCancel, directArgs(s, s.ana, {}));
    // sem a marca (rascunho aprovado, texto seguro, outra resposta), mesmo com o texto canônico
    await ask();
    await mark(Q_TUE);
    expect((await stateOf(s.ana))?.pendingCancel).toBeUndefined();
    // com a marca, mas o texto não contém a frase exata
    await ask();
    await mark(`Você confirma o cancelamento do seu horário de ${TUE}?`, "c2");
    expect((await stateOf(s.ana))?.pendingCancel).toBeUndefined();
    // marca de OUTRA intenção
    await ask();
    await mark(Q_TUE, "c2");
    expect((await stateOf(s.ana))?.pendingCancel).toBeUndefined();
    // a marca certa e o texto exato: abre a janela
    await ask();
    await mark(Q_TUE, "c4");
    const open = (await stateOf(s.ana))?.pendingCancel;
    expect(open).toMatchObject({ code: "c4" });
    expect(open?.shownAt).toBeTypeOf("number");
  });
});

describe("B1 determinístico: R6, R7, R8 de ponta a ponta", () => {
  test("R6: o modelo pergunta com ALTERNATIVA ('cancelar ou manter?') → sai a canônica; 'manter, sim' NÃO cancela", async () => {
    const s = await seedOn();
    await staffBook(s);
    stubLlm([call("requestCancel"), reply("Quer cancelar ou manter seu horário de terça às 10:00?"), ...confirmC1AndSay]);
    await turn(s, s.ana, "acho que vou cancelar");
    expect(await lastReply(s.ana)).toBe(Q_TUE);
    await turn(s, s.ana, "manter, sim");
    expect(await lastReply(s.ana)).toBe("(cliente_nao_confirmou)");
    expect((await appointments())[0].status).toBe("scheduled");
  });

  test("R7: o modelo escreve 'continua valendo, quer cancelar algum outro?' → sai a canônica; 'ok obrigado' NÃO cancela", async () => {
    const s = await seedOn();
    await staffBook(s);
    stubLlm([call("requestCancel"), reply(`Seu horário de ${TUE} continua valendo. Quer cancelar algum outro?`), ...confirmC1AndSay]);
    await turn(s, s.ana, "tenho que cancelar?");
    expect(await lastReply(s.ana)).toBe(Q_TUE);
    await turn(s, s.ana, "ok obrigado");
    expect(await lastReply(s.ana)).toBe("(confirmacao_nao_clara)");
    expect((await appointments())[0].status).toBe("scheduled");
  });

  test("R8: pergunta canônica → 'pode manter' NÃO cancela", async () => {
    const s = await seedOn();
    await staffBook(s);
    stubLlm([call("requestCancel"), askConfirm, ...confirmC1AndSay]);
    await turn(s, s.ana, "quero cancelar");
    expect(await lastReply(s.ana)).toBe(Q_TUE);
    await turn(s, s.ana, "pode manter");
    expect(await lastReply(s.ana)).toBe("(cliente_nao_confirmou)");
    expect((await appointments())[0].status).toBe("scheduled");
  });
});

describe("B1 determinístico: a RESPOSTA é por lista branca", () => {
  test.each([
    "manter, sim",
    "pode manter",
    "pode deixar",
    "continua, por favor",
    "quero continuar com o horário",
    "vou sim",
    "ok, vou sim",
    "vou comparecer sim",
    "quero remarcar",
    "não posso mais, mas quero remarcar pra quinta",
    "perfeito, obrigada",
    "ok obrigado",
    "beleza",
    "👍",
  ])("frase do revisor ('%s'): o modelo chama confirmCancel e NADA é cancelado", async (answer) => {
    const s = await seedOn();
    await staffBook(s);
    const out = await cancelOf(s, s.ana, await askAndAnswer(s, s.ana, answer));
    expect(out.result.status).toBe("erro");
    expect(["cliente_nao_confirmou", "confirmacao_nao_clara"]).toContain(out.result.error);
    expect((await appointments())[0].status).toBe("scheduled");
  });

  test.each([
    ["sim", "quero remarcar pra quinta"],
    ["sim", "qual o endereço?"],
  ])("mensagens agrupadas pelo debounce ('%s' + '%s'): não cancela", async (first, second) => {
    const s = await seedOn();
    await staffBook(s);
    const code = await askAndAnswer(s, s.ana, first);
    await inbound(s, s.ana, second);
    expect((await cancelOf(s, s.ana, code)).result.status).toBe("erro");
    expect((await appointments())[0].status).toBe("scheduled");
  });

  test("áudio sem texto (sem transcrição) não é sim", async () => {
    const s = await seedOn();
    await staffBook(s);
    const asked = await t.mutation(internal.schedulingAi.internalRequestCancel, directArgs(s, s.ana, {}));
    await showOffersAndAnswer(s.ana, "");
    await t.run(async (ctx) => {
      const last = (await ctx.db.query("messages").withIndex("by_conversation_and_created", (q) => q.eq("conversationId", s.ana.conversationId)).collect()).at(-1)!;
      await ctx.db.patch(last._id, { contentType: "audio" });
    });
    expect((await cancelOf(s, s.ana, asked.control.codes![0])).result.error).toBe("confirmacao_nao_clara");
    expect((await appointments())[0].status).toBe("scheduled");
  });

  test("'não' e depois 'sim' (agrupadas, sem a IA no meio): não cancela", async () => {
    const s = await seedOn();
    await staffBook(s);
    const code = await askAndAnswer(s, s.ana, "não");
    await inbound(s, s.ana, "sim");
    expect((await cancelOf(s, s.ana, code)).result.error).toBe("cliente_nao_confirmou");
    expect((await appointments())[0].status).toBe("scheduled");
  });

  test.each(["sim", "pode cancelar, obrigada"])("caminho feliz de ponta a ponta ('%s'): cancelado", async (answer) => {
    const s = await seedOn();
    const appt = await staffBook(s);
    stubLlm([call("requestCancel"), reply("Vou confirmar com você."), ...confirmC1AndSay]);
    await turn(s, s.ana, "preciso cancelar a consulta");
    expect(await lastReply(s.ana)).toBe(Q_TUE);
    await turn(s, s.ana, answer);
    expect(await lastReply(s.ana)).toBe(`O horário de ${TUE} foi cancelado, como você pediu.`);
    expect((await appointments()).find((a) => a._id === appt)).toMatchObject({ status: "cancelled", cancelledByClass: "client" });
  });
});

describe("acabamento do PR #231: 'desisto' só para desistir de pedido", () => {
  test("pedido PENDENTE: 'sim, desisto' retira o pedido; horário MARCADO: 'desisto' não cancela", async () => {
    const s = await seedOn();
    await staffBook(s);
    await t.run(async (ctx) => {
      for (const a of await ctx.db.query("schedAppointments").collect()) await ctx.db.patch(a._id, { status: "pending_approval" });
    });
    expect((await cancelOf(s, s.ana, await askAndAnswer(s, s.ana, "sim, desisto"))).result.status).toBe("pedido_desistido");

    const s2 = await seedOn();
    await staffBook(s2, { who: s2.ana });
    const out = await t.mutation(internal.schedulingAi.internalRequestCancel, directArgs(s2, s2.ana, {}));
    await showOffersAndAnswer(s2.ana, "desisto");
    expect((await t.mutation(internal.schedulingAi.internalConfirmCancel, directArgs(s2, s2.ana, { code: out.control.codes![0] }))).result.status).toBe("erro");
    expect((await appointments()).filter((a) => a.organizationId === s2.organizationId)[0].status).toBe("scheduled");
  });
});
