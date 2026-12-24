/// <reference types="vite/client" />
/**
 * Simulação de 11/12 (presença, 3 de 3): resposta VAGA ao lembrete com pedido de confirmação ("acho que vou, anota aí"). A IA perguntava
 * com as próprias palavras, o "sim" já não vinha logo depois do lembrete, o recebimento não confirmava e a IA abria repasse. Agora a IA chama
 * `askPresenceConfirmation`, a pergunta é do SERVIDOR (marca `schedPresenceAsk`) e o "sim" a ela confirma pelas mesmas regras do "sim" ao
 * lembrete. As barreiras do #251 valem: o "sim" a OUTRA pergunta (da IA, da equipe) nunca vira presença.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { type AiSeed, AI_NOW, aiAt, seedAiAgenda } from "./lib/schedAiTestSeed.test-helper";
import { PRESENCE_PROMPT, presenceAskText } from "./lib/schedReminder";
import { planPresenceConfirm } from "./lib/schedReminderOps";
import { loadConversationState, saveConversationState } from "./lib/schedAiState";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const TEST_ENCRYPTION_KEY = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
const MIN = 60_000;
vi.setConfig({ testTimeout: 30_000 });

let t: TestConvex<typeof schema>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(AI_NOW);
  vi.stubEnv("OPENCODE_GO_API", "sk-test-fake-key-000000");
  vi.stubEnv("CHANNEL_ENCRYPTION_KEY", TEST_ENCRYPTION_KEY);
  delete process.env.AGENDA_REMINDERS_DISABLED;
  t = convexTest(schema, modules);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

type ToolCall = { name: string; args: Record<string, unknown> };
type Req = { messages: Array<{ role: string; content: string }>; tools?: Array<{ function: { name: string } }> };
type Value = { tools: ToolCall[] };
type Entry = Value | ((req: Req) => Value);
const reply = (text: string): Value => ({ tools: [{ name: "replyToCustomer", args: { text } }] });
const call = (name: string, args: Record<string, unknown> = {}): Value => ({ tools: [{ name, args }] });
const toolResults = (req: Req) => req.messages.filter((m) => m.role === "tool").map((m) => JSON.parse(m.content) as Record<string, string>);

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
      const v = typeof entry === "function" ? entry(body) : entry;
      const i = a++;
      return new Response(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: null, tool_calls: v.tools.map((tc, k) => ({ id: `call_${i}_${k}`, type: "function", function: { name: tc.name, arguments: JSON.stringify(tc.args) } })) }, finish_reason: "tool_calls" }],
          usage: { prompt_tokens: 300, completion_tokens: 60 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    })
  );
  return { requests };
}

type Who = AiSeed["ana"];
/** Mensagem do cliente pelo caminho do Atendente (fila + processamento). */
async function turn(s: AiSeed, who: Who, content: string): Promise<Id<"messages">> {
  vi.setSystemTime(Date.now() + MIN);
  const messageId = await insertInbound(s, who, content);
  await t.mutation(internal.attendant.internalEnqueueFromInbound, { messageId });
  const item = await t.run(async (ctx) => (await ctx.db.query("aiReplyQueue").collect()).find((i) => i.status === "pending" && i.conversationId === who.conversationId));
  expect(item, "o turno não foi enfileirado").toBeTruthy();
  await t.run((ctx) => ctx.db.patch(item!._id, { nextAttemptAt: Date.now() - 1_000 }));
  await t.action(internal.attendant.internalProcessQueueItem, { queueItemId: item!._id });
  return messageId;
}
const insertInbound = (s: AiSeed, who: Who, content: string) =>
  t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.patch(who.conversationId, { lastInboundAt: now });
    return await ctx.db.insert("messages", {
      organizationId: s.organizationId, conversationId: who.conversationId, leadId: who.leadId,
      direction: "inbound", senderType: "contact", content, contentType: "text", isInternal: false, createdAt: now,
    });
  });
