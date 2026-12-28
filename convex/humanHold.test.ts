/// <reference types="vite/client" />
/**
 * "A IA espera quando a equipe responde" (`lib/humanHold.ts`) e as guardas do agente de fora.
 *
 * Trava, nesta ordem de importância:
 *  - opção AUSENTE na organização: os três ganchos não escrevem nada a mais e leem no máximo o doc da org;
 *  - com a opção: resposta humana pausa só aquela conversa, com prazo renovado, sem nunca encurtar outra pausa;
 *  - nada que não seja resposta humana de verdade pausa;
 *  - o agente de fora não escreve nem desfaz a espera.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { noteHumanReply } from "./lib/humanHold";
import { assertAgentContactGuard, parseSendGuardError } from "./lib/restSendGuard";
import { applyOutboundMessageSideEffects } from "./lib/outboundSideEffects";
import { convexErrorText } from "./lib/agentActor";
import { HUMAN_REPLY_HOLD_NEXT_STEP } from "./lib/agentNextStep";
import { trackT } from "./lib/pendingJobs.test-helper";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

const NOW = Date.UTC(2026, 11, 1, 15, 0);
const MIN = 60_000;
const HOUR = 60 * MIN;
const FOREVER = Number.MAX_SAFE_INTEGER;
const AI_KEY = "hnb_test_human_hold_ai_1";
const PERSON_KEY = "hnb_test_human_hold_person_2";
const REPLY = "Oi, aqui é o Davi, já vejo o seu pedido.";
const GREETING = "Olá! Recebemos sua mensagem e logo retornaremos. Obrigado pelo contato!";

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
});

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

type Hold = number | "until_returned";

async function seed(hold?: Hold) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const userId = await ctx.db.insert("users", { email: "davi@exemplo.test" });
    const organizationId = await ctx.db.insert("organizations", {
      name: "Conta", slug: "conta-pausa",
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
          ...(hold !== undefined ? { humanHold: { replyHoldMinutes: hold } } : {}),
        },
      },
    });
    const agentId = await ctx.db.insert("teamMembers", {
      organizationId, name: "Atendente", role: "ai", type: "ai", status: "active",
      agentProfile: { kind: "attendant", mode: "autopilot" }, createdAt: now, updatedAt: now,
    });
    const externalAiId = await ctx.db.insert("teamMembers", {
      organizationId, name: "Agente de fora", role: "ai", type: "ai", status: "active", createdAt: now, updatedAt: now,
    });
    await ctx.db.insert("apiKeys", { organizationId, teamMemberId: externalAiId, name: "a", keyHash: await sha256Hex(AI_KEY), isActive: true, createdAt: now });
    await ctx.db.insert("apiKeys", { organizationId, teamMemberId: humanId, name: "p", keyHash: await sha256Hex(PERSON_KEY), isActive: true, createdAt: now });
    const configId = await ctx.db.insert("channelConfigs", {
      organizationId, channel: "whatsapp", provider: "meta", displayName: "Oficial", status: "active",
      phoneNumberId: "pn_hold", createdAt: now, updatedAt: now,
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
      lastInboundAt: now - 10 * MIN, messageCount: 0, createdAt: now, updatedAt: now,
    });
    return { organizationId, userId, humanId, agentId, externalAiId, configId, contactId, leadId, conversationId, boardId, stageId };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;

const asUser = (s: Seed) => t.withIdentity({ subject: `${s.userId}|s1` });
const conversationOf = (id: Id<"conversations">) => t.run(async (ctx) => (await ctx.db.get(id))!);
const autoTexts = () => t.run(async (ctx) => await ctx.db.query("deviceAutoTexts").collect());
const holdAudits = () =>
  t.run(async (ctx) => (await ctx.db.query("auditLogs").collect()).filter((a) => a.metadata?.source === "human_reply"));

let ext = 0;
async function fromPhone(s: Seed, content = REPLY, opts: { sentAt?: number; metadata?: Record<string, unknown> } = {}) {
  return await t.mutation(internal.conversations.internalReceiveDeviceMessage, {
    organizationId: s.organizationId,
    leadId: s.leadId,
    channelConfigId: s.configId,
    content,
    externalId: `dev-hold-${++ext}`,
    sentAt: opts.sentAt ?? Date.now(),
    ...(opts.metadata ? { metadata: opts.metadata } : {}),
  });
}

async function fromApp(s: Seed, content = REPLY, isInternal?: boolean) {
  return await asUser(s).mutation(api.conversations.sendMessage, {
    conversationId: s.conversationId,
    content,
    ...(isInternal ? { isInternal } : {}),
  });
}

/** O gancho do "encaminhar"/catálogo: saída já inserida + side effects com `humanReply`. */
async function viaSideEffects(s: Seed) {
  await t.run(async (ctx) => {
    const now = Date.now();
    // leadContact: none (teste)
    const messageId = await ctx.db.insert("messages", {
      organizationId: s.organizationId, conversationId: s.conversationId, leadId: s.leadId, direction: "outbound",
      senderId: s.humanId, senderType: "human", content: "encaminhada", contentType: "text", isInternal: false, createdAt: now,
    });
    await applyOutboundMessageSideEffects(ctx, {
      conversation: (await ctx.db.get(s.conversationId))!,
      member: (await ctx.db.get(s.humanId))!,
      messageId, now, contact: "human", humanReply: true,
    });
  });
}

