/// <reference types="vite/client" />
/**
 * Carteira por responsável (módulo `memberScope`) — PR 3, wrappers `internal*` da REST/MCP:
 * conversas, repasses, salas de grupo, arquivos, painel, setores, campanhas, agenda e exportações.
 * A chave de API do corretor B (restrito) não pode ler nem mudar nada do corretor A; admin e IA
 * veem tudo; sem ator (webhook/cron) nada muda; com o módulo desligado B vê o mesmo que o admin.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import { Id } from "./_generated/dataModel";
import schema from "./schema";
import { DEFAULT_PERMISSIONS } from "./lib/permissions";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

let t: TestConvex<typeof schema>;

beforeEach(() => {
  vi.useFakeTimers();
  t = convexTest(schema, modules);
});
afterEach(() => {
  vi.useRealTimers();
});

const SECRET_MSG = "SEGREDO-MSG-A";
const SECRET_SUMMARY = "SEGREDO-HANDOFF-A";
const SECRET_GROUP = "SEGREDO-SALA-A";
const SECRET_GROUP_MSG = "SEGREDO-MSG-SALA-A";
const SECRET_CAMPAIGN = "SEGREDO-CAMPANHA-A";
const SECRET_PHONE = "5511987650001";

/** Agente com RBAC alto: o que barra o B aqui é a CARTEIRA, não a permissão. */
const WIDE = { ...DEFAULT_PERMISSIONS.agent, campaigns: "manage", settings: "manage" } as any;