const insertOutbound = (s: AiSeed, who: Who, content: string, extra: { senderType?: "human" | "ai"; metadata?: Record<string, unknown> } = {}) =>
  t.run(async (ctx) =>
    ctx.db.insert("messages", {
      organizationId: s.organizationId, conversationId: who.conversationId, leadId: who.leadId, direction: "outbound",
      senderType: extra.senderType ?? "human", content, contentType: "text", isInternal: false, createdAt: Date.now(),
      ...(extra.metadata ? { metadata: extra.metadata } : {}),
    })
  );
const outbound = (who: Who) =>
  t.run(async (ctx) => (await ctx.db.query("messages").withIndex("by_conversation_and_created", (q) => q.eq("conversationId", who.conversationId)).collect()).filter((m) => m.direction === "outbound"));

const START = aiAt(10, 0, 15); // segunda 15/06 às 10h

/** Org com o lembrete e a confirmação por resposta ligados (ou não), e Ana com Consulta na segunda 10h marcada pela equipe. */
async function setup(opts: { confirm?: boolean; mode?: "suggest"; change?: boolean } = {}) {
  const s = await seedAiAgenda(t, {
    ...(opts.mode ? { mode: opts.mode } : {}),
    ...(opts.change ? { ai: { changeToolsEnabled: true, reschedule: "propose" as const, cancel: "auto" as const } } : {}),
  });
  const apptId = await t.run(async (ctx) => {
    const now = Date.now();
    const doc = (await ctx.db.query("schedSettings").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).first())!;
    await ctx.db.patch(doc._id, {
      reminders: {
        enabled: true, ack: { by: s.adminId, at: now - 7 * 86_400_000 }, dayBeforeFrom: now - 7 * 86_400_000, hoursBeforeFrom: now - 7 * 86_400_000,
        ...(opts.confirm !== false ? { confirmByReply: true } : {}),
      },
    });
    const { bookAppointmentCore } = await import("./lib/schedBookingOps");
    const admin = (await ctx.db.get(s.adminId))!;
    const r = await bookAppointmentCore(ctx, {
      organizationId: s.organizationId, actor: { type: "human", member: admin, via: "app" }, origin: "staff",
      serviceId: s.services.consulta, startTime: START, contactId: s.ana.contactId, resourceIds: [s.p1!], now,
    });
    if (!r.ok || "preview" in r) throw new Error("reserva falhou");
    // conversa parada há mais de 3 h (a regra do envio do lembrete)
    await ctx.db.patch(s.ana.conversationId, { lastInboundAt: now - 5 * 3_600_000 });
    return r.appointmentId;
  });
  return { ...s, apptId };
}
type S = Awaited<ReturnType<typeof setup>>;

/** O lembrete com a pergunta, como a porta grava (`sendReminderCore`). */
const reminder = (s: S, apptId: Id<"schedAppointments"> = s.apptId) => {
  vi.setSystemTime(Date.now() + MIN);
  return insertOutbound(s, s.ana, `Olá, Ana! Lembrete: Consulta na segunda, 15/06, às 10:00. Se precisar mudar ou cancelar, responda por aqui. ${PRESENCE_PROMPT}`, {
    metadata: { schedNotice: { event: "reminder_day_before", appointmentId: apptId, presencePrompt: true, startTime: START } },
  });
};
/** A pergunta da IA como o commit grava (texto do servidor + marca). */
const aiAsk = (s: S, apptId: Id<"schedAppointments"> = s.apptId) => {
  vi.setSystemTime(Date.now() + MIN);
  return insertOutbound(s, s.ana, presenceAskText({ serviceName: "Consulta", startTime: START, now: Date.now(), tz: "America/Sao_Paulo" }), {
    senderType: "ai",
    metadata: { schedPresenceAsk: { appointmentId: apptId, startTime: START } },
  });
};
const sayYes = async (s: S) => {
  vi.setSystemTime(Date.now() + MIN);
  const messageId = await insertInbound(s, s.ana, "sim");
  return await t.mutation(internal.schedulingReminders.internalConfirmPresenceAttempt, { organizationId: s.organizationId, messageId });
};
const status = (s: S) => t.run(async (ctx) => (await ctx.db.get(s.apptId))!.status);

