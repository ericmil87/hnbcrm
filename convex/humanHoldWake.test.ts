/// <reference types="vite/client" />
/**
 * Retomada da IA depois da espera por resposta humana (`humanHold.ts`): o despertar do vencimento e o "Voltar agora".
 *
 * Trava: no máximo um despertar vivo por conversa; só responde quem ainda espera; nunca desfaz outra pausa; volta pelo
 * turno reativo de sempre; com a opção ausente nada é agendado nem escrito.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { HOLD_RESUME_MAX_AGE_MS } from "./lib/humanHold";
import { resolvePermissions } from "./lib/permissions";
import { trackT } from "./lib/pendingJobs.test-helper";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

// 12h em São Paulo, terça-feira.
const NOW = Date.UTC(2026, 11, 1, 15, 0);
const MIN = 60_000;
const HOUR = 60 * MIN;
const FOREVER = Number.MAX_SAFE_INTEGER;
const ABSENCE = "Estou fora agora, retorno assim que puder. Obrigado!";

let t: TestConvex<typeof schema>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubEnv("HANDOFF_ACCEPT_ON_REPLY", "");
  t = trackT(convexTest(schema, modules));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

type Schedule = { timezone: string; startHour: number; endHour: number };
type SeedOpts = {
  hold?: number | "until_returned";
  mode?: "suggest" | "autopilot";
  schedule?: Schedule;
};

async function seed(opts: SeedOpts = {}) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const userId = await ctx.db.insert("users", { email: "davi@exemplo.test" });
    const organizationId = await ctx.db.insert("organizations", {
      name: "Conta", slug: "conta-retomada",
      settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
      createdAt: now, updatedAt: now,
    });
    const humanId = await ctx.db.insert("teamMembers", {
      organizationId, userId, name: "Davi Moreira", role: "admin", type: "human",
      status: "active", createdAt: now, updatedAt: now,
    });
    await ctx.db.patch(organizationId, {
      settings: {
        timezone: "America/Sao_Paulo", currency: "BRL",
        aiConfig: {
          enabled: true, autoAssign: false, handoffThreshold: 0.8,
          lgpdAck: { acceptedAt: now, acceptedBy: humanId },
          ...(opts.hold !== undefined ? { humanHold: { replyHoldMinutes: opts.hold } } : {}),
        },
      },
    });
    const agentId = await ctx.db.insert("teamMembers", {
      organizationId, name: "Atendente", role: "ai", type: "ai", status: "active",
      agentProfile: { kind: "attendant", mode: opts.mode ?? "autopilot", ...(opts.schedule ? { schedule: opts.schedule } : {}) },
      createdAt: now, updatedAt: now,
    });
    const configId = await ctx.db.insert("channelConfigs", {
      organizationId, channel: "whatsapp", provider: "meta", displayName: "Oficial", status: "active",
      phoneNumberId: "pn_wake", createdAt: now, updatedAt: now,
    });
    const boardId = await ctx.db.insert("boards", {
      organizationId, name: "Vendas", color: "#6366f1", isDefault: true, order: 0, createdAt: now, updatedAt: now,
    });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now,
    });
    const contactId = await ctx.db.insert("contacts", { organizationId, firstName: "Cliente", tags: [], createdAt: now, updatedAt: now });
    const leadId = await ctx.db.insert("leads", {
      organizationId, title: "Cliente", contactId, boardId, stageId, assignedTo: agentId, value: 0, currency: "BRL",
      priority: "medium", temperature: "warm", tags: [], customFields: {}, conversationStatus: "active",
      lastActivityAt: now, createdAt: now, updatedAt: now,
    });
    const conversationId = await ctx.db.insert("conversations", {
      organizationId, leadId, channel: "whatsapp", channelConfigId: configId, status: "active",
      lastInboundAt: now, messageCount: 0, createdAt: now, updatedAt: now,
    });
    return { organizationId, userId, humanId, agentId, configId, contactId, leadId, conversationId };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;

const asUser = (s: Seed) => t.withIdentity({ subject: `${s.userId}|s1` });
const conversationOf = (id: Id<"conversations">) => t.run(async (ctx) => (await ctx.db.get(id))!);
const runtimeOf = (s: Seed) =>
  t.run(async (ctx) =>
    ctx.db.query("conversationRuntime").withIndex("by_conversation", (q) => q.eq("conversationId", s.conversationId)).first()
  );
const queue = () => t.run(async (ctx) => await ctx.db.query("aiReplyQueue").collect());
const scheduled = (needle: string) =>
  t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).filter(
      (f) => f.name.includes(needle) && f.state.kind === "pending"
    )
  );
const wakes = () => scheduled("internalWake");
/** Reenfileiramentos pendentes (os enqueues destes testes são chamados direto, então só o da retomada aparece). */
const requeued = async () => (await scheduled("internalEnqueueFromInbound")).map((f) => (f.args[0] as any).messageId);

