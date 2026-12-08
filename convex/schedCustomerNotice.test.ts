/// <reference types="vite/client" />
/**
 * Agenda v2, item 8: aviso ao CLIENTE quando a EQUIPE remarca, cancela, aprova ou recusa.
 * Gancho nos efeitos (`recordAppointmentAudit` → `maybeQueueCustomerNotice`), fila `schedCustomerNotices`, envio agendado
 * (`internalDeliver`) pela porta de saída. Textos puros em `lib/schedCustomerNotice.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { identityOf, seedAgenda } from "./lib/schedTestSeed.test-helper";
import { assertMatchesReturns } from "./lib/assertMatchesValidator.test-helper";
import { bookPartyCore, cancelAppointmentsOfDeletedContactCore } from "./lib/schedBookingOps";
import { maybeQueueCustomerNotice } from "./lib/schedCustomerNoticeQueue";
import { suppressCustomerNoticesOfAct } from "./lib/schedCustomerNoticeOps";
import { updateSchedSettingsCore } from "./lib/schedConfigOps";
import * as notices from "./schedulingCustomerNotices";
import * as config from "./schedulingConfig";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

const NOW = new Date("2026-06-12T12:00:00Z").getTime(); // sexta, 09:00 em São Paulo
/** `h:m` em São Paulo (UTC-3) do dia `day` de junho/2026 (15 = segunda). */
const at = (h: number, m = 0, day = 15) => Date.UTC(2026, 5, day, h + 3, m);
const WEEKDAYS = [1, 2, 3, 4, 5].map((weekday) => ({ weekday, startMin: 480, endMin: 1080 }));

let t: TestConvex<typeof schema>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  t = convexTest(schema, modules);
});
afterEach(() => {
  vi.useRealTimers();
});

type Events = { rescheduled?: boolean; cancelled?: boolean; approved?: boolean; declined?: boolean; enabled?: boolean };

