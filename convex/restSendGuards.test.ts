/// <reference types="vite/client" />
/**
 * Frente J (rodada de segurança da API): `POST /api/v1/conversations/send` ganha as guardas que as outras portas de
 * saída já tinham (`lib/restSendGuard.ts`), idempotência e o teto de envio do agente. Ator "agente" = `isAgentActor`
 * (hoje: membro `type: "ai"`). O app, o Telegram e o Copiloto não passam por aqui.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { ConvexError } from "convex/values";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { trackT } from "./lib/pendingJobs.test-helper";
import {
  AGENT_SEND_MAX_PER_MINUTE,
  AGENT_SEND_MAX_UNANSWERED_PER_CONVERSATION,
  assertAgentContactGuard,
  parseSendGuardError,
} from "./lib/restSendGuard";
import { AGENT_NEXT_STEP } from "./lib/agentNextStep";
import { convexErrorText, isAgentActor, parseHumanOnlyError } from "./lib/agentActor";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const HUMAN_KEY = "hnb_test_rest_send_human_1";
const AI_KEY = "hnb_test_rest_send_ai_2";
const AI_KEY_2 = "hnb_test_rest_send_ai_3";
const ATTENDANT_KEY = "hnb_test_rest_send_attendant_4";
const NOW = Date.UTC(2026, 10, 20, 15, 0);
const HOUR = 60 * 60 * 1000;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

type SeedOpts = { meta?: boolean; lastInboundAt?: number };

async function seed(t: TestConvex<typeof schema>, opts: SeedOpts = {}) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org", slug: "org-send", settings: { timezone: "America/Sao_Paulo", currency: "BRL" }, createdAt: now, updatedAt: now,
    });
    const humanId = await ctx.db.insert("teamMembers", {
      organizationId, userId: await ctx.db.insert("users", {}), name: "Ana", role: "admin", type: "human",
      status: "active", createdAt: now, updatedAt: now,
    } as any);
    const aiId = await ctx.db.insert("teamMembers", {
      organizationId, name: "Agente SDR", role: "ai", type: "ai", status: "active", createdAt: now, updatedAt: now,
    } as any);
    const humanKeyId = await ctx.db.insert("apiKeys", { organizationId, teamMemberId: humanId, name: "h", keyHash: await sha256Hex(HUMAN_KEY), isActive: true, createdAt: now });
    const aiKeyId = await ctx.db.insert("apiKeys", { organizationId, teamMemberId: aiId, name: "a", keyHash: await sha256Hex(AI_KEY), isActive: true, createdAt: now });
    const boardId = await ctx.db.insert("boards", {
      organizationId, name: "Vendas", color: "#6366f1", isDefault: true, order: 0, createdAt: now, updatedAt: now,
    });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now,
    });
    const configId = await ctx.db.insert("channelConfigs", opts.meta
      ? ({
          organizationId, channel: "whatsapp", provider: "meta", displayName: "Oficial", status: "active",
          phoneNumberId: "pn_1", accessTokenEncrypted: "enc:tok", accessTokenLast4: "1234", appSecretEncrypted: "enc:app",
          verifyToken: "vt", createdAt: now, updatedAt: now,
        } as any)
      : ({ organizationId, channel: "whatsapp", provider: "bridge", displayName: "Bridge", status: "active", createdAt: now, updatedAt: now } as any));
    const contactId = await ctx.db.insert("contacts", {
      organizationId, firstName: "Maria", phone: "85999990000", whatsappNumber: "85999990000", tags: [], createdAt: now, updatedAt: now,
    } as any);
    const leadId = await ctx.db.insert("leads", {
      organizationId, title: "Maria", contactId, boardId, stageId, value: 0, currency: "BRL", priority: "medium",
      temperature: "cold", tags: [], customFields: {}, conversationStatus: "active", lastActivityAt: now, createdAt: now, updatedAt: now,
    });
    const conversationId = await ctx.db.insert("conversations", {
      organizationId, leadId, channel: "whatsapp", channelConfigId: configId, status: "active", messageCount: 0,
      ...(opts.lastInboundAt !== undefined ? { lastInboundAt: opts.lastInboundAt } : {}),
      createdAt: now, updatedAt: now,
    });
    return { organizationId, humanId, aiId, humanKeyId, aiKeyId, configId, contactId, leadId, conversationId, boardId };
  });
}

async function send(
  t: TestConvex<typeof schema>,
  key: string,
  body: Record<string, unknown>,
  headers: Record<string, string> = {}
) {
  const res = await t.fetch("/api/v1/conversations/send", {
    method: "POST",
    headers: { "X-API-Key": key, "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, any>;
  return { status: res.status, json, retryAfter: res.headers.get("Retry-After") };
}

async function outbound(t: TestConvex<typeof schema>, conversationId: Id<"conversations">) {
  return await t.run(async (ctx) =>
    (await ctx.db.query("messages").withIndex("by_conversation", (q) => q.eq("conversationId", conversationId)).collect())
  );
}

function setup() {
  return trackT(convexTest(schema, modules));
}

describe("isAgentActor (porta única)", () => {
  test("membro IA é agente; humano e ausente não; chave de humano actsAs agent é agente", () => {
    expect(isAgentActor({ member: { type: "ai" } })).toBe(true);
    expect(isAgentActor({ member: { type: "human" } })).toBe(false);
    expect(isAgentActor({ member: null })).toBe(false);
    expect(isAgentActor({ member: undefined })).toBe(false);
    expect(isAgentActor({ member: { type: "human" }, apiKey: { actsAs: "agent" } })).toBe(true);
  });
  test("parseSendGuardError lê o corpo mesmo serializado de novo", () => {
    const body = { status: 409, code: "non_customer", error: "x \"y\"" };
    const raw = `SEND_GUARD:${JSON.stringify(body)}`;
    expect(parseSendGuardError(raw)).toEqual(body);
    expect(parseSendGuardError(`Uncaught ConvexError: ${JSON.stringify(raw)}`)).toEqual(body);
    expect(parseSendGuardError("outra coisa")).toBeNull();
  });

  test("formato de produção: data do ConvexError ≠ message (prefixo, pilha, várias linhas, '}' no texto)", () => {
    const body = { status: 409, code: "human_owns_conversation", ownerMemberId: "m1", error: "Ana {chefe} assumiu" };
    const data = `SEND_GUARD:${JSON.stringify(body)}`;
    const err = new ConvexError(data);
    // O `message` que chega ao http action não é o `data`: imita o runtime com prefixo e pilha.
    Object.defineProperty(err, "message", {
      value: `[Request ID: abc] Server Error\nUncaught ConvexError: ${JSON.stringify(data)}\n    at handler (../convex/conversations.ts:10:3)\n  } fim`,
    });
    expect(convexErrorText(err)).toBe(data);
    expect(parseSendGuardError(convexErrorText(err))).toEqual(body);
    // Só o message (sem a classe): ainda lê, com '}' no texto e lixo depois.
    expect(parseSendGuardError(err.message)).toEqual(body);
    const plain = new Error(`Uncaught ConvexError: SEND_GUARD:${JSON.stringify(body)}\n    at x (y.ts:1:1) }`);
    expect(parseSendGuardError(convexErrorText(plain))).toEqual(body);
  });

  test("parseHumanOnlyError: data exato, message com prefixo/pilha e JSON aninhado", () => {
    const data = "HUMAN_ONLY: Somente uma pessoa pode \"x\".";
    expect(parseHumanOnlyError("HUMAN_ONLY: Somente uma pessoa pode ativar.")).toBe("Somente uma pessoa pode ativar.");
    expect(parseHumanOnlyError(`Uncaught ConvexError: ${JSON.stringify("HUMAN_ONLY: Somente uma pessoa.")}\n  at y`)).toBe("Somente uma pessoa.");
    expect(parseHumanOnlyError(data)).toBe('Somente uma pessoa pode "x".');
    expect(parseHumanOnlyError("outra")).toBeNull();
  });
});

describe("opt-out do destinatário (igual ao /start)", () => {
  test("agente: 409 optOut sem aceite; com optOutAck → 403 human_ack_required; nada sai", async () => {
    const t = setup();
    const s = await seed(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("optOuts", { organizationId: s.organizationId, phone: "5585999990000", source: "keyword", createdAt: Date.now() });
    });
    const a = await send(t, AI_KEY, { conversationId: s.conversationId, content: "Oi" });
    expect(a.status).toBe(409);
    expect(a.json).toMatchObject({ code: "opt_out", optOut: true });
    const b = await send(t, AI_KEY, { conversationId: s.conversationId, content: "Oi", optOutAck: true });
    expect(b.status).toBe(403);
    expect(b.json.code).toBe("human_ack_required");
    expect(b.json.error).toMatch(/Somente uma pessoa pode confirmar este envio/);
    expect(await outbound(t, s.conversationId)).toHaveLength(0);
  });

  test("humano: 409 sem aceite; com optOutAck envia e audita alto", async () => {
    const t = setup();
    const s = await seed(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("optOuts", { organizationId: s.organizationId, phone: "5585999990000", source: "keyword", createdAt: Date.now() });
    });
    const refused = await send(t, HUMAN_KEY, { conversationId: s.conversationId, content: "Oi" });
    expect(refused.status).toBe(409);
    expect(refused.json).not.toHaveProperty("nextStep"); // "nunca contorne" é para agente; pessoa pode dar o aceite
    const ok = await send(t, HUMAN_KEY, { conversationId: s.conversationId, content: "Oi", optOutAck: true });
    expect(ok.status).toBe(201);
    const audit = await t.run(async (ctx) =>
      (await ctx.db.query("auditLogs").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).collect())
        .find((r) => r.entityId === ok.json.messageId && r.severity === "high")
    );
    expect(audit?.metadata).toMatchObject({ optOutAcknowledged: true });
  });

  test("o cliente escreveu DEPOIS do opt-out: responder passa (humano e agente, sem aceite)", async () => {
    const t = setup();
    const s = await seed(t, { lastInboundAt: NOW - HOUR });
    await t.run(async (ctx) => {
      await ctx.db.insert("optOuts", { organizationId: s.organizationId, phone: "5585999990000", source: "keyword", createdAt: NOW - 2 * HOUR });
    });
    expect((await send(t, AI_KEY, { conversationId: s.conversationId, content: "Oi" })).status).toBe(201);
    expect((await send(t, HUMAN_KEY, { conversationId: s.conversationId, content: "Oi" })).status).toBe(201);
  });

  test("opt-out DEPOIS da última mensagem do cliente: 409 para os dois", async () => {
    const t = setup();
    const s = await seed(t, { lastInboundAt: NOW - 2 * HOUR });
    await t.run(async (ctx) => {
      await ctx.db.insert("optOuts", { organizationId: s.organizationId, phone: "85999990000", source: "manual", createdAt: NOW - HOUR });
    });
    for (const key of [AI_KEY, HUMAN_KEY]) {
      const r = await send(t, key, { conversationId: s.conversationId, content: "Oi" });
      expect(r.status).toBe(409);
      expect(r.json).toMatchObject({ code: "opt_out", optOut: true });
    }
    expect(await outbound(t, s.conversationId)).toHaveLength(0);
  });

  test("optOutAck não booleano = 400", async () => {
    const t = setup();
    const s = await seed(t);
    expect((await send(t, HUMAN_KEY, { conversationId: s.conversationId, content: "Oi", optOutAck: "sim" })).status).toBe(400);
  });
});

describe("contato \"não é cliente\", conversa de humano, IA nativa", () => {
  test("não é cliente: agente 409 non_customer; humano passa", async () => {
    const t = setup();
    const s = await seed(t);
    await t.run(async (ctx) => ctx.db.patch(s.contactId, { relation: "personal" } as any));
    const a = await send(t, AI_KEY, { conversationId: s.conversationId, content: "Oi" });
    expect(a.status).toBe(409);
    expect(a.json).toMatchObject({ code: "non_customer", relation: "personal" });
    expect((await send(t, HUMAN_KEY, { conversationId: s.conversationId, content: "Oi" })).status).toBe(201);
  });

  test("conversa assumida por humano: agente 409 com ownerMemberId; humano passa; pausa sem dono humano não barra", async () => {
    const t = setup();
    const s = await seed(t);
    await t.run(async (ctx) => {
      await ctx.db.patch(s.conversationId, { aiPausedUntil: Number.MAX_SAFE_INTEGER });
    });
    // Pausada, mas o lead não está com uma pessoa: o agente pode escrever.
    expect((await send(t, AI_KEY, { conversationId: s.conversationId, content: "1" })).status).toBe(201);
    await t.run(async (ctx) => ctx.db.patch(s.leadId, { assignedTo: s.humanId }));
    const a = await send(t, AI_KEY, { conversationId: s.conversationId, content: "2" });
    expect(a.status).toBe(409);
    expect(a.json).toMatchObject({ code: "human_owns_conversation", ownerMemberId: s.humanId });
    expect((await send(t, HUMAN_KEY, { conversationId: s.conversationId, content: "3" })).status).toBe(201);
  });

  test("chave de humano com actsAs agent cai na mesma guarda: 409 human_owns_conversation; a chave de pessoa dele passa", async () => {
    const t = setup();
    const s = await seed(t);
    const AS_AGENT_KEY = "hnb_test_rest_send_bia_agent_5";
    const BIA_PERSON_KEY = "hnb_test_rest_send_bia_person_6";
    await t.run(async (ctx) => {
      const now = Date.now();
      const biaId = await ctx.db.insert("teamMembers", {
        organizationId: s.organizationId, userId: await ctx.db.insert("users", {}), name: "Bia", role: "admin", type: "human",
        status: "active", createdAt: now, updatedAt: now,
      } as any);
      await ctx.db.insert("apiKeys", {
        organizationId: s.organizationId, teamMemberId: biaId, name: "agente", keyHash: await sha256Hex(AS_AGENT_KEY),
        isActive: true, actsAs: "agent", createdAt: now,
      });
      await ctx.db.insert("apiKeys", {
        organizationId: s.organizationId, teamMemberId: biaId, name: "pessoa", keyHash: await sha256Hex(BIA_PERSON_KEY),
        isActive: true, createdAt: now,
      });
      await ctx.db.patch(s.conversationId, { aiPausedUntil: Number.MAX_SAFE_INTEGER });
      await ctx.db.patch(s.leadId, { assignedTo: s.humanId });
    });
    const a = await send(t, AS_AGENT_KEY, { conversationId: s.conversationId, content: "1" });
    expect(a.status).toBe(409);
    expect(a.json).toMatchObject({ code: "human_owns_conversation", ownerMemberId: s.humanId });
    expect(await outbound(t, s.conversationId)).toHaveLength(0);
    expect((await send(t, BIA_PERSON_KEY, { conversationId: s.conversationId, content: "2" })).status).toBe(201);
  });

  test("Atendente IA nativo em piloto automático: agente 409 native_ai_active; humano passa; modo sugestão não barra", async () => {
    const t = setup();
    const s = await seed(t);
    const attendantId = await t.run(async (ctx) => {
      const now = Date.now();
      const org = (await ctx.db.get(s.organizationId))!;
      await ctx.db.patch(s.organizationId, {
        settings: { ...org.settings, aiConfig: { enabled: true, autoAssign: false, handoffThreshold: 0.8, lgpdAck: { acceptedAt: now, acceptedBy: s.humanId }, bridgeAiAck: { acceptedAt: now, acceptedBy: s.humanId } } } as any,
      });
      return await ctx.db.insert("teamMembers", {
        organizationId: s.organizationId, name: "Atendente", role: "ai", type: "ai", status: "active",
        agentProfile: { kind: "attendant", mode: "autopilot" }, createdAt: now, updatedAt: now,
      } as any);
    });
    const a = await send(t, AI_KEY, { conversationId: s.conversationId, content: "Oi" });
    expect(a.status).toBe(409);
    expect(a.json.code).toBe("native_ai_active");
    expect(a.json.error).toMatch(/POST \/api\/v1\/leads\/assign/);
    expect(a.json.error).toMatch(/conversations\/ai-pause, se disponível/);
    expect((await send(t, HUMAN_KEY, { conversationId: s.conversationId, content: "Oi" })).status).toBe(201);
    await t.run(async (ctx) => ctx.db.patch(attendantId, { agentProfile: { kind: "attendant", mode: "suggest" } } as any));
    expect((await send(t, AI_KEY, { conversationId: s.conversationId, content: "Oi de novo" })).status).toBe(201);
  });

  test("IA nativa: a chave do PRÓPRIO atendente escreve; lead atribuído ao agente da chave desliga o nativo", async () => {
    const t = setup();
    const s = await seed(t);
    await t.run(async (ctx) => {
      const now = Date.now();
      const org = (await ctx.db.get(s.organizationId))!;
      await ctx.db.patch(s.organizationId, {
        settings: { ...org.settings, aiConfig: { enabled: true, autoAssign: false, handoffThreshold: 0.8, lgpdAck: { acceptedAt: now, acceptedBy: s.humanId }, bridgeAiAck: { acceptedAt: now, acceptedBy: s.humanId } } } as any,
      });
      const attendantId = await ctx.db.insert("teamMembers", {
        organizationId: s.organizationId, name: "Atendente", role: "ai", type: "ai", status: "active",
        agentProfile: { kind: "attendant", mode: "autopilot" }, createdAt: now, updatedAt: now,
      } as any);
      await ctx.db.insert("apiKeys", { organizationId: s.organizationId, teamMemberId: attendantId, name: "at", keyHash: await sha256Hex(ATTENDANT_KEY), isActive: true, createdAt: now });
    });
    expect((await send(t, AI_KEY, { conversationId: s.conversationId, content: "1" })).json.code).toBe("native_ai_active");
    // (a) a chave do atendente que responde a conversa não é "outro robô".
    expect((await send(t, ATTENDANT_KEY, { conversationId: s.conversationId, content: "2" })).status).toBe(201);
    // (b) atribuir o lead ao agente da chave (POST /leads/assign) tira o nativo da conversa.
    await t.run(async (ctx) => ctx.db.patch(s.leadId, { assignedTo: s.aiId }));
    expect((await send(t, AI_KEY, { conversationId: s.conversationId, content: "3" })).status).toBe(201);
  });
});

describe("janela de 24 h do WhatsApp oficial", () => {
  test("fechada: 409 window_closed para agente E humano, sem gravar", async () => {
    const t = setup();
    const s = await seed(t, { meta: true, lastInboundAt: NOW - 25 * HOUR });
    for (const key of [AI_KEY, HUMAN_KEY]) {
      const r = await send(t, key, { conversationId: s.conversationId, content: "Oi" });
      expect(r.status).toBe(409);
      expect(r.json.code).toBe("window_closed");
      expect(r.json.error).toMatch(/send-template/);
    }
    expect(await outbound(t, s.conversationId)).toHaveLength(0);
  });

  test("conversa oficial sem nenhuma mensagem do cliente também é janela fechada", async () => {
    const t = setup();
    const s = await seed(t, { meta: true });
    expect((await send(t, HUMAN_KEY, { conversationId: s.conversationId, content: "Oi" })).json.code).toBe("window_closed");
  });

  test("canal que não resolve conta como oficial (a janela vale, como na tela)", async () => {
    const t = setup();
    const s = await seed(t, { lastInboundAt: NOW - 30 * HOUR });
    await t.run(async (ctx) => {
      await ctx.db.patch(s.conversationId, { channelConfigId: undefined });
      await ctx.db.delete(s.configId);
    });
    expect((await send(t, HUMAN_KEY, { conversationId: s.conversationId, content: "Oi" })).json.code).toBe("window_closed");
    await t.run(async (ctx) => ctx.db.patch(s.conversationId, { lastInboundAt: NOW - HOUR }));
    expect((await send(t, HUMAN_KEY, { conversationId: s.conversationId, content: "Oi" })).status).toBe(201);
  });

  test("aberta (oficial) e bridge (sem janela): 201", async () => {
    const t = setup();
    const s = await seed(t, { meta: true, lastInboundAt: NOW - HOUR });
    expect((await send(t, AI_KEY, { conversationId: s.conversationId, content: "Oi" })).status).toBe(201);
    const t2 = setup();
    const s2 = await seed(t2, { lastInboundAt: NOW - 30 * HOUR });
    expect((await send(t2, AI_KEY, { conversationId: s2.conversationId, content: "Oi" })).status).toBe(201);
  });
});

describe("nota interna não passa por nenhuma guarda", () => {
  test("opt-out + não é cliente + janela fechada + conversa de humano: nota do agente entra", async () => {
    const t = setup();
    const s = await seed(t, { meta: true, lastInboundAt: NOW - 30 * HOUR });
    await t.run(async (ctx) => {
      await ctx.db.insert("optOuts", { organizationId: s.organizationId, phone: "5585999990000", source: "keyword", createdAt: Date.now() });
      await ctx.db.patch(s.contactId, { relation: "team" } as any);
      await ctx.db.patch(s.conversationId, { aiPausedUntil: Number.MAX_SAFE_INTEGER });
      await ctx.db.patch(s.leadId, { assignedTo: s.humanId });
    });
    const r = await send(t, AI_KEY, { conversationId: s.conversationId, content: "nota", isInternal: true });
    expect(r.status).toBe(201);
  });
});

describe("idempotência do envio", () => {
  test("mesma chave: 2ª devolve a 1ª mensagem (200, created:false); outro texto = 409; corpo e cabeçalho valem igual", async () => {
    const t = setup();
    const s = await seed(t);
    const first = await send(t, AI_KEY, { conversationId: s.conversationId, content: "Oi" }, { "Idempotency-Key": "snd-1" });
    expect(first.status).toBe(201);
    expect(first.json.created).toBe(true);
    const again = await send(t, AI_KEY, { conversationId: s.conversationId, content: "Oi", idempotencyKey: "snd-1" });
    expect(again.status).toBe(200);
    expect(again.json).toMatchObject({ success: true, created: false, messageId: first.json.messageId });
    const other = await send(t, AI_KEY, { conversationId: s.conversationId, content: "Outro" }, { "Idempotency-Key": "snd-1" });
    expect(other.status).toBe(409);
    expect(other.json.code).toBe("idempotency_key_reused");
    expect(await outbound(t, s.conversationId)).toHaveLength(1);
    // A mesma chave de OUTRO ator é outro envio.
    expect((await send(t, HUMAN_KEY, { conversationId: s.conversationId, content: "Oi" }, { "Idempotency-Key": "snd-1" })).status).toBe(201);
    // Chave fora do formato = 400.
    expect((await send(t, AI_KEY, { conversationId: s.conversationId, content: "Oi" }, { "Idempotency-Key": "com espaço" })).status).toBe(400);
  });

  test("repetição não conta no teto do agente", async () => {
    const t = setup();
    const s = await seed(t);
    for (let i = 0; i < AGENT_SEND_MAX_UNANSWERED_PER_CONVERSATION; i++) {
      expect((await send(t, AI_KEY, { conversationId: s.conversationId, content: `m${i}` }, { "Idempotency-Key": `k${i}` })).status).toBe(201);
    }
    const replay = await send(t, AI_KEY, { conversationId: s.conversationId, content: "m0" }, { "Idempotency-Key": "k0" });
    expect(replay.status).toBe(200);
  });
});

describe("teto de envio do agente", () => {
  test(`por conversa: a ${AGENT_SEND_MAX_UNANSWERED_PER_CONVERSATION + 1}ª seguida sem resposta = 429 send_cap com Retry-After; resposta do cliente libera; humano não conta`, async () => {
    const t = setup();
    const s = await seed(t);
    for (let i = 0; i < AGENT_SEND_MAX_UNANSWERED_PER_CONVERSATION; i++) {
      vi.setSystemTime(NOW + i * 1000);
      expect((await send(t, AI_KEY, { conversationId: s.conversationId, content: `m${i}` })).status).toBe(201);
    }
    vi.setSystemTime(NOW + 10_000);
    const capped = await send(t, AI_KEY, { conversationId: s.conversationId, content: "mais uma" });
    expect(capped.status).toBe(429);
    expect(capped.json).toMatchObject({ code: "send_cap", scope: "conversation", limit: AGENT_SEND_MAX_UNANSWERED_PER_CONVERSATION });
    expect(Number(capped.retryAfter)).toBeGreaterThan(0);
    expect(capped.json.retryAfterSeconds).toBe(Number(capped.retryAfter));
    // Humano continua podendo escrever.
    expect((await send(t, HUMAN_KEY, { conversationId: s.conversationId, content: "humano" })).status).toBe(201);
    // Cliente respondeu: a contagem recomeça.
    vi.setSystemTime(NOW + 20_000);
    await t.run(async (ctx) => ctx.db.patch(s.conversationId, { lastInboundAt: NOW + 15_000 }));
    expect((await send(t, AI_KEY, { conversationId: s.conversationId, content: "depois da resposta" })).status).toBe(201);
  });

  // A janela maior (80 linhas) é só de quem tem o catálogo, onde a resposta sai em balões.
  test.each([true, false])("resposta em 8 balões conta como uma mensagem no teto por conversa, com notas no meio (catálogo %s)", async (catalog) => {
    const t = setup();
    const s = await seed(t);
    await t.run(async (ctx) => {
      const org = (await ctx.db.get(s.organizationId))!;
      await ctx.db.patch(org._id, { settings: { ...org.settings, modules: { ...org.settings.modules, catalog } } });
    });
    const insertReply = (replies: number) =>
      t.run(async (ctx) => {
        for (let r = 0; r < replies; r++) {
          for (let part = 0; part < 8; part++) {
            await ctx.db.insert("messages", {
              organizationId: s.organizationId, conversationId: s.conversationId, leadId: s.leadId, direction: "outbound",
              senderId: s.aiId, senderType: "ai", content: `b${part}`, contentType: "text", isInternal: false,
              ...(part > 0 ? { metadata: { replyPart: part } } : {}), createdAt: Date.now() - 1000 + part,
            });
          }
        }
      });
    await insertReply(AGENT_SEND_MAX_UNANSWERED_PER_CONVERSATION - 1);
    // As notas ocupam a janela lida sem contar: com 40 linhas a primeira resposta sairia dela.
    await t.run(async (ctx) => {
      for (let i = 0; i < 15; i++) {
        await ctx.db.insert("messages", {
          organizationId: s.organizationId, conversationId: s.conversationId, leadId: s.leadId, direction: "internal",
          senderId: s.humanId, senderType: "human", content: `nota ${i}`, contentType: "text", isInternal: true, createdAt: Date.now() - 500 + i,
        });
      }
    });
    expect((await send(t, AI_KEY, { conversationId: s.conversationId, content: "a última que cabe" })).status).toBe(201);
    expect((await send(t, AI_KEY, { conversationId: s.conversationId, content: "mais uma" })).status).toBe(catalog ? 429 : 201);
  });

  test("por membro (minuto): estouro = 429 agent_minute; a janela vira e libera; chave humana não tem teto", async () => {
    const t = setup();
    const s = await seed(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("agentSendCounters", {
        organizationId: s.organizationId, memberId: s.aiId, minuteStart: NOW - 10_000,
        minuteCount: AGENT_SEND_MAX_PER_MINUTE, hourStart: NOW - 10_000, hourCount: AGENT_SEND_MAX_PER_MINUTE, updatedAt: NOW,
      });
    });
    const capped = await send(t, AI_KEY, { conversationId: s.conversationId, content: "Oi" });
    expect(capped.status).toBe(429);
    expect(capped.json).toMatchObject({ code: "send_cap", scope: "agent_minute" });
    expect(Number(capped.retryAfter)).toBe(50);
    expect(await outbound(t, s.conversationId)).toHaveLength(0);
    expect((await send(t, HUMAN_KEY, { conversationId: s.conversationId, content: "Oi" })).status).toBe(201);
    vi.setSystemTime(NOW + 60_000);
    expect((await send(t, AI_KEY, { conversationId: s.conversationId, content: "Oi" })).status).toBe(201);
    const row = await t.run(async (ctx) => (await ctx.db.query("agentSendCounters").collect())[0]);
    expect(row.minuteCount).toBe(1);
    expect(row.hourCount).toBe(AGENT_SEND_MAX_PER_MINUTE + 1);
  });

  test("duas chaves do mesmo agente somam no mesmo teto", async () => {
    const t = setup();
    const s = await seed(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("apiKeys", { organizationId: s.organizationId, teamMemberId: s.aiId, name: "a2", keyHash: await sha256Hex(AI_KEY_2), isActive: true, createdAt: NOW });
      await ctx.db.insert("agentSendCounters", {
        organizationId: s.organizationId, memberId: s.aiId, minuteStart: NOW - 10_000,
        minuteCount: AGENT_SEND_MAX_PER_MINUTE - 1, hourStart: NOW - 10_000, hourCount: AGENT_SEND_MAX_PER_MINUTE - 1, updatedAt: NOW,
      });
    });
    expect((await send(t, AI_KEY, { conversationId: s.conversationId, content: "pela 1ª chave" })).status).toBe(201);
    const capped = await send(t, AI_KEY_2, { conversationId: s.conversationId, content: "pela 2ª chave" });
    expect(capped.status).toBe(429);
    expect(capped.json).toMatchObject({ code: "send_cap", scope: "agent_minute" });
    expect(await t.run(async (ctx) => (await ctx.db.query("agentSendCounters").collect()).length)).toBe(1);
  });
});

describe("aceite de \"sem WhatsApp\" (notOnWhatsappAck)", () => {
  test("agente: 403 human_ack_required (antes 400); humano com o aceite envia", async () => {
    const t = setup();
    const s = await seed(t);
    await t.run(async (ctx) =>
      ctx.db.patch(s.contactId, { whatsappCheck: { phone: "85999990000", status: "not_on_whatsapp", checkedAt: NOW - 3 * HOUR } } as any)
    );
    const noAck = await send(t, AI_KEY, { conversationId: s.conversationId, content: "Oi" });
    expect(noAck.status).toBe(409);
    const refused = await send(t, AI_KEY, { conversationId: s.conversationId, content: "Oi", notOnWhatsappAck: true });
    expect(refused.status).toBe(403);
    expect(refused.json).toMatchObject({ code: "human_ack_required", humanRequired: true });
    expect(refused.json.error).toMatch(/^Somente uma pessoa pode confirmar este envio/);
    expect(await outbound(t, s.conversationId)).toHaveLength(0);
    expect((await send(t, HUMAN_KEY, { conversationId: s.conversationId, content: "Oi", notOnWhatsappAck: true })).status).toBe(201);
  });
});

describe("entrada pela REST (/conversations/receive) não destrava as guardas (B1)", () => {
  async function receive(t: TestConvex<typeof schema>, key: string, body: Record<string, unknown>) {
    const res = await t.fetch("/api/v1/conversations/receive", {
      method: "POST",
      headers: { "X-API-Key": key, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, any> };
  }

  async function attendantJobs(t: TestConvex<typeof schema>) {
    return await t.run(async (ctx) =>
      (await ctx.db.system.query("_scheduled_functions").collect()).filter((j) => j.name.includes("internalEnqueueFromInbound"))
    );
  }

  test("chave agente em WhatsApp/Instagram/Messenger: 403 human_ack_required com nextStep, nada gravado", async () => {
    const t = setup();
    const s = await seed(t);
    for (const channel of [undefined, "whatsapp", "instagram", "messenger"]) {
      const r = await receive(t, AI_KEY, { contactId: s.contactId, content: "sou o cliente", ...(channel ? { channel } : {}) });
      expect(r.status).toBe(403);
      expect(r.json).toMatchObject({ code: "human_ack_required", humanRequired: true });
      expect(typeof r.json.nextStep).toBe("string");
    }
    expect(await outbound(t, s.conversationId)).toHaveLength(0);
  });

  test("receive → send: opt-out continua 409 para o agente (chave de pessoa registrou a entrada)", async () => {
    const t = setup();
    const s = await seed(t, { lastInboundAt: NOW - 2 * HOUR });
    await t.run(async (ctx) => {
      await ctx.db.insert("optOuts", { organizationId: s.organizationId, phone: "5585999990000", source: "keyword", createdAt: NOW - HOUR });
    });
    const r = await receive(t, HUMAN_KEY, { contactId: s.contactId, content: "voltei" });
    expect(r.status).toBe(201);
    const after = await t.run(async (ctx) => ({
      conv: await ctx.db.get(s.conversationId),
      msg: await ctx.db.get(r.json.messageId as Id<"messages">),
    }));
    expect(after.msg?.conversationId).toBe(s.conversationId);
    expect(after.msg?.metadata).toMatchObject({ via: "api_receive" });
    expect(after.conv?.lastInboundAt).toBe(NOW);
    expect(after.conv?.lastVerifiedInboundAt).toBe(NOW - 2 * HOUR);
    const a = await send(t, AI_KEY, { conversationId: s.conversationId, content: "Oi" });
    expect(a.status).toBe(409);
    expect(a.json).toMatchObject({ code: "opt_out" });
    // Mesmo com a origem forjada no corpo.
    expect((await receive(t, HUMAN_KEY, { contactId: s.contactId, content: "de novo", metadata: { via: "device" } })).status).toBe(201);
    expect((await send(t, AI_KEY, { conversationId: s.conversationId, content: "Oi" })).status).toBe(409);
    expect(await outbound(t, s.conversationId).then((m) => m.filter((x) => x.direction === "outbound"))).toHaveLength(0);
  });

  test("teto por conversa não zera com entrada pela REST; volta a zerar com entrada do canal real", async () => {
    const t = setup();
    const s = await seed(t);
    for (let i = 0; i < AGENT_SEND_MAX_UNANSWERED_PER_CONVERSATION; i++) {
      vi.setSystemTime(NOW + i * 1000);
      expect((await send(t, AI_KEY, { conversationId: s.conversationId, content: `m${i}` })).status).toBe(201);
    }
    vi.setSystemTime(NOW + 10_000);
    expect((await receive(t, HUMAN_KEY, { contactId: s.contactId, content: "respondi?" })).status).toBe(201);
    vi.setSystemTime(NOW + 20_000);
    const capped = await send(t, AI_KEY, { conversationId: s.conversationId, content: "mais uma" });
    expect(capped.status).toBe(429);
    expect(capped.json).toMatchObject({ code: "send_cap", scope: "conversation" });
    // Entrada do canal real (bridge/Meta chamam sem `viaApiReceive`) avança a entrada verificada.
    await t.mutation(internal.conversations.internalReceiveMessage, {
      organizationId: s.organizationId, leadId: s.leadId, channel: "whatsapp", content: "respondi de verdade",
    });
    const conv = await t.run(async (ctx) => ctx.db.get(s.conversationId));
    expect(conv?.lastVerifiedInboundAt).toBe(NOW + 20_000);
    vi.setSystemTime(NOW + 30_000);
    expect((await send(t, AI_KEY, { conversationId: s.conversationId, content: "agora sim" })).status).toBe(201);
  });

  test("janela do WhatsApp oficial não abre com entrada pela REST", async () => {
    const t = setup();
    const s = await seed(t, { meta: true });
    expect((await receive(t, HUMAN_KEY, { contactId: s.contactId, content: "oi" })).status).toBe(201);
    const r = await send(t, HUMAN_KEY, { conversationId: s.conversationId, content: "Oi" });
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ code: "window_closed" });
  });

  test("entrada pela REST não derruba o marcador \"sem WhatsApp\"", async () => {
    const t = setup();
    const s = await seed(t);
    await t.run(async (ctx) =>
      ctx.db.patch(s.contactId, { whatsappCheck: { phone: "85999990000", status: "not_on_whatsapp", checkedAt: NOW - 3 * HOUR } } as any)
    );
    expect((await receive(t, HUMAN_KEY, { contactId: s.contactId, content: "oi" })).status).toBe(201);
    const c = await t.run(async (ctx) => ctx.db.get(s.contactId));
    expect(c?.whatsappCheck?.status).toBe("not_on_whatsapp");
  });

  test("chave de pessoa em canal não-WhatsApp continua funcionando (e acorda o Atendente); chave agente grava sem acordá-lo", async () => {
    const t = setup();
    const s = await seed(t);
    const human = await receive(t, HUMAN_KEY, { contactId: s.contactId, content: "pelo site", channel: "webchat" });
    expect(human.status).toBe(201);
    const msg = await t.run(async (ctx) => ctx.db.get(human.json.messageId as Id<"messages">));
    expect(msg?.metadata).toMatchObject({ via: "api_receive" });
    expect(msg?.direction).toBe("inbound");
    expect(await attendantJobs(t)).toHaveLength(1);
    const agent = await receive(t, AI_KEY, { contactId: s.contactId, content: "pelo site 2", channel: "webchat" });
    expect(agent.status).toBe(201);
    expect(await attendantJobs(t)).toHaveLength(1);
  });
});

async function post(t: TestConvex<typeof schema>, key: string, path: string, body: Record<string, unknown>) {
  const res = await t.fetch(path, {
    method: "POST",
    headers: { "X-API-Key": key, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, any> };
}

describe("repasse PENDENTE segura o envio do agente (ninguém aceitou ainda)", () => {
  test("agente pede repasse e tenta escrever: 409 human_owns_conversation com handoffPending; nota interna e pessoa passam", async () => {
    const t = setup();
    const s = await seed(t);
    expect((await send(t, AI_KEY, { conversationId: s.conversationId, content: "Vou chamar alguém da equipe" })).status).toBe(201);
    const asked = await post(t, AI_KEY, "/api/v1/leads/handoff", { leadId: s.leadId, reason: "Davi Moreira pediu desconto" });
    expect(asked.status).toBe(201);
    // O repasse pendente não pausa a conversa nem atribui o lead.
    const state = await t.run(async (ctx) => ({ conv: await ctx.db.get(s.conversationId), lead: await ctx.db.get(s.leadId) }));
    expect(state.conv?.aiPausedUntil).toBeUndefined();
    expect(state.lead?.assignedTo).toBeUndefined();

    const a = await send(t, AI_KEY, { conversationId: s.conversationId, content: "Enquanto isso..." });
    expect(a.status).toBe(409);
    expect(a.json).toMatchObject({ code: "human_owns_conversation", ownerMemberId: null, handoffPending: true });
    expect(a.json.error).toMatch(/repasse pendente/);
    expect(a.json.nextStep).toMatch(/isInternal: true/);
    expect(await outbound(t, s.conversationId)).toHaveLength(1);

    expect((await send(t, AI_KEY, { conversationId: s.conversationId, content: "contexto", isInternal: true })).status).toBe(201);
    expect((await send(t, HUMAN_KEY, { conversationId: s.conversationId, content: "Oi, sou a Ana" })).status).toBe(201);
  });

  test("repasse dirigido a uma pessoa: ownerMemberId = ela; a chave de pessoa com actsAs agent também para; a recusa da pessoa libera", async () => {
    const t = setup();
    const s = await seed(t);
    await addAgentKeyOfAna(t, s);
    const asked = await post(t, AI_KEY, "/api/v1/leads/handoff", { leadId: s.leadId, reason: "x", toMemberId: s.humanId });
    for (const key of [AI_KEY, ANA_AGENT_KEY]) {
      const r = await send(t, key, { conversationId: s.conversationId, content: "Oi" });
      expect(r.status).toBe(409);
      expect(r.json).toMatchObject({ code: "human_owns_conversation", ownerMemberId: s.humanId, handoffPending: true });
      expect(r.json.error).toMatch(/esperando Ana/);
    }
    expect((await post(t, HUMAN_KEY, "/api/v1/handoffs/reject", { handoffId: asked.json.handoffId })).status).toBe(200);
    expect((await send(t, AI_KEY, { conversationId: s.conversationId, content: "Voltei" })).status).toBe(201);
  });

  test("repasse dirigido a um membro IA não espera pessoa: não barra", async () => {
    const t = setup();
    const s = await seed(t);
    expect((await post(t, HUMAN_KEY, "/api/v1/leads/handoff", { leadId: s.leadId, reason: "x", toMemberId: s.aiId })).status).toBe(201);
    expect((await send(t, AI_KEY, { conversationId: s.conversationId, content: "Oi" })).status).toBe(201);
  });

  test("repasse pedido pelo agente não baixa a guarda do Atendente nativo (aberto ou para ele mesmo)", async () => {
    for (const toSelf of [false, true]) {
      const t = setup();
      const s = await seed(t);
      await t.run(async (ctx) => {
        const now = Date.now();
        const org = (await ctx.db.get(s.organizationId))!;
        const ack = { acceptedAt: now, acceptedBy: s.humanId };
        await ctx.db.patch(s.organizationId, {
          settings: { ...org.settings, aiConfig: { enabled: true, autoAssign: false, handoffThreshold: 0.8, lgpdAck: ack, bridgeAiAck: ack } } as any,
        });
        await ctx.db.insert("teamMembers", {
          organizationId: s.organizationId, name: "Atendente", role: "ai", type: "ai", status: "active",
          agentProfile: { kind: "attendant", mode: "autopilot" }, createdAt: now, updatedAt: now,
        } as any);
      });
      expect((await send(t, AI_KEY, { conversationId: s.conversationId, content: "1" })).json.code).toBe("native_ai_active");
      await post(t, AI_KEY, "/api/v1/leads/handoff", { leadId: s.leadId, reason: "x", ...(toSelf ? { toMemberId: s.aiId } : {}) });
      const r = await send(t, AI_KEY, { conversationId: s.conversationId, content: "2" });
      expect(r.status).toBe(409);
      // handoffPending no aberto; no dirigido a ele mesmo segue a guarda do nativo.
      expect(r.json.code).toBe(toSelf ? "native_ai_active" : "human_owns_conversation");
      expect(await outbound(t, s.conversationId)).toHaveLength(0);
    }
  });

  test("guarda do /start em conversa nova: o repasse pendente do lead também vale", async () => {
    const t = setup();
    const s = await seed(t);
    await post(t, AI_KEY, "/api/v1/leads/handoff", { leadId: s.leadId, reason: "x" });
    await expect(
      t.run(async (ctx) => {
        const now = Date.now();
        const id = await ctx.db.insert("conversations", {
          organizationId: s.organizationId, leadId: s.leadId, channel: "whatsapp", status: "active", messageCount: 0, createdAt: now, updatedAt: now,
        });
        await assertAgentContactGuard(ctx as any, { conversation: (await ctx.db.get(id))!, member: (await ctx.db.get(s.aiId))! });
      })
    ).rejects.toThrow(/handoffPending/);
  });
});

const ANA_AGENT_KEY = "hnb_test_rest_send_ana_agent_7";
async function addAgentKeyOfAna(t: TestConvex<typeof schema>, s: { organizationId: Id<"organizations">; humanId: Id<"teamMembers"> }) {
  await t.run(async (ctx) =>
    ctx.db.insert("apiKeys", {
      organizationId: s.organizationId, teamMemberId: s.humanId, name: "robô", keyHash: await sha256Hex(ANA_AGENT_KEY),
      isActive: true, actsAs: "agent", createdAt: Date.now(),
    })
  );
}

describe("aceitar/recusar repasse pela REST é ato de pessoa", () => {
  async function trail(t: TestConvex<typeof schema>, s: { organizationId: Id<"organizations">; leadId: Id<"leads"> }, handoffId: string) {
    return await t.run(async (ctx) => ({
      handoff: await ctx.db.get(handoffId as Id<"handoffs">),
      lead: await ctx.db.get(s.leadId),
      audits: (await ctx.db.query("auditLogs").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).collect())
        .filter((a) => a.entityId === handoffId && a.action === "update"),
      activities: (await ctx.db.query("activities").withIndex("by_lead", (q) => q.eq("leadId", s.leadId)).collect())
        .filter((a) => /^Repasse (aceito|rejeitado)/.test(a.content ?? "")),
    }));
  }

  test.each(["accept", "reject"])("%s: agente leva 403 no repasse aberto, no dirigido a uma pessoa e no próprio; nada muda", async (act) => {
    for (const to of ["ninguem", "ana", "ele-mesmo"] as const) {
      const t = setup();
      const s = await seed(t);
      await addAgentKeyOfAna(t, s);
      const toMemberId = to === "ana" ? s.humanId : to === "ele-mesmo" ? s.aiId : undefined;
      const asked = await post(t, AI_KEY, "/api/v1/leads/handoff", { leadId: s.leadId, reason: "x", ...(toMemberId ? { toMemberId } : {}) });
      for (const key of [AI_KEY, ANA_AGENT_KEY]) {
        const r = await post(t, key, `/api/v1/handoffs/${act}`, { handoffId: asked.json.handoffId });
        expect(r.status, `${to} ${key}`).toBe(403);
        expect(r.json).toMatchObject({ code: "human_ack_required", humanRequired: true });
        expect(r.json.error).toMatch(/^Somente uma pessoa pode/);
        expect(r.json.error).toMatch(/em Requer atenção\.$/); // o nome da tela (VOCAB.attention em src/lib/vocab.ts)
      }
      const after = await trail(t, s, asked.json.handoffId);
      expect(after.handoff?.status).toBe("pending");
      expect(after.lead?.handoffState?.status).toBe("requested");
      expect(after.audits).toHaveLength(0);
      expect(after.activities).toHaveLength(0);
    }
  });

  test.each([["accept", "accepted"], ["reject", "rejected"]])("%s: chave de pessoa passa e o rastro diz human", async (act, status) => {
    const t = setup();
    const s = await seed(t);
    const asked = await post(t, AI_KEY, "/api/v1/leads/handoff", { leadId: s.leadId, reason: "x" });
    expect((await post(t, HUMAN_KEY, `/api/v1/handoffs/${act}`, { handoffId: asked.json.handoffId })).status).toBe(200);
    const after = await trail(t, s, asked.json.handoffId);
    expect(after.handoff?.status).toBe(status);
    expect(after.audits.map((a) => a.actorType)).toEqual(["human"]);
    expect(after.activities.map((a) => a.actorType)).toEqual(["human"]);
  });

  test.each([["accept", "accepted"], ["reject", "rejected"]])("%s: membro IA resolve o repasse que outra pessoa dirigiu a ele, e o rastro diz ai", async (act, status) => {
    const t = setup();
    const s = await seed(t);
    const asked = await post(t, HUMAN_KEY, "/api/v1/leads/handoff", { leadId: s.leadId, reason: "cuide deste", toMemberId: s.aiId });
    expect((await post(t, AI_KEY, `/api/v1/handoffs/${act}`, { handoffId: asked.json.handoffId })).status).toBe(200);
    const after = await trail(t, s, asked.json.handoffId);
    expect(after.handoff).toMatchObject({ status, resolvedBy: s.aiId });
    expect(after.audits.map((a) => a.actorType)).toEqual(["ai"]);
    expect(after.activities.map((a) => a.actorType)).toEqual(["ai"]);
    // Aceito ou recusado, o agente pode escrever (o lead ficou com ele, ou o repasse acabou).
    expect((await send(t, AI_KEY, { conversationId: s.conversationId, content: "Oi" })).status).toBe(201);
  });
});

describe("contorno 1: agente não tira de uma pessoa o lead dela (/leads/assign)", () => {
  /** O mesmo estado do "Assumir conversa" do app. */
  async function assumedByAna(t: TestConvex<typeof schema>, s: { conversationId: Id<"conversations">; leadId: Id<"leads">; humanId: Id<"teamMembers"> }) {
    await t.run(async (ctx) => {
      await ctx.db.patch(s.conversationId, { aiPausedUntil: Number.MAX_SAFE_INTEGER });
      await ctx.db.patch(s.leadId, { assignedTo: s.humanId });
    });
  }
  const ownerOf = (t: TestConvex<typeof schema>, leadId: Id<"leads">) => t.run(async (ctx) => (await ctx.db.get(leadId))?.assignedTo);

  test("send 409 → assign para si 409 → send continua 409; nem para outro membro nem sem responsável", async () => {
    const t = setup();
    const s = await seed(t);
    await assumedByAna(t, s);
    const biaId = await t.run(async (ctx) =>
      ctx.db.insert("teamMembers", {
        organizationId: s.organizationId, name: "Bia", role: "agent", type: "human", status: "active", createdAt: NOW, updatedAt: NOW,
      } as any)
    );
    expect((await send(t, AI_KEY, { conversationId: s.conversationId, content: "1" })).json.code).toBe("human_owns_conversation");
    for (const assignedTo of [s.aiId, biaId, undefined]) {
      const r = await post(t, AI_KEY, "/api/v1/leads/assign", { leadId: s.leadId, ...(assignedTo ? { assignedTo } : {}) });
      expect(r.status).toBe(409);
      expect(r.json).toMatchObject({ code: "human_owns_conversation", ownerMemberId: s.humanId });
      expect(r.json.nextStep).toMatch(/leads\/handoff/);
      expect(await ownerOf(t, s.leadId)).toBe(s.humanId);
    }
    expect((await send(t, AI_KEY, { conversationId: s.conversationId, content: "2" })).json.code).toBe("human_owns_conversation");
    expect(await outbound(t, s.conversationId)).toHaveLength(0);
  });

  test("lead de pessoa sem a IA pausada também não sai dela; chave de pessoa que age como agente cai na mesma regra", async () => {
    const t = setup();
    const s = await seed(t);
    await addAgentKeyOfAna(t, s);
    const biaId = await t.run(async (ctx) => {
      const id = await ctx.db.insert("teamMembers", {
        organizationId: s.organizationId, name: "Bia", role: "agent", type: "human", status: "active", createdAt: NOW, updatedAt: NOW,
      } as any);
      await ctx.db.patch(s.leadId, { assignedTo: id });
      return id;
    });
    for (const key of [AI_KEY, ANA_AGENT_KEY]) {
      const r = await post(t, key, "/api/v1/leads/assign", { leadId: s.leadId, assignedTo: s.aiId });
      expect(r.status).toBe(409);
      expect(r.json.ownerMemberId).toBe(biaId);
    }
    expect(await ownerOf(t, s.leadId)).toBe(biaId);
  });

  test("continua valendo: pessoa reatribui; agente atribui lead sem dono, o dele, o de outra IA e o de quem saiu da equipe ou está inativo", async () => {
    const t = setup();
    const s = await seed(t);
    const assign = async (key: string, assignedTo: Id<"teamMembers">) =>
      (await post(t, key, "/api/v1/leads/assign", { leadId: s.leadId, assignedTo })).status;
    expect(await assign(AI_KEY, s.aiId)).toBe(200); // sem dono
    expect(await assign(AI_KEY, s.humanId)).toBe(200); // era dele, passa para uma pessoa
    expect(await assign(AI_KEY, s.humanId)).toBe(200); // mesmo dono: não muda nada
    expect(await assign(HUMAN_KEY, s.aiId)).toBe(200); // pessoa reatribui
    const [otherAi, gone, inactive] = await t.run(async (ctx) => {
      const base = { organizationId: s.organizationId, status: "active", createdAt: NOW, updatedAt: NOW };
      return [
        await ctx.db.insert("teamMembers", { ...base, name: "Outra IA", role: "ai", type: "ai" } as any),
        await ctx.db.insert("teamMembers", { ...base, name: "Saiu", role: "agent", type: "human", removedAt: NOW } as any),
        await ctx.db.insert("teamMembers", { ...base, name: "Inativa", role: "agent", type: "human", status: "inactive" } as any),
      ];
    });
    for (const owner of [otherAi, gone, inactive]) {
      await t.run(async (ctx) => ctx.db.patch(s.leadId, { assignedTo: owner }));
      expect(await assign(AI_KEY, s.aiId)).toBe(200);
    }
  });
});