let ext = 0;
async function fromPhone(s: Seed, content = "Oi, já vejo o seu pedido.", metadata?: Record<string, unknown>) {
  return await t.mutation(internal.conversations.internalReceiveDeviceMessage, {
    organizationId: s.organizationId, leadId: s.leadId, channelConfigId: s.configId,
    content, externalId: `dev-wake-${++ext}`, sentAt: Date.now(), ...(metadata ? { metadata } : {}),
  });
}

/** Mensagem do cliente + o gatilho da IA (o que o ingest agenda). */
async function fromClient(s: Seed, content = "Quanto custa?") {
  const messageId = await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.patch(s.conversationId, { lastInboundAt: now });
    // leadContact: customer (teste)
    return await ctx.db.insert("messages", {
      organizationId: s.organizationId, conversationId: s.conversationId, leadId: s.leadId, direction: "inbound",
      senderType: "contact", content, contentType: "text", isInternal: false, createdAt: now,
    });
  });
  await t.mutation(internal.attendant.internalEnqueueFromInbound, { messageId });
  return messageId;
}

async function wake(s: Seed, at: number) {
  vi.setSystemTime(at);
  await t.mutation(internal.humanHold.internalWake, { conversationId: s.conversationId, wakeAt: at });
}

/** A equipe responde e, um minuto depois, o cliente escreve: o caso que arma o despertar. */
async function heldWithWaitingClient(opts: SeedOpts = { hold: 30 }) {
  const s = await seed(opts);
  await fromPhone(s);
  vi.setSystemTime(NOW + MIN);
  const messageId = await fromClient(s);
  return { s, messageId, until: NOW + 30 * MIN };
}

describe("armar o despertar", () => {
  test("inbound em pausa arma um único despertar", async () => {
    const { s, until } = await heldWithWaitingClient();
    vi.setSystemTime(NOW + 2 * MIN);
    await fromClient(s, "E aí?");
    const jobs = await wakes();
    expect(jobs).toHaveLength(1);
    expect(jobs[0].scheduledTime).toBe(until);
    expect((await runtimeOf(s))!.humanHoldWakeAt).toBe(until);
    expect((await queue()).map((i) => i.error)).toEqual(["ia_pausada", "ia_pausada"]);
  });

  test("item em debounce pulado no claim também arma", async () => {
    const s = await seed({ hold: 30 });
    await fromClient(s);
    const [item] = await queue();
    vi.setSystemTime(NOW + 1_000);
    await fromPhone(s);
    vi.setSystemTime(item.nextAttemptAt);
    await t.mutation(internal.attendant.internalClaimForProcessing, { queueItemId: item._id, runId: "r1" });
    expect(await wakes()).toHaveLength(1);
  });

  test("até devolver não arma", async () => {
    const { s } = await heldWithWaitingClient({ hold: "until_returned" });
    expect((await conversationOf(s.conversationId)).aiPausedUntil).toBe(FOREVER);
    expect(await wakes()).toEqual([]);
    expect((await runtimeOf(s))?.humanHoldWakeAt).toBeUndefined();
  });

  test("opção ausente e sem espera viva: nada é agendado nem escrito, mesmo com marca antiga", async () => {
    const s = await seed();
    await t.run(async (ctx) =>
      ctx.db.patch(s.conversationId, {
        aiPausedUntil: NOW - MIN,
        aiPauseInfo: { source: "human_reply", via: "app", at: NOW - HOUR },
      })
    );
    await fromClient(s);
    // Pausa viva SEM a marca (pausar pela tela) também não arma.
    await t.run(async (ctx) => ctx.db.patch(s.conversationId, { aiPausedUntil: NOW + HOUR, aiPauseInfo: undefined }));
    await fromClient(s, "E aí?");
    expect(await wakes()).toEqual([]);
    expect(await runtimeOf(s)).toBeNull();
  });

  test("opção desligada com espera viva: quem escreve depois continua sendo retomado", async () => {
    const s = await seed({ hold: 30 });
    await fromPhone(s);
    await t.run(async (ctx) => {
      const org = (await ctx.db.get(s.organizationId))!;
      await ctx.db.patch(s.organizationId, { settings: { ...org.settings, aiConfig: { ...org.settings.aiConfig!, humanHold: undefined } } });
    });
    vi.setSystemTime(NOW + MIN);
    const messageId = await fromClient(s);
    expect(await wakes()).toHaveLength(1);
    await wake(s, NOW + 30 * MIN);
    expect(await requeued()).toEqual([messageId]);
  });

  test("pausa de Assumir não arma", async () => {
    const s = await seed({ hold: 30 });
    await asUser(s).mutation(api.conversations.assumeConversation, { conversationId: s.conversationId });
    await fromClient(s);
    expect(await wakes()).toEqual([]);
  });
});

