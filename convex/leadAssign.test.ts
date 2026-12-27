/// <reference types="vite/client" />
/**
 * Porta única de atribuição (`lib/leadAssign.assignLeadCore`), um caso por caminho real: responsável mudou = UM
 * `lead.assigned` com o `via` certo e UMA auditoria `assign`; responsável igual = nenhum dos dois. O Desfazer do
 * Telegram está em `telegramF3.test.ts`; a guarda de fonte, em `leadAssignPort.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { trackT } from "./lib/pendingJobs.test-helper";
import { acceptHandoffForReply } from "./lib/handoffOnReply";
import { assignLeadCore } from "./lib/leadAssign";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const T0 = Date.UTC(2026, 11, 14, 15);

let t: TestConvex<typeof schema>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  t = trackT(convexTest(schema, modules));
});
afterEach(() => {
  vi.useRealTimers();
});

async function seed() {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Conta", slug: "conta",
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", aiConfig: { enabled: true, autoAssign: false, handoffThreshold: 0.8 } },
      createdAt: now, updatedAt: now,
    });
    const human = async (name: string, extra: Partial<Doc<"teamMembers">> = {}) => {
      const userId = await ctx.db.insert("users", {});
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId, name, role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now, ...extra,
      });
      return { userId, memberId };
    };
    const admin = await human("Admin");
    const bia = await human("Bia");
    const removed = await human("Saiu", { removedAt: now });
    const org = (await ctx.db.get(organizationId))!;
    await ctx.db.patch(organizationId, {
      settings: { ...org.settings, aiConfig: { ...org.settings.aiConfig!, lgpdAck: { acceptedAt: now, acceptedBy: admin.memberId } } },
    });
    const agentId = await ctx.db.insert("teamMembers", {
      organizationId, name: "Atendente", role: "ai", type: "ai", status: "active",
      agentProfile: { kind: "attendant", mode: "suggest" }, createdAt: now, updatedAt: now,
    });
    const configId = await ctx.db.insert("channelConfigs", {
      organizationId, channel: "whatsapp", provider: "meta", displayName: "Número", phoneNumberId: "55500001",
      status: "active", createdAt: now, updatedAt: now,
    });
    const boardId = await ctx.db.insert("boards", { organizationId, name: "Funil", color: "#000", isDefault: true, order: 0, createdAt: now, updatedAt: now });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Novo", color: "#000", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now,
    });
    const contactId = await ctx.db.insert("contacts", { organizationId, firstName: "Cliente", tags: [], createdAt: now, updatedAt: now });
    const leadId = await ctx.db.insert("leads", {
      organizationId, title: "Lead", contactId, boardId, stageId, assignedTo: bia.memberId, value: 0, currency: "BRL",
      priority: "medium", temperature: "cold", tags: [], customFields: {}, conversationStatus: "new",
      lastActivityAt: now, createdAt: now, updatedAt: now,
    });
    const conversationId = await ctx.db.insert("conversations", {
      organizationId, leadId, channel: "whatsapp", channelConfigId: configId, status: "active", lastInboundAt: now,
      messageCount: 0, createdAt: now, updatedAt: now,
    });
    await ctx.db.insert("webhooks", {
      organizationId, name: "Tudo", url: "https://example.test/hook", events: ["*"], secret: "segredo", isActive: true, createdAt: now,
    });
    return { organizationId, admin, bia, removed, agentId, contactId, boardId, stageId, leadId, conversationId };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;

const as = (m: { userId: Id<"users"> }) => t.withIdentity({ subject: `${m.userId}|s1` });
const setOwner = (s: Seed, assignedTo: Id<"teamMembers"> | undefined) => t.run((ctx) => ctx.db.patch(s.leadId, { assignedTo }));
const leadOf = async (s: Seed) => (await t.run((ctx) => ctx.db.get(s.leadId)))!;

/** `lead.assigned` agendados, auditorias `assign` do lead e atividades dele. */
async function trail(s: Seed) {
  return await t.run(async (ctx) => {
    const jobs = await ctx.db.system.query("_scheduled_functions").collect();
    const events = jobs
      .filter((j) => j.name.includes("internalEnqueueEvent"))
      .map((j) => j.args[0] as { event: string; payload: Record<string, unknown> });
    const audits = (await ctx.db.query("auditLogs").collect()).filter((a) => a.entityType === "lead" && a.entityId === s.leadId);
    return {
      assigned: events.filter((e) => e.event === "lead.assigned").map((e) => e.payload),
      events: events.map((e) => e.event),
      assigns: audits.filter((a) => a.action === "assign"),
      audits,
      activities: await ctx.db.query("activities").withIndex("by_lead", (q) => q.eq("leadId", s.leadId)).collect(),
      emails: jobs.filter((j) => j.name.includes("dispatchNotification") && (j.args[0] as any).eventType === "leadAssigned").map((j) => j.args[0] as any),
      bells: (await ctx.db.query("notifications").collect()).filter((n) => n.type === "lead_assigned"),
    };
  });
}

