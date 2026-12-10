/// <reference types="vite/client" />
/**
 * Agenda v2, rodada de ACERTOS (fluxo): pontas que a verificação final e o teste ao vivo deixaram.
 *  1. entrega falhada aparece no horário (`delivery`) e o desfazer não trata como "cliente avisado";
 *  2. pedido que vence PELO PRAZO avisa o cliente (caso opcional `customerNotices.expired`); recusar um vencido não avisa;
 *  3. interruptor único `AGENDA_CUSTOMER_MESSAGES_DISABLED` (aviso; o lembrete está em `schedReminder.test.ts`);
 *  6. detalhe devolve o grupo (tamanho + irmãos visíveis);
 *  7. aviso de pedido de aprovação com o primeiro nome (só para quem vê o cliente) e resolvido quando o pedido sai da fila;
 *  8. fila de pedidos em ordem cronológica (vencidos no fim) e grupo com a titular primeiro.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { identityOf, seedAgenda } from "./lib/schedTestSeed.test-helper";
import { assertMatchesReturns } from "./lib/assertMatchesValidator.test-helper";
import { bookPartyCore } from "./lib/schedBookingOps";
import { buildCustomerNoticeText, classifyStaffAct, resolveCustomerNotices } from "./lib/schedCustomerNotice";
import * as notices from "./schedulingCustomerNotices";
import * as scheduling from "./scheduling";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

const NOW = new Date("2026-06-12T12:00:00Z").getTime(); // sexta, 09:00 em São Paulo
/** `h:m` em São Paulo (UTC-3) do dia `day` de junho/2026 (15 = segunda). */
const at = (h: number, m = 0, day = 15) => Date.UTC(2026, 5, day, h + 3, m);
const HOUR = 3_600_000;
const WEEKDAYS = [1, 2, 3, 4, 5].map((weekday) => ({ weekday, startMin: 480, endMin: 1200 }));
const KILL = "AGENDA_CUSTOMER_MESSAGES_DISABLED";

let t: TestConvex<typeof schema>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  delete process.env[KILL];
  t = convexTest(schema, modules);
});
afterEach(() => {
  delete process.env[KILL];
  vi.useRealTimers();
});

type Notices = { rescheduled?: boolean; cancelled?: boolean; approved?: boolean; declined?: boolean; expired?: boolean } | false;

async function setup(opts: { notices?: Notices; memberScope?: boolean } = {}) {
  const s = await seedAgenda(t);
  const extra = await t.run(async (ctx) => {
    const now = Date.now();
    const org = (await ctx.db.get(s.orgId))!;
    await ctx.db.patch(s.orgId, {
      settings: { ...org.settings, demoMode: true, ...(opts.memberScope ? { modules: { ...(org.settings.modules ?? {}), scheduling: true, memberScope: true } } : {}) },
    });
    const configId = await ctx.db.insert("channelConfigs", {
      organizationId: s.orgId, channel: "whatsapp", provider: "bridge", displayName: "WhatsApp Loja",
      bridgeSessionState: "connected", status: "active", createdAt: now, updatedAt: now,
    });
    await ctx.db.patch(s.conversationId, { channelConfigId: configId, lastInboundAt: now - HOUR });
    await ctx.db.patch(s.contactId, { phone: "5511988887777", firstName: "Ana" });
    const room = await ctx.db.insert("schedResources", {
      organizationId: s.orgId, kind: "room", name: "Sala", capacity: 6, weekly: WEEKDAYS, tags: [], sortOrder: 0, active: true, createdAt: now, updatedAt: now,
    });
    const serviceId = await ctx.db.insert("schedServices", {
      organizationId: s.orgId, name: "Corte", durationMin: 60, bufferBeforeMin: 0, bufferAfterMin: 0,
      requirements: [{ role: "Sala", kind: "room", resourceIds: [room] }], sortOrder: 0, active: true, createdAt: now, updatedAt: now,
    });
    await ctx.db.insert("schedSettings", {
      organizationId: s.orgId,
      ...(opts.notices !== false ? { customerNotices: { ack: { by: s.admin.memberId, at: now }, ...(opts.notices ?? {}) } } : {}),
      updatedAt: now,
    });
    const aiId = await ctx.db.insert("teamMembers", { organizationId: s.orgId, name: "IA", role: "ai", type: "ai", status: "active", createdAt: now, updatedAt: now });
    return { configId, room, serviceId, aiId };
  });
  return { ...s, ...extra };
}
type S = Awaited<ReturnType<typeof setup>>;