describe("no despertar", () => {
  test("sem resposta: reenfileira o último inbound pelo turno de sempre", async () => {
    const { s, messageId, until } = await heldWithWaitingClient();
    await wake(s, until);
    expect(await requeued()).toEqual([messageId]);
    expect((await runtimeOf(s))!.humanHoldWakeAt).toBeUndefined();
  });

  test("despertar com pausa renovada rearma", async () => {
    const { s, until } = await heldWithWaitingClient();
    vi.setSystemTime(NOW + 10 * MIN);
    await fromPhone(s);
    await wake(s, until);
    expect(await requeued()).toEqual([]);
    expect((await runtimeOf(s))!.humanHoldWakeAt).toBe(NOW + 40 * MIN);
    // A equipe respondeu depois do inbound: no novo prazo, encerra.
    await wake(s, NOW + 40 * MIN);
    expect(await requeued()).toEqual([]);
    expect((await runtimeOf(s))!.humanHoldWakeAt).toBeUndefined();
  });

  test("despertar substituído não faz nada", async () => {
    const { s, until } = await heldWithWaitingClient();
    vi.setSystemTime(until);
    await t.mutation(internal.humanHold.internalWake, { conversationId: s.conversationId, wakeAt: until - 1 });
    expect(await requeued()).toEqual([]);
    expect((await runtimeOf(s))!.humanHoldWakeAt).toBe(until);
  });

  test("equipe respondeu: não enfileira", async () => {
    const { s, until } = await heldWithWaitingClient();
    // Template de uma pessoa não renova a espera, mas respondeu o cliente.
    await t.run(async (ctx) => {
      await ctx.db.insert("messages", {
        organizationId: s.organizationId, conversationId: s.conversationId, leadId: s.leadId, direction: "outbound",
        senderId: s.humanId, senderType: "human", content: "Segue o valor", contentType: "text",
        metadata: { template: { name: "preco" } }, isInternal: false, createdAt: NOW + 5 * MIN,
      });
    });
    await wake(s, until);
    expect(await requeued()).toEqual([]);
  });

  test("auto-resposta conhecida não conta como equipe", async () => {
    const s = await seed({ hold: 30 });
    await fromPhone(s, ABSENCE, { autoReply: true });
    await fromPhone(s, ABSENCE, { autoReply: true });
    await fromPhone(s);
    vi.setSystemTime(NOW + MIN);
    const messageId = await fromClient(s);
    vi.setSystemTime(NOW + 4 * MIN);
    // A ausência repetida no meio da conversa escapa da regra de tempo e chega sem a marca.
    await fromPhone(s, ABSENCE);
    await wake(s, NOW + 30 * MIN);
    expect(await requeued()).toEqual([messageId]);
  });

  test("fora do horário rearma na abertura", async () => {
    // Expediente das 9h às 18h; o cliente escreve às 17h51, a espera vence às 18h20.
    const schedule = { timezone: "America/Sao_Paulo", startHour: 9, endHour: 18 };
    const start = Date.UTC(2026, 11, 1, 20, 50);
    vi.setSystemTime(start);
    const s = await seed({ hold: 30, schedule });
    await fromPhone(s);
    vi.setSystemTime(start + MIN);
    const messageId = await fromClient(s);
    const opening = Date.UTC(2026, 11, 2, 12, 0);
    // 15h depois passaria do teto: aqui o teto manda e fica a pendência.
    expect(opening - start).toBeGreaterThan(HOLD_RESUME_MAX_AGE_MS);
    await wake(s, start + 30 * MIN);
    expect(await requeued()).toEqual([]);
    expect((await runtimeOf(s))!.humanHoldWakeAt).toBeUndefined();

    // Expediente que reabre em 1 h 40: rearma e responde na abertura.
    await t.run(async (ctx) =>
      ctx.db.patch(s.agentId, { agentProfile: { kind: "attendant", mode: "autopilot", schedule: { ...schedule, startHour: 20, endHour: 23 } } })
    );
    await t.run(async (ctx) => {
      const row = (await ctx.db.query("conversationRuntime").first())!;
      await ctx.db.patch(row._id, { humanHoldWakeAt: start + 31 * MIN });
    });
    await wake(s, start + 31 * MIN);
    const evening = Date.UTC(2026, 11, 1, 23, 0);
    expect((await runtimeOf(s))!.humanHoldWakeAt).toBe(evening);
    await wake(s, evening);
    expect(await requeued()).toEqual([messageId]);
  });

  test("mensagem velha não é respondida e fica em espera", async () => {
    const { s } = await heldWithWaitingClient();
    const late = NOW + MIN + HOLD_RESUME_MAX_AGE_MS + 1;
    await t.run(async (ctx) => {
      const row = (await ctx.db.query("conversationRuntime").first())!;
      await ctx.db.patch(row._id, { humanHoldWakeAt: late });
    });
    await wake(s, late);
    expect(await requeued()).toEqual([]);
    expect((await queue()).map((i) => [i.status, i.error])).toEqual([["skipped", "ia_pausada"]]);
  });

  test("inbound sem rastro na fila (não ia à IA) não é reenfileirado", async () => {
    const { s, until } = await heldWithWaitingClient();
    await t.run(async (ctx) => {
      await ctx.db.insert("messages", {
        organizationId: s.organizationId, conversationId: s.conversationId, leadId: s.leadId, direction: "inbound",
        senderType: "contact", content: "sim", contentType: "text", isInternal: false, createdAt: NOW + 2 * MIN,
      });
    });
    await wake(s, until);
    expect(await requeued()).toEqual([]);
  });

  test("'Devolver à IA' antes do vencimento encerra o despertar", async () => {
    const { s, until } = await heldWithWaitingClient();
    await asUser(s).mutation(api.attendant.returnToAi, { conversationId: s.conversationId });
    await wake(s, until);
    expect(await requeued()).toEqual([]);
  });

  test("pausa de agente por baixo: no vencimento a IA nativa não responde", async () => {
    const s = await seed({ hold: 30 });
    await t.run(async (ctx) => ctx.db.patch(s.conversationId, { aiPausedUntil: FOREVER, aiPausedByAgentId: s.agentId }));
    await fromPhone(s);
    vi.setSystemTime(NOW + MIN);
    await fromClient(s);
    expect(await wakes()).toEqual([]);
    // Mesmo com um despertar armado antes, a pausa do agente fica.
    await t.run(async (ctx) => {
      await ctx.db.insert("conversationRuntime", {
        organizationId: s.organizationId, conversationId: s.conversationId, humanHoldWakeAt: NOW + 30 * MIN, updatedAt: NOW,
      });
    });
    await wake(s, NOW + 30 * MIN);
    expect(await requeued()).toEqual([]);
    expect((await conversationOf(s.conversationId)).aiPausedUntil).toBe(FOREVER);
  });

  test("modo suggest gera rascunho", async () => {
    vi.stubEnv("OPENCODE_GO_API", "sk-test-fake-key-000000");
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { role: "assistant", content: "Custa 100 reais." }, finish_reason: "stop" }],
            usage: { prompt_tokens: 50, completion_tokens: 10 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
    );
    vi.stubGlobal("fetch", fetchMock);
    const { s } = await heldWithWaitingClient({ hold: 30, mode: "suggest" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const messages = await t.run(async (ctx) => await ctx.db.query("messages").collect());
    const drafts = messages.filter((m) => m.metadata?.aiDraft !== undefined);
    expect(drafts).toHaveLength(1);
    expect(drafts[0].isInternal).toBe(true);
    expect(messages.filter((m) => m.senderType === "ai" && !m.isInternal)).toEqual([]);
    expect((await conversationOf(s.conversationId)).aiPausedUntil).toBe(NOW + 30 * MIN);
  });
});

