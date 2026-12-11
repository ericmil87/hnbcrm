/// <reference types="vite/client" />
/**
 * Painel v2, PR-2 (achado 13.3): a saudação automática do WhatsApp Business sai
 * do aparelho e não pode contar como primeira resposta humana.
 *
 *  - ingest (`conversations.internalReceiveDeviceMessage`): grava
 *    `metadata.autoReply` e pula `firstResponsePatch`;
 *  - reparo (`opsConversations.internalRestampFirstResponse`): dry run não
 *    escreve, execução real recarimba, `organizationId` limita à org.
 *  - PR-2b: a janela conta do INÍCIO DO TURNO e exige silêncio antes dele
 *    (resposta humana rápida numa rajada ou conversa em andamento não é
 *    automática); `unmarkFalse` e `internalUnmarkFalseAutoReplies` desfazem
 *    as marcas erradas.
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

describe("ingest do aparelho: início do turno e silêncio antes (PR-2b)", () => {
  const HUMAN_60 = "Oi! Temos sim, o valor é 150 reais e entregamos amanhã cedo."; // 60
  async function inboundAt(s: Seed, at: number, content = "oi") {
    vi.setSystemTime(at);
    return await inbound(s, content);
  }
  async function phoneAt(s: Seed, content: string, at: number) {
    vi.setSystemTime(at);
    return (await fromPhone(s, content, at))!;
  }

  test("primeira mensagem da conversa: saudação 2 s depois do início do turno continua automática", async () => {
    const s = await seedOrg("Org A");
    await inboundAt(s, T0);
    const id = await phoneAt(s, GREETING, T0 + 2_000);
    expect((await getMessage(id)).metadata?.autoReply).toBe(true);
    expect((await getConversation(s)).firstResponseAt).toBeUndefined();
  });

  test("resposta humana de 60 caracteres 3 s depois do ÚLTIMO de três inbounds espaçados não é automática e carimba", async () => {
    expect(HUMAN_60.length).toBe(60);
    const s = await seedOrg("Org A");
    await inboundAt(s, T0, "oi");
    await inboundAt(s, T0 + 20_000, "tudo bem?");
    await inboundAt(s, T0 + 40_000, "quanto custa?");
    const id = await phoneAt(s, HUMAN_60, T0 + 43_000);
    expect((await getMessage(id)).metadata?.autoReply).toBeUndefined();
    const conv = await getConversation(s);
    expect(conv.firstResponseAt).toBe(T0 + 43_000);
    expect(conv.firstResponderType).toBe("human");
  });

  test("inbound duplo rápido (0 s e 1,5 s) + saudação a 2,5 s do primeiro continua automática", async () => {
    const s = await seedOrg("Org A");
    await inboundAt(s, T0);
    await inboundAt(s, T0 + 1_500, "quero saber o preço");
    const id = await phoneAt(s, GREETING, T0 + 2_500);
    expect((await getMessage(id)).metadata?.autoReply).toBe(true);
  });

  test("nota interna no meio do turno não o quebra", async () => {
    const s = await seedOrg("Org A");
    await inboundAt(s, T0);
    const conv = await getConversation(s);
    await t.run(async (ctx) => {
      await ctx.db.insert("messages", {
        organizationId: s.organizationId, conversationId: conv._id, leadId: s.leadId, direction: "internal", senderType: "human",
        content: "nota", contentType: "text", isInternal: true, createdAt: T0 + 500,
      });
    });
    await inboundAt(s, T0 + 1_000, "alô");
    const id = await phoneAt(s, GREETING, T0 + 2_500);
    expect((await getMessage(id)).metadata?.autoReply).toBe(true);
  });

  test("mensagem anterior 30 s antes do turno: não automática (conversa em andamento)", async () => {
    const s = await seedOrg("Org A");
    await inboundAt(s, T0 - 60_000);
    await phoneAt(s, "ok", T0 - 30_000);
    await inboundAt(s, T0, "e o frete?");
    const id = await phoneAt(s, HUMAN_60, T0 + 2_000);
    expect((await getMessage(id)).metadata?.autoReply).toBeUndefined();
  });

  test("mensagem anterior 3 min antes do turno: automática", async () => {
    const s = await seedOrg("Org A");
    await inboundAt(s, T0 - 200_000);
    await phoneAt(s, "ok", T0 - 180_000);
    await inboundAt(s, T0, "voltei");
    const id = await phoneAt(s, GREETING, T0 + 2_000);
    expect((await getMessage(id)).metadata?.autoReply).toBe(true);
  });

  test("saída real no meio quebra o turno: o turno começa depois dela", async () => {
    const s = await seedOrg("Org A");
    // Sem a saída, o turno começaria a 130 s (fora da janela); com ela, começa no último inbound e o silêncio é de 125 s.
    await inboundAt(s, T0 - 130_000);
    await phoneAt(s, "ok", T0 - 125_000);
    await inboundAt(s, T0, "oi de novo");
    const id = await phoneAt(s, GREETING, T0 + 2_000);
    expect((await getMessage(id)).metadata?.autoReply).toBe(true);
  });

  test("turno maior que o lote lido: não automática; conversa inteira dentro do lote: automática", async () => {
    const long = await seedOrg("Org A");
    for (let i = 0; i < 9; i++) await inboundAt(long, T0 + i * 300, `m${i}`);
    const idLong = await phoneAt(long, GREETING, T0 + 8 * 300 + 1_000);
    expect((await getMessage(idLong)).metadata?.autoReply).toBeUndefined();

    const short = await seedOrg("Org B");
    for (let i = 0; i < 7; i++) await inboundAt(short, T0 + i * 300, `m${i}`);
    const idShort = await phoneAt(short, GREETING, T0 + 6 * 300 + 1_000);
    expect((await getMessage(idShort)).metadata?.autoReply).toBe(true);
  });
});

/** Insere uma conversa e mensagens cruas (sem passar pelo ingest), como o passado em PROD. */
async function seedRaw(
  s: Seed,
  conv: { firstResponseAt?: number; firstResponderType?: "human" | "ai" },
  msgs: Array<{ direction: "inbound" | "outbound"; at: number; content?: string; metadata?: Record<string, unknown>; senderType?: "human" | "ai" | "contact"; contentType?: "text" | "image" }>
) {
  return await t.run(async (ctx) => {
    const conversationId = await ctx.db.insert("conversations", {
      organizationId: s.organizationId, leadId: s.leadId, channel: "whatsapp", status: "active", messageCount: msgs.length,
      firstInboundAt: msgs.find((m) => m.direction === "inbound")!.at, ...conv, createdAt: T0, updatedAt: T0,
    });
    const ids: Array<Id<"messages">> = [];
    for (const m of msgs) {
      ids.push(await ctx.db.insert("messages", {
        organizationId: s.organizationId, conversationId, leadId: s.leadId, contentType: m.contentType ?? "text", isInternal: false,
        direction: m.direction, senderType: m.senderType ?? (m.direction === "inbound" ? "contact" : "human"),
        content: m.content ?? (m.direction === "inbound" ? "oi" : GREETING), metadata: m.metadata, createdAt: m.at,
      }));
    }
    return { conversationId, ids };
  });
}
const HUMAN_60_OP = "x".repeat(60);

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