async function setup(opts: { ack?: boolean; events?: Events } = {}) {
  const s = await seedAgenda(t);
  const extra = await t.run(async (ctx) => {
    const now = Date.now();
    const org = (await ctx.db.get(s.orgId))!;
    // demoMode: o dispatcher do WhatsApp entrega localmente (nada sai para a rede).
    await ctx.db.patch(s.orgId, { settings: { ...org.settings, demoMode: true } });
    const configId = await ctx.db.insert("channelConfigs", {
      organizationId: s.orgId, channel: "whatsapp", provider: "bridge", displayName: "WhatsApp Loja",
      bridgeSessionState: "connected", status: "active", createdAt: now, updatedAt: now,
    });
    await ctx.db.patch(s.conversationId, { channelConfigId: configId, lastInboundAt: now - 3_600_000 });
    await ctx.db.patch(s.contactId, { phone: "5511988887777" });
    const room = await ctx.db.insert("schedResources", {
      organizationId: s.orgId, kind: "room", name: "Sala Secreta 7", capacity: 4, weekly: WEEKDAYS, tags: [], sortOrder: 0, active: true, createdAt: now, updatedAt: now,
    });
    const serviceId = await ctx.db.insert("schedServices", {
      organizationId: s.orgId, name: "Corte", durationMin: 60, bufferBeforeMin: 0, bufferAfterMin: 0, priceCents: 9900,
      requirements: [{ role: "Sala", kind: "room", resourceIds: [room] }], sortOrder: 0, active: true, createdAt: now, updatedAt: now,
    });
    if (opts.ack !== false || opts.events) {
      await ctx.db.insert("schedSettings", {
        organizationId: s.orgId,
        customerNotices: { ...(opts.ack !== false ? { ack: { by: s.admin.memberId, at: now } } : {}), ...opts.events },
        updatedAt: now,
      });
    }
    return { configId, room, serviceId };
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

const bookPending = async (s: S, extra: Record<string, unknown> = {}) => {
  const r = (await t.mutation(internal.schedulingMutations.internalBookAppointment, {
    organizationId: s.orgId, serviceId: s.serviceId, startTime: at(10), contactId: s.contactId, conversationId: s.conversationId,
    actor: { type: "human", memberId: s.admin.memberId }, origin: "staff", initialStatus: "pending_approval", ...extra,
  } as never)) as { ok: boolean; appointmentId?: Id<"schedAppointments"> };
  expect(r.ok).toBe(true);
  return r.appointmentId!;
};

const rowsOf = (s: S) =>
  t.run(async (ctx) =>
    ctx.db.query("schedCustomerNotices").withIndex("by_organization_and_created", (q) => q.eq("organizationId", s.orgId)).collect()
  );
const noticeMessages = (s: S) =>
  t.run(async (ctx) =>
    (await ctx.db.query("messages").withIndex("by_conversation", (q) => q.eq("conversationId", s.conversationId)).collect()).filter(
      (m) => (m.metadata as { schedNotice?: unknown } | undefined)?.schedNotice !== undefined
    )
  );
const noticeAudits = (s: S) =>
  t.run(async (ctx) =>
    (await ctx.db.query("auditLogs").collect()).filter(
      (l) => l.organizationId === s.orgId && (l.metadata as { via?: string } | undefined)?.via === "customer_notice"
    )
  );
const appt = (id: Id<"schedAppointments">) => t.run((ctx) => ctx.db.get(id));

describe("staff avisa; IA, cliente, sistema e marcação nova não", () => {
  test("remarcar: UMA mensagem de saída (sistema) com de → para; auditoria e timeline 'Cliente avisado'", async () => {
    const s = await setup();
    const id = await book(s);
    expect(await rowsOf(s)).toHaveLength(0); // marcar novo pela equipe não avisa (C5)
    const r = await admin(s).mutation(api.schedulingMutations.rescheduleAppointment, { organizationId: s.orgId, appointmentId: id, startTime: at(14) });
    await drain();
    const msgs = await noticeMessages(s);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].direction).toBe("outbound");
    expect(msgs[0].senderType).toBe("human");
    expect(msgs[0].senderId).toBeUndefined();
    expect(msgs[0].content).toBe(
      "Olá! Seu horário de Corte foi remarcado: de segunda-feira, 15/06, às 10:00 para segunda-feira, 15/06, às 14:00. Se esse horário não for bom, é só responder por aqui."
    );
    expect(msgs[0].content).not.toMatch(/Sala Secreta|99|Admin/);
    const [row] = await rowsOf(s);
    expect(row).toMatchObject({ status: "sent", event: "rescheduled", appointmentId: r.appointmentId, channel: "WhatsApp", messageId: msgs[0]._id });
    const audits = await noticeAudits(s);
    expect(audits).toHaveLength(1);
    expect(audits[0].metadata).toMatchObject({ statusChange: false, customerNotice: { sent: true, event: "rescheduled", channel: "WhatsApp" } });
    expect(JSON.stringify(audits[0])).not.toMatch(/5511988887777|Olá!/);
    const acts = await t.run(async (ctx) => (await ctx.db.query("activities").collect()).filter((a) => a.leadId === s.leadId && a.type === "message_sent"));
    expect(acts.some((a) => (a.content ?? "").startsWith("Cliente avisado pelo WhatsApp: remarcação"))).toBe(true);
    // Não conta como resposta da equipe nem pausa/assume; não acorda o Atendente.
    const conv = await t.run((ctx) => ctx.db.get(s.conversationId));
    expect(conv?.firstResponseAt).toBeUndefined();
    expect(conv?.aiPausedUntil).toBeUndefined();
    const queue = await t.run(async (ctx) => (await ctx.db.query("aiReplyQueue").collect()).filter((q) => q.conversationId === s.conversationId));
    expect(queue).toHaveLength(0);
  });

  test("cancelar: texto sem o motivo interno", async () => {
    const s = await setup();
    const id = await book(s);
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: id, reason: "cliente caloteiro" });
    await drain();
    const [m] = await noticeMessages(s);
    expect(m.content).toBe("Olá! Seu horário de Corte de segunda-feira, 15/06, às 10:00 foi cancelado. Se quiser marcar outro horário, é só responder por aqui.");
    expect(m.content).not.toContain("caloteiro");
    expect((await appt(id))?.status).toBe("cancelled");
  });

  test("aprovar e recusar um pedido pendente", async () => {
    const s = await setup();
    const p1 = await bookPending(s);
    await admin(s).mutation(api.schedulingMutations.setAppointmentStatus, { organizationId: s.orgId, appointmentId: p1, to: "scheduled" });
    const p2 = await bookPending(s, { startTime: at(15) });
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: p2 });
    await drain();
    const texts = (await noticeMessages(s)).map((m) => m.content).sort();
    expect(texts).toEqual([
      "Olá! Não foi possível confirmar seu pedido de Corte para segunda-feira, 15/06, às 15:00. Se quiser, responda por aqui que vemos outro horário.",
      "Olá! Seu pedido de Corte foi aprovado: está marcado para segunda-feira, 15/06, às 10:00.",
    ]);
    expect((await rowsOf(s)).map((r) => r.event).sort()).toEqual(["approved", "declined"]);
  });

  test("IA, sistema (job, como o contato excluído do #220) e 'o cliente cancelou' NUNCA avisam", async () => {
    const s = await setup();
    const aiMemberId = await t.run((ctx) =>
      ctx.db.insert("teamMembers", { organizationId: s.orgId, name: "IA", role: "ai", type: "ai", status: "active", createdAt: Date.now(), updatedAt: Date.now() })
    );
    const a1 = await book(s, at(9));
    const a2 = await book(s, at(11));
    const a3 = await book(s, at(13));
    await t.mutation(internal.schedulingMutations.internalCancelAppointment, {
      organizationId: s.orgId, appointmentId: a1, actor: { type: "ai", memberId: aiMemberId, conversationId: s.conversationId }, byClass: "ai",
    } as never);
    await t.mutation(internal.schedulingMutations.internalCancelAppointment, {
      organizationId: s.orgId, appointmentId: a2, actor: { type: "system", via: "job" }, byClass: "system", reason: "contato excluído",
    } as never);
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: a3, cancelledBy: "client" });
    await drain();
    expect([(await appt(a1))?.status, (await appt(a2))?.status, (await appt(a3))?.status]).toEqual(["cancelled", "cancelled", "cancelled"]);
    expect(await rowsOf(s)).toHaveLength(0);
    expect(await noticeMessages(s)).toHaveLength(0);
  });

  test("contato excluído (#220, cancelAppointmentsOfDeletedContactCore, sistema/job): cancela sem aviso", async () => {
    const s = await setup();
    const id = await book(s);
    const n = await t.run((ctx) => cancelAppointmentsOfDeletedContactCore(ctx, { appointmentId: id, now: Date.now() }));
    expect(n).toBe(1);
    await drain();
    expect((await appt(id))?.status).toBe("cancelled");
    expect(await rowsOf(s)).toHaveLength(0);
    expect(await noticeMessages(s)).toHaveLength(0);
  });

  test("desfazer a remarcação logo depois: o aviso pendente vira 'superseded' e nada sai", async () => {
    const s = await setup();
    const id = await book(s);
    const r = await admin(s).mutation(api.schedulingMutations.rescheduleAppointment, { organizationId: s.orgId, appointmentId: id, startTime: at(14) });
    await admin(s).mutation(api.schedulingMutations.undoBooking, { organizationId: s.orgId, appointmentIds: [r.appointmentId] });
    await drain();
    expect(await noticeMessages(s)).toHaveLength(0);
    const rows = await rowsOf(s);
    expect(rows).toHaveLength(1); // o desfazer em si não enfileira aviso
    expect(rows[0]).toMatchObject({ status: "skipped", reason: "superseded" });
  });
});