async function seed(opts: { moduleOn?: boolean } = {}) {
  const moduleOn = opts.moduleOn ?? true;
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org Corretores",
      slug: `org-${Math.random().toString(36).slice(2)}`,
      settings: {
        timezone: "America/Sao_Paulo",
        currency: "BRL",
        modules: { memberScope: moduleOn, departments: true, scheduling: true },
      },
      createdAt: now,
      updatedAt: now,
    });
    const mk = async (name: string, role: "admin" | "manager" | "agent", type: "human" | "ai" = "human") => {
      const userId = await ctx.db.insert("users", { email: `${name.toLowerCase()}@example.test` });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId, name, role, type, status: "active",
        ...(role === "agent" && type === "human" ? { permissions: WIDE } : {}),
        createdAt: now, updatedAt: now,
      });
      return { userId, memberId };
    };
    const admin = await mk("Admin", "admin");
    const A = await mk("CorretorA", "agent");
    const B = await mk("CorretorB", "agent");
    const ai = await mk("Atendente", "agent", "ai");

    const channel = async (displayName: string, owner: Id<"teamMembers">) =>
      await ctx.db.insert("channelConfigs", {
        organizationId, channel: "whatsapp", provider: "bridge", displayName, status: "active",
        ownerMemberIds: [owner], createdAt: now, updatedAt: now,
      });
    const chA = await channel("Número A", A.memberId);
    const chB = await channel("Número B", B.memberId);

    const boardId = await ctx.db.insert("boards", {
      organizationId, name: "Funil", color: "#3b82f6", isDefault: true, order: 0, createdAt: now, updatedAt: now,
    });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false,
      createdAt: now, updatedAt: now,
    });
    const departmentId = await ctx.db.insert("departments", {
      organizationId, name: "Vendas", color: "#111111", memberIds: [], order: 0, createdAt: now, updatedAt: now,
    } as any);

    const contact = async (firstName: string, phone: string) =>
      await ctx.db.insert("contacts", { organizationId, firstName, phone, tags: [], createdAt: now, updatedAt: now });
    const lead = async (title: string, contactId: Id<"contacts">, channelConfigId: Id<"channelConfigs">) =>
      await ctx.db.insert("leads", {
        organizationId, title, contactId, channelConfigId, boardId, stageId, value: 100, currency: "BRL",
        priority: "medium", temperature: "warm", tags: [], customFields: {}, conversationStatus: "active",
        lastActivityAt: now, createdAt: now, updatedAt: now,
      });
    const conversation = async (leadId: Id<"leads">, channelConfigId: Id<"channelConfigs">, extra: Record<string, unknown> = {}) =>
      await ctx.db.insert("conversations", {
        organizationId, leadId, channel: "whatsapp", channelConfigId, status: "active", lastMessageAt: now,
        messageCount: 0, createdAt: now, updatedAt: now, ...extra,
      } as any);

    const cA = await contact("Cliente A", SECRET_PHONE);
    const lA = await lead("LEAD-DO-A", cA, chA);
    const convA = await conversation(lA, chA, { departmentId });
    const cB = await contact("Cliente B", "5511987650002");
    const lB = await lead("LEAD-DO-B", cB, chB);
    const convB = await conversation(lB, chB);

    const messageA = await ctx.db.insert("messages", {
      organizationId, conversationId: convA, leadId: lA, direction: "inbound", senderType: "contact",
      content: SECRET_MSG, contentType: "text", isInternal: false, createdAt: now,
    } as any);
    const storageId = await ctx.storage.store(new Blob(["conteudo-secreto"], { type: "text/plain" }));
    const fileA = await ctx.db.insert("files", {
      organizationId, storageId, name: "anexo-a.txt", mimeType: "text/plain", size: 16,
      fileType: "message_attachment", messageId: messageA, createdAt: now,
    });

    const handoff = async (leadId: Id<"leads">, conversationId: Id<"conversations">, toMemberId: Id<"teamMembers">, summary: string) =>
      await ctx.db.insert("handoffs", {
        organizationId, leadId, conversationId, fromMemberId: admin.memberId, toMemberId, reason: "ajuda", summary,
        suggestedActions: [], origin: "human", status: "pending", createdAt: now,
      });
    const hA = await handoff(lA, convA, A.memberId, SECRET_SUMMARY);
    const hB = await handoff(lB, convB, B.memberId, "SEGREDO-HANDOFF-B");

    // Salas de grupo: uma por número.
    const group = async (channelConfigId: Id<"channelConfigs">, subject: string, text: string) => {
      const groupConv = await ctx.db.insert("conversations", {
        organizationId, channel: "whatsapp", channelConfigId, kind: "group", status: "active", lastMessageAt: now,
        messageCount: 1, createdAt: now, updatedAt: now,
      } as any);
      const groupChatId = await ctx.db.insert("groupChats", {
        organizationId, channelConfigId, conversationId: groupConv, jid: `${subject}@g.us`, subject, monitored: true,
        participants: [], participantsCount: 0, createdAt: now, updatedAt: now,
      } as any);
      await ctx.db.insert("messages", {
        organizationId, conversationId: groupConv, direction: "inbound", senderType: "contact",
        content: text, contentType: "text", isInternal: false, createdAt: now,
      } as any);
      return { groupChatId, groupConv };
    };
    const gA = await group(chA, SECRET_GROUP, SECRET_GROUP_MSG);
    const gB = await group(chB, "SALA-DO-B", "msg-sala-b");

    // Campanhas: uma por número, cada uma com um destinatário (o lead do dono do número).
    const campaign = async (channelConfigId: Id<"channelConfigs">, name: string, leadId: Id<"leads">, conversationId: Id<"conversations">, phone: string, groupChatId: Id<"groupChats">) => {
      const campaignId = await ctx.db.insert("campaigns", {
        organizationId, name, status: "running", channelConfigId, provider: "bridge",
        content: { kind: "text", variants: [{ text: "Oi" }] },
        audience: { source: "groups", groupChatIds: [groupChatId] },
        schedule: { timezone: "America/Sao_Paulo", windowStartHour: 9, windowEndHour: 20, days: [1, 2, 3, 4, 5] },
        pacing: { minDelaySec: 1, maxDelaySec: 3, batchSize: 0, batchPauseMin: 0, maxPerHour: 100, maxPerDay: 200 },
        safeMode: true, safety: { checkNumbersFirst: false },
        stats: { total: 1, pending: 0, queued: 0, sent: 1, delivered: 0, read: 0, replied: 0, failed: 0, skipped: 0, optedOut: 0, consecutiveFailures: 0 },
        createdBy: admin.memberId, createdAt: now, updatedAt: now,
      } as any);
      const recipientId = await ctx.db.insert("campaignRecipients", {
        organizationId, campaignId, phone, displayName: `Dest ${name}`, leadId, conversationId, status: "sent", attempts: 1,
        sentAt: now, sourceGroupChatId: groupChatId, createdAt: now,
      });
      return { campaignId, recipientId };
    };
    const campA = await campaign(chA, SECRET_CAMPAIGN, lA, convA, SECRET_PHONE, gA.groupChatId);
    const campB = await campaign(chB, "CAMPANHA-DO-B", lB, convB, "5511987650002", gB.groupChatId);

    const serviceId = await ctx.db.insert("schedServices", {
      organizationId, name: "Visita", durationMin: 60, bufferBeforeMin: 0, bufferAfterMin: 0,
      requirements: [{ role: "Sala", kind: "room" }], sortOrder: 0, active: true, createdAt: now, updatedAt: now,
    } as any);

    const exportJobId = await ctx.db.insert("exportJobs", {
      organizationId, requestedBy: admin.memberId, status: "queued", format: "csv", scope: "entity", entity: "contacts",
      progress: { processed: 0 }, expiresAt: now + 1000000, createdAt: now,
    });

    return {
      organizationId, admin, A, B, ai, chA, chB, boardId, stageId, departmentId, cA, lA, convA, cB, lB, convB, messageA,
      fileA, hA, hB, gA, gB, campA, campB, serviceId, exportJobId,
    };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;