describe("Atendente: resposta vaga ao lembrete → a pergunta é do servidor e o 'sim' confirma", () => {
  test("simulação 11/12: 'acho que vou, anota aí' → askPresenceConfirmation → pergunta canônica com a marca → 'sim' confirma, sem repasse", async () => {
    const s = await setup();
    await reminder(s);
    const llm = stubLlm([call("askPresenceConfirmation"), reply("Você vem mesmo? Me confirma com um sim.")]);
    await turn(s, s.ana, "acho que vou, anota aí que eu vou");
    expect((llm.requests[0].tools ?? []).map((x) => x.function.name)).toContain("askPresenceConfirmation");
    expect(String(llm.requests[0].messages[0].content)).toContain("chame askPresenceConfirmation");
    expect(toolResults(llm.requests[1]).at(-1)).toMatchObject({ status: "perguntar_ao_cliente" });
    const ask = (await outbound(s.ana)).at(-1)!;
    expect(ask.content).toBe("Só para confirmar: você vem no seu horário de Consulta, segunda-feira, 15/06, às 10:00? Para confirmar presença, responda SIM.");
    expect((ask.metadata as { schedPresenceAsk?: unknown }).schedPresenceAsk).toEqual({ appointmentId: s.apptId, startTime: START });
    expect(await sayYes(s)).toMatch(/^confirmed/);
    expect(await status(s)).toBe("confirmed");
    expect(await t.run((ctx) => ctx.db.query("handoffs").collect())).toHaveLength(0);
  });

  test("com o catálogo ligado e o aviso de IA na frente, a pergunta sai numa mensagem só e o 'sim' confirma", async () => {
    const s = await setup();
    await t.run(async (ctx) => {
      const org = (await ctx.db.get(s.organizationId))!;
      await ctx.db.patch(org._id, { settings: { ...org.settings, modules: { ...org.settings.modules, catalog: true } } });
      const agent = (await ctx.db.get(s.agentId))!;
      await ctx.db.patch(agent._id, { agentProfile: { ...agent.agentProfile!, disclosureMode: "first_reply" } });
    });
    await reminder(s);
    const before = (await outbound(s.ana)).length;
    stubLlm([call("askPresenceConfirmation"), reply("Você vem mesmo?")]);
    await turn(s, s.ana, "acho que vou, anota aí que eu vou");
    const sent = (await outbound(s.ana)).slice(before);
    expect(sent).toHaveLength(1);
    expect(sent[0].content).toMatch(/\n\nSó para confirmar/);
    expect(await sayYes(s)).toMatch(/^confirmed/);
    expect(await status(s)).toBe("confirmed");
  });

  test("IA pergunta OUTRA coisa com as próprias palavras + 'sim' → não confirma (vai ao Atendente)", async () => {
    const s = await setup();
    await reminder(s);
    stubLlm([reply("Quer aproveitar e remarcar para outro dia? Responda SIM.")]);
    await turn(s, s.ana, "acho que vou, anota aí que eu vou");
    expect(((await outbound(s.ana)).at(-1)!.metadata as { schedPresenceAsk?: unknown } | undefined)?.schedPresenceAsk).toBeUndefined();
    expect(await sayYes(s)).toBe("not_a_reply_to_prompt");
    expect(await status(s)).toBe("scheduled");
  });

  test("sem lembrete com a pergunta: a tool recusa e nenhuma marca sai", async () => {
    const s = await setup();
    const llm = stubLlm([call("askPresenceConfirmation"), reply("Certo! Qualquer coisa me chama.")]);
    await turn(s, s.ana, "acho que vou, anota aí que eu vou");
    expect(toolResults(llm.requests[1]).at(-1)).toMatchObject({ error: "sem_lembrete_para_confirmar" });
    const last = (await outbound(s.ana)).at(-1)!;
    expect(last.content).toBe("Certo! Qualquer coisa me chama.");
    expect((last.metadata as { schedPresenceAsk?: unknown } | undefined)?.schedPresenceAsk).toBeUndefined();
  });

  test("desligado (sem confirmByReply): a tool não existe e o prompt não a cita (como antes)", async () => {
    const s = await setup({ confirm: false });
    await reminder(s);
    const llm = stubLlm([reply("Combinado!")]);
    await turn(s, s.ana, "acho que vou, anota aí que eu vou");
    expect((llm.requests[0].tools ?? []).map((x) => x.function.name)).not.toContain("askPresenceConfirmation");
    expect(String(llm.requests[0].messages[0].content)).not.toContain("askPresenceConfirmation");
  });
});