describe("internalRestampFirstResponse: critério do turno e unmarkFalse (PR-2b)", () => {
  test("rajada: resposta humana 3 s depois do último inbound (9 s do início do turno) não recarimba nem marca", async () => {
    const s = await seedOrg("Org A");
    const { conversationId, ids } = await seedRaw(s, { firstResponseAt: T0 + 9_000, firstResponderType: "human" }, [
      { direction: "inbound", at: T0 },
      { direction: "inbound", at: T0 + 3_000 },
      { direction: "inbound", at: T0 + 6_000 },
      { direction: "outbound", at: T0 + 9_000, content: HUMAN_60_OP, metadata: { via: "device" } },
    ]);
    const r = await t.mutation(internal.opsConversations.internalRestampFirstResponse, { dryRun: false, organizationId: s.organizationId });
    expect(r).toMatchObject({ candidates: 1, unchanged: 1, restamped: 0, cleared: 0, messagesMarked: 0, falseMarksFound: 0 });
    const conv = await t.run(async (ctx) => (await ctx.db.get(conversationId))!);
    expect(conv.firstResponseAt).toBe(T0 + 9_000);
    expect((await getMessage(ids[3])).metadata?.autoReply).toBeUndefined();
  });

  test("mensagem antes do primeiro inbound (fora das 12 lidas) a 30 s: a saudação não é reconhecida", async () => {
    const s = await seedOrg("Org A");
    const { ids } = await seedRaw(s, { firstResponseAt: T0 + 2_000, firstResponderType: "human" }, [
      { direction: "outbound", at: T0 - 30_000, content: "Oi, tudo bem? Vi seu cadastro.", senderType: "human", metadata: { via: "device" } },
      { direction: "inbound", at: T0 },
      { direction: "outbound", at: T0 + 2_000, metadata: { via: "device" } },
    ]);
    // firstInboundAt é o do inbound (a saída anterior é abordagem ativa).
    const r = await t.mutation(internal.opsConversations.internalRestampFirstResponse, {});
    expect(r).toMatchObject({ candidates: 1, unchanged: 1, messagesMarked: 0 });
    expect((await getMessage(ids[2])).metadata?.autoReply).toBeUndefined();
  });

  test("unmarkFalse remove a marca falsa, mantém a verdadeira e recarimba", async () => {
    const s = await seedOrg("Org A");
    const { conversationId, ids } = await seedRaw(s, { firstResponseAt: T0 + 2_000, firstResponderType: "human" }, [
      { direction: "inbound", at: T0 },
      { direction: "outbound", at: T0 + 2_000, metadata: { via: "device", autoReply: true } },
      { direction: "inbound", at: T0 + 20_000 },
      { direction: "inbound", at: T0 + 24_000 },
      { direction: "outbound", at: T0 + 27_000, content: HUMAN_60_OP, metadata: { via: "device", autoReply: true } },
    ]);
    const greetingId = ids[1];
    const wrongId = ids[4];

    const plain = await t.mutation(internal.opsConversations.internalRestampFirstResponse, {});
    expect(plain).toMatchObject({ dryRun: true, cleared: 1, falseMarksFound: 1, messagesUnmarked: 0 });

    const dry = await t.mutation(internal.opsConversations.internalRestampFirstResponse, { unmarkFalse: true });
    expect(dry).toMatchObject({ dryRun: true, restamped: 1, falseMarksFound: 1, messagesUnmarked: 1 });
    expect((await getMessage(wrongId)).metadata?.autoReply).toBe(true);

    const real = await t.mutation(internal.opsConversations.internalRestampFirstResponse, { dryRun: false, unmarkFalse: true, organizationId: s.organizationId });
    expect(real).toMatchObject({ restamped: 1, messagesUnmarked: 1, totals: expect.objectContaining({ messagesUnmarked: 1 }) });
    expect((await getMessage(wrongId)).metadata).toEqual({ via: "device" });
    expect((await getMessage(greetingId)).metadata).toEqual({ via: "device", autoReply: true });
    const conv = await t.run(async (ctx) => (await ctx.db.get(conversationId))!);
    expect(conv.firstResponseAt).toBe(T0 + 27_000);
    expect(conv.firstResponderType).toBe("human");
  });
});

