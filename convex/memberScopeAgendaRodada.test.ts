/// <reference types="vite/client" />
/**
 * Carteira por responsável × Agenda v2 (rodada de melhorias): o que a rodada acrescentou na agenda respeita a carteira.
 *  - `listTodayAppointments`: o restrito vê só os próprios/os do seu recurso-pessoa/os da carteira;
 *  - `appointment_ai_booked` chega ao PROFISSIONAL restrito mesmo quando a conversa é de outra carteira (sem o id dela);
 *  - `appointment_changed_by_other` "saiu da sua agenda" chega ao profissional (o ato já tirou o horário dele);
 *  - aviso de pedido vencido: editor restrito não recebe a contagem da org;
 *  - prévia/resultado de fechamento: nome de cliente de outra carteira vira rótulo genérico (a ação continua permitida);
 *  - `resolveConflict` de agendamento invisível = "Conflito não encontrado".
 * `E` = editor restrito (agenda edit, número próprio), `P` = profissional restrito (view_own), `X` = dono do outro número.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { DEFAULT_PERMISSIONS } from "./lib/permissions";
import { undoBookingCore } from "./lib/schedBookingOps";
import { notifyProposalsExpired } from "./lib/schedApprovalNotify";
import { notificationTargetPath } from "./lib/notificationTargets";
import { OTHER_PORTFOLIO_CLIENT } from "./lib/schedExceptionOps";
import * as sched from "./scheduling";
import * as X from "./schedulingExceptions";
import * as reminders from "./schedulingReminders";
import { assertMatchesReturns } from "./lib/assertMatchesValidator.test-helper";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

const NOW = new Date("2026-06-12T12:00:00Z").getTime(); // sexta
const at = (h: number, m = 0, day = 15) => Date.UTC(2026, 5, day, h + 3, m); // segunda 15/06, São Paulo
const MON = "2026-06-15";
const WEEKDAYS = [1, 2, 3, 4, 5].map((weekday) => ({ weekday, startMin: 480, endMin: 1080 }));

let t: TestConvex<typeof schema>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  for (const level of ["log", "warn", "error", "info"] as const) vi.spyOn(console, level).mockImplementation(() => {});
  t = convexTest(schema, modules);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

type M = { userId: Id<"users">; memberId: Id<"teamMembers"> };
const as = (m: M) => t.withIdentity({ subject: `${m.userId}|s1` });

async function seed() {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Clínica", slug: `org-${Math.random().toString(36).slice(2)}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { scheduling: true, memberScope: true } }, createdAt: now, updatedAt: now,
    });
    const member = async (name: string, role: "admin" | "agent", agenda: "view_own" | "edit" | "manage") => {
      const userId = await ctx.db.insert("users", {});
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId, name, role, type: "human", status: "active",
        permissions: { ...DEFAULT_PERMISSIONS[role === "admin" ? "admin" : "agent"], agenda }, createdAt: now, updatedAt: now,
      });
      return { userId, memberId };
    };
    const admin = await member("Admin", "admin", "manage");
    const E = await member("Editora", "agent", "edit");
    const P = await member("Dra. Ana", "agent", "view_own");
    const X = await member("Dono do outro número", "agent", "edit");
    const PE = await member("Dr. Edu", "agent", "edit"); // profissional que TAMBÉM edita a agenda, restrito pela carteira
    const aiMemberId = await ctx.db.insert("teamMembers", { organizationId, name: "IA", role: "ai", type: "ai", status: "active", createdAt: now, updatedAt: now });
    const channel = (displayName: string, owner: Id<"teamMembers">) =>
      ctx.db.insert("channelConfigs", { organizationId, channel: "whatsapp", provider: "bridge", displayName, status: "active", ownerMemberIds: [owner], createdAt: now, updatedAt: now });
    const chE = await channel("Número da E", E.memberId);
    const chX = await channel("Número do X", X.memberId);
    const boardId = await ctx.db.insert("boards", { organizationId, name: "Funil", color: "#3b82f6", isDefault: true, order: 0, createdAt: now, updatedAt: now });
    const stageId = await ctx.db.insert("stages", { organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now });
    const client = async (firstName: string, channelConfigId: Id<"channelConfigs">) => {
      const contactId = await ctx.db.insert("contacts", { organizationId, firstName, tags: [], createdAt: now, updatedAt: now });
      const leadId = await ctx.db.insert("leads", {
        organizationId, title: `Lead ${firstName}`, contactId, channelConfigId, boardId, stageId, value: 0, currency: "BRL", priority: "low", temperature: "cold",
        tags: [], customFields: {}, conversationStatus: "active", lastActivityAt: now, createdAt: now, updatedAt: now,
      });
      const conversationId = await ctx.db.insert("conversations", { organizationId, leadId, channel: "whatsapp", channelConfigId, status: "active", messageCount: 0, createdAt: now, updatedAt: now });
      return { contactId, leadId, conversationId, firstName };
    };
    const cE = await client("SegredoDaE", chE);
    const cX = await client("SegredoDoX", chX);
    const res = (name: string, teamMemberId?: Id<"teamMembers">, sortOrder = 0) =>
      ctx.db.insert("schedResources", { organizationId, kind: "person", name, capacity: 1, weekly: WEEKDAYS, tags: [], sortOrder, active: true, ...(teamMemberId ? { teamMemberId } : {}), createdAt: now, updatedAt: now });
    const rP = await res("Dra. Ana", P.memberId, 0);
    const rOther = await res("Dr. Beto", undefined, 1);
    const rPE = await res("Dr. Edu", PE.memberId, 2);
    const serviceId = await ctx.db.insert("schedServices", {
      organizationId, name: "Corte", durationMin: 60, bufferBeforeMin: 0, bufferAfterMin: 0,
      requirements: [{ role: "Profissional", kind: "person", resourceIds: [rP, rOther, rPE] }], sortOrder: 0, active: true, createdAt: now, updatedAt: now,
    });
    await ctx.db.insert("schedSettings", { organizationId, ai: { book: "auto", autoAck: { by: admin.memberId, at: now }, firstVisitNeedsApproval: false }, updatedAt: now });
    return { organizationId, admin, E, P, PE, X, aiMemberId, cE, cX, rP, rOther, rPE, serviceId };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;

/** Insere um agendamento cru (a leitura é o que se mede). */
const insertAppt = (s: Seed, o: { hour: number; resource: Id<"schedResources">; client: { contactId: Id<"contacts">; leadId: Id<"leads">; conversationId: Id<"conversations">; firstName: string } }) =>
  t.run(async (ctx) => {
    const start = at(o.hour);
    return await ctx.db.insert("schedAppointments", {
      organizationId: s.organizationId, serviceId: s.serviceId, serviceName: "Corte", kind: "normal", startTime: start, endTime: start + 3_600_000,
      blockStart: start, blockEnd: start + 3_600_000, localDate: MON, status: "scheduled", origin: "staff",
      contactId: o.client.contactId, leadId: o.client.leadId, conversationId: o.client.conversationId, contactName: o.client.firstName,
      resources: [{ resourceId: o.resource, role: "Profissional", name: "x", allocated: true }], statusChangedAt: 1, createdAt: 1, updatedAt: 1,
    } as never);
  });