/** Aviso de mensagem nova, não lido, na conversa do lead. */
const unreadNotice = (s: Seed, memberId: Id<"teamMembers">) =>
  t.run((ctx) =>
    ctx.db.insert("notifications", {
      organizationId: s.organizationId, memberId, type: "new_message", title: "Mensagem", conversationId: s.conversationId, createdAt: Date.now(),
    } as any)
  );
const newHandoff = (s: Seed) =>
  t.run((ctx) =>
    ctx.db.insert("handoffs", {
      organizationId: s.organizationId, leadId: s.leadId, conversationId: s.conversationId, fromMemberId: s.agentId,
      reason: "pediu desconto", suggestedActions: [], origin: "ai_tool", status: "pending", createdAt: Date.now(),
    })
  );

type Path = {
  name: string;
  via: string;
  /** Leva o lead para `to(s)`; quem age é o Admin. */
  run: (s: Seed) => Promise<unknown>;
  to: (s: Seed) => Id<"teamMembers">;
  activity: string;
};
const toAdmin = (s: Seed) => s.admin.memberId;
const toAgent = (s: Seed) => s.agentId;
const PATHS: Path[] = [
  { name: "tela", via: "app", to: toAdmin, activity: "Assigned to Admin",
    run: (s) => as(s.admin).mutation(api.leads.assignLead, { leadId: s.leadId, assignedTo: s.admin.memberId }) },
  { name: "REST/MCP", via: "rest", to: toAdmin, activity: "Assigned to Admin",
    run: (s) => t.mutation(internal.leads.internalAssignLead, { leadId: s.leadId, assignedTo: s.admin.memberId, teamMemberId: s.admin.memberId }) },
  { name: "lote", via: "bulk", to: toAdmin, activity: "Assigned to Admin",
    run: (s) => as(s.admin).mutation(api.leads.bulkAssignLeads, { organizationId: s.organizationId, leadIds: [s.leadId, s.leadId], assignedTo: s.admin.memberId }) },
  { name: "Copiloto", via: "copilot", to: toAdmin, activity: "Atribuído a Admin via Copiloto",
    run: (s) => t.mutation(internal.copilot.internalRunCopilotWriteTool, {
      name: "assignLead", argsJson: JSON.stringify({ leadId: s.leadId, memberName: "Admin" }), organizationId: s.organizationId, memberId: s.admin.memberId,
    }) },
  { name: "assumir conversa", via: "assume", to: toAdmin, activity: "Admin assumiu a conversa (IA pausada)",
    run: (s) => as(s.admin).mutation(api.conversations.assumeConversation, { conversationId: s.conversationId }) },
  { name: "aceitar repasse", via: "handoff", to: toAdmin, activity: "Repasse aceito por Admin — conversa assumida (IA pausada)",
    run: async (s) => as(s.admin).mutation(api.handoffs.acceptHandoff, { handoffId: await newHandoff(s) }) },
  { name: "repasse aceito por resposta", via: "handoff_reply", to: toAdmin, activity: "Repasse aceito por Admin — conversa assumida (IA pausada)",
    run: async (s) => {
      const id = await newHandoff(s);
      return await t.run(async (ctx) => {
        await acceptHandoffForReply(ctx, { handoff: (await ctx.db.get(id))!, via: "reply_app", at: Date.now(), senderMemberId: s.admin.memberId });
      });
    } },
  { name: "devolver à IA", via: "return_to_ai", to: toAgent, activity: "Admin devolveu a conversa para a IA",
    run: (s) => as(s.admin).mutation(api.attendant.returnToAi, { conversationId: s.conversationId }) },
  { name: "devolver à IA com instrução (job do repasse recusado)", via: "return_to_ai", to: toAgent, activity: "Admin devolveu a conversa para a IA com instrução",
    run: (s) => t.mutation(internal.attendant.internalQueueInstructedTurn, { conversationId: s.conversationId, instructedBy: s.admin.memberId, instruction: "ofereça 10%" }) },
];

