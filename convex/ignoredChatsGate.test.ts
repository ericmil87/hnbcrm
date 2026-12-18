/// <reference types="vite/client" />
/**
 * Contatos fora do CRM (1b): portão de entrada e recusas de saída.
 *
 * Par (número conectado, telefone) marcado: recebida, `fromMe`, histórico, mídia e ligação não criam
 * contato, lead, conversa, mensagem, `files`, blob, aviso, atividade nem webhook; o reforço dentro das
 * mutations limpa o anexo já gravado; outro telefone no mesmo número e o mesmo telefone em OUTRO número
 * seguem iguais; `ignoredCount` 0 com linha velha NÃO barra (contrato de zero leitura). Saída: envio,
 * encaminhar, REST/Telegram, Nova conversa, agendar/entregar, lead de membro de grupo, dispatch e
 * campanha recusam/pulam aquele par naquele número.
 *
 * As linhas de `ignoredChats` e o `ignoredCount` são gravados à mão (a porta de marcar é da tarefa 1c).
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { trackT } from "./lib/pendingJobs.test-helper";
import { api, internal } from "./_generated/api";
import { Id } from "./_generated/dataModel";
import schema from "./schema";
import { buildBridgeConfigSnapshot } from "./lib/bridgeSnapshot";
import { IGNORED_CHAT_SEND_ERROR } from "./lib/ignoredChats";
import { createLeadFromGroupMemberCore } from "./lib/groupMemberLead";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const HMAC_SECRET = "fake-bridge-hmac-secret-ignored";
const TEST_KEY = btoa("A".repeat(32));

// Celular BR: a marca é gravada numa grafia e o tráfego chega na outra (9º dígito).
const P13 = "5511999998888";
const P12 = "551199998888";
const OTHER = "5511977776666";

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("WA_BRIDGE_HMAC_SECRET", HMAC_SECRET);
  vi.stubEnv("CHANNEL_ENCRYPTION_KEY", TEST_KEY);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function setup() {
  return trackT(convexTest(schema, modules));
}

async function seed(t: TestConvex<typeof schema>) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org Fora",
      slug: "org-fora",
      settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
      createdAt: now,
      updatedAt: now,
    });
    const adminUserId = await ctx.db.insert("users", { email: "admin-fora@test.hnbcrm.com" });
    const adminId = await ctx.db.insert("teamMembers", {
      organizationId, userId: adminUserId, name: "Admin", role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now,
    });
    const boardId = await ctx.db.insert("boards", { organizationId, name: "Vendas", color: "#6366f1", isDefault: true, order: 0, createdAt: now, updatedAt: now });
    const stageId = await ctx.db.insert("stages", { organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now });
    // Assinante "*": sem ele `scheduleWebhookEvent` não agenda nada e a ausência não provaria nada.
    await ctx.db.insert("webhooks", { organizationId, name: "Assinante", url: "https://example.test/hook", events: ["*"], secret: "segredo-de-teste", isActive: true, createdAt: now });
    const bridge = (displayName: string, instance: string) =>
      ctx.db.insert("channelConfigs", {
        organizationId, channel: "whatsapp", provider: "bridge", displayName, status: "active",
        bridgeInstanceId: instance, bridgeBaseUrl: "https://wa-gw.example.test", bridgeSessionState: "connected",
        createdAt: now, updatedAt: now,
      });
    const configA = await bridge("Corretor A", "inst_a");
    const configB = await bridge("Empresa", "inst_b");
    const metaConfig = await ctx.db.insert("channelConfigs", {
      organizationId, channel: "whatsapp", provider: "meta", displayName: "Oficial", status: "active",
      phoneNumberId: "pn_fora", accessTokenEncrypted: "enc:tok", appSecretEncrypted: "enc:app", verifyToken: "vt-fora",
      createdAt: now, updatedAt: now,
    } as any);
    return { organizationId, adminUserId, adminId, boardId, stageId, configA, configB, metaConfig };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;

/** O que a porta de marcar (1c) faz no banco: a linha + o contador do número. */
async function markIgnored(t: TestConvex<typeof schema>, s: Seed, channelConfigId: Id<"channelConfigs">, phone: string) {
  await t.run(async (ctx) => {
    await ctx.db.insert("ignoredChats", { organizationId: s.organizationId, channelConfigId, phone, setBy: s.adminId, setAt: Date.now() });
    const cfg = await ctx.db.get(channelConfigId);
    await ctx.db.patch(channelConfigId, { ignoredCount: (cfg?.ignoredCount ?? 0) + 1 });
  });
}

