/// <reference types="vite/client" />
/**
 * Agenda v2, ciclo de vida do motor de reserva:
 *  - 12a: serviço ARQUIVADO depois da marcação. A equipe remarca, troca recurso, desfaz e BUSCA horário para
 *    remarcar com a definição atual do serviço arquivado; marcar NOVO continua recusado para todos; IA e link não
 *    remarcam (resposta genérica).
 *  - 12b: excluir o CONTATO cancela pela porta o que ainda ocuparia a agenda (vaga solta, conflito fechado,
 *    `appointment.cancelled` uma vez, sem mensagem a cliente) e só depois zera os dados pessoais; excluir só o LEAD
 *    não cancela. A cascata roda em lotes e é idempotente.
 * O `convex-test` não valida `returns` (`assertMatchesReturns`) nem simula concorrência.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import * as M from "./schedulingMutations";
import * as sched from "./scheduling";
import { assertMatchesReturns } from "./lib/assertMatchesValidator.test-helper";
import { SERVICE_ARCHIVED_MESSAGE } from "./lib/schedBookingOps";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

const NOW = new Date("2026-06-12T12:00:00Z").getTime(); // sexta, 09:00 em São Paulo
/** Instante de `h:m` (São Paulo, UTC-3) do dia `day` de junho/2026 (15 = segunda-feira). */
const at = (h: number, m = 0, day = 15) => Date.UTC(2026, 5, day, h + 3, m);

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
type Kind = "person" | "room" | "equipment";

