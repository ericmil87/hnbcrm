/// <reference types="vite/client" />
/**
 * Carteira por responsável (módulo `memberScope`): tarefas, comentários, projetos, agenda interna
 * (`calendarEvents`) e Agenda v2 (`schedAppointments`). Corretores A e B na mesma org, cada um com o
 * seu número; o B nunca pode ler nada do A (nem por lista, nem por id, nem por contador, nem por
 * delegação). Admin, gerente e módulo desligado = sem mudança.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api } from "./_generated/api";
import { Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

let t: TestConvex<typeof schema>;

const NOW = Date.UTC(2026, 11, 7, 12, 0, 0);
const DAY = 24 * 60 * 60 * 1000;
/** 08/12/2026 10:00 em São Paulo. */
const APPT_START = Date.UTC(2026, 11, 8, 13, 0, 0);
const APPT_DATE = "2026-12-08";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  t = convexTest(schema, modules);
});
afterEach(() => {
  vi.useRealTimers();
});

type Person = { userId: Id<"users">; memberId: Id<"teamMembers"> };

async function seed(opts: { scope?: boolean } = {}) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Imobiliaria",
      slug: `imob-${Math.random().toString(36).slice(2)}`,
      settings: {
        timezone: "America/Sao_Paulo",
        currency: "BRL",
        modules: { memberScope: opts.scope !== false, scheduling: true },
      },
      createdAt: now,
      updatedAt: now,
    });
    const mk = async (name: string, role: "admin" | "manager" | "agent", type: "human" | "ai" = "human"): Promise<Person> => {
      const userId = await ctx.db.insert("users", { email: `${name.toLowerCase()}@example.test` });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId, name, role, type, status: "active", createdAt: now, updatedAt: now,
      });
      return { userId, memberId };
    };
    const admin = await mk("Admin", "admin");
    const manager = await mk("Gerente", "manager");
    const a = await mk("CorretorA", "agent");
    const b = await mk("CorretorB", "agent");
    const ai = await mk("IA", "agent", "ai");
    const channel = async (displayName: string, owner: Id<"teamMembers">) =>
      await ctx.db.insert("channelConfigs", {
        organizationId, channel: "whatsapp", provider: "bridge", displayName, status: "active",
        ownerMemberIds: [owner], createdAt: now, updatedAt: now,
      });
    const chA = await channel("Numero A", a.memberId);
    const chB = await channel("Numero B", b.memberId);
    const boardId = await ctx.db.insert("boards", {
      organizationId, name: "Funil", color: "#3b82f6", isDefault: true, order: 0, createdAt: now, updatedAt: now,
    });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now,
    });
    const contactA = await ctx.db.insert("contacts", { organizationId, firstName: "CONTATO-SEGREDO-A", tags: [], createdAt: now, updatedAt: now });
    const contactB = await ctx.db.insert("contacts", { organizationId, firstName: "Contato do B", tags: [], createdAt: now, updatedAt: now });
    const lead = async (title: string, contactId: Id<"contacts">, channelConfigId: Id<"channelConfigs">, assignedTo?: Id<"teamMembers">) =>
      await ctx.db.insert("leads", {
        organizationId, title, contactId, boardId, stageId, value: 0, currency: "BRL", priority: "low", temperature: "cold",
        tags: [], customFields: {}, conversationStatus: "active", lastActivityAt: now, createdAt: now, updatedAt: now,
        channelConfigId, ...(assignedTo ? { assignedTo } : {}),
      });
    const leadA = await lead("SEGREDO-DO-A", contactA, chA, a.memberId);
    const leadB = await lead("Lead do B", contactB, chB);
    const projectId = await ctx.db.insert("taskProjects", {
      organizationId, name: "Vendas", color: "#000000", order: 0, createdBy: admin.memberId, createdAt: now, updatedAt: now,
    } as any);
    const task = async (
      title: string,
      createdBy: Id<"teamMembers">,
      assignee: Id<"teamMembers"> | undefined,
      extra: { leadId?: Id<"leads">; contactId?: Id<"contacts">; dueDate?: number } = {},
    ) =>
      await ctx.db.insert("tasks", {
        organizationId, title, type: "task", status: "pending", priority: "medium", createdBy,
        ...(assignee ? { assignedTo: assignee, assigneeIds: [assignee] } : {}),
        ...extra, projectId, searchText: `${title} tarefa`, checklist: [{ id: "c1", title: "item", completed: false }],
        createdAt: now, updatedAt: now,
      });
    const tA = await task("TAREFA-SEGREDO-A", a.memberId, a.memberId, { leadId: leadA, contactId: contactA, dueDate: now - DAY });
    const tAi = await task("TAREFA-IA-SEGREDO-A", ai.memberId, ai.memberId, { leadId: leadA, dueDate: now + DAY });
    const tDeleg = await task("Tarefa delegada", admin.memberId, b.memberId, { leadId: leadA, contactId: contactA, dueDate: now + DAY });
    const tB = await task("Tarefa do B", b.memberId, b.memberId, { leadId: leadB, contactId: contactB, dueDate: now - DAY });
    const tOrphan = await task("Tarefa SEGREDO sem dono", admin.memberId, undefined, { dueDate: now - DAY });
    await ctx.db.insert("taskComments", {
      organizationId, taskId: tA, authorId: a.memberId, authorType: "human", content: "COMENTARIO-SEGREDO-A", createdAt: now, updatedAt: now,
    } as any);

    const event = async (title: string, createdBy: Id<"teamMembers">, extra: Record<string, unknown> = {}) =>
      await ctx.db.insert("calendarEvents", {
        organizationId, title, eventType: "meeting", startTime: now + DAY, endTime: now + DAY + 3_600_000, allDay: false,
        status: "scheduled", createdBy, createdAt: now, updatedAt: now, ...extra,
      } as any);
    const evA = await event("EVENTO-SEGREDO-A", a.memberId, { leadId: leadA, contactId: contactA });
    const evAi = await event("EVENTO-IA-SEGREDO-A", admin.memberId, { leadId: leadA, assignedTo: ai.memberId });
    const evDeleg = await event("Evento delegado", admin.memberId, { leadId: leadA, contactId: contactA, attendees: [b.memberId] });
    const evB = await event("Evento do B", b.memberId, { leadId: leadB });

    const serviceId = await ctx.db.insert("schedServices", {
      organizationId, name: "Visita", durationMin: 60, bufferBeforeMin: 0, bufferAfterMin: 0,
      requirements: [{ role: "Sala", kind: "room" }], sortOrder: 0, active: true, createdAt: now, updatedAt: now,
    } as any);
    const roomId = await ctx.db.insert("schedResources", {
      organizationId, kind: "room", name: "Sala 1", capacity: 2, weekly: [{ weekday: 2, startMin: 480, endMin: 1080 }],
      sortOrder: 0, active: true, createdAt: now, updatedAt: now,
    });
    const appt = async (contactName: string, leadId: Id<"leads">, contactId: Id<"contacts">) =>
      await ctx.db.insert("schedAppointments", {
        organizationId, serviceId, serviceName: "Visita", kind: "normal", startTime: APPT_START, endTime: APPT_START + 3_600_000,
        blockStart: APPT_START, blockEnd: APPT_START + 3_600_000, localDate: APPT_DATE, status: "scheduled", origin: "staff",
        leadId, contactId, contactName, createdBy: admin.memberId,
        resources: [{ resourceId: roomId, role: "Sala", name: "Sala 1", allocated: true }],
        statusChangedAt: now, createdAt: now, updatedAt: now,
      } as any);
    const apptA = await appt("CLIENTE-SEGREDO-A", leadA, contactA);
    const apptB = await appt("Cliente do B", leadB, contactB);

    return {
      organizationId, admin, manager, a, b, ai, chA, chB, contactA, contactB, leadA, leadB, projectId,
      tA, tAi, tDeleg, tB, tOrphan, evA, evAi, evDeleg, evB, serviceId, roomId, apptA, apptB,
    };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;