type M = { userId: Id<"users"> };
const as = (m: M) => t.withIdentity({ subject: `${m.userId}|s1` });
const json = (v: unknown) => JSON.stringify(v);
const count = async (table: "messages" | "handoffs" | "files" | "conversations" | "schedAppointments" | "exportJobs") =>
  await t.run(async (ctx) => (await ctx.db.query(table).collect()).length);

describe("conversas (REST)", () => {
  test("internalGetConversations: B só vê a carteira dele; admin, IA e sem ator veem tudo", async () => {
    const s = await seed();
    const base = { organizationId: s.organizationId, kind: "all" as const };
    const forB = await t.query(internal.conversations.internalGetConversations, { ...base, actorMemberId: s.B.memberId });
    expect(forB.conversations.map((c: any) => c._id)).toContain(s.convB);
    expect(forB.conversations.map((c: any) => c._id)).not.toContain(s.convA);
    expect(json(forB)).not.toContain(SECRET_GROUP);
    expect(json(forB)).not.toContain("LEAD-DO-A");
    // O lead de A pedido por B: vazio, igual a lead inexistente.
    const byLead = await t.query(internal.conversations.internalGetConversations, { ...base, leadId: s.lA, actorMemberId: s.B.memberId });
    expect(byLead.conversations).toEqual([]);
    for (const actorMemberId of [s.admin.memberId, s.ai.memberId, undefined]) {
      const all = await t.query(internal.conversations.internalGetConversations, { ...base, ...(actorMemberId ? { actorMemberId } : {}) });
      expect(all.conversations.map((c: any) => c._id)).toEqual(expect.arrayContaining([s.convA, s.convB]));
    }
    const forA = await t.query(internal.conversations.internalGetConversations, { ...base, actorMemberId: s.A.memberId });
    expect(forA.conversations.map((c: any) => c._id)).toContain(s.convA);
  });

  test("internalGetConversations: módulo desligado, B vê o mesmo que o admin", async () => {
    const s = await seed({ moduleOn: false });
    const args = { organizationId: s.organizationId, kind: "all" as const };
    const forB = await t.query(internal.conversations.internalGetConversations, { ...args, actorMemberId: s.B.memberId });
    const forAdmin = await t.query(internal.conversations.internalGetConversations, { ...args, actorMemberId: s.admin.memberId });
    expect(forB.conversations.map((c: any) => c._id).sort()).toEqual(forAdmin.conversations.map((c: any) => c._id).sort());
  });

  test("internalGetMessages: conversa de A para B = [] (como inexistente)", async () => {
    const s = await seed();
    const args = { conversationId: s.convA, organizationId: s.organizationId };
    expect(await t.query(internal.conversations.internalGetMessages, { ...args, actorMemberId: s.B.memberId })).toEqual([]);
    for (const actorMemberId of [s.A.memberId, s.admin.memberId, s.ai.memberId]) {
      expect(json(await t.query(internal.conversations.internalGetMessages, { ...args, actorMemberId }))).toContain(SECRET_MSG);
    }
    expect(json(await t.query(internal.conversations.internalGetMessages, args))).toContain(SECRET_MSG);
    const off = await seed({ moduleOn: false });
    const offMsgs = await t.query(internal.conversations.internalGetMessages, {
      conversationId: off.convA, organizationId: off.organizationId, actorMemberId: off.B.memberId,
    });
    expect(json(offMsgs)).toContain(SECRET_MSG);
  });

  test("internalSendMessage / internalSendTemplate: B é recusado em conversa de A e nada é gravado", async () => {
    const s = await seed();
    const before = await count("messages");
    await expect(
      t.mutation(internal.conversations.internalSendMessage, {
        conversationId: s.convA, content: "invasão", isInternal: true, teamMemberId: s.B.memberId,
      }),
    ).rejects.toThrow("Conversa não encontrada");
    await expect(
      t.mutation(internal.conversations.internalSendTemplate, {
        conversationId: s.convA, teamMemberId: s.B.memberId, templateName: "x", languageCode: "pt_BR",
      }),
    ).rejects.toThrow("Conversa não encontrada");
    expect(await count("messages")).toBe(before);
    // Anexo de A mandado por B na conversa dele: recusado como no app.
    await expect(
      t.mutation(internal.conversations.internalSendMessage, {
        conversationId: s.convB, content: "x", isInternal: true, attachments: [s.fileA], teamMemberId: s.B.memberId,
      }),
    ).rejects.toThrow("Anexo inválido para esta organização");
    expect(await count("messages")).toBe(before);
    // A e admin conseguem.
    await t.mutation(internal.conversations.internalSendMessage, {
      conversationId: s.convA, content: "nota", isInternal: true, teamMemberId: s.A.memberId,
    });
    await t.mutation(internal.conversations.internalSendMessage, {
      conversationId: s.convA, content: "nota admin", isInternal: true, teamMemberId: s.admin.memberId,
    });
    expect(await count("messages")).toBe(before + 2);
  });

  test("internalCreateConversation / internalReceiveMessage com ator: B não age sobre o lead de A; sem ator segue igual", async () => {
    const s = await seed();
    await expect(
      t.mutation(internal.conversations.internalCreateConversation, {
        organizationId: s.organizationId, leadId: s.lA, channel: "telegram", actorMemberId: s.B.memberId,
      }),
    ).rejects.toThrow("Lead não encontrado");
    await expect(
      t.mutation(internal.conversations.internalReceiveMessage, {
        organizationId: s.organizationId, leadId: s.lA, channel: "whatsapp", content: "intruso", actorMemberId: s.B.memberId,
      }),
    ).rejects.toThrow("Lead not found");
    expect(await count("conversations")).toBe(4);
    expect(await count("messages")).toBe(3);
    // A (dono), admin e a chamada sem ator (webhook/ingest) funcionam.
    await t.mutation(internal.conversations.internalCreateConversation, {
      organizationId: s.organizationId, leadId: s.lA, channel: "telegram", actorMemberId: s.A.memberId,
    });
    await t.mutation(internal.conversations.internalCreateConversation, {
      organizationId: s.organizationId, leadId: s.lB, channel: "telegram", actorMemberId: s.admin.memberId,
    });
    await t.mutation(internal.conversations.internalCreateConversation, {
      organizationId: s.organizationId, leadId: s.lB, channel: "email",
    });
    expect(await count("conversations")).toBe(7);
  });
});