describe.each(PATHS)("$name (via $via)", ({ run, to, via, activity }) => {
  test("responsável mudou: um lead.assigned, uma auditoria, uma atividade, avisos do dono anterior resolvidos", async () => {
    const s = await seed();
    const notice = await unreadNotice(s, s.bia.memberId);
    await run(s);
    const r = await trail(s);
    expect((await leadOf(s)).assignedTo).toBe(to(s));
    expect(r.assigned).toEqual([{ leadId: s.leadId, oldAssignedTo: s.bia.memberId, newAssignedTo: to(s), via }]);
    expect(r.assigns).toHaveLength(1);
    expect(r.assigns[0]).toMatchObject({
      actorId: s.admin.memberId, actorType: "human",
      changes: { before: { assignedTo: s.bia.memberId }, after: { assignedTo: to(s) } },
    });
    expect(r.activities.map((a) => a.content)).toEqual([activity]);
    expect((await t.run((ctx) => ctx.db.get(notice)))!.data).toMatchObject({ resolvedReason: "lead_reassigned" });
  });

  test("responsável igual: nenhum lead.assigned e nenhuma auditoria assign", async () => {
    const s = await seed();
    await setOwner(s, to(s));
    await run(s);
    const r = await trail(s);
    expect((await leadOf(s)).assignedTo).toBe(to(s));
    expect(r.assigned).toEqual([]);
    expect(r.assigns).toEqual([]);
  });
});

describe("o que cada caminho grava junto", () => {
  test("aceitar repasse grava handoffState mesmo quando o lead já era de quem aceitou; a auditoria aponta o repasse", async () => {
    const s = await seed();
    await setOwner(s, s.admin.memberId);
    const first = await newHandoff(s);
    await as(s.admin).mutation(api.handoffs.acceptHandoff, { handoffId: first });
    expect((await leadOf(s)).handoffState).toMatchObject({ status: "completed", toMemberId: s.admin.memberId });
    const second = await newHandoff(s);
    await as(s.bia).mutation(api.handoffs.acceptHandoff, { handoffId: second });
    expect((await trail(s)).assigns.map((a) => a.metadata?.handoffId)).toEqual([second]);
  });

  test("devolver à IA limpa handoffState e continua auditado (update) quando o lead já era do atendente", async () => {
    const s = await seed();
    await t.run((ctx) =>
      ctx.db.patch(s.leadId, { assignedTo: s.agentId, handoffState: { status: "completed", fromMemberId: s.agentId, reason: "x", suggestedActions: [], requestedAt: T0 } as any })
    );
    await as(s.admin).mutation(api.attendant.returnToAi, { conversationId: s.conversationId });
    expect((await leadOf(s)).handoffState).toBeUndefined();
    const audit = (await trail(s)).audits.filter((a) => a.metadata?.returnedToAi === true);
    expect(audit.map((a) => a.action)).toEqual(["update"]);
  });

  test("tirar o responsável: newAssignedTo ausente no payload", async () => {
    const s = await seed();
    await as(s.admin).mutation(api.leads.assignLead, { leadId: s.leadId });
    const [payload] = (await trail(s)).assigned;
    expect(payload).toMatchObject({ oldAssignedTo: s.bia.memberId, via: "app" });
    expect(payload.newAssignedTo).toBeUndefined();
  });

  test("extraPatch vence os carimbos da porta e entra no mesmo patch", async () => {
    const s = await seed();
    vi.setSystemTime(T0 + 60_000);
    await t.run(async (ctx) => {
      const lead = (await ctx.db.get(s.leadId))!;
      const actor = (await ctx.db.get(s.admin.memberId))!;
      await assignLeadCore(ctx, { lead, toMemberId: s.admin.memberId, actor, via: "undo", notify: "none", extraPatch: { lastActivityAt: lead.lastActivityAt } });
    });
    expect(await leadOf(s)).toMatchObject({ assignedTo: s.admin.memberId, lastActivityAt: T0, updatedAt: T0 + 60_000 });
  });
});