const admin = (s: S) => t.withIdentity(identityOf(s.admin));
const drain = () => t.finishAllScheduledFunctions(vi.runAllTimers);
const book = async (s: S, startTime = at(10)) =>
  (
    await admin(s).mutation(api.schedulingMutations.bookAppointment, {
      organizationId: s.orgId, serviceId: s.serviceId, startTime, contactId: s.contactId, conversationId: s.conversationId,
    })
  ).appointmentIds[0];
/** Pedido da IA (`pending_approval`, origem `ai`): gera o aviso de aprovação à equipe. */
const aiPending = async (s: S, startTime = at(10)) => {
  const r = (await t.mutation(internal.schedulingMutations.internalBookAppointment, {
    organizationId: s.orgId, serviceId: s.serviceId, startTime, contactId: s.contactId, conversationId: s.conversationId,
    actor: { type: "ai", memberId: s.aiId, conversationId: s.conversationId }, origin: "ai",
  } as never)) as { ok: boolean; status?: string; appointmentId?: Id<"schedAppointments"> };
  if (!r.ok || r.status !== "pending_approval") throw new Error("pedido não criado");
  return r.appointmentId!;
};
/** Pedido registrado pela equipe como `pending_approval` (sem as regras da IA: antecedência, um ativo por contato). */
const staffPending = async (s: S, startTime: number, contactId?: Id<"contacts">) => {
  const r = (await t.mutation(internal.schedulingMutations.internalBookAppointment, {
    organizationId: s.orgId, serviceId: s.serviceId, startTime, contactId: contactId ?? s.contactId, conversationId: s.conversationId,
    actor: { type: "human", memberId: s.admin.memberId }, origin: "staff", initialStatus: "pending_approval",
  } as never)) as { ok: boolean; appointmentId?: Id<"schedAppointments"> };
  if (!r.ok) throw new Error("pedido não criado");
  return r.appointmentId!;
};
/** Outro cliente com lead e conversa próprios (a IA só marca para o contato da conversa). */
const newClient = (s: S, firstName: string) =>
  t.run(async (ctx) => {
    const contactId = await ctx.db.insert("contacts", { organizationId: s.orgId, firstName, tags: [], createdAt: NOW, updatedAt: NOW });
    const leadId = await ctx.db.insert("leads", {
      organizationId: s.orgId, title: `Lead ${firstName}`, contactId, boardId: s.funnel.boardId, stageId: s.funnel.stageId, value: 0, currency: "BRL",
      priority: "low", temperature: "cold", tags: [], customFields: {}, conversationStatus: "active", lastActivityAt: NOW, createdAt: NOW, updatedAt: NOW,
    });
    const conversationId = await ctx.db.insert("conversations", { organizationId: s.orgId, leadId, channel: "whatsapp", status: "active", messageCount: 0, createdAt: NOW, updatedAt: NOW });
    return { contactId, leadId, conversationId };
  });
const aiPendingFor = async (s: S, c: { contactId: Id<"contacts">; conversationId: Id<"conversations"> }, startTime: number) => {
  const r = (await t.mutation(internal.schedulingMutations.internalBookAppointment, {
    organizationId: s.orgId, serviceId: s.serviceId, startTime, contactId: c.contactId, conversationId: c.conversationId,
    actor: { type: "ai", memberId: s.aiId, conversationId: c.conversationId }, origin: "ai",
  } as never)) as { ok: boolean; status?: string; appointmentId?: Id<"schedAppointments"> };
  if (!r.ok || r.status !== "pending_approval") throw new Error("pedido não criado");
  return r.appointmentId!;
};
const expire = (s: S, appointmentId: Id<"schedAppointments">, now: number, holdMs?: number) =>
  t.mutation(internal.schedulingJobs.internalExpireProposalItem, { organizationId: s.orgId, appointmentId, now, ...(holdMs !== undefined ? { holdMs } : {}) });