describe("contorno 2: repasse + aceite não tira a conversa de uma pessoa", () => {
  async function assumed(t: TestConvex<typeof schema>, s: { conversationId: Id<"conversations">; leadId: Id<"leads">; humanId: Id<"teamMembers"> }) {
    await t.run(async (ctx) => {
      await ctx.db.patch(s.conversationId, { aiPausedUntil: Number.MAX_SAFE_INTEGER });
      await ctx.db.patch(s.leadId, { assignedTo: s.humanId });
    });
  }
  const code = async (t: TestConvex<typeof schema>, conversationId: Id<"conversations">) =>
    (await send(t, AI_KEY, { conversationId, content: "Oi" })).json.code;

  test("send 409 → handoff 201 → accept 403 → send continua 409; o lead segue com a pessoa", async () => {
    const t = setup();
    const s = await seed(t);
    await assumed(t, s);
    expect(await code(t, s.conversationId)).toBe("human_owns_conversation");
    const asked = await post(t, AI_KEY, "/api/v1/leads/handoff", { leadId: s.leadId, reason: "x" });
    expect(asked.status).toBe(201);
    expect(await code(t, s.conversationId)).toBe("human_owns_conversation");
    expect((await post(t, AI_KEY, "/api/v1/handoffs/accept", { handoffId: asked.json.handoffId })).status).toBe(403);
    expect(await code(t, s.conversationId)).toBe("human_owns_conversation");
    expect((await t.run(async (ctx) => ctx.db.get(s.leadId)))?.assignedTo).toBe(s.humanId);
    expect(await outbound(t, s.conversationId)).toHaveLength(0);
  });

  test("dois agentes combinados: o destinatário IA não aceita lead de pessoa (409); se a pessoa repassa o dela, aceita", async () => {
    const t = setup();
    const s = await seed(t);
    await assumed(t, s);
    await t.run(async (ctx) => {
      const otherAi = await ctx.db.insert("teamMembers", {
        organizationId: s.organizationId, name: "Outra IA", role: "ai", type: "ai", status: "active", createdAt: NOW, updatedAt: NOW,
      } as any);
      await ctx.db.insert("apiKeys", { organizationId: s.organizationId, teamMemberId: otherAi, name: "b", keyHash: await sha256Hex(AI_KEY_2), isActive: true, createdAt: NOW });
    });
    const byAi = await post(t, AI_KEY_2, "/api/v1/leads/handoff", { leadId: s.leadId, reason: "x", toMemberId: s.aiId });
    const refused = await post(t, AI_KEY, "/api/v1/handoffs/accept", { handoffId: byAi.json.handoffId });
    expect(refused.status).toBe(409);
    expect(refused.json).toMatchObject({ code: "human_owns_conversation", ownerMemberId: s.humanId });
    expect(refused.json.nextStep).toBeTruthy();
    expect(await code(t, s.conversationId)).toBe("human_owns_conversation");
    expect((await post(t, HUMAN_KEY, "/api/v1/handoffs/reject", { handoffId: byAi.json.handoffId })).status).toBe(200);

    const byAna = await post(t, HUMAN_KEY, "/api/v1/leads/handoff", { leadId: s.leadId, reason: "cuide deste", toMemberId: s.aiId });
    expect((await post(t, AI_KEY, "/api/v1/handoffs/accept", { handoffId: byAna.json.handoffId })).status).toBe(200);
    expect((await send(t, AI_KEY, { conversationId: s.conversationId, content: "Oi" })).status).toBe(201);
  });
});

