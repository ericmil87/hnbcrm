/// <reference types="vite/client" />
/**
 * Carteira por responsável (módulo `memberScope`), PR 2: lead POR NÚMERO no ingest.
 *
 * Com o módulo ligado, o cliente que fala com o número do corretor A e depois com o do corretor B
 * tem DOIS leads (cada um carimbado com o seu número) e DUAS conversas: a de A fica com o número e
 * o histórico de A; B nunca enxerga o que foi dito a A. Desligado, nada muda (um lead, uma conversa
 * que troca de número). A carteira nunca vai para `leads.assignedTo` (interruptor da IA).
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { toInboundRouteChannel } from "./lib/bridgeSnapshot";
import { evaluateEligibility } from "./attendant";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

let t: TestConvex<typeof schema>;

beforeEach(() => {
  vi.useFakeTimers();
  t = convexTest(schema, modules);
});
afterEach(() => {
  vi.useRealTimers();
});

const PHONE_X = "5511988887777";

type SeedOpts = {
  moduleOn: boolean;
  /** Números sem responsável (cenário "como hoje" com o módulo ligado). */
  noOwners?: boolean;
  /** Org com o atendente IA em "responder sozinha" + autoAssign. */
  ai?: boolean;
};

async function seed(opts: SeedOpts) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Imobiliária",
      slug: `org-${Math.random().toString(36).slice(2)}`,
      settings: {
        timezone: "America/Sao_Paulo",
        currency: "BRL",
        ...(opts.moduleOn ? { modules: { memberScope: true } } : {}),
        ...(opts.ai ? { aiConfig: { enabled: true, autoAssign: true, handoffThreshold: 0.8 } } : {}),
      },
      createdAt: now,
      updatedAt: now,
    });
    const mk = async (name: string, role: "admin" | "agent") => {
      const userId = await ctx.db.insert("users", { email: `${name.toLowerCase()}@example.test` });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId,
        userId,
        name,
        role,
        type: "human",
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
      return { userId, memberId };
    };
    const admin = await mk("Admin", "admin");
    const brokerA = await mk("CorretorA", "agent");
    const brokerB = await mk("CorretorB", "agent");
    let attendantId: Id<"teamMembers"> | null = null;
    if (opts.ai) {
      const org = (await ctx.db.get(organizationId))!;
      await ctx.db.patch(organizationId, {
        settings: {
          ...org.settings,
          aiConfig: { ...org.settings.aiConfig!, lgpdAck: { acceptedAt: now, acceptedBy: admin.memberId } },
        },
      });
      attendantId = await ctx.db.insert("teamMembers", {
        organizationId,
        name: "Ana (IA)",
        role: "ai",
        type: "ai",
        status: "active",
        agentProfile: { kind: "attendant", mode: "autopilot" },
        createdAt: now,
        updatedAt: now,
      });
    }
    const boardId = await ctx.db.insert("boards", {
      organizationId, name: "Funil", color: "#6366f1", isDefault: true, order: 0, createdAt: now, updatedAt: now,
    });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Novo", color: "#6366f1", order: 0,
      isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now,
    });
    // IA: Meta (bridge exigiria o aceite `bridgeAiAck`); o resto, bridge.
    const channel = async (displayName: string, owner: Id<"teamMembers">, n: string) =>
      await ctx.db.insert("channelConfigs", {
        organizationId,
        channel: "whatsapp",
        provider: opts.ai ? "meta" : "bridge",
        ...(opts.ai ? { phoneNumberId: `55500011${n}` } : {}),
        displayName,
        status: "active",
        ...(opts.noOwners ? {} : { ownerMemberIds: [owner] }),
        createdAt: now,
        updatedAt: now,
      });
    const chA = await channel("Número A", brokerA.memberId, "1");
    const chB = await channel("Número B", brokerB.memberId, "2");
    return { organizationId, admin, brokerA, brokerB, attendantId, boardId, stageId, chA, chB };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;
const as = (m: { userId: Id<"users"> }) => t.withIdentity({ subject: `${m.userId}|s1` });