/** Item pendente vira `processing` pelo claim real; devolve o contexto do turno. */
async function claim(s: Seed) {
  const item = (await queue()).find((i) => i.status === "pending")!;
  vi.setSystemTime(item.nextAttemptAt);
  const result: any = await t.mutation(internal.attendant.internalClaimForProcessing, { queueItemId: item._id, runId: "r1" });
  expect(result.kind).toBe("run");
  return { item, context: result.context };
}

async function commit(s: Seed, turn: Awaited<ReturnType<typeof claim>>, mode: "autopilot" | "suggest") {
  const base = {
    queueItemId: turn.item._id, conversationId: s.conversationId, agentMemberId: s.agentId, runId: "r1",
    agentRunId: turn.context.agentRunId, text: "Custa 100 reais.", needsDisclosure: false, disclosure: "",
  };
  const result: any =
    mode === "suggest"
      ? await t.mutation(internal.attendant.internalCommitAiSuggestion, { ...base, proposedActions: [] })
      : await t.mutation(internal.attendant.internalCommitAiReply, {
          ...base, runStartedAt: turn.context.runStartedAt, allowPendingHandoff: false,
        });
  expect(result).toEqual({ committed: false, reason: "ia_pausada" });
  await t.mutation(internal.attendant.internalMarkItemSkipped, {
    queueItemId: turn.item._id, conversationId: s.conversationId, runId: "r1", reason: result.reason,
  });
}