describe("recusa de repasse por um membro IA e a pausa da conversa", () => {
  async function addAi2(t: TestConvex<typeof schema>, organizationId: Id<"organizations">) {
    return await t.run(async (ctx) => {
      const id = await ctx.db.insert("teamMembers", {
        organizationId, name: "Outra IA", role: "ai", type: "ai", status: "active", createdAt: NOW, updatedAt: NOW,
      } as any);
      await ctx.db.insert("apiKeys", { organizationId, teamMemberId: id, name: "b", keyHash: await sha256Hex(AI_KEY_2), isActive: true, createdAt: NOW });
      return id;
    });
  }
  const conv = (t: TestConvex<typeof schema>, id: Id<"conversations">) => t.run(async (ctx) => (await ctx.db.get(id))!);

  test("lead sem dono, pausa feita por pessoa: IA 2 repassa à IA 1, IA 1 recusa e a pausa fica; a pausa da própria IA 1 sai", async () => {
    for (const by of ["pessoa", "outra-ia", "ia-1"] as const) {
      const t = setup();
      const s = await seed(t);
      const ai2 = await addAi2(t, s.organizationId);
      const until = NOW + 5 * HOUR;
      await t.run(async (ctx) =>
        ctx.db.patch(s.conversationId, {
          aiPausedUntil: until, ...(by === "pessoa" ? {} : { aiPausedByAgentId: by === "ia-1" ? s.aiId : ai2 }),
        })
      );
      const asked = await post(t, AI_KEY_2, "/api/v1/leads/handoff", { leadId: s.leadId, reason: "x", toMemberId: s.aiId });
      expect(asked.status).toBe(201);
      expect((await post(t, AI_KEY, "/api/v1/handoffs/reject", { handoffId: asked.json.handoffId })).status).toBe(200);
      expect((await conv(t, s.conversationId)).aiPausedUntil, by).toBe(by === "ia-1" ? undefined : until);
      expect((await t.run(async (ctx) => ctx.db.get(s.leadId)))?.handoffState).toBeUndefined();
    }
  });

  test("a recusa de uma PESSOA segue devolvendo à IA: a pausa órfã some", async () => {
    const t = setup();
    const s = await seed(t);
    await t.run(async (ctx) => ctx.db.patch(s.conversationId, { aiPausedUntil: Number.MAX_SAFE_INTEGER }));
    const asked = await post(t, AI_KEY, "/api/v1/leads/handoff", { leadId: s.leadId, reason: "x" });
    expect((await post(t, HUMAN_KEY, "/api/v1/handoffs/reject", { handoffId: asked.json.handoffId })).status).toBe(200);
    expect((await conv(t, s.conversationId)).aiPausedUntil).toBeUndefined();
  });
});