let extSeq = 0;
/** Mesmo caminho do ingest: roteamento (contato + lead) pelo snapshot da config, depois a mensagem. */
async function inbound(s: Seed, channelConfigId: Id<"channelConfigs">, content: string, phone = PHONE_X) {
  const config = await t.run(async (ctx) => ctx.db.get(channelConfigId));
  const { leadId, contactId } = await t.mutation(internal.whatsapp.internalRouteInbound, {
    channel: toInboundRouteChannel(config!),
    waId: phone,
    profileName: "Cliente X",
  });
  const messageId = await t.mutation(internal.conversations.internalReceiveMessage, {
    organizationId: s.organizationId,
    leadId,
    channel: "whatsapp",
    channelConfigId,
    content,
    externalId: `ext-${++extSeq}`,
  });
  return { leadId, contactId, messageId: messageId! };
}

const leadsOf = (contactId: Id<"contacts">) =>
  t.run(async (ctx) => await ctx.db.query("leads").withIndex("by_contact", (q) => q.eq("contactId", contactId)).collect());
const conversationsOfOrg = (s: Seed) =>
  t.run(async (ctx) =>
    await ctx.db.query("conversations").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).collect(),
  );
const messagesOf = (conversationId: Id<"conversations">) =>
  t.run(async (ctx) =>
    await ctx.db
      .query("messages")
      .withIndex("by_conversation_and_created", (q) => q.eq("conversationId", conversationId))
      .collect(),
  );