const notesOf = (m: M, type: string) =>
  t.run(async (ctx) => (await ctx.db.query("notifications").withIndex("by_member_and_read", (q) => q.eq("memberId", m.memberId)).collect()).filter((n) => n.type === type));
const bellOf = async (m: M, organizationId: Id<"organizations">) =>
  (await as(m).query(api.notifications.list, { organizationId, paginationOpts: { numItems: 50, cursor: null } })).page as Doc<"notifications">[];

describe("listTodayAppointments", () => {
  test("o restrito vê só o próprio recurso e a carteira dele; o admin vê tudo", async () => {
    const s = await seed();
    const aOther = await insertAppt(s, { hour: 9, resource: s.rOther, client: s.cX }); // de outra carteira, recurso de ninguém
    const aE = await insertAppt(s, { hour: 10, resource: s.rOther, client: s.cE }); // carteira da E
    const aP = await insertAppt(s, { hour: 11, resource: s.rP, client: s.cX }); // recurso da P (cliente de outra carteira)
    const today = (m: M) => as(m).query(api.scheduling.listTodayAppointments, { organizationId: s.organizationId, localDate: MON });
    const admin = await today(s.admin);
    assertMatchesReturns(admin, sched.listTodayAppointments);
    expect(admin.appointments.map((a) => a._id)).toEqual([aOther, aE, aP]);
    const e = await today(s.E);
    assertMatchesReturns(e, sched.listTodayAppointments);
    expect(e.appointments.map((a) => a._id)).toEqual([aE]);
    const p = await today(s.P);
    expect(p.appointments.map((a) => a._id)).toEqual([aP]);
    expect(JSON.stringify(e)).not.toContain("SegredoDoX");
  });
});