const rowsOf = (s: S) =>
  t.run(async (ctx) => ctx.db.query("schedCustomerNotices").withIndex("by_organization_and_created", (q) => q.eq("organizationId", s.orgId)).collect());
const noticeMessages = (s: S) =>
  t.run(async (ctx) =>
    (await ctx.db.query("messages").withIndex("by_conversation", (q) => q.eq("conversationId", s.conversationId)).collect()).filter(
      (m) => (m.metadata as { schedNotice?: unknown } | undefined)?.schedNotice !== undefined
    )
  );
const pendingNotifications = (s: S) =>
  t.run(async (ctx) => (await ctx.db.query("notifications").collect()).filter((n) => n.organizationId === s.orgId && n.type === "appointment_pending_approval"));

describe("1. entrega falhada aparece no horário", () => {
  test("listForAppointment devolve `delivery` real; `failed` vira 'cliente NÃO avisado' no desfazer", async () => {
    const s = await setup();
    const id = await book(s);
    const r = await admin(s).mutation(api.schedulingMutations.rescheduleAppointment, { organizationId: s.orgId, appointmentId: id, startTime: at(14) });
    await drain();
    const [row] = await rowsOf(s);
    expect(row.status).toBe("sent");
    const list = await admin(s).query(api.schedulingCustomerNotices.listForAppointment, { organizationId: s.orgId, appointmentId: r.appointmentId });
    assertMatchesReturns(list, notices.listForAppointment);
    expect(["sent", "pending"]).toContain(list[0].delivery);
    // O desfazer da remarcação AVISADA alerta a equipe (o cliente conhece o horário novo).
    const before = await admin(s).query(api.schedulingCustomerNotices.getUndoNoticeState, { organizationId: s.orgId, appointmentId: r.appointmentId });
    expect(before?.customerAlreadyNotified?.event).toBe("rescheduled");
    // O canal recusou a mensagem DEPOIS do insert: a linha continua `sent`, mas a leitura diz a verdade.
    await t.run((ctx) => ctx.db.patch(row.messageId!, { deliveryStatus: "failed" }));
    const after = await admin(s).query(api.schedulingCustomerNotices.listForAppointment, { organizationId: s.orgId, appointmentId: r.appointmentId });
    assertMatchesReturns(after, notices.listForAppointment);
    expect(after[0]).toMatchObject({ status: "sent", delivery: "failed" });
    const undo = await admin(s).query(api.schedulingCustomerNotices.getUndoNoticeState, { organizationId: s.orgId, appointmentId: r.appointmentId });
    assertMatchesReturns(undo, notices.getUndoNoticeState);
    expect(undo).toEqual({});
  });

  test("linha não enviada não tem `delivery`", async () => {
    const s = await setup();
    const id = await book(s);
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: id, notifyCustomer: false });
    await drain();
    const list = await admin(s).query(api.schedulingCustomerNotices.listForAppointment, { organizationId: s.orgId, appointmentId: id });
    expect(list[0].status).toBe("skipped");
    expect(list[0].delivery).toBeUndefined();
  });
});