describe("interruptores", () => {
  test("sem o aceite NADA é gravado nem enviado (padrão de toda org), mesmo com eventos marcados", async () => {
    const s = await setup({ ack: false, events: { enabled: true, cancelled: true } });
    const id = await book(s);
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: id });
    await drain();
    expect(await rowsOf(s)).toHaveLength(0);
    expect(await noticeMessages(s)).toHaveLength(0);
  });

  test("geral desligado depois do aceite: nada; evento desligado: registro 'event_disabled' sem mensagem", async () => {
    const off = await setup({ events: { enabled: false } });
    await admin(off).mutation(api.schedulingMutations.cancelAppointment, { organizationId: off.orgId, appointmentId: await book(off) });
    await drain();
    expect(await rowsOf(off)).toHaveLength(0);

    const s = await setup({ events: { cancelled: false } });
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: await book(s) });
    await drain();
    expect(await noticeMessages(s)).toHaveLength(0);
    expect((await rowsOf(s))[0]).toMatchObject({ status: "skipped", reason: "event_disabled" });
    expect((await noticeAudits(s))[0].metadata).toMatchObject({ customerNotice: { sent: false, reason: "event_disabled" } });
  });

  test("'Não avisar desta vez' (notifyCustomer:false): skipped_by_actor com o membro na auditoria; o ato vale", async () => {
    const s = await setup();
    const id = await book(s);
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: id, notifyCustomer: false });
    await drain();
    expect(await noticeMessages(s)).toHaveLength(0);
    expect((await rowsOf(s))[0]).toMatchObject({ status: "skipped", reason: "skipped_by_actor" });
    expect((await noticeAudits(s))[0].actorId).toBe(s.admin.memberId);
    expect((await appt(id))?.status).toBe("cancelled");
  });

  test("ligar: só agenda:manage pela tela grava o aceite (auditoria high); Copiloto/assistente não mexem", async () => {
    const s = await setup({ ack: false });
    const cfg0 = await admin(s).query(api.schedulingConfig.getConfig, { organizationId: s.orgId, closuresFrom: "2026-06-12" });
    expect(cfg0?.settings.customerNotices).toMatchObject({ enabled: false, rescheduled: true, cancelled: true, approved: true, declined: true });
    assertMatchesReturns(cfg0, config.getConfig);
    await expect(
      t.run(async (ctx) =>
        updateSchedSettingsCore(ctx, { organizationId: s.orgId, member: (await ctx.db.get(s.admin.memberId))!, patch: { customerNotices: { enabled: true } }, via: "copilot", now: Date.now() })
      )
    ).rejects.toThrow(/tela de configurações/);
    await expect(
      t.withIdentity(identityOf(s.agent)).mutation(api.schedulingConfig.updateSettings, { organizationId: s.orgId, patch: { customerNotices: { enabled: true } } })
    ).rejects.toThrow();
    await admin(s).mutation(api.schedulingConfig.updateSettings, { organizationId: s.orgId, patch: { customerNotices: { enabled: true, declined: false } } });
    const cfg = await admin(s).query(api.schedulingConfig.getConfig, { organizationId: s.orgId, closuresFrom: "2026-06-12" });
    expect(cfg?.settings.customerNotices).toMatchObject({ enabled: true, declined: false, ack: { by: s.admin.memberId } });
    const high = await t.run(async (ctx) =>
      (await ctx.db.query("auditLogs").collect()).filter((l) => l.organizationId === s.orgId && (l.metadata as { customerNoticesAck?: string })?.customerNoticesAck === "granted")
    );
    expect(high).toHaveLength(1);
    expect(high[0].severity).toBe("high");
  });
});