describe("ingest com o módulo LIGADO: lead e conversa por número", () => {
  test("cliente fala com A e depois com B: dois leads, duas conversas, B nunca vê o que foi dito a A", async () => {
    const s = await seed({ moduleOn: true });
    const a1 = await inbound(s, s.chA, "mensagem para o corretor A");
    const b1 = await inbound(s, s.chB, "mensagem para o corretor B");
    expect(b1.contactId).toBe(a1.contactId);
    expect(b1.leadId).not.toBe(a1.leadId);

    const leads = await leadsOf(a1.contactId);
    expect(leads).toHaveLength(2);
    const leadA = leads.find((l) => l._id === a1.leadId)!;
    const leadB = leads.find((l) => l._id === b1.leadId)!;
    expect(leadA.channelConfigId).toBe(s.chA);
    expect(leadB.channelConfigId).toBe(s.chB);
    // A carteira não vai para `assignedTo` (interruptor da IA).
    expect(leadA.assignedTo).toBeUndefined();
    expect(leadB.assignedTo).toBeUndefined();

    const convs = await conversationsOfOrg(s);
    expect(convs).toHaveLength(2);
    const convA = convs.find((c) => c.leadId === a1.leadId)!;
    const convB = convs.find((c) => c.leadId === b1.leadId)!;
    expect(convA.channelConfigId).toBe(s.chA);
    expect(convB.channelConfigId).toBe(s.chB);
    expect((await messagesOf(convA._id)).map((m) => m.content)).toEqual(["mensagem para o corretor A"]);
    expect((await messagesOf(convB._id)).map((m) => m.content)).toEqual(["mensagem para o corretor B"]);

    // Como B: a lista e as mensagens nunca trazem o texto dito a A.
    const listB = await as(s.brokerB).query(api.conversations.getConversations, { organizationId: s.organizationId });
    expect(JSON.stringify(listB)).not.toContain("corretor A");
    expect(JSON.stringify(listB)).toContain(convB._id);
    expect(JSON.stringify(listB)).not.toContain(convA._id);
    expect(await as(s.brokerB).query(api.conversations.getMessages, { conversationId: convA._id })).toEqual([]);
    const msgsB = await as(s.brokerB).query(api.conversations.getMessages, { conversationId: convB._id });
    expect(JSON.stringify(msgsB)).toContain("corretor B");
    expect(JSON.stringify(msgsB)).not.toContain("corretor A");

    // Como A: o espelho.
    const listA = await as(s.brokerA).query(api.conversations.getConversations, { organizationId: s.organizationId });
    expect(JSON.stringify(listA)).not.toContain("corretor B");

    // Admin vê as duas.
    const listAdmin = await as(s.admin).query(api.conversations.getConversations, { organizationId: s.organizationId });
    expect(JSON.stringify(listAdmin)).toContain(convA._id);
    expect(JSON.stringify(listAdmin)).toContain(convB._id);
  });

  test("segunda mensagem no número A reaproveita o lead de A (sem terceiro lead)", async () => {
    const s = await seed({ moduleOn: true });
    const a1 = await inbound(s, s.chA, "oi A");
    const b1 = await inbound(s, s.chB, "oi B");
    const a2 = await inbound(s, s.chA, "de novo A");
    expect(a2.leadId).toBe(a1.leadId);
    expect(await leadsOf(a1.contactId)).toHaveLength(2);
    const convs = await conversationsOfOrg(s);
    expect(convs).toHaveLength(2);
    const convA = convs.find((c) => c.leadId === a1.leadId)!;
    expect(convA.channelConfigId).toBe(s.chA);
    expect((await messagesOf(convA._id)).map((m) => m.content)).toEqual(["oi A", "de novo A"]);
    expect(convs.find((c) => c.leadId === b1.leadId)!.channelConfigId).toBe(s.chB);
  });

  test("lead legado sem número com conversa no A: mensagem no A adota e carimba; no B cria lead novo", async () => {
    const s = await seed({ moduleOn: true });
    const { contactId, legacyLeadId } = await t.run(async (ctx) => {
      const now = Date.now();
      const contactId = await ctx.db.insert("contacts", {
        organizationId: s.organizationId, firstName: "Cliente", phone: PHONE_X, whatsappNumber: PHONE_X,
        tags: [], createdAt: now, updatedAt: now,
      });
      const legacyLeadId = await ctx.db.insert("leads", {
        organizationId: s.organizationId, title: "Legado", contactId, boardId: s.boardId, stageId: s.stageId,
        value: 0, currency: "BRL", priority: "medium", temperature: "cold", tags: [], customFields: {},
        conversationStatus: "active", lastActivityAt: now, createdAt: now, updatedAt: now,
      });
      await ctx.db.insert("conversations", {
        organizationId: s.organizationId, leadId: legacyLeadId, channel: "whatsapp", channelConfigId: s.chA,
        status: "active", messageCount: 0, createdAt: now, updatedAt: now,
      });
      return { contactId, legacyLeadId };
    });
    const a1 = await inbound(s, s.chA, "volta no A");
    expect(a1.contactId).toBe(contactId);
    expect(a1.leadId).toBe(legacyLeadId);
    expect((await t.run(async (ctx) => ctx.db.get(legacyLeadId)))!.channelConfigId).toBe(s.chA);

    const b1 = await inbound(s, s.chB, "agora no B");
    expect(b1.leadId).not.toBe(legacyLeadId);
    const leads = await leadsOf(contactId);
    expect(leads).toHaveLength(2);
    expect(leads.find((l) => l._id === b1.leadId)!.channelConfigId).toBe(s.chB);
    const convs = await conversationsOfOrg(s);
    expect(convs.find((c) => c.leadId === legacyLeadId)!.channelConfigId).toBe(s.chA);
  });

  test("números SEM responsável e nenhum lead carimbado: como hoje (um lead, a conversa troca de número)", async () => {
    const s = await seed({ moduleOn: true, noOwners: true });
    const a1 = await inbound(s, s.chA, "oi A");
    const b1 = await inbound(s, s.chB, "oi B");
    expect(b1.leadId).toBe(a1.leadId);
    const leads = await leadsOf(a1.contactId);
    expect(leads).toHaveLength(1);
    expect(leads[0].channelConfigId).toBeUndefined();
    const convs = await conversationsOfOrg(s);
    expect(convs).toHaveLength(1);
    expect(convs[0].channelConfigId).toBe(s.chB);
  });
});