describe("2. pedido que vence pelo prazo", () => {
  test("com o caso ligado: o cliente recebe o texto próprio; recusar depois NÃO manda 'Não foi possível confirmar'", async () => {
    const s = await setup({ notices: { expired: true } });
    const id = await aiPending(s);
    vi.setSystemTime(NOW + 2 * HOUR);
    expect(await expire(s, id, NOW + 2 * HOUR, HOUR)).toMatchObject({ expired: true });
    await drain();
    const msgs = await noticeMessages(s);
    expect(msgs.map((m) => m.content)).toEqual([
      "Olá! Seu pedido de Corte para segunda-feira, 15/06, às 10:00 não foi confirmado a tempo e a vaga foi liberada. Se ainda quiser, é só pedir um novo horário por aqui.",
    ]);
    expect((await rowsOf(s))[0]).toMatchObject({ event: "expired", status: "sent", appointmentId: id });
    // Dias depois a equipe recusa o pedido vencido: nada novo sai.
    vi.setSystemTime(NOW + 30 * HOUR);
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: id });
    await drain();
    expect(await noticeMessages(s)).toHaveLength(1);
    expect(await rowsOf(s)).toHaveLength(1);
  });

  test("padrão (aviso ligado, caso `expired` ausente): nada gravado; recusar o vencido também não avisa", async () => {
    const s = await setup();
    const id = await aiPending(s);
    vi.setSystemTime(NOW + 2 * HOUR);
    await expire(s, id, NOW + 2 * HOUR, HOUR);
    await drain();
    expect(await rowsOf(s)).toHaveLength(0);
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: id });
    await drain();
    expect(await rowsOf(s)).toHaveLength(0);
    expect(await noticeMessages(s)).toHaveLength(0);
  });

  test("vencido porque o HORÁRIO passou não avisa (só o prazo)", async () => {
    const s = await setup({ notices: { expired: true } });
    const id = await staffPending(s, at(10, 0, 12)); // sexta 10:00 (o pedido nasce às 09:00)
    vi.setSystemTime(at(11, 0, 12));
    expect(await expire(s, id, at(11, 0, 12))).toMatchObject({ expired: true });
    await drain();
    expect(await rowsOf(s)).toHaveLength(0);
  });

  test("recusar um pedido NÃO vencido continua avisando (regressão)", async () => {
    const s = await setup();
    const id = await aiPending(s);
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: id });
    await drain();
    expect((await noticeMessages(s)).map((m) => m.content)[0]).toMatch(/^Olá! Não foi possível confirmar/);
  });

  test("puro: o caso nasce desligado, a recusa de vencido não classifica, a proposta vencida diz que o original continua", () => {
    expect(resolveCustomerNotices({ ack: { by: "m", at: 1 } }).events.expired).toBe(false);
    expect(resolveCustomerNotices({ ack: { by: "m", at: 1 }, expired: true }).events.expired).toBe(true);
    expect(
      classifyStaffAct({ actorClass: "staff", action: "update", appointment: { status: "cancelled", cancelledFromStatus: "pending_approval", needsAttentionCode: "proposal_expired" }, metadata: { statusChange: true, byClass: "staff" } })
    ).toBeNull();
    const tz = "America/Sao_Paulo";
    expect(buildCustomerNoticeText({ event: "expired", serviceName: "Corte", startTime: at(14), previousStartTime: at(10), proposal: true, previousState: "scheduled", now: NOW, tz })).toBe(
      "Olá! O pedido para remarcar seu horário de Corte para segunda-feira, 15/06, às 14:00 não foi confirmado a tempo. O horário de segunda-feira, 15/06, às 10:00 continua marcado."
    );
  });

  test("prévia do aviso traz o texto do pedido vencido (contrato do `returns`)", async () => {
    const s = await setup();
    const p = await admin(s).query(api.schedulingCustomerNotices.previewNoticeTexts, { organizationId: s.orgId, now: NOW });
    assertMatchesReturns(p, notices.previewNoticeTexts);
    expect(p?.expired).toMatch(/não foi confirmado a tempo e a vaga foi liberada/);
  });
});

