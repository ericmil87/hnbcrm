/// <reference types="vite/client" />
/**
 * Painel v2, PR-2 (achado 13.3): a saudação automática do WhatsApp Business sai
 * do aparelho e não pode contar como primeira resposta humana.
 *
 *  - ingest (`conversations.internalReceiveDeviceMessage`): grava
 *    `metadata.autoReply` e pula `firstResponsePatch`;
 *  - reparo (`opsConversations.internalRestampFirstResponse`): dry run não
 *    escreve, execução real recarimba, `organizationId` limita à org.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
// O primeiro teste paga a importação do grafo de conversations.ts; com a máquina carregada passa de 5 s.
vi.setConfig({ testTimeout: 20_000 });

const T0 = new Date("2026-11-20T15:00:00Z").getTime();
const GREETING = "Olá! Recebemos sua mensagem e logo retornaremos. Obrigado!!!!!"; // 62

let t: TestConvex<typeof schema>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  t = convexTest(schema, modules);
});
afterEach(() => {
  vi.useRealTimers();
});

async function seedOrg(name: string) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name,
      slug: `org-${Math.random().toString(36).slice(2)}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
      createdAt: now,
      updatedAt: now,
    });
    const boardId = await ctx.db.insert("boards", { organizationId, name: "Funil", color: "#3b82f6", isDefault: true, order: 0, createdAt: now, updatedAt: now });
    const stageId = await ctx.db.insert("stages", { organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now });
    const contactId = await ctx.db.insert("contacts", { organizationId, firstName: "Cliente", lastName: "Teste", tags: [], createdAt: now, updatedAt: now });
    const leadId = await ctx.db.insert("leads", {
      organizationId, title: "Lead", contactId, boardId, stageId, value: 0, currency: "BRL", priority: "medium", temperature: "warm", tags: [],
      customFields: {}, conversationStatus: "active", lastActivityAt: now, createdAt: now, updatedAt: now,
    });
    return { organizationId, leadId };
  });
}
type Seed = Awaited<ReturnType<typeof seedOrg>>;

let ext = 0;
async function inbound(s: Seed, content = "oi, quero saber o preço") {
  return await t.mutation(internal.conversations.internalReceiveMessage, {
    organizationId: s.organizationId,
    leadId: s.leadId,
    channel: "whatsapp",
    content,
    externalId: `in-${++ext}`,
    skipAiEnqueue: true,
  });
}
async function fromPhone(s: Seed, content: string, sentAt: number, metadata?: Record<string, unknown>) {
  return await t.mutation(internal.conversations.internalReceiveDeviceMessage, {
    organizationId: s.organizationId,
    leadId: s.leadId,
    content,
    externalId: `dev-${++ext}`,
    sentAt,
    ...(metadata ? { metadata } : {}),
  });
}
const getMessage = (id: Id<"messages">) => t.run(async (ctx) => (await ctx.db.get(id))!);
const getConversation = (s: Seed) =>
  t.run(async (ctx) => (await ctx.db.query("conversations").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).first())!);

describe("ingest do aparelho", () => {
  test("saudação de 62 caracteres 2 s depois é automática e não carimba; a resposta humana seguinte carimba", async () => {
    const s = await seedOrg("Org A");
    await inbound(s);
    vi.setSystemTime(T0 + 2_000);
    const greetingId = (await fromPhone(s, GREETING, T0 + 2_000))!;
    const greeting = await getMessage(greetingId);
    expect(greeting.metadata).toMatchObject({ via: "device", autoReply: true });
    let conv = await getConversation(s);
    expect(conv.firstInboundAt).toBe(T0);
    expect(conv.firstResponseAt).toBeUndefined();
    expect(conv.firstResponderType).toBeUndefined();

    vi.setSystemTime(T0 + 90_000);
    const realId = (await fromPhone(s, "Oi! Temos sim, te passo os valores agora.", T0 + 90_000))!;
    expect((await getMessage(realId)).metadata?.autoReply).toBeUndefined();
    conv = await getConversation(s);
    expect(conv.firstResponseAt).toBe(T0 + 90_000);
    expect(conv.firstResponderType).toBe("human");
  });

  test("'ok, pode' 3 s depois não é automática e carimba", async () => {
    const s = await seedOrg("Org A");
    await inbound(s);
    vi.setSystemTime(T0 + 3_000);
    const id = (await fromPhone(s, "ok, pode", T0 + 3_000))!;
    expect((await getMessage(id)).metadata?.autoReply).toBeUndefined();
    const conv = await getConversation(s);
    expect(conv.firstResponseAt).toBe(T0 + 3_000);
    expect(conv.firstResponderType).toBe("human");
  });

  test("texto longo 6 s depois não é automático", async () => {
    const s = await seedOrg("Org A");
    await inbound(s);
    vi.setSystemTime(T0 + 6_000);
    const id = (await fromPhone(s, GREETING, T0 + 6_000))!;
    expect((await getMessage(id)).metadata?.autoReply).toBeUndefined();
    expect((await getConversation(s)).firstResponseAt).toBe(T0 + 6_000);
  });

  test("histórico importado não é avaliado", async () => {
    const s = await seedOrg("Org A");
    await inbound(s);
    vi.setSystemTime(T0 + 2_000);
    const id = (await fromPhone(s, GREETING, T0 + 2_000, { importedFromHistory: true }))!;
    expect((await getMessage(id)).metadata?.autoReply).toBeUndefined();
  });
});

describe("opsConversations.internalRestampFirstResponse", () => {
  /** Conversa contaminada como em PROD: a saudação carimbou "humano" 2 s depois; a IA respondeu 14 s depois. */
  async function seedContaminated(s: Seed) {
    return await t.run(async (ctx) => {
      const conversationId = await ctx.db.insert("conversations", {
        organizationId: s.organizationId, leadId: s.leadId, channel: "whatsapp", status: "active", messageCount: 3,
        firstInboundAt: T0, firstResponseAt: T0 + 2_000, firstResponderType: "human", lastInboundAt: T0,
        createdAt: T0, updatedAt: T0,
      });
      const common = { organizationId: s.organizationId, conversationId, leadId: s.leadId, contentType: "text" as const, isInternal: false };
      await ctx.db.insert("messages", { ...common, direction: "inbound", senderType: "contact", content: "oi", createdAt: T0 });
      const greetingId = await ctx.db.insert("messages", { ...common, direction: "outbound", senderType: "human", content: GREETING, metadata: { via: "device" }, createdAt: T0 + 2_000 });
      await ctx.db.insert("messages", { ...common, direction: "outbound", senderType: "ai", content: "Oi! Como posso ajudar?", createdAt: T0 + 14_000 });
      return { conversationId, greetingId };
    });
  }

  test("dry run não escreve; execução real recarimba, marca a saudação e é idempotente", async () => {
    const s = await seedOrg("Org A");
    const { conversationId, greetingId } = await seedContaminated(s);

    const dry = await t.mutation(internal.opsConversations.internalRestampFirstResponse, {});
    expect(dry).toMatchObject({ dryRun: true, candidates: 1, restamped: 1, cleared: 0, messagesMarked: 1, marksNegativeDelta: 0, changedConversationIds: [conversationId] });
    let conv = await t.run(async (ctx) => (await ctx.db.get(conversationId))!);
    expect(conv.firstResponseAt).toBe(T0 + 2_000);
    expect(conv.firstResponderType).toBe("human");
    expect((await getMessage(greetingId)).metadata?.autoReply).toBeUndefined();

    const real = await t.mutation(internal.opsConversations.internalRestampFirstResponse, { dryRun: false, organizationId: s.organizationId });
    expect(real).toMatchObject({ dryRun: false, restamped: 1, messagesMarked: 1, isDone: true });
    conv = await t.run(async (ctx) => (await ctx.db.get(conversationId))!);
    expect(conv.firstResponseAt).toBe(T0 + 14_000);
    expect(conv.firstResponderType).toBe("ai");
    expect((await getMessage(greetingId)).metadata).toMatchObject({ via: "device", autoReply: true });
    const audits = await t.run(async (ctx) =>
      ctx.db.query("auditLogs").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).collect()
    );
    expect(audits).toHaveLength(1);

    const again = await t.mutation(internal.opsConversations.internalRestampFirstResponse, { dryRun: false, organizationId: s.organizationId });
    expect(again).toMatchObject({ candidates: 0, restamped: 0, cleared: 0, messagesMarked: 0 });
  });

  test("sem resposta real nas primeiras mensagens, limpa o carimbo", async () => {
    const s = await seedOrg("Org A");
    const { conversationId } = await t.run(async (ctx) => {
      const conversationId = await ctx.db.insert("conversations", {
        organizationId: s.organizationId, leadId: s.leadId, channel: "whatsapp", status: "active", messageCount: 2,
        firstInboundAt: T0, firstResponseAt: T0 + 1_000, firstResponderType: "human", createdAt: T0, updatedAt: T0,
      });
      const common = { organizationId: s.organizationId, conversationId, leadId: s.leadId, contentType: "text" as const, isInternal: false };
      await ctx.db.insert("messages", { ...common, direction: "inbound", senderType: "contact", content: "oi", createdAt: T0 });
      await ctx.db.insert("messages", { ...common, direction: "outbound", senderType: "human", content: GREETING, metadata: { via: "device" }, createdAt: T0 + 1_000 });
      return { conversationId };
    });
    const r = await t.mutation(internal.opsConversations.internalRestampFirstResponse, { dryRun: false });
    expect(r).toMatchObject({ cleared: 1, restamped: 0 });
    const conv = await t.run(async (ctx) => (await ctx.db.get(conversationId))!);
    expect(conv.firstResponseAt).toBeUndefined();
    expect(conv.firstResponderType).toBeUndefined();
  });

  test("organizationId limita à org", async () => {
    const a = await seedOrg("Org A");
    const b = await seedOrg("Org B");
    const ca = await seedContaminated(a);
    const cb = await seedContaminated(b);
    const r = await t.mutation(internal.opsConversations.internalRestampFirstResponse, { dryRun: false, organizationId: a.organizationId });
    expect(r).toMatchObject({ scanned: 1, restamped: 1, changedConversationIds: [ca.conversationId] });
    const convB = await t.run(async (ctx) => (await ctx.db.get(cb.conversationId))!);
    expect(convB.firstResponseAt).toBe(T0 + 2_000);
    expect(convB.firstResponderType).toBe("human");
    expect((await getMessage(cb.greetingId)).metadata?.autoReply).toBeUndefined();
  });

  test("12 mensagens importadas antigas antes do inbound não gastam a leitura: recarimba pela IA, não limpa", async () => {
    const s = await seedOrg("Org A");
    const { conversationId, greetingId } = await seedContaminated(s);
    await t.run(async (ctx) => {
      for (let i = 0; i < 12; i++) {
        await ctx.db.insert("messages", {
          organizationId: s.organizationId, conversationId, leadId: s.leadId, contentType: "text", isInternal: false,
          direction: "outbound", senderType: "human", content: `mensagem antiga ${i}`,
          metadata: { via: "device", importedFromHistory: true }, createdAt: T0 - 3 * 86_400_000 + i * 60_000,
        });
      }
    });
    const r = await t.mutation(internal.opsConversations.internalRestampFirstResponse, { dryRun: false, organizationId: s.organizationId });
    expect(r).toMatchObject({ restamped: 1, cleared: 0, inconclusive: 0, messagesMarked: 1 });
    const conv = await t.run(async (ctx) => (await ctx.db.get(conversationId))!);
    expect(conv.firstResponseAt).toBe(T0 + 14_000);
    expect(conv.firstResponderType).toBe("ai");
    expect((await getMessage(greetingId)).metadata?.autoReply).toBe(true);
  });

  test("saudação gravada 'antes' do inbound (relógios) conta em marksNegativeDelta", async () => {
    const s = await seedOrg("Org A");
    await t.run(async (ctx) => {
      const conversationId = await ctx.db.insert("conversations", {
        organizationId: s.organizationId, leadId: s.leadId, channel: "whatsapp", status: "active", messageCount: 3,
        firstInboundAt: T0, firstResponseAt: T0 + 3_000, firstResponderType: "human", createdAt: T0, updatedAt: T0,
      });
      const common = { organizationId: s.organizationId, conversationId, leadId: s.leadId, contentType: "text" as const, isInternal: false };
      await ctx.db.insert("messages", { ...common, direction: "outbound", senderType: "human", content: GREETING, metadata: { via: "device" }, createdAt: T0 - 800 });
      await ctx.db.insert("messages", { ...common, direction: "inbound", senderType: "contact", content: "oi", createdAt: T0 });
      await ctx.db.insert("messages", { ...common, direction: "outbound", senderType: "human", content: "ok, pode", metadata: { via: "device" }, createdAt: T0 + 3_000 });
    });
    const dry = await t.mutation(internal.opsConversations.internalRestampFirstResponse, {});
    expect(dry).toMatchObject({ candidates: 1, unchanged: 1, messagesMarked: 1, marksNegativeDelta: 1 });
  });

  test("leitura cortada sem resposta é inconclusiva: nada é escrito", async () => {
    const s = await seedOrg("Org A");
    const { conversationId, greetingId } = await t.run(async (ctx) => {
      const conversationId = await ctx.db.insert("conversations", {
        organizationId: s.organizationId, leadId: s.leadId, channel: "whatsapp", status: "active", messageCount: 14,
        firstInboundAt: T0, firstResponseAt: T0 + 1_000, firstResponderType: "human", createdAt: T0, updatedAt: T0,
      });
      const common = { organizationId: s.organizationId, conversationId, leadId: s.leadId, contentType: "text" as const, isInternal: false };
      await ctx.db.insert("messages", { ...common, direction: "inbound", senderType: "contact", content: "oi", createdAt: T0 });
      const greetingId = await ctx.db.insert("messages", { ...common, direction: "outbound", senderType: "human", content: GREETING, metadata: { via: "device" }, createdAt: T0 + 1_000 });
      for (let i = 0; i < 11; i++) {
        await ctx.db.insert("messages", { ...common, direction: "inbound", senderType: "contact", content: `mais ${i}`, createdAt: T0 + 10_000 + i * 1_000 });
      }
      // A resposta real está depois das 12 lidas.
      await ctx.db.insert("messages", { ...common, direction: "outbound", senderType: "human", content: "Oi! Já te respondo.", createdAt: T0 + 300_000 });
      return { conversationId, greetingId };
    });
    const r = await t.mutation(internal.opsConversations.internalRestampFirstResponse, { dryRun: false, organizationId: s.organizationId });
    expect(r).toMatchObject({ candidates: 1, inconclusive: 1, restamped: 0, cleared: 0, messagesMarked: 0, changedConversationIds: [] });
    const conv = await t.run(async (ctx) => (await ctx.db.get(conversationId))!);
    expect(conv.firstResponseAt).toBe(T0 + 1_000);
    expect(conv.firstResponderType).toBe("human");
    expect((await getMessage(greetingId)).metadata?.autoReply).toBeUndefined();
  });
});