describe("opsConversations.internalUnmarkFalseAutoReplies", () => {
  /** Uma saudação marcada (verdadeira) e uma resposta humana marcada por engano (rajada). */
  async function seedMarks(s: Seed, base: number) {
    return await seedRaw(s, {}, [
      { direction: "inbound", at: base },
      { direction: "outbound", at: base + 2_000, metadata: { via: "device", autoReply: true } },
      { direction: "inbound", at: base + 200_000 },
      { direction: "inbound", at: base + 220_000 },
      { direction: "inbound", at: base + 240_000 },
      { direction: "outbound", at: base + 243_000, content: HUMAN_60_OP, metadata: { via: "device", autoReply: true } },
    ]);
  }

  test("dry run não escreve; real remove só as falsas; respeita organizationId e sinceMs", async () => {
    // `_creationTime` do convex-test segue o relógio falso mas nunca anda para trás: semeia em ordem cronológica.
    vi.setSystemTime(T0 - 2 * 86_400_000);
    const a = await seedOrg("Org A");
    const b = await seedOrg("Org B");
    vi.setSystemTime(T0 - 86_400_000);
    const oldA = await seedMarks(a, T0 - 86_400_000); // gravada antes de sinceMs
    vi.setSystemTime(T0 + 3_600_000);
    const newA = await seedMarks(a, T0);
    const newB = await seedMarks(b, T0);
    const sinceMs = T0;

    const dry = await t.mutation(internal.opsConversations.internalUnmarkFalseAutoReplies, { organizationId: a.organizationId, sinceMs });
    expect(dry).toMatchObject({
      dryRun: true, marked: 2, messagesUnmarked: 1, inconclusiveMarks: 0,
      unmarkedMessageIds: [newA.ids[5]], unmarkedConversationIds: [newA.conversationId], isDone: true,
    });
    expect((await getMessage(newA.ids[5])).metadata?.autoReply).toBe(true);

    const real = await t.mutation(internal.opsConversations.internalUnmarkFalseAutoReplies, { organizationId: a.organizationId, sinceMs, dryRun: false });
    expect(real).toMatchObject({ dryRun: false, marked: 2, messagesUnmarked: 1, isDone: true });
    expect((await getMessage(newA.ids[5])).metadata).toEqual({ via: "device" });
    expect((await getMessage(newA.ids[1])).metadata?.autoReply).toBe(true);
    // Antes de sinceMs e outra org: intactas.
    expect((await getMessage(oldA.ids[5])).metadata?.autoReply).toBe(true);
    expect((await getMessage(newB.ids[5])).metadata?.autoReply).toBe(true);
    const audits = await t.run(async (ctx) =>
      ctx.db.query("auditLogs").withIndex("by_organization", (q) => q.eq("organizationId", a.organizationId)).collect()
    );
    expect(audits).toHaveLength(1);

    // Sem org: pega a da Org B; a da Org A já foi; a antiga continua fora.
    const all = await t.mutation(internal.opsConversations.internalUnmarkFalseAutoReplies, { sinceMs, dryRun: false });
    expect(all).toMatchObject({ messagesUnmarked: 1, unmarkedMessageIds: [newB.ids[5]] });
    expect((await getMessage(oldA.ids[5])).metadata?.autoReply).toBe(true);
  });

  test("execução real encadeia as páginas até o fim", async () => {
    const a = await seedOrg("Org A");
    const m = await seedMarks(a, T0);
    const first = await t.mutation(internal.opsConversations.internalUnmarkFalseAutoReplies, { organizationId: a.organizationId, sinceMs: 0, dryRun: false, pageSize: 2 });
    expect(first.scheduledNext).toBe(true);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await getMessage(m.ids[5])).metadata).toEqual({ via: "device" });
    expect((await getMessage(m.ids[1])).metadata?.autoReply).toBe(true);
  });
});