describe("motivos de não enviar (conferidos no envio)", () => {
  const cases: Array<[string, (s: S, ctx: Parameters<Parameters<TestConvex<typeof schema>["run"]>[0]>[0]) => Promise<unknown>]> = [
    ["not_a_client", (s, ctx) => ctx.db.patch(s.contactId, { relation: "supplier" })],
    ["no_contact", (s, ctx) => ctx.db.delete(s.contactId)],
    ["group_conversation", (s, ctx) => ctx.db.patch(s.conversationId, { kind: "group" })],
    ["no_conversation", (s, ctx) => ctx.db.delete(s.conversationId)],
    ["channel_unsupported", (s, ctx) => ctx.db.patch(s.conversationId, { channel: "email" })],
    ["channel_disconnected", (s, ctx) => ctx.db.patch(s.configId, { bridgeSessionState: "logged_out" })],
    [
      "outside_24h_window",
      async (s, ctx) => {
        await ctx.db.patch(s.configId, { provider: "meta", phoneNumberId: "555000111" });
        await ctx.db.patch(s.conversationId, { lastInboundAt: Date.now() - 2 * 86_400_000 });
      },
    ],
    ["opted_out", (s, ctx) => ctx.db.insert("optOuts", { organizationId: s.orgId, phone: "5511988887777", source: "manual", createdAt: Date.now() } as never)],
    ["not_on_whatsapp", (s, ctx) => ctx.db.patch(s.contactId, { whatsappCheck: { phone: "5511988887777", status: "not_on_whatsapp", checkedAt: Date.now() } })],
    ["plan_readonly", (s, ctx) => ctx.db.patch(s.orgId, { billing: { plan: "profissional", status: "read_only", updatedAt: 1 } })],
  ];
  for (const [reason, mutate] of cases) {
    test(reason, async () => {
      const s = await setup();
      const id = await book(s);
      await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: id });
      await t.run((ctx) => mutate(s, ctx));
      await drain();
      const rows = await rowsOf(s);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ status: "skipped", reason });
      expect(await noticeMessages(s)).toHaveLength(0);
      // Falha/recusa do aviso nunca desfaz o ato.
      expect((await appt(id))?.status).toBe("cancelled");
      expect((await noticeAudits(s))[0].metadata).toMatchObject({ customerNotice: { sent: false, reason } });
    });
  }

  test("past_appointment: o horário passou antes do envio", async () => {
    const s = await setup();
    const id = await book(s);
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: id });
    vi.setSystemTime(at(11));
    await drain();
    expect((await rowsOf(s))[0]).toMatchObject({ status: "skipped", reason: "past_appointment" });
  });

  test("conversa do agendamento inválida: usa a 1:1 mais recente do contato num canal que envia (nunca cria conversa)", async () => {
    const s = await setup();
    const id = await book(s);
    const otherConv = await t.run(async (ctx) => {
      const now = Date.now();
      return await ctx.db.insert("conversations", {
        organizationId: s.orgId, leadId: s.leadId, channel: "whatsapp", channelConfigId: s.configId, status: "active", messageCount: 0, lastInboundAt: now, createdAt: now, updatedAt: now,
      });
    });
    await t.run((ctx) => ctx.db.patch(s.conversationId, { kind: "group" }));
    const convsBefore = await t.run(async (ctx) => (await ctx.db.query("conversations").collect()).length);
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: id });
    await drain();
    expect((await rowsOf(s))[0]).toMatchObject({ status: "sent", conversationId: otherConv });
    expect(await t.run(async (ctx) => (await ctx.db.query("conversations").collect()).length)).toBe(convsBefore);
  });
});