describe("repasses (REST)", () => {
  test("internalGetHandoffs: B só vê os repasses da carteira dele", async () => {
    const s = await seed();
    const args = { organizationId: s.organizationId };
    const forB = await t.query(internal.handoffs.internalGetHandoffs, { ...args, actorMemberId: s.B.memberId });
    expect(forB.handoffs.map((h: any) => h._id)).toEqual([s.hB]);
    expect(json(forB)).not.toContain(SECRET_SUMMARY);
    const forAdmin = await t.query(internal.handoffs.internalGetHandoffs, { ...args, actorMemberId: s.admin.memberId });
    expect(forAdmin.handoffs).toHaveLength(2);
    expect((await t.query(internal.handoffs.internalGetHandoffs, args)).handoffs).toHaveLength(2);
  });

  test("internalRequest/Accept/RejectHandoff: B recebe 'não encontrado' e nada muda", async () => {
    const s = await seed();
    const before = await count("handoffs");
    await expect(
      t.mutation(internal.handoffs.internalRequestHandoff, {
        leadId: s.lA, reason: "x", suggestedActions: [], teamMemberId: s.B.memberId,
      }),
    ).rejects.toThrow("Lead not found");
    await expect(
      t.mutation(internal.handoffs.internalAcceptHandoff, { handoffId: s.hA, teamMemberId: s.B.memberId }),
    ).rejects.toThrow("Handoff not found");
    await expect(
      t.mutation(internal.handoffs.internalRejectHandoff, { handoffId: s.hA, teamMemberId: s.B.memberId }),
    ).rejects.toThrow("Handoff not found");
    expect(await count("handoffs")).toBe(before);
    const row = await t.run(async (ctx) => await ctx.db.get(s.hA));
    expect(row!.status).toBe("pending");
    // IA (atendente) segue pedindo repasse de qualquer lead.
    await t.mutation(internal.handoffs.internalRequestHandoff, {
      leadId: s.lA, reason: "ia", suggestedActions: [], teamMemberId: s.ai.memberId,
    });
    expect(await count("handoffs")).toBe(before + 1);
    // O dono aceita o dele.
    await t.mutation(internal.handoffs.internalAcceptHandoff, { handoffId: s.hB, teamMemberId: s.B.memberId });
    expect((await t.run(async (ctx) => await ctx.db.get(s.hB)))!.status).toBe("accepted");
  });
});