const as = (m: Person) => t.withIdentity({ subject: `${m.userId}|s1` });
const json = (v: unknown) => JSON.stringify(v);
const ids = (rows: Array<{ _id: string }>) => rows.map((r) => r._id).sort();
/** O que nunca pode aparecer para o corretor B: ids e textos do A. */
const secretsOfA = (s: Seed) => [s.tA, s.tAi, s.evA, s.evAi, s.apptA, "SEGREDO"];
const expectNoSecrets = (s: Seed, value: unknown) => {
  const text = json(value);
  for (const secret of secretsOfA(s)) expect(text, `vazou ${secret}`).not.toContain(secret);
};
const snapshot = (s: Seed) =>
  t.run(async (ctx) => ({
    tasks: await ctx.db.query("tasks").collect(),
    comments: await ctx.db.query("taskComments").collect(),
    events: await ctx.db.query("calendarEvents").collect(),
    appts: await ctx.db.query("schedAppointments").collect(),
    audits: (await ctx.db.query("auditLogs").collect()).length,
    org: s.organizationId,
  }));

describe("tarefas: listas, contadores e detalhe", () => {
  test("B não vê nada do A; delegada aparece sem os dados do lead", async () => {
    const s = await seed();
    const list = await as(s.b).query(api.tasks.getTasks, { organizationId: s.organizationId });
    expect(ids(list)).toEqual([s.tB, s.tDeleg].sort());
    expectNoSecrets(s, list);
    const deleg: any = list.find((r: any) => r._id === s.tDeleg);
    expect(deleg.lead).toBeNull();
    expect(deleg.contact).toBeNull();

    for (const q of [
      as(s.b).query(api.tasks.getTasks, { organizationId: s.organizationId, status: "pending" }),
      as(s.b).query(api.tasks.getTasks, { organizationId: s.organizationId, search: "tarefa" }),
      as(s.b).query(api.tasks.getTasks, { organizationId: s.organizationId, projectId: s.projectId }),
      as(s.b).query(api.tasks.getMyTasks, { organizationId: s.organizationId }),
      as(s.b).query(api.tasks.searchTasks, { organizationId: s.organizationId, searchText: "tarefa" }),
      as(s.b).query(api.tasks.getUpcomingTasks, { organizationId: s.organizationId, now: NOW }),
    ]) {
      expectNoSecrets(s, await q);
    }
    expect(await as(s.b).query(api.tasks.getTasks, { organizationId: s.organizationId, leadId: s.leadA })).toEqual([]);
    expect(await as(s.b).query(api.tasks.getTasks, { organizationId: s.organizationId, contactId: s.contactA })).toEqual([]);
    expect(await as(s.b).query(api.tasks.getTasksByLead, { leadId: s.leadA })).toEqual([]);
    expect(await as(s.b).query(api.tasks.getTasksByContact, { contactId: s.contactA })).toEqual([]);

    expect(await as(s.b).query(api.tasks.getTask, { taskId: s.tA })).toBeNull();
    expect(await as(s.b).query(api.tasks.getTask, { taskId: s.tAi })).toBeNull();
    expect(await as(s.b).query(api.tasks.getSubtasks, { taskId: s.tA })).toEqual({ subtasks: [], total: 0, completed: 0 });
    const delegDetail: any = await as(s.b).query(api.tasks.getTask, { taskId: s.tDeleg });
    expect(delegDetail._id).toBe(s.tDeleg);
    expect(delegDetail.lead).toBeNull();
    expect(delegDetail.contact).toBeNull();
    expectNoSecrets(s, delegDetail);
  });

  test("contadores do B = o que ele lista (só as próprias; sem 'sem responsável')", async () => {
    const s = await seed();
    const counts = await as(s.b).query(api.tasks.getTaskCounts, { organizationId: s.organizationId, now: NOW });
    const mine = await as(s.b).query(api.tasks.getTasks, { organizationId: s.organizationId, status: "pending" });
    expect(counts.overdue).toBe(mine.filter((r: any) => r.dueDate < NOW).length);
    expect(counts.overdue).toBe(1);
    expect(counts.unassigned).toBe(0);
    const adminCounts = await as(s.admin).query(api.tasks.getTaskCounts, { organizationId: s.organizationId, now: NOW });
    expect(adminCounts.overdue).toBe(3);
    expect(adminCounts.unassigned).toBe(1);
  });

  test("A vê as dele e, pelo lead, as alheias do lead dele; admin e gerente veem tudo", async () => {
    const s = await seed();
    expect(ids(await as(s.a).query(api.tasks.getTasks, { organizationId: s.organizationId }))).toEqual([s.tA]);
    expect(ids(await as(s.a).query(api.tasks.getTasksByLead, { leadId: s.leadA }))).toEqual([s.tA, s.tAi, s.tDeleg].sort());
    expect(ids(await as(s.a).query(api.tasks.getTasks, { organizationId: s.organizationId, leadId: s.leadA }))).toEqual([s.tA, s.tAi, s.tDeleg].sort());
    const aiTask: any = await as(s.a).query(api.tasks.getTask, { taskId: s.tAi });
    expect(aiTask.lead.title).toBe("SEGREDO-DO-A");
    const all = [s.tA, s.tAi, s.tDeleg, s.tB, s.tOrphan].sort();
    expect(ids(await as(s.admin).query(api.tasks.getTasks, { organizationId: s.organizationId }))).toEqual(all);
    expect(ids(await as(s.manager).query(api.tasks.getTasks, { organizationId: s.organizationId }))).toEqual(all);
    expect(((await as(s.manager).query(api.tasks.getTask, { taskId: s.tA })) as any).lead.title).toBe("SEGREDO-DO-A");
  });

  test("módulo desligado: B recebe exatamente o que o admin recebe", async () => {
    const s = await seed({ scope: false });
    const args = { organizationId: s.organizationId };
    expect(await as(s.b).query(api.tasks.getTasks, args)).toEqual(await as(s.admin).query(api.tasks.getTasks, args));
    expect(await as(s.b).query(api.tasks.getTask, { taskId: s.tA })).toEqual(await as(s.admin).query(api.tasks.getTask, { taskId: s.tA }));
    expect(await as(s.b).query(api.tasks.getTasksByLead, { leadId: s.leadA })).toEqual(await as(s.admin).query(api.tasks.getTasksByLead, { leadId: s.leadA }));
    const counts = await as(s.b).query(api.tasks.getTaskCounts, { organizationId: s.organizationId, now: NOW });
    const adminCounts = await as(s.admin).query(api.tasks.getTaskCounts, { organizationId: s.organizationId, now: NOW });
    expect({ ...counts, myPending: 0 }).toEqual({ ...adminCounts, myPending: 0 });
    expect(await as(s.b).query(api.taskComments.getComments, { taskId: s.tA })).toHaveLength(1);
  });
});

