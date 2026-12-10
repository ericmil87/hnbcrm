/// <reference types="vite/client" />
/**
 * Carteira por responsável (módulo `memberScope`) — lacunas achadas na classificação do guard
 * `memberScopePort.test.ts` (PR 2: leads, contatos, tarefas). Corretores A e B na mesma org, cada um
 * com o seu número; o lead/contato/tarefa/agendamento é do A. Para cada lacuna: B recebe a mesma
 * resposta de um id inexistente e nada muda; A (dono) e o admin conseguem; módulo desligado = B
 * consegue como antes.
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

const PHONE_A = "5511987650001";
const DAY = 86_400_000;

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
    const mk = async (name: string, role: "admin" | "agent"): Promise<Person> => {
      const userId = await ctx.db.insert("users", { email: `${name.toLowerCase()}@example.test` });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId, name, role, type: "human", status: "active", createdAt: now, updatedAt: now,
      });
      return { userId, memberId };
    };
    const admin = await mk("Admin", "admin");
    const A = await mk("CorretorA", "agent");
    const B = await mk("CorretorB", "agent");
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
    const contactA = await ctx.db.insert("contacts", {
      organizationId, firstName: "SEGREDO-DO-A", phone: PHONE_A, tags: [], createdAt: now, updatedAt: now,
    });
    const leadA = await ctx.db.insert("leads", {
      organizationId, title: "LEAD-DO-A", contactId: contactA, channelConfigId: chA, assignedTo: A.memberId, boardId, stageId,
      value: 0, currency: "BRL", priority: "medium", temperature: "warm", tags: [], customFields: {},
      conversationStatus: "active", lastActivityAt: now, createdAt: now, updatedAt: now,
    });
    const conversationA = await ctx.db.insert("conversations", {
      organizationId, leadId: leadA, channel: "whatsapp", channelConfigId: chA, status: "active",
      lastMessageAt: now, messageCount: 1, createdAt: now, updatedAt: now,
    });
    const messageA = await ctx.db.insert("messages", {
      organizationId, conversationId: conversationA, leadId: leadA, direction: "outbound", senderType: "human",
      content: "Confirmado amanhã às 10h", contentType: "text", isInternal: false, createdAt: now,
    } as any);
    const taskA = await ctx.db.insert("tasks", {
      organizationId, title: "TAREFA-DO-A", type: "task", status: "pending", priority: "medium", createdBy: A.memberId,
      assignedTo: A.memberId, assigneeIds: [A.memberId], leadId: leadA, contactId: contactA, createdAt: now, updatedAt: now,
    } as any);
    const serviceId = await ctx.db.insert("schedServices", {
      organizationId, name: "Visita", durationMin: 60, bufferBeforeMin: 0, bufferAfterMin: 0,
      requirements: [{ role: "Sala", kind: "room" }], sortOrder: 0, active: true, createdAt: now, updatedAt: now,
    } as any);
    const roomId = await ctx.db.insert("schedResources", {
      organizationId, kind: "room", name: "Sala 1", capacity: 2, weekly: [{ weekday: 2, startMin: 480, endMin: 1080 }],
      sortOrder: 0, active: true, createdAt: now, updatedAt: now,
    });
    const start = now + DAY;
    // Marcado pelo sistema a partir da confirmação do humano no WhatsApp (o "Desfazer" vale 24 h).
    const apptA = await ctx.db.insert("schedAppointments", {
      organizationId, serviceId, serviceName: "Visita", kind: "normal", startTime: start, endTime: start + 3_600_000,
      blockStart: start, blockEnd: start + 3_600_000, localDate: "2030-01-01", status: "scheduled", origin: "human_message",
      sourceMessageId: messageA, conversationId: conversationA, leadId: leadA, contactId: contactA, contactName: "SEGREDO-DO-A",
      resources: [{ resourceId: roomId, role: "Sala", name: "Sala 1", allocated: true }],
      statusChangedAt: now, createdAt: now, updatedAt: now,
    } as any);
    return { organizationId, admin, A, B, chA, chB, contactA, leadA, taskA, apptA };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;
const as = (m: Person) => t.withIdentity({ subject: `${m.userId}|s1` });
const optOutRows = (s: Seed) =>
  t.run(async (ctx) => await ctx.db.query("optOuts").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).take(10));
const apptStatus = (s: Seed) => t.run(async (ctx) => (await ctx.db.get(s.apptA))!.status);

describe("optOuts.addOptOut por contactId", () => {
  const add = (s: Seed, who: Person) => as(who).mutation(api.optOuts.addOptOut, { organizationId: s.organizationId, contactId: s.contactA });

  test("B: mesmo erro de contato inexistente e nada é gravado", async () => {
    const s = await seed();
    await expect(add(s, s.B)).rejects.toThrow("Contato não encontrado");
    expect(await optOutRows(s)).toEqual([]);
  });

  test("dono e admin suprimem; módulo desligado: B como antes", async () => {
    const s = await seed();
    await add(s, s.A);
    expect((await optOutRows(s)).map((r) => r.contactId)).toEqual([s.contactA]);
    const s2 = await seed();
    await add(s2, s2.admin);
    expect(await optOutRows(s2)).toHaveLength(1);
    const off = await seed({ moduleOn: false });
    await add(off, off.B);
    expect(await optOutRows(off)).toHaveLength(1);
  });
});

describe("schedulingInterpret.undoHumanConfirmBooking", () => {
  const undo = (s: Seed, who: Person) =>
    as(who).mutation(api.schedulingInterpret.undoHumanConfirmBooking, { organizationId: s.organizationId, appointmentId: s.apptA });

  test("B: 'Agendamento não encontrado' e o agendamento do A fica como está", async () => {
    const s = await seed();
    await expect(undo(s, s.B)).rejects.toThrow("Agendamento não encontrado");
    expect(await apptStatus(s)).toBe("scheduled");
  });

  test("dono e admin desfazem; módulo desligado: B como antes", async () => {
    for (const pick of [(s: Seed) => s.A, (s: Seed) => s.admin]) {
      const s = await seed();
      await expect(undo(s, pick(s))).resolves.toMatchObject({ appointmentId: s.apptA, kind: "created" });
      expect(await apptStatus(s)).toBe("cancelled");
    }
    const off = await seed({ moduleOn: false });
    await undo(off, off.B);
    expect(await apptStatus(off)).toBe("cancelled");
  });
});

describe("calendar.createEvent com taskId", () => {
  const create = (s: Seed, who: Person) =>
    as(who).mutation(api.calendar.createEvent, {
      organizationId: s.organizationId, title: "Visita", eventType: "meeting",
      startTime: Date.now() + DAY, endTime: Date.now() + DAY + 3_600_000, taskId: s.taskA,
    });
  const events = (s: Seed) =>
    t.run(async (ctx) => await ctx.db.query("calendarEvents").withIndex("by_organization_and_start", (q) => q.eq("organizationId", s.organizationId)).take(10));

  test("B não liga evento à tarefa do A (mesma mensagem de tarefa inexistente); dono, admin e módulo desligado ligam", async () => {
    const s = await seed();
    await expect(create(s, s.B)).rejects.toThrow("Tarefa não encontrada nesta organização");
    expect(await events(s)).toEqual([]);
    await create(s, s.A);
    await create(s, s.admin);
    expect((await events(s)).map((e) => e.taskId)).toEqual([s.taskA, s.taskA]);
    const off = await seed({ moduleOn: false });
    await create(off, off.B);
    expect(await events(off)).toHaveLength(1);
  });
});