describe("appointment_ai_booked", () => {
  test("a IA marca num horário da P com conversa de outra carteira: a P recebe (sem o id da conversa), a E restrita não, o admin com a conversa", async () => {
    const s = await seed();
    const r = (await t.mutation(internal.schedulingMutations.internalBookAppointment, {
      organizationId: s.organizationId, serviceId: s.serviceId, startTime: at(10), contactId: s.cX.contactId, leadId: s.cX.leadId, conversationId: s.cX.conversationId,
      resourceIds: [s.rP], origin: "ai", initialStatus: "scheduled", actor: { type: "ai", memberId: s.aiMemberId, conversationId: s.cX.conversationId },
    } as never)) as { ok: boolean; status?: string; appointmentId?: Id<"schedAppointments"> };
    expect(r.status).toBe("scheduled");
    const forP = await notesOf(s.P, "appointment_ai_booked");
    expect(forP).toHaveLength(1);
    expect(forP[0].conversationId).toBeUndefined();
    expect(forP[0].data).toMatchObject({ appointmentId: r.appointmentId });
    expect(notificationTargetPath("appointment_ai_booked", { data: forP[0].data as Record<string, unknown> })).toBe(`/app/calendario?appt=${r.appointmentId}`);
    expect((await bellOf(s.P, s.organizationId)).filter((n) => n.type === "appointment_ai_booked")).toHaveLength(1);
    // Profissional que também edita a agenda e é restrito: recebe igual (sem o id da conversa que não vê).
    const x2 = await t.run(async (ctx) => {
      const lead = (await ctx.db.get(s.cX.leadId))!;
      const now = Date.now();
      const contactId = await ctx.db.insert("contacts", { organizationId: s.organizationId, firstName: "OutroDoX", tags: [], createdAt: now, updatedAt: now });
      const leadId = await ctx.db.insert("leads", { ...(({ _id, _creationTime, ...rest }) => rest)(lead), contactId });
      const conversationId = await ctx.db.insert("conversations", { organizationId: s.organizationId, leadId, channel: "whatsapp", channelConfigId: lead.channelConfigId, status: "active", messageCount: 0, createdAt: now, updatedAt: now });
      return { contactId, leadId, conversationId };
    });
    const r2 = (await t.mutation(internal.schedulingMutations.internalBookAppointment, {
      organizationId: s.organizationId, serviceId: s.serviceId, startTime: at(14), contactId: x2.contactId, leadId: x2.leadId, conversationId: x2.conversationId,
      resourceIds: [s.rPE], origin: "ai", initialStatus: "scheduled", actor: { type: "ai", memberId: s.aiMemberId, conversationId: x2.conversationId },
    } as never)) as { appointmentId?: Id<"schedAppointments"> };
    const forPE = (await notesOf(s.PE, "appointment_ai_booked")).filter((n) => (n.data as { appointmentId?: string }).appointmentId === r2.appointmentId);
    expect(forPE).toHaveLength(1);
    expect(forPE[0].conversationId).toBeUndefined();
    expect((await bellOf(s.PE, s.organizationId)).filter((n) => n.type === "appointment_ai_booked")).toHaveLength(1);
    // Editora restrita sem acesso à conversa do X: o aviso (com conversa) é descartado, como antes.
    expect(await notesOf(s.E, "appointment_ai_booked")).toHaveLength(0);
    // Admin: com o id da conversa.
    const forAdmin = (await notesOf(s.admin, "appointment_ai_booked")).filter((n) => (n.data as { appointmentId?: string }).appointmentId === r.appointmentId);
    expect(forAdmin).toHaveLength(1);
    expect(forAdmin[0].conversationId).toBe(s.cX.conversationId);
  });
});