describe("tarefas: mutations recusadas não escrevem", () => {
  test("B não mexe na tarefa do A por id", async () => {
    const s = await seed();
    const before = await snapshot(s);
    const b = as(s.b);
    const calls: Array<() => Promise<unknown>> = [
      () => b.mutation(api.tasks.updateTask, { taskId: s.tA, title: "x" }),
      () => b.mutation(api.tasks.completeTask, { taskId: s.tA }),
      () => b.mutation(api.tasks.reorderTask, { taskId: s.tA, order: 5 }),
      () => b.mutation(api.tasks.setAssignees, { taskId: s.tA, memberIds: [s.b.memberId] }),
      () => b.mutation(api.tasks.cancelTask, { taskId: s.tA }),
      () => b.mutation(api.tasks.assignTask, { taskId: s.tA, assignedTo: s.b.memberId }),
      () => b.mutation(api.tasks.snoozeTask, { taskId: s.tA, snoozedUntil: NOW + DAY }),
      () => b.mutation(api.tasks.deleteTask, { taskId: s.tA }),
      () => b.mutation(api.tasks.updateChecklist, { taskId: s.tA, checklist: [] }),
      () => b.mutation(api.tasks.toggleChecklistItem, { taskId: s.tA, itemId: "c1" }),
      () => b.mutation(api.taskComments.addComment, { taskId: s.tA, content: "oi" }),
      () => b.mutation(api.attendantFollowUp.adoptTask, { taskId: s.tAi }),
    ];
    for (const call of calls) await expect(call()).rejects.toThrow(/Task not found/);
    await expect(b.mutation(api.tasks.createTask, {
      organizationId: s.organizationId, title: "x", type: "task", priority: "low", leadId: s.leadA,
    })).rejects.toThrow(/Lead não encontrado/);
    await expect(b.mutation(api.tasks.createTask, {
      organizationId: s.organizationId, title: "x", type: "task", priority: "low", contactId: s.contactA,
    })).rejects.toThrow(/Contato não encontrado/);
    await expect(b.mutation(api.tasks.updateTask, { taskId: s.tB, leadId: s.leadA })).rejects.toThrow(/Lead não encontrado/);
    expect(await snapshot(s)).toEqual(before);
    expect(await b.query(api.taskComments.getComments, { taskId: s.tA })).toEqual([]);
    expect(await b.query(api.attendantFollowUp.getForTask, { taskId: s.tA })).toBeNull();
  });

  test("bulk: a do A é ignorada como de outra org; a do B é processada", async () => {
    const s = await seed();
    await as(s.b).mutation(api.tasks.bulkUpdateTasks, { taskIds: [s.tA, s.tB], action: "cancel" });
    const [ta, tb] = await t.run(async (ctx) => [await ctx.db.get(s.tA), await ctx.db.get(s.tB)]);
    expect(ta!.status).toBe("pending");
    expect(tb!.status).toBe("cancelled");
  });

  test("B atua na delegada; A atua na tarefa da IA do lead dele", async () => {
    const s = await seed();
    await as(s.b).mutation(api.tasks.toggleChecklistItem, { taskId: s.tDeleg, itemId: "c1" });
    await as(s.a).mutation(api.taskComments.addComment, { taskId: s.tAi, content: "ok" });
    const [deleg, comments] = await t.run(async (ctx) => [
      await ctx.db.get(s.tDeleg),
      await ctx.db.query("taskComments").withIndex("by_task", (q) => q.eq("taskId", s.tAi)).collect(),
    ]);
    expect((deleg as any).checklist[0].completed).toBe(true);
    expect(comments).toHaveLength(1);
  });

  test("projetos: B conta só as próprias abertas", async () => {
    const s = await seed();
    const [projB] = await as(s.b).query(api.taskProjects.getProjects, { organizationId: s.organizationId });
    const [projAdmin] = await as(s.admin).query(api.taskProjects.getProjects, { organizationId: s.organizationId });
    expect(projB.openTaskCount).toBe(2);
    expect(projAdmin.openTaskCount).toBe(5);
  });
});