async function footprint(t: TestConvex<typeof schema>) {
  return await t.run(async (ctx) => {
    const jobs = await ctx.db.system.query("_scheduled_functions").collect();
    return {
      contacts: (await ctx.db.query("contacts").collect()).length,
      leads: (await ctx.db.query("leads").collect()).length,
      conversations: (await ctx.db.query("conversations").collect()).length,
      messages: (await ctx.db.query("messages").collect()).length,
      files: (await ctx.db.query("files").collect()).length,
      blobs: (await ctx.db.system.query("_storage").collect()).length,
      notifications: (await ctx.db.query("notifications").collect()).length,
      activities: (await ctx.db.query("activities").collect()).length,
      // O gate agenda a mutation da fila (`webhookTrigger.internalEnqueueEvent`), não mais a action.
      webhookJobs: jobs.filter((j) => j.name.includes("internalEnqueueEvent")).length,
      otherJobs: jobs.filter((j) => !j.name.includes("internalIngestBridgeMessage")).length,
    };
  });
}

const EMPTY = { contacts: 0, leads: 0, conversations: 0, messages: 0, files: 0, blobs: 0, notifications: 0, activities: 0, webhookJobs: 0, otherJobs: 0 };

function bridgeMessage(over: Record<string, unknown> = {}) {
  return {
    externalId: "3EB0FORA01",
    from: P12,
    fromMe: false,
    profileName: "Mãe",
    timestamp: Date.now(),
    contentType: "text" as const,
    content: "oi filho",
    metadata: { bridgeType: "text" },
    ...over,
  };
}

async function snapshotOf(t: TestConvex<typeof schema>, configId: Id<"channelConfigs">) {
  const doc = await t.run(async (ctx) => ctx.db.get(configId));
  return buildBridgeConfigSnapshot(doc!);
}

async function sign(body: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(HMAC_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  return Array.from(new Uint8Array(mac)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function postBridge(t: TestConvex<typeof schema>, payload: unknown) {
  const body = JSON.stringify(payload);
  return await t.fetch("/webhooks/bridge", {
    method: "POST",
    body,
    headers: { "Content-Type": "application/json", "X-Hmac-Signature": await sign(body) },
  });
}

/** Contato + lead + conversa 1:1 já existentes (contato que fala com outro número, ou corrida com a marcação). */
async function seedConversation(t: TestConvex<typeof schema>, s: Seed, phone: string, channelConfigId: Id<"channelConfigs">) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const contactId = await ctx.db.insert("contacts", { organizationId: s.organizationId, phone, whatsappNumber: phone, tags: [], createdAt: now, updatedAt: now });
    const leadId = await ctx.db.insert("leads", {
      organizationId: s.organizationId, title: "Lead", contactId, boardId: s.boardId, stageId: s.stageId,
      value: 0, currency: "BRL", priority: "medium", temperature: "cold", tags: [], customFields: {},
      conversationStatus: "active", lastActivityAt: now, createdAt: now, updatedAt: now,
    });
    const conversationId = await ctx.db.insert("conversations", {
      organizationId: s.organizationId, leadId, channel: "whatsapp", channelConfigId, channelProvider: "bridge",
      status: "active", messageCount: 0, createdAt: now, updatedAt: now,
    } as any);
    return { contactId, leadId, conversationId };
  });
}