describe("appointment_changed_by_other", () => {
  test("tirar o horário da P (troca de profissional) e cancelar: o aviso chega e aparece no sino, sem appointmentId", async () => {
    const s = await seed();
    const actor = { type: "human" as const, memberId: s.admin.memberId };
    const book = async (hour: number) =>
      (await t.mutation(internal.schedulingMutations.internalBookAppointment, {
        organizationId: s.organizationId, serviceId: s.serviceId, startTime: at(hour), contactId: s.cX.contactId, leadId: s.cX.leadId, resourceIds: [s.rP], origin: "staff", actor,
      } as never)) as { appointmentId: Id<"schedAppointments"> };
    const first = await book(10);
    const second = await book(14);
    // Marcado: a P vê (recurso próprio) e o aviso leva o appointmentId.
    expect((await bellOf(s.P, s.organizationId)).filter((n) => n.type === "appointment_changed_by_other")).toHaveLength(2);
    await t.mutation(internal.schedulingMutations.internalReassignResources, { organizationId: s.organizationId, appointmentId: first.appointmentId, actor, resourceIds: [s.rOther] } as never);
    await t.mutation(internal.schedulingMutations.internalCancelAppointment, { organizationId: s.organizationId, appointmentId: second.appointmentId, actor, byClass: "staff" } as never);
    const all = await notesOf(s.P, "appointment_changed_by_other");
    const gone = all.filter((n) => ["moved_out", "cancelled"].includes((n.data as { change?: string }).change ?? ""));
    expect(gone.map((n) => (n.data as { change: string }).change).sort()).toEqual(["cancelled", "moved_out"]);
    for (const n of gone) expect((n.data as Record<string, unknown>).appointmentId).toBeUndefined();
    // Sino: o "tirou da sua agenda" não some (o lead é de outra carteira e a P não está mais no horário).
    const bell = (await bellOf(s.P, s.organizationId)).filter((n) => n.type === "appointment_changed_by_other");
    expect(bell.filter((n) => (n.data as { change?: string }).change === "moved_out")).toHaveLength(1);
    expect(bell.filter((n) => (n.data as { change?: string }).change === "cancelled")).toHaveLength(1);
    expect(notificationTargetPath("appointment_changed_by_other", { data: gone[0].data as Record<string, unknown> })).toBe(`/app/calendario?data=${MON}`);
  });
});

describe("appointment_changed_by_other: desfazer e cancelar", () => {
  test("desfazer a marcação chega à P (undone, sem appointmentId); cancelar depois de a P sair do recurso não avisa nem quebra", async () => {
    const s = await seed();
    const actor = { type: "human" as const, memberId: s.admin.memberId };
    const book = async (hour: number) =>
      (await t.mutation(internal.schedulingMutations.internalBookAppointment, {
        organizationId: s.organizationId, serviceId: s.serviceId, startTime: at(hour), contactId: s.cX.contactId, leadId: s.cX.leadId, resourceIds: [s.rP], origin: "staff", actor,
      } as never)) as { appointmentId: Id<"schedAppointments"> };
    const a = await book(10);
    await t.run(async (ctx) => {
      const admin = (await ctx.db.get(s.admin.memberId))!;
      await undoBookingCore(ctx, { organizationId: s.organizationId, appointmentIds: [a.appointmentId], actor: { type: "human", member: admin, via: "app" } });
    });
    const undone = (await notesOf(s.P, "appointment_changed_by_other")).filter((n) => (n.data as { change?: string }).change === "undone");
    expect(undone).toHaveLength(1);
    expect((undone[0].data as Record<string, unknown>).appointmentId).toBeUndefined();
    expect((await bellOf(s.P, s.organizationId)).filter((n) => (n.data as { change?: string }).change === "undone")).toHaveLength(1);
    // A P já saiu do recurso (troca anterior): o cancelamento não tem a quem avisar por este tipo.
    const b = await book(14);
    await t.mutation(internal.schedulingMutations.internalReassignResources, { organizationId: s.organizationId, appointmentId: b.appointmentId, actor, resourceIds: [s.rOther] } as never);
    const before = (await notesOf(s.P, "appointment_changed_by_other")).length;
    await t.mutation(internal.schedulingMutations.internalCancelAppointment, { organizationId: s.organizationId, appointmentId: b.appointmentId, actor, byClass: "staff" } as never);
    expect((await notesOf(s.P, "appointment_changed_by_other")).length).toBe(before);
  });
});