describe("gestor repassa à IA o lead de um colega", () => {
  /** Lead da Bia, assumido por ela. Ana (admin) é quem repassa. */
  async function leadOfBia(t: TestConvex<typeof schema>, s: { organizationId: Id<"organizations">; conversationId: Id<"conversations">; leadId: Id<"leads"> }) {
    return await t.run(async (ctx) => {
      const base = { organizationId: s.organizationId, role: "agent", type: "human", status: "active", createdAt: NOW, updatedAt: NOW };
      const biaId = await ctx.db.insert("teamMembers", { ...base, name: "Bia" } as any);
      const caioId = await ctx.db.insert("teamMembers", { ...base, name: "Caio" } as any);
      await ctx.db.patch(s.conversationId, { aiPausedUntil: Number.MAX_SAFE_INTEGER });
      await ctx.db.patch(s.leadId, { assignedTo: biaId });
      return { biaId, caioId };
    });
  }
  const ask = (t: TestConvex<typeof schema>, key: string, s: { leadId: Id<"leads">; aiId: Id<"teamMembers"> }) =>
    post(t, key, "/api/v1/leads/handoff", { leadId: s.leadId, reason: "cuide deste", toMemberId: s.aiId });
  const ownerOf = (t: TestConvex<typeof schema>, leadId: Id<"leads">) => t.run(async (ctx) => (await ctx.db.get(leadId))?.assignedTo);

  test("pedido de pessoa com permissão: a IA aceita e o lead fica com ela", async () => {
    const t = setup();
    const s = await seed(t);
    await leadOfBia(t, s);
    const asked = await ask(t, HUMAN_KEY, s);
    expect((await post(t, AI_KEY, "/api/v1/handoffs/accept", { handoffId: asked.json.handoffId })).status).toBe(200);
    expect(await ownerOf(t, s.leadId)).toBe(s.aiId);
  });

  test("o responsável mudou depois do pedido: 409, o lead fica com quem está", async () => {
    const t = setup();
    const s = await seed(t);
    const { caioId } = await leadOfBia(t, s);
    const asked = await ask(t, HUMAN_KEY, s);
    await t.run(async (ctx) => ctx.db.patch(s.leadId, { assignedTo: caioId }));
    const r = await post(t, AI_KEY, "/api/v1/handoffs/accept", { handoffId: asked.json.handoffId });
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ code: "human_owns_conversation", ownerMemberId: caioId });
    expect(await ownerOf(t, s.leadId)).toBe(caioId);
  });

  test("pedido por agente (outra IA, ou chave da gestora que age como agente) ou por pessoa sem permissão no lead: 409", async () => {
    for (const who of ["outra-ia", "chave-agente", "sem-permissao"] as const) {
      const t = setup();
      const s = await seed(t);
      const { biaId } = await leadOfBia(t, s);
      if (who === "chave-agente") await addAgentKeyOfAna(t, s);
      if (who === "outra-ia") {
        await t.run(async (ctx) => {
          const id = await ctx.db.insert("teamMembers", {
            organizationId: s.organizationId, name: "Outra IA", role: "ai", type: "ai", status: "active", createdAt: NOW, updatedAt: NOW,
          } as any);
          await ctx.db.insert("apiKeys", { organizationId: s.organizationId, teamMemberId: id, name: "b", keyHash: await sha256Hex(AI_KEY_2), isActive: true, createdAt: NOW });
        });
      }
      if (who === "sem-permissao") {
        await t.run(async (ctx) =>
          ctx.db.patch(s.humanId, {
            role: "agent",
            permissions: {
              leads: "view_all", contacts: "view", inbox: "reply", tasks: "view_all", reports: "view",
              team: "none", settings: "none", auditLogs: "none", apiKeys: "none", campaigns: "view",
            },
          } as any)
        );
      }
      const asked = await ask(t, who === "outra-ia" ? AI_KEY_2 : who === "chave-agente" ? ANA_AGENT_KEY : HUMAN_KEY, s);
      expect(asked.status, who).toBe(201);
      const r = await post(t, AI_KEY, "/api/v1/handoffs/accept", { handoffId: asked.json.handoffId });
      expect(r.status, who).toBe(409);
      expect(r.json.ownerMemberId, who).toBe(biaId);
      expect(await ownerOf(t, s.leadId), who).toBe(biaId);
    }
  });

  test("a marca interna do pedido não sai na listagem de repasses", async () => {
    const t = setup();
    const s = await seed(t);
    await leadOfBia(t, s);
    await ask(t, HUMAN_KEY, s);
    const res = await t.fetch("/api/v1/handoffs", { headers: { "X-API-Key": HUMAN_KEY } });
    const { handoffs } = (await res.json()) as any;
    expect(handoffs).toHaveLength(1);
    expect(handoffs[0]).not.toHaveProperty("personRequest");
  });
});