/** O que o despertar pediu para reenfileirar (sem os jobs que já estavam na fila). */
async function requeuedByWake(s: Seed, at: number) {
  const before = (await requeued()).length;
  await wake(s, at);
  return (await requeued()).slice(before);
}

describe("rajada e itens mais novos", () => {
  test("M2 e M3 com turno em voo abortado: o item de M2, recriado depois, não esconde M3", async () => {
    const s = await seed({ hold: 30 });
    await fromClient(s, "M1");
    const turn = await claim(s);
    vi.setSystemTime(Date.now() + 1_000);
    await fromPhone(s);
    vi.setSystemTime(Date.now() + 5_000);
    const m2 = await fromClient(s, "M2");
    vi.setSystemTime(Date.now() + 1_000);
    const m3 = await fromClient(s, "M3");
    await t.mutation(internal.attendant.internalMarkItemSkipped, {
      queueItemId: turn.item._id, conversationId: s.conversationId, runId: "r1", reason: "ia_pausada",
    });
    // O pós-turno reenfileira a PRIMEIRA mensagem perdida.
    vi.setSystemTime(Date.now() + 1_000);
    await t.mutation(internal.attendant.internalCheckMissedInbound, {
      conversationId: s.conversationId, sinceTs: turn.context.runStartedAt,
    });
    expect(await requeued()).toContain(m2);
    await t.mutation(internal.attendant.internalEnqueueFromInbound, { messageId: m2 });
    expect(await requeuedByWake(s, (await runtimeOf(s))!.humanHoldWakeAt!)).toEqual([m3]);
  });

  test("item de coach mais novo, mesmo falho, não impede a retomada", async () => {
    const { s, messageId, until } = await heldWithWaitingClient();
    await t.run(async (ctx) => {
      await ctx.db.insert("aiReplyQueue", {
        organizationId: s.organizationId, conversationId: s.conversationId, triggerMessageId: messageId,
        agentMemberId: s.agentId, status: "failed", origin: "coach", attempts: 4, nextAttemptAt: NOW,
        createdAt: NOW + 2 * MIN, updatedAt: NOW + 2 * MIN,
      });
    });
    expect(await requeuedByWake(s, until)).toEqual([messageId]);
  });

  test.each(["pending", "processing", "done"] as const)("item %s da mesma mensagem: não reenfileira", async (status) => {
    const { s, messageId, until } = await heldWithWaitingClient();
    await t.run(async (ctx) => {
      await ctx.db.insert("aiReplyQueue", {
        organizationId: s.organizationId, conversationId: s.conversationId, triggerMessageId: messageId,
        agentMemberId: s.agentId, status, attempts: 0, nextAttemptAt: NOW, createdAt: NOW, updatedAt: NOW,
      });
    });
    expect(await requeuedByWake(s, until)).toEqual([]);
  });
});

describe("resposta do celular gravada fora de ordem", () => {
  /** A pergunta é gravada e, `savedAfter` depois, chega a resposta do celular carimbada `before` antes dela. */
  async function lateSave(before: number) {
    const s = await seed({ hold: 30 });
    const messageId = await fromClient(s);
    const [item] = await queue();
    const askedAt = Date.now();
    vi.setSystemTime(askedAt + 1_000);
    await t.mutation(internal.conversations.internalReceiveDeviceMessage, {
      organizationId: s.organizationId, leadId: s.leadId, channelConfigId: s.configId,
      content: "Custa 100 reais.", externalId: `dev-late-${++ext}`, sentAt: askedAt - before,
    });
    vi.setSystemTime(item.nextAttemptAt);
    await t.mutation(internal.attendant.internalClaimForProcessing, { queueItemId: item._id, runId: "r1" });
    return { s, messageId };
  }

  test("10:01:04 respondida, 10:01:06 pergunta gravada, 10:01:07 resposta gravada: não repete", async () => {
    const { s } = await lateSave(2_000);
    expect(await requeuedByWake(s, (await runtimeOf(s))!.humanHoldWakeAt!)).toEqual([]);
  });

  test("resposta gravada antes da pergunta, carimbo até 2 s anterior: não repete", async () => {
    const s = await seed({ hold: 30 });
    await fromPhone(s);
    vi.setSystemTime(NOW + 1_500);
    await fromClient(s);
    expect(await requeuedByWake(s, NOW + 30 * MIN)).toEqual([]);
  });

  test("resposta gravada antes da pergunta e mais de 2 s anterior: a pergunta está sem resposta", async () => {
    const s = await seed({ hold: 30 });
    await fromPhone(s);
    vi.setSystemTime(NOW + 3_000);
    const messageId = await fromClient(s);
    expect(await requeuedByWake(s, NOW + 30 * MIN)).toEqual([messageId]);
  });
});

