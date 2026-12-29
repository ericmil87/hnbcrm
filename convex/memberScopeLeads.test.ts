/// <reference types="vite/client" />
/**
 * Carteira por responsável (módulo `memberScope`), PR 2: leads, funil, painel, atividades,
 * documentos, campanhas e formulários.
 *
 * Membros concorrentes da mesma org (corretores, cada um com seu número): o restrito B nunca lê,
 * conta nem altera lead de A. Admin, gerente (e IA) veem tudo; com o módulo desligado B vê o que o
 * admin vê. Recusas não escrevem nada (nem atividade nem auditoria).
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api } from "./_generated/api";
import { Id } from "./_generated/dataModel";
import { AGENDA_ONLY_PERMISSIONS } from "./lib/permissions";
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
      name: "Imobiliária",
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
    const A = await mk(`Corretor ${SECRET}`, "agent", true);
    const B = await mk("CorretorB", "agent", true);
    const C = await mk("CorretorC", "agent");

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
const leakFree = (value: unknown, s: Seed) => {
  const json = JSON.stringify(value);
  expect(json).not.toContain(SECRET);
  expect(json).not.toContain("7770");
  for (const id of [s.leadA, s.leadAAssigned, s.leadConvA, s.cA, s.fileA, s.docA]) expect(json).not.toContain(id);
};
const writesFor = async (leadId: Id<"leads">) =>
  await t.run(async (ctx) => ({
    lead: await ctx.db.get(leadId),
    activities: (await ctx.db.query("activities").withIndex("by_lead", (q) => q.eq("leadId", leadId)).collect()).length,
    audits: (await ctx.db.query("auditLogs").withIndex("by_entity", (q) => q.eq("entityType", "lead").eq("entityId", leadId)).collect()).length,
    docs: (await ctx.db.query("leadDocuments").withIndex("by_lead", (q) => q.eq("leadId", leadId)).collect()).length,
  }));
const allLeadIds = (s: Seed) => [s.leadA, s.leadB, s.leadAAssigned, s.leadFree, s.leadConvA].sort();

describe("leitura de leads", () => {
  test("getLead: B recebe null nos leads de A; A vê os dele (número, atribuído, conversa); admin e gerente veem todos", async () => {
    const s = await seed();
    for (const id of [s.leadA, s.leadAAssigned, s.leadConvA, s.leadFree]) {
      expect(await as(s.B).query(api.leads.getLead, { leadId: id })).toBeNull();
      expect(await as(s.C).query(api.leads.getLead, { leadId: id })).toBeNull();
    }
    expect((await as(s.B).query(api.leads.getLead, { leadId: s.leadB }))?._id).toBe(s.leadB);
    for (const id of [s.leadA, s.leadAAssigned, s.leadConvA]) {
      expect((await as(s.A).query(api.leads.getLead, { leadId: id }))?._id).toBe(id);
    }
    expect(await as(s.A).query(api.leads.getLead, { leadId: s.leadB })).toBeNull();
    for (const m of [s.admin, s.manager]) {
      for (const id of allLeadIds(s)) expect((await as(m).query(api.leads.getLead, { leadId: id }))?._id).toBe(id);
    }
  });

  test("getLeads: lista do restrito sai só da carteira; filtros de etapa/funil/arquivados aplicam sobre ela", async () => {
    const s = await seed();
    const bList = await as(s.B).query(api.leads.getLeads, { organizationId: s.organizationId });
    expect(ids(bList)).toEqual([s.leadB]);
    leakFree(bList, s);
    expect(ids(await as(s.A).query(api.leads.getLeads, { organizationId: s.organizationId }))).toEqual(
      [s.leadA, s.leadAAssigned].sort(),
    );
    expect(ids(await as(s.A).query(api.leads.getLeads, { organizationId: s.organizationId, boardId: s.b2.boardId }))).toEqual([
      s.leadAAssigned,
    ]);
    expect(ids(await as(s.A).query(api.leads.getLeads, { organizationId: s.organizationId, stageId: s.b1.s1 }))).toEqual([s.leadA]);
    expect(
      await as(s.A).query(api.leads.getLeads, { organizationId: s.organizationId, assignedTo: s.B.memberId }),
    ).toEqual([]);
    expect(await as(s.A).query(api.leads.getLeads, { organizationId: s.organizationId, archivedOnly: true })).toEqual([]);
    expect(await as(s.C).query(api.leads.getLeads, { organizationId: s.organizationId })).toEqual([]);
    for (const m of [s.admin, s.manager]) {
      expect(ids(await as(m).query(api.leads.getLeads, { organizationId: s.organizationId }))).toEqual(allLeadIds(s));
    }
    // Filtro de responsável de outro: o restrito não descobre nada.
    leakFree(await as(s.B).query(api.leads.getLeads, { organizationId: s.organizationId, assignedTo: s.A.memberId }), s);
  });

  test("troca de responsável do número: A perde e B ganha na hora", async () => {
    const s = await seed();
    await t.run(async (ctx) => ctx.db.patch(s.chA, { ownerMemberIds: [s.B.memberId] }));
    expect(await as(s.A).query(api.leads.getLead, { leadId: s.leadA })).toBeNull();
    expect(await as(s.A).query(api.leads.getLead, { leadId: s.leadConvA })).toBeNull();
    expect((await as(s.A).query(api.leads.getLead, { leadId: s.leadAAssigned }))?._id).toBe(s.leadAAssigned);
    expect((await as(s.B).query(api.leads.getLead, { leadId: s.leadA }))?._id).toBe(s.leadA);
    expect(ids(await as(s.B).query(api.leads.getLeads, { organizationId: s.organizationId }))).toEqual([s.leadA, s.leadB].sort());
  });

  test("módulo desligado: B vê exatamente o que o admin vê", async () => {
    const s = await seed({ moduleOn: false });
    const asB = await as(s.B).query(api.leads.getLeads, { organizationId: s.organizationId });
    const asAdmin = await as(s.admin).query(api.leads.getLeads, { organizationId: s.organizationId });
    expect(asB).toEqual(asAdmin);
    expect((await as(s.B).query(api.leads.getLead, { leadId: s.leadA }))?._id).toBe(s.leadA);
    expect(await as(s.B).query(api.boards.getLeadCountsByBoard, { organizationId: s.organizationId })).toEqual(
      await as(s.admin).query(api.boards.getLeadCountsByBoard, { organizationId: s.organizationId }),
    );
    expect(await as(s.B).query(api.dashboard.getDashboardStats, { organizationId: s.organizationId })).toEqual(
      await as(s.admin).query(api.dashboard.getDashboardStats, { organizationId: s.organizationId }),
    );
    expect(await as(s.B).query(api.dashboard.getDashboardSummary, { organizationId: s.organizationId })).toEqual(
      await as(s.admin).query(api.dashboard.getDashboardSummary, { organizationId: s.organizationId }),
    );
    expect(await as(s.B).query(api.activities.getActivities, { leadId: s.leadA })).toHaveLength(1);
    expect(await as(s.B).query(api.files.getLeadDocuments, { leadId: s.leadA })).toHaveLength(1);
    expect(await as(s.B).query(api.campaigns.getCampaignsForLead, { leadId: s.leadA })).toHaveLength(1);
    const recipients = await as(s.B).query(api.campaigns.getCampaignRecipients, {
      campaignId: s.campaignId, paginationOpts: { numItems: 10, cursor: null },
    });
    expect(recipients.page).toHaveLength(1);
    expect(await as(s.B).query(api.formSubmissions.getFormSubmissions, { formId: s.formId, organizationId: s.organizationId })).toHaveLength(1);
  });
});

describe("contadores batem com a lista", () => {
  test("getLeadCountsByBoard e painel do restrito = o que ele lista; nada de A aparece", async () => {
    const s = await seed();
    for (const m of [s.A, s.B, s.C]) {
      const listed = await as(m).query(api.leads.getLeads, { organizationId: s.organizationId });
      const counts = await as(m).query(api.boards.getLeadCountsByBoard, { organizationId: s.organizationId });
      expect(counts.reduce((n, c) => n + c.count, 0)).toBe(listed.length);
      for (const c of counts) expect(c.count).toBe(listed.filter((l: any) => l.boardId === c.boardId).length);

      const stats = await as(m).query(api.dashboard.getDashboardStats, { organizationId: s.organizationId });
      expect(stats.pipelineStats.reduce((n: number, b: any) => n + b.totalLeads, 0)).toBe(listed.length);
      expect(stats.leadsBySource.reduce((n: number, x: any) => n + x.count, 0)).toBe(listed.length);
      const pipeline = await as(m).query(api.dashboard.getPipelineStats, { organizationId: s.organizationId });
      expect(pipeline).toEqual(stats.pipelineStats);
      expect(await as(m).query(api.dashboard.getLeadsBySource, { organizationId: s.organizationId })).toEqual(stats.leadsBySource);
      expect(await as(m).query(api.dashboard.getTeamPerformance, { organizationId: s.organizationId })).toEqual(stats.teamPerformance);
    }
    const bStats = await as(s.B).query(api.dashboard.getDashboardStats, { organizationId: s.organizationId });
    leakFree(bStats, s);
    expect(bStats.pendingHandoffs).toBe(0);
    expect(bStats.tasks.total).toBe(0);
    expect(bStats.teamPerformance).toEqual([]);
    const bSummary = await as(s.B).query(api.dashboard.getDashboardSummary, { organizationId: s.organizationId });
    leakFree(bSummary, s);
    expect(bSummary).toEqual({ pendingHandoffs: 0, recentActivities: [] });

    const aStats = await as(s.A).query(api.dashboard.getDashboardStats, { organizationId: s.organizationId });
    expect(aStats.pendingHandoffs).toBe(1);
    expect(aStats.tasks.total).toBe(1);
    expect(aStats.teamPerformance).toEqual([{ memberName: `Corretor ${SECRET}`, memberType: "human", leadCount: 1 }]);
    const aSummary = await as(s.A).query(api.dashboard.getDashboardSummary, { organizationId: s.organizationId });
    expect(aSummary.pendingHandoffs).toBe(1);
    expect(aSummary.recentActivities.map((a: any) => a.content)).toEqual([`Nota ${SECRET}`]);

    // Quem vê tudo: org inteira (5 leads).
    for (const m of [s.admin, s.manager]) {
      const st = await as(m).query(api.dashboard.getDashboardStats, { organizationId: s.organizationId });
      expect(st.pipelineStats.reduce((n: number, b: any) => n + b.totalLeads, 0)).toBe(5);
      const counts = await as(m).query(api.boards.getLeadCountsByBoard, { organizationId: s.organizationId });
      expect(counts.reduce((n, c) => n + c.count, 0)).toBe(5);
    }
  });

  test("Central: restrito recebe null (painel de gestão); admin recebe o painel", async () => {
    const s = await seed();
    const args = { organizationId: s.organizationId, fromDate: "2026-01-01", toDate: "2026-12-31" };
    expect(await as(s.B).query(api.centralAnalytics.getCentralDashboard, args)).toBeNull();
    expect(await as(s.A).query(api.centralAnalytics.getCentralDashboard, args)).toBeNull();
    expect(await as(s.admin).query(api.centralAnalytics.getCentralDashboard, args)).not.toBeNull();
    expect(await as(s.manager).query(api.centralAnalytics.getCentralDashboard, args)).not.toBeNull();
  });
});

describe("mutations por id: recusa sem escrita", () => {
  test("B não altera nada nos leads de A (mesmo erro de lead inexistente)", async () => {
    const s = await seed();
    const before = await writesFor(s.leadA);
    const asB = as(s.B);
    const attempts: Array<() => Promise<unknown>> = [
      () => asB.mutation(api.leads.updateLead, { leadId: s.leadA, title: "roubado" }),
      () => asB.mutation(api.leads.linkContact, { leadId: s.leadA, contactId: s.cB }),
      () => asB.mutation(api.leads.moveLeadToStage, { leadId: s.leadA, stageId: s.b1.s2 }),
      () => asB.mutation(api.leads.assignLead, { leadId: s.leadA, assignedTo: s.B.memberId }),
      () => asB.mutation(api.leads.updateLeadQualification, { leadId: s.leadA, qualification: { budget: true } }),
      () => asB.mutation(api.leads.removeLeadDocument, { documentId: s.docA }),
      () => asB.mutation(api.leads.deleteLead, { leadId: s.leadA }),
      () => asB.mutation(api.activities.createActivity, { leadId: s.leadA, type: "note", content: "x" }),
    ];
    for (const attempt of attempts) await expect(attempt()).rejects.toThrow(/Lead não encontrado/);
    expect(await writesFor(s.leadA)).toEqual(before);
    expect(await as(s.B).query(api.leads.getLeadDeletionImpact, { leadId: s.leadA })).toEqual({
      found: false, conversationCount: 0, taskCount: 0, documentCount: 0, contactName: null, contactHasOtherLeads: false,
    });
    // O lead "pela conversa" também é de A.
    await expect(asB.mutation(api.leads.updateLead, { leadId: s.leadConvA, title: "x" })).rejects.toThrow(/Lead não encontrado/);
  });

  test("A altera o lead pela conversa no número dele; admin altera qualquer um", async () => {
    const s = await seed();
    await as(s.A).mutation(api.leads.updateLead, { leadId: s.leadConvA, title: "ok A" });
    await as(s.admin).mutation(api.leads.updateLead, { leadId: s.leadB, title: "ok admin" });
    await t.run(async (ctx) => {
      expect((await ctx.db.get(s.leadConvA))?.title).toBe("ok A");
      expect((await ctx.db.get(s.leadB))?.title).toBe("ok admin");
    });
  });

  test("lotes: lead fora da carteira é pulado como lead de outra org", async () => {
    const s = await seed();
    const before = await writesFor(s.leadA);
    const asB = as(s.B);
    const leadIds = [s.leadA, s.leadB];
    expect(await asB.mutation(api.leads.bulkMoveLeads, { organizationId: s.organizationId, leadIds, stageId: s.b1.s2 })).toEqual({
      moved: 1,
      skipped: 1,
      skippedByReason: { notAllowed: 0, archived: 0, sameStage: 0, otherBoard: 0, notFound: 1 },
    });
    expect(await asB.mutation(api.leads.bulkAddTags, { organizationId: s.organizationId, leadIds, tags: ["novo"] })).toEqual({ updated: 1 });
    expect(await asB.mutation(api.leads.bulkRemoveTags, { organizationId: s.organizationId, leadIds, tags: ["t1"] })).toEqual({ updated: 1 });
    expect(await asB.mutation(api.leads.bulkAssignLeads, { organizationId: s.organizationId, leadIds, assignedTo: s.B.memberId })).toEqual({ updated: 1 });
    expect(await asB.mutation(api.leads.bulkArchiveLeads, { organizationId: s.organizationId, leadIds, archived: true })).toEqual({ updated: 1 });
    await asB.mutation(api.leads.bulkDeleteLeads, { organizationId: s.organizationId, leadIds });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await writesFor(s.leadA)).toEqual(before);
    await t.run(async (ctx) => { expect(await ctx.db.get(s.leadB)).toBeNull(); });
  });
});

describe("atribuição e criação pelo restrito", () => {
  test("assignLead: só a ele mesmo ou sem responsável; colega é recusado sem escrita", async () => {
    const s = await seed();
    const before = await writesFor(s.leadB);
    await expect(as(s.B).mutation(api.leads.assignLead, { leadId: s.leadB, assignedTo: s.A.memberId })).rejects.toThrow(/a você mesmo/);
    await expect(
      as(s.B).mutation(api.leads.bulkAssignLeads, { organizationId: s.organizationId, leadIds: [s.leadB], assignedTo: s.A.memberId }),
    ).rejects.toThrow(/a você mesmo/);
    expect(await writesFor(s.leadB)).toEqual(before);
    await as(s.B).mutation(api.leads.assignLead, { leadId: s.leadB, assignedTo: s.B.memberId });
    await as(s.B).mutation(api.leads.assignLead, { leadId: s.leadB });
    await t.run(async (ctx) => { expect((await ctx.db.get(s.leadB))?.assignedTo).toBeUndefined(); });
    // Admin segue livre.
    await as(s.admin).mutation(api.leads.assignLead, { leadId: s.leadB, assignedTo: s.A.memberId });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
  });

  test("createLead: sem responsável nasce dele e ele vê; colega e contato de outra carteira são recusados", async () => {
    const s = await seed();
    const leadId = await as(s.C).mutation(api.leads.createLead, {
      organizationId: s.organizationId, title: "Novo do C", boardId: s.b1.boardId,
    });
    expect((await as(s.C).query(api.leads.getLead, { leadId }))?.assignedTo).toBe(s.C.memberId);
    expect(ids(await as(s.C).query(api.leads.getLeads, { organizationId: s.organizationId }))).toEqual([leadId]);

    const countLeads = async () => await t.run(async (ctx) => (await ctx.db.query("leads").collect()).length);
    const n = await countLeads();
    await expect(
      as(s.B).mutation(api.leads.createLead, {
        organizationId: s.organizationId, title: "Empurrado", boardId: s.b1.boardId, assignedTo: s.A.memberId,
      }),
    ).rejects.toThrow(/a você mesmo/);
    await expect(
      as(s.B).mutation(api.leads.createLead, { organizationId: s.organizationId, title: "Com cliente de A", boardId: s.b1.boardId, contactId: s.cA }),
    ).rejects.toThrow(/Contato não encontrado/);
    expect(await countLeads()).toBe(n);

    // Vincular contato de A a um lead dele também não.
    const before = await writesFor(s.leadB);
    await expect(as(s.B).mutation(api.leads.linkContact, { leadId: s.leadB, contactId: s.cA })).rejects.toThrow(/Contato não encontrado/);
    await expect(as(s.B).mutation(api.leads.updateLead, { leadId: s.leadB, contactId: s.cA })).rejects.toThrow(/Contato não encontrado/);
    expect(await writesFor(s.leadB)).toEqual(before);

    // Admin cria para qualquer um, como antes.
    const adminLead = await as(s.admin).mutation(api.leads.createLead, {
      organizationId: s.organizationId, title: "Do admin", boardId: s.b1.boardId, contactId: s.cA,
    });
    await t.run(async (ctx) => { expect((await ctx.db.get(adminLead))?.assignedTo).toBeUndefined(); });
  });
});

describe("atividades, documentos, arquivos", () => {
  test("getActivities e getLeadDocuments: [] fora da carteira; A vê os dele", async () => {
    const s = await seed();
    expect(await as(s.B).query(api.activities.getActivities, { leadId: s.leadA })).toEqual([]);
    expect(await as(s.B).query(api.files.getLeadDocuments, { leadId: s.leadA })).toEqual([]);
    expect((await as(s.A).query(api.activities.getActivities, { leadId: s.leadA })).map((a: any) => a.content)).toEqual([`Nota ${SECRET}`]);
    expect(await as(s.A).query(api.files.getLeadDocuments, { leadId: s.leadA })).toHaveLength(1);
    expect(await as(s.manager).query(api.files.getLeadDocuments, { leadId: s.leadA })).toHaveLength(1);
  });

  test("arquivo do lead: URL e exclusão só para quem vê o lead; saveFile/addLeadDocument recusam alvo de outra carteira", async () => {
    const s = await seed();
    expect(await as(s.B).query(api.files.getFileUrl, { fileId: s.fileA })).toBeNull();
    expect(await as(s.B).query(api.files.getFile, { fileId: s.fileA })).toBeNull();
    expect(await as(s.A).query(api.files.getFileUrl, { fileId: s.fileA })).toBeTypeOf("string");
    await expect(as(s.B).mutation(api.files.deleteFile, { fileId: s.fileA })).rejects.toThrow(/Arquivo não encontrado/);
    await t.run(async (ctx) => { expect(await ctx.db.get(s.fileA)).not.toBeNull(); });

    const storageId = await t.run(async (ctx) => await ctx.storage.store(new Blob(["x"])));
    const fileArgs = { organizationId: s.organizationId, storageId, name: "b.pdf", mimeType: "application/pdf", size: 1, fileType: "lead_document" as const };
    await expect(as(s.B).mutation(api.files.saveFile, { ...fileArgs, leadId: s.leadA })).rejects.toThrow(/Lead não encontrado/);
    await expect(as(s.B).mutation(api.files.saveFile, { ...fileArgs, contactId: s.cA })).rejects.toThrow(/Contato não encontrado/);
    const ownFile = await as(s.B).mutation(api.files.saveFile, { ...fileArgs, leadId: s.leadB });

    // Anexar o arquivo de A ao lead de B não vira leitura do arquivo de A.
    const before = await writesFor(s.leadB);
    await expect(as(s.B).mutation(api.leads.addLeadDocument, { leadId: s.leadB, fileId: s.fileA })).rejects.toThrow(/Arquivo não encontrado/);
    await expect(as(s.B).mutation(api.leads.addLeadDocument, { leadId: s.leadA, fileId: ownFile })).rejects.toThrow(/Lead não encontrado/);
    expect(await writesFor(s.leadB)).toEqual(before);
    await as(s.B).mutation(api.leads.addLeadDocument, { leadId: s.leadB, fileId: ownFile });
    expect(await as(s.B).query(api.files.getLeadDocuments, { leadId: s.leadB })).toHaveLength(1);
  });
});

describe("campanhas e formulários", () => {
  test("destinatários de campanha: página vazia para o restrito; campanhas do lead só com o lead visível", async () => {
    const s = await seed();
    const args = { campaignId: s.campaignId, paginationOpts: { numItems: 10, cursor: null } };
    const bPage = await as(s.B).query(api.campaigns.getCampaignRecipients, args);
    expect(bPage).toEqual({ page: [], isDone: true, continueCursor: "" });
    expect(await as(s.B).query(api.campaigns.getCampaignRecipients, { ...args, search: "5511" })).toEqual(bPage);
    expect((await as(s.admin).query(api.campaigns.getCampaignRecipients, args)).page).toHaveLength(1);
    expect(await as(s.B).query(api.campaigns.getCampaignsForLead, { leadId: s.leadA })).toEqual([]);
    expect(await as(s.A).query(api.campaigns.getCampaignsForLead, { leadId: s.leadA })).toHaveLength(1);
  });

  test("respostas de formulário: vazio/zerado no mesmo formato para o restrito; formId de outra org não abre", async () => {
    const s = await seed();
    const base = { formId: s.formId, organizationId: s.organizationId };
    const now = Date.now() + 1000;
    expect(await as(s.B).query(api.formSubmissions.getFormSubmissions, base)).toEqual([]);
    expect(
      await as(s.B).query(api.formSubmissions.getFormSubmissionsPaginated, { ...base, paginationOpts: { numItems: 10, cursor: null } }),
    ).toEqual({ page: [], isDone: true, continueCursor: "" });
    expect(await as(s.B).query(api.formSubmissions.getFormStats, { ...base, now })).toEqual({
      total: 0, processed: 0, spam: 0, error: 0, last7Days: 0, last30Days: 0,
    });
    const bAnalytics = await as(s.B).query(api.formSubmissions.getFormAnalytics, { ...base, now });
    const adminAnalytics = await as(s.admin).query(api.formSubmissions.getFormAnalytics, { ...base, now });
    leakFree(bAnalytics, s);
    expect(Object.keys(bAnalytics).sort()).toEqual(Object.keys(adminAnalytics).sort());
    expect(bAnalytics.dailySubmissions.map((d: any) => d.date)).toEqual(adminAnalytics.dailySubmissions.map((d: any) => d.date));
    expect(adminAnalytics.total).toBe(1);
    expect(await as(s.admin).query(api.formSubmissions.getFormSubmissions, base)).toHaveLength(1);
    expect((await as(s.manager).query(api.formSubmissions.getFormStats, { ...base, now })).total).toBe(1);

    // Admin de OUTRA org com o formId desta: nada.
    const other = await seed({ moduleOn: false });
    expect(await as(other.admin).query(api.formSubmissions.getFormSubmissions, { formId: s.formId, organizationId: other.organizationId })).toEqual([]);
  });

  test("respostas parciais: formId de outra org não abre; vazio/zerado para o restrito", async () => {
    const s = await seed();
    const now = Date.now();
    await t.run(async (ctx) => {
      for (const status of ["abandoned", "converted"] as const) {
        await ctx.db.insert("formPartials", {
          organizationId: s.organizationId, formId: s.formId, sessionId: `sessao-${status}`, status,
          data: { f1: SECRET }, completedFieldIds: ["f1"], totalFields: 2, completionPercent: 50,
          ipAddress: "10.0.0.1", firstInteractionAt: now, lastActivityAt: now, createdAt: now,
        });
      }
    });
    const base = { formId: s.formId, organizationId: s.organizationId };
    const zero = { total: 0, abandoned: 0, converted: 0, conversionRate: 0, avgCompletionPercent: 0 };

    // Quem vê a org inteira continua lendo.
    expect(await as(s.admin).query(api.formPartials.getFormPartials, base)).toHaveLength(2);
    expect(await as(s.manager).query(api.formPartials.getFormPartials, { ...base, status: "abandoned" })).toHaveLength(1);
    expect(await as(s.admin).query(api.formPartials.getPartialStats, base)).toEqual({
      total: 2, abandoned: 1, converted: 1, conversionRate: 50, avgCompletionPercent: 50,
    });

    // Admin de OUTRA org, com a própria org no argumento e o formId desta: nada, com ou sem filtro.
    const other = await seed({ moduleOn: false });
    const cross = { formId: s.formId, organizationId: other.organizationId };
    expect(await as(other.admin).query(api.formPartials.getFormPartials, cross)).toEqual([]);
    expect(await as(other.admin).query(api.formPartials.getFormPartials, { ...cross, status: "abandoned" })).toEqual([]);
    expect(await as(other.admin).query(api.formPartials.getPartialStats, cross)).toEqual(zero);

    // Mesma org, mas sem Inbox e sem Leads (perfil "Só agenda"): a lista vem vazia. Com um dos dois, volta a ver.
    const manager = (await t.run((ctx) => ctx.db.query("teamMembers").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).collect()))
      .find((m) => m.role === "manager")!;
    await t.run((ctx) => ctx.db.patch(manager._id, { permissions: AGENDA_ONLY_PERMISSIONS }));
    expect(await as(s.manager).query(api.formPartials.getFormPartials, base)).toEqual([]);
    await t.run((ctx) => ctx.db.patch(manager._id, { permissions: { ...AGENDA_ONLY_PERMISSIONS, inbox: "view_all" } }));
    expect(await as(s.manager).query(api.formPartials.getFormPartials, base)).toHaveLength(2);

    // Restrito da mesma org: igual às respostas completas.
    expect(await as(s.B).query(api.formPartials.getFormPartials, base)).toEqual([]);
    expect(await as(s.B).query(api.formPartials.getPartialStats, base)).toEqual(zero);
  });
});
