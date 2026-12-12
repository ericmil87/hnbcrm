/// <reference types="vite/client" />
/**
 * Carteira por responsável (módulo `memberScope`) — wrappers `internal*` da REST/MCP de leads, contatos,
 * tarefas, comentários, atividades, agenda (eventos) e agendamentos. O ator é o membro da API key
 * (`teamMemberId`/`actorMemberId`). B é agente com número próprio e NÃO pode ler nem mexer no que é
 * do A; recusa de registro escondido = a mesma resposta/erro do registro inexistente. Admin e IA veem
 * tudo; módulo desligado: B como o admin; sem ator (sistema/ingest): sem escopo.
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
  t = convexTest(schema, modules);
});
afterEach(async () => {
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  vi.useRealTimers();
});

const DAY = 86_400_000;
const SECRETS_A = ["SEGREDO-DO-A", "LEAD-DO-A", "TAREFA-DO-A", "EVENTO-DO-A", "COMENTARIO-DO-A", "NOTA-DO-A", "5511987650001"];
const leaks = (value: unknown) => SECRETS_A.filter((s) => JSON.stringify(value ?? null).includes(s));

type Person = { userId: Id<"users">; memberId: Id<"teamMembers"> };

async function seed(opts: { moduleOn?: boolean } = {}) {
  const moduleOn = opts.moduleOn ?? true;
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org Corretores",
      slug: `org-${Math.random().toString(36).slice(2)}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { memberScope: moduleOn, scheduling: true } },
      createdAt: now,
      updatedAt: now,
    });
    const mk = async (name: string, role: "admin" | "agent", type: "human" | "ai" = "human"): Promise<Person> => {
      const userId = await ctx.db.insert("users", { email: `${name.toLowerCase()}@example.test` });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId, name, role, type, status: "active", createdAt: now, updatedAt: now,
      });
      return { userId, memberId };
    };
    const admin = await mk("Admin", "admin");
    const A = await mk("CorretorA", "agent");
    const B = await mk("CorretorB", "agent");
    const ai = await mk("Robo", "agent", "ai");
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
    const stage = async (name: string, order: number) =>
      await ctx.db.insert("stages", {
        organizationId, boardId, name, color: "#6366f1", order, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now,
      });
    const stageId = await stage("Novo", 0);
    const stage2Id = await stage("Contato", 1);
    const contact = async (firstName: string, phone: string) =>
      await ctx.db.insert("contacts", {
        organizationId, firstName, phone, email: `${firstName.toLowerCase()}@example.test`, tags: [],
        searchText: buildSearchText({ firstName, phone }) || undefined, createdAt: now, updatedAt: now,
      });
    const lead = async (title: string, contactId: Id<"contacts">, channelConfigId: Id<"channelConfigs">, assignedTo: Id<"teamMembers">) =>
      await ctx.db.insert("leads", {
        organizationId, title, contactId, channelConfigId, assignedTo, boardId, stageId, value: 0, currency: "BRL",
        priority: "medium", temperature: "warm", tags: [], customFields: {}, conversationStatus: "active",
        lastActivityAt: now, createdAt: now, updatedAt: now,
      });
    const contactA = await contact("SEGREDO-DO-A", "5511987650001");
    const contactB = await contact("Cliente-do-B", "5511987650002");
    const leadA = await lead("LEAD-DO-A", contactA, chA, A.memberId);
    const leadB = await lead("LEAD-DO-B", contactB, chB, B.memberId);
    const conversationA = await ctx.db.insert("conversations", {
      organizationId, leadId: leadA, channel: "whatsapp", channelConfigId: chA, status: "active",
      lastMessageAt: now, messageCount: 0, createdAt: now, updatedAt: now,
    });
    const task = async (title: string, owner: Id<"teamMembers">, extra: Record<string, unknown>) =>
      await ctx.db.insert("tasks", {
        organizationId, title, type: "task", status: "pending", priority: "medium", createdBy: owner,
        assignedTo: owner, assigneeIds: [owner], dueDate: now - DAY, searchText: title, createdAt: now, updatedAt: now, ...extra,
      } as any);
    const taskA = await task("TAREFA-DO-A", A.memberId, { leadId: leadA, contactId: contactA });
    const taskB = await task("TAREFA-DO-B", B.memberId, { leadId: leadB, contactId: contactB });
    // Delegada pelo admin a B, mas do lead de A: B vê a tarefa, nunca o lead/contato.
    const taskDelegated = await task("TAREFA-DELEGADA", B.memberId, { leadId: leadA, contactId: contactA, createdBy: admin.memberId });
    const commentA = await ctx.db.insert("taskComments", {
      organizationId, taskId: taskA, authorId: A.memberId, authorType: "human", content: "COMENTARIO-DO-A", createdAt: now, updatedAt: now,
    } as any);
    await ctx.db.insert("activities", {
      organizationId, leadId: leadA, type: "note", actorId: A.memberId, actorType: "human", content: "NOTA-DO-A", createdAt: now,
    });
    const event = async (title: string, owner: Id<"teamMembers">, leadId: Id<"leads">) =>
      await ctx.db.insert("calendarEvents", {
        organizationId, title, eventType: "meeting", startTime: now + DAY, endTime: now + DAY + 3_600_000, allDay: false,
        status: "scheduled", leadId, createdBy: owner, assignedTo: owner, createdAt: now, updatedAt: now,
      });
    const eventA = await event("EVENTO-DO-A", A.memberId, leadA);
    const eventB = await event("Evento-do-B", B.memberId, leadB);
    const serviceId = await ctx.db.insert("schedServices", {
      organizationId, name: "Visita", durationMin: 60, bufferBeforeMin: 0, bufferAfterMin: 0,
      requirements: [{ role: "Sala", kind: "room" }], sortOrder: 0, active: true, createdAt: now, updatedAt: now,
    } as any);
    const roomId = await ctx.db.insert("schedResources", {
      organizationId, kind: "room", name: "Sala 1", capacity: 2, weekly: [{ weekday: 2, startMin: 480, endMin: 1080 }],
      sortOrder: 0, active: true, createdAt: now, updatedAt: now,
    });
    const start = now + DAY;
    const apptA = await ctx.db.insert("schedAppointments", {
      organizationId, serviceId, serviceName: "Visita", kind: "normal", startTime: start, endTime: start + 3_600_000,
      blockStart: start, blockEnd: start + 3_600_000, localDate: "2030-01-01", status: "scheduled", origin: "human_message",
      conversationId: conversationA, leadId: leadA, contactId: contactA, contactName: "SEGREDO-DO-A",
      resources: [{ resourceId: roomId, role: "Sala", name: "Sala 1", allocated: true }],
      statusChangedAt: now, createdAt: now, updatedAt: now,
    } as any);
    // Contato atendido pelos dois (um lead de cada): B o vê, mas não pode mudar o tipo dele.
    const contactShared = await contact("Compartilhado", "5511987650009");
    await lead("LEAD-COMPARTILHADO-A", contactShared, chA, A.memberId);
    await lead("LEAD-COMPARTILHADO-B", contactShared, chB, B.memberId);
    return {
      organizationId, admin, A, B, ai, boardId, stageId, stage2Id, contactA, contactB, contactShared, leadA, leadB,
      taskA, taskB, taskDelegated, commentA, eventA, eventB, apptA, now,
    };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;

const row = <T,>(fn: (ctx: any) => Promise<T>) => t.run(fn);
const lead = (id: Id<"leads">) => row(async (ctx) => await ctx.db.get(id));
const contactDoc = (id: Id<"contacts">) => row(async (ctx) => await ctx.db.get(id));
const taskDoc = (id: Id<"tasks">) => row(async (ctx) => await ctx.db.get(id));

describe("leads", () => {
  test("internalGetLeads: B só a carteira dele; admin, IA e sistema veem tudo; módulo off igual ao admin", async () => {
    const s = await seed();
    const titles = async (actorMemberId?: Id<"teamMembers">, organizationId = s.organizationId) =>
      ((await t.query(internal.leads.internalGetLeads, { organizationId, actorMemberId })).leads as any[]).map((l) => l.title).sort();
    const forB = await titles(s.B.memberId);
    expect(forB).toContain("LEAD-DO-B");
    expect(forB).not.toContain("LEAD-DO-A");
    expect(leaks(await t.query(internal.leads.internalGetLeads, { organizationId: s.organizationId, actorMemberId: s.B.memberId }))).toEqual([]);
    for (const who of [s.admin.memberId, s.ai.memberId, s.A.memberId, undefined]) {
      expect(await titles(who)).toContain(who === s.A.memberId ? "LEAD-DO-A" : "LEAD-DO-B");
    }
    expect(await titles(s.admin.memberId)).toContain("LEAD-DO-A");
    expect(await titles(s.ai.memberId)).toContain("LEAD-DO-A");
    expect(await titles(undefined)).toContain("LEAD-DO-A");
    const off = await seed({ moduleOn: false });
    expect(await titles(off.B.memberId, off.organizationId)).toEqual(await titles(off.admin.memberId, off.organizationId));
  });

  test("internalGetLeads: filtro de etapa e paginação por cursor dentro da carteira", async () => {
    const s = await seed();
    const page = await t.query(internal.leads.internalGetLeads, {
      organizationId: s.organizationId, actorMemberId: s.B.memberId, stageId: s.stage2Id,
    });
    expect(page.leads).toEqual([]);
    const first = await t.query(internal.leads.internalGetLeads, { organizationId: s.organizationId, actorMemberId: s.B.memberId, limit: 1 });
    expect(first.leads).toHaveLength(1);
    expect(first.leads[0].title).not.toBe("LEAD-DO-A");
  });

  test("internalGetLead: lead escondido = null (como inexistente)", async () => {
    const s = await seed();
    const get = (leadId: Id<"leads">, actorMemberId?: Id<"teamMembers">) =>
      t.query(internal.leads.internalGetLead, { leadId, organizationId: s.organizationId, actorMemberId });
    expect(await get(s.leadA, s.B.memberId)).toBeNull();
    expect((await get(s.leadA, s.A.memberId))?.title).toBe("LEAD-DO-A");
    expect((await get(s.leadA, s.admin.memberId))?.title).toBe("LEAD-DO-A");
    expect((await get(s.leadA))?.title).toBe("LEAD-DO-A");
    expect((await get(s.leadB, s.B.memberId))?.title).toBe("LEAD-DO-B");
    const off = await seed({ moduleOn: false });
    expect((await t.query(internal.leads.internalGetLead, { leadId: off.leadA, organizationId: off.organizationId, actorMemberId: off.B.memberId }))?.title).toBe("LEAD-DO-A");
  });

  test("internalCreateLead: B não cria sobre contato do A nem para o colega; cria o dele no número dele", async () => {
    const s = await seed();
    const base = { organizationId: s.organizationId, title: "Novo", boardId: s.boardId, teamMemberId: s.B.memberId };
    const count = () => row(async (ctx) => (await ctx.db.query("leads").withIndex("by_organization", (q: any) => q.eq("organizationId", s.organizationId)).take(100)).length);
    const before = await count();
    await expect(t.mutation(internal.leads.internalCreateLead, { ...base, contactId: s.contactA })).rejects.toThrow("Contato não encontrado");
    await expect(t.mutation(internal.leads.internalCreateLead, { ...base, contactId: s.contactB, assignedTo: s.A.memberId })).rejects.toThrow("Na carteira por responsável");
    expect(await count()).toBe(before);
    const id = await t.mutation(internal.leads.internalCreateLead, { ...base, contactId: s.contactB });
    const created = await lead(id);
    expect(created?.channelConfigId).toBeDefined();
    // Admin e IA: sem regra nova (contato de qualquer carteira, responsável livre).
    await t.mutation(internal.leads.internalCreateLead, { ...base, contactId: s.contactA, assignedTo: s.A.memberId, teamMemberId: s.admin.memberId });
    await t.mutation(internal.leads.internalCreateLead, { ...base, contactId: s.contactA, teamMemberId: s.ai.memberId });
    // Módulo desligado: B como antes.
    const off = await seed({ moduleOn: false });
    await t.mutation(internal.leads.internalCreateLead, {
      organizationId: off.organizationId, title: "Novo", boardId: off.boardId, contactId: off.contactA, teamMemberId: off.B.memberId, assignedTo: off.A.memberId,
    });
  });

  test("internalUpdateLead / Delete / Move / Assign: B recusado como lead inexistente e nada é gravado", async () => {
    const s = await seed();
    await expect(t.mutation(internal.leads.internalUpdateLead, { leadId: s.leadA, title: "HACK", teamMemberId: s.B.memberId })).rejects.toThrow("Lead not found");
    await expect(t.mutation(internal.leads.internalDeleteLead, { leadId: s.leadA, teamMemberId: s.B.memberId })).rejects.toThrow("Lead not found");
    await expect(
      t.mutation(internal.leads.internalMoveLeadToStage, { leadId: s.leadA, stageId: s.stage2Id, teamMemberId: s.B.memberId }),
    ).rejects.toThrow("Lead not found");
    await expect(
      t.mutation(internal.leads.internalAssignLead, { leadId: s.leadA, assignedTo: s.B.memberId, teamMemberId: s.B.memberId }),
    ).rejects.toThrow("Lead not found");
    const after = await lead(s.leadA);
    expect(after?.title).toBe("LEAD-DO-A");
    expect(after?.stageId).toBe(s.stageId);
    expect(after?.assignedTo).toBe(s.A.memberId);
    // Mesmo erro de um id que não existe.
    await row(async (ctx) => await ctx.db.delete(s.leadB));
    await expect(t.mutation(internal.leads.internalUpdateLead, { leadId: s.leadB, title: "x", teamMemberId: s.B.memberId })).rejects.toThrow("Lead not found");
  });

  test("dono, admin e IA agem; B no próprio lead só atribui a si mesmo", async () => {
    const s = await seed();
    await t.mutation(internal.leads.internalUpdateLead, { leadId: s.leadA, title: "LEAD-DO-A v2", teamMemberId: s.A.memberId });
    await t.mutation(internal.leads.internalMoveLeadToStage, { leadId: s.leadA, stageId: s.stage2Id, teamMemberId: s.A.memberId });
    expect((await lead(s.leadA))?.stageId).toBe(s.stage2Id);
    await t.mutation(internal.leads.internalAssignLead, { leadId: s.leadA, assignedTo: s.B.memberId, teamMemberId: s.admin.memberId });
    expect((await lead(s.leadA))?.assignedTo).toBe(s.B.memberId);
    await expect(
      t.mutation(internal.leads.internalAssignLead, { leadId: s.leadB, assignedTo: s.A.memberId, teamMemberId: s.B.memberId }),
    ).rejects.toThrow("Na carteira por responsável");
    expect((await lead(s.leadB))?.assignedTo).toBe(s.B.memberId);
    await t.mutation(internal.leads.internalUpdateLead, { leadId: s.leadB, title: "ok-ai", teamMemberId: s.ai.memberId });
    await t.mutation(internal.leads.internalDeleteLead, { leadId: s.leadB, teamMemberId: s.admin.memberId });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await lead(s.leadB)).toBeNull();
  });

  test("módulo desligado: B edita o lead do A", async () => {
    const s = await seed({ moduleOn: false });
    await t.mutation(internal.leads.internalUpdateLead, { leadId: s.leadA, title: "novo", teamMemberId: s.B.memberId });
    expect((await lead(s.leadA))?.title).toBe("novo");
  });
});

describe("contatos", () => {
  test("internalGetContacts: B não vê o contato do A; admin e sistema veem", async () => {
    const s = await seed();
    const rows = (actorMemberId?: Id<"teamMembers">) => t.query(internal.contacts.internalGetContacts, { organizationId: s.organizationId, actorMemberId });
    const forB = await rows(s.B.memberId);
    expect(leaks(forB)).toEqual([]);
    expect((forB.contacts as any[]).map((c) => c.firstName)).toContain("Cliente-do-B");
    expect(leaks(await rows(s.admin.memberId))).toContain("SEGREDO-DO-A");
    expect(leaks(await rows())).toContain("SEGREDO-DO-A");
    expect(leaks(await rows(s.ai.memberId))).toContain("SEGREDO-DO-A");
    const off = await seed({ moduleOn: false });
    expect(leaks(await t.query(internal.contacts.internalGetContacts, { organizationId: off.organizationId, actorMemberId: off.B.memberId }))).toContain("SEGREDO-DO-A");
  });

  test("internalGetContact / EnrichmentGaps / SearchContacts: escondido = null/ausente", async () => {
    const s = await seed();
    const one = (contactId: Id<"contacts">, actorMemberId?: Id<"teamMembers">) =>
      t.query(internal.contacts.internalGetContact, { contactId, organizationId: s.organizationId, actorMemberId });
    expect(await one(s.contactA, s.B.memberId)).toBeNull();
    expect((await one(s.contactA, s.A.memberId))?.firstName).toBe("SEGREDO-DO-A");
    expect((await one(s.contactA, s.admin.memberId))?.firstName).toBe("SEGREDO-DO-A");
    expect((await one(s.contactA))?.firstName).toBe("SEGREDO-DO-A");
    const gaps = (contactId: Id<"contacts">, actorMemberId?: Id<"teamMembers">) =>
      t.query(internal.contacts.internalGetContactEnrichmentGaps, { contactId, organizationId: s.organizationId, actorMemberId });
    expect(await gaps(s.contactA, s.B.memberId)).toBeNull();
    expect((await gaps(s.contactA, s.A.memberId))?.firstName).toBe("SEGREDO-DO-A");
    const search = (actorMemberId?: Id<"teamMembers">) =>
      t.query(internal.contacts.internalSearchContacts, { organizationId: s.organizationId, searchText: "SEGREDO", actorMemberId });
    expect(leaks(await search(s.B.memberId))).toEqual([]);
    expect(leaks(await search(s.A.memberId))).toContain("SEGREDO-DO-A");
    expect(leaks(await search())).toContain("SEGREDO-DO-A");
  });

  test("internalFindOrCreateContact: contato do A não é devolvido nem alterado para B (cria um novo dele)", async () => {
    const s = await seed();
    const find = (actorMemberId?: Id<"teamMembers">) =>
      t.mutation(internal.contacts.internalFindOrCreateContact, {
        organizationId: s.organizationId, email: "segredo-do-a@example.test", phone: "5511987650001", normalizePhone: true, actorMemberId,
      });
    const forB = await find(s.B.memberId);
    expect(forB).not.toBe(s.contactA);
    expect((await contactDoc(forB))?.createdByMemberId).toBe(s.B.memberId);
    expect(await find(s.A.memberId)).toBe(s.contactA);
    expect(await find(s.admin.memberId)).toBe(s.contactA);
    expect(await find()).toBe(s.contactA);
  });

  test("internalCreateContact carimba o criador do restrito; admin não", async () => {
    const s = await seed();
    const create = (teamMemberId: Id<"teamMembers">) =>
      t.mutation(internal.contacts.internalCreateContact, { organizationId: s.organizationId, firstName: "Novo", teamMemberId });
    expect((await contactDoc(await create(s.B.memberId)))?.createdByMemberId).toBe(s.B.memberId);
    expect((await contactDoc(await create(s.admin.memberId)))?.createdByMemberId).toBeUndefined();
    expect((await contactDoc(await create(s.ai.memberId)))?.createdByMemberId).toBeUndefined();
  });

  test("internalUpdateContact / enrichContact: B recusado como contato inexistente e nada é gravado", async () => {
    const s = await seed();
    await expect(
      t.mutation(internal.contacts.internalUpdateContact, { contactId: s.contactA, firstName: "HACK", teamMemberId: s.B.memberId }),
    ).rejects.toThrow("Contact not found");
    await expect(
      t.mutation(internal.contacts.enrichContact, { contactId: s.contactA, fields: { city: "HACK" }, source: "api", teamMemberId: s.B.memberId }),
    ).rejects.toThrow("Contact not found");
    const after = await contactDoc(s.contactA);
    expect(after?.firstName).toBe("SEGREDO-DO-A");
    expect(after?.city).toBeUndefined();
    await t.mutation(internal.contacts.internalUpdateContact, { contactId: s.contactA, company: "Acme", teamMemberId: s.A.memberId });
    await t.mutation(internal.contacts.enrichContact, { contactId: s.contactA, fields: { city: "Rio" }, source: "api", teamMemberId: s.admin.memberId });
    expect((await contactDoc(s.contactA))?.company).toBe("Acme");
    expect((await contactDoc(s.contactA))?.city).toBe("Rio");
  });

  test("internalUpdateContact: tipo do contato atendido também pelo colega é recusado ao restrito", async () => {
    const s = await seed();
    await expect(
      t.mutation(internal.contacts.internalUpdateContact, { contactId: s.contactShared, relation: "personal", teamMemberId: s.B.memberId }),
    ).rejects.toThrow("também é atendido por outro responsável");
    expect((await contactDoc(s.contactShared))?.relation).toBeUndefined();
    await t.mutation(internal.contacts.internalUpdateContact, { contactId: s.contactShared, relation: "personal", teamMemberId: s.admin.memberId });
    expect((await contactDoc(s.contactShared))?.relation).toBe("personal");
    // Contato só dele: o restrito muda o tipo.
    await t.mutation(internal.contacts.internalUpdateContact, { contactId: s.contactB, relation: "supplier", teamMemberId: s.B.memberId });
    expect((await contactDoc(s.contactB))?.relation).toBe("supplier");
    // Módulo desligado: sem a regra.
    const off = await seed({ moduleOn: false });
    await t.mutation(internal.contacts.internalUpdateContact, { contactId: off.contactShared, relation: "personal", teamMemberId: off.B.memberId });
    expect((await contactDoc(off.contactShared))?.relation).toBe("personal");
  });
});

describe("tarefas", () => {
  const list = (s: Seed, actorMemberId?: Id<"teamMembers">, extra: Record<string, unknown> = {}) =>
    t.query(internal.tasks.internalGetTasks, { organizationId: s.organizationId, actorMemberId, ...extra });

  test("internalGetTasks: B só as próprias (lead/contato alheio zerado); lead do A pedido = vazio", async () => {
    const s = await seed();
    const forB = await list(s, s.B.memberId);
    const titles = (forB.tasks as any[]).map((x) => x.title).sort();
    expect(titles).toEqual(["TAREFA-DELEGADA", "TAREFA-DO-B"]);
    expect(leaks(forB)).not.toContain("TAREFA-DO-A");
    expect(leaks(forB)).not.toContain("LEAD-DO-A");
    expect(leaks(forB)).not.toContain("SEGREDO-DO-A");
    expect((await list(s, s.B.memberId, { leadId: s.leadA })).tasks).toEqual([]);
    expect((await list(s, s.B.memberId, { contactId: s.contactA })).tasks).toEqual([]);
    expect(((await list(s, s.B.memberId, { leadId: s.leadB })).tasks as any[]).map((x) => x.title)).toEqual(["TAREFA-DO-B"]);
    for (const who of [s.admin.memberId, s.ai.memberId, undefined]) {
      expect(leaks(await list(s, who))).toContain("TAREFA-DO-A");
    }
    expect(((await list(s, s.A.memberId, { leadId: s.leadA })).tasks as any[]).length).toBe(2);
    const off = await seed({ moduleOn: false });
    expect(leaks(await list(off, off.B.memberId))).toContain("TAREFA-DO-A");
  });

  test("internalGetMyTasks e internalGetOverdueTasks: lead/contato do A saem null na tarefa delegada", async () => {
    const s = await seed();
    const mine = await t.query(internal.tasks.internalGetMyTasks, { organizationId: s.organizationId, teamMemberId: s.B.memberId });
    expect(mine.map((x: any) => x.title).sort()).toEqual(["TAREFA-DELEGADA", "TAREFA-DO-B"]);
    const delegated: any = mine.find((x: any) => x.title === "TAREFA-DELEGADA");
    expect(delegated.lead).toBeNull();
    expect(delegated.contact).toBeNull();
    expect((mine.find((x: any) => x.title === "TAREFA-DO-B") as any).lead.title).toBe("LEAD-DO-B");
    expect(leaks(mine)).toEqual([]);
    const overdue = await t.query(internal.tasks.internalGetOverdueTasks, { organizationId: s.organizationId, now: Date.now(), actorMemberId: s.B.memberId });
    expect((overdue.tasks as any[]).map((x) => x.title).sort()).toEqual(["TAREFA-DELEGADA", "TAREFA-DO-B"]);
    expect(leaks(overdue)).toEqual([]);
    const all = await t.query(internal.tasks.internalGetOverdueTasks, { organizationId: s.organizationId, now: Date.now(), actorMemberId: s.admin.memberId });
    expect(leaks(all)).toContain("TAREFA-DO-A");
    const sys = await t.query(internal.tasks.internalGetOverdueTasks, { organizationId: s.organizationId, now: Date.now() });
    expect(leaks(sys)).toContain("TAREFA-DO-A");
  });

  test("internalSearchTasks: B não acha a tarefa do A", async () => {
    const s = await seed();
    const search = (actorMemberId?: Id<"teamMembers">) =>
      t.query(internal.tasks.internalSearchTasks, { organizationId: s.organizationId, searchText: "TAREFA", actorMemberId });
    const forB = await search(s.B.memberId);
    expect((forB as any[]).map((x) => x.title).sort()).toEqual(["TAREFA-DELEGADA", "TAREFA-DO-B"]);
    expect(leaks(forB)).toEqual([]);
    expect(leaks(await search(s.admin.memberId))).toContain("TAREFA-DO-A");
    expect(leaks(await search())).toContain("TAREFA-DO-A");
  });

  test("internalGetTask: tarefa do A = null; delegada abre sem lead/contato nem follow-up da IA", async () => {
    const s = await seed();
    const get = (taskId: Id<"tasks">, actorMemberId?: Id<"teamMembers">) =>
      t.query(internal.tasks.internalGetTask, { taskId, organizationId: s.organizationId, actorMemberId });
    expect(await get(s.taskA, s.B.memberId)).toBeNull();
    expect((await get(s.taskA, s.A.memberId))?.title).toBe("TAREFA-DO-A");
    expect((await get(s.taskA, s.admin.memberId))?.lead?.title).toBe("LEAD-DO-A");
    expect((await get(s.taskA))?.title).toBe("TAREFA-DO-A");
    const delegated: any = await get(s.taskDelegated, s.B.memberId);
    expect(delegated?.title).toBe("TAREFA-DELEGADA");
    expect(delegated?.lead).toBeNull();
    expect(delegated?.contact).toBeNull();
    expect(leaks(delegated)).toEqual([]);
  });

  test("escritas: B recusado como 'Task not found' e nada é gravado", async () => {
    const s = await seed();
    const who = { teamMemberId: s.B.memberId };
    await expect(t.mutation(internal.tasks.internalUpdateTask, { taskId: s.taskA, title: "HACK", ...who })).rejects.toThrow("Task not found");
    await expect(t.mutation(internal.tasks.internalCompleteTask, { taskId: s.taskA, ...who })).rejects.toThrow("Task not found");
    await expect(t.mutation(internal.tasks.internalAssignTask, { taskId: s.taskA, assignedTo: s.B.memberId, ...who })).rejects.toThrow("Task not found");
    await expect(t.mutation(internal.tasks.internalSnoozeTask, { taskId: s.taskA, snoozedUntil: Date.now() + DAY, ...who })).rejects.toThrow("Task not found");
    await expect(t.mutation(internal.tasks.internalDeleteTask, { taskId: s.taskA, ...who })).rejects.toThrow("Task not found");
    await t.mutation(internal.tasks.internalBulkUpdate, { taskIds: [s.taskA], action: "delete", ...who });
    const after = await taskDoc(s.taskA);
    expect(after?.title).toBe("TAREFA-DO-A");
    expect(after?.status).toBe("pending");
    expect(after?.assignedTo).toBe(s.A.memberId);
    // Mesmo erro de um id que não existe.
    await row(async (ctx) => await ctx.db.delete(s.taskB));
    await expect(t.mutation(internal.tasks.internalUpdateTask, { taskId: s.taskB, title: "x", ...who })).rejects.toThrow("Task not found");
  });

  test("escritas: dono, admin e IA agem; bulk do B só atinge as tarefas dele", async () => {
    const s = await seed();
    await t.mutation(internal.tasks.internalUpdateTask, { taskId: s.taskA, title: "TAREFA-DO-A v2", teamMemberId: s.A.memberId });
    await t.mutation(internal.tasks.internalAssignTask, { taskId: s.taskA, assignedTo: s.A.memberId, teamMemberId: s.admin.memberId });
    await t.mutation(internal.tasks.internalUpdateTask, { taskId: s.taskA, priority: "high", teamMemberId: s.ai.memberId });
    await t.mutation(internal.tasks.internalBulkUpdate, { taskIds: [s.taskA, s.taskB], action: "cancel", teamMemberId: s.B.memberId });
    expect((await taskDoc(s.taskA))?.status).toBe("pending");
    expect((await taskDoc(s.taskB))?.status).toBe("cancelled");
    await t.mutation(internal.tasks.internalCompleteTask, { taskId: s.taskA, teamMemberId: s.admin.memberId });
    expect((await taskDoc(s.taskA))?.status).toBe("completed");
  });

  test("internalCreateTask: B não liga tarefa a lead/contato do A; liga ao dele", async () => {
    const s = await seed();
    const base = { organizationId: s.organizationId, title: "Nova", type: "task" as const, priority: "low" as const, teamMemberId: s.B.memberId };
    await expect(t.mutation(internal.tasks.internalCreateTask, { ...base, leadId: s.leadA })).rejects.toThrow("Lead não encontrado");
    await expect(t.mutation(internal.tasks.internalCreateTask, { ...base, contactId: s.contactA })).rejects.toThrow("Contato não encontrado");
    expect(await t.mutation(internal.tasks.internalCreateTask, { ...base, leadId: s.leadB })).toBeDefined();
    expect(await t.mutation(internal.tasks.internalCreateTask, { ...base, leadId: s.leadA, teamMemberId: s.admin.memberId })).toBeDefined();
    const off = await seed({ moduleOn: false });
    expect(await t.mutation(internal.tasks.internalCreateTask, { ...base, organizationId: off.organizationId, leadId: off.leadA, teamMemberId: off.B.memberId })).toBeDefined();
  });
});

describe("comentários e atividades", () => {
  test("taskComments: B não lê nem comenta a tarefa do A", async () => {
    const s = await seed();
    const get = (actorMemberId?: Id<"teamMembers">) =>
      t.query(internal.taskComments.internalGetComments, { taskId: s.taskA, organizationId: s.organizationId, actorMemberId });
    expect(await get(s.B.memberId)).toEqual({ comments: [], nextCursor: null, hasMore: false });
    expect(leaks(await get(s.A.memberId))).toContain("COMENTARIO-DO-A");
    expect(leaks(await get(s.admin.memberId))).toContain("COMENTARIO-DO-A");
    expect(leaks(await get())).toContain("COMENTARIO-DO-A");
    await expect(
      t.mutation(internal.taskComments.internalAddComment, { taskId: s.taskA, content: "intruso", teamMemberId: s.B.memberId }),
    ).rejects.toThrow("Task not found");
    const count = () => row(async (ctx) => (await ctx.db.query("taskComments").withIndex("by_task", (q: any) => q.eq("taskId", s.taskA)).take(10)).length);
    expect(await count()).toBe(1);
    await t.mutation(internal.taskComments.internalAddComment, { taskId: s.taskA, content: "do dono", teamMemberId: s.A.memberId });
    expect(await count()).toBe(2);
  });

  test("activities: B não lê nem grava na linha do tempo do lead do A", async () => {
    const s = await seed();
    const get = (actorMemberId?: Id<"teamMembers">, organizationId: Id<"organizations"> | undefined = s.organizationId) =>
      t.query(internal.activities.internalGetActivities, { leadId: s.leadA, organizationId, actorMemberId });
    expect(await get(s.B.memberId)).toEqual({ activities: [], nextCursor: null, hasMore: false });
    expect(leaks(await get(s.A.memberId))).toContain("NOTA-DO-A");
    expect(leaks(await get(s.admin.memberId))).toContain("NOTA-DO-A");
    expect(leaks(await get(undefined, undefined))).toContain("NOTA-DO-A");
    await expect(
      t.mutation(internal.activities.internalCreateActivity, { leadId: s.leadA, type: "note", content: "intruso", teamMemberId: s.B.memberId }),
    ).rejects.toThrow("Lead not found");
    const count = () => row(async (ctx) => (await ctx.db.query("activities").withIndex("by_lead_and_created", (q: any) => q.eq("leadId", s.leadA)).take(10)).length);
    expect(await count()).toBe(1);
    await t.mutation(internal.activities.internalCreateActivity, { leadId: s.leadA, type: "note", content: "ok", teamMemberId: s.A.memberId });
    await t.mutation(internal.activities.internalCreateActivity, { leadId: s.leadA, type: "note", content: "ok", teamMemberId: s.ai.memberId });
    expect(await count()).toBe(3);
    const off = await seed({ moduleOn: false });
    await t.mutation(internal.activities.internalCreateActivity, { leadId: off.leadA, type: "note", content: "ok", teamMemberId: off.B.memberId });
  });
});

describe("agenda: eventos e agendamentos", () => {
  const events = (s: Seed, teamMemberId: Id<"teamMembers">, organizationId = s.organizationId) =>
    t.query(internal.calendar.internalGetEvents, {
      organizationId, teamMemberId, startDate: Date.now() - DAY, endDate: Date.now() + 5 * DAY,
    });

  test("internalGetEvents: B não vê o evento do lead do A", async () => {
    const s = await seed();
    const forB = await events(s, s.B.memberId);
    expect(leaks(forB)).toEqual([]);
    expect(JSON.stringify(forB)).toContain("Evento-do-B");
    expect(leaks(await events(s, s.admin.memberId))).toContain("EVENTO-DO-A");
    expect(leaks(await events(s, s.A.memberId))).toContain("EVENTO-DO-A");
    expect(leaks(await events(s, s.ai.memberId))).toContain("EVENTO-DO-A");
    const off = await seed({ moduleOn: false });
    expect(leaks(await events(off, off.B.memberId, off.organizationId))).toContain("EVENTO-DO-A");
  });

  test("internalCreateEvent / UpdateEvent / Delete / Cancel: B recusado e nada é gravado", async () => {
    const s = await seed();
    const base = { organizationId: s.organizationId, teamMemberId: s.B.memberId };
    await expect(
      t.mutation(internal.calendar.internalCreateEvent, {
        ...base, title: "x", eventType: "meeting", startTime: Date.now() + DAY, endTime: Date.now() + DAY + 3600_000, leadId: s.leadA,
      }),
    ).rejects.toThrow("Lead não encontrado");
    await expect(
      t.mutation(internal.calendar.internalUpdateEvent, { ...base, eventId: s.eventA, title: "HACK" }),
    ).rejects.toThrow("Evento não encontrado");
    await expect(t.mutation(internal.calendar.internalUpdateEvent, { ...base, eventId: s.eventB, leadId: s.leadA })).rejects.toThrow("Lead não encontrado");
    await expect(t.mutation(internal.calendar.internalDeleteEvent, { ...base, eventId: s.eventA })).rejects.toThrow("Evento não encontrado");
    await expect(t.mutation(internal.calendar.internalCancelEvent, { ...base, eventId: s.eventA })).rejects.toThrow("Evento não encontrado");
    const after = await row(async (ctx) => await ctx.db.get(s.eventA));
    expect(after?.title).toBe("EVENTO-DO-A");
    expect(after?.status).toBe("scheduled");
    expect((await row(async (ctx) => await ctx.db.get(s.eventB)))?.leadId).toBe(s.leadB);
    // Dono, admin e IA agem.
    await t.mutation(internal.calendar.internalUpdateEvent, { organizationId: s.organizationId, teamMemberId: s.A.memberId, eventId: s.eventA, title: "EVENTO-DO-A v2" });
    await t.mutation(internal.calendar.internalUpdateEvent, { organizationId: s.organizationId, teamMemberId: s.admin.memberId, eventId: s.eventA, notes: "n" });
    expect((await row(async (ctx) => await ctx.db.get(s.eventA)))?.title).toBe("EVENTO-DO-A v2");
    // Módulo desligado: B como antes.
    const off = await seed({ moduleOn: false });
    await t.mutation(internal.calendar.internalUpdateEvent, { organizationId: off.organizationId, teamMemberId: off.B.memberId, eventId: off.eventA, title: "novo" });
    expect((await row(async (ctx) => await ctx.db.get(off.eventA)))?.title).toBe("novo");
  });

  test("marcar de novo pela REST: `fromAppointmentId` de agendamento fora da carteira = não encontrado (404 na rota); o dono passa", async () => {
    const s = await seed();
    const serviceId = (await row(async (ctx) => await ctx.db.get(s.apptA)))!.serviceId;
    const preview = (memberId: Id<"teamMembers">) =>
      t.mutation(internal.schedulingMutations.internalBookAppointment, {
        organizationId: s.organizationId, serviceId,
        startTime: Math.floor((s.now + 2 * DAY) / 3_600_000) * 3_600_000, actor: { type: "human", memberId, via: "rest" }, origin: "api", mode: "preview", fromAppointmentId: s.apptA,
      });
    await expect(preview(s.B.memberId)).rejects.toThrow(/Agendamento não encontrado$/);
    await expect(preview(s.A.memberId)).resolves.toBeDefined();
  });

  test("schedulingRest.internalGetAppointment: agendamento da carteira do A = null para B (view_all inclusive)", async () => {
    const s = await seed();
    const get = (teamMemberId: Id<"teamMembers">, organizationId = s.organizationId, appointmentId = s.apptA) =>
      t.query(internal.schedulingRest.internalGetAppointment, { organizationId, teamMemberId, appointmentId });
    expect(await get(s.B.memberId)).toBeNull();
    expect(JSON.stringify(await get(s.A.memberId))).toContain("SEGREDO-DO-A");
    expect(JSON.stringify(await get(s.admin.memberId))).toContain("SEGREDO-DO-A");
    expect(JSON.stringify(await get(s.ai.memberId))).toContain("SEGREDO-DO-A");
    // B com `agenda: manage` vindo da chave continua sem ver (o restrito nunca pega o ramo view_all).
    const withKey = await t.query(internal.schedulingRest.internalGetAppointment, {
      organizationId: s.organizationId, teamMemberId: s.B.memberId, appointmentId: s.apptA,
      permissions: { leads: "edit_own", contacts: "edit", inbox: "reply", tasks: "edit_own", reports: "view", team: "none", settings: "none", auditLogs: "none", apiKeys: "none", campaigns: "view", agenda: "manage" } as any,
    });
    expect(withKey).toBeNull();
    const off = await seed({ moduleOn: false });
    expect(JSON.stringify(await get(off.B.memberId, off.organizationId, off.apptA))).toContain("SEGREDO-DO-A");
  });
});