describe("destino e avisos", () => {
  test("membro removido é recusado em todo caminho com destino livre, inclusive no Copiloto; nada é gravado", async () => {
    const s = await seed();
    const refused = /foi removido/;
    await expect(as(s.admin).mutation(api.leads.assignLead, { leadId: s.leadId, assignedTo: s.removed.memberId })).rejects.toThrow(refused);
    // Lote sem nenhum lead a mudar também recusa.
    await expect(
      as(s.admin).mutation(api.leads.bulkAssignLeads, { organizationId: s.organizationId, leadIds: [], assignedTo: s.removed.memberId })
    ).rejects.toThrow(refused);
    await expect(
      t.mutation(internal.copilot.internalRunCopilotWriteTool, {
        name: "assignLead", argsJson: JSON.stringify({ leadId: s.leadId, memberName: "Saiu" }), organizationId: s.organizationId, memberId: s.admin.memberId,
      })
    ).rejects.toThrow(refused);
    expect((await leadOf(s)).assignedTo).toBe(s.bia.memberId);
    expect((await trail(s)).assigned).toEqual([]);
  });

  test("Copiloto: membro removido pela tela de equipe não é encontrado e nada muda", async () => {
    const s = await seed();
    await setOwner(s, undefined);
    await as(s.admin).mutation(api.teamMembers.removeTeamMember, { teamMemberId: s.bia.memberId });
    expect(await t.run((ctx) => ctx.db.get(s.bia.memberId))).toMatchObject({ status: "inactive", removedAt: expect.any(Number) });
    const result = await t.mutation(internal.copilot.internalRunCopilotWriteTool, {
      name: "assignLead", argsJson: JSON.stringify({ leadId: s.leadId, memberName: "Bia" }), organizationId: s.organizationId, memberId: s.admin.memberId,
    });
    expect(result).toEqual({ error: 'Membro "Bia" não encontrado' });
    expect((await leadOf(s)).assignedTo).toBeUndefined();
    expect((await trail(s)).assigned).toEqual([]);
  });

  test("lote: vários leads, um evento por lead, todos para o destino validado uma vez", async () => {
    const s = await seed();
    const other = await t.run(async (ctx) => {
      const { _id, _creationTime, ...lead } = (await ctx.db.get(s.leadId))!;
      return await ctx.db.insert("leads", { ...lead, title: "Outro" });
    });
    await as(s.admin).mutation(api.leads.bulkAssignLeads, { organizationId: s.organizationId, leadIds: [s.leadId, other], assignedTo: s.admin.memberId });
    expect((await trail(s)).assigned.map((p) => [p.leadId, p.newAssignedTo])).toEqual([[s.leadId, s.admin.memberId], [other, s.admin.memberId]]);
  });

  test("sino e e-mail: tela, REST e Copiloto avisam o novo responsável; lote não", async () => {
    const s = await seed();
    const reset = () => setOwner(s, undefined);
    await reset();
    await as(s.admin).mutation(api.leads.assignLead, { leadId: s.leadId, assignedTo: s.bia.memberId });
    await reset();
    await t.mutation(internal.leads.internalAssignLead, { leadId: s.leadId, assignedTo: s.bia.memberId, teamMemberId: s.admin.memberId });
    await reset();
    await t.mutation(internal.copilot.internalRunCopilotWriteTool, {
      name: "assignLead", argsJson: JSON.stringify({ leadId: s.leadId, memberName: "Bia" }), organizationId: s.organizationId, memberId: s.admin.memberId,
    });
    let r = await trail(s);
    expect(r.emails.map((e) => e.recipientMemberId)).toEqual([s.bia.memberId, s.bia.memberId, s.bia.memberId]);
    expect(r.bells.length).toBeGreaterThan(0);
    const bells = r.bells.length;
    await reset();
    await as(s.admin).mutation(api.leads.bulkAssignLeads, { organizationId: s.organizationId, leadIds: [s.leadId], assignedTo: s.bia.memberId });
    r = await trail(s);
    expect(r.emails).toHaveLength(3);
    expect(r.bells).toHaveLength(bells);
  });

  test("atividade do Copiloto leva o id do destino", async () => {
    const s = await seed();
    await PATHS.find((p) => p.via === "copilot")!.run(s);
    expect((await trail(s)).activities[0].metadata).toMatchObject({ via: "copilot", newAssignedTo: s.admin.memberId });
  });
});

test("lead que nasce atribuído emite lead.created e nunca lead.assigned", async () => {
  const s = await seed();
  await as(s.admin).mutation(api.leads.createLead, {
    organizationId: s.organizationId, title: "Novo", contactId: s.contactId, boardId: s.boardId, stageId: s.stageId, assignedTo: s.bia.memberId,
  });
  await t.mutation(internal.leads.internalCreateLead, {
    organizationId: s.organizationId, title: "Formulário", contactId: s.contactId, boardId: s.boardId, stageId: s.stageId,
    assignedTo: s.bia.memberId, teamMemberId: s.admin.memberId, systemIngest: true, assignmentVia: "form",
  });
  expect((await trail(s)).events).toEqual(["lead.created", "lead.created"]);
});