const AWAY = "Estamos fora do horário. Retornamos amanhã às 8h, obrigado!";

describe("par saudação + ausência (PR-2b, revisão)", () => {
  for (const awayOffset of [0, 1_000]) {
    test(`ingest: par com a ausência a +${awayOffset} ms — as duas marcadas, nenhuma carimba; a resposta humana seguinte carimba`, async () => {
      const s = await seedOrg("Org A");
      vi.setSystemTime(T0 + 300); // inbound gravado pelo servidor 0,3 s depois do segundo truncado da saudação
      await inbound(s);
      vi.setSystemTime(T0 + 1_500);
      const g = (await fromPhone(s, GREETING, T0))!;
      const a = (await fromPhone(s, AWAY, T0 + awayOffset))!;
      expect((await getMessage(g)).metadata?.autoReply).toBe(true);
      expect((await getMessage(a)).metadata?.autoReply).toBe(true);
      let conv = await getConversation(s);
      expect(conv.firstResponseAt).toBeUndefined();

      vi.setSystemTime(T0 + 90_000);
      const real = (await fromPhone(s, "Oi! Já vi sua mensagem, te respondo em seguida.", T0 + 90_000))!;
      expect((await getMessage(real)).metadata?.autoReply).toBeUndefined();
      conv = await getConversation(s);
      expect(conv.firstResponseAt).toBe(T0 + 90_000);
      expect(conv.firstResponderType).toBe("human");
    });

    test(`ops: par com a ausência a +${awayOffset} ms — nenhuma desmarcada; restamp recarimba pela resposta real`, async () => {
      const s = await seedOrg("Org A");
      // Passado misto: a saudação já marcada ao vivo, a ausência não; carimbo contaminado pela ausência.
      const { conversationId, ids } = await seedRaw(s, { firstResponseAt: T0 + 1_000 + awayOffset, firstResponderType: "human" }, [
        { direction: "inbound", at: T0 + 300 },
        { direction: "outbound", at: T0 + 1_000, metadata: { via: "device", autoReply: true } },
        { direction: "outbound", at: T0 + 1_000 + awayOffset, content: AWAY, metadata: { via: "device" } },
        { direction: "outbound", at: T0 + 60_000, content: "ok, já te respondo", metadata: { via: "device" } },
      ]);
      const r = await t.mutation(internal.opsConversations.internalRestampFirstResponse, { dryRun: false, unmarkFalse: true, organizationId: s.organizationId });
      expect(r).toMatchObject({ restamped: 1, messagesMarked: 1, falseMarksFound: 0, messagesUnmarked: 0 });
      expect((await getMessage(ids[1])).metadata?.autoReply).toBe(true);
      expect((await getMessage(ids[2])).metadata?.autoReply).toBe(true);
      const conv = await t.run(async (ctx) => (await ctx.db.get(conversationId))!);
      expect(conv.firstResponseAt).toBe(T0 + 60_000);
      expect(conv.firstResponderType).toBe("human");

      // As duas marcadas: a op de desmarcar mantém as duas.
      const u = await t.mutation(internal.opsConversations.internalUnmarkFalseAutoReplies, { organizationId: s.organizationId, sinceMs: 0, dryRun: false });
      expect(u).toMatchObject({ marked: 2, messagesUnmarked: 0, inconclusiveMarks: 0 });
    });
  }
});

