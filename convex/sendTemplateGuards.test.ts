/// <reference types="vite/client" />
/**
 * Frente F (F1): `POST /api/v1/conversations/send-template` segue a regra de opt-out do
 * `/conversations/start` (409 `optOut:true` até `optOutAck:true`, aceite auditado `high`),
 * aceita `Idempotency-Key`/`idempotencyKey` (repetição não duplica; outra carga = 409) e
 * devolve 4xx (nunca 500) nos erros de validação.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const KEY = "hnb_test_send_template_1";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 10, 20, 12, 0));
});
afterEach(() => {
  vi.useRealTimers();
});

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function seed(t: TestConvex<typeof schema>, opts: { memberType?: "human" | "ai"; bridge?: boolean } = {}) {
  const keyHash = await sha256Hex(KEY);
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org", slug: "org-tpl", settings: { timezone: "America/Sao_Paulo", currency: "BRL" }, createdAt: now, updatedAt: now,
    });
    const otherOrgId = await ctx.db.insert("organizations", {
      name: "Outra", slug: "org-outra", settings: { timezone: "America/Sao_Paulo", currency: "BRL" }, createdAt: now, updatedAt: now,
    });
    const memberId = await ctx.db.insert("teamMembers", {
      organizationId,
      ...(opts.memberType === "ai" ? {} : { userId: await ctx.db.insert("users", {}) }),
      name: "Agente", role: opts.memberType === "ai" ? "ai" : "admin", type: opts.memberType ?? "human",
      status: "active", createdAt: now, updatedAt: now,
    } as any);
    await ctx.db.insert("apiKeys", { organizationId, teamMemberId: memberId, name: "k", keyHash, isActive: true, createdAt: now });
    const boardId = await ctx.db.insert("boards", {
      organizationId, name: "Vendas", color: "#6366f1", isDefault: true, order: 0, createdAt: now, updatedAt: now,
    });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now,
    });
    const configId = await ctx.db.insert("channelConfigs", opts.bridge
      ? ({ organizationId, channel: "whatsapp", provider: "bridge", displayName: "Bridge", status: "active", createdAt: now, updatedAt: now } as any)
      : ({
          organizationId, channel: "whatsapp", provider: "meta", displayName: "Oficial", status: "active",
          phoneNumberId: "pn_1", accessTokenEncrypted: "enc:tok", accessTokenLast4: "1234", appSecretEncrypted: "enc:app",
          verifyToken: "vt", createdAt: now, updatedAt: now,
        } as any));
    // Contato SEM DDI; o opt-out está guardado COM DDI (caso real das palavras-chave).
    const contactId = await ctx.db.insert("contacts", {
      organizationId, firstName: "Maria", phone: "85999990000", whatsappNumber: "85999990000", tags: [], createdAt: now, updatedAt: now,
    } as any);
    const leadId = await ctx.db.insert("leads", {
      organizationId, title: "Maria", contactId, boardId, stageId, value: 0, currency: "BRL", priority: "medium",
      temperature: "cold", tags: [], customFields: {}, conversationStatus: "active", lastActivityAt: now, createdAt: now, updatedAt: now,
    });
    const conversationId = await ctx.db.insert("conversations", {
      organizationId, leadId, channel: "whatsapp", channelConfigId: configId, status: "active", messageCount: 0, createdAt: now, updatedAt: now,
    });
    // Conversa de outra org (o id existe, mas não é desta chave).
    const foreignConversationId = await ctx.db.insert("conversations", {
      organizationId: otherOrgId, channel: "whatsapp", status: "active", messageCount: 0, createdAt: now, updatedAt: now,
    });
    const webchatId = await ctx.db.insert("conversations", {
      organizationId, leadId, channel: "webchat", status: "active", messageCount: 0, createdAt: now, updatedAt: now,
    } as any);
    return { organizationId, memberId, conversationId, foreignConversationId, webchatId, contactId };
  });
}

async function optOut(t: TestConvex<typeof schema>, organizationId: Id<"organizations">) {
  await t.run(async (ctx) => {
    await ctx.db.insert("optOuts", { organizationId, phone: "5585999990000", source: "keyword", createdAt: Date.now() });
  });
}

async function post(t: TestConvex<typeof schema>, body: unknown, headers: Record<string, string> = {}) {
  const res = await t.fetch("/api/v1/conversations/send-template", {
    method: "POST",
    headers: { "X-API-Key": KEY, "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, any>;
  return { status: res.status, json };
}

async function templateMessages(t: TestConvex<typeof schema>, conversationId: Id<"conversations">) {
  return await t.run(async (ctx) =>
    await ctx.db.query("messages").withIndex("by_conversation", (q) => q.eq("conversationId", conversationId)).collect()
  );
}

async function cancelPendingJobs(t: TestConvex<typeof schema>) {
  await t.run(async (ctx) => {
    for (const job of await ctx.db.system.query("_scheduled_functions").collect()) {
      if (job.state.kind === "pending") await ctx.scheduler.cancel(job._id);
    }
  });
  await t.finishInProgressScheduledFunctions();
}

const base = (conversationId: string) => ({ conversationId, templateName: "retomada", languageCode: "pt_BR" });

describe("send-template: opt-out igual ao /start", () => {
  test("número em opt-out (outra grafia): 409 optOut sem gravar nada", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await optOut(t, s.organizationId);
    const res = await post(t, base(s.conversationId));
    expect(res.status).toBe(409);
    expect(res.json.optOut).toBe(true);
    expect(res.json.error).toContain("pediu para não receber mensagens");
    expect(await templateMessages(t, s.conversationId)).toHaveLength(0);
    await cancelPendingJobs(t);
  });

  test("com optOutAck: envia e audita com severidade alta", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await optOut(t, s.organizationId);
    const res = await post(t, { ...base(s.conversationId), optOutAck: true });
    expect(res.status).toBe(201);
    expect(res.json).toMatchObject({ success: true, created: true });
    const msgs = await templateMessages(t, s.conversationId);
    expect(msgs).toHaveLength(1);
    const audit = await t.run(async (ctx) =>
      (await ctx.db.query("auditLogs").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).collect())
        .find((a) => a.entityId === msgs[0]._id)
    );
    expect(audit?.severity).toBe("high");
    expect(audit?.metadata).toMatchObject({ optOutAcknowledged: true });
    await cancelPendingJobs(t);
  });

  test("chave de membro IA: 409 sem aceite e o aceite dela é recusado (só uma pessoa aceita)", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { memberType: "ai" });
    await optOut(t, s.organizationId);
    expect((await post(t, base(s.conversationId))).status).toBe(409);
    const refused = await post(t, { ...base(s.conversationId), optOutAck: true });
    expect(refused.status).toBe(403);
    expect(refused.json.code).toBe("human_ack_required");
    expect(refused.json.error).toMatch(/Somente uma pessoa pode confirmar este envio/);
    expect(await templateMessages(t, s.conversationId)).toHaveLength(0);
    // Sem opt-out a chave de IA envia normalmente (o aceite nem é avaliado).
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query("optOuts").collect()) await ctx.db.delete(row._id);
    });
    expect((await post(t, { ...base(s.conversationId), optOutAck: true })).status).toBe(201);
    await cancelPendingJobs(t);
  });

  test("sem opt-out: 201 normal e auditoria baixa", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const res = await post(t, base(s.conversationId));
    expect(res.status).toBe(201);
    expect(res.json.messageId).toBeTruthy();
    await cancelPendingJobs(t);
  });
});

describe("send-template: guardas de agente e teto (as mesmas do /conversations/send)", () => {
  test("chave de membro IA: não é cliente → 409 non_customer; conversa de humano → 409 human_owns_conversation", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { memberType: "ai" });
    await t.run(async (ctx) => ctx.db.patch(s.contactId, { relation: "supplier" } as any));
    const offBusiness = await post(t, base(s.conversationId));
    expect(offBusiness.status).toBe(409);
    expect(offBusiness.json.code).toBe("non_customer");
    const humanId = await t.run(async (ctx) => {
      await ctx.db.patch(s.contactId, { relation: undefined } as any);
      const id = await ctx.db.insert("teamMembers", {
        organizationId: s.organizationId, userId: await ctx.db.insert("users", {}), name: "Ana", role: "admin", type: "human",
        status: "active", createdAt: Date.now(), updatedAt: Date.now(),
      });
      const conversation = (await ctx.db.get(s.conversationId))!;
      await ctx.db.patch(s.conversationId, { aiPausedUntil: Number.MAX_SAFE_INTEGER });
      await ctx.db.patch(conversation.leadId!, { assignedTo: id });
      return id;
    });
    const owned = await post(t, base(s.conversationId));
    expect(owned.status).toBe(409);
    expect(owned.json).toMatchObject({ code: "human_owns_conversation", ownerMemberId: humanId });
    expect(await templateMessages(t, s.conversationId)).toHaveLength(0);
    await cancelPendingJobs(t);
  });

  test("opt-out: nextStep só para o agente", async () => {
    for (const memberType of ["human", "ai"] as const) {
      const t = convexTest(schema, modules);
      const s = await seed(t, { memberType });
      await optOut(t, s.organizationId);
      const res = await post(t, base(s.conversationId));
      expect(res.status).toBe(409);
      expect("nextStep" in res.json, memberType).toBe(memberType === "ai");
      await cancelPendingJobs(t);
    }
  });

  test("chave de membro IA com repasse esperando uma pessoa: 409 handoffPending e nenhum template sai", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { memberType: "ai" });
    const leadId = await t.run(async (ctx) => (await ctx.db.get(s.conversationId))!.leadId!);
    const asked = await t.fetch("/api/v1/leads/handoff", {
      method: "POST",
      headers: { "X-API-Key": KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ leadId, reason: "Davi Moreira quer falar com alguém" }),
    });
    expect(asked.status).toBe(201);
    const res = await post(t, base(s.conversationId));
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({ code: "human_owns_conversation", handoffPending: true });
    expect(res.json.nextStep).toMatch(/waiting for a person/);
    expect(await templateMessages(t, s.conversationId)).toHaveLength(0);
    await cancelPendingJobs(t);
  });

  test("pessoa atende o mesmo lead em outra conversa: template do agente é 409 e nada sai", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { memberType: "ai" });
    const humanId = await t.run(async (ctx) => {
      const id = await ctx.db.insert("teamMembers", {
        organizationId: s.organizationId, name: "Ana", role: "admin", type: "human", status: "active", createdAt: Date.now(), updatedAt: Date.now(),
      } as any);
      await ctx.db.patch(s.webchatId, { aiPausedUntil: Number.MAX_SAFE_INTEGER });
      await ctx.db.patch((await ctx.db.get(s.conversationId))!.leadId!, { assignedTo: id });
      return id;
    });
    const res = await post(t, base(s.conversationId));
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({ code: "human_owns_conversation", ownerMemberId: humanId });
    expect(res.json.nextStep).toBeTruthy();
    expect(await templateMessages(t, s.conversationId)).toHaveLength(0);
    await cancelPendingJobs(t);
  });

  test("chave de membro IA: teto estourado → 429 send_cap com Retry-After", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { memberType: "ai" });
    await t.run(async (ctx) => {
      await ctx.db.insert("agentSendCounters", {
        organizationId: s.organizationId, memberId: s.memberId, minuteStart: Date.now() - 10_000,
        minuteCount: 30, hourStart: Date.now() - 10_000, hourCount: 30, updatedAt: Date.now(),
      });
    });
    const res = await t.fetch("/api/v1/conversations/send-template", {
      method: "POST",
      headers: { "X-API-Key": KEY, "Content-Type": "application/json" },
      body: JSON.stringify(base(s.conversationId)),
    });
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("50");
    expect(((await res.json()) as any).code).toBe("send_cap");
    expect(await templateMessages(t, s.conversationId)).toHaveLength(0);
    await cancelPendingJobs(t);
  });
});

describe("send-template: idempotência", () => {
  test("mesma chave no cabeçalho: 2ª chamada devolve a mesma mensagem (200, created:false) sem duplicar", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const first = await post(t, base(s.conversationId), { "Idempotency-Key": "tpl-123" });
    expect(first.status).toBe(201);
    const second = await post(t, base(s.conversationId), { "Idempotency-Key": "tpl-123" });
    expect(second.status).toBe(200);
    expect(second.json).toMatchObject({ success: true, created: false, messageId: first.json.messageId });
    // Chave no corpo vale igual.
    const third = await post(t, { ...base(s.conversationId), idempotencyKey: "tpl-123" });
    expect(third.json.messageId).toBe(first.json.messageId);
    expect(await templateMessages(t, s.conversationId)).toHaveLength(1);
    // Sem chave: cada chamada é um envio novo (comportamento anterior).
    await post(t, base(s.conversationId));
    expect(await templateMessages(t, s.conversationId)).toHaveLength(2);
    await cancelPendingJobs(t);
  });

  test("mesma chave com outro template: 409 idempotency_key_reused", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await post(t, base(s.conversationId), { "Idempotency-Key": "tpl-9" });
    const res = await post(t, { ...base(s.conversationId), templateName: "outro" }, { "Idempotency-Key": "tpl-9" });
    expect(res.status).toBe(409);
    expect(res.json.code).toBe("idempotency_key_reused");
    expect(await templateMessages(t, s.conversationId)).toHaveLength(1);
    await cancelPendingJobs(t);
  });

  test("chave vencida (24 h) vale como nova", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await post(t, base(s.conversationId), { "Idempotency-Key": "tpl-old" });
    vi.setSystemTime(Date.UTC(2026, 10, 21, 12, 1));
    const res = await post(t, base(s.conversationId), { "Idempotency-Key": "tpl-old" });
    expect(res.status).toBe(201);
    expect(await templateMessages(t, s.conversationId)).toHaveLength(2);
    const rows = await t.run(async (ctx) => await ctx.db.query("restIdempotencyKeys").collect());
    expect(rows).toHaveLength(1);
    await cancelPendingJobs(t);
  });

  test("components com as chaves em outra ordem: mesma impressão (repetição, não 409)", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const a = [{ type: "body", parameters: [{ type: "text", text: "Maria" }] }];
    const b = [{ parameters: [{ text: "Maria", type: "text" }], type: "body" }];
    const first = await post(t, { ...base(s.conversationId), components: a }, { "Idempotency-Key": "ord-1" });
    const second = await post(t, { ...base(s.conversationId), components: b }, { "Idempotency-Key": "ord-1" });
    expect(second.status).toBe(200);
    expect(second.json.messageId).toBe(first.json.messageId);
    // Ordem dos ITENS da lista conta (é outra mensagem).
    const third = await post(t, { ...base(s.conversationId), components: [...a, { type: "header" }] }, { "Idempotency-Key": "ord-1" });
    expect(third.status).toBe(409);
    await cancelPendingJobs(t);
  });

  test("mesma chave em duas orgs não colide", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const other = await t.run(async (ctx) => {
      const now = Date.now();
      const organizationId = await ctx.db.insert("organizations", {
        name: "B", slug: "org-b", settings: { timezone: "America/Sao_Paulo", currency: "BRL" }, createdAt: now, updatedAt: now,
      });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId: await ctx.db.insert("users", {}), name: "B", role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now,
      });
      await ctx.db.insert("apiKeys", { organizationId, teamMemberId: memberId, name: "kb", keyHash: await sha256Hex("hnb_test_send_template_2"), isActive: true, createdAt: now });
      const configId = await ctx.db.insert("channelConfigs", {
        organizationId, channel: "whatsapp", provider: "meta", displayName: "B", status: "active", phoneNumberId: "pn_2",
        accessTokenEncrypted: "enc:tok", accessTokenLast4: "1234", appSecretEncrypted: "enc:app", verifyToken: "vt", createdAt: now, updatedAt: now,
      } as any);
      const conversationId = await ctx.db.insert("conversations", {
        organizationId, channel: "whatsapp", channelConfigId: configId, status: "active", messageCount: 0, createdAt: now, updatedAt: now,
      });
      return { conversationId };
    });
    const a = await post(t, base(s.conversationId), { "Idempotency-Key": "shared-key" });
    const resB = await t.fetch("/api/v1/conversations/send-template", {
      method: "POST",
      headers: { "X-API-Key": "hnb_test_send_template_2", "Content-Type": "application/json", "Idempotency-Key": "shared-key" },
      body: JSON.stringify(base(other.conversationId)),
    });
    expect(a.status).toBe(201);
    expect(resB.status).toBe(201);
    const b = (await resB.json()) as Record<string, any>;
    expect(b.created).toBe(true);
    expect(b.messageId).not.toBe(a.json.messageId);
    await cancelPendingJobs(t);
  });

  test("mesma chave de dois membros da MESMA org não colide (escopo por ator)", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const KEY_2 = "hnb_test_send_template_same_org_2";
    await t.run(async (ctx) => {
      const now = Date.now();
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId: s.organizationId, userId: await ctx.db.insert("users", {}), name: "Outro agente", role: "admin",
        type: "human", status: "active", createdAt: now, updatedAt: now,
      });
      await ctx.db.insert("apiKeys", {
        organizationId: s.organizationId, teamMemberId: memberId, name: "k2", keyHash: await sha256Hex(KEY_2), isActive: true, createdAt: now,
      });
    });
    const a = await post(t, base(s.conversationId), { "Idempotency-Key": "agent-key-1" });
    const b = await post(t, base(s.conversationId), { "Idempotency-Key": "agent-key-1", "X-API-Key": KEY_2 });
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(b.json.created).toBe(true);
    expect(b.json.messageId).not.toBe(a.json.messageId);
    // Cada um repete a PRÓPRIA chamada e recebe a própria mensagem, sem reenviar.
    const a2 = await post(t, base(s.conversationId), { "Idempotency-Key": "agent-key-1" });
    const b2 = await post(t, base(s.conversationId), { "Idempotency-Key": "agent-key-1", "X-API-Key": KEY_2 });
    expect(a2.json).toMatchObject({ created: false, messageId: a.json.messageId });
    expect(b2.json).toMatchObject({ created: false, messageId: b.json.messageId });
    expect(await templateMessages(t, s.conversationId)).toHaveLength(2);
    await cancelPendingJobs(t);
  });

  test("chave fora do formato: 400", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const res = await post(t, base(s.conversationId), { "Idempotency-Key": "com espaço" });
    expect(res.status).toBe(400);
  });
});

describe("send-template: erros de validação são 4xx", () => {
  test("conversa de outra org (404, E2E-3), id inválido, canal não WhatsApp, bridge, corpo inválido", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const foreign = await post(t, base(s.foreignConversationId));
    expect(foreign.status).toBe(404);
    expect(foreign.json.error).toContain("Conversa não encontrada");
    expect((await post(t, base("nao-e-um-id"))).status).toBe(400);
    const webchat = await post(t, base(s.webchatId));
    expect(webchat.status).toBe(400);
    expect(webchat.json.error).toMatch(/WhatsApp/);
    expect((await post(t, "{nao json")).status).toBe(400);
    expect((await post(t, { ...base(s.conversationId), components: "x" })).status).toBe(400);
    expect((await post(t, { ...base(s.conversationId), optOutAck: "sim" })).status).toBe(400);
  });

  test("canal bridge: 400 (não 500)", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { bridge: true });
    const res = await post(t, base(s.conversationId));
    expect(res.status).toBe(400);
    expect(res.json.error).toMatch(/Cloud API/);
  });
});
