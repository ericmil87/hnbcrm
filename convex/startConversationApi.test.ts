/// <reference types="vite/client" />
/**
 * REST "nova conversa" (`GET /api/v1/conversations/channels` e
 * `POST /api/v1/conversations/start`): o MESMO núcleo da UI
 * (`startConversation.ts`), com o ator vindo da API key.
 *
 * Trava: (1) a lista de canais é allowlist — nenhum token/URL/instância sai;
 * (2) no bridge o número passa pelo gateway (`/user/check` + `/user/lid`) e a
 * grafia canônica é adotada; (3) Meta recusa texto livre; (4) opt-out = 409 e
 * só passa com `optOutAck`; (5) RBAC: a chave de quem só tem `inbox:view_own`
 * lista canais mas não inicia conversa. Nenhuma mensagem real sai.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import schema from "./schema";
import { encryptSecret } from "./lib/secretCrypto";
import { phoneLookupCandidates } from "./lib/startConversation";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const NOW = Date.UTC(2026, 9, 2, 15, 0);
const TEST_KEY = btoa("A".repeat(32));

const AGENT_KEY = "hnb_test_start_agent_1";
const VIEWER_KEY = "hnb_test_start_viewer_2";
const NOCONTACT_KEY = "hnb_test_start_nocontact_3";

/** wuzapi fake: só as grafias em `registered` têm conta (o /user/lid responde só a real). */
function wuzapi(registered: string[]) {
  const urls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      urls.push(String(url));
      const lid = /\/user\/lid\/(\d+)$/.exec(String(url));
      if (lid) {
        const ok = registered.includes(lid[1]);
        return new Response(
          JSON.stringify(ok ? { code: 200, success: true, data: { jid: `${lid[1]}@s.whatsapp.net`, lid: "1800@lid" } } : { code: 404, success: false, error: "LID not found" }),
          { status: ok ? 200 : 404, headers: { "Content-Type": "application/json" } }
        );
      }
      const body = init?.body ? JSON.parse(String(init.body)) : { Phone: [] };
      // Como o gateway real de 03/10: "sim" para as duas grafias, com LID.
      const users = (body.Phone as string[]).map((q) => {
        const hit = registered.find((r) => phoneLookupCandidates(q).includes(r));
        return hit ? { Query: q, IsInWhatsapp: true, JID: "1800@lid" } : { Query: q, IsInWhatsapp: false, JID: "" };
      });
      return new Response(JSON.stringify({ code: 200, success: true, data: { Users: users } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    })
  );
  return urls;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubEnv("CHANNEL_ENCRYPTION_KEY", TEST_KEY);
  wuzapi(["558181392929", "5585999994444", "5585988887777"]);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function seed(t: TestConvex<typeof schema>) {
  const bridgeToken = await encryptSecret("fake-bridge-token");
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org", slug: "org-start-api",
      settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
      createdAt: now, updatedAt: now,
    });
    const mk = async (name: string, permissions?: any) => {
      const userId = await ctx.db.insert("users", {});
      return await ctx.db.insert("teamMembers", {
        organizationId, userId, name, role: "agent", type: "human", status: "active",
        ...(permissions ? { permissions } : {}),
        createdAt: now, updatedAt: now,
      });
    };
    const agentId = await mk("Agente");
    const viewerId = await mk("Leitor", {
      leads: "view_all", contacts: "view", inbox: "view_own", tasks: "view_all", reports: "view",
      team: "none", settings: "none", auditLogs: "none", apiKeys: "none", campaigns: "view",
    });
    const noContactId = await mk("Sem contatos", {
      leads: "edit_own", contacts: "view", inbox: "reply", tasks: "view_all", reports: "view",
      team: "none", settings: "none", auditLogs: "none", apiKeys: "none", campaigns: "view",
    });
    for (const [key, member] of [[AGENT_KEY, agentId], [VIEWER_KEY, viewerId], [NOCONTACT_KEY, noContactId]] as const) {
      await ctx.db.insert("apiKeys", {
        organizationId, teamMemberId: member, name: key, keyHash: await sha256Hex(key), isActive: true, createdAt: now,
      });
    }
    const boardId = await ctx.db.insert("boards", { organizationId, name: "Vendas", color: "#6366f1", isDefault: true, order: 0, createdAt: now, updatedAt: now });
    await ctx.db.insert("stages", { organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now });
    const bridgeId = await ctx.db.insert("channelConfigs", {
      organizationId, channel: "whatsapp", provider: "bridge", displayName: "Bridge", status: "active",
      bridgeBaseUrl: "https://wuzapi.example.com", bridgeInstanceId: "inst_secret_id", bridgeTokenEncrypted: bridgeToken,
      bridgeTokenLast4: "oken", bridgeSessionState: "connected", bridgePhone: "5585911112222",
      createdAt: now, updatedAt: now,
    } as any);
    const metaId = await ctx.db.insert("channelConfigs", {
      organizationId, channel: "whatsapp", provider: "meta", displayName: "Oficial", status: "active",
      phoneNumberId: "pn_1", accessTokenEncrypted: "enc:tok", accessTokenLast4: "1234", appSecretEncrypted: "enc:app",
      verifyToken: "vt", displayPhoneNumber: "+55 85 3333-4444", createdAt: now, updatedAt: now,
    } as any);
    await ctx.db.insert("channelConfigs", {
      organizationId, channel: "whatsapp", provider: "bridge", displayName: "Desligado", status: "disabled", createdAt: now, updatedAt: now,
    } as any);
    return { organizationId, agentId, bridgeId, metaId };
  });
}