describe("redação por permissão (app = REST)", () => {
  test("restrito com agenda edit vê preço e motivo/autor do fechamento; view_own restrito não", async () => {
    const s = await seed();
    await t.run(async (ctx) => {
      await ctx.db.insert("schedExceptions", { organizationId: s.organizationId, localDate: MON, mode: "closed", reason: "Reforma", source: "manual", createdBy: s.admin.memberId, createdAt: Date.now() });
      await ctx.db.patch(s.serviceId, { priceCents: 5000 });
    });
    const catalog = (m: M) => t.query(internal.schedulingRest.internalCatalog, { organizationId: s.organizationId, teamMemberId: m.memberId });
    expect((await catalog(s.E)).services[0]).toMatchObject({ priceCents: 5000 });
    expect("priceCents" in (await catalog(s.P)).services[0]).toBe(false);
    const day = (m: M) => as(m).query(api.scheduling.listAgendaDay, { organizationId: s.organizationId, localDate: MON });
    const eDay = await day(s.E);
    expect(eDay.exceptions[0]).toMatchObject({ reason: "Reforma", createdBy: s.admin.memberId });
    const pDay = await day(s.P);
    expect(pDay.exceptions).toHaveLength(1);
    expect("reason" in pDay.exceptions[0]).toBe(false);
    expect("createdBy" in pDay.exceptions[0]).toBe(false);
  });
});

describe("pedido vencido", () => {
  test("editor restrito recebe o texto sem número; quem vê tudo recebe a contagem", async () => {
    const s = await seed();
    await t.run(async (ctx) => {
      await notifyProposalsExpired(ctx, { organizationId: s.organizationId, count: 7, professionalIds: [s.P.memberId] });
    });
    const forAdmin = await notesOf(s.admin, "appointment_pending_approval");
    const forE = await notesOf(s.E, "appointment_pending_approval");
    const forP = await notesOf(s.P, "appointment_pending_approval");
    expect(JSON.stringify(forAdmin[0])).toContain("7");
    expect(forAdmin[0].data).toMatchObject({ expiredCount: 7 });
    expect(forE).toHaveLength(1);
    expect(JSON.stringify(forE[0].title + forE[0].body)).not.toMatch(/7/);
    expect((forE[0].data as Record<string, unknown>).expiredCount).toBeUndefined();
    expect(forE[0].title).toBe(forP[0].title);
  });
});

describe("fechamento de recurso (prévia)", () => {
  test("a E restrita vê o nome do cliente da carteira dela e o rótulo genérico nos demais; contagens iguais ao admin", async () => {
    const s = await seed();
    // Marcações de verdade (a prévia lê as alocações do recurso).
    const actor = { type: "human" as const, memberId: s.admin.memberId };
    for (const [hour, c] of [[9, s.cX], [10, s.cE]] as const) {
      await t.mutation(internal.schedulingMutations.internalBookAppointment, {
        organizationId: s.organizationId, serviceId: s.serviceId, startTime: at(hour), contactId: c.contactId, leadId: c.leadId, resourceIds: [s.rOther], origin: "staff", actor,
      } as never);
    }
    const args = { organizationId: s.organizationId, resourceId: s.rOther, fromLocalDate: MON };
    const adminPreview = await as(s.admin).mutation(api.schedulingExceptions.previewResourceClosure, args);
    const e = await as(s.E).mutation(api.schedulingExceptions.previewResourceClosure, args);
    assertMatchesReturns(e, X.previewResourceClosure);
    expect(e.affected).toBe(adminPreview.affected);
    expect(e.affected).toBe(2);
    expect(adminPreview.items.map((i) => i.contactName).sort()).toEqual(["SegredoDaE", "SegredoDoX"]);
    expect(e.items.map((i) => i.contactName).sort()).toEqual([OTHER_PORTFOLIO_CLIENT, "SegredoDaE"].sort());
    expect(JSON.stringify(e)).not.toContain("SegredoDoX");
  });
});