async function seedOrg() {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Clínica Ciclo",
      slug: `org-${Math.random().toString(36).slice(2)}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { scheduling: true } },
      createdAt: now,
      updatedAt: now,
    });
    const adminUser = await ctx.db.insert("users", {});
    const adminId = await ctx.db.insert("teamMembers", { organizationId, userId: adminUser, name: "Admin", role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now });
    const aiMemberId = await ctx.db.insert("teamMembers", { organizationId, name: "IA", role: "ai", type: "ai", status: "active", createdAt: now, updatedAt: now });
    const boardId = await ctx.db.insert("boards", { organizationId, name: "Funil", color: "#3b82f6", isDefault: true, order: 0, createdAt: now, updatedAt: now });
    const stageId = await ctx.db.insert("stages", { organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now });
    const mkContact = (firstName: string) => ctx.db.insert("contacts", { organizationId, firstName, lastName: "Teste", tags: [], createdAt: now, updatedAt: now });
    const contacts = [await mkContact("Ana"), await mkContact("Bia"), await mkContact("Caio")];
    const leadId = await ctx.db.insert("leads", {
      organizationId, title: "Lead Ana", contactId: contacts[0], boardId, stageId, value: 0, currency: "BRL",
      priority: "medium", temperature: "warm", tags: [], customFields: {}, conversationStatus: "active", lastActivityAt: now, createdAt: now, updatedAt: now,
    });
    const conversationId = await ctx.db.insert("conversations", { organizationId, leadId, channel: "whatsapp", status: "active", messageCount: 0, createdAt: now, updatedAt: now });
    const mkResource = (name: string, kind: Kind, capacity: number, sortOrder: number) =>
      ctx.db.insert("schedResources", { organizationId, kind, name, capacity, weekly: WEEKDAYS, tags: [], sortOrder, active: true, createdAt: now, updatedAt: now });
    const p1 = await mkResource("Profissional Um", "person", 1, 0);
    const p2 = await mkResource("Profissional Dois", "person", 1, 1);
    const sala1 = await mkResource("Sala Um", "room", 1, 2);
    const sala2 = await mkResource("Sala Dois", "room", 1, 3);
    const dupla = await mkResource("Sala Dupla", "room", 2, 4);
    const mkService = (name: string, requirements: Doc<"schedServices">["requirements"]) =>
      ctx.db.insert("schedServices", { organizationId, name, durationMin: 60, bufferBeforeMin: 0, bufferAfterMin: 0, requirements, sortOrder: 0, active: true, createdAt: now, updatedAt: now });
    const services = {
      solo: await mkService("Consulta", [{ role: "Profissional", kind: "person", resourceIds: [p1] }]),
      sessao: await mkService("Sessão", [{ role: "Terapeuta", kind: "person" }, { role: "Sala", kind: "room", resourceIds: [sala1, sala2] }]),
      dupla: await mkService("Massagem casal", [{ role: "Sala", kind: "room", resourceIds: [dupla] }]),
    };
    return { organizationId, adminUser, adminId, aiMemberId, boardId, stageId, contacts, leadId, conversationId, resources: { p1, p2, sala1, sala2, dupla }, services };
  });
}
type Seed = Awaited<ReturnType<typeof seedOrg>>;

const asAdmin = (s: Seed) => t.withIdentity({ subject: `${s.adminUser}|s1` });
const book = (s: Seed, service: keyof Seed["services"], start: number, extra: Record<string, unknown> = {}) =>
  asAdmin(s).mutation(api.schedulingMutations.bookAppointment, { organizationId: s.organizationId, serviceId: s.services[service], startTime: start, contactId: s.contacts[0], ...extra } as never);
const archive = (s: Seed, service: keyof Seed["services"]) =>
  asAdmin(s).mutation(api.schedulingConfig.archiveService, { organizationId: s.organizationId, serviceId: s.services[service], acceptFuture: true });
const aiActor = (s: Seed) => ({ type: "ai" as const, memberId: s.aiMemberId, conversationId: s.conversationId });
const appointmentOf = (id: Id<"schedAppointments">) => t.run((ctx) => ctx.db.get(id));
const allocationsOf = (appointmentId: Id<"schedAppointments">) =>
  t.run((ctx) => ctx.db.query("schedAllocations").withIndex("by_appointment", (q) => q.eq("appointmentId", appointmentId)).collect());
const seedWebhook = (s: Seed) =>
  t.run((ctx) => ctx.db.insert("webhooks", { organizationId: s.organizationId, name: "h", url: "https://example.test/h", events: ["*"], secret: "segredo-de-teste", isActive: true, createdAt: NOW }));
/** Eventos de webhook agendados (sem drenar: o disparo é uma action de rede). */
const scheduledEvents = () =>
  t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).map((f) => (f.args[0] as { event?: string } | undefined)?.event).filter((e): e is string => !!e));
const auditsOf = (id: Id<"schedAppointments">) =>
  t.run((ctx) => ctx.db.query("auditLogs").withIndex("by_entity", (q) => q.eq("entityType", "schedAppointment").eq("entityId", id)).collect());

/** Dados de um `ConvexError` (`sched_rules`): o `convex-test` entrega `data` como string JSON. */
async function rulesError(p: Promise<unknown>): Promise<{ code: string; violations: Array<{ code: string; message: string; detail?: Record<string, unknown> }> }> {
  try {
    await p;
  } catch (e) {
    let data = (e as { data?: unknown }).data;
    if (typeof data === "string") {
      try {
        data = JSON.parse(data);
      } catch {
        /* texto simples */
      }
    }
    if (typeof data === "object" && data !== null) return data as never;
    throw e;
  }
  throw new Error("esperava um erro sched_rules, mas a chamada passou");
}

// ---------------------------------------------------------------------------
// 12a — serviço arquivado
// ---------------------------------------------------------------------------

describe("serviço arquivado depois da marcação (12a)", () => {
  test("a equipe remarca o agendamento existente (prévia e gravação) com a definição do serviço arquivado", async () => {
    const s = await seedOrg();
    const old = (await book(s, "solo", at(10))).appointmentIds[0];
    expect(await archive(s, "solo")).toMatchObject({ changed: true });

    const preview = await asAdmin(s).mutation(api.schedulingMutations.previewBooking, {
      organizationId: s.organizationId, serviceId: s.services.solo, startTime: at(14), rescheduleAppointmentId: old,
    });
    assertMatchesReturns(preview, M.previewBooking);
    expect(preview).toMatchObject({ ok: true });

    const res = await asAdmin(s).mutation(api.schedulingMutations.rescheduleAppointment, { organizationId: s.organizationId, appointmentId: old, startTime: at(14) });
    assertMatchesReturns(res, M.rescheduleAppointment);
    const [o, n] = [(await appointmentOf(old))!, (await appointmentOf(res.appointmentId))!];
    expect(o).toMatchObject({ status: "rescheduled", rescheduledToId: res.appointmentId });
    expect(n).toMatchObject({ status: "scheduled", serviceId: s.services.solo, startTime: at(14), endTime: at(15) });
    expect(await allocationsOf(old)).toHaveLength(0);
    expect(await allocationsOf(res.appointmentId)).toHaveLength(1);

    // Desfazer a remarcação recém-feita também funciona com o serviço arquivado (o antigo volta pela capacidade).
    const undone = await asAdmin(s).mutation(api.schedulingMutations.undoBooking, { organizationId: s.organizationId, appointmentIds: [res.appointmentId] });
    assertMatchesReturns(undone, M.undoBooking);
    expect(undone).toEqual({ undoneIds: [res.appointmentId], restoredIds: [old] });
    expect((await appointmentOf(old))!.status).toBe("scheduled");
  });

  test("a equipe troca a sala do agendamento existente; REST/sistema da equipe (internal) também", async () => {
    const s = await seedOrg();
    const id = (await book(s, "sessao", at(10), { resourceIds: [s.resources.p1, s.resources.sala1] })).appointmentIds[0];
    await archive(s, "sessao");
    expect(
      await asAdmin(s).mutation(api.schedulingMutations.reassignResources, { organizationId: s.organizationId, appointmentId: id, resourceIds: [s.resources.p1, s.resources.sala2] })
    ).toBeNull();
    expect((await allocationsOf(id)).map((r) => r.resourceId).sort()).toEqual([s.resources.p1, s.resources.sala2].sort());

    const viaApi = await t.mutation(internal.schedulingMutations.internalReassignResources, {
      organizationId: s.organizationId, appointmentId: id, actor: { type: "human", memberId: s.adminId, via: "rest" }, resourceIds: [s.resources.p2, s.resources.sala1],
    });
    assertMatchesReturns(viaApi, M.internalReassignResources);
    expect(viaApi).toMatchObject({ ok: true });
  });

  test("marcar NOVO com serviço arquivado continua recusado: equipe com mensagem própria, IA com a genérica", async () => {
    const s = await seedOrg();
    await archive(s, "solo");
    const err = await rulesError(book(s, "solo", at(10)));
    expect(err.code).toBe("sched_rules");
    expect(err.violations[0]).toMatchObject({ code: "WRONG_ORG_OR_INACTIVE", message: SERVICE_ARCHIVED_MESSAGE, detail: { entity: "service", archived: true } });

    const ai = await t.mutation(internal.schedulingMutations.internalBookAppointment, {
      organizationId: s.organizationId, serviceId: s.services.solo, startTime: at(10), contactId: s.contacts[0], actor: aiActor(s), origin: "ai",
    });
    assertMatchesReturns(ai, M.internalBookAppointment);
    expect(ai.ok).toBe(false);
    expect(JSON.stringify(ai.violations)).not.toMatch(/arquivad/);
  });

  test("IA não remarca agendamento de serviço arquivado (proposta e remarcação direta: resposta genérica)", async () => {
    const s = await seedOrg();
    const old = (await book(s, "solo", at(10), { leadId: s.leadId })).appointmentIds[0];
    await archive(s, "solo");
    const proposal = await t.mutation(internal.schedulingMutations.internalBookAppointment, {
      organizationId: s.organizationId, serviceId: s.services.solo, startTime: at(14), contactId: s.contacts[0], actor: aiActor(s), origin: "ai", rescheduleOfId: old,
    });
    assertMatchesReturns(proposal, M.internalBookAppointment);
    expect(proposal.ok).toBe(false);
    expect(JSON.stringify(proposal.violations)).not.toMatch(/arquivad/);

    // Com a remarcação automática ligada (aceite dado), a IA passa da política e cai na mesma recusa genérica.
    await t.run((ctx) =>
      ctx.db.insert("schedSettings", { organizationId: s.organizationId, ai: { reschedule: "auto", autoAck: { by: s.adminId, at: NOW } }, updatedAt: NOW } as never)
    );
    const direct = await t.mutation(internal.schedulingMutations.internalRescheduleAppointment, {
      organizationId: s.organizationId, appointmentId: old, actor: aiActor(s), startTime: at(14),
    });
    assertMatchesReturns(direct, M.internalRescheduleAppointment);
    expect(direct.ok).toBe(false);
    expect(JSON.stringify(direct.violations)).not.toMatch(/arquivad/);
    expect((await appointmentOf(old))!.status).toBe("scheduled");
  });

  test("busca de horários para REMARCAR acha horário do serviço arquivado; sem remarcação ou para a IA, não", async () => {
    const s = await seedOrg();
    const old = (await book(s, "solo", at(10))).appointmentIds[0];
    await archive(s, "solo");
    const base = { organizationId: s.organizationId, serviceId: s.services.solo, fromLocalDate: "2026-06-15", now: NOW, limit: 10 };
    const forReschedule = await asAdmin(s).query(api.scheduling.findSlots, { ...base, rescheduleAppointmentId: old });
    assertMatchesReturns(forReschedule, sched.findSlots);
    expect(forReschedule.reason).toBe("ok");
    expect(forReschedule.slots.length).toBeGreaterThan(0);
    // O próprio horário não conta como ocupado (o das 10h aparece).
    expect(forReschedule.slots.some((x) => x.startTime === at(10))).toBe(true);

    const fresh = await asAdmin(s).query(api.scheduling.findSlots, base);
    assertMatchesReturns(fresh, sched.findSlots);
    expect(fresh).toMatchObject({ slots: [], reason: "service_unavailable" });

    const forAi = await asAdmin(s).query(api.scheduling.findSlots, { ...base, rescheduleAppointmentId: old, audience: "ai" });
    expect(forAi).toMatchObject({ slots: [], reason: "service_unavailable" });

    // O id de remarcação de OUTRO serviço não destrava o arquivado.
    const other = (await book(s, "dupla", at(10), { contactId: s.contacts[2] })).appointmentIds[0];
    const mismatched = await asAdmin(s).query(api.scheduling.findSlots, { ...base, rescheduleAppointmentId: other });
    expect(mismatched).toMatchObject({ slots: [], reason: "service_unavailable" });
  });

  test("recurso arquivado mantém a mensagem de recurso (não a de serviço arquivado)", async () => {
    const s = await seedOrg();
    const id = (await book(s, "sessao", at(10), { resourceIds: [s.resources.p1, s.resources.sala1] })).appointmentIds[0];
    await t.run((ctx) => ctx.db.patch(s.resources.sala2, { active: false }));
    const err = await rulesError(
      asAdmin(s).mutation(api.schedulingMutations.reassignResources, { organizationId: s.organizationId, appointmentId: id, resourceIds: [s.resources.p1, s.resources.sala2] })
    );
    expect(err.violations[0].message).toMatch(/recurso está inativo/);
    expect(err.violations[0].message).not.toBe(SERVICE_ARCHIVED_MESSAGE);
  });
});

// ---------------------------------------------------------------------------
// 12b — excluir contato / lead
// ---------------------------------------------------------------------------

const cascade = (s: Seed, contactIds: Id<"contacts">[], leadIds: Id<"leads">[] = []) =>
  t.mutation(internal.leads.internalCascadeDeleteLeads, { organizationId: s.organizationId, leadIds, contactIds });

/** Apaga o contato (sem lead) pela mutation da tela; a cascata agendada fica pendente (o teste a roda à mão). */
const deleteContact = (s: Seed, contactId: Id<"contacts">) => asAdmin(s).mutation(api.contacts.deleteContact, { contactId });

async function insertPast(s: Seed, contactId: Id<"contacts">) {
  return await t.run((ctx) =>
    ctx.db.insert("schedAppointments", {
      organizationId: s.organizationId, serviceId: s.services.solo, serviceName: "Consulta", kind: "normal",
      startTime: at(10, 0, 8), endTime: at(11, 0, 8), blockStart: at(10, 0, 8), blockEnd: at(11, 0, 8), localDate: "2026-06-08",
      status: "completed", origin: "staff", contactId, contactName: "Bia Teste", notes: "nota antiga",
      resources: [{ resourceId: s.resources.p1, role: "Profissional", name: "Profissional Um", allocated: true }],
      statusChangedAt: NOW, createdAt: NOW, updatedAt: NOW,
    })
  );
}

describe("excluir o contato cancela o futuro ativo (12b)", () => {
  test("futuro cancelado pela porta, vaga reaproveitável, webhook uma vez, dados pessoais zerados, passado intacto, idempotente", async () => {
    const s = await seedOrg();
    const bia = s.contacts[1];
    const future = (await book(s, "solo", at(10), { contactId: bia, notes: "alergia" })).appointmentIds[0];
    const past = await insertPast(s, bia);
    await seedWebhook(s);
    await deleteContact(s, bia);
    await cascade(s, [bia]);

    const f = (await appointmentOf(future))!;
    expect(f).toMatchObject({ status: "cancelled", cancelledByClass: "system", cancelledFromStatus: "scheduled" });
    expect(f.contactId).toBeUndefined();
    expect(f.contactName).toBeUndefined();
    expect(f.notes).toBeUndefined();
    expect(f.cancelReason).toBeUndefined();
    expect(await allocationsOf(future)).toHaveLength(0);
    const audits = await auditsOf(future);
    const cancelAudit = audits.find((a) => a.metadata?.reasonCode === "contact_deleted");
    expect(cancelAudit).toMatchObject({ actorType: "system", metadata: { statusChange: true, byClass: "system" } });
    expect(cancelAudit!.description).toMatch(/cliente excluído/);
    expect((await scheduledEvents()).filter((e) => e === "appointment.cancelled")).toHaveLength(1);
    // O webhook do cancelamento por contato excluído não leva o id do contato que está sendo apagado.
    const payloads = await t.run(async (ctx) =>
      (await ctx.db.system.query("_scheduled_functions").collect()).map((f) => f.args[0] as { event?: string; payload?: Record<string, unknown> }).filter((a) => a?.event === "appointment.cancelled")
    );
    expect(payloads[0].payload!.appointmentId).toBe(future);
    expect(payloads[0].payload!.contactId).toBeUndefined();

    const p = (await appointmentOf(past))!;
    expect(p.status).toBe("completed");
    expect(p.contactId).toBeUndefined();
    expect(p.contactName).toBeUndefined();
    expect(p.notes).toBeUndefined();

    // A vaga das 10h (profissional único, capacidade 1) volta a servir para outro cliente.
    const other = await book(s, "solo", at(10), { contactId: s.contacts[2] });
    assertMatchesReturns(other, M.bookAppointment);
    expect(other).toMatchObject({ created: true });

    // Reexecutar a cascata não cancela de novo nem emite outro webhook.
    const auditCount = audits.length;
    await cascade(s, [bia]);
    expect((await scheduledEvents()).filter((e) => e === "appointment.cancelled")).toHaveLength(1);
    expect(await auditsOf(future)).toHaveLength(auditCount);

    // O cancelamento por cliente excluído não se desfaz (reativaria um horário sem cliente).
    await expect(
      asAdmin(s).mutation(api.schedulingMutations.undoAppointmentStatus, { organizationId: s.organizationId, appointmentId: future })
    ).rejects.toThrow(/cliente foi excluído/);
  });

  test("excluir só o LEAD não cancela: o contato continua e o horário segue dele", async () => {
    const s = await seedOrg();
    const id = (await book(s, "solo", at(10), { leadId: s.leadId })).appointmentIds[0];
    await asAdmin(s).mutation(api.leads.deleteLead, { leadId: s.leadId });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const a = (await appointmentOf(id))!;
    expect(a.status).toBe("scheduled");
    expect(a.leadId).toBeUndefined();
    expect(a.contactId).toBe(s.contacts[0]);
    expect(a.contactName).toBe("Ana Teste");
    expect(await allocationsOf(id)).toHaveLength(1);
  });

  test("excluir lead + contato (scheduler drenado): futuro e proposta de remarcação pendente saem; conflito aberto fecha", async () => {
    const s = await seedOrg();
    const old = (await book(s, "solo", at(10), { leadId: s.leadId })).appointmentIds[0];
    const proposal = await t.mutation(internal.schedulingMutations.internalBookAppointment, {
      organizationId: s.organizationId, serviceId: s.services.solo, startTime: at(14), contactId: s.contacts[0], actor: aiActor(s), origin: "ai", rescheduleOfId: old,
    });
    expect(proposal).toMatchObject({ ok: true, status: "pending_approval" });
    const conflictId = await t.run((ctx) =>
      ctx.db.insert("schedConflicts", { organizationId: s.organizationId, appointmentId: old, kind: "resource_closed", status: "open", resourceId: s.resources.p1, localDate: "2026-06-15", createdAt: NOW })
    );
    await asAdmin(s).mutation(api.leads.deleteLead, { leadId: s.leadId, deleteContact: true });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    for (const id of [old, proposal.appointmentId!]) {
      const a = (await appointmentOf(id))!;
      expect(a.status).toBe("cancelled");
      expect(a.contactId).toBeUndefined();
      expect(a.leadId).toBeUndefined();
      expect(await allocationsOf(id)).toHaveLength(0);
    }
    expect(await t.run((ctx) => ctx.db.get(conflictId))).toMatchObject({ status: "resolved", resolution: "cancelled" });
  });

  test("grupo: titular excluído cancela os acompanhantes (sem contato próprio) e apaga o nome deles", async () => {
    const s = await seedOrg();
    const bia = s.contacts[1];
    const res = await book(s, "dupla", at(10), { contactId: bia, companions: [{ guestName: "Carla Acompanhante" }] });
    expect(res.appointmentIds).toHaveLength(2);
    await seedWebhook(s);
    await deleteContact(s, bia);
    await cascade(s, [bia]);
    for (const id of res.appointmentIds) {
      const a = (await appointmentOf(id))!;
      expect(a.status).toBe("cancelled");
      expect(a.guestName).toBeUndefined();
      expect(a.contactId).toBeUndefined();
      expect(await allocationsOf(id)).toHaveLength(0);
    }
    expect((await scheduledEvents()).filter((e) => e === "appointment.cancelled")).toHaveLength(2);
  });

  test("módulo desligado não trava a exclusão: cancela do mesmo jeito", async () => {
    const s = await seedOrg();
    const bia = s.contacts[1];
    const id = (await book(s, "solo", at(10), { contactId: bia })).appointmentIds[0];
    await t.run(async (ctx) => {
      const org = (await ctx.db.get(s.organizationId))!;
      await ctx.db.patch(s.organizationId, { settings: { ...org.settings, modules: { scheduling: false } } });
    });
    await deleteContact(s, bia);
    await cascade(s, [bia]);
    expect((await appointmentOf(id))!.status).toBe("cancelled");
    expect(await allocationsOf(id)).toHaveLength(0);
  });

  test("muitos futuros: a cascata cancela em lotes (re-agenda) e termina tudo, sem cancelar duas vezes", async () => {
    const s = await seedOrg();
    const bia = s.contacts[1];
    const ids: Id<"schedAppointments">[] = [];
    for (let day = 15; day <= 19; day++) {
      for (let h = 8; h < 13; h++) ids.push((await book(s, "solo", at(h, 0, day), { contactId: bia })).appointmentIds[0]);
    }
    expect(ids).toHaveLength(25);
    await deleteContact(s, bia);
    await cascade(s, [bia]);
    const afterFirst = await Promise.all(ids.map(appointmentOf));
    const cancelledFirst = afterFirst.filter((a) => a!.status === "cancelled").length;
    expect(cancelledFirst).toBeGreaterThan(0);
    expect(cancelledFirst).toBeLessThan(25); // orçamento de escritas: o resto fica para o próximo lote
    // Quem ainda não foi tratado segue com o vínculo (o lote seguinte o encontra pelo índice do contato).
    expect(afterFirst.filter((a) => a!.status === "scheduled").every((a) => a!.contactId === bia)).toBe(true);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const final = await Promise.all(ids.map(appointmentOf));
    expect(final.every((a) => a!.status === "cancelled" && a!.contactId === undefined)).toBe(true);
    for (const id of ids) expect((await auditsOf(id)).filter((a) => a.metadata?.reasonCode === "contact_deleted")).toHaveLength(1);
  });

  test("grupo com o TITULAR remarcado sozinho: o acompanhante no horário antigo também é cancelado e perde o nome", async () => {
    const s = await seedOrg();
    const bia = s.contacts[1];
    const [titular, companion] = (await book(s, "dupla", at(10), { contactId: bia, companions: [{ guestName: "Carla Acompanhante" }] })).appointmentIds;
    const moved = await asAdmin(s).mutation(api.schedulingMutations.rescheduleAppointment, { organizationId: s.organizationId, appointmentId: titular, startTime: at(15) });
    await deleteContact(s, bia);
    await cascade(s, [bia]);
    const c = (await appointmentOf(companion))!;
    expect(c.status).toBe("cancelled");
    expect(c.guestName).toBeUndefined();
    expect(await allocationsOf(companion)).toHaveLength(0);
    expect((await appointmentOf(moved.appointmentId))!.status).toBe("cancelled");
    expect(await allocationsOf(moved.appointmentId)).toHaveLength(0);
  });

  test("grupo com o ACOMPANHANTE remarcado sozinho: o novo horário dele é cancelado e perde o nome", async () => {
    const s = await seedOrg();
    const bia = s.contacts[1];
    const [titular, companion] = (await book(s, "dupla", at(10), { contactId: bia, companions: [{ guestName: "Carla Acompanhante" }] })).appointmentIds;
    const moved = await asAdmin(s).mutation(api.schedulingMutations.rescheduleAppointment, { organizationId: s.organizationId, appointmentId: companion, startTime: at(15) });
    expect((await appointmentOf(moved.appointmentId))!.guestName).toBe("Carla Acompanhante");
    await deleteContact(s, bia);
    await cascade(s, [bia]);
    const c = (await appointmentOf(moved.appointmentId))!;
    expect(c.status).toBe("cancelled");
    expect(c.guestName).toBeUndefined();
    expect(await allocationsOf(moved.appointmentId)).toHaveLength(0);
    expect((await appointmentOf(companion))!.guestName).toBeUndefined(); // o antigo (rescheduled) também perde o nome
    expect((await appointmentOf(titular))!.status).toBe("cancelled");
  });

  test("atendimento que já começou fica como histórico anônimo; o pedido pendente é cancelado sempre", async () => {
    const s = await seedOrg();
    const bia = s.contacts[1];
    const ids = await t.run(async (ctx) => {
      const base = {
        organizationId: s.organizationId, serviceId: s.services.solo, serviceName: "Consulta", kind: "normal" as const, localDate: "2026-06-12",
        origin: "staff" as const, contactId: bia, contactName: "Bia Teste",
        resources: [{ resourceId: s.resources.p1, role: "Profissional", name: "Profissional Um", allocated: true }],
        statusChangedAt: NOW, createdAt: NOW, updatedAt: NOW,
      };
      const startedAt = NOW - 30 * 60_000;
      const started = await ctx.db.insert("schedAppointments", { ...base, status: "confirmed", startTime: startedAt, endTime: NOW + 30 * 60_000, blockStart: startedAt, blockEnd: NOW + 30 * 60_000 });
      const oldPending = await ctx.db.insert("schedAppointments", { ...base, status: "pending_approval", startTime: NOW - 86_400_000, endTime: NOW - 82_800_000, blockStart: NOW - 86_400_000, blockEnd: NOW - 82_800_000 });
      return { started, oldPending };
    });
    await deleteContact(s, bia);
    await cascade(s, [bia]);
    const started = (await appointmentOf(ids.started))!;
    expect(started.status).toBe("confirmed");
    expect(started.contactId).toBeUndefined();
    expect(started.contactName).toBeUndefined();
    expect((await appointmentOf(ids.oldPending))!.status).toBe("cancelled");
  });

  test("titular histórico (em atendimento) não é cancelado, mas os acompanhantes perdem nome e nota", async () => {
    const s = await seedOrg();
    const bia = s.contacts[1];
    const ids = await t.run(async (ctx) => {
      const startedAt = NOW - 10 * 60_000;
      const base = {
        organizationId: s.organizationId, serviceId: s.services.dupla, serviceName: "Massagem casal", kind: "normal" as const, localDate: "2026-06-12",
        origin: "staff" as const, status: "checked_in" as const, partyKey: "party:teste", startTime: startedAt, endTime: startedAt + 3_600_000,
        blockStart: startedAt, blockEnd: startedAt + 3_600_000, resources: [{ resourceId: s.resources.dupla, role: "Sala", name: "Sala Dupla", allocated: true }],
        statusChangedAt: NOW, createdAt: NOW, updatedAt: NOW,
      };
      const titular = await ctx.db.insert("schedAppointments", { ...base, contactId: bia, contactName: "Bia Teste" });
      const companion = await ctx.db.insert("schedAppointments", { ...base, guestName: "Carla Acompanhante", notes: "alergia" });
      return { titular, companion };
    });
    await deleteContact(s, bia);
    await cascade(s, [bia]);
    const c = (await appointmentOf(ids.companion))!;
    expect(c.status).toBe("checked_in");
    expect(c.guestName).toBeUndefined();
    expect(c.notes).toBeUndefined();
    expect((await appointmentOf(ids.titular))!.status).toBe("checked_in");
  });
});