async function rest(key: string, path: string, body?: Record<string, unknown>) {
  const res = await t.fetch(`/api/v1${path}`, {
    method: body ? "POST" : "GET",
    headers: { "X-API-Key": key, "Content-Type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, any> };
}

async function addConversation(s: Seed, extra: Record<string, unknown> = {}) {
  return await t.run(async (ctx) =>
    ctx.db.insert("conversations", {
      organizationId: s.organizationId, leadId: s.leadId, channel: "whatsapp", channelConfigId: s.configId,
      status: "active", lastInboundAt: Date.now(), messageCount: 0, createdAt: Date.now(), updatedAt: Date.now(), ...extra,
    })
  );
}

describe("opção AUSENTE: nada muda", () => {
  test("nenhuma escrita nova nos três ganchos", async () => {
    const s = await seed();
    await fromPhone(s);
    await fromPhone(s, GREETING, { metadata: { autoReply: true } });
    await fromApp(s);
    await viaSideEffects(s);
    const conversation = await conversationOf(s.conversationId);
    expect(conversation.aiPausedUntil).toBeUndefined();
    expect(conversation.aiPauseInfo).toBeUndefined();
    expect(await autoTexts()).toEqual([]);
    expect(await holdAudits()).toEqual([]);
  });

  test("a porta lê só o doc da organização e não escreve", async () => {
    const s = await seed();
    const calls: string[] = [];
    const result = await t.run(async (ctx) => {
      const conversation = (await ctx.db.get(s.conversationId))!;
      const db = new Proxy(ctx.db, {
        get(target, prop) {
          const value = (target as any)[prop];
          if (typeof value !== "function") return value;
          return (...args: unknown[]) => {
            calls.push(String(prop));
            return value.apply(target, args);
          };
        },
      });
      return await noteHumanReply({ ...ctx, db }, {
        conversation, via: "device", at: Date.now(), content: GREETING, metadata: { autoReply: true },
      });
    });
    expect(result).toEqual({ held: false, reason: "off" });
    expect(calls).toEqual(["get"]);
  });

  test("agente de fora segue recusado pela guarda do nativo, como antes", async () => {
    const s = await seed();
    await fromPhone(s);
    const res = await rest(AI_KEY, "/conversations/send", { conversationId: s.conversationId, content: "oi" });
    expect(res.json.code).toBe("native_ai_active");
  });
});

describe("com a opção: resposta humana pausa a conversa", () => {
  test("pelo aparelho pausa até at+X, sem mexer no dono do lead", async () => {
    const s = await seed(30);
    await fromPhone(s);
    const conversation = await conversationOf(s.conversationId);
    expect(conversation.aiPausedUntil).toBe(NOW + 30 * MIN);
    expect(conversation.aiPauseInfo).toEqual({ source: "human_reply", via: "device", at: NOW });
    expect((await t.run(async (ctx) => ctx.db.get(s.leadId)))!.assignedTo).toBe(s.agentId);
    expect(await holdAudits()).toHaveLength(1);
  });

  test("pelo app e pelo encaminhar pausam em nome do remetente", async () => {
    const s = await seed(15);
    await fromApp(s);
    expect((await conversationOf(s.conversationId)).aiPauseInfo).toEqual({ source: "human_reply", via: "app", at: NOW, byMemberId: s.humanId });
    await t.run(async (ctx) => ctx.db.patch(s.conversationId, { aiPausedUntil: undefined, aiPauseInfo: undefined }));
    await viaSideEffects(s);
    expect((await conversationOf(s.conversationId)).aiPausedUntil).toBe(NOW + 15 * MIN);
  });

  test("segunda resposta renova; a trilha é uma só", async () => {
    const s = await seed(30);
    await fromPhone(s);
    vi.setSystemTime(NOW + 20 * MIN);
    await fromPhone(s);
    expect((await conversationOf(s.conversationId)).aiPausedUntil).toBe(NOW + 50 * MIN);
    expect(await holdAudits()).toHaveLength(1);
  });

  test("mensagem mais antiga que chega depois não encurta nem rebatiza", async () => {
    const s = await seed(30);
    await fromApp(s);
    await t.run(async (ctx) => ctx.db.patch(s.conversationId, { aiPausedUntil: NOW + 30 * MIN }));
    await fromPhone(s, REPLY, { sentAt: NOW - 10 * MIN });
    const conversation = await conversationOf(s.conversationId);
    expect(conversation.aiPausedUntil).toBe(NOW + 30 * MIN);
    expect(conversation.aiPauseInfo?.via).toBe("app");
  });

  test("até alguém devolver grava a pausa indefinida com a marca", async () => {
    const s = await seed("until_returned");
    await fromPhone(s);
    const conversation = await conversationOf(s.conversationId);
    expect(conversation.aiPausedUntil).toBe(FOREVER);
    expect(conversation.aiPauseInfo?.source).toBe("human_reply");
  });

  test("nunca encurta a pausa de Assumir", async () => {
    const s = await seed(15);
    await asUser(s).mutation(api.conversations.assumeConversation, { conversationId: s.conversationId });
    await fromApp(s);
    await fromPhone(s);
    const conversation = await conversationOf(s.conversationId);
    expect(conversation.aiPausedUntil).toBe(FOREVER);
    expect(conversation.aiPauseInfo).toBeUndefined();
  });

  test("Assumir depois da espera limpa a marca", async () => {
    const s = await seed(15);
    await fromPhone(s);
    await asUser(s).mutation(api.conversations.assumeConversation, { conversationId: s.conversationId });
    const conversation = await conversationOf(s.conversationId);
    expect(conversation.aiPausedUntil).toBe(FOREVER);
    expect(conversation.aiPauseInfo).toBeUndefined();
  });
});

describe("o que não é resposta humana não pausa", () => {
  const unpaused = async (s: Seed) => expect((await conversationOf(s.conversationId)).aiPausedUntil).toBeUndefined();

  test("saudação automática, histórico, eco de outro app e nota interna", async () => {
    const s = await seed(30);
    await fromPhone(s, GREETING, { metadata: { autoReply: true } });
    await fromPhone(s, REPLY, { metadata: { importedFromHistory: true } });
    await fromPhone(s, REPLY, { metadata: { viaApp: "other" } });
    await fromPhone(s, REPLY, { metadata: { viaApp: "page_inbox" } });
    await fromApp(s, "nota", true);
    await unpaused(s);
  });

  test("grupo", async () => {
    const s = await seed(30);
    const result = await t.run(async (ctx) => {
      const conversation = (await ctx.db.get(s.conversationId))!;
      return await noteHumanReply(ctx, { conversation: { ...conversation, kind: "group" }, via: "app", at: Date.now() });
    });
    expect(result).toEqual({ held: false, reason: "not_eligible" });
    await unpaused(s);
  });

  test("contato que não é cliente", async () => {
    const s = await seed(30);
    await t.run(async (ctx) => ctx.db.patch(s.contactId, { relation: "supplier" }));
    await fromPhone(s);
    await unpaused(s);
  });

  test("texto já reconhecido como automático, em qualquer momento", async () => {
    const s = await seed(30);
    await fromPhone(s, GREETING, { metadata: { autoReply: true } });
    const known = await autoTexts();
    expect(known).toHaveLength(1);
    expect(JSON.stringify(known)).not.toContain("Recebemos");
    vi.setSystemTime(NOW + HOUR);
    await fromPhone(s, `  ${GREETING}  `);
    await unpaused(s);
    await fromPhone(s, REPLY);
    expect((await conversationOf(s.conversationId)).aiPausedUntil).toBe(NOW + HOUR + 30 * MIN);
  });

  test("saída do CRM sem externalId = pode ser o eco dela", async () => {
    const s = await seed(30);
    const pendingId = await t.run(async (ctx) =>
      // leadContact: none (teste)
      ctx.db.insert("messages", {
        organizationId: s.organizationId, conversationId: s.conversationId, leadId: s.leadId, direction: "outbound",
        senderId: s.agentId, senderType: "ai", content: REPLY, contentType: "text", isInternal: false, createdAt: Date.now() - 30_000,
      })
    );
    await fromPhone(s);
    await unpaused(s);
    await t.run(async (ctx) => ctx.db.patch(pendingId, { externalId: "wamid.confirmada" }));
    await fromPhone(s);
    expect((await conversationOf(s.conversationId)).aiPausedUntil).toBe(NOW + 30 * MIN);
  });

  test("webhook atrasado não grava pausa vencida", async () => {
    const s = await seed(15);
    await fromPhone(s, REPLY, { sentAt: NOW - 16 * MIN });
    await unpaused(s);
  });

  test("até devolver não nasce de mensagem velha", async () => {
    const s = await seed("until_returned");
    await fromPhone(s, REPLY, { sentAt: NOW - 3 * HOUR });
    await unpaused(s);
  });

  test("mensagem anterior a 'Devolver à IA' não pausa de novo", async () => {
    const s = await seed("until_returned");
    await t.run(async (ctx) => ctx.db.patch(s.conversationId, { aiResumedAt: Date.now() - MIN }));
    await fromPhone(s, REPLY, { sentAt: NOW - 2 * MIN });
    await unpaused(s);
  });
});

test("claim pula o item em debounce com ia_pausada", async () => {
  const s = await seed(30);
  const messageId = await t.run(async (ctx) => {
    await ctx.db.patch(s.conversationId, { lastInboundAt: Date.now() });
    // leadContact: none (teste)
    return await ctx.db.insert("messages", {
      organizationId: s.organizationId, conversationId: s.conversationId, leadId: s.leadId, direction: "inbound",
      senderType: "contact", content: "tem horário amanhã?", contentType: "text", isInternal: false, createdAt: Date.now(),
    });
  });
  await t.mutation(internal.attendant.internalEnqueueFromInbound, { messageId });
  const [item] = await t.run(async (ctx) => await ctx.db.query("aiReplyQueue").collect());
  expect(item.status).toBe("pending");
  // Fora da janela de resposta automática (−2 s a +5 s da mensagem do cliente).
  vi.setSystemTime(NOW + 10_000);
  await fromPhone(s);
  vi.setSystemTime(Math.max(item.nextAttemptAt, NOW + 10_000) + 1_000);
  const claim = await t.mutation(internal.attendant.internalClaimForProcessing, { queueItemId: item._id, runId: "run-hold" });
  expect(claim).toMatchObject({ kind: "skip", reason: "ia_pausada" });
});

describe("agente de fora", () => {
  test("recebe 409 human_owns_conversation com heldUntil; vencida a espera, volta à guarda de sempre", async () => {
    const s = await seed(30);
    await fromPhone(s);
    const res = await rest(AI_KEY, "/conversations/send", { conversationId: s.conversationId, content: "oi" });
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({
      code: "human_owns_conversation",
      humanReplied: true,
      heldUntil: NOW + 30 * MIN,
      retryAfterSeconds: 1800,
      ownerMemberId: null,
      nextStep: HUMAN_REPLY_HOLD_NEXT_STEP.timed,
    });
    vi.setSystemTime(NOW + 31 * MIN);
    const after = await rest(AI_KEY, "/conversations/send", { conversationId: s.conversationId, content: "oi" });
    expect(after.json.code).toBe("native_ai_active");
  });

  test("até devolver: sem prazo no corpo, e a pessoa do lead aparece como dona", async () => {
    const s = await seed("until_returned");
    await t.run(async (ctx) => ctx.db.patch(s.leadId, { assignedTo: s.humanId }));
    await fromPhone(s);
    const res = await rest(AI_KEY, "/conversations/send", { conversationId: s.conversationId, content: "oi" });
    expect(res.json).toMatchObject({ humanReplied: true, heldUntil: null, ownerMemberId: s.humanId, nextStep: HUMAN_REPLY_HOLD_NEXT_STEP.untilReturned });
    expect(res.json.retryAfterSeconds).toBeUndefined();
  });

  test("não desfaz a espera por ai-pause, em nenhum sentido", async () => {
    const s = await seed(30);
    await fromPhone(s);
    for (const paused of [true, false]) {
      const res = await rest(AI_KEY, "/conversations/ai-pause", { conversationId: s.conversationId, paused });
      expect(res.status).toBe(409);
      expect(res.json.humanReplied).toBe(true);
    }
    const conversation = await conversationOf(s.conversationId);
    expect(conversation.aiPausedUntil).toBe(NOW + 30 * MIN);
    expect(conversation.aiPauseInfo?.source).toBe("human_reply");
    expect(conversation.aiPausedByAgentId).toBeUndefined();
  });

  test("chave de pessoa retoma a espera pela REST", async () => {
    const s = await seed(30);
    await fromPhone(s);
    const res = await rest(PERSON_KEY, "/conversations/ai-pause", { conversationId: s.conversationId, paused: false });
    expect(res.json).toMatchObject({ success: true, changed: true });
    const conversation = await conversationOf(s.conversationId);
    expect(conversation.aiPausedUntil).toBeUndefined();
    expect(conversation.aiPauseInfo).toBeUndefined();
  });

  test("outra conversa do mesmo lead e a 1ª mensagem do /start são recusadas", async () => {
    const s = await seed(30);
    await fromPhone(s);
    const otherId = await addConversation(s);
    const res = await rest(AI_KEY, "/conversations/send", { conversationId: otherId, content: "oi" });
    expect(res.json).toMatchObject({ code: "human_owns_conversation", humanReplied: true });
    const error = await t
      .run(async (ctx) =>
        assertAgentContactGuard(ctx, { conversation: (await ctx.db.get(otherId))!, member: (await ctx.db.get(s.externalAiId))! })
      )
      .then(() => null, (e: unknown) => parseSendGuardError(convexErrorText(e)));
    expect(error).toMatchObject({ humanReplied: true, heldUntil: NOW + 30 * MIN });
  });

  test("não arquiva a conversa em espera", async () => {
    const s = await seed(30);
    await fromPhone(s);
    const res = await rest(AI_KEY, "/conversations/archive", { conversationId: s.conversationId });
    expect(res.status).toBe(409);
    expect((await conversationOf(s.conversationId)).archivedAt).toBeUndefined();
  });

  test("não aceita repasse que outro agente lhe dirigiu durante a espera", async () => {
    const s = await seed(30);
    await fromPhone(s);
    const handoffId = await t.mutation(internal.handoffs.internalRequestHandoff, {
      leadId: s.leadId, conversationId: s.conversationId, reason: "ajuda", suggestedActions: [],
      teamMemberId: s.agentId, toMemberId: s.externalAiId, origin: "human",
    });
    const res = await rest(AI_KEY, "/handoffs/accept", { handoffId });
    expect(res.status).toBe(409);
    expect((await conversationOf(s.conversationId)).aiPauseInfo?.source).toBe("human_reply");
  });

  test("ai-state reflete a espera e a origem", async () => {
    const s = await seed(30);
    const before = await rest(AI_KEY, `/conversations/ai-state?conversationId=${s.conversationId}`);
    expect(before.json).toMatchObject({ mode: "auto", paused: false, pauseSource: null });
    await fromPhone(s);
    const held = await rest(AI_KEY, `/conversations/ai-state?conversationId=${s.conversationId}`);
    expect(held.json).toMatchObject({ mode: "off", paused: true, aiPausedUntil: NOW + 30 * MIN, pauseSource: "human_reply" });
    vi.setSystemTime(NOW + 31 * MIN);
    const after = await rest(AI_KEY, `/conversations/ai-state?conversationId=${s.conversationId}`);
    expect(after.json).toMatchObject({ mode: "auto", paused: false, pauseSource: null });
  });
});

describe("configuração", () => {
  test("grava, lê, valida e 'não esperar' apaga o campo", async () => {
    const s = await seed();
    const as = asUser(s);
    const read = async () => (await as.query(api.aiSettings.getAiStatus, { organizationId: s.organizationId })).humanHold;
    expect(await read()).toBeNull();
    for (const replyHoldMinutes of [15, 30, 60, 120, "until_returned"] as const) {
      await as.mutation(api.aiSettings.setHumanHold, { organizationId: s.organizationId, replyHoldMinutes });
      expect(await read()).toEqual({ replyHoldMinutes });
    }
    await expect(as.mutation(api.aiSettings.setHumanHold, { organizationId: s.organizationId, replyHoldMinutes: 45 })).rejects.toThrow(/Espera inválida/);
    await as.mutation(api.aiSettings.setHumanHold, { organizationId: s.organizationId, replyHoldMinutes: null });
    expect(await read()).toBeNull();
    const org = await t.run(async (ctx) => (await ctx.db.get(s.organizationId))!);
    expect(org.settings.aiConfig).not.toHaveProperty("humanHold");
    expect(org.settings.aiConfig?.enabled).toBe(true);
  });

  test("exige settings:manage", async () => {
    const s = await seed();
    await t.run(async (ctx) => ctx.db.patch(s.humanId, { role: "agent" }));
    await expect(
      asUser(s).mutation(api.aiSettings.setHumanHold, { organizationId: s.organizationId, replyHoldMinutes: 30 })
    ).rejects.toThrow();
  });
});