describe("resolveConflict", () => {
  test("conflito de agendamento invisível ao restrito = não encontrado; o visível resolve", async () => {
    const s = await seed();
    const hidden = await insertAppt(s, { hour: 9, resource: s.rOther, client: s.cX });
    const mine = await insertAppt(s, { hour: 10, resource: s.rOther, client: s.cE });
    const conflict = (appointmentId: Id<"schedAppointments">) =>
      t.run((ctx) => ctx.db.insert("schedConflicts", { organizationId: s.organizationId, appointmentId, kind: "resource_closed", status: "open", resourceId: s.rOther, localDate: MON, createdAt: Date.now() }));
    const cHidden = await conflict(hidden);
    const cMine = await conflict(mine);
    const manual = { type: "manual" as const, note: "tratado" };
    await expect(as(s.E).mutation(api.schedulingExceptions.resolveConflict, { organizationId: s.organizationId, conflictId: cHidden, action: manual })).rejects.toThrow("Conflito não encontrado");
    expect((await t.run((ctx) => ctx.db.get(cHidden)))?.status).toBe("open");
    await as(s.E).mutation(api.schedulingExceptions.resolveConflict, { organizationId: s.organizationId, conflictId: cMine, action: manual });
    expect((await t.run((ctx) => ctx.db.get(cMine)))?.status).not.toBe("open");
    // Quem vê tudo resolve o outro.
    await as(s.admin).mutation(api.schedulingExceptions.resolveConflict, { organizationId: s.organizationId, conflictId: cHidden, action: manual });
    expect((await t.run((ctx) => ctx.db.get(cHidden)))?.status).not.toBe("open");
  });
});

describe("lembrete ao cliente (item 9): linha do tempo", () => {
  test("o restrito só vê o lembrete de agendamento que vê (carteira); quem vê tudo vê os dois", async () => {
    const s = await seed();
    const hidden = await insertAppt(s, { hour: 9, resource: s.rOther, client: s.cX });
    const mine = await insertAppt(s, { hour: 10, resource: s.rOther, client: s.cE });
    for (const appointmentId of [hidden, mine]) {
      await t.run((ctx) =>
        ctx.db.insert("schedReminders", {
          organizationId: s.organizationId, appointmentId, kind: "day_before", dedupeKey: `a:${appointmentId}:day_before`,
          startTime: at(9), status: "sent", channel: "WhatsApp", createdAt: Date.now(),
        })
      );
    }
    const list = (m: M, appointmentId: Id<"schedAppointments">) => as(m).query(api.schedulingReminders.listForAppointment, { organizationId: s.organizationId, appointmentId });
    expect(await list(s.E, hidden)).toEqual([]);
    expect(await list(s.E, mine)).toHaveLength(1);
    expect(await list(s.admin, hidden)).toHaveLength(1);
    assertMatchesReturns(await list(s.E, mine), reminders.listForAppointment);
  });
});

describe("aviso ao cliente (#227): prévia, histórico e prévia do desfazer seguem a carteira", () => {
  test("a E restrita não vê o agendamento de cliente de outra carteira; vê o da carteira dela; o admin vê os dois", async () => {
    const s = await seed();
    const aOther = await insertAppt(s, { hour: 9, resource: s.rOther, client: s.cX });
    const aE = await insertAppt(s, { hour: 10, resource: s.rOther, client: s.cE });
    const reads = async (m: M, appointmentId: Id<"schedAppointments">) => ({
      plan: await as(m).query(api.schedulingCustomerNotices.getCustomerNoticePlan, { organizationId: s.organizationId, appointmentId, action: "cancel", now: NOW }),
      undo: await as(m).query(api.schedulingCustomerNotices.getUndoNoticeState, { organizationId: s.organizationId, appointmentId }),
      list: await as(m).query(api.schedulingCustomerNotices.listForAppointment, { organizationId: s.organizationId, appointmentId }),
    });
    expect(await reads(s.E, aOther)).toEqual({ plan: null, undo: null, list: [] });
    const own = await reads(s.E, aE);
    expect(own.plan).not.toBeNull();
    expect(own.undo).toEqual({});
    const adminOther = await reads(s.admin, aOther);
    expect(adminOther.plan).not.toBeNull();
    expect(adminOther.undo).toEqual({});
  });
});

