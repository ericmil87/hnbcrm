/// <reference types="vite/client" />
/**
 * Carteira por responsável (módulo `memberScope`) — Copiloto. Cada tool age COMO o membro: o
 * restrito B nunca lê, agrega, altera, propõe nem confirma nada do A (lead, contato, conversa,
 * tarefa, campanha); recusas iguais às do registro inexistente. Ações pendentes são rechecadas na
 * confirmação, e só quem pediu confirma. Admin vê tudo; módulo desligado = B igual ao admin.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { internal } from "./_generated/api";
import { Id } from "./_generated/dataModel";
import schema from "./schema";
import { buildSearchText } from "./lib/searchText";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

let t: TestConvex<typeof schema>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-03T15:00:00Z"));
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
  for (const level of ["log", "warn", "error", "info"] as const) vi.spyOn(console, level).mockImplementation(() => {});
  t = convexTest(schema, modules);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const PHONE_A = "5511987650001";
const PHONE_B = "5511987650002";
const A_SECRETS = ["SEGREDO-DO-A", "87650001", "LEAD-DO-A", "SEGREDO-HANDOFF-A", "SEGREDO-TAREFA-A", "SEGREDO-MSG-A"];

async function seed(opts: { moduleOn?: boolean } = {}) {
  const moduleOn = opts.moduleOn ?? true;
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org Corretores",
      slug: `org-${Math.random().toString(36).slice(2)}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { memberScope: moduleOn, telegram: true } },
      createdAt: now,
      updatedAt: now,
    } as any);
    const mk = async (name: string, role: "admin" | "manager" | "agent") => {
      const userId = await ctx.db.insert("users", { email: `${name.toLowerCase()}@example.test` });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId, name, role, type: "human", status: "active", createdAt: now, updatedAt: now,
      });
      return { userId, memberId };
    };
    const admin = await mk("Admin", "admin");
    const manager = await mk("Gerente", "manager");
    const A = await mk("CorretorA", "agent");
    const B = await mk("CorretorB", "agent");
    const C = await mk("CorretorC", "agent");
    const aiId = await ctx.db.insert("teamMembers", {
      organizationId, name: "Ana (IA)", role: "ai", type: "ai", status: "active",
      agentProfile: { kind: "attendant", mode: "suggest" }, createdAt: now, updatedAt: now,
    });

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
      organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now,
    });
    const contact = async (firstName: string, phone: string) =>
      await ctx.db.insert("contacts", {
        organizationId, firstName, phone, tags: [],
        searchText: buildSearchText({ firstName, phone }) || undefined, createdAt: now, updatedAt: now,
      });
    const lead = async (title: string, contactId: Id<"contacts">, channelConfigId: Id<"channelConfigs">) =>
      await ctx.db.insert("leads", {
        organizationId, title, contactId, channelConfigId, boardId, stageId, value: 0, currency: "BRL",
        priority: "medium", temperature: "warm", tags: [], customFields: {}, conversationStatus: "active",
        lastActivityAt: now, createdAt: now, updatedAt: now,
      });
    const conversation = async (leadId: Id<"leads">, channelConfigId: Id<"channelConfigs">) =>
      await ctx.db.insert("conversations", {
        organizationId, leadId, channel: "whatsapp", channelConfigId, status: "active",
        lastMessageAt: now, messageCount: 0, createdAt: now, updatedAt: now,
      });
    const cA = await contact("SEGREDO-DO-A", PHONE_A);
    const lA = await lead("LEAD-DO-A", cA, chA);
    const convA = await conversation(lA, chA);
    const cB = await contact("CLIENTE-DO-B", PHONE_B);
    const lB = await lead("LEAD-DO-B", cB, chB);
    const convB = await conversation(lB, chB);

    const handoff = async (leadId: Id<"leads">, conversationId: Id<"conversations">, toMemberId: Id<"teamMembers">, summary: string) =>
      await ctx.db.insert("handoffs", {
        organizationId, leadId, conversationId, fromMemberId: admin.memberId, toMemberId, reason: "ajuda", summary,
        suggestedActions: [], origin: "human", status: "pending", createdAt: now,
      });
    const hA = await handoff(lA, convA, A.memberId, "SEGREDO-HANDOFF-A");
    const hB = await handoff(lB, convB, B.memberId, "SEGREDO-HANDOFF-B");

    const task = async (title: string, assignee: Id<"teamMembers">, leadId: Id<"leads">) =>
      await ctx.db.insert("tasks", {
        organizationId, title, type: "task", status: "pending", priority: "medium", assignedTo: assignee,
        createdBy: admin.memberId, leadId, createdAt: now, updatedAt: now,
      });
    const tA = await task("SEGREDO-TAREFA-A", A.memberId, lA);
    const tB = await task("TAREFA-DO-B", B.memberId, lB);

    const campaign = async (name: string, channelConfigId: Id<"channelConfigs">) =>
      await ctx.db.insert("campaigns", {
        organizationId, name, status: "running", channelConfigId, provider: "bridge",
        content: { kind: "text", variants: [{ text: "Oi" }] }, audience: { source: "manual" },
        schedule: { timezone: "UTC", windowStartHour: 0, windowEndHour: 24, days: [0, 1, 2, 3, 4, 5, 6] },
        pacing: { minDelaySec: 1, maxDelaySec: 2, batchSize: 0, batchPauseMin: 0, maxPerHour: 100, maxPerDay: 1000 },
        safeMode: true, safety: { checkNumbersFirst: false },
        stats: { total: 0, pending: 0, queued: 0, sent: 0, delivered: 0, read: 0, replied: 0, failed: 0, skipped: 0, optedOut: 0, consecutiveFailures: 0 },
        tickToken: "tk", createdBy: admin.memberId, createdAt: now, updatedAt: now,
      } as never);
    const campA = await campaign("SEGREDO-CAMP-A", chA);
    await ctx.db.insert("messages", {
      organizationId, conversationId: convA, leadId: lA, direction: "inbound", senderType: "contact",
      content: "SEGREDO-MSG-A", contentType: "text", isInternal: false, createdAt: now,
    });
    const campB = await campaign("CAMP-DO-B", chB);

    return {
      organizationId, admin, manager, A, B, C, aiId, chA, chB, boardId, stageId,
      cA, lA, convA, cB, lB, convB, hA, hB, tA, tB, campA, campB,
    };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;
type M = { userId: Id<"users">; memberId: Id<"teamMembers"> };

const expectNoSecretsOfA = (value: unknown, s: Seed) => {
  const json = JSON.stringify(value);
  for (const secret of [...A_SECRETS, "SEGREDO-CAMP-A", s.cA, s.lA, s.convA, s.hA, s.tA, s.campA]) expect(json).not.toContain(secret);
};

/** Resultado da tool, ou `{thrown}` quando o RBAC do membro recusa antes do executor (sem dado). */
const read = async (s: Seed, m: M, name: string, args: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => {
  try {
    return await t.query(internal.copilot.internalRunCopilotReadTool, {
      name, argsJson: JSON.stringify(args), organizationId: s.organizationId, memberId: m.memberId, now: Date.now(), ...extra,
    });
  } catch (e) {
    return { thrown: e instanceof Error ? e.message : String(e) };
  }
};
const write = async (s: Seed, m: M, name: string, args: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => {
  try {
    return await t.mutation(internal.copilot.internalRunCopilotWriteTool, {
      name, argsJson: JSON.stringify(args), organizationId: s.organizationId, memberId: m.memberId, ...extra,
    });
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e), thrown: true };
  }
};
const grantLeadsFull = (s: Seed, m: M) =>
  t.run(async (ctx) => {
    const me = (await ctx.db.get(m.memberId))!;
    await ctx.db.patch(m.memberId, {
      permissions: { leads: "full", contacts: "edit", inbox: "reply", tasks: "edit_own", reports: "view", team: "view",
        settings: "none", auditLogs: "none", apiKeys: "none", campaigns: "manage", agenda: "view_own" },
    } as any);
    return me;
  });