describe("turno abortado no commit", () => {
  /** A equipe responde pelo app durante a geração e o envio falha antes de sair: a pergunta segue sem resposta. */
  async function failedReplyDuringTurn(s: Seed) {
    vi.setSystemTime(Date.now() + 1_000);
    const replyId = await asUser(s).mutation(api.conversations.sendMessage, { conversationId: s.conversationId, content: "Já vejo" });
    await t.run(async (ctx) => ctx.db.patch(replyId, { deliveryStatus: "failed", metadata: { deliveryPreSend: true } }));
  }

  test.each(["autopilot", "suggest"] as const)("%s: arma o despertar e a pergunta é retomada", async (mode) => {
    const s = await seed({ hold: 30, mode });
    const messageId = await fromClient(s);
    const turn = await claim(s);
    await failedReplyDuringTurn(s);
    expect(await wakes()).toEqual([]);
    await commit(s, turn, mode);
    expect(await wakes()).toHaveLength(1);
    expect(await requeuedByWake(s, (await runtimeOf(s))!.humanHoldWakeAt!)).toEqual([messageId]);
  });

  // Limite: o inbound não guarda o carimbo do WhatsApp, então este caso é igual ao da resposta gravada depois.
  test("mensagem do celular digitada antes da pergunta e entregue durante a geração: arma, e conta como resposta", async () => {
    const s = await seed({ hold: 30 });
    await fromClient(s);
    const turn = await claim(s);
    await t.mutation(internal.conversations.internalReceiveDeviceMessage, {
      organizationId: s.organizationId, leadId: s.leadId, channelConfigId: s.configId,
      content: "Bom dia!", externalId: `dev-old-${++ext}`, sentAt: NOW - MIN,
    });
    await commit(s, turn, "autopilot");
    expect(await wakes()).toHaveLength(1);
    expect(await requeuedByWake(s, (await runtimeOf(s))!.humanHoldWakeAt!)).toEqual([]);
  });
});

describe("no despertar, quem a IA não atende", () => {
  async function wakeAndRun(s: Seed, until: number) {
    await wake(s, until);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const items = await queue();
    expect(items.filter((i) => i.status === "pending" || i.status === "processing")).toEqual([]);
    const messages = await t.run(async (ctx) => await ctx.db.query("messages").collect());
    expect(messages.filter((m) => m.senderType === "ai")).toEqual([]);
    return items.map((i) => i.error);
  }

  test("lead de pessoa", async () => {
    const { s, until } = await heldWithWaitingClient();
    await t.run(async (ctx) => ctx.db.patch(s.leadId, { assignedTo: s.humanId }));
    expect(await wakeAndRun(s, until)).toContain("lead_de_humano");
  });

  test("repasse pendente", async () => {
    const { s, until } = await heldWithWaitingClient();
    await t.run(async (ctx) =>
      ctx.db.patch(s.leadId, { handoffState: { status: "requested", fromMemberId: s.agentId, reason: "ajuda", requestedAt: Date.now() } })
    );
    expect(await wakeAndRun(s, until)).toContain("handoff_pendente");
  });

  test("opt-out", async () => {
    const { s, until } = await heldWithWaitingClient();
    await t.run(async (ctx) => ctx.db.patch(s.contactId, { aiOptOut: true }));
    expect(await wakeAndRun(s, until)).toContain("opt_out");
  });

  test("não é cliente", async () => {
    const { s, until } = await heldWithWaitingClient();
    await t.run(async (ctx) => ctx.db.patch(s.contactId, { relation: "personal" }));
    expect(await wakeAndRun(s, until)).toEqual(["ia_pausada"]);
  });

  test.each(["arquivada", "grupo"])("%s: encerra sem reenfileirar", async (kind) => {
    const { s, until } = await heldWithWaitingClient();
    await t.run(async (ctx) =>
      ctx.db.patch(s.conversationId, kind === "grupo" ? { kind: "group" } : { archivedAt: Date.now() })
    );
    expect(await requeuedByWake(s, until)).toEqual([]);
    expect((await runtimeOf(s))!.humanHoldWakeAt).toBeUndefined();
  });
});