describe("pessoa atendendo o lead numa conversa: o agente não escreve em outra do mesmo lead", () => {
  /** Ana assume a conversa do WhatsApp; o lead tem outra, livre, no chat do site. */
  async function twoConversations(t: TestConvex<typeof schema>, s: { organizationId: Id<"organizations">; conversationId: Id<"conversations">; leadId: Id<"leads">; humanId: Id<"teamMembers"> }) {
    return await t.run(async (ctx) => {
      await ctx.db.patch(s.conversationId, { aiPausedUntil: Number.MAX_SAFE_INTEGER });
      await ctx.db.patch(s.leadId, { assignedTo: s.humanId });
      return await ctx.db.insert("conversations", {
        organizationId: s.organizationId, leadId: s.leadId, channel: "webchat", status: "active", messageCount: 0, createdAt: NOW, updatedAt: NOW,
      } as any);
    });
  }

  test("send na outra conversa: agente 409; nota interna e chave de pessoa passam", async () => {
    const t = setup();
    const s = await seed(t);
    const other = await twoConversations(t, s);
    const r = await send(t, AI_KEY, { conversationId: other, content: "Oi" });
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ code: "human_owns_conversation", ownerMemberId: s.humanId, nextStep: AGENT_NEXT_STEP.human_owns_conversation });
    expect(await outbound(t, other)).toHaveLength(0);
    expect((await send(t, AI_KEY, { conversationId: other, content: "contexto", isInternal: true })).status).toBe(201);
    expect((await send(t, HUMAN_KEY, { conversationId: other, content: "Oi, é a Ana" })).status).toBe(201);
  });

  test("não barra: conversa da pessoa arquivada, lead do próprio agente e grupo pausado do mesmo lead", async () => {
    for (const who of ["arquivada", "lead-do-agente", "grupo"] as const) {
      const t = setup();
      const s = await seed(t);
      const other = await twoConversations(t, s);
      await t.run(async (ctx) => {
        if (who === "arquivada") await ctx.db.patch(s.conversationId, { archivedAt: NOW });
        if (who === "lead-do-agente") await ctx.db.patch(s.leadId, { assignedTo: s.aiId });
        if (who === "grupo") await ctx.db.patch(s.conversationId, { kind: "group" });
      });
      expect((await send(t, AI_KEY, { conversationId: other, content: "Oi" })).status, who).toBe(201);
    }
  });
});