describe("recebimento: o 'sim' à pergunta da IA só vale nas mesmas barreiras do #251", () => {
  test("lembrete → cliente → pergunta da IA com a marca → 'sim' confirma", async () => {
    const s = await setup();
    await reminder(s);
    await insertInbound(s, s.ana, "acho que vou");
    await aiAsk(s);
    expect(await sayYes(s)).toMatch(/^confirmed/);
    expect(await status(s)).toBe("confirmed");
  });

  test("a marca aponta OUTRO agendamento que o do lembrete → não confirma", async () => {
    const s = await setup();
    const other = await t.run(async (ctx) => {
      const a = (await ctx.db.get(s.apptId))!;
      const { _id, _creationTime, ...rest } = a;
      void _id;
      void _creationTime;
      return ctx.db.insert("schedAppointments", { ...rest, startTime: START + 3_600_000, endTime: START + 7_200_000 });
    });
    await reminder(s);
    await insertInbound(s, s.ana, "acho que vou");
    await aiAsk(s, other);
    expect(await sayYes(s)).toBe("not_a_reply_to_prompt");
    expect(await status(s)).toBe("scheduled");
  });

  test("fala da equipe entre o lembrete e a pergunta da IA → não confirma", async () => {
    const s = await setup();
    await reminder(s);
    await insertInbound(s, s.ana, "acho que vou");
    vi.setSystemTime(Date.now() + MIN);
    await insertOutbound(s, s.ana, "Oi Ana, quer trocar o profissional?");
    await insertInbound(s, s.ana, "não");
    await aiAsk(s);
    expect(await sayYes(s)).toBe("not_a_reply_to_prompt");
    expect(await status(s)).toBe("scheduled");
  });

  test("pergunta da IA SEM lembrete antes (só a marca) → não confirma", async () => {
    const s = await setup();
    await insertInbound(s, s.ana, "acho que vou");
    await aiAsk(s);
    expect(await sayYes(s)).toBe("not_a_reply_to_prompt");
  });

  test("cancelamento pendente vivo (o 'sim' seria dele) → não confirma", async () => {
    const s = await setup();
    await reminder(s);
    await insertInbound(s, s.ana, "acho que vou");
    await aiAsk(s);
    await t.run(async (ctx) => {
      const now = Date.now();
      await saveConversationState(ctx, {
        organizationId: s.organizationId, conversationId: s.ana.conversationId, existing: await loadConversationState(ctx, s.ana.conversationId),
        patch: { pendingCancel: { appointmentId: s.apptId, at: now, code: "c1", kind: "cancel", startTime: START, expiresAt: now + 30 * MIN, shownAt: now } },
        now,
      });
    });
    expect(await sayYes(s)).toBe("not_eligible");
    expect(await status(s)).toBe("scheduled");
  });

  test("a resposta à pergunta da IA também tem de ser da lista branca ('acho que sim' não confirma)", async () => {
    const s = await setup();
    await reminder(s);
    await insertInbound(s, s.ana, "acho que vou");
    await aiAsk(s);
    vi.setSystemTime(Date.now() + MIN);
    const messageId = await insertInbound(s, s.ana, "acho que sim");
    const plan = await t.run((ctx) => planPresenceConfirm(ctx, { organizationId: s.organizationId, messageId, now: Date.now() }));
    expect(plan).toEqual({ ok: false, reason: "not_an_answer" });
  });
});