/** Leituras que o B faz; cada uma vai pelo executor real com o escopo dele. */
const READS = (s: Seed): Array<[string, Record<string, unknown>]> => [
  ["listLeads", {}],
  ["getLeadDetail", { leadId: s.lA }],
  ["searchContacts", { query: "SEGREDO" }],
  ["searchContacts", { query: "87650001" }],
  ["getPipelineOverview", {}],
  ["getDashboardStats", {}],
  ["listTasks", {}],
  ["listCampaigns", {}],
  ["getCampaignReport", { campaignId: s.campA }],
  ["previewCampaignAudience", { source: "segment" }],
  ["getConversationHistory", { leadId: s.lA }],
  ["listMyOpenTasks", {}],
  ["listGroups", {}],
  ["getAgendaDay", {}],
];

describe("Copiloto: leituras como B", () => {
  test("nenhuma tool de leitura devolve nada do A; recusas iguais às do inexistente", async () => {
    const s = await seed();
    for (const [name, args] of READS(s)) {
      const res = await read(s, s.B, name, args);
      expectNoSecretsOfA(res, s);
    }
    expect(await read(s, s.B, "getLeadDetail", { leadId: s.lA })).toEqual({ error: "Lead não encontrado" });
    expect(await read(s, s.B, "getCampaignReport", { campaignId: s.campA })).toEqual({ error: "Campanha não encontrada" });
    // Conversa em foco (Telegram) fora da carteira = sem foco.
    const focused = await read(s, s.B, "getConversationHistory", {}, { focusConversationId: s.convA });
    expectNoSecretsOfA(focused, s);
    expect(focused).toEqual(await read(s, s.B, "getConversationHistory", {}));
    expect(focused).toMatchObject({ status: "sem_conversa" });
    expect(await read(s, s.B, "getConversationHistory", { leadId: s.lA })).toEqual(
      await read(s, s.B, "getConversationHistory", { leadId: "k17000000000000000000000000000000" }),
    );
  });

  test("agregados contam só a carteira do B", async () => {
    const s = await seed();
    const listB = (await read(s, s.B, "listLeads", {})) as { leads: Array<{ title: string }>; count: number };
    expect(listB.leads.map((l) => l.title)).toEqual(["LEAD-DO-B"]);
    expect(listB.count).toBe(1);
    const overviewB = JSON.stringify(await read(s, s.B, "getPipelineOverview", {}));
    const overviewAdmin = JSON.stringify(await read(s, s.admin, "getPipelineOverview", {}));
    expect(overviewB).not.toEqual(overviewAdmin);
    const tasksB = JSON.stringify(await read(s, s.B, "listTasks", {}));
    expect(tasksB).toContain("TAREFA-DO-B");
    expect(tasksB).not.toContain("SEGREDO-TAREFA-A");
  });

  test("restrito recebe o aviso de carteira em cada leitura; admin e módulo desligado, não", async () => {
    const s = await seed();
    for (const name of ["listLeads", "getPipelineOverview", "getDashboardStats", "listTasks", "searchContacts"]) {
      const b = (await read(s, s.B, name, { query: "CLIENTE" })) as Record<string, unknown>;
      expect(String(b.escopo), name).toContain("na sua carteira");
      expect(String(b.escopo)).toContain("não a organização inteira");
      expect(await read(s, s.admin, name, { query: "CLIENTE" }), name).not.toHaveProperty("escopo");
    }
    // Erro de recusa continua igual ao do registro inexistente (sem campo extra).
    expect(await read(s, s.B, "getLeadDetail", { leadId: s.lA })).toEqual({ error: "Lead não encontrado" });
    const off = await seed({ moduleOn: false });
    expect(await read(off, off.B, "listLeads", {})).not.toHaveProperty("escopo");
  });

  test("A e admin leem o que é do A", async () => {
    const s = await seed();
    for (const m of [s.A, s.admin]) {
      expect(JSON.stringify(await read(s, m, "getLeadDetail", { leadId: s.lA }))).toContain("LEAD-DO-A");
      expect(JSON.stringify(await read(s, m, "searchContacts", { query: "SEGREDO" }))).toContain("SEGREDO-DO-A");
      expect(JSON.stringify(await read(s, m, "getConversationHistory", { leadId: s.lA }))).toContain("SEGREDO-MSG-A");
      expect(JSON.stringify(await read(s, m, "getCampaignReport", { campaignId: s.campA }))).toContain("SEGREDO-CAMP-A");
    }
  });

  test("módulo desligado: B lê o mesmo que o admin", async () => {
    const s = await seed({ moduleOn: false });
    for (const [name, args] of READS(s)) {
      if (name === "listMyOpenTasks") continue; // "minhas" por definição
      const b = await read(s, s.B, name, args);
      if ("thrown" in b) continue; // RBAC do papel (não é carteira): o agente não tem essa permissão
      expect(b, name).toEqual(await read(s, s.admin, name, args));
    }
    expect(JSON.stringify(await read(s, s.B, "getLeadDetail", { leadId: s.lA }))).toContain("LEAD-DO-A");
  });
});