describe("salas de grupo (REST)", () => {
  test("internalListGroupMessages / internalResolveGroupConversation: sala de A para B = 'Grupo não encontrado'", async () => {
    const s = await seed();
    const args = { groupChatId: s.gA.groupChatId };
    await expect(
      t.query(internal.groupsInternal.internalListGroupMessages, { ...args, actorMemberId: s.B.memberId }),
    ).rejects.toThrow("Grupo não encontrado");
    await expect(
      t.query(internal.groupsInternal.internalResolveGroupConversation, { ...args, actorMemberId: s.B.memberId }),
    ).rejects.toThrow("Grupo não encontrado");
    for (const actorMemberId of [s.A.memberId, s.admin.memberId, s.ai.memberId]) {
      const msgs = await t.query(internal.groupsInternal.internalListGroupMessages, { ...args, actorMemberId });
      expect(json(msgs)).toContain(SECRET_GROUP_MSG);
      const target = await t.query(internal.groupsInternal.internalResolveGroupConversation, { ...args, actorMemberId });
      expect(target.conversationId).toBe(s.gA.groupConv);
    }
    // A sala do próprio B abre.
    const own = await t.query(internal.groupsInternal.internalListGroupMessages, { groupChatId: s.gB.groupChatId, actorMemberId: s.B.memberId });
    expect(json(own)).toContain("msg-sala-b");
  });
});