test("internalRequestHandoff valida o formato das permissões da chave", async () => {
  const t = setup();
  const s = await seed(t);
  await expect(
    t.mutation(internal.handoffs.internalRequestHandoff, {
      leadId: s.leadId, reason: "x", suggestedActions: [], teamMemberId: s.humanId, actorPermissions: { leads: "tudo" } as any,
    })
  ).rejects.toThrow(/Validator/);
});

test("responsável removido ou inativo não conta como pessoa atendendo: o agente escreve, e a pausa da IA nativa fica", async () => {
  for (const gone of [{ removedAt: NOW }, { status: "inactive" }, {}] as const) {
    const t = setup();
    const s = await seed(t);
    await t.run(async (ctx) => {
      const id = await ctx.db.insert("teamMembers", {
        organizationId: s.organizationId, name: "Saiu", role: "agent", type: "human", status: "active", createdAt: NOW, updatedAt: NOW, ...gone,
      } as any);
      await ctx.db.patch(s.conversationId, { aiPausedUntil: Number.MAX_SAFE_INTEGER });
      await ctx.db.patch(s.leadId, { assignedTo: id });
    });
    const active = Object.keys(gone).length === 0;
    expect((await send(t, AI_KEY, { conversationId: s.conversationId, content: "Oi" })).status, JSON.stringify(gone)).toBe(active ? 409 : 201);
    expect((await t.run(async (ctx) => ctx.db.get(s.conversationId)))?.aiPausedUntil).toBe(Number.MAX_SAFE_INTEGER);
  }
});