describe("Voltar agora", () => {
  test("resumeAiNow reenfileira o inbound pendente", async () => {
    const { s, messageId, until } = await heldWithWaitingClient();
    vi.setSystemTime(NOW + 2 * MIN);
    const result = await asUser(s).mutation(api.humanHold.resumeAiNow, { conversationId: s.conversationId });
    expect(result).toEqual({ pending: "queued", leadHeldByPerson: false, willReply: true });
    const conversation = await conversationOf(s.conversationId);
    expect(conversation.aiPausedUntil).toBeUndefined();
    expect(conversation.aiPauseInfo).toBeUndefined();
    expect(conversation.aiResumedAt).toBe(NOW + 2 * MIN);
    expect(await requeued()).toEqual([messageId]);
    expect((await runtimeOf(s))!.humanHoldWakeAt).toBeUndefined();
    // O job antigo vira no-op.
    await wake(s, until);
    expect(await requeued()).toEqual([messageId]);
  });

  test("sem cliente esperando só tira a espera; repetir não faz nada", async () => {
    const s = await seed({ hold: "until_returned" });
    await fromPhone(s);
    const first = await asUser(s).mutation(api.humanHold.resumeAiNow, { conversationId: s.conversationId });
    const second = await asUser(s).mutation(api.humanHold.resumeAiNow, { conversationId: s.conversationId });
    expect([first.pending, second.pending]).toEqual(["none", "none"]);
    expect((await conversationOf(s.conversationId)).aiPausedUntil).toBeUndefined();
  });

  test("lead com uma pessoa é avisado no retorno", async () => {
    const { s } = await heldWithWaitingClient();
    await t.run(async (ctx) => ctx.db.patch(s.leadId, { assignedTo: s.humanId }));
    const result = await asUser(s).mutation(api.humanHold.resumeAiNow, { conversationId: s.conversationId });
    expect(result.leadHeldByPerson).toBe(true);
    expect((await t.run(async (ctx) => ctx.db.get(s.leadId)))!.assignedTo).toBe(s.humanId);
  });

  test("fora do horário fica para a abertura", async () => {
    const schedule = { timezone: "America/Sao_Paulo", startHour: 14, endHour: 18 };
    const { s, messageId } = await heldWithWaitingClient({ hold: 30, schedule });
    const result = await asUser(s).mutation(api.humanHold.resumeAiNow, { conversationId: s.conversationId });
    expect(result.pending).toBe("at_opening");
    const opening = Date.UTC(2026, 11, 1, 17, 0);
    const runtime = (await runtimeOf(s))!;
    expect(runtime.humanHoldWakeAt).toBe(opening);
    const job = (await wakes()).find((j) => j.scheduledTime === opening)!;
    vi.setSystemTime(opening);
    await t.mutation(internal.humanHold.internalWake, job.args[0] as any);
    expect(await requeued()).toEqual([messageId]);
  });

  test("resumeAiNow não mexe em pausa de Assumir", async () => {
    const s = await seed({ hold: 30 });
    await asUser(s).mutation(api.conversations.assumeConversation, { conversationId: s.conversationId });
    await expect(asUser(s).mutation(api.humanHold.resumeAiNow, { conversationId: s.conversationId })).rejects.toThrow(
      "Devolver à IA"
    );
    expect((await conversationOf(s.conversationId)).aiPausedUntil).toBe(FOREVER);
  });

  test("nem em pausa de agente por baixo", async () => {
    const s = await seed({ hold: 30 });
    await t.run(async (ctx) => ctx.db.patch(s.conversationId, { aiPausedUntil: FOREVER, aiPausedByAgentId: s.agentId }));
    await fromPhone(s);
    await expect(asUser(s).mutation(api.humanHold.resumeAiNow, { conversationId: s.conversationId })).rejects.toThrow(
      "agente de integração"
    );
    expect((await conversationOf(s.conversationId)).aiPauseInfo?.heldUntil).toBe(NOW + 30 * MIN);
  });

  test("exige inbox:reply", async () => {
    const { s } = await heldWithWaitingClient();
    await t.run(async (ctx) =>
      ctx.db.patch(s.humanId, { role: "agent", permissions: { ...resolvePermissions("agent"), inbox: "view_all" } })
    );
    await expect(asUser(s).mutation(api.humanHold.resumeAiNow, { conversationId: s.conversationId })).rejects.toThrow(
      "Permissão"
    );
  });

  const resume = (s: Seed) => asUser(s).mutation(api.humanHold.resumeAiNow, { conversationId: s.conversationId });

  test.each([
    ["opt_out", async (s: Seed) => t.run(async (ctx) => ctx.db.patch(s.contactId, { aiOptOut: true }))],
    [
      "handoff_pendente",
      async (s: Seed) =>
        t.run(async (ctx) =>
          ctx.db.patch(s.leadId, { handoffState: { status: "requested", fromMemberId: s.agentId, reason: "ajuda", requestedAt: NOW } })
        ),
    ],
    ["lead_de_humano", async (s: Seed) => t.run(async (ctx) => ctx.db.patch(s.leadId, { assignedTo: s.humanId }))],
    ["janela_24h", async (s: Seed) => t.run(async (ctx) => ctx.db.patch(s.conversationId, { lastInboundAt: NOW - 25 * HOUR }))],
  ] as const)("não promete resposta: %s", async (reason, block) => {
    const { s } = await heldWithWaitingClient();
    await block(s);
    expect(await resume(s)).toMatchObject({ pending: "none", willReply: false, blockedReason: reason });
    expect(await requeued()).toEqual([]);
    // A espera sai mesmo assim.
    expect((await conversationOf(s.conversationId)).aiPausedUntil).toBeUndefined();
  });

  test("mensagem com mais de 12 h: too_old", async () => {
    const s = await seed({ hold: "until_returned" });
    await fromPhone(s);
    vi.setSystemTime(NOW + MIN);
    await fromClient(s);
    vi.setSystemTime(NOW + MIN + HOLD_RESUME_MAX_AGE_MS + 1);
    expect(await resume(s)).toMatchObject({ pending: "none", willReply: false, blockedReason: "too_old" });
    expect(await requeued()).toEqual([]);
  });

  test("fora do horário com opt-out: não promete a abertura", async () => {
    const schedule = { timezone: "America/Sao_Paulo", startHour: 14, endHour: 18 };
    const { s } = await heldWithWaitingClient({ hold: 30, schedule });
    await t.run(async (ctx) => ctx.db.patch(s.contactId, { aiOptOut: true }));
    expect(await resume(s)).toMatchObject({ pending: "none", willReply: false, blockedReason: "opt_out" });
    expect((await runtimeOf(s))!.humanHoldWakeAt).toBeUndefined();
  });

  test("sem ninguém esperando não há motivo", async () => {
    const s = await seed({ hold: 30 });
    await fromPhone(s);
    expect(await resume(s)).toEqual({ pending: "none", leadHeldByPerson: false, willReply: false });
  });

  test("carteira restrita: conversa de outra pessoa é recusada e nada muda", async () => {
    const { s, until } = await heldWithWaitingClient();
    await t.run(async (ctx) => {
      const org = (await ctx.db.get(s.organizationId))!;
      await ctx.db.patch(s.organizationId, { settings: { ...org.settings, modules: { memberScope: true } } });
      await ctx.db.patch(s.humanId, { role: "agent" });
    });
    await expect(resume(s)).rejects.toThrow("Conversa não encontrada");
    expect((await conversationOf(s.conversationId)).aiPausedUntil).toBe(until);
  });

  test("conversa de outra organização é recusada e nada muda", async () => {
    const { s, until } = await heldWithWaitingClient();
    await t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", { email: "outra@exemplo.test" });
      const organizationId = await ctx.db.insert("organizations", {
        name: "Outra", slug: "outra-conta", settings: { timezone: "America/Sao_Paulo", currency: "BRL" }, createdAt: NOW, updatedAt: NOW,
      });
      await ctx.db.insert("teamMembers", {
        organizationId, userId, name: "Outra Pessoa", role: "admin", type: "human", status: "active", createdAt: NOW, updatedAt: NOW,
      });
    });
    const other = await t.run(async (ctx) => (await ctx.db.query("users").collect()).find((u) => u._id !== s.userId)!._id);
    await expect(
      t.withIdentity({ subject: `${other}|s2` }).mutation(api.humanHold.resumeAiNow, { conversationId: s.conversationId })
    ).rejects.toThrow();
    expect((await conversationOf(s.conversationId)).aiPausedUntil).toBe(until);
  });

  test("a conversa expõe o nome de quem respondeu pelo app", async () => {
    const s = await seed({ hold: 30 });
    await asUser(s).mutation(api.conversations.sendMessage, { conversationId: s.conversationId, content: "Oi!" });
    const view = await asUser(s).query(api.conversations.getConversationById, { conversationId: s.conversationId });
    expect(view!.aiPauseByName).toBe("Davi Moreira");
    expect(view!.aiPauseInfo).toMatchObject({ source: "human_reply", via: "app", byMemberId: s.humanId });
  });

  test("a lista da caixa de entrada também expõe o nome de quem respondeu pelo app", async () => {
    const s = await seed({ hold: 30 });
    await asUser(s).mutation(api.conversations.sendMessage, { conversationId: s.conversationId, content: "Oi!" });
    const list = await asUser(s).query(api.conversations.getConversations, { organizationId: s.organizationId });
    const row = list.find((c: any) => c._id === s.conversationId);
    expect(row!.aiPauseByName).toBe("Davi Moreira");
  });
});