async function call(t: TestConvex<typeof schema>, key: string, method: "GET" | "POST", path: string, body?: unknown) {
  const res = await t.fetch(path, {
    method,
    headers: { "X-API-Key": key, "Content-Type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, any>;
  return { status: res.status, json };
}

describe("GET /api/v1/conversations/channels", () => {
  test("devolve só os números ativos, com a allowlist de campos", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const { status, json } = await call(t, AGENT_KEY, "GET", "/api/v1/conversations/channels");
    expect(status).toBe(200);
    expect(json.channels).toHaveLength(2);
    const bridge = json.channels.find((c: any) => c.provider === "bridge");
    expect(bridge).toEqual({
      id: s.bridgeId, provider: "bridge", displayName: "Bridge",
      phoneDisplay: expect.any(String), connected: true, sessionState: "connected",
      channel: "whatsapp", transport: "bridge", accountLabel: "Bridge", handle: expect.any(String), canStart: true,
    });
    const meta = json.channels.find((c: any) => c.provider === "meta");
    expect(Object.keys(meta).sort()).toEqual([
      "accountLabel", "canStart", "channel", "connected", "displayName", "handle", "id", "phoneDisplay", "provider", "transport",
    ]);
    const raw = JSON.stringify(json);
    for (const leak of ["wuzapi.example.com", "inst_secret_id", "enc:tok", "pn_1", "Token", "vt\""]) {
      expect(raw).not.toContain(leak);
    }
  });

  test("chave só com inbox:view_own lista (200) mas não inicia (403)", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    expect((await call(t, VIEWER_KEY, "GET", "/api/v1/conversations/channels")).status).toBe(200);
    const res = await call(t, VIEWER_KEY, "POST", "/api/v1/conversations/start", { channelConfigId: s.bridgeId, phone: "85 99999-4444" });
    expect(res.status).toBe(403);
    expect(res.json.error).toMatch(/^Permissão insuficiente/);
    const n = await t.run(async (ctx) => (await ctx.db.query("contacts").collect()).length);
    expect(n).toBe(0);
  });
});

describe("POST /api/v1/conversations/start", () => {
  test("equipe respondeu e a IA está esperando: agente não manda a 1ª mensagem (409 humanReplied)", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const body = { channelConfigId: s.bridgeId, phone: "85 99999-4444", content: "oi" };
    const first = await call(t, AGENT_KEY, "POST", "/api/v1/conversations/start", body);
    expect(first.status).toBe(201);
    const AI_KEY = "hnb_test_start_ai_4";
    await t.run(async (ctx) => {
      const now = Date.now();
      const aiId = await ctx.db.insert("teamMembers", {
        organizationId: s.organizationId, name: "Agente de fora", role: "ai", type: "ai", status: "active", createdAt: now, updatedAt: now,
      });
      await ctx.db.insert("apiKeys", {
        organizationId: s.organizationId, teamMemberId: aiId, name: "ai", keyHash: await sha256Hex(AI_KEY), isActive: true, createdAt: now,
      });
      const [conversation] = await ctx.db.query("conversations").collect();
      await ctx.db.patch(conversation._id, {
        aiPausedUntil: now + 30 * 60_000, aiPauseInfo: { source: "human_reply", via: "device", at: now },
      });
    });
    const refused = await call(t, AI_KEY, "POST", "/api/v1/conversations/start", body);
    expect(refused.status).toBe(409);
    expect(refused.json).toMatchObject({ code: "human_owns_conversation", humanReplied: true, heldUntil: Date.now() + 30 * 60_000 });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
  });

  test("bridge: checa no gateway, adota a grafia real e cria contato/lead/conversa/mensagem", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const urls = wuzapi(["558181392929"]);
    const { status, json } = await call(t, AGENT_KEY, "POST", "/api/v1/conversations/start", {
      channelConfigId: s.bridgeId, phone: "(81) 98139-2929", firstName: "Marina", content: "Olá! Tudo bem?",
    });
    expect(status).toBe(201);
    expect(json).toMatchObject({
      success: true, verified: true, canonicalPhone: "558181392929",
      createdContact: true, createdLead: true, createdConversation: true,
      unarchived: false, channelSwitched: false, phoneChanged: false,
    });
    expect(json.messageId).toBeTruthy();
    expect(urls.some((u) => u.endsWith("/user/check"))).toBe(true);
    expect(urls.some((u) => u.includes("/user/lid/"))).toBe(true);
    const state = await t.run(async (ctx) => ({
      contact: await ctx.db.get(json.contactId),
      lead: await ctx.db.get(json.leadId),
      message: await ctx.db.get(json.messageId),
    }));
    expect((state.contact as any).phone).toBe("558181392929");
    expect((state.contact as any).firstName).toBe("Marina");
    expect((state.lead as any).assignedTo).toBe(s.agentId);
    expect((state.message as any)).toMatchObject({ direction: "outbound", senderId: s.agentId, content: "Olá! Tudo bem?" });

    // Idempotente: de novo, reaproveita tudo.
    const again = await call(t, AGENT_KEY, "POST", "/api/v1/conversations/start", { channelConfigId: s.bridgeId, phone: "81 8139-2929" });
    expect(again.status).toBe(201);
    expect(again.json).toMatchObject({ conversationId: json.conversationId, createdContact: false, createdLead: false, createdConversation: false });
  });

  test("Meta + content → 400 sem gravar nada", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const res = await call(t, AGENT_KEY, "POST", "/api/v1/conversations/start", { channelConfigId: s.metaId, phone: "85 98888-7777", content: "oi" });
    expect(res.status).toBe(400);
    expect(res.json.code).toBe(400);
    expect(res.json.error).toMatch(/template/i);
    expect(await t.run(async (ctx) => (await ctx.db.query("contacts").collect()).length)).toBe(0);
  });

  test("opt-out → 409 com optOut:true; com optOutAck → 201", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("optOuts", { organizationId: s.organizationId, phone: "5585999994444", source: "manual", createdAt: Date.now() } as any);
    });
    const first = await call(t, AGENT_KEY, "POST", "/api/v1/conversations/start", { channelConfigId: s.bridgeId, phone: "85 99999-4444" });
    expect(first.status).toBe(409);
    expect(first.json).toMatchObject({ code: 409, optOut: true });
    expect(first.json.error).not.toMatch(/^OPT_OUT/);
    expect(first.json.error).toMatch(/não receber mensagens/);
    const ok = await call(t, AGENT_KEY, "POST", "/api/v1/conversations/start", { channelConfigId: s.bridgeId, phone: "85 99999-4444", optOutAck: true });
    expect(ok.status).toBe(201);
    expect(ok.json.success).toBe(true);
  });

  test("opt-out: chave de membro IA não dá o aceite (403 human_ack_required, mesma regra do notOnWhatsappAck)", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("optOuts", { organizationId: s.organizationId, phone: "5585999994444", source: "manual", createdAt: Date.now() } as any);
      await ctx.db.patch(s.agentId, { type: "ai" }); // a AGENT_KEY passa a ser de um membro IA
    });
    const res = await call(t, AGENT_KEY, "POST", "/api/v1/conversations/start", { channelConfigId: s.bridgeId, phone: "85 99999-4444", optOutAck: true });
    expect(res.status).toBe(403);
    expect(res.json.code).toBe("human_ack_required");
    expect(res.json.error).toMatch(/^Somente uma pessoa pode confirmar este envio/);
    expect(await t.run(async (ctx) => (await ctx.db.query("conversations").collect()).length)).toBe(0);
  });

  test("opt-out: chave de HUMANO que age como agente também não dá o aceite; a que age como pessoa dá, com apiKeyId na auditoria", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const keyId = await t.run(async (ctx) => {
      await ctx.db.insert("optOuts", { organizationId: s.organizationId, phone: "5585999994444", source: "manual", createdAt: Date.now() } as any);
      const key = (await ctx.db.query("apiKeys").collect()).find((k) => k.name === AGENT_KEY)!;
      await ctx.db.patch(key._id, { actsAs: "agent" });
      return key._id;
    });
    const body = { channelConfigId: s.bridgeId, phone: "85 99999-4444", optOutAck: true };
    const refused = await call(t, AGENT_KEY, "POST", "/api/v1/conversations/start", body);
    expect(refused.status).toBe(403);
    expect(refused.json.code).toBe("human_ack_required");
    expect(await t.run(async (ctx) => (await ctx.db.query("conversations").collect()).length)).toBe(0);

    await t.run((ctx) => ctx.db.patch(keyId, { actsAs: "person" }));
    const ok = await call(t, AGENT_KEY, "POST", "/api/v1/conversations/start", body);
    expect(ok.status).toBe(201);
    const audits = await t.run((ctx) => ctx.db.query("auditLogs").collect());
    expect(audits.some((l) => (l.metadata as any)?.apiKeyId === keyId)).toBe(true);
  });

  test("telefone inválido e número sem WhatsApp → 400 com a mensagem PT-BR", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const bad = await call(t, AGENT_KEY, "POST", "/api/v1/conversations/start", { channelConfigId: s.bridgeId, phone: "123" });
    expect(bad.status).toBe(400);
    expect(bad.json.error).toMatch(/telefone/i);
    const none = await call(t, AGENT_KEY, "POST", "/api/v1/conversations/start", { channelConfigId: s.bridgeId, phone: "85 97777-0000" });
    expect(none.status).toBe(400);
    expect(none.json.error).toBe("Este número não tem WhatsApp — confira os dígitos");
    const missing = await call(t, AGENT_KEY, "POST", "/api/v1/conversations/start", { phone: "85 99999-4444" });
    expect(missing.status).toBe(400);
  });

  test("membro sem contacts:edit não cria contato novo (403)", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const res = await call(t, NOCONTACT_KEY, "POST", "/api/v1/conversations/start", { channelConfigId: s.bridgeId, phone: "85 99999-4444" });
    expect(res.status).toBe(403);
    expect(res.json.error).toBe("Permissão insuficiente para criar contatos");
  });

  test("chave com permissões próprias mais restritas que o membro vale como teto", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await t.run(async (ctx) => {
      const key = (await ctx.db.query("apiKeys").collect()).find((k) => k.name === AGENT_KEY)!;
      await ctx.db.patch(key._id, {
        permissions: {
          leads: "edit_own", contacts: "view", inbox: "reply", tasks: "view_all", reports: "view",
          team: "none", settings: "none", auditLogs: "none", apiKeys: "none", campaigns: "view",
        },
      } as any);
    });
    const res = await call(t, AGENT_KEY, "POST", "/api/v1/conversations/start", { channelConfigId: s.bridgeId, phone: "85 99999-4444" });
    expect(res.status).toBe(403);
  });
});