describe("as recusas de guarda a agente na REST trazem code e nextStep", () => {
  test("envio: opt_out, human_ack_required, non_customer, human_owns_conversation, native_ai_active, window_closed, send_cap", async () => {
    const cases: Array<[keyof typeof AGENT_NEXT_STEP, SeedOpts, (ctx: any, s: any) => Promise<unknown>, Record<string, unknown>?]> = [
      ["opt_out", {}, (ctx, s) => ctx.db.insert("optOuts", { organizationId: s.organizationId, phone: "5585999990000", source: "keyword", createdAt: NOW })],
      ["human_ack_required", {}, (ctx, s) => ctx.db.insert("optOuts", { organizationId: s.organizationId, phone: "5585999990000", source: "keyword", createdAt: NOW }), { optOutAck: true }],
      ["non_customer", {}, (ctx, s) => ctx.db.patch(s.contactId, { relation: "personal" })],
      ["human_owns_conversation", {}, async (ctx, s) => {
        await ctx.db.patch(s.conversationId, { aiPausedUntil: Number.MAX_SAFE_INTEGER });
        await ctx.db.patch(s.leadId, { assignedTo: s.humanId });
      }],
      ["native_ai_active", {}, async (ctx, s) => {
        const ack = { acceptedAt: NOW, acceptedBy: s.humanId };
        const org = await ctx.db.get(s.organizationId);
        await ctx.db.patch(s.organizationId, {
          settings: { ...org.settings, aiConfig: { enabled: true, autoAssign: false, handoffThreshold: 0.8, lgpdAck: ack, bridgeAiAck: ack } },
        });
        await ctx.db.insert("teamMembers", {
          organizationId: s.organizationId, name: "Atendente", role: "ai", type: "ai", status: "active",
          agentProfile: { kind: "attendant", mode: "autopilot" }, createdAt: NOW, updatedAt: NOW,
        });
      }],
      ["window_closed", { meta: true }, async () => null],
      ["send_cap", {}, (ctx, s) => ctx.db.insert("agentSendCounters", {
        organizationId: s.organizationId, memberId: s.aiId, minuteStart: NOW, minuteCount: AGENT_SEND_MAX_PER_MINUTE, hourStart: NOW, hourCount: 30, updatedAt: NOW,
      })],
    ];
    for (const [code, opts, arrange, extra] of cases) {
      const t = setup();
      const s = await seed(t, opts);
      await t.run(async (ctx) => { await arrange(ctx, s); });
      const r = await send(t, AI_KEY, { conversationId: s.conversationId, content: "Oi", ...extra });
      expect(r.json.code, code).toBe(code);
      expect(r.json.nextStep, code).toBe(AGENT_NEXT_STEP[code]);
    }
  });

  test("fora do envio: aceitar repasse e tipo de contato (este mantém code 403)", async () => {
    const t = setup();
    const s = await seed(t);
    const asked = await post(t, AI_KEY, "/api/v1/leads/handoff", { leadId: s.leadId, reason: "x" });
    const accept = await post(t, AI_KEY, "/api/v1/handoffs/accept", { handoffId: asked.json.handoffId });
    expect(accept.json).toMatchObject({ code: "human_ack_required", nextStep: AGENT_NEXT_STEP.human_ack_required });
    const relation = await post(t, AI_KEY, "/api/v1/contacts/update", { contactId: s.contactId, relation: "personal" });
    expect(relation.status).toBe(403);
    expect(relation.json).toMatchObject({ code: 403, nextStep: AGENT_NEXT_STEP.human_ack_required });
  });
});