describe("grupo, idempotência e falha", () => {
  test("aprovar um grupo pendente (cascata): UMA mensagem ao titular, texto para N pessoas", async () => {
    const s = await setup();
    const ids = await t.run(async (ctx) => {
      const member = (await ctx.db.get(s.admin.memberId))!;
      const r = await bookPartyCore(ctx, {
        organizationId: s.orgId, serviceId: s.serviceId, startTime: at(10), contactId: s.contactId, conversationId: s.conversationId,
        companions: [{ guestName: "Acompanhante" }], actor: { type: "human", member, via: "app" }, origin: "staff", initialStatus: "pending_approval", now: Date.now(),
      });
      if (!r.ok) throw new Error("grupo não marcado");
      return r.appointmentIds;
    });
    expect(ids).toHaveLength(2);
    // Aprovar a pessoa ACOMPANHANTE (sem contato): a cascata aprova o grupo; o aviso vai ao titular.
    await admin(s).mutation(api.schedulingMutations.setAppointmentStatus, { organizationId: s.orgId, appointmentId: ids[1], to: "scheduled" });
    await drain();
    const msgs = await noticeMessages(s);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].content).toBe("Olá! O pedido de Corte para 2 pessoas foi aprovado: está marcado para segunda-feira, 15/06, às 10:00.");
    expect(await rowsOf(s)).toHaveLength(1);
  });

  test("envio repetido (reexecução do scheduler) = no máximo uma mensagem", async () => {
    const s = await setup();
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: await book(s) });
    const [row] = await rowsOf(s);
    expect(await t.mutation(internal.schedulingCustomerNotices.internalDeliver, { noticeId: row._id })).toBe("sent");
    expect(await t.mutation(internal.schedulingCustomerNotices.internalDeliver, { noticeId: row._id })).toBe("noop");
    await drain();
    expect(await noticeMessages(s)).toHaveLength(1);
  });

  test("mesmo ato enfileirado duas vezes (mesmo relógio) = uma linha", async () => {
    const s = await setup();
    const id = await bookPending(s);
    await t.run(async (ctx) => {
      const a = (await ctx.db.get(id))!;
      const member = (await ctx.db.get(s.admin.memberId))!;
      const args = {
        appointment: { ...a, status: "scheduled" as const },
        action: "update" as const,
        actor: { type: "human" as const, member, via: "app" as const },
        before: { status: "pending_approval" },
        metadata: { statusChange: true },
        now: 777,
      };
      await maybeQueueCustomerNotice(ctx, args);
      await maybeQueueCustomerNotice(ctx, args);
    });
    expect((await rowsOf(s)).filter((r) => r.createdAt === 777)).toHaveLength(1);
  });

  test("erro ao enfileirar nunca derruba o ato (o gancho engole e registra)", async () => {
    const s = await setup();
    const id = await bookPending(s);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await t.run(async (ctx) => {
      const a = (await ctx.db.get(id))!;
      const member = (await ctx.db.get(s.admin.memberId))!;
      const broken = { ...ctx, db: ctx.db, scheduler: { runAfter: () => Promise.reject(new Error("scheduler caiu")) } } as unknown as typeof ctx;
      await expect(
        maybeQueueCustomerNotice(broken, {
          appointment: { ...a, status: "scheduled" }, action: "update", actor: { type: "human", member, via: "app" },
          before: { status: "pending_approval" }, metadata: { statusChange: true }, now: 778,
        })
      ).resolves.toBeUndefined();
    });
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  test("C1 (equipe já falou no chat): avisos do ato marcados already_told_in_chat", async () => {
    const s = await setup();
    const id = await bookPending(s);
    await t.run(async (ctx) => {
      const a = (await ctx.db.get(id))!;
      const member = (await ctx.db.get(s.admin.memberId))!;
      await maybeQueueCustomerNotice(ctx, {
        appointment: { ...a, status: "scheduled" }, action: "update", actor: { type: "human", member, via: "app" },
        before: { status: "pending_approval" }, metadata: { statusChange: true }, now: 779,
      });
      expect(await suppressCustomerNoticesOfAct(ctx, { organizationId: s.orgId, actAt: 779, reason: "already_told_in_chat" })).toBe(1);
    });
    expect((await rowsOf(s)).find((r) => r.createdAt === 779)).toMatchObject({ status: "skipped", reason: "already_told_in_chat" });
  });
});