describe("revisão do #267: a pergunta de presença nunca engole uma escrita da mesma rodada, e não existe em rascunho", () => {
  const OTHER = aiAt(9, 0, 16); // terça 16/06 às 9h, livre
  /** Oferta de TROCA do horário do lembrete, já MOSTRADA antes da fala do cliente (a política `propose` vira pedido de troca: o original
   * continua `scheduled` e a pergunta de presença ainda seria aceita; ela engoliria a notícia do pedido). */
  async function shownOffer(s: S) {
    await t.run(async (ctx) => {
      const now = Date.now();
      await saveConversationState(ctx, {
        organizationId: s.organizationId, conversationId: s.ana.conversationId, existing: await loadConversationState(ctx, s.ana.conversationId),
        patch: {
          offers: {
            offerSeq: 1,
            offers: [{ code: "h1", batch: 1, serviceId: s.services.consulta, startTime: OTHER, resourceIds: [s.p1!], rescheduleOfId: s.apptId, issuedAt: now - 2 * MIN, expiresAt: now + 25 * MIN, shownAt: now - MIN }],
          },
        },
        now,
      });
    });
  }
  const BOOKED_REPLY = "Pedi a troca para terça às 9h; a equipe confirma e te avisa. Até lá, seu horário de segunda continua valendo.";
  const proposals = () => t.run(async (ctx) => (await ctx.db.query("schedAppointments").collect()).filter((a) => a.rescheduleOfId === s0!.apptId));
  let s0: S | undefined;

  test("pedido de troca ANTES da pergunta na mesma rodada: a tool de presença recusa e sai a resposta do modelo (com o pedido), sem marca", async () => {
    const s = (s0 = await setup({ change: true }));
    await reminder(s);
    await shownOffer(s);
    const llm = stubLlm([call("rescheduleToOfferedTime", { offer: "h1" }), call("askPresenceConfirmation"), reply(BOOKED_REPLY)]);
    await turn(s, s.ana, "acho que vou, mas se der troca para aquela de terça às 9h");
    expect(toolResults(llm.requests[1]).at(-1)!.error).toBeUndefined();
    expect(toolResults(llm.requests[2]).at(-1)).toMatchObject({ error: "presenca_depois_de_registro" });
    const last = (await outbound(s.ana)).at(-1)!;
    // a notícia do pedido sai (do modelo ou o texto do servidor da troca), nunca a pergunta de presença
    expect(last.content).toContain("Pedi a troca para terça");
    expect(last.content).not.toContain(PRESENCE_PROMPT);
    expect((last.metadata as { schedPresenceAsk?: unknown } | undefined)?.schedPresenceAsk).toBeUndefined();
    expect((await proposals()).map((a) => a.startTime)).toEqual([OTHER]);
  });

  test("pedido de troca DEPOIS da pergunta na mesma rodada: a pergunta não sai (a resposta conta o pedido), sem marca", async () => {
    const s = (s0 = await setup({ change: true }));
    await reminder(s);
    await shownOffer(s);
    const llm = stubLlm([call("askPresenceConfirmation"), call("rescheduleToOfferedTime", { offer: "h1" }), reply(BOOKED_REPLY)]);
    await turn(s, s.ana, "acho que vou, mas se der troca para aquela de terça às 9h");
    expect(toolResults(llm.requests[1]).at(-1)).toMatchObject({ status: "perguntar_ao_cliente" });
    expect((await proposals()).map((a) => a.startTime)).toEqual([OTHER]);
    const last = (await outbound(s.ana)).at(-1)!;
    // a notícia do pedido sai (do modelo ou o texto do servidor da troca), nunca a pergunta de presença
    expect(last.content).toContain("Pedi a troca para terça");
    expect(last.content).not.toContain(PRESENCE_PROMPT);
    expect((last.metadata as { schedPresenceAsk?: unknown } | undefined)?.schedPresenceAsk).toBeUndefined();
  });

  test("modo rascunho (suggest): a tool não é oferecida nem citada no prompt, mesmo com confirmByReply e lembrete", async () => {
    const s = await setup({ mode: "suggest" });
    await reminder(s);
    const llm = stubLlm([reply("Combinado!")]);
    await turn(s, s.ana, "acho que vou, anota aí que eu vou");
    expect((llm.requests[0].tools ?? []).map((x) => x.function.name)).toContain("findAvailableTimes");
    expect((llm.requests[0].tools ?? []).map((x) => x.function.name)).not.toContain("askPresenceConfirmation");
    expect(String(llm.requests[0].messages[0].content)).not.toContain("askPresenceConfirmation");
  });
});
