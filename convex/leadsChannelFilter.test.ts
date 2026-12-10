/// <reference types="vite/client" />
/**
 * Filtro do funil por número (`getLeads` / `getLeadCountsByBoard` com `channelConfigId`).
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api } from "./_generated/api";
import { Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

let t: TestConvex<typeof schema>;

beforeEach(() => {
  vi.useFakeTimers();
  t = convexTest(schema, modules);
});
afterEach(() => {
  vi.useRealTimers();
});

const SECRET = "SEGREDO-DO-A";

async function seed(opts: { moduleOn?: boolean } = {}) {
  const moduleOn = opts.moduleOn ?? true;
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Empresa Teste",
      slug: `org-${Math.random().toString(36).slice(2)}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { memberScope: moduleOn, central: true } },
      createdAt: now,
      updatedAt: now,
    });
    const mk = async (name: string, role: "admin" | "manager" | "agent", fullLeads = false) => {
      const userId = await ctx.db.insert("users", { email: `${name.toLowerCase()}@example.test` });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId,
        userId,
        name,
        role,
        type: "human",
        status: "active",
        ...(fullLeads
          ? {
              permissions: {
                leads: "full", contacts: "edit", inbox: "reply", tasks: "edit_own", reports: "view",
                team: "none", settings: "none", auditLogs: "none", apiKeys: "none", campaigns: "view",
              } as const,
            }
          : {}),
        createdAt: now,
        updatedAt: now,
      });
      return { userId, memberId };
    };
    const admin = await mk("Admin", "admin");
    const manager = await mk("Gerente", "manager");
    const A = await mk(`Atendente ${SECRET}`, "agent", true);
    const B = await mk("AtendenteB", "agent", true);
    const C = await mk("AtendenteC", "agent");

    const channel = async (displayName: string, owner: Id<"teamMembers">) =>
      await ctx.db.insert("channelConfigs", {
        organizationId,
        channel: "whatsapp",
        provider: "bridge",
        displayName,
        status: "active",
        ownerMemberIds: [owner],
        createdAt: now,
        updatedAt: now,
      });
    const chA = await channel("Número A", A.memberId);
    const chB = await channel("Número B", B.memberId);

    const board = async (name: string, order: number) => {
      const boardId = await ctx.db.insert("boards", {
        organizationId, name, color: "#3b82f6", isDefault: order === 0, order, createdAt: now, updatedAt: now,
      });
      const stage = async (sname: string, sorder: number) =>
        await ctx.db.insert("stages", {
          organizationId, boardId, name: sname, color: "#6366f1", order: sorder,
          isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now,
        });
      return { boardId, s1: await stage(`${name} Novo`, 0), s2: await stage(`${name} Visita`, 1) };
    };
    const b1 = await board("Funil 1", 0);
    const b2 = await board("Funil 2", 1);

    const sourceA = await ctx.db.insert("leadSources", {
      organizationId, name: `Origem ${SECRET}`, type: "website", isActive: true, createdAt: now,
    } as any);

    const contact = async (firstName: string, phone: string) =>
      await ctx.db.insert("contacts", { organizationId, firstName, phone, tags: [], createdAt: now, updatedAt: now });
    const cA = await contact(`Cliente ${SECRET}`, "5511999990001");
    const cB = await contact("Cliente do B", "5511999990002");

    const lead = async (
      title: string,
      b: { boardId: Id<"boards">; s1: Id<"stages"> },
      extra: Record<string, unknown>,
    ) =>
      await ctx.db.insert("leads", {
        organizationId, title, boardId: b.boardId, stageId: b.s1, value: 1000, currency: "BRL",
        priority: "medium", temperature: "warm", tags: ["t1"], customFields: {}, conversationStatus: "active",
        lastActivityAt: now, createdAt: now, updatedAt: now, ...extra,
      } as any);
    const leadA = await lead(`${SECRET} lead do número`, b1, {
      channelConfigId: chA, contactId: cA, value: 777001, sourceId: sourceA,
      handoffState: { status: "pending", fromMemberId: admin.memberId, reason: "x", requestedAt: now },
    });
    const leadB = await lead("Lead do B", b1, { channelConfigId: chB, contactId: cB, value: 2222 });
    const leadAAssigned = await lead(`${SECRET} atribuído`, b2, { assignedTo: A.memberId, value: 777002 });
    const leadFree = await lead("Lead sem dono", b2, {});
    const leadConvA = await lead(`${SECRET} pela conversa`, b1, { value: 777003 });
    const convA = await ctx.db.insert("conversations", {
      organizationId, leadId: leadConvA, channel: "whatsapp", channelConfigId: chA, status: "active",
      messageCount: 0, createdAt: now, updatedAt: now,
    });

    await ctx.db.insert("activities", {
      organizationId, leadId: leadA, type: "note", actorId: A.memberId, actorType: "human",
      content: `Nota ${SECRET}`, createdAt: now,
    });
    await ctx.db.insert("handoffs", {
      organizationId, leadId: leadA, fromMemberId: admin.memberId, reason: `Repasse ${SECRET}`,
      suggestedActions: [], status: "pending", createdAt: now,
    });
    await ctx.db.insert("tasks", {
      organizationId, title: `Tarefa ${SECRET}`, type: "task", status: "pending", priority: "medium",
      leadId: leadA, assignedTo: A.memberId, createdBy: A.memberId, createdAt: now, updatedAt: now,
    } as any);

    const storageId = await ctx.storage.store(new Blob(["contrato"]));
    const fileA = await ctx.db.insert("files", {
      organizationId, storageId, name: `Contrato ${SECRET}.pdf`, mimeType: "application/pdf", size: 8,
      fileType: "lead_document", leadId: leadA, uploadedBy: A.memberId, createdAt: now,
    });
    const docA = await ctx.db.insert("leadDocuments", {
      organizationId, leadId: leadA, fileId: fileA, title: `Doc ${SECRET}`, uploadedBy: A.memberId, createdAt: now,
    } as any);

    const campaignId = await ctx.db.insert("campaigns", {
      organizationId, name: "Promo", status: "running", channelConfigId: chA, provider: "bridge",
      content: { kind: "text", variants: [{ text: "Oi" }] },
      audience: { source: "manual" },
      schedule: { timezone: "America/Sao_Paulo", windowStartHour: 9, windowEndHour: 20, days: [1, 2, 3, 4, 5] },
      pacing: { minDelaySec: 1, maxDelaySec: 3, batchSize: 0, batchPauseMin: 0, maxPerHour: 100, maxPerDay: 200 },
      safeMode: true, safety: { checkNumbersFirst: false },
      stats: { total: 1, pending: 0, queued: 0, sent: 1, delivered: 0, read: 0, replied: 0, failed: 0, skipped: 0, optedOut: 0, consecutiveFailures: 0 },
      createdBy: admin.memberId, createdAt: now, updatedAt: now,
    } as any);
    await ctx.db.insert("campaignRecipients", {
      organizationId, campaignId, phone: "5511999990001", displayName: SECRET, contactId: cA, leadId: leadA,
      status: "sent", attempts: 1, sentAt: now, createdAt: now,
    } as any);

    const formId = await ctx.db.insert("forms", {
      organizationId, name: "Contato", slug: `contato-${Math.random().toString(36).slice(2)}`, status: "published",
      fields: [{ id: "f1", type: "text", label: "Nome", isRequired: false }],
      theme: { primaryColor: "#000", backgroundColor: "#fff", textColor: "#000", borderRadius: "md", showBranding: false },
      settings: {
        submitButtonText: "Enviar", successMessage: "ok", notifyOnSubmission: false, leadTitle: "Lead do site",
        boardId: b1.boardId, stageId: b1.s1, assignmentMode: "none", defaultPriority: "medium",
        defaultTemperature: "cold", tags: [], honeypotEnabled: false,
      },
      createdBy: admin.memberId, submissionCount: 1, createdAt: now, updatedAt: now,
    } as any);
    await ctx.db.insert("formSubmissions", {
      organizationId, formId, data: { f1: SECRET }, leadId: leadA, contactId: cA, ipAddress: "10.0.0.1",
      utmSource: `utm-${SECRET}`, honeypotTriggered: false, processingStatus: "processed", createdAt: now,
    } as any);

    return {
      organizationId, admin, manager, A, B, C, chA, chB, b1, b2, cA, cB,
      leadA, leadB, leadAAssigned, leadFree, leadConvA, convA, fileA, docA, campaignId, formId,
    };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;
const as = (m: { userId: Id<"users"> }) => t.withIdentity({ subject: `${m.userId}|s1` });
const ids = (rows: Array<{ _id: string }>) => rows.map((r) => r._id).sort();
const countOf = (rows: Array<{ boardId: string; count: number }>, boardId: string) =>
  rows.find((r) => r.boardId === boardId)?.count;

describe("filtro do funil por número", () => {
  test("admin com o número A: só os leads de A, com e sem funil; contagem bate", async () => {
    const s = await seed();
    const admin = as(s.admin);
    const org = s.organizationId;
    const all = await admin.query(api.leads.getLeads, { organizationId: org });
    expect(all.length).toBe(5);
    const a = await admin.query(api.leads.getLeads, { organizationId: org, channelConfigId: s.chA });
    expect(ids(a)).toEqual(ids([{ _id: s.leadA }]));
    const aB1 = await admin.query(api.leads.getLeads, { organizationId: org, channelConfigId: s.chA, boardId: s.b1.boardId });
    expect(ids(aB1)).toEqual([s.leadA]);
    const aB2 = await admin.query(api.leads.getLeads, { organizationId: org, channelConfigId: s.chA, boardId: s.b2.boardId });
    expect(aB2).toEqual([]);
    const counts = await admin.query(api.boards.getLeadCountsByBoard, { organizationId: org, channelConfigId: s.chA });
    expect(countOf(counts, s.b1.boardId)).toBe(1);
    expect(countOf(counts, s.b2.boardId)).toBe(0);
    const b = await admin.query(api.leads.getLeads, { organizationId: org, channelConfigId: s.chB });
    expect(ids(b)).toEqual([s.leadB]);
  });

  test("combina com stageId, assignedTo, limit e archivedOnly", async () => {
    const s = await seed();
    const admin = as(s.admin);
    const org = s.organizationId;
    const extra = await t.run(async (ctx) => {
      const now = Date.now();
      const mk = async (title: string, stageId: Id<"stages">, extra: Record<string, unknown> = {}) =>
        await ctx.db.insert("leads", {
          organizationId: org, title, boardId: s.b1.boardId, stageId, value: 1, currency: "BRL", priority: "medium",
          temperature: "warm", tags: [], customFields: {}, conversationStatus: "active", lastActivityAt: now,
          createdAt: now, updatedAt: now, channelConfigId: s.chA, ...extra,
        } as any);
      return {
        l2: await mk("A visita", s.b1.s2, { assignedTo: s.B.memberId }),
        arch: await mk("A arquivado", s.b1.s1, { archivedAt: now }),
      };
    });
    const stage = await admin.query(api.leads.getLeads, { organizationId: org, channelConfigId: s.chA, stageId: s.b1.s2 });
    expect(ids(stage)).toEqual([extra.l2]);
    const who = await admin.query(api.leads.getLeads, { organizationId: org, channelConfigId: s.chA, assignedTo: s.B.memberId });
    expect(ids(who)).toEqual([extra.l2]);
    const limited = await admin.query(api.leads.getLeads, { organizationId: org, channelConfigId: s.chA, limit: 1 });
    expect(limited.length).toBe(1);
    const active = await admin.query(api.leads.getLeads, { organizationId: org, channelConfigId: s.chA });
    expect(ids(active)).toEqual(ids([{ _id: s.leadA }, { _id: extra.l2 }]));
    const archived = await admin.query(api.leads.getLeads, { organizationId: org, channelConfigId: s.chA, archivedOnly: true });
    expect(ids(archived)).toEqual([extra.arch]);
    const archivedB1 = await admin.query(api.leads.getLeads, {
      organizationId: org, channelConfigId: s.chA, archivedOnly: true, boardId: s.b1.boardId,
    });
    expect(ids(archivedB1)).toEqual([extra.arch]);
    const counts = await admin.query(api.boards.getLeadCountsByBoard, { organizationId: org, channelConfigId: s.chA });
    expect(countOf(counts, s.b1.boardId)).toBe(2);
  });

  test("número de outra org ou apagado: lista vazia e contagem zero, sem erro", async () => {
    const s = await seed();
    const other = await t.run(async (ctx) => {
      const now = Date.now();
      const o = await ctx.db.insert("organizations", { name: "Outra", slug: `o-${Math.random()}`, settings: { timezone: "America/Sao_Paulo", currency: "BRL" }, createdAt: now, updatedAt: now } as any);
      const gone = await ctx.db.insert("channelConfigs", { organizationId: s.organizationId, channel: "whatsapp", provider: "bridge", displayName: "x", status: "active", createdAt: now, updatedAt: now } as any);
      await ctx.db.delete(gone);
      return {
        foreign: await ctx.db.insert("channelConfigs", { organizationId: o, channel: "whatsapp", provider: "bridge", displayName: "Alheio", status: "active", createdAt: now, updatedAt: now } as any),
        gone,
      };
    });
    const admin = as(s.admin);
    for (const channelConfigId of [other.foreign, other.gone]) {
      expect(await admin.query(api.leads.getLeads, { organizationId: s.organizationId, channelConfigId })).toEqual([]);
      const counts = await admin.query(api.boards.getLeadCountsByBoard, { organizationId: s.organizationId, channelConfigId });
      expect(counts.length).toBe(2);
      expect(counts.every((c) => c.count === 0 && !c.capped)).toBe(true);
    }
  });

  test("restrito dono de B: filtra B ok; A e número inexistente = vazio/zero", async () => {
    const s = await seed();
    const b = as(s.B);
    const org = s.organizationId;
    const mine = await b.query(api.leads.getLeads, { organizationId: org, channelConfigId: s.chB });
    expect(ids(mine)).toEqual([s.leadB]);
    const mineB1 = await b.query(api.leads.getLeads, { organizationId: org, channelConfigId: s.chB, boardId: s.b1.boardId });
    expect(ids(mineB1)).toEqual([s.leadB]);
    const counts = await b.query(api.boards.getLeadCountsByBoard, { organizationId: org, channelConfigId: s.chB });
    expect(countOf(counts, s.b1.boardId)).toBe(1);
    const theirs = await b.query(api.leads.getLeads, { organizationId: org, channelConfigId: s.chA });
    expect(theirs).toEqual([]);
    const theirCounts = await b.query(api.boards.getLeadCountsByBoard, { organizationId: org, channelConfigId: s.chA });
    expect(theirCounts.every((c) => c.count === 0)).toBe(true);
    expect(JSON.stringify(theirs) + JSON.stringify(theirCounts)).not.toContain(SECRET);
    // C não é responsável por número algum: nem o de A nem o de B.
    const c = as(s.C);
    expect(await c.query(api.leads.getLeads, { organizationId: org, channelConfigId: s.chB })).toEqual([]);
  });

  test("módulo desligado: o filtro devolve o que o índice tem", async () => {
    const s = await seed({ moduleOn: false });
    const org = s.organizationId;
    for (const who of [s.admin, s.B]) {
      const a = await as(who).query(api.leads.getLeads, { organizationId: org, channelConfigId: s.chA });
      expect(ids(a)).toEqual([s.leadA]);
      const counts = await as(who).query(api.boards.getLeadCountsByBoard, { organizationId: org, channelConfigId: s.chA });
      expect(countOf(counts, s.b1.boardId)).toBe(1);
    }
  });

  test("sem o argumento: resultado idêntico ao de sempre (admin e restrito)", async () => {
    const s = await seed();
    const org = s.organizationId;
    const admin = as(s.admin);
    const adminAll = await admin.query(api.leads.getLeads, { organizationId: org });
    expect(adminAll.length).toBe(5);
    expect(ids(await admin.query(api.leads.getLeads, { organizationId: org, channelConfigId: undefined }))).toEqual(ids(adminAll));
    const b = as(s.B);
    const bAll = await b.query(api.leads.getLeads, { organizationId: org });
    expect(ids(bAll)).toEqual([s.leadB]);
    expect(ids(await b.query(api.leads.getLeads, { organizationId: org, channelConfigId: undefined }))).toEqual(ids(bAll));
    const c1 = await admin.query(api.boards.getLeadCountsByBoard, { organizationId: org });
    expect(countOf(c1, s.b1.boardId)).toBe(3);
    expect(await admin.query(api.boards.getLeadCountsByBoard, { organizationId: org, channelConfigId: undefined })).toEqual(c1);
    const c2 = await b.query(api.boards.getLeadCountsByBoard, { organizationId: org });
    expect(await b.query(api.boards.getLeadCountsByBoard, { organizationId: org, channelConfigId: undefined })).toEqual(c2);
  });
});