describe("consultas da tela", () => {
  test("getCustomerNoticePlan: canal ou motivo; null sem agenda:edit", async () => {
    const s = await setup();
    const id = await book(s);
    const plan = await admin(s).query(api.schedulingCustomerNotices.getCustomerNoticePlan, { organizationId: s.orgId, appointmentId: id, action: "cancel", now: NOW });
    expect(plan).toEqual({ willNotify: true, channel: "WhatsApp" });
    assertMatchesReturns(plan, notices.getCustomerNoticePlan);
    await t.run((ctx) => ctx.db.patch(s.contactId, { relation: "team" }));
    const no = await admin(s).query(api.schedulingCustomerNotices.getCustomerNoticePlan, { organizationId: s.orgId, appointmentId: id, action: "reschedule", now: NOW });
    expect(no).toMatchObject({ willNotify: false, reason: "not_a_client" });
    expect(no?.reasonLabel).toBeTruthy();
    assertMatchesReturns(no, notices.getCustomerNoticePlan);
    expect(
      await t.withIdentity(identityOf(s.viewAll)).query(api.schedulingCustomerNotices.getCustomerNoticePlan, { organizationId: s.orgId, appointmentId: id, action: "cancel", now: NOW })
    ).toBeNull();
    expect(
      await t.withIdentity(identityOf(s.outsider)).query(api.schedulingCustomerNotices.getCustomerNoticePlan, { organizationId: s.orgId, appointmentId: id, action: "cancel", now: NOW })
    ).toBeNull();
  });

  test("getCustomerNoticePlan sem aceite: org_disabled (a tela esconde a linha)", async () => {
    const s = await setup({ ack: false });
    const id = await book(s);
    expect(await admin(s).query(api.schedulingCustomerNotices.getCustomerNoticePlan, { organizationId: s.orgId, appointmentId: id, action: "cancel", now: NOW })).toMatchObject({
      willNotify: false, reason: "org_disabled",
    });
  });

  test("previewNoticeTexts (só manage) e listForAppointment", async () => {
    const s = await setup();
    const prev = await admin(s).query(api.schedulingCustomerNotices.previewNoticeTexts, { organizationId: s.orgId, now: NOW });
    assertMatchesReturns(prev, notices.previewNoticeTexts);
    expect(prev?.serviceName).toBe("Corte");
    expect(prev?.rescheduled).toBe(
      "Olá! Seu horário de Corte foi remarcado: de sábado, 13/06, às 10:00 para domingo, 14/06, às 14:00. Se esse horário não for bom, é só responder por aqui."
    );
    expect(await t.withIdentity(identityOf(s.agent)).query(api.schedulingCustomerNotices.previewNoticeTexts, { organizationId: s.orgId, now: NOW })).toBeNull();

    const id = await book(s);
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: id });
    await drain();
    const list = await admin(s).query(api.schedulingCustomerNotices.listForAppointment, { organizationId: s.orgId, appointmentId: id });
    assertMatchesReturns(list, notices.listForAppointment);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ event: "cancelled", status: "sent", channel: "WhatsApp" });
  });
});

