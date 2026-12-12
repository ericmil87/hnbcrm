/// <reference types="vite/client" />
/**
 * Frente J (rodada de segurança da API): `POST /api/v1/conversations/send` ganha as guardas que as outras portas de
 * saída já tinham (`lib/restSendGuard.ts`), idempotência e o teto de envio do agente. Ator "agente" = `isAgentActor`
 * (hoje: membro `type: "ai"`). O app, o Telegram e o Copiloto não passam por aqui.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { trackT } from "./lib/pendingJobs.test-helper";
import {
  AGENT_SEND_MAX_PER_KEY_PER_MINUTE,
  AGENT_SEND_MAX_UNANSWERED_PER_CONVERSATION,
  parseSendGuardError,
} from "./lib/restSendGuard";
import { isAgentActor } from "./lib/agentActor";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const HUMAN_KEY = "hnb_test_rest_send_human_1";
const AI_KEY = "hnb_test_rest_send_ai_2";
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
  test("membro IA é agente; humano e ausente não", () => {
    expect(isAgentActor({ type: "ai" })).toBe(true);
    expect(isAgentActor({ type: "human" })).toBe(false);
    expect(isAgentActor(null)).toBe(false);
    expect(isAgentActor(undefined)).toBe(false);
  });
  test("parseSendGuardError lê o corpo mesmo serializado de novo", () => {
    const body = { status: 409, code: "non_customer", error: "x \"y\"" };
    const raw = `SEND_GUARD:${JSON.stringify(body)}`;
    expect(parseSendGuardError(raw)).toEqual(body);
    expect(parseSendGuardError(`Uncaught ConvexError: ${JSON.stringify(raw)}`)).toEqual(body);
    expect(parseSendGuardError("outra coisa")).toBeNull();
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
    expect((await send(t, HUMAN_KEY, { conversationId: s.conversationId, content: "Oi" })).status).toBe(409);
    const ok = await send(t, HUMAN_KEY, { conversationId: s.conversationId, content: "Oi", optOutAck: true });
    expect(ok.status).toBe(201);
    const audit = await t.run(async (ctx) =>
      (await ctx.db.query("auditLogs").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).collect())
        .find((r) => r.entityId === ok.json.messageId && r.severity === "high")
    );
    expect(audit?.metadata).toMatchObject({ optOutAcknowledged: true });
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
    expect(a.json.error).toMatch(/pause a IA nativa/);
    expect((await send(t, HUMAN_KEY, { conversationId: s.conversationId, content: "Oi" })).status).toBe(201);
    await t.run(async (ctx) => ctx.db.patch(attendantId, { agentProfile: { kind: "attendant", mode: "suggest" } } as any));
    expect((await send(t, AI_KEY, { conversationId: s.conversationId, content: "Oi de novo" })).status).toBe(201);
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

  test("por chave (minuto): estouro = 429 key_minute; a janela vira e libera; chave humana não tem teto", async () => {
    const t = setup();
    const s = await seed(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("agentSendCounters", {
        organizationId: s.organizationId, apiKeyId: s.aiKeyId, minuteStart: NOW - 10_000,
        minuteCount: AGENT_SEND_MAX_PER_KEY_PER_MINUTE, hourStart: NOW - 10_000, hourCount: AGENT_SEND_MAX_PER_KEY_PER_MINUTE, updatedAt: NOW,
      });
    });
    const capped = await send(t, AI_KEY, { conversationId: s.conversationId, content: "Oi" });
    expect(capped.status).toBe(429);
    expect(capped.json).toMatchObject({ code: "send_cap", scope: "key_minute" });
    expect(Number(capped.retryAfter)).toBe(50);
    expect(await outbound(t, s.conversationId)).toHaveLength(0);
    expect((await send(t, HUMAN_KEY, { conversationId: s.conversationId, content: "Oi" })).status).toBe(201);
    vi.setSystemTime(NOW + 60_000);
    expect((await send(t, AI_KEY, { conversationId: s.conversationId, content: "Oi" })).status).toBe(201);
    const row = await t.run(async (ctx) => (await ctx.db.query("agentSendCounters").collect())[0]);
    expect(row.minuteCount).toBe(1);
    expect(row.hourCount).toBe(AGENT_SEND_MAX_PER_KEY_PER_MINUTE + 1);
  });
});