describe("agenda interna (calendarEvents)", () => {
  const range = (s: Seed) => ({ organizationId: s.organizationId, startDate: NOW - 2 * DAY, endDate: NOW + 3 * DAY });

  test("B: só os próprios (delegado sem lead/contato); tarefas da grade só as próprias", async () => {
    const s = await seed();
    const items = await as(s.b).query(api.calendar.getEvents, range(s));
    expectNoSecrets(s, items);
    const events = items.filter((i: any) => i._source === "event");
    expect(ids(events)).toEqual([s.evB, s.evDeleg].sort());
    const deleg = events.find((e: any) => e._id === s.evDeleg);
    expect(deleg.lead).toBeNull();
    expect(deleg.contact).toBeNull();
    expect(ids(items.filter((i: any) => i._source === "task"))).toEqual([s.tB, s.tDeleg].sort());

    expect(await as(s.b).query(api.calendar.getEvent, { eventId: s.evA })).toBeNull();
    expect(await as(s.b).query(api.calendar.getEvent, { eventId: s.evAi })).toBeNull();
    const delegDetail: any = await as(s.b).query(api.calendar.getEvent, { eventId: s.evDeleg });
    expect(delegDetail.lead).toBeNull();
    expectNoSecrets(s, delegDetail);
    expect(await as(s.b).query(api.calendar.getEventsByLead, { leadId: s.leadA })).toEqual([]);
    expect(await as(s.b).query(api.calendar.getEventsByContact, { contactId: s.contactA })).toEqual([]);
    expect(await as(s.b).query(api.calendar.getEventsWithMeta, { ...range(s), leadId: s.leadA, includeTasks: false })).toEqual({ items: [], truncated: false });
  });

  test("A vê os do lead dele; admin e gerente veem tudo", async () => {
    const s = await seed();
    const aEvents = (await as(s.a).query(api.calendar.getEvents, range(s))).filter((i: any) => i._source === "event");
    expect(ids(aEvents)).toEqual([s.evA, s.evAi, s.evDeleg].sort());
    expect(aEvents.find((e: any) => e._id === s.evAi).lead.title).toBe("SEGREDO-DO-A");
    expect(ids(await as(s.a).query(api.calendar.getEventsByLead, { leadId: s.leadA }))).toEqual([s.evA, s.evAi, s.evDeleg].sort());
    const all = [s.evA, s.evAi, s.evDeleg, s.evB].sort();
    for (const p of [s.admin, s.manager]) {
      expect(ids((await as(p).query(api.calendar.getEvents, range(s))).filter((i: any) => i._source === "event"))).toEqual(all);
    }
  });

  test("B não altera evento que não vê; não vincula evento a lead do A", async () => {
    const s = await seed();
    const before = await snapshot(s);
    const b = as(s.b);
    for (const call of [
      () => b.mutation(api.calendar.updateEvent, { eventId: s.evA, title: "x" }),
      () => b.mutation(api.calendar.rescheduleEvent, { eventId: s.evA, newStartTime: NOW + 2 * DAY }),
      () => b.mutation(api.calendar.completeEvent, { eventId: s.evA }),
      () => b.mutation(api.calendar.cancelEvent, { eventId: s.evAi }),
      () => b.mutation(api.calendar.deleteEvent, { eventId: s.evA }),
    ]) {
      await expect(call()).rejects.toThrow(/Evento não encontrado/);
    }
    await expect(b.mutation(api.calendar.createEvent, {
      organizationId: s.organizationId, title: "x", eventType: "call", startTime: NOW, endTime: NOW + 1000, leadId: s.leadA,
    })).rejects.toThrow(/Lead não encontrado/);
    await expect(b.mutation(api.calendar.updateEvent, { eventId: s.evB, leadId: s.leadA })).rejects.toThrow(/Lead não encontrado/);
    expect(await snapshot(s)).toEqual(before);
  });

  test("módulo desligado: B recebe o mesmo que o admin", async () => {
    const s = await seed({ scope: false });
    expect(await as(s.b).query(api.calendar.getEvents, range(s))).toEqual(await as(s.admin).query(api.calendar.getEvents, range(s)));
    expect(await as(s.b).query(api.calendar.getEvent, { eventId: s.evA })).toEqual(await as(s.admin).query(api.calendar.getEvent, { eventId: s.evA }));
  });
});