describe("arquivos (REST)", () => {
  test("internalGetFileUrl: anexo da conversa de A = null para B", async () => {
    const s = await seed();
    const args = { fileId: s.fileA, organizationId: s.organizationId };
    expect(await t.query(internal.files.internalGetFileUrl, { ...args, actorMemberId: s.B.memberId })).toBeNull();
    expect(await t.query(internal.files.internalGetFileUrl, { ...args, actorMemberId: s.A.memberId })).toEqual(expect.any(String));
    expect(await t.query(internal.files.internalGetFileUrl, { ...args, actorMemberId: s.admin.memberId })).toEqual(expect.any(String));
    expect(await t.query(internal.files.internalGetFileUrl, args)).toEqual(expect.any(String));
  });

  test("internalSaveFile / internalDeleteFile: B não liga arquivo a registro de A nem apaga anexo de A", async () => {
    const s = await seed();
    const before = await count("files");
    const save = (member: Id<"teamMembers">, extra: Record<string, unknown>) =>
      t.run(async (ctx) => {
        const storageId = await ctx.storage.store(new Blob(["x"], { type: "text/plain" }));
        return storageId;
      }).then((storageId) =>
        t.mutation(internal.files.internalSaveFile, {
          organizationId: s.organizationId, teamMemberId: member, storageId, name: "n.txt", mimeType: "text/plain",
          size: 1, fileType: "other", ...extra,
        } as any),
      );
    await expect(save(s.B.memberId, { leadId: s.lA })).rejects.toThrow("Lead não encontrado");
    await expect(save(s.B.memberId, { messageId: s.messageA })).rejects.toThrow("Mensagem não encontrada");
    await expect(save(s.B.memberId, { contactId: s.cA })).rejects.toThrow("Contato não encontrado");
    expect(await count("files")).toBe(before);
    await save(s.B.memberId, { leadId: s.lB });
    await save(s.A.memberId, { leadId: s.lA });
    await save(s.admin.memberId, { leadId: s.lA });
    expect(await count("files")).toBe(before + 3);
    await expect(
      t.mutation(internal.files.internalDeleteFile, { fileId: s.fileA, organizationId: s.organizationId, teamMemberId: s.B.memberId }),
    ).rejects.toThrow("Arquivo não encontrado");
    expect(await count("files")).toBe(before + 3);
    await t.mutation(internal.files.internalDeleteFile, { fileId: s.fileA, organizationId: s.organizationId, teamMemberId: s.A.memberId });
    expect(await count("files")).toBe(before + 2);
  });
});

describe("painel e setores", () => {
  test("internalGetDashboardStats: B só conta os leads dele", async () => {
    const s = await seed();
    const total = (r: any) => r.pipelineStats.reduce((n: number, b: any) => n + b.totalLeads, 0);
    const forB = await t.query(internal.dashboard.internalGetDashboardStats, { organizationId: s.organizationId, actorMemberId: s.B.memberId });
    expect(total(forB)).toBe(1);
    expect(forB.leadsBySource.reduce((n: number, x: any) => n + x.count, 0)).toBe(1);
    for (const actorMemberId of [s.admin.memberId, s.ai.memberId]) {
      expect(total(await t.query(internal.dashboard.internalGetDashboardStats, { organizationId: s.organizationId, actorMemberId }))).toBe(2);
    }
    expect(total(await t.query(internal.dashboard.internalGetDashboardStats, { organizationId: s.organizationId }))).toBe(2);
    const off = await seed({ moduleOn: false });
    expect(total(await t.query(internal.dashboard.internalGetDashboardStats, { organizationId: off.organizationId, actorMemberId: off.B.memberId }))).toBe(2);
  });

  test("listDepartments: openCount do restrito conta só a carteira dele", async () => {
    const s = await seed();
    const open = async (m: M) => {
      const rows = await as(m).query(api.departments.listDepartments, { organizationId: s.organizationId });
      return rows.find((d: any) => d._id === s.departmentId)!.openCount;
    };
    expect(await open(s.admin)).toBe(1);
    expect(await open(s.A)).toBe(1);
    expect(await open(s.B)).toBe(0);
    const off = await seed({ moduleOn: false });
    const rows = await as(off.B).query(api.departments.listDepartments, { organizationId: off.organizationId });
    expect(rows.find((d: any) => d._id === off.departmentId)!.openCount).toBe(1);
  });
});