describe("POST /api/v1/conversations/start com content por agente (guardas do envio REST)", () => {
  async function asAi(t: TestConvex<typeof schema>, s: Awaited<ReturnType<typeof seed>>) {
    await t.run(async (ctx) => ctx.db.patch(s.agentId, { type: "ai" })); // a AGENT_KEY passa a ser de um membro IA
  }

  test("conversa que já existia, assumida por humano: 409 human_owns_conversation e nada sai; sem content reabre", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await asAi(t, s);
    const first = await call(t, AGENT_KEY, "POST", "/api/v1/conversations/start", { channelConfigId: s.bridgeId, phone: "85 99999-4444", content: "Oi" });
    expect(first.status).toBe(201);
    const humanId = await t.run(async (ctx) => {
      const id = await ctx.db.insert("teamMembers", {
        organizationId: s.organizationId, userId: await ctx.db.insert("users", {}), name: "Ana", role: "admin", type: "human",
        status: "active", createdAt: NOW, updatedAt: NOW,
      });
      await ctx.db.patch(first.json.conversationId, { aiPausedUntil: Number.MAX_SAFE_INTEGER });
      await ctx.db.patch(first.json.leadId, { assignedTo: id });
      return id;
    });
    const res = await call(t, AGENT_KEY, "POST", "/api/v1/conversations/start", { channelConfigId: s.bridgeId, phone: "85 99999-4444", content: "Oi de novo" });
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({ code: "human_owns_conversation", ownerMemberId: humanId });
    const messages = await t.run(async (ctx) => (await ctx.db.query("messages").collect()).filter((m) => !m.isInternal));
    expect(messages).toHaveLength(1);
    expect((await call(t, AGENT_KEY, "POST", "/api/v1/conversations/start", { channelConfigId: s.bridgeId, phone: "85 99999-4444" })).status).toBe(201);
  });

  /** Ana, pessoa da equipe, assume a conversa (o mesmo estado do "Assumir" do app). */
  async function anaAssumes(t: TestConvex<typeof schema>, organizationId: string, ids: Record<string, any>) {
    return await t.run(async (ctx) => {
      const id = await ctx.db.insert("teamMembers", {
        organizationId, userId: await ctx.db.insert("users", {}), name: "Ana", role: "admin", type: "human",
        status: "active", createdAt: NOW, updatedAt: NOW,
      } as any);
      await ctx.db.patch(ids.conversationId, { aiPausedUntil: Number.MAX_SAFE_INTEGER } as any);
      await ctx.db.patch(ids.leadId, { assignedTo: id } as any);
      return id;
    });
  }
  const START = "/api/v1/conversations/start";
  const PHONE = "85 99999-4444";

  test("mesmo lead em outro canal: pessoa assumiu a conversa do Instagram → /start com content no WhatsApp é 409 e nada é criado", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await asAi(t, s);
    const first = await call(t, AGENT_KEY, "POST", START, { channelConfigId: s.bridgeId, phone: PHONE });
    const humanId = await anaAssumes(t, s.organizationId, first.json);
    await t.run(async (ctx) => ctx.db.patch(first.json.conversationId, { channel: "instagram", channelConfigId: undefined } as any));
    const conversations = () => t.run(async (ctx) => (await ctx.db.query("conversations").collect()).length);

    const refused = await call(t, AGENT_KEY, "POST", START, { channelConfigId: s.bridgeId, phone: PHONE, content: "Oi" });
    expect(refused.status).toBe(409);
    expect(refused.json).toMatchObject({ code: "human_owns_conversation", ownerMemberId: humanId });
    expect(refused.json.nextStep).toBeTruthy();
    expect(await conversations()).toBe(1);
    expect(await t.run(async (ctx) => (await ctx.db.query("messages").collect()).length)).toBe(0);

    // Também quando a conversa do WhatsApp já existe e está livre (só a do Instagram é da pessoa).
    expect((await call(t, AGENT_KEY, "POST", START, { channelConfigId: s.bridgeId, phone: PHONE })).status).toBe(201);
    expect(await conversations()).toBe(2);
    expect((await call(t, AGENT_KEY, "POST", START, { channelConfigId: s.bridgeId, phone: PHONE, content: "Oi" })).status).toBe(409);

    // Conversa da pessoa arquivada não segura mais.
    await t.run(async (ctx) => ctx.db.patch(first.json.conversationId, { archivedAt: NOW }));
    expect((await call(t, AGENT_KEY, "POST", START, { channelConfigId: s.bridgeId, phone: PHONE, content: "Oi" })).status).toBe(201);
  });

  test("contorno 3: outro lead do contato não desvia o /start: com content 409, sem content devolve a conversa da pessoa", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await asAi(t, s);
    const first = await call(t, AGENT_KEY, "POST", START, { channelConfigId: s.bridgeId, phone: PHONE });
    const humanId = await anaAssumes(t, s.organizationId, first.json);
    await t.run(async (ctx) => {
      const lead = (await ctx.db.get(first.json.leadId))! as any;
      const { _id, _creationTime, assignedTo, ...rest } = lead;
      await ctx.db.insert("leads", { ...rest, title: "Outro" });
    });

    const refused = await call(t, AGENT_KEY, "POST", START, { channelConfigId: s.bridgeId, phone: PHONE, content: "Oi" });
    expect(refused.status).toBe(409);
    expect(refused.json).toMatchObject({ code: "human_owns_conversation", ownerMemberId: humanId });
    const opened = await call(t, AGENT_KEY, "POST", START, { channelConfigId: s.bridgeId, phone: PHONE });
    expect(opened.json).toMatchObject({ conversationId: first.json.conversationId, leadId: first.json.leadId, createdConversation: false });
    expect(await t.run(async (ctx) => (await ctx.db.query("conversations").collect()).length)).toBe(1);
    expect(await t.run(async (ctx) => (await ctx.db.query("messages").collect()).length)).toBe(0);
  });

  test("sem content: agente não troca o número nem desarquiva conversa que está com uma pessoa (409); pessoa troca", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await asAi(t, s);
    await t.run(async (ctx) => {
      await ctx.db.insert("apiKeys", {
        organizationId: s.organizationId, teamMemberId: await ctx.db.insert("teamMembers", {
          organizationId: s.organizationId, name: "Gestora", role: "admin", type: "human", status: "active", createdAt: NOW, updatedAt: NOW,
        } as any), name: "p", keyHash: await sha256Hex("hnb_test_start_person_4"), isActive: true, createdAt: NOW,
      });
    });
    const first = await call(t, AGENT_KEY, "POST", START, { channelConfigId: s.bridgeId, phone: PHONE });
    const conversation = () => t.run(async (ctx) => (await ctx.db.get(first.json.conversationId)) as any);
    const humanId = await anaAssumes(t, s.organizationId, first.json);

    const switched = await call(t, AGENT_KEY, "POST", START, { channelConfigId: s.metaId, contactId: first.json.contactId });
    expect(switched.status).toBe(409);
    expect(switched.json).toMatchObject({ code: "human_owns_conversation", ownerMemberId: humanId });
    expect(switched.json.nextStep).toBeTruthy();
    expect((await conversation()).channelConfigId).toBe(s.bridgeId);

    await t.run(async (ctx) => ctx.db.patch(first.json.conversationId, { archivedAt: NOW }));
    const unarchived = await call(t, AGENT_KEY, "POST", START, { channelConfigId: s.bridgeId, phone: PHONE });
    expect(unarchived.status).toBe(409);
    expect((await conversation()).archivedAt).toBe(NOW);

    const person = await call(t, "hnb_test_start_person_4", "POST", START, { channelConfigId: s.metaId, contactId: first.json.contactId });
    expect(person.status).toBe(201);
    expect(await conversation()).toMatchObject({ channelConfigId: s.metaId });
    expect((await conversation()).archivedAt).toBeUndefined();
  });

  test("opt-out: nextStep (\"nunca contorne\") só para o agente; a chave de pessoa pode dar o aceite e não recebe", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await t.run(async (ctx) => ctx.db.insert("optOuts", { organizationId: s.organizationId, phone: "5585999994444", source: "manual", createdAt: NOW }));
    const start = () => call(t, AGENT_KEY, "POST", "/api/v1/conversations/start", { channelConfigId: s.bridgeId, phone: "85 99999-4444" });
    const person = await start();
    expect(person.status).toBe(409);
    expect(person.json).toMatchObject({ optOut: true });
    expect(person.json).not.toHaveProperty("nextStep");
    await asAi(t, s);
    const agent = await start();
    expect(agent.status).toBe(409);
    expect(agent.json.nextStep).toMatch(/never override it on your own/);
  });

  test("repasse esperando uma pessoa no lead: /start com content é 409 handoffPending, com a conversa já aberta ou numa nova", async () => {
    for (const other of [false, true]) {
      const t = convexTest(schema, modules);
      const s = await seed(t);
      await asAi(t, s);
      const first = await call(t, AGENT_KEY, "POST", START, { channelConfigId: s.bridgeId, phone: PHONE });
      if (other) await t.run(async (ctx) => ctx.db.patch(first.json.conversationId, { channel: "instagram", channelConfigId: undefined } as any));
      expect((await call(t, AGENT_KEY, "POST", "/api/v1/leads/handoff", { leadId: first.json.leadId, reason: "Davi Moreira quer falar com alguém" })).status).toBe(201);
      const res = await call(t, AGENT_KEY, "POST", START, { channelConfigId: s.bridgeId, phone: PHONE, content: "Oi" });
      expect(res.status).toBe(409);
      expect(res.json).toMatchObject({ code: "human_owns_conversation", handoffPending: true, ownerMemberId: null });
      expect(res.json.nextStep).toMatch(/waiting for a person/);
      const counts = await t.run(async (ctx) => [(await ctx.db.query("conversations").collect()).length, (await ctx.db.query("messages").collect()).length]);
      expect(counts).toEqual([1, 0]);
    }
  });

  test("contorno: /start SEM content abre conversa nova no mesmo lead de uma pessoa, mas o send nela é 409", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await asAi(t, s);
    const first = await call(t, AGENT_KEY, "POST", START, { channelConfigId: s.bridgeId, phone: PHONE });
    const humanId = await anaAssumes(t, s.organizationId, first.json);
    await t.run(async (ctx) => ctx.db.patch(first.json.conversationId, { channel: "instagram", channelConfigId: undefined } as any));
    const opened = await call(t, AGENT_KEY, "POST", START, { channelConfigId: s.bridgeId, phone: PHONE });
    expect(opened.status).toBe(201);
    expect(opened.json).toMatchObject({ createdConversation: true, leadId: first.json.leadId });
    const sent = await call(t, AGENT_KEY, "POST", "/api/v1/conversations/send", { conversationId: opened.json.conversationId, content: "Oi" });
    expect(sent.status).toBe(409);
    expect(sent.json).toMatchObject({ code: "human_owns_conversation", ownerMemberId: humanId });
    expect(await t.run(async (ctx) => (await ctx.db.query("messages").collect()).length)).toBe(0);
  });

  test("repasse só pendente: /start sem content não troca o número nem desarquiva (409 handoffPending); no mesmo número reabre", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await asAi(t, s);
    const first = await call(t, AGENT_KEY, "POST", START, { channelConfigId: s.bridgeId, phone: PHONE });
    const conversation = () => t.run(async (ctx) => (await ctx.db.get(first.json.conversationId)) as any);
    expect((await call(t, AGENT_KEY, "POST", "/api/v1/leads/handoff", { leadId: first.json.leadId, reason: "Davi Moreira quer falar com alguém" })).status).toBe(201);
    expect((await call(t, AGENT_KEY, "POST", START, { channelConfigId: s.bridgeId, phone: PHONE })).status).toBe(201);

    const switched = await call(t, AGENT_KEY, "POST", START, { channelConfigId: s.metaId, contactId: first.json.contactId });
    expect(switched.status).toBe(409);
    expect(switched.json).toMatchObject({ code: "human_owns_conversation", handoffPending: true });
    expect(switched.json.nextStep).toMatch(/waiting for a person/);
    expect((await conversation()).channelConfigId).toBe(s.bridgeId);

    await t.run(async (ctx) => ctx.db.patch(first.json.conversationId, { archivedAt: NOW }));
    expect((await call(t, AGENT_KEY, "POST", START, { channelConfigId: s.bridgeId, phone: PHONE })).status).toBe(409);
    expect((await conversation()).archivedAt).toBe(NOW);
  });

  test("arquivar não é contorno: pessoa assumiu → archive do agente 409, desarquivar 409 e /start com content segue 409", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await asAi(t, s);
    const first = await call(t, AGENT_KEY, "POST", START, { channelConfigId: s.bridgeId, phone: PHONE });
    const { conversationId } = first.json;
    const archive = (archived: boolean) => call(t, AGENT_KEY, "POST", "/api/v1/conversations/archive", { conversationId, archived });
    const archivedAt = () => t.run(async (ctx) => ((await ctx.db.get(conversationId)) as any).archivedAt);
    // Sem pessoa atendendo, o agente arquiva e desarquiva como antes.
    expect((await archive(true)).status).toBe(200);
    expect((await archive(false)).status).toBe(200);

    const humanId = await anaAssumes(t, s.organizationId, first.json);
    await t.run(async (ctx) => ctx.db.patch(conversationId, { channel: "instagram", channelConfigId: undefined } as any));
    const refused = await archive(true);
    expect(refused.status).toBe(409);
    expect(refused.json).toMatchObject({ code: "human_owns_conversation", ownerMemberId: humanId });
    expect(refused.json.nextStep).toBeTruthy();
    expect(await archivedAt()).toBeNull(); // o `t.run` devolve undefined como null
    expect((await call(t, AGENT_KEY, "POST", START, { channelConfigId: s.bridgeId, phone: PHONE, content: "Oi" })).status).toBe(409);

    // A pessoa arquivou: o agente também não traz de volta.
    await t.run(async (ctx) => ctx.db.patch(conversationId, { archivedAt: NOW }));
    expect((await archive(false)).status).toBe(409);
    expect(await archivedAt()).toBe(NOW);
  });

  test("teto do agente: conversa nova com content conta e o estouro é 429 send_cap sem gravar nada", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await asAi(t, s);
    await t.run(async (ctx) => {
      await ctx.db.insert("agentSendCounters", {
        organizationId: s.organizationId, memberId: s.agentId, minuteStart: NOW - 10_000,
        minuteCount: 30, hourStart: NOW - 10_000, hourCount: 30, updatedAt: NOW,
      });
    });
    const res = await call(t, AGENT_KEY, "POST", "/api/v1/conversations/start", { channelConfigId: s.bridgeId, phone: "85 99999-4444", content: "Oi" });
    expect(res.status).toBe(429);
    expect(res.json).toMatchObject({ code: "send_cap", scope: "agent_minute" });
    expect(await t.run(async (ctx) => (await ctx.db.query("contacts").collect()).length)).toBe(0);
    // Sem content não é envio: não passa pelo teto.
    expect((await call(t, AGENT_KEY, "POST", "/api/v1/conversations/start", { channelConfigId: s.bridgeId, phone: "85 99999-4444" })).status).toBe(201);
  });

  test("conversa nova com content soma 1 no contador do agente", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await asAi(t, s);
    expect((await call(t, AGENT_KEY, "POST", "/api/v1/conversations/start", { channelConfigId: s.bridgeId, phone: "85 99999-4444", content: "Oi" })).status).toBe(201);
    const rows = await t.run(async (ctx) => await ctx.db.query("agentSendCounters").collect());
    expect(rows).toMatchObject([{ memberId: s.agentId, minuteCount: 1, hourCount: 1 }]);
  });

  test("contato \"não é cliente\" (pessoal/equipe) SEM conversa: 409 non_customer e nada criado nem enviado", async () => {
    for (const relation of ["personal", "team"] as const) {
      const t = convexTest(schema, modules);
      const s = await seed(t);
      await asAi(t, s);
      const contactId = await t.run(async (ctx) =>
        ctx.db.insert("contacts", {
          organizationId: s.organizationId, firstName: "Mãe", phone: "5585999994444", whatsappNumber: "5585999994444",
          relation, tags: [], createdAt: NOW, updatedAt: NOW,
        } as any)
      );
      const res = await call(t, AGENT_KEY, "POST", "/api/v1/conversations/start", { channelConfigId: s.bridgeId, contactId, content: "Oi" });
      expect(res.status, relation).toBe(409);
      expect(res.json).toMatchObject({ code: "non_customer" });
      const counts = await t.run(async (ctx) => ({
        conversations: (await ctx.db.query("conversations").collect()).length,
        leads: (await ctx.db.query("leads").collect()).length,
        messages: (await ctx.db.query("messages").collect()).length,
        counters: (await ctx.db.query("agentSendCounters").collect()).length,
      }));
      expect(counts).toEqual({ conversations: 0, leads: 0, messages: 0, counters: 0 });
      // Sem content não é envio: abrir a conversa continua liberado.
      expect((await call(t, AGENT_KEY, "POST", "/api/v1/conversations/start", { channelConfigId: s.bridgeId, contactId })).status).toBe(201);
    }
  });
});