describe("3. interruptor único de emergência", () => {
  test("AGENDA_CUSTOMER_MESSAGES_DISABLED=true: o horário muda, nenhuma mensagem sai, a linha fecha `globally_disabled`", async () => {
    const s = await setup();
    const id = await book(s);
    process.env[KILL] = "true";
    const r = await admin(s).mutation(api.schedulingMutations.rescheduleAppointment, { organizationId: s.orgId, appointmentId: id, startTime: at(14) });
    await drain();
    expect((await t.run((ctx) => ctx.db.get(r.appointmentId)))?.status).toBe("scheduled");
    expect(await noticeMessages(s)).toHaveLength(0);
    const [row] = await rowsOf(s);
    expect(row).toMatchObject({ status: "skipped", reason: "globally_disabled" });
    const list = await admin(s).query(api.schedulingCustomerNotices.listForAppointment, { organizationId: s.orgId, appointmentId: r.appointmentId });
    assertMatchesReturns(list, notices.listForAppointment);
    expect(list[0]).toMatchObject({ reason: "globally_disabled", reasonLabel: "as mensagens automáticas da agenda estão suspensas temporariamente" });
  });
});

async function bookGroup(s: S, startTime = at(18)) {
  return await t.run(async (ctx) => {
    const member = (await ctx.db.get(s.admin.memberId))!;
    const r = await bookPartyCore(ctx, {
      organizationId: s.orgId, serviceId: s.serviceId, startTime, contactId: s.contactId, conversationId: s.conversationId, leadId: s.leadId,
      companions: [{ guestName: "Acompanhante 1" }, { guestName: "Acompanhante 2" }], actor: { type: "human", member, via: "app" }, origin: "staff", now: Date.now(),
    });
    if (!r.ok) throw new Error("grupo não marcado");
    return r.appointmentIds;
  });
}

describe("6. grupo no detalhe", () => {
  test("remarcar UM membro: o detalhe diz o tamanho e os outros continuam às 18:00 (titular primeiro)", async () => {
    const s = await setup({ notices: false });
    const ids = await bookGroup(s);
    const moved = await admin(s).mutation(api.schedulingMutations.rescheduleAppointment, { organizationId: s.orgId, appointmentId: ids[2], startTime: at(19) });
    const d = await admin(s).query(api.scheduling.getAppointment, { appointmentId: moved.appointmentId });
    assertMatchesReturns(d, scheduling.getAppointment);
    expect(d?.party?.size).toBe(3);
    expect(d?.party?.siblings.map((x) => [x._id, x.shortName, x.startTime, x.isTitular])).toEqual([
      [ids[0], "Ana", at(18), true],
      [ids[1], "Acompanhante 1", at(18), false],
    ]);
    // Sem grupo: sem o campo.
    const solo = await book(s, at(9));
    const ds = await admin(s).query(api.scheduling.getAppointment, { appointmentId: solo });
    expect(ds?.party).toBeUndefined();
  });

  test("carteira: o restrito vê a titular (lead dele) e o tamanho, mas não recebe os acompanhantes que não vê", async () => {
    const s = await setup({ notices: false, memberScope: true });
    const ids = await bookGroup(s);
    await t.run((ctx) => ctx.db.patch(s.leadId, { assignedTo: s.agent.memberId }));
    const d = await t.withIdentity(identityOf(s.agent)).query(api.scheduling.getAppointment, { appointmentId: ids[0] });
    assertMatchesReturns(d, scheduling.getAppointment);
    expect(d?.party?.size).toBe(3);
    expect(d?.party?.siblings).toEqual([]);
    expect(await t.withIdentity(identityOf(s.agent)).query(api.scheduling.getAppointment, { appointmentId: ids[1] })).toBeNull();
  });
});