describe("Copiloto: campanhas como B com campaigns:manage", () => {
  test("público por segmento e rascunho por segmento recusados; rascunho no número do A recusado", async () => {
    const s = await seed();
    await grantLeadsFull(s, s.B);
    const preview = await read(s, s.B, "previewCampaignAudience", { source: "segment" });
    expect(preview).toEqual({
      error: "Com a Carteira por responsável ligada, o público por segmento é montado por um administrador ou gerente.",
    });
    const draftSegment = await write(s, s.B, "createCampaignDraft", { name: "x", variants: ["oi"], audience: { kind: "segment" } });
    expect(draftSegment).toHaveProperty("error");
    const draftOnA = await write(s, s.B, "createCampaignDraft", { name: "x", variants: ["oi"], channelName: "Número A" });
    expect(draftOnA).toHaveProperty("error");
    expectNoSecretsOfA([preview, draftSegment, draftOnA], s);
    const campaigns = await t.run((ctx) => ctx.db.query("campaigns").collect());
    expect(campaigns).toHaveLength(2);
    // Admin monta o público por segmento normalmente.
    expect(await read(s, s.admin, "previewCampaignAudience", { source: "segment" })).not.toHaveProperty("error");
  });
});

describe("Copiloto: escritas como B", () => {
  test("nada do A é alterado, atribuído, proposto ou criado sobre ele", async () => {
    const s = await seed();
    await grantLeadsFull(s, s.B);
    const before = await t.run(async (ctx) => ({
      lead: await ctx.db.get(s.lA),
      tasks: (await ctx.db.query("tasks").collect()).length,
      leads: (await ctx.db.query("leads").collect()).length,
      pending: (await ctx.db.query("pendingActions").collect()).length,
      queue: (await ctx.db.query("aiReplyQueue").collect()).length,
      handoff: await ctx.db.get(s.hA),
    }));
    const attempts: Array<[string, Record<string, unknown>]> = [
      ["updateLead", { leadId: s.lA, title: "roubado" }],
      ["moveLead", { leadId: s.lA, stageName: "Novo" }],
      ["assignLead", { leadId: s.lA, memberName: "CorretorB" }],
      ["deleteLead", { leadId: s.lA }],
      ["createTask", { title: "x", leadId: s.lA }],
      ["createLead", { title: "novo", contactId: s.cA }],
      ["instructAttendant", { instruction: "oi", leadId: s.lA }],
      ["regenerateAiReply", { leadId: s.lA }],
      ["acceptHandoff", { leadId: s.lA }],
      ["sendCustomerReply", { text: "oi", leadId: s.lA }],
    ];
    for (const [name, args] of attempts) {
      const res = await write(s, s.B, name, args);
      expect(res, name).toHaveProperty("error");
      expectNoSecretsOfA(res, s);
    }
    const after = await t.run(async (ctx) => ({
      lead: await ctx.db.get(s.lA),
      tasks: (await ctx.db.query("tasks").collect()).length,
      leads: (await ctx.db.query("leads").collect()).length,
      pending: (await ctx.db.query("pendingActions").collect()).length,
      queue: (await ctx.db.query("aiReplyQueue").collect()).length,
      handoff: await ctx.db.get(s.hA),
    }));
    expect(after).toEqual(before);
    // Atribuir só a si mesmo, e só o que já é dele.
    const toA = await write(s, s.B, "assignLead", { leadId: s.lB, memberName: "CorretorA" });
    expect(toA).toHaveProperty("error");
  });

  test("criar lead como B cai na carteira dele (sem número: atribuído a ele)", async () => {
    const s = await seed();
    const res = (await write(s, s.B, "createLead", { title: "Lead novo do B" })) as { leadId: Id<"leads"> };
    const lead = await t.run((ctx) => ctx.db.get(res.leadId));
    expect(lead?.assignedTo === s.B.memberId || lead?.channelConfigId === s.chB).toBe(true);
    expect(JSON.stringify(await read(s, s.B, "getLeadDetail", { leadId: res.leadId }))).toContain("Lead novo do B");
  });

  test("admin altera o lead do A pelo Copiloto", async () => {
    const s = await seed();
    const res = await write(s, s.admin, "updateLead", { leadId: s.lA, title: "LEAD-DO-A editado" });
    expect(res).not.toHaveProperty("error");
    expect((await t.run((ctx) => ctx.db.get(s.lA)))?.title).toBe("LEAD-DO-A editado");
  });
});