describe("ingest com o módulo DESLIGADO: nada muda", () => {
  test("mesma sequência: UM lead, UMA conversa que passa para o número B, lead sem número", async () => {
    const s = await seed({ moduleOn: false });
    const a1 = await inbound(s, s.chA, "oi A");
    const b1 = await inbound(s, s.chB, "oi B");
    expect(b1.leadId).toBe(a1.leadId);
    const leads = await leadsOf(a1.contactId);
    expect(leads).toHaveLength(1);
    expect(leads[0].channelConfigId).toBeUndefined();
    const convs = await conversationsOfOrg(s);
    expect(convs).toHaveLength(1);
    expect(convs[0].channelConfigId).toBe(s.chB);
    expect((await messagesOf(convs[0]._id)).map((m) => m.content)).toEqual(["oi A", "oi B"]);
  });
});

describe("armadilha da IA: a carteira nunca vira `assignedTo`", () => {
  async function aiScenario(moduleOn: boolean) {
    const s = await seed({ moduleOn, ai: true });
    const r = await inbound(s, s.chA, "quero ver o apartamento");
    const state = await t.run(async (ctx) => {
      const lead = (await ctx.db.get(r.leadId))!;
      const conversation = (await ctx.db
        .query("conversations")
        .withIndex("by_lead_and_channel", (q) => q.eq("leadId", r.leadId).eq("channel", "whatsapp"))
        .first())!;
      return {
        lead,
        conversation,
        org: await ctx.db.get(s.organizationId),
        agent: await ctx.db.get(s.attendantId!),
        contact: lead.contactId ? await ctx.db.get(lead.contactId) : null,
      };
    });
    return { s, r, ...state };
  }

  test("número com dono, autopilot + autoAssign: o lead fica com o atendente (igual ao módulo desligado) e a IA é elegível", async () => {
    const on = await aiScenario(true);
    const off = await aiScenario(false);
    expect(on.lead.assignedTo).toBe(on.s.attendantId);
    expect(on.lead.assignedTo).not.toBe(on.s.brokerA.memberId);
    expect(off.lead.assignedTo).toBe(off.s.attendantId);
    expect(on.lead.channelConfigId).toBe(on.s.chA);

    const verdict = evaluateEligibility({
      org: on.org,
      agent: on.agent,
      conversation: on.conversation as Doc<"conversations">,
      lead: on.lead,
      contact: on.contact,
      channelProvider: "meta",
      aiReplyCountConversation: 0,
      aiReplyCountLastHour: 0,
      now: Date.now(),
    });
    expect(verdict).toEqual({ ok: true });

    // Caminho real do enqueue: nenhum item "skipped" com `lead_de_humano`.
    await t.mutation(internal.attendant.internalEnqueueFromInbound, { messageId: on.r.messageId });
    const queue = await t.run(async (ctx) =>
      (await ctx.db.query("aiReplyQueue").collect()).filter((q) => q.conversationId === on.conversation._id),
    );
    expect(queue.length).toBeGreaterThan(0);
    expect(queue.some((q) => q.status === "skipped" && q.error === "lead_de_humano")).toBe(false);
    expect(queue.some((q) => q.status !== "skipped")).toBe(true);
  });
});