describe("entrada pelo bridge: par fora do CRM é descartado sem deixar rastro", () => {
  test("recebida pelo webhook: o snapshot leva ignoredCount e nada é gravado", async () => {
    const t = setup();
    const s = await seed(t);
    await markIgnored(t, s, s.configA, P13);

    const res = await postBridge(t, {
      type: "Message",
      instanceId: "inst_a",
      event: {
        Info: { ID: "3EB0FORAWH", Chat: `${P12}@s.whatsapp.net`, Sender: `${P12}@s.whatsapp.net`, IsFromMe: false, IsGroup: false, PushName: "Mãe", Timestamp: "2026-12-15T12:00:00Z", Type: "text" },
        Message: { conversation: "oi filho" },
      },
    });
    expect(res.status).toBe(200);
    const [job] = await t.run(async (ctx) =>
      (await ctx.db.system.query("_scheduled_functions").collect()).filter((j) => j.name.includes("internalIngestBridgeMessage"))
    );
    expect((job.args[0] as { config: { ignoredCount?: number } }).config.ignoredCount).toBe(1);

    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await footprint(t)).toEqual(EMPTY);
  });

  test("fromMe (enviada pelo celular) não cria nada", async () => {
    const t = setup();
    const s = await seed(t);
    await markIgnored(t, s, s.configA, P13);
    await t.action(internal.bridge.internalIngestBridgeMessage, {
      configId: s.configA,
      config: await snapshotOf(t, s.configA),
      message: bridgeMessage({ fromMe: true, profileName: undefined, content: "tô chegando" }),
    });
    expect(await footprint(t)).toEqual(EMPTY);
  });

  test("histórico importado (sem snapshot: relê o número) não cria nada", async () => {
    const t = setup();
    const s = await seed(t);
    await markIgnored(t, s, s.configA, P13);
    // `internalImportBridgeHistory` chama o MESMO ingest sem `config`, com `fromHistory`.
    await t.action(internal.bridge.internalIngestBridgeMessage, {
      configId: s.configA,
      message: bridgeMessage({ fromMe: true, externalId: "3EB0HIST01" }),
      fromHistory: true,
    });
    expect(await footprint(t)).toEqual(EMPTY);
  });

  test("mídia não é baixada nem gravada; ligação (call_log) também é descartada", async () => {
    const t = setup();
    const s = await seed(t);
    await markIgnored(t, s, s.configA, P13);
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const config = await snapshotOf(t, s.configA);
    await t.action(internal.bridge.internalIngestBridgeMessage, {
      configId: s.configA,
      config,
      message: bridgeMessage({
        externalId: "3EB0IMGFORA",
        contentType: "image",
        content: "[imagem]",
        media: { kind: "image", mimeType: "image/jpeg", descriptor: { directPath: "/v/fake", mediaKey: "ZmFrZQ==" } },
        metadata: { bridgeType: "image" },
      }),
    });
    await t.action(internal.bridge.internalIngestBridgeMessage, {
      configId: s.configA,
      config,
      message: bridgeMessage({ externalId: "3EB0CALL01", content: "[chamada de voz perdida]", metadata: { bridgeType: "call_log" } }),
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await footprint(t)).toEqual(EMPTY);
  });

  test("as duas grafias do 9º dígito são pegas (marca em 12, chega em 13)", async () => {
    const t = setup();
    const s = await seed(t);
    await markIgnored(t, s, s.configA, P12);
    await t.action(internal.bridge.internalIngestBridgeMessage, {
      configId: s.configA,
      config: await snapshotOf(t, s.configA),
      message: bridgeMessage({ from: P13 }),
    });
    expect(await footprint(t)).toEqual(EMPTY);
  });

  test("outro telefone no MESMO número segue igual (contato, lead, conversa, mensagem, webhook)", async () => {
    const t = setup();
    const s = await seed(t);
    await markIgnored(t, s, s.configA, P13);
    await t.action(internal.bridge.internalIngestBridgeMessage, {
      configId: s.configA,
      config: await snapshotOf(t, s.configA),
      message: bridgeMessage({ from: OTHER, externalId: "3EB0OTHER1" }),
    });
    const fp = await footprint(t);
    expect(fp).toMatchObject({ contacts: 1, leads: 1, conversations: 1, messages: 1 });
    expect(fp.webhookJobs).toBeGreaterThan(0);
  });

  test("o MESMO telefone em OUTRO número da conta entra normal", async () => {
    const t = setup();
    const s = await seed(t);
    await markIgnored(t, s, s.configA, P13);
    await t.action(internal.bridge.internalIngestBridgeMessage, {
      configId: s.configB,
      config: await snapshotOf(t, s.configB),
      message: bridgeMessage({ externalId: "3EB0EMPRESA" }),
    });
    const fp = await footprint(t);
    expect(fp).toMatchObject({ contacts: 1, leads: 1, conversations: 1, messages: 1 });
    const conv = await t.run(async (ctx) => (await ctx.db.query("conversations").collect())[0]);
    expect(conv.channelConfigId).toEqual(s.configB);
  });

  test("ignoredCount 0 com linha velha NÃO barra (o portão decide pelo contador, sem ler a tabela)", async () => {
    const t = setup();
    const s = await seed(t);
    await markIgnored(t, s, s.configA, P13);
    await t.run(async (ctx) => ctx.db.patch(s.configA, { ignoredCount: 0 }));
    const config = await snapshotOf(t, s.configA);
    expect(config.ignoredCount).toBeUndefined(); // o snapshot nem leva o campo
    await t.action(internal.bridge.internalIngestBridgeMessage, { configId: s.configA, config, message: bridgeMessage() });
    expect(await footprint(t)).toMatchObject({ contacts: 1, conversations: 1, messages: 1 });
  });
});