describe("Copiloto: confirmação de ação pendente", () => {
  test("só quem pediu confirma; se o lead saiu da carteira, a confirmação recusa e nada é excluído", async () => {
    const s = await seed();
    await grantLeadsFull(s, s.A);
    await grantLeadsFull(s, s.B);
    const proposed = (await write(s, s.A, "deleteLead", { leadId: s.lA })) as { status: string; pendingActionId: Id<"pendingActions"> };
    expect(proposed.status).toBe("confirmacao_necessaria");

    await expect(
      t.mutation(internal.copilot.internalConfirmPendingAction, { pendingActionId: proposed.pendingActionId, memberId: s.B.memberId }),
    ).rejects.toThrow(/Apenas quem solicitou/);

    // O número A passa para o B: o A perde o lead entre a proposta e a confirmação.
    await t.run((ctx) => ctx.db.patch(s.chA, { ownerMemberIds: [s.B.memberId] }));
    await expect(
      t.mutation(internal.copilot.internalConfirmPendingAction, { pendingActionId: proposed.pendingActionId, memberId: s.A.memberId }),
    ).rejects.toThrow(/Lead não existe mais/);
    expect(await t.run((ctx) => ctx.db.get(s.lA))).not.toBeNull();
  });

  test("com o lead ainda na carteira, quem pediu confirma e exclui", async () => {
    const s = await seed();
    await grantLeadsFull(s, s.A);
    const proposed = (await write(s, s.A, "deleteLead", { leadId: s.lA })) as { pendingActionId: Id<"pendingActions"> };
    const out = await t.mutation(internal.copilot.internalConfirmPendingAction, {
      pendingActionId: proposed.pendingActionId, memberId: s.A.memberId,
    });
    expect(out.ok).toBe(true);
  });
});