describe("Copiloto (duas fases) e REST", () => {
  const copilot = async (s: S) => {
    const thread = await t.run((ctx) => ctx.db.insert("copilotThreads", { organizationId: s.orgId, memberId: s.admin.memberId, createdAt: NOW, updatedAt: NOW }));
    const read = (name: string, args: Record<string, unknown>): Promise<any> =>
      t.query(internal.copilot.internalRunCopilotReadTool, { name, argsJson: JSON.stringify(args), organizationId: s.orgId, memberId: s.admin.memberId, now: Date.now(), threadId: thread });
    const write = (name: string, args: Record<string, unknown>): Promise<any> =>
      t.mutation(internal.copilot.internalRunCopilotWriteTool, { name, argsJson: JSON.stringify(args), organizationId: s.orgId, memberId: s.admin.memberId, threadId: thread });
    const ref = async () => (await read("getAgendaDay", { date: "2026-06-15" })).itens[0].ref as string;
    return { write, ref };
  };

  test("prévia diz se o cliente será avisado; confirmar envia; 'sem avisar' (avisarCliente:false) não envia", async () => {
    const s = await setup();
    await book(s);
    const cp = await copilot(s);
    const r = await cp.write("cancelAppointment", { ref: await cp.ref(), reason: "interno" });
    expect(r.preview).toContain("O cliente será avisado pelo WhatsApp");
    expect(r.preview).toContain("O motivo não vai ao cliente.");
    expect(await rowsOf(s)).toHaveLength(0); // a prévia não enfileira nada
    await admin(s).mutation(api.copilot.confirmPendingAction, { pendingActionId: r.pendingActionId });
    await drain();
    expect(await noticeMessages(s)).toHaveLength(1);
    expect((await rowsOf(s))[0]).toMatchObject({ status: "sent", actorVia: "copilot" });

    const s2 = await setup();
    await book(s2);
    const cp2 = await copilot(s2);
    const r2 = await cp2.write("cancelAppointment", { ref: await cp2.ref(), avisarCliente: false });
    expect(r2.preview).toContain("O cliente NÃO será avisado (você pediu para não avisar).");
    await admin(s2).mutation(api.copilot.confirmPendingAction, { pendingActionId: r2.pendingActionId });
    await drain();
    expect(await noticeMessages(s2)).toHaveLength(0);
    expect((await rowsOf(s2))[0]).toMatchObject({ status: "skipped", reason: "skipped_by_actor" });
  });

  test("org sem aceite: a prévia mantém o texto antigo ('NÃO é avisado por aqui')", async () => {
    const s = await setup({ ack: false });
    await book(s);
    const cp = await copilot(s);
    const r = await cp.write("cancelAppointment", { ref: await cp.ref(), avisarCliente: false });
    expect(r.preview).toContain("O cliente NÃO é avisado por aqui.");
    expect(r.preview).not.toContain("você pediu");
  });

  test("REST: notifyCustomer não booleano = 400; false = skipped_by_actor; ausente = envia (via rest)", async () => {
    const s = await setup();
    const KEY = "hnb_test_notice_manage_key_0001";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(KEY));
    const keyHash = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
    await t.run((ctx) => ctx.db.insert("apiKeys", { organizationId: s.orgId, teamMemberId: s.admin.memberId, name: "k", keyHash, isActive: true, createdAt: Date.now() }));
    const cancel = (body: Record<string, unknown>) =>
      t.fetch("/api/v1/scheduling/appointments/cancel", { method: "POST", headers: { "X-API-Key": KEY, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const a1 = await book(s, at(9));
    expect((await cancel({ appointmentId: a1, notifyCustomer: "sim" })).status).toBe(400);
    expect((await appt(a1))?.status).toBe("scheduled");
    expect((await cancel({ appointmentId: a1, notifyCustomer: false })).status).toBe(200);
    const a2 = await book(s, at(11));
    expect((await cancel({ appointmentId: a2 })).status).toBe(200);
    await drain();
    const rows = await rowsOf(s);
    expect(rows.find((r) => r.appointmentId === a1)).toMatchObject({ status: "skipped", reason: "skipped_by_actor", actorVia: "rest" });
    expect(rows.find((r) => r.appointmentId === a2)).toMatchObject({ status: "sent", actorVia: "rest" });
  });
});
