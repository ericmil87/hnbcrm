/// <reference types="vite/client" />
/**
 * Agenda v2, melhorias B2: prazo do pedido sem resposta, pela PORTA real (proposta da IA, remarcação, grupo).
 * O que é do job (varredura, continuação, aviso, configuração) está em `schedulingJobs.test.ts`; aqui o que o
 * vencimento faz com a reserva: solta a vaga, deixa outro marcar, não mexe no agendamento original, vence o grupo
 * inteiro, o cliente que pede de novo não recebe o pedido morto e o cancelamento pelo cliente solta a vaga.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { schedInvariantProblems } from "./lib/schedInvariants.test-helper";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

const NOW = new Date("2026-06-12T12:00:00Z").getTime(); // sexta, 09:00 em São Paulo
/** Instante de `h:m` (São Paulo, UTC-3) do dia `day` de junho/2026 (15 = segunda-feira). */
const at = (h: number, m = 0, day = 15) => Date.UTC(2026, 5, day, h + 3, m);
const HOUR = 3600_000;
/** 25 h depois da criação (sábado 10:00 locais; o aviso diário fica para as 23h: passada horária). */
const LATER = NOW + 25 * HOUR;

let t: TestConvex<typeof schema>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  t = convexTest(schema, modules);
});
afterEach(() => {
  vi.useRealTimers();
});

const WEEKDAYS = [1, 2, 3, 4, 5].map((weekday) => ({ weekday, startMin: 480, endMin: 1080 }));