describe("backfill opsMemberScope.internalBackfillLeadChannel", () => {
  async function seedLegacy(s: Seed) {
    return await t.run(async (ctx) => {
      const now = Date.now();
      const mkLead = async (title: string, phone: string) => {
        const contactId = await ctx.db.insert("contacts", {
          organizationId: s.organizationId, firstName: title, phone, tags: [], createdAt: now, updatedAt: now,
        });
        return await ctx.db.insert("leads", {
          organizationId: s.organizationId, title, contactId, boardId: s.boardId, stageId: s.stageId,
          value: 0, currency: "BRL", priority: "medium", temperature: "cold", tags: [], customFields: {},
          conversationStatus: "active", lastActivityAt: now, createdAt: now, updatedAt: now,
        });
      };
      const conv = async (leadId: Id<"leads">, channelConfigId: Id<"channelConfigs">) =>
        await ctx.db.insert("conversations", {
          organizationId: s.organizationId, leadId, channel: "whatsapp", channelConfigId,
          status: "active", messageCount: 0, createdAt: now, updatedAt: now,
        });
      const l1 = await mkLead("Um", "5511900000001");
      const l2 = await mkLead("Dois", "5511900000002");
      const l3 = await mkLead("Tres", "5511900000003"); // conversas em dois números
      await conv(l1, s.chA);
      await conv(l2, s.chB);
      await conv(l3, s.chA);
      await conv(l3, s.chB);
      // Grupo (sem lead) é ignorado.
      await ctx.db.insert("conversations", {
        organizationId: s.organizationId, channel: "whatsapp", channelConfigId: s.chA, kind: "group",
        status: "active", messageCount: 0, createdAt: now, updatedAt: now,
      });
      return { l1, l2, l3 };
    });
  }
  const leadChannel = (id: Id<"leads">) => t.run(async (ctx) => (await ctx.db.get(id))!.channelConfigId ?? null);

  test("dry run conta e não escreve; real carimba; segunda execução não escreve; conflito contado", async () => {
    const s = await seed({ moduleOn: true });
    const { l1, l2, l3 } = await seedLegacy(s);

    const dry = await t.mutation(internal.opsMemberScope.internalBackfillLeadChannel, { organizationId: s.organizationId });
    expect(dry).toMatchObject({ dryRun: true, moduleOn: true, scanned: 5, stamped: 3, conflicts: 1, skipped: 1, isDone: true });
    expect(await leadChannel(l1)).toBeNull();

    // Página pequena: força a re-agenda por cursor.
    const real = await t.mutation(internal.opsMemberScope.internalBackfillLeadChannel, {
      organizationId: s.organizationId, dryRun: false, pageSize: 2,
    });
    expect(real.scheduledNext).toBe(true);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await leadChannel(l1)).toBe(s.chA);
    expect(await leadChannel(l2)).toBe(s.chB);
    expect(await leadChannel(l3)).toBe(s.chA); // o primeiro visto vence

    const again = await t.mutation(internal.opsMemberScope.internalBackfillLeadChannel, {
      organizationId: s.organizationId, dryRun: false,
    });
    expect(again).toMatchObject({ stamped: 0, alreadyStamped: 3, conflicts: 1, isDone: true, scheduledNext: false });
    // Saída só com contagens.
    expect(JSON.stringify(again)).not.toMatch(/5511/);
  });

  test("por número: só as conversas daquele número", async () => {
    const s = await seed({ moduleOn: true });
    const { l1, l2, l3 } = await seedLegacy(s);
    const out = await t.mutation(internal.opsMemberScope.internalBackfillLeadChannel, {
      organizationId: s.organizationId, channelConfigId: s.chB, dryRun: false,
    });
    expect(out).toMatchObject({ scanned: 2, stamped: 2, isDone: true });
    expect(await leadChannel(l1)).toBeNull();
    expect(await leadChannel(l2)).toBe(s.chB);
    expect(await leadChannel(l3)).toBe(s.chB);
  });

  test("módulo desligado: dry run informa, execução real não carimba nada", async () => {
    const s = await seed({ moduleOn: false });
    const { l1, l2, l3 } = await seedLegacy(s);
    const dry = await t.mutation(internal.opsMemberScope.internalBackfillLeadChannel, { organizationId: s.organizationId });
    expect(dry.moduleOn).toBe(false);
    const real = await t.mutation(internal.opsMemberScope.internalBackfillLeadChannel, {
      organizationId: s.organizationId, dryRun: false,
    });
    expect(real).toMatchObject({ moduleOn: false, scanned: 0, stamped: 0, isDone: true });
    for (const id of [l1, l2, l3]) expect(await leadChannel(id)).toBeNull();
  });

  test("ligar o módulo e definir responsáveis agendam o backfill (execução real)", async () => {
    const s = await seed({ moduleOn: false, noOwners: true });
    const { l1, l2 } = await seedLegacy(s);
    await t.mutation(internal.orgModules.internalSetMemberScope, {
      organizationId: s.organizationId, enabled: true, actorMemberId: s.admin.memberId, dryRun: false,
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await leadChannel(l1)).toBe(s.chA);

    // Responsáveis novos num número: backfill só daquele número (o lead do B já foi pelo de cima;
    // aqui prova o agendamento pelo `setChannelOwners`).
    await t.run(async (ctx) => {
      await ctx.db.patch(l2, { channelConfigId: undefined });
    });
    await as(s.admin).mutation(api.channelConfigs.setChannelOwners, {
      channelConfigId: s.chB, ownerMemberIds: [s.brokerB.memberId],
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await leadChannel(l2)).toBe(s.chB);
  });
});

describe("Nova conversa com o módulo ligado", () => {
  test("B inicia pelo número B com o contato de A: lead e conversa novos de B; prévia sem nada do lead de A", async () => {
    const s = await seed({ moduleOn: true });
    const a1 = await inbound(s, s.chA, "conversa reservada com A");
    const before = await t.run(async (ctx) => {
      const leadA = (await ctx.db.get(a1.leadId))!;
      await ctx.db.patch(a1.leadId, { title: "Apartamento do corretor A" });
      return leadA;
    });

    // Prévia como B (com e sem o número escolhido): nada do lead/conversa de A.
    for (const args of [
      { organizationId: s.organizationId, contactId: a1.contactId, channelConfigId: s.chB },
      { organizationId: s.organizationId, contactId: a1.contactId },
    ]) {
      const preview = await as(s.brokerB).query(api.startConversation.previewStartConversation, args);
      expect(preview.lead).toBeNull();
      expect(preview.conversation).toBeNull();
      expect(JSON.stringify(preview)).not.toContain("Apartamento do corretor A");
      expect(JSON.stringify(preview)).not.toContain(a1.leadId);
    }
    // Admin com o número A: vê o lead de A.
    const adminPreview = await as(s.admin).query(api.startConversation.previewStartConversation, {
      organizationId: s.organizationId, contactId: a1.contactId, channelConfigId: s.chA,
    });
    expect(adminPreview.lead?.id).toBe(a1.leadId);

    const started = await t.mutation(internal.startConversation.internalStartConversationForMember, {
      organizationId: s.organizationId,
      channelConfigId: s.chB,
      contactId: a1.contactId,
      actorMemberId: s.brokerB.memberId,
    });
    expect(started.leadId).not.toBe(a1.leadId);
    expect(started.createdLead).toBe(true);
    expect(started.createdConversation).toBe(true);
    expect(started.channelSwitched).toBe(false);

    const { leadB, convB, leadA, convA } = await t.run(async (ctx) => ({
      leadB: (await ctx.db.get(started.leadId))!,
      convB: (await ctx.db.get(started.conversationId))!,
      leadA: (await ctx.db.get(a1.leadId))!,
      convA: (await ctx.db
        .query("conversations")
        .withIndex("by_lead_and_channel", (q) => q.eq("leadId", a1.leadId).eq("channel", "whatsapp"))
        .first())!,
    }));
    expect(leadB.channelConfigId).toBe(s.chB);
    expect(leadB.assignedTo).toBe(s.brokerB.memberId); // "Nova conversa": quem iniciou é o dono
    expect(convB.channelConfigId).toBe(s.chB);
    expect(convA.channelConfigId).toBe(s.chA);
    expect(leadA.channelConfigId).toBe(before.channelConfigId);
    expect(leadA.assignedTo).toBe(before.assignedTo);
    expect((await messagesOf(convA._id)).map((m) => m.content)).toEqual(["conversa reservada com A"]);

    // Idempotente: iniciar de novo devolve a mesma conversa de B.
    const again = await t.mutation(internal.startConversation.internalStartConversationForMember, {
      organizationId: s.organizationId,
      channelConfigId: s.chB,
      contactId: a1.contactId,
      actorMemberId: s.brokerB.memberId,
    });
    expect(again.conversationId).toBe(started.conversationId);
    expect(again.createdLead).toBe(false);
  });
});