describe("7. aviso do pedido de aprovação", () => {
  test("com o primeiro nome para quem vê o cliente; sem nome para o restrito; aprovar resolve os avisos daquele pedido", async () => {
    const s = await setup({ notices: false, memberScope: true });
    await t.run((ctx) => ctx.db.patch(s.contactId, { lastName: "Souza" }));
    const id = await aiPending(s);
    // Outro pedido da IA, de outro cliente (a IA só segura um pedido por contato e serviço).
    const other = await aiPendingFor(s, await newClient(s, "Bia"), at(15));
    const rows = await pendingNotifications(s);
    const ofId = rows.filter((n) => n.data?.appointmentId === id);
    const forAdmin = ofId.find((n) => n.memberId === s.admin.memberId)!;
    const forAgent = ofId.find((n) => n.memberId === s.agent.memberId);
    expect(forAdmin.title).toBe("A IA reservou um horário para Ana e aguarda você");
    // Restrito que não vê a conversa: o corte do sino (`notificationVisibility`) já não entrega; nada de nome vaza.
    expect(forAgent).toBeUndefined();
    // Restrito que VÊ o cliente (lead dele): recebe com o nome.
    const caio = await newClient(s, "Caio");
    await t.run((ctx) => ctx.db.patch(caio.leadId, { assignedTo: s.agent.memberId }));
    const third = await aiPendingFor(s, caio, at(16));
    const n3 = (await pendingNotifications(s)).find((n) => n.data?.appointmentId === third && n.memberId === s.agent.memberId);
    expect(n3?.title).toBe("A IA reservou um horário para Caio e aguarda você");
    // Aprovar: os avisos DESTE pedido saem das não lidas (todos os destinatários); o do outro pedido continua.
    await admin(s).mutation(api.schedulingMutations.setAppointmentStatus, { organizationId: s.orgId, appointmentId: id, to: "scheduled" });
    const after = await pendingNotifications(s);
    for (const n of after.filter((x) => x.data?.appointmentId === id)) {
      expect(n.readAt).toBeDefined();
      expect(n.data?.resolvedReason).toBe("appointment_scheduled");
    }
    expect(after.filter((x) => x.data?.appointmentId === other).every((n) => n.readAt === undefined)).toBe(true);
    // Vencer também resolve.
    vi.setSystemTime(NOW + 2 * HOUR);
    await expire(s, other, NOW + 2 * HOUR, HOUR);
    const last = await pendingNotifications(s);
    expect(last.filter((x) => x.data?.appointmentId === other).every((n) => n.readAt !== undefined && n.data?.resolvedReason === "appointment_expired")).toBe(true);
  });

  test("recusar resolve", async () => {
    const s = await setup({ notices: false });
    const id = await aiPending(s);
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: id });
    const rows = (await pendingNotifications(s)).filter((n) => n.data?.appointmentId === id);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((n) => n.readAt !== undefined && n.data?.resolvedReason === "appointment_cancelled")).toBe(true);
  });
});

describe("8. ordem da fila e do grupo", () => {
  test("pedidos por início crescente, vencidos no fim; grupo com a titular primeiro", async () => {
    const s = await setup({ notices: false });
    const late = await staffPending(s, at(16));
    const early = await staffPending(s, at(9, 0, 16));
    const groupIds = await t.run(async (ctx) => {
      const member = (await ctx.db.get(s.admin.memberId))!;
      const r = await bookPartyCore(ctx, {
        organizationId: s.orgId, serviceId: s.serviceId, startTime: at(11), contactId: s.contactId, conversationId: s.conversationId,
        companions: [{ guestName: "Acompanhante 1" }, { guestName: "Acompanhante 2" }], actor: { type: "human", member, via: "app" }, origin: "staff",
        initialStatus: "pending_approval", now: Date.now(),
      });
      if (!r.ok) throw new Error("grupo não marcado");
      return r.appointmentIds;
    });
    const expired = await staffPending(s, at(17));
    vi.setSystemTime(NOW + 2 * HOUR);
    await expire(s, expired, NOW + 2 * HOUR, HOUR);
    const q = await admin(s).query(api.scheduling.listPending, { organizationId: s.orgId, now: NOW + 2 * HOUR });
    assertMatchesReturns(q, scheduling.listPending);
    // Monday 15: 11:00 (grupo: titular, A1, A2), 16:00; terça 16: 09:00; vencido no fim.
    expect(q.approvals.map((a) => a._id)).toEqual([...groupIds, late, early, expired]);
  });
});