describe("Agenda v2 (schedAppointments)", () => {
  test("B: o do A vira ocupação anônima; detalhe, telefone e vínculos fechados", async () => {
    const s = await seed();
    const day = await as(s.b).query(api.scheduling.listAgendaDay, { organizationId: s.organizationId, localDate: APPT_DATE });
    expect(day.appointments.map((x: any) => x._id)).toEqual([s.apptB]);
    expect(day.busy).toHaveLength(1);
    expectNoSecrets(s, day);
    const list = await as(s.b).query(api.scheduling.listAgendaAppointments, { organizationId: s.organizationId, fromLocalDate: APPT_DATE, toLocalDate: APPT_DATE });
    expect(list.appointments.map((x: any) => x._id)).toEqual([s.apptB]);
    expectNoSecrets(s, list);
    const rangeB = await as(s.b).query(api.scheduling.listAgendaRange, { organizationId: s.organizationId, fromLocalDate: APPT_DATE, toLocalDate: APPT_DATE });
    expect(rangeB.days[0].active).toBe(1);
    expect(await as(s.b).query(api.scheduling.getAppointment, { appointmentId: s.apptA })).toBeNull();
    expect(await as(s.b).query(api.scheduling.getAppointmentContactPhone, { appointmentId: s.apptA })).toBeNull();
    expect(await as(s.b).query(api.scheduling.listForContact, { contactId: s.contactA, now: NOW })).toEqual({ upcoming: [], recent: [] });
    expect(await as(s.b).query(api.scheduling.listForLead, { leadId: s.leadA, now: NOW })).toEqual({ upcoming: [], recent: [] });
    expectNoSecrets(s, await as(s.b).query(api.scheduling.listPending, { organizationId: s.organizationId, now: NOW }));
  });

  test("A vê o do lead dele; admin e gerente veem os dois", async () => {
    const s = await seed();
    const dayA = await as(s.a).query(api.scheduling.listAgendaDay, { organizationId: s.organizationId, localDate: APPT_DATE });
    expect(dayA.appointments.map((x: any) => x._id)).toEqual([s.apptA]);
    expect((await as(s.a).query(api.scheduling.getAppointment, { appointmentId: s.apptA }))?.appointment._id).toBe(s.apptA);
    expect((await as(s.a).query(api.scheduling.listForLead, { leadId: s.leadA, now: NOW })).upcoming.map((x: any) => x._id)).toEqual([s.apptA]);
    for (const p of [s.admin, s.manager]) {
      const d = await as(p).query(api.scheduling.listAgendaDay, { organizationId: s.organizationId, localDate: APPT_DATE });
      expect(d.appointments.map((x: any) => x._id).sort()).toEqual([s.apptA, s.apptB].sort());
      expect(d.busy).toEqual([]);
    }
  });

  test("B não mexe no agendamento do A nem marca para o lead do A", async () => {
    const s = await seed();
    const before = await snapshot(s);
    const b = as(s.b);
    const base = { organizationId: s.organizationId, appointmentId: s.apptA };
    for (const call of [
      () => b.mutation(api.schedulingMutations.cancelAppointment, base),
      () => b.mutation(api.schedulingMutations.setAppointmentStatus, { ...base, to: "confirmed" }),
      () => b.mutation(api.schedulingMutations.rescheduleAppointment, { ...base, startTime: APPT_START + 3_600_000 }),
      () => b.mutation(api.schedulingMutations.reassignResources, { ...base, resourceIds: [s.roomId] }),
      () => b.mutation(api.schedulingMutations.undoAppointmentStatus, base),
      () => b.mutation(api.schedulingMutations.undoBooking, { organizationId: s.organizationId, appointmentIds: [s.apptA] }),
      () => b.mutation(api.schedulingMutations.previewBooking, {
        organizationId: s.organizationId, serviceId: s.serviceId, startTime: APPT_START, rescheduleAppointmentId: s.apptA,
      }),
    ]) {
      await expect(call()).rejects.toThrow(/Agendamento não encontrado/);
    }
    await expect(b.mutation(api.schedulingMutations.bookAppointment, {
      organizationId: s.organizationId, serviceId: s.serviceId, startTime: APPT_START, leadId: s.leadA,
    })).rejects.toThrow(/Lead não encontrado/);
    await expect(b.mutation(api.schedulingMutations.previewBooking, {
      organizationId: s.organizationId, serviceId: s.serviceId, startTime: APPT_START, contactId: s.contactA,
    })).rejects.toThrow(/Contato não encontrado/);
    expect(await snapshot(s)).toEqual(before);
  });

  test("módulo desligado: B recebe o mesmo que o admin", async () => {
    const s = await seed({ scope: false });
    const args = { organizationId: s.organizationId, localDate: APPT_DATE };
    expect(await as(s.b).query(api.scheduling.listAgendaDay, args)).toEqual(await as(s.admin).query(api.scheduling.listAgendaDay, args));
    expect(await as(s.b).query(api.scheduling.getAppointment, { appointmentId: s.apptA })).not.toBeNull();
  });
});