describe("leitura cortada nas ops não tira marca verdadeira (PR-2b, revisão)", () => {
  test("álbum de 9 fotos em 3 s + saudação a +1 s: marca mantida, inconclusiveMarks", async () => {
    const s = await seedOrg("Org A");
    const photos = Array.from({ length: 9 }, (_, i) => ({ direction: "inbound" as const, at: T0 + i * 375, content: "", contentType: "image" as const }));
    const { ids } = await seedRaw(s, { firstResponseAt: T0 + 4_000 + 50_000, firstResponderType: "human" }, [
      ...photos,
      { direction: "outbound", at: T0 + 4_000, metadata: { via: "device", autoReply: true } },
    ]);
    const greetingId = ids[9];
    const u = await t.mutation(internal.opsConversations.internalUnmarkFalseAutoReplies, { organizationId: s.organizationId, sinceMs: 0, dryRun: false });
    expect(u).toMatchObject({ marked: 1, messagesUnmarked: 0, inconclusiveMarks: 1 });
    expect((await getMessage(greetingId)).metadata?.autoReply).toBe(true);
  });

  test("restamp: falseMarksFound conta mesmo em conversa inconclusiva (nada escrito)", async () => {
    const s = await seedOrg("Org A");
    const msgs: Parameters<typeof seedRaw>[2] = [
      { direction: "inbound", at: T0 },
      // Aviso da agenda: não é resposta, mas é a mensagem anterior ao turno seguinte (sem silêncio).
      { direction: "outbound", at: T0 + 1_000, content: "Lembrete", metadata: { schedNotice: { event: "reminder_24h" } } },
      { direction: "inbound", at: T0 + 2_000 },
      { direction: "outbound", at: T0 + 3_000, content: HUMAN_60_OP, metadata: { via: "device", autoReply: true } },
    ];
    for (let i = 0; i < 8; i++) msgs.push({ direction: "inbound", at: T0 + 100_000 + i * 1_000 });
    const { ids } = await seedRaw(s, { firstResponseAt: T0 + 9_000, firstResponderType: "human" }, msgs);
    // Sem unmarkFalse a marca falsa segue pulada, não há resposta nas 12 lidas: inconclusiva, mas a marca falsa é contada.
    const r = await t.mutation(internal.opsConversations.internalRestampFirstResponse, { dryRun: false });
    expect(r).toMatchObject({ candidates: 1, inconclusive: 1, falseMarksFound: 1, messagesUnmarked: 0 });
    expect((await getMessage(ids[3])).metadata?.autoReply).toBe(true);
  });
});

describe("internalUnmarkFalseAutoReplies: countAll no dry run", () => {
  test("encadeia o dry run sem escrever", async () => {
    const s = await seedOrg("Org A");
    const { ids } = await seedRaw(s, {}, [
      { direction: "inbound", at: T0 },
      { direction: "outbound", at: T0 + 2_000, metadata: { via: "device", autoReply: true } },
      { direction: "inbound", at: T0 + 200_000 },
      { direction: "inbound", at: T0 + 240_000 },
      { direction: "outbound", at: T0 + 243_000, content: HUMAN_60_OP, metadata: { via: "device", autoReply: true } },
    ]);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const first = await t.mutation(internal.opsConversations.internalUnmarkFalseAutoReplies, { organizationId: s.organizationId, sinceMs: 0, countAll: true, pageSize: 2 });
    expect(first).toMatchObject({ dryRun: true, scheduledNext: true });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const summary = log.mock.calls.map((c) => String(c[0])).find((l) => l.includes("unmarkFalseAutoReplies"));
    log.mockRestore();
    expect(JSON.parse(summary!)).toMatchObject({ dryRun: true, marked: 2, messagesUnmarked: 1 });
    expect((await getMessage(ids[4])).metadata?.autoReply).toBe(true);
  });
});