describe("\"Abrir conversa\" (revisão do #258): `conversationId` só para quem abre a conversa", () => {
  test("a P vê o horário do próprio recurso de cliente de outra carteira: detalhe, grade, hoje e pendências sem `conversationId`; quem vê a conversa recebe", async () => {
    const s = await seed();
    const aP = await insertAppt(s, { hour: 11, resource: s.rP, client: s.cX }); // recurso da P, conversa da carteira do X
    const aE = await insertAppt(s, { hour: 10, resource: s.rOther, client: s.cE }); // carteira da E
    const pendP = await insertAppt(s, { hour: 14, resource: s.rP, client: s.cX });
    await t.run((ctx) => ctx.db.patch(pendP, { status: "pending_approval" }));

    const detail = (m: M, appointmentId: Id<"schedAppointments">) => as(m).query(api.scheduling.getAppointment, { appointmentId });
    const dP = await detail(s.P, aP);
    assertMatchesReturns(dP, sched.getAppointment);
    expect(dP?.appointment._id).toBe(aP);
    expect(dP?.appointment.conversationId).toBeUndefined();
    expect((await detail(s.admin, aP))?.appointment.conversationId).toBe(s.cX.conversationId);
    expect((await detail(s.E, aE))?.appointment.conversationId).toBe(s.cE.conversationId);

    const day = await as(s.P).query(api.scheduling.listAgendaDay, { organizationId: s.organizationId, localDate: MON });
    assertMatchesReturns(day, sched.listAgendaDay);
    expect(day.appointments.find((a) => a._id === aP)?.conversationId).toBeUndefined();
    const today = await as(s.P).query(api.scheduling.listTodayAppointments, { organizationId: s.organizationId, localDate: MON });
    expect(today.appointments.find((a) => a._id === aP)?.conversationId).toBeUndefined();
    const pending = await as(s.P).query(api.scheduling.listPending, { organizationId: s.organizationId, now: NOW });
    assertMatchesReturns(pending, sched.listPending);
    expect(pending.approvals.map((a) => [a._id, a.conversationId])).toEqual([[pendP, undefined]]);
    const adminPending = await as(s.admin).query(api.scheduling.listPending, { organizationId: s.organizationId, now: NOW });
    expect(adminPending.approvals.map((a) => a.conversationId)).toEqual([s.cX.conversationId]);
  });

  test("sem `inbox` (nível none), mesmo quem vê a org inteira não recebe `conversationId`", async () => {
    const s = await seed();
    const aE = await insertAppt(s, { hour: 10, resource: s.rOther, client: s.cE });
    const noInbox = await t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", {});
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId: s.organizationId, userId, name: "Recepção", role: "admin", type: "human", status: "active",
        permissions: { ...DEFAULT_PERMISSIONS.admin, inbox: "none" }, createdAt: NOW, updatedAt: NOW,
      });
      return { userId, memberId };
    });
    const d = await as(noInbox).query(api.scheduling.getAppointment, { appointmentId: aE });
    expect(d?.appointment._id).toBe(aE);
    expect(d?.appointment.conversationId).toBeUndefined();
    // Relacionados do contato (`relatedAppointments`): o mesmo corte; o admin com `inbox` recebe.
    const rel = await as(noInbox).query(api.scheduling.listForContact, { contactId: s.cE.contactId, now: NOW });
    expect(rel.upcoming.map((a) => [a._id, a.conversationId])).toEqual([[aE, undefined]]);
    const relAdmin = await as(s.admin).query(api.scheduling.listForContact, { contactId: s.cE.contactId, now: NOW });
    expect(relAdmin.upcoming.map((a) => a.conversationId)).toEqual([s.cE.conversationId]);
  });

  test("lista do período (`listAppointmentsFor`): a P recebe o horário do próprio recurso sem `conversationId`", async () => {
    const s = await seed();
    const aP = await insertAppt(s, { hour: 11, resource: s.rP, client: s.cX });
    const list = (m: M) => as(m).query(api.scheduling.listAgendaAppointments, { organizationId: s.organizationId, fromLocalDate: MON, toLocalDate: MON });
    const p = await list(s.P);
    assertMatchesReturns(p, sched.listAgendaAppointments);
    expect(p.appointments.map((a) => [a._id, a.conversationId])).toEqual([[aP, undefined]]);
    expect((await list(s.admin)).appointments.map((a) => a.conversationId)).toEqual([s.cX.conversationId]);
  });
});