describe("entrada pela API oficial e pela REST", () => {
  test("API oficial: descarta antes do download e de contato/lead", async () => {
    const t = setup();
    const s = await seed(t);
    await markIgnored(t, s, s.metaConfig, P13);
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await t.action(internal.whatsapp.internalIngestMessage, {
      configId: s.metaConfig,
      message: { externalId: "wamid.FORA1", from: P13, timestamp: Date.now(), contentType: "image", content: "[imagem]", media: { id: "media-1", mimeType: "image/jpeg" } },
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await footprint(t)).toEqual(EMPTY);
  });

  test("REST /conversations/receive: forma de sucesso, nada gravado; telefone livre segue normal", async () => {
    const t = setup();
    const s = await seed(t);
    const KEY = "hnb_test_fora_rest_1";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(KEY));
    const keyHash = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
    await t.run(async (ctx) => ctx.db.insert("apiKeys", { organizationId: s.organizationId, teamMemberId: s.adminId, name: "k", keyHash, isActive: true, createdAt: Date.now() }));
    await markIgnored(t, s, s.configA, P13);
    const call = async (body: unknown) => {
      const res = await t.fetch("/api/v1/conversations/receive", {
        method: "POST",
        headers: { "X-API-Key": KEY, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: res.status, json: (await res.json()) as Record<string, unknown> };
    };

    const ignored = await call({ contactPhone: P12, content: "oi" });
    expect(ignored).toEqual({ status: 201, json: { success: true, messageId: null, leadId: null, contactId: null } });
    expect(await footprint(t)).toEqual(EMPTY);

    // Pelo `contactId` (contato que já existia, sem lead): nada criado; devolve o id que o cliente mandou.
    const contactId = await t.run(async (ctx) =>
      ctx.db.insert("contacts", { organizationId: s.organizationId, phone: P13, whatsappNumber: P13, tags: [], createdAt: Date.now(), updatedAt: Date.now() })
    );
    const byId = await call({ contactId, content: "oi" });
    expect(byId).toEqual({ status: 201, json: { success: true, messageId: null, leadId: null, contactId } });
    expect(await footprint(t)).toEqual({ ...EMPTY, contacts: 1 });

    const free = await call({ contactPhone: OTHER, content: "oi" });
    expect(free.status).toBe(201);
    expect(free.json.messageId).toBeTruthy();
  });
});

describe("reforço dentro das mutations de recebimento", () => {
  async function storedAttachment(t: TestConvex<typeof schema>, s: Seed) {
    return await t.run(async (ctx) => {
      const storageId = await ctx.storage.store(new Blob([new Uint8Array(16).fill(1)], { type: "image/jpeg" }));
      return await ctx.db.insert("files", {
        organizationId: s.organizationId, storageId, name: "x.jpg", mimeType: "image/jpeg", size: 16, fileType: "message_attachment", createdAt: Date.now(),
      });
    });
  }

  test("internalReceiveMessage e internalReceiveDeviceMessage com o par marcado: null, sem gravar, anexo e blob descartados", async () => {
    const t = setup();
    const s = await seed(t);
    // Corrida: o roteamento criou contato/lead ANTES da marcação (a varredura da 1c limpa esses dois).
    const { leadId } = await seedConversation(t, s, P13, s.configB);
    await t.run(async (ctx) => ctx.db.delete((await ctx.db.query("conversations").collect())[0]._id));
    await markIgnored(t, s, s.configA, P13);
    const before = await footprint(t);

    const fileA = await storedAttachment(t, s);
    const received = await t.mutation(internal.conversations.internalReceiveMessage, {
      organizationId: s.organizationId, leadId, channel: "whatsapp", channelConfigId: s.configA,
      content: "[imagem]", contentType: "image", attachments: [fileA], externalId: "3EB0R1", ignoredGate: { phone: P12 },
    });
    const fileB = await storedAttachment(t, s);
    const device = await t.mutation(internal.conversations.internalReceiveDeviceMessage, {
      organizationId: s.organizationId, leadId, channelConfigId: s.configA,
      content: "[imagem]", contentType: "image", attachments: [fileB], externalId: "3EB0D1", ignoredGate: { phone: P13 },
    });
    expect(received).toBeNull();
    expect(device).toBeNull();
    expect(await footprint(t)).toEqual(before);
  });

  test("sem o arg (job agendado antes da marcação) grava: fica para a varredura da marcação", async () => {
    const t = setup();
    const s = await seed(t);
    const { leadId } = await seedConversation(t, s, P13, s.configA);
    await markIgnored(t, s, s.configA, P13);
    const id = await t.mutation(internal.conversations.internalReceiveMessage, {
      organizationId: s.organizationId, leadId, channel: "whatsapp", channelConfigId: s.configA, content: "velho", externalId: "3EB0STALE",
    });
    expect(id).not.toBeNull();
  });
});

describe("eventos que não são mensagem: no-op para o par marcado", () => {
  test("reação, edição, apagar e recibo sem mensagem gravada não criam nada", async () => {
    const t = setup();
    const s = await seed(t);
    await markIgnored(t, s, s.configA, P13);
    const common = { organizationId: s.organizationId, channelConfigId: s.configA, targetExternalId: "3EB0ALVO", isGroup: false, fromMe: false, chatPhone: P13, at: Date.now() };
    expect(await t.mutation(internal.conversations.internalApplyReaction, { organizationId: s.organizationId, targetExternalId: "3EB0ALVO", emoji: "❤", sender: "contact", at: Date.now() })).toBeNull();
    expect(await t.mutation(internal.conversations.internalApplyMessageRevoke, common)).toBeNull();
    expect(await t.mutation(internal.conversations.internalApplyMessageEdit, { ...common, newContent: "editado" })).toBeNull();
    await t.mutation(internal.conversations.internalUpdateDeliveryStatus, { organizationId: s.organizationId, externalId: "3EB0ALVO", status: "read" });
    expect(await footprint(t)).toEqual(EMPTY);
  });

  test("presença pelo número marcado não acende a conversa do contato em outro número", async () => {
    const t = setup();
    const s = await seed(t);
    await seedConversation(t, s, P13, s.configB);
    await markIgnored(t, s, s.configA, P13);
    const presence = (instanceId: string) => ({
      type: "ChatPresence",
      instanceId,
      event: { Chat: `${P13}@s.whatsapp.net`, Sender: `${P13}@s.whatsapp.net`, State: "composing", IsFromMe: false, IsGroup: false },
    });
    const runtimeRows = async () => await t.run(async (ctx) => (await ctx.db.query("conversationRuntime").collect()).length);

    expect((await postBridge(t, presence("inst_a"))).status).toBe(200);
    expect(await runtimeRows()).toBe(0);
    expect((await postBridge(t, presence("inst_b"))).status).toBe(200);
    expect(await runtimeRows()).toBe(1); // controle: pelo número livre acende
  });

  test("foto de perfil pelo número marcado não mexe na foto guardada", async () => {
    const t = setup();
    const s = await seed(t);
    const { contactId } = await seedConversation(t, s, P13, s.configB);
    const future = Date.now() + 86_400_000;
    const avatarId = await t.run(async (ctx) =>
      ctx.db.insert("contactAvatars", { organizationId: s.organizationId, contactId, channelConfigId: s.configB, status: "ok", checkedAt: Date.now(), nextCheckAt: future })
    );
    await markIgnored(t, s, s.configA, P13);

    expect(await t.mutation(internal.contactAvatar.internalApplyPictureEvent, { channelConfigId: s.configA, phone: P12, remove: false })).toBe("ignored");
    expect((await t.run(async (ctx) => ctx.db.get(avatarId)))!.nextCheckAt).toBe(future);
    expect(await t.mutation(internal.contactAvatar.internalApplyPictureEvent, { channelConfigId: s.configB, phone: P13, remove: false })).toBe("expired");
  });
});

describe("saída: recusa naquele número", () => {
  async function seedOutbound(t: TestConvex<typeof schema>) {
    const s = await seed(t);
    const ignored = await seedConversation(t, s, P13, s.configA);
    const free = await seedConversation(t, s, OTHER, s.configA);
    await markIgnored(t, s, s.configA, P12);
    const asAdmin = t.withIdentity({ subject: `${s.adminUserId}|s1` });
    return { s, ignored, free, asAdmin };
  }

  test("sendMessage, internalSendMessage (REST/Telegram/Copiloto) e forwardMessage recusam com o texto PT-BR", async () => {
    const t = setup();
    const { s, ignored, free, asAdmin } = await seedOutbound(t);

    await expect(asAdmin.mutation(api.conversations.sendMessage, { conversationId: ignored.conversationId, content: "oi" })).rejects.toThrow(IGNORED_CHAT_SEND_ERROR);
    await expect(
      t.mutation(internal.conversations.internalSendMessage, { conversationId: ignored.conversationId, content: "oi", teamMemberId: s.adminId })
    ).rejects.toThrow(IGNORED_CHAT_SEND_ERROR);

    // Controle: o outro contato do mesmo número envia.
    const sourceId = await asAdmin.mutation(api.conversations.sendMessage, { conversationId: free.conversationId, content: "oi" });
    await expect(
      asAdmin.mutation(api.conversations.forwardMessage, { messageId: sourceId, targetConversationId: ignored.conversationId })
    ).rejects.toThrow(IGNORED_CHAT_SEND_ERROR);
    const msgs = await t.run(async (ctx) => ctx.db.query("messages").collect());
    expect(msgs.filter((m) => m.conversationId === ignored.conversationId)).toHaveLength(0);
  });

  test("template da API oficial (REST send-template) recusa no número oficial marcado", async () => {
    const t = setup();
    const s = await seed(t);
    const { conversationId } = await seedConversation(t, s, P13, s.metaConfig);
    await markIgnored(t, s, s.metaConfig, P13);
    await expect(
      t.mutation(internal.conversations.internalSendTemplate, { conversationId, teamMemberId: s.adminId, templateName: "retomar", languageCode: "pt_BR" })
    ).rejects.toThrow(IGNORED_CHAT_SEND_ERROR);
    expect(await t.run(async (ctx) => (await ctx.db.query("messages").collect()).length)).toBe(0);
  });

  test("agendar recusa; agendada que vence depois da marcação para no dispatch (última barreira), sem rede", async () => {
    const t = setup();
    const { s, ignored, asAdmin } = await seedOutbound(t);
    await expect(
      asAdmin.mutation(api.scheduledMessages.schedule, { conversationId: ignored.conversationId, content: "lembrete", scheduledAt: Date.now() + 3_600_000 })
    ).rejects.toThrow(IGNORED_CHAT_SEND_ERROR);

    const rowId = await t.run(async (ctx) =>
      ctx.db.insert("scheduledMessages", {
        organizationId: s.organizationId, conversationId: ignored.conversationId, content: "antes da marca", scheduledAt: Date.now() - 1000,
        status: "pending", createdBy: s.adminId, createdAt: Date.now() - 5000,
      })
    );
    // A entrega não relê o portão (marcar pela porta cancela as pendentes); a que escapou para no dispatch.
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await t.mutation(internal.scheduledMessages.deliver, { scheduledMessageId: rowId });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const row = (await t.run(async (ctx) => ctx.db.get(rowId)))!;
    const msg = (await t.run(async (ctx) => (row.sentMessageId ? ctx.db.get(row.sentMessageId) : null)))!;
    expect(msg.deliveryStatus).toBe("failed");
    expect(JSON.stringify(msg)).toContain(IGNORED_CHAT_SEND_ERROR);
    // Só o webhook de teste (assinante "*"); nada para o gateway.
    const gatewayCalls = fetchMock.mock.calls.filter((c) => !String((c as unknown[])[0]).startsWith("https://example.test/hook"));
    expect(gatewayCalls).toHaveLength(0);
  });

  test("Nova conversa: recusa no número marcado (antes do gateway), o mesmo telefone sai pelo outro número", async () => {
    const t = setup();
    const s = await seed(t);
    await markIgnored(t, s, s.configA, P13);
    const asAdmin = t.withIdentity({ subject: `${s.adminUserId}|s1` });
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      asAdmin.action(api.startConversation.startConversation, { organizationId: s.organizationId, channelConfigId: s.configA, phone: P12 })
    ).rejects.toThrow(IGNORED_CHAT_SEND_ERROR);
    expect(fetchMock).not.toHaveBeenCalled();
    await expect(
      asAdmin.mutation(internal.startConversation.internalStartConversation, { organizationId: s.organizationId, channelConfigId: s.configA, phone: P13, phoneIsCanonical: true })
    ).rejects.toThrow(IGNORED_CHAT_SEND_ERROR);
    expect(await footprint(t)).toMatchObject({ contacts: 0, leads: 0, conversations: 0 });

    const ok = await asAdmin.mutation(internal.startConversation.internalStartConversation, {
      organizationId: s.organizationId, channelConfigId: s.configB, phone: P13, phoneIsCanonical: true,
    });
    expect(ok.createdConversation).toBe(true);
  });

  test("lead de membro de grupo: recusa antes de criar contato/lead/conversa", async () => {
    const t = setup();
    const s = await seed(t);
    await markIgnored(t, s, s.configA, P13);
    await expect(
      t.run(async (ctx) => {
        const now = Date.now();
        const groupId = await ctx.db.insert("groupChats", {
          organizationId: s.organizationId, channelConfigId: s.configA, jid: "120363000000000001@g.us", subject: "Família",
          monitored: true, participants: [{ phone: P12, name: "Mãe", isAdmin: false, isSuperAdmin: false }], createdAt: now, updatedAt: now,
        } as any);
        const group = (await ctx.db.get(groupId))!;
        await createLeadFromGroupMemberCore(ctx, { group, participantKey: P12, actorId: s.adminId, actorType: "human" });
      })
    ).rejects.toThrow(IGNORED_CHAT_SEND_ERROR);
    expect(await footprint(t)).toMatchObject({ contacts: 0, leads: 0, conversations: 0 });
  });

  test("dispatch (última barreira dos automáticos): falha com o motivo, sem rede", async () => {
    const t = setup();
    const { s, ignored } = await seedOutbound(t);
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const messageId = await t.run(async (ctx) =>
      ctx.db.insert("messages", {
        organizationId: s.organizationId, conversationId: ignored.conversationId, leadId: ignored.leadId, direction: "outbound",
        senderType: "ai", content: "follow-up", contentType: "text", isInternal: false, createdAt: Date.now(),
      })
    );
    await t.action(internal.whatsapp.internalDispatchMessage, { messageId });
    const msg = (await t.run(async (ctx) => ctx.db.get(messageId)))!;
    expect(msg.deliveryStatus).toBe("failed");
    expect(JSON.stringify(msg)).toContain(IGNORED_CHAT_SEND_ERROR);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("campanha: destinatário fora do CRM no número da campanha é pulado com motivo próprio", () => {
  test("ignored_chat pula sem consultar o gateway; o outro destinatário sai", { timeout: 60_000 }, async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 5000 });
    vi.setSystemTime(Date.UTC(2026, 8, 8, 18)); // terça 15:00 BRT, dentro da janela
    const t = setup();
    const s = await seed(t);
    const asAdmin = t.withIdentity({ subject: `${s.adminUserId}|s1` });
    const configId = await asAdmin.action(api.channelConfigs.createChannelConfig, {
      organizationId: s.organizationId, channel: "whatsapp", provider: "bridge", displayName: "Campanhas",
      bridgeBaseUrl: "https://wuzapi.example.com", bridgeInstanceId: "inst_camp", bridgeToken: "fake-token-1234",
    });
    await t.run(async (ctx) => ctx.db.patch(configId, { bridgeConnectedAt: Date.now() - 30 * 86_400_000, bridgeSessionState: "connected", status: "active" }));
    await markIgnored(t, s, configId, "5511999990001");

    const calls: Array<{ url: string; body: any }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, body });
      if (url.endsWith("/user/check")) {
        const users = (body.Phone as string[]).map((p) => ({ Query: p, IsInWhatsapp: true, JID: `${p}@s.whatsapp.net` }));
        return new Response(JSON.stringify({ code: 200, success: true, data: { Users: users } }), { status: 200 });
      }
      if (url.includes("/chat/send/")) {
        return new Response(JSON.stringify({ code: 200, success: true, data: { Id: `3EB0C${calls.length}`, Details: "Sent" } }), { status: 200 });
      }
      return new Response(JSON.stringify({ code: 200, success: true, data: {} }), { status: 200 });
    }));

    const id = await asAdmin.mutation(api.campaigns.createCampaign, {
      organizationId: s.organizationId, name: "Camp", channelConfigId: configId,
      content: { kind: "text", variants: [{ text: "Oi, tudo bem?" }] },
      audience: { source: "manual", targetStageId: s.stageId, targetBoardId: s.boardId },
      safety: { checkNumbersFirst: true },
    });
    await asAdmin.mutation(api.campaigns.addManualRecipients, { campaignId: id, entries: [{ phone: "11 99999-0001" }, { phone: "11 99999-0002" }] });
    await asAdmin.mutation(api.campaigns.launchCampaign, { campaignId: id, consentAck: true, bridgeRiskAck: true });
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const rows = await t.run(async (ctx) => ctx.db.query("campaignRecipients").withIndex("by_campaign", (q) => q.eq("campaignId", id)).collect());
    const skipped = rows.find((r) => r.phone === "5511999990001")!;
    // Sem `lastError` ao lado do telefone: quem vê a campanha não aprende quem está fora do CRM.
    expect(skipped).toMatchObject({ status: "skipped", skipReason: "ignored_chat" });
    expect(skipped.lastError).toBeUndefined();
    expect(skipped.contactId).toBeUndefined();
    expect(rows.find((r) => r.phone === "5511999990002")!.status).toBe("sent");
    const touched = calls.filter((c) => JSON.stringify(c.body ?? {}).includes("99990001"));
    expect(touched).toHaveLength(0);
  });
});