describe("campanhas", () => {
  test("getCampaignReport (app e REST): campanha do número de A = 'Campanha não encontrada' para B", async () => {
    const s = await seed();
    await expect(
      as(s.B).query(api.campaigns.getCampaignReport, { campaignId: s.campA.campaignId }),
    ).rejects.toThrow("Campanha não encontrada");
    await expect(
      t.query(internal.campaignsInternal.internalGetCampaignReport, { campaignId: s.campA.campaignId, actorMemberId: s.B.memberId }),
    ).rejects.toThrow("Campanha não encontrada");
    // A do próprio número, admin e IA leem; B lê a campanha do número dele.
    expect((await as(s.A).query(api.campaigns.getCampaignReport, { campaignId: s.campA.campaignId })).name).toBe(SECRET_CAMPAIGN);
    expect((await as(s.admin).query(api.campaigns.getCampaignReport, { campaignId: s.campA.campaignId })).name).toBe(SECRET_CAMPAIGN);
    expect((await t.query(internal.campaignsInternal.internalGetCampaignReport, { campaignId: s.campA.campaignId, actorMemberId: s.ai.memberId })).name).toBe(SECRET_CAMPAIGN);
    const own = await as(s.B).query(api.campaigns.getCampaignReport, { campaignId: s.campB.campaignId });
    expect(json(own)).not.toContain(SECRET_GROUP);
  });

  test("getCampaignRecipients (app e REST): restrito recebe página vazia, admin vê os destinatários", async () => {
    const s = await seed();
    const paginationOpts = { numItems: 10, cursor: null };
    const empty = { page: [], isDone: true, continueCursor: "" };
    expect(await as(s.B).query(api.campaigns.getCampaignRecipients, { campaignId: s.campA.campaignId, paginationOpts })).toEqual(empty);
    expect(await t.query(internal.campaignsInternal.internalGetCampaignRecipients, {
      campaignId: s.campA.campaignId, paginationOpts, actorMemberId: s.B.memberId,
    })).toEqual(empty);
    const forAdmin = await t.query(internal.campaignsInternal.internalGetCampaignRecipients, {
      campaignId: s.campA.campaignId, paginationOpts, actorMemberId: s.admin.memberId,
    });
    expect(json(forAdmin)).toContain(SECRET_PHONE);
    const forAi = await t.query(internal.campaignsInternal.internalGetCampaignRecipients, {
      campaignId: s.campA.campaignId, paginationOpts, actorMemberId: s.ai.memberId,
    });
    expect(json(forAi)).toContain(SECRET_PHONE);
  });

  test("getCampaignsForLead: lead de A = [] para B; no lead de B só aparece o que é dele", async () => {
    const s = await seed();
    expect(await as(s.B).query(api.campaigns.getCampaignsForLead, { leadId: s.lA })).toEqual([]);
    expect(await as(s.A).query(api.campaigns.getCampaignsForLead, { leadId: s.lA })).toHaveLength(1);
    // Destinatário do lead de B numa campanha do número de A, com a conversa de A: B não vê o envio.
    await t.run(async (ctx) => {
      await ctx.db.insert("campaignRecipients", {
        organizationId: s.organizationId, campaignId: s.campA.campaignId, phone: "5511987650002", leadId: s.lB,
        conversationId: s.convA, status: "sent", attempts: 1, createdAt: Date.now(),
      });
    });
    const forB = await as(s.B).query(api.campaigns.getCampaignsForLead, { leadId: s.lB });
    expect(forB.map((r: any) => r.campaignId)).toEqual([s.campB.campaignId]);
    expect(json(forB)).not.toContain(SECRET_CAMPAIGN);
    expect(json(forB)).not.toContain(s.convA);
  });

  test("previewAudience (app e REST): só as salas dos números do restrito; segmento é recusado como dado", async () => {
    const s = await seed();
    const groups = {
      organizationId: s.organizationId, filters: {}, now: 1, source: "groups" as const,
      groupChatIds: [s.gA.groupChatId, s.gB.groupChatId],
    };
    const forB = await as(s.B).query(api.campaigns.previewAudience, groups);
    expect(forB.count).toBe(1);
    expect(json(forB)).not.toContain(SECRET_GROUP);
    const viaRest = await t.query(internal.campaignsInternal.internalPreviewAudience, { ...groups, actorMemberId: s.B.memberId });
    expect(viaRest.count).toBe(1);
    expect(json(viaRest)).not.toContain(SECRET_GROUP);
    const forAdmin = await t.query(internal.campaignsInternal.internalPreviewAudience, { ...groups, actorMemberId: s.admin.memberId });
    expect(forAdmin.count).toBe(2);
    const segment = await t.query(internal.campaignsInternal.internalPreviewAudience, {
      organizationId: s.organizationId, filters: {}, now: 1, actorMemberId: s.B.memberId,
    });
    expect(segment.count).toBe(0);
    expect(segment.blockedReason).toContain("Carteira por responsável");
    const segAdmin = await t.query(internal.campaignsInternal.internalPreviewAudience, {
      organizationId: s.organizationId, filters: {}, now: 1, actorMemberId: s.admin.memberId,
    });
    expect(segAdmin.count).toBeGreaterThan(0);
  });
});

