/// <reference types="vite/client" />
/**
 * Carimbos de contato do lead (PR-B): porta `lib/leadContact.ts` e os escritores ao vivo.
 *  - porta: Math.max (data antiga não regride), `lastTeamContactAt` = max(humano, IA), cliente/automático não
 *    mexem na equipe, `lastActivityAt`/`updatedAt` intocados, lead ausente = no-op;
 *  - escritores: inbound do cliente (e importado do histórico, que NÃO carimba), envio do app, nota interna,
 *    REST com chave de agente (IA) e de pessoa (humano), membro IA, Copiloto automático, celular (humano, com a
 *    data original), saudação automática e eco de outro app (automático), agendada (pelo autor), porta de saída
 *    com `none` e em grupo.
 * Campanha, boas-vindas, lembrete e aviso da agenda: asserts nos testes de ponta a ponta de cada um
 * (`campaignWorker`, `inboundLeadWelcome`, `schedReminder`, `schedCustomerNotice`).
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { stampLeadContact } from "./lib/leadContact";
import { applyOutboundMessageSideEffects } from "./lib/outboundSideEffects";
import { internalSendMessageCore } from "./conversations";
import { withMessageSearch } from "./lib/messageSearch";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
vi.setConfig({ testTimeout: 30_000 });

const T0 = new Date("2026-12-10T15:00:00Z").getTime();
const GREETING = "Olá! Recebemos sua mensagem e logo retornaremos. Obrigado!!!!!"; // 62 caracteres

let t: TestConvex<typeof schema>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  t = convexTest(schema, modules);
});
afterEach(async () => {
  await t.run(async (ctx) => {
    for (const job of await ctx.db.system.query("_scheduled_functions").collect()) {
      if (job.state.kind === "pending") await ctx.scheduler.cancel(job._id);
    }
  });
  vi.useRealTimers();
});

async function seed() {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Imobiliária Davi Moreira",
      slug: `org-${Math.random().toString(36).slice(2)}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
      createdAt: now,
      updatedAt: now,
    });
    const mk = async (name: string, type: "human" | "ai") => {
      const userId = type === "human" ? await ctx.db.insert("users", {}) : undefined;
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId,
        ...(userId ? { userId } : {}),
        name,
        role: type === "human" ? "admin" : "agent",
        type,
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
      return { userId, memberId };
    };
    const admin = await mk("Davi Moreira", "human");
    const ai = await mk("Atendente IA", "ai");
    const boardId = await ctx.db.insert("boards", { organizationId, name: "Funil", color: "#3b82f6", isDefault: true, order: 0, createdAt: now, updatedAt: now });
    const stageId = await ctx.db.insert("stages", { organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now });
    const contactId = await ctx.db.insert("contacts", { organizationId, firstName: "Helena", lastName: "Prado", tags: [], createdAt: now, updatedAt: now });
    const leadId = await ctx.db.insert("leads", {
      organizationId, title: "Apartamento Centro", contactId, boardId, stageId, value: 0, currency: "BRL", priority: "medium", temperature: "warm",
      tags: [], customFields: {}, conversationStatus: "new", lastActivityAt: now, createdAt: now, updatedAt: now,
    });
    return { organizationId, admin, ai, leadId, contactId };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;

let ext = 0;
const inbound = (s: Seed, extra: { metadata?: Record<string, unknown> } = {}) =>
  t.mutation(internal.conversations.internalReceiveMessage, {
    organizationId: s.organizationId,
    leadId: s.leadId,
    channel: "whatsapp",
    content: "oi, o apartamento ainda está disponível?",
    externalId: `in-${++ext}`,
    skipAiEnqueue: true,
    ...extra,
  });
const fromPhone = (s: Seed, content: string, sentAt: number, metadata?: Record<string, unknown>) =>
  t.mutation(internal.conversations.internalReceiveDeviceMessage, {
    organizationId: s.organizationId,
    leadId: s.leadId,
    content,
    externalId: `dev-${++ext}`,
    sentAt,
    ...(metadata ? { metadata } : {}),
  });
const getLead = (s: Seed) => t.run(async (ctx) => (await ctx.db.get(s.leadId))!);
const conversationOf = (s: Seed) =>
  t.run(async (ctx) => (await ctx.db.query("conversations").withIndex("by_lead", (q) => q.eq("leadId", s.leadId)).first())!);
const asAdmin = (s: Seed) => t.withIdentity({ subject: `${s.admin.userId}|s1` });

describe("porta stampLeadContact", () => {
  test("Math.max, equipe = max(humano, IA), cliente/automático fora da equipe, lastActivityAt e updatedAt intocados", async () => {
    const s = await seed();
    const before = await getLead(s);
    await t.run(async (ctx) => {
      expect(await stampLeadContact(ctx, s.leadId, { by: "human", at: T0 - 1_000 })).toBe(true);
      // mais antiga: não regride, não escreve
      expect(await stampLeadContact(ctx, s.leadId, { by: "human", at: T0 - 5_000 })).toBe(false);
      // IA mais antiga que o humano: grava a IA, equipe fica
      expect(await stampLeadContact(ctx, s.leadId, { by: "ai", at: T0 - 2_000 })).toBe(true);
      expect(await stampLeadContact(ctx, s.leadId, { by: "customer", at: T0 + 9_000 })).toBe(true);
      expect(await stampLeadContact(ctx, s.leadId, { by: "automated", at: T0 + 9_500 })).toBe(true);
    });
    let lead = await getLead(s);
    expect(lead).toMatchObject({
      lastHumanMessageAt: T0 - 1_000,
      lastAiMessageAt: T0 - 2_000,
      lastTeamContactAt: T0 - 1_000,
      lastCustomerMessageAt: T0 + 9_000,
      lastAutomatedMessageAt: T0 + 9_500,
    });
    expect(lead.lastActivityAt).toBe(before.lastActivityAt);
    expect(lead.updatedAt).toBe(before.updatedAt);

    // IA mais nova sobe a equipe; aceita o documento já lido.
    await t.run(async (ctx) => {
      const doc = (await ctx.db.get(s.leadId))!;
      expect(await stampLeadContact(ctx, doc, { by: "ai", at: T0 + 20_000 })).toBe(true);
    });
    lead = await getLead(s);
    expect(lead.lastTeamContactAt).toBe(T0 + 20_000);
    expect(lead.lastHumanMessageAt).toBe(T0 - 1_000);
  });

  test("lead inexistente ou nulo: no-op", async () => {
    const s = await seed();
    await t.run(async (ctx) => {
      await ctx.db.delete(s.leadId);
      expect(await stampLeadContact(ctx, s.leadId, { by: "human", at: T0 })).toBe(false);
      expect(await stampLeadContact(ctx, null, { by: "human", at: T0 })).toBe(false);
    });
  });
});

describe("escritores ao vivo", () => {
  test("inbound do cliente carimba só o cliente; importado do histórico não carimba", async () => {
    const s = await seed();
    await inbound(s);
    let lead = await getLead(s);
    expect(lead.lastCustomerMessageAt).toBe(T0);
    expect(lead.lastTeamContactAt).toBeUndefined();
    expect(lead.lastActivityAt).toBe(T0); // comportamento de sempre

    vi.setSystemTime(T0 + 60_000);
    await inbound(s, { metadata: { importedFromHistory: true } });
    lead = await getLead(s);
    expect(lead.lastCustomerMessageAt).toBe(T0);
  });

  test("REST /receive (viaApiReceive) conta como cliente", async () => {
    const s = await seed();
    await t.mutation(internal.conversations.internalReceiveMessage, {
      organizationId: s.organizationId,
      leadId: s.leadId,
      channel: "webchat",
      content: "mensagem pela API",
      externalId: `api-${++ext}`,
      viaApiReceive: true,
      actorMemberId: s.admin.memberId,
      apiKeyActsAs: "person",
      skipAiEnqueue: true,
    });
    expect((await getLead(s)).lastCustomerMessageAt).toBe(T0);
  });

  test("envio pelo app = humano; nota interna não carimba", async () => {
    const s = await seed();
    await inbound(s);
    const conversation = await conversationOf(s);

    vi.setSystemTime(T0 + 10_000);
    await asAdmin(s).mutation(api.conversations.sendMessage, { conversationId: conversation._id, content: "Nota: ligar amanhã", isInternal: true });
    let lead = await getLead(s);
    expect(lead.lastHumanMessageAt).toBeUndefined();
    expect(lead.lastTeamContactAt).toBeUndefined();

    vi.setSystemTime(T0 + 20_000);
    await asAdmin(s).mutation(api.conversations.sendMessage, { conversationId: conversation._id, content: "Olá Helena, está sim!" });
    lead = await getLead(s);
    expect(lead.lastHumanMessageAt).toBe(T0 + 20_000);
    expect(lead.lastTeamContactAt).toBe(T0 + 20_000);
    expect(lead.lastAiMessageAt).toBeUndefined();
    expect(lead.lastCustomerMessageAt).toBe(T0);
  });

  test("REST/MCP: chave de agente = IA; chave de pessoa = humano; membro IA = IA", async () => {
    const s = await seed();
    await inbound(s);
    const conversation = await conversationOf(s);

    vi.setSystemTime(T0 + 10_000);
    await t.mutation(internal.conversations.internalSendMessage, {
      conversationId: conversation._id, content: "resposta do robô", teamMemberId: s.admin.memberId, apiKeyActsAs: "agent",
    });
    let lead = await getLead(s);
    expect(lead.lastAiMessageAt).toBe(T0 + 10_000);
    expect(lead.lastHumanMessageAt).toBeUndefined();
    expect(lead.lastTeamContactAt).toBe(T0 + 10_000);

    vi.setSystemTime(T0 + 20_000);
    await t.mutation(internal.conversations.internalSendMessage, {
      conversationId: conversation._id, content: "resposta da pessoa", teamMemberId: s.admin.memberId, apiKeyActsAs: "person",
    });
    lead = await getLead(s);
    expect(lead.lastHumanMessageAt).toBe(T0 + 20_000);
    expect(lead.lastAiMessageAt).toBe(T0 + 10_000);
    expect(lead.lastTeamContactAt).toBe(T0 + 20_000);

    vi.setSystemTime(T0 + 30_000);
    await t.mutation(internal.conversations.internalSendMessage, {
      conversationId: conversation._id, content: "resposta do agente IA", teamMemberId: s.ai.memberId,
    });
    lead = await getLead(s);
    expect(lead.lastAiMessageAt).toBe(T0 + 30_000);
    expect(lead.lastTeamContactAt).toBe(T0 + 30_000);
  });

  test("Copiloto no modo automático do Telegram (contactAs: ai) conta como IA mesmo com membro humano", async () => {
    const s = await seed();
    await inbound(s);
    const conversation = await conversationOf(s);
    vi.setSystemTime(T0 + 5_000);
    await t.run(async (ctx) => {
      await internalSendMessageCore(ctx, {
        conversationId: conversation._id, content: "texto da IA", teamMemberId: s.admin.memberId, via: "telegram_auto", contactAs: "ai",
      });
    });
    const lead = await getLead(s);
    expect(lead.lastAiMessageAt).toBe(T0 + 5_000);
    expect(lead.lastHumanMessageAt).toBeUndefined();
  });

  test("celular: digitado = humano com a data original; histórico mais antigo não regride", async () => {
    const s = await seed();
    await inbound(s);
    vi.setSystemTime(T0 + 120_000);
    await fromPhone(s, "Oi Helena, vou te mandar as fotos agora mesmo pelo celular.", T0 + 90_000);
    let lead = await getLead(s);
    expect(lead.lastHumanMessageAt).toBe(T0 + 90_000);
    expect(lead.lastTeamContactAt).toBe(T0 + 90_000);

    await fromPhone(s, "mensagem antiga recuperada do histórico", T0 - 86_400_000, { importedFromHistory: true });
    lead = await getLead(s);
    expect(lead.lastHumanMessageAt).toBe(T0 + 90_000);
  });

  test("celular: saudação automática do WhatsApp Business = automático (equipe intocada)", async () => {
    const s = await seed();
    await inbound(s);
    vi.setSystemTime(T0 + 2_000);
    const id = (await fromPhone(s, GREETING, T0 + 2_000))!;
    const msg = await t.run(async (ctx) => (await ctx.db.get(id))!);
    expect(msg.metadata?.autoReply).toBe(true);
    const lead = await getLead(s);
    expect(lead.lastAutomatedMessageAt).toBe(T0 + 2_000);
    expect(lead.lastHumanMessageAt).toBeUndefined();
    expect(lead.lastTeamContactAt).toBeUndefined();
  });

  test("eco de outro app (Instagram/Messenger, viaApp other) = automático", async () => {
    const s = await seed();
    vi.setSystemTime(T0 + 3_000);
    await fromPhone(s, "mensagem do ManyChat", T0 + 3_000, { viaApp: "other" });
    const lead = await getLead(s);
    expect(lead.lastAutomatedMessageAt).toBe(T0 + 3_000);
    expect(lead.lastTeamContactAt).toBeUndefined();
  });

  test("mensagem agendada: carimba pelo autor (pessoa = humano, membro IA = IA)", async () => {
    const s = await seed();
    await inbound(s);
    const conversation = await conversationOf(s);
    const schedule = (createdBy: Id<"teamMembers">, at: number) =>
      t.run((ctx) =>
        ctx.db.insert("scheduledMessages", {
          organizationId: s.organizationId, conversationId: conversation._id, content: "lembrando da visita", scheduledAt: at,
          status: "pending", createdBy, createdAt: T0,
        })
      );
    vi.setSystemTime(T0 + 50_000);
    await t.mutation(internal.scheduledMessages.deliver, { scheduledMessageId: await schedule(s.admin.memberId, T0 + 50_000) });
    let lead = await getLead(s);
    expect(lead.lastHumanMessageAt).toBe(T0 + 50_000);

    vi.setSystemTime(T0 + 70_000);
    await t.mutation(internal.scheduledMessages.deliver, { scheduledMessageId: await schedule(s.ai.memberId, T0 + 70_000) });
    lead = await getLead(s);
    expect(lead.lastAiMessageAt).toBe(T0 + 70_000);
    expect(lead.lastTeamContactAt).toBe(T0 + 70_000);
  });

  test("porta de saída: `none` não carimba; `automated` só no automático; grupo (sem lead) não toca lead nenhum", async () => {
    const s = await seed();
    await inbound(s);
    const conversation = await conversationOf(s);
    const send = (conversationId: Id<"conversations">, contact: "none" | "automated", metadata: Record<string, unknown>) =>
      t.run(async (ctx) => {
        const conv = (await ctx.db.get(conversationId))!;
        const member = (await ctx.db.get(s.admin.memberId))!;
        const now = Date.now();
        const messageId = await ctx.db.insert("messages", withMessageSearch({
          organizationId: s.organizationId, conversationId, ...(conv.leadId ? { leadId: conv.leadId } : {}),
          direction: "outbound", senderId: member._id, senderType: "human", content: "x", contentType: "text", isInternal: false, metadata, createdAt: now,
        }));
        await applyOutboundMessageSideEffects(ctx, { conversation: conv, member, messageId, now, contact });
      });

    vi.setSystemTime(T0 + 10_000);
    await send(conversation._id, "none", { testCommand: true });
    let lead = await getLead(s);
    expect(lead.lastHumanMessageAt).toBeUndefined();
    expect(lead.lastAutomatedMessageAt).toBeUndefined();

    vi.setSystemTime(T0 + 20_000);
    await send(conversation._id, "automated", { campaign: {} });
    lead = await getLead(s);
    expect(lead.lastAutomatedMessageAt).toBe(T0 + 20_000);
    expect(lead.lastTeamContactAt).toBeUndefined();

    const groupId = await t.run((ctx) =>
      ctx.db.insert("conversations", {
        organizationId: s.organizationId, channel: "whatsapp", kind: "group", status: "active", messageCount: 0, createdAt: T0, updatedAt: T0,
      })
    );
    const snapshot = JSON.stringify(await getLead(s));
    vi.setSystemTime(T0 + 30_000);
    await send(groupId, "none", {});
    expect(JSON.stringify(await getLead(s))).toBe(snapshot);
  });
});

describe("escritores ao vivo: encaminhar, Nova conversa e template", () => {
  /** Segundo lead (com conversa aberta por inbound) para receber o encaminhamento. */
  async function secondLead(s: Seed) {
    const leadId = await t.run(async (ctx) => {
      const lead = (await ctx.db.get(s.leadId))!;
      const contactId = await ctx.db.insert("contacts", { organizationId: s.organizationId, firstName: "Otávio", lastName: "Reis", tags: [], createdAt: T0, updatedAt: T0 });
      return await ctx.db.insert("leads", {
        organizationId: s.organizationId, title: "Casa Praia", contactId, boardId: lead.boardId, stageId: lead.stageId, value: 0, currency: "BRL",
        priority: "medium", temperature: "warm", tags: [], customFields: {}, conversationStatus: "new", lastActivityAt: T0, createdAt: T0, updatedAt: T0,
      });
    });
    await t.mutation(internal.conversations.internalReceiveMessage, {
      organizationId: s.organizationId, leadId, channel: "whatsapp", content: "oi", externalId: `in2-${++ext}`, skipAiEnqueue: true,
    });
    const conversation = await t.run(async (ctx) => (await ctx.db.query("conversations").withIndex("by_lead", (q) => q.eq("leadId", leadId)).first())!);
    return { leadId, conversation };
  }

  test("encaminhar mensagem = humano no lead de destino", async () => {
    const s = await seed();
    await inbound(s);
    const source = await t.run(async (ctx) => (await ctx.db.query("messages").withIndex("by_lead", (q) => q.eq("leadId", s.leadId)).first())!);
    const target = await secondLead(s);
    vi.setSystemTime(T0 + 40_000);
    await asAdmin(s).mutation(api.conversations.forwardMessage, { messageId: source._id, targetConversationId: target.conversation._id });
    const lead = await t.run(async (ctx) => (await ctx.db.get(target.leadId))!);
    expect(lead.lastHumanMessageAt).toBe(T0 + 40_000);
    expect(lead.lastTeamContactAt).toBe(T0 + 40_000);
    expect(lead.lastAiMessageAt).toBeUndefined();
  });

  async function addChannels(s: Seed) {
    return await t.run(async (ctx) => {
      const bridgeId = await ctx.db.insert("channelConfigs", {
        organizationId: s.organizationId, channel: "whatsapp", provider: "bridge", displayName: "Bridge", status: "active",
        bridgeBaseUrl: "https://wuzapi.example.com", bridgeInstanceId: "inst_fake", bridgeTokenEncrypted: "enc:fake", bridgeTokenLast4: "fake",
        bridgeSessionState: "connected", createdAt: T0, updatedAt: T0,
      });
      const metaId = await ctx.db.insert("channelConfigs", {
        organizationId: s.organizationId, channel: "whatsapp", provider: "meta", displayName: "Oficial", status: "active",
        phoneNumberId: "pn_fake", accessTokenEncrypted: "enc:tok", accessTokenLast4: "1234", appSecretEncrypted: "enc:app", verifyToken: "vt",
        createdAt: T0, updatedAt: T0,
      });
      return { bridgeId, metaId };
    });
  }

  for (const [who, actsAs, field] of [
    ["pessoa", "person", "lastHumanMessageAt"],
    ["chave de agente", "agent", "lastAiMessageAt"],
  ] as const) {
    test(`Nova conversa (startConversationCore) com 1ª mensagem por ${who}`, async () => {
      const s = await seed();
      const { bridgeId } = await addChannels(s);
      vi.setSystemTime(T0 + 60_000);
      const r = await t.mutation(internal.startConversation.internalStartConversationForMember, {
        organizationId: s.organizationId, channelConfigId: bridgeId, phone: "5511990001234", firstName: "Lúcia",
        content: "Olá Lúcia, aqui é da imobiliária", actorMemberId: s.admin.memberId, apiKeyActsAs: actsAs,
      });
      const lead = await t.run(async (ctx) => (await ctx.db.get(r.leadId))!);
      expect(lead[field]).toBe(T0 + 60_000);
      expect(lead.lastTeamContactAt).toBe(T0 + 60_000);
      expect(lead[field === "lastHumanMessageAt" ? "lastAiMessageAt" : "lastHumanMessageAt"]).toBeUndefined();
    });

    test(`template do WhatsApp oficial por ${who}`, async () => {
      const s = await seed();
      const { metaId } = await addChannels(s);
      await inbound(s);
      const conversation = await conversationOf(s);
      await t.run((ctx) => ctx.db.patch(conversation._id, { channelConfigId: metaId }));
      vi.setSystemTime(T0 + 80_000);
      await t.mutation(internal.conversations.internalSendTemplate, {
        conversationId: conversation._id, teamMemberId: s.admin.memberId, templateName: "retomada", languageCode: "pt_BR", apiKeyActsAs: actsAs,
      });
      const lead = await getLead(s);
      expect(lead[field]).toBe(T0 + 80_000);
      expect(lead.lastTeamContactAt).toBe(T0 + 80_000);
    });
  }
});