async function seed(holdHours: number | undefined = 24) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Clínica Teste",
      slug: `org-${Math.random().toString(36).slice(2)}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { scheduling: true } },
      createdAt: now,
      updatedAt: now,
    });
    const userId = await ctx.db.insert("users", {});
    const adminId = await ctx.db.insert("teamMembers", { organizationId, userId, name: "Admin", role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now });
    const aiMemberId = await ctx.db.insert("teamMembers", { organizationId, name: "IA", role: "ai", type: "ai", status: "active", createdAt: now, updatedAt: now });
    const boardId = await ctx.db.insert("boards", { organizationId, name: "Funil", color: "#3b82f6", isDefault: true, order: 0, createdAt: now, updatedAt: now });
    const stageId = await ctx.db.insert("stages", { organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now });
    const mkContact = (firstName: string) => ctx.db.insert("contacts", { organizationId, firstName, lastName: "Teste", tags: [], createdAt: now, updatedAt: now });
    const contacts = [await mkContact("Ana"), await mkContact("Bia")];
    const leadId = await ctx.db.insert("leads", {
      organizationId, title: "Lead Ana", contactId: contacts[0], boardId, stageId, value: 0, currency: "BRL",
      priority: "medium", temperature: "warm", tags: [], customFields: {}, conversationStatus: "active", lastActivityAt: now, createdAt: now, updatedAt: now,
    });
    const conversationId = await ctx.db.insert("conversations", { organizationId, leadId, channel: "whatsapp", status: "active", messageCount: 0, createdAt: now, updatedAt: now });
    const mkResource = (name: string, kind: "person" | "room", capacity: number, sortOrder: number) =>
      ctx.db.insert("schedResources", { organizationId, kind, name, capacity, weekly: WEEKDAYS, tags: [], sortOrder, active: true, createdAt: now, updatedAt: now });
    const p1 = await mkResource("Profissional Um", "person", 1, 0);
    const dupla = await mkResource("Sala Dupla", "room", 2, 1);
    const mkService = (name: string, resourceId: Id<"schedResources">, kind: "person" | "room") =>
      ctx.db.insert("schedServices", {
        organizationId, name, durationMin: 60, bufferBeforeMin: 0, bufferAfterMin: 0,
        requirements: [{ role: kind === "person" ? "Profissional" : "Sala", kind, resourceIds: [resourceId] }],
        sortOrder: 0, active: true, createdAt: now, updatedAt: now,
      });
    const services = { solo: await mkService("Consulta", p1, "person"), dupla: await mkService("Massagem casal", dupla, "room") };
    await ctx.db.insert("schedSettings", {
      organizationId, outcome: { noticeHour: 23 }, ...(holdHours !== undefined ? { approval: { holdHours } } : {}), updatedAt: now,
    });
    return { organizationId, userId, adminId, aiMemberId, contacts, leadId, conversationId, resources: { p1, dupla }, services };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;

const aiActor = (s: Seed) => ({ type: "ai" as const, memberId: s.aiMemberId, conversationId: s.conversationId });
const asAdmin = (s: Seed) => t.withIdentity({ subject: `${s.userId}|s1` });

/** Pedido da IA (nasce `pending_approval`, com a vaga reservada). */
const propose = (s: Seed, start: number, extra: Record<string, unknown> = {}) =>
  t.mutation(internal.schedulingMutations.internalBookAppointment, {
    organizationId: s.organizationId, serviceId: s.services.solo, startTime: start, contactId: s.contacts[0],
    actor: aiActor(s), origin: "ai", ...extra,
  } as never);
const staffBook = (s: Seed, start: number, extra: Record<string, unknown> = {}) =>
  asAdmin(s).mutation(api.schedulingMutations.bookAppointment, {
    organizationId: s.organizationId, serviceId: s.services.solo, startTime: start, contactId: s.contacts[1], ...extra,
  } as never);
const runJob = async (s: Seed, now: number) => {
  await t.mutation(internal.schedulingJobs.internalOutcomePendingOrg, { organizationId: s.organizationId, now });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
};
const getAppt = (id: Id<"schedAppointments">) => t.run((ctx) => ctx.db.get(id));
const allocs = (id: Id<"schedAppointments">) =>
  t.run((ctx) => ctx.db.query("schedAllocations").withIndex("by_appointment", (q) => q.eq("appointmentId", id)).collect());
const allAllocs = () => t.run((ctx) => ctx.db.query("schedAllocations").collect());
const invariants = (s: Seed) => schedInvariantProblems(t, s.organizationId, Date.now());
const isExpired = (a: Doc<"schedAppointments"> | null) => a?.needsAttention?.code === "proposal_expired";

describe("vencimento pelo prazo: a vaga volta", () => {
  test("outro cliente só marca o horário depois que o pedido venceu; invariantes seguem", async () => {
    const s = await seed();
    const p = await propose(s, at(10));
    expect(p).toMatchObject({ ok: true, status: "pending_approval" });
    const id = p.appointmentId!;
    expect(await allocs(id)).toHaveLength(1);
    await expect(staffBook(s, at(10))).rejects.toThrow(); // vaga segurada pelo pedido

    await runJob(s, LATER);
    const expired = (await getAppt(id))!;
    expect(expired.status).toBe("pending_approval");
    expect(isExpired(expired)).toBe(true);
    expect(await allocs(id)).toHaveLength(0);

    const booked = await staffBook(s, at(10));
    expect(booked.created).toBe(true);
    expect(await invariants(s)).toEqual([]);
  });

  test("o cliente que pede o MESMO horário de novo recebe uma reserva nova, não o pedido vencido (dedupe)", async () => {
    const s = await seed();
    const first = (await propose(s, at(10))).appointmentId!;
    await runJob(s, LATER);
    expect(isExpired(await getAppt(first))).toBe(true);
    vi.setSystemTime(LATER);
    const again = await propose(s, at(10));
    expect(again).toMatchObject({ ok: true, status: "pending_approval" });
    expect(again.appointmentId).not.toBe(first);
    expect(again.duplicate).toBeFalsy();
    expect(await allocs(again.appointmentId!)).toHaveLength(1);
    expect(await invariants(s)).toEqual([]);
  });

  test("aprovar o pedido vencido pelo prazo é recusado com a mensagem certa (a vaga já foi solta)", async () => {
    const s = await seed();
    const id = (await propose(s, at(10))).appointmentId!;
    await runJob(s, LATER);
    vi.setSystemTime(LATER);
    await expect(
      asAdmin(s).mutation(api.schedulingMutations.setAppointmentStatus, { organizationId: s.organizationId, appointmentId: id, to: "scheduled" } as never),
    ).rejects.toThrow(/venceu sem resposta e o horário foi liberado/);
    expect((await getAppt(id))!.status).toBe("pending_approval");
  });

  test("proposta de remarcação vence igual e o agendamento ORIGINAL continua valendo, com a vaga dele", async () => {
    const s = await seed();
    const old = (await staffBook(s, at(10), { contactId: s.contacts[0], leadId: s.leadId })).appointmentIds[0];
    const proposal = await propose(s, at(14), { rescheduleOfId: old });
    expect(proposal).toMatchObject({ ok: true, status: "pending_approval" });
    await runJob(s, LATER);
    expect(isExpired(await getAppt(proposal.appointmentId!))).toBe(true);
    expect(await allocs(proposal.appointmentId!)).toHaveLength(0);
    const o = (await getAppt(old))!;
    expect(o.status).toBe("scheduled");
    expect(o.needsAttention).toBeUndefined();
    expect(await allocs(old)).toHaveLength(1);
    expect(await invariants(s)).toEqual([]);
  });

  test("grupo: o pedido vence para o grupo inteiro, com um aviso só", async () => {
    const s = await seed();
    const r = await t.mutation(internal.schedulingMutations.internalBookParty, {
      organizationId: s.organizationId, serviceId: s.services.dupla, startTime: at(10), contactId: s.contacts[0],
      actor: aiActor(s), origin: "ai", companions: [{ guestName: "Acompanhante" }],
    } as never);
    expect((r as { ok: boolean }).ok).toBe(true);
    const ids = (r as { appointmentIds: Id<"schedAppointments">[] }).appointmentIds;
    expect(ids).toHaveLength(2);
    expect(await allAllocs()).toHaveLength(2);
    await runJob(s, LATER);
    for (const id of ids) {
      const a = (await getAppt(id))!;
      expect(a.status).toBe("pending_approval");
      expect(isExpired(a)).toBe(true);
    }
    expect(await allAllocs()).toHaveLength(0);
    const notes = (await t.run((ctx) => ctx.db.query("notifications").collect())).filter((n) => n.data?.reason === "proposals_expired");
    expect(notes).toHaveLength(1); // admin: o grupo conta como UM pedido
    expect(notes[0].data).toMatchObject({ expiredCount: 1 });
    expect(await invariants(s)).toEqual([]);
  });
});

describe("outros atos sobre o pedido vencido", () => {
  test("trocar o recurso de um pedido vencido é recusado (não prende a vaga de novo)", async () => {
    const s = await seed();
    const id = (await propose(s, at(10))).appointmentId!;
    await runJob(s, LATER);
    vi.setSystemTime(LATER);
    await expect(
      asAdmin(s).mutation(api.schedulingMutations.reassignResources, { organizationId: s.organizationId, appointmentId: id, resourceIds: [s.resources.p1] } as never),
    ).rejects.toThrow(/venceu sem resposta e o horário foi liberado/);
    expect(await allocs(id)).toHaveLength(0);
    expect(await invariants(s)).toEqual([]);
  });

  test("remarcar pela equipe um pedido vencido marca no horário novo e encerra o morto sem prender vaga", async () => {
    const s = await seed();
    const id = (await propose(s, at(10))).appointmentId!;
    await runJob(s, LATER);
    vi.setSystemTime(LATER);
    await asAdmin(s).mutation(api.schedulingMutations.rescheduleAppointment, { organizationId: s.organizationId, appointmentId: id, startTime: at(14) } as never);
    expect((await getAppt(id))!.status).toBe("rescheduled");
    expect(await allocs(id)).toHaveLength(0);
    expect(await invariants(s)).toEqual([]);
  });

  test("propor remarcação de um pedido vencido é recusado (alvo inválido)", async () => {
    const s = await seed();
    const id = (await propose(s, at(10))).appointmentId!;
    await runJob(s, LATER);
    vi.setSystemTime(LATER);
    const r = await propose(s, at(14), { rescheduleOfId: id });
    expect(r.ok).toBe(false);
  });
});

describe("o cliente desiste do pedido pendente (cancelledBy client): o núcleo já solta a vaga", () => {
  const cancelByClient = (s: Seed, appointmentId: Id<"schedAppointments">) =>
    t.mutation(internal.schedulingMutations.internalCancelAppointment, {
      organizationId: s.organizationId, appointmentId, actor: { type: "system", via: "public_link" }, byClass: "client",
    } as never);

  test("equipe registrando que o cliente cancelou o pedido pendente: libera na mesma transação e outro marca", async () => {
    const s = await seed(undefined);
    const id = (await propose(s, at(10))).appointmentId!;
    expect(await allocs(id)).toHaveLength(1);
    await asAdmin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.organizationId, appointmentId: id, cancelledBy: "client" } as never);
    const a = (await getAppt(id))!;
    expect(a).toMatchObject({ status: "cancelled", cancelledByClass: "client", cancelledFromStatus: "pending_approval" });
    expect(await allocs(id)).toHaveLength(0);
    expect((await staffBook(s, at(10))).created).toBe(true);
  });

  test("pedido que já tinha vencido pelo prazo e depois é cancelado pelo cliente: fica cancelado, sem alocação", async () => {
    const s = await seed();
    const id = (await propose(s, at(10))).appointmentId!;
    await runJob(s, LATER);
    vi.setSystemTime(LATER);
    await cancelByClient(s, id);
    expect(await getAppt(id)).toMatchObject({ status: "cancelled", cancelledByClass: "client" });
    expect(await allocs(id)).toHaveLength(0);
    expect(await invariants(s)).toEqual([]);
  });

  test("grupo: desistir de um membro libera o grupo inteiro", async () => {
    const s = await seed(undefined);
    const r = await t.mutation(internal.schedulingMutations.internalBookParty, {
      organizationId: s.organizationId, serviceId: s.services.dupla, startTime: at(10), contactId: s.contacts[0],
      actor: aiActor(s), origin: "ai", companions: [{ guestName: "Acompanhante" }],
    } as never);
    const ids = (r as { appointmentIds: Id<"schedAppointments">[] }).appointmentIds;
    await cancelByClient(s, ids[0]);
    for (const id of ids) expect((await getAppt(id))!.status).toBe("cancelled");
    expect(await allAllocs()).toHaveLength(0);
  });

  test("proposta de remarcação: desistir dela libera a vaga nova e o original continua", async () => {
    const s = await seed(undefined);
    const old = (await staffBook(s, at(10), { contactId: s.contacts[0], leadId: s.leadId })).appointmentIds[0];
    const proposal = (await propose(s, at(14), { rescheduleOfId: old })).appointmentId!;
    await cancelByClient(s, proposal);
    expect((await getAppt(proposal))!.status).toBe("cancelled");
    expect(await allocs(proposal)).toHaveLength(0);
    expect((await getAppt(old))!.status).toBe("scheduled");
    expect(await allocs(old)).toHaveLength(1);
    expect(await invariants(s)).toEqual([]);
  });
});