describe("agenda (REST/MCP)", () => {
  test("internalBookAppointment / internalBookParty: B não marca para lead, contato ou conversa de A", async () => {
    const s = await seed();
    const base = {
      organizationId: s.organizationId, serviceId: s.serviceId, startTime: Date.now() + 86400000 * 2,
      actor: { type: "human" as const, memberId: s.B.memberId }, origin: "api" as const,
    };
    for (const [extra, msg] of [
      [{ leadId: s.lA }, "Lead não encontrado"],
      [{ contactId: s.cA }, "Contato não encontrado"],
      [{ conversationId: s.convA }, "Conversa não encontrada"],
    ] as const) {
      await expect(t.mutation(internal.schedulingMutations.internalBookAppointment, { ...base, ...extra })).rejects.toThrow(msg);
      await expect(
        t.mutation(internal.schedulingMutations.internalBookParty, { ...base, ...extra, companions: [{ guestName: "Fulano" }] }),
      ).rejects.toThrow(msg);
    }
    expect(await count("schedAppointments")).toBe(0);
    // A e admin passam da carteira (o resultado pode ser regra de agenda, nunca "não encontrado").
    for (const memberId of [s.A.memberId, s.admin.memberId]) {
      const r = await t.mutation(internal.schedulingMutations.internalBookAppointment, {
        ...base, leadId: s.lA, actor: { type: "human", memberId },
      }).catch((e: Error) => e);
      expect(String((r as any)?.message ?? "")).not.toMatch(/não encontrad/);
    }
  });
});

describe("exportações", () => {
  test("B (restrito) não inicia exportação; admin inicia; B só vê jobs que ele pediu", async () => {
    const s = await seed();
    const msg = "Com a Carteira por responsável ligada, a exportação é feita por um administrador ou gerente.";
    const before = await count("exportJobs");
    await expect(
      as(s.B).mutation(api.exports.createExportJob, { organizationId: s.organizationId, format: "csv", scope: "entity", entity: "contacts" }),
    ).rejects.toThrow(msg);
    await expect(
      t.mutation(internal.exports.internalCreateExportJob, {
        organizationId: s.organizationId, teamMemberId: s.B.memberId, format: "json", scope: "full_backup",
      }),
    ).rejects.toThrow(msg);
    expect(await count("exportJobs")).toBe(before);
    // Listagem e download do job do admin: nada para B.
    expect(await as(s.B).query(api.exports.getExportJobs, { organizationId: s.organizationId })).toEqual([]);
    expect(await as(s.B).query(api.exports.getExportJob, { organizationId: s.organizationId, jobId: s.exportJobId })).toBeNull();
    expect(await as(s.B).query(api.exports.getExportDownloadUrl, { organizationId: s.organizationId, jobId: s.exportJobId })).toBeNull();
    expect(await t.query(internal.exports.internalListExportJobs, { organizationId: s.organizationId, actorMemberId: s.B.memberId })).toEqual([]);
    expect(await t.query(internal.exports.internalGetExportJob, { organizationId: s.organizationId, jobId: s.exportJobId, actorMemberId: s.B.memberId })).toBeNull();
    // Admin e sem ator enxergam.
    expect(await as(s.admin).query(api.exports.getExportJobs, { organizationId: s.organizationId })).toHaveLength(1);
    expect(await t.query(internal.exports.internalListExportJobs, { organizationId: s.organizationId })).toHaveLength(1);
    expect(await t.query(internal.exports.internalGetExportJob, { organizationId: s.organizationId, jobId: s.exportJobId, actorMemberId: s.admin.memberId })).not.toBeNull();
    await as(s.admin).mutation(api.exports.createExportJob, { organizationId: s.organizationId, format: "csv", scope: "entity", entity: "leads" })
      .catch((e: Error) => expect(e.message).toMatch(/em andamento/));
  });

  test("módulo desligado: B exporta como antes", async () => {
    const s = await seed({ moduleOn: false });
    await t.run(async (ctx) => await ctx.db.delete(s.exportJobId));
    const id = await as(s.B).mutation(api.exports.createExportJob, { organizationId: s.organizationId, format: "csv", scope: "entity", entity: "contacts" });
    expect(id).toBeTruthy();
  });
});
