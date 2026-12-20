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
/**
 * A resposta da IA da rodada que mudou o horário SAIU (a mensagem que `internalCommitAiReply` grava). Sem ela, o ato da
 * IA entra na fila do aviso como ato da equipe (`schedCustomerNoticeAiAct.test.ts`).
 */
const aiReplied = (s: S, aiId: Id<"teamMembers">) =>
  t.run(async (ctx) => {
    await ctx.db.insert("messages", {
      organizationId: s.orgId, conversationId: s.conversationId, direction: "outbound", senderType: "ai", senderId: aiId,
      content: "Pronto!", contentType: "text", isInternal: false, createdAt: Date.now() + 1,
    } as never);
  });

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
    // Carimbo de contato (PR-B): aviso da agenda é automático, nunca contato da equipe.
    const noticeLead = await t.run((ctx) => ctx.db.get(s.leadId));
    expect(noticeLead?.lastAutomatedMessageAt).toBe(msgs[0].createdAt);
    expect(noticeLead?.lastTeamContactAt).toBeUndefined();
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

  test("IA (com a resposta dela entregue), sistema (job, como o contato excluído do #220) e 'o cliente cancelou' NUNCA avisam", async () => {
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
    await aiReplied(s, aiMemberId);
    await t.mutation(internal.schedulingMutations.internalCancelAppointment, {
      organizationId: s.orgId, appointmentId: a2, actor: { type: "system", via: "job" }, byClass: "system", reason: "contato excluído",
    } as never);
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: a3, cancelledBy: "client" });
    await drain();
    expect([(await appt(a1))?.status, (await appt(a2))?.status, (await appt(a3))?.status]).toEqual(["cancelled", "cancelled", "cancelled"]);
    // Só o ato da IA grava linha (espera a resposta dela) e ela fecha sem mensagem: o cliente soube pela conversa.
    expect((await rowsOf(s)).map((r) => [r.appointmentId, r.status, r.reason])).toEqual([[a1, "skipped", "customer_changed"]]);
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

  test("desfazer a remarcação logo depois: o aviso pendente não sai (estado de volta ao conhecido)", async () => {
    const s = await setup();
    const id = await book(s);
    const r = await admin(s).mutation(api.schedulingMutations.rescheduleAppointment, { organizationId: s.orgId, appointmentId: id, startTime: at(14) });
    await admin(s).mutation(api.schedulingMutations.undoBooking, { organizationId: s.orgId, appointmentIds: [r.appointmentId] });
    await drain();
    expect(await noticeMessages(s)).toHaveLength(0);
    const rows = await rowsOf(s);
    expect(rows).toHaveLength(1); // o desfazer em si não enfileira aviso
    expect(rows[0]).toMatchObject({ status: "skipped", reason: "reverted_to_known_time" });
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
    // Entrega com carimbo velho (um ato posterior reagendou) = no-op; a do carimbo atual envia uma vez.
    expect(await t.mutation(internal.schedulingCustomerNotices.internalDeliver, { noticeId: row._id, version: (row.version ?? 0) - 1 })).toBe("noop");
    expect(await t.mutation(internal.schedulingCustomerNotices.internalDeliver, { noticeId: row._id, version: row.version })).toBe("sent");
    expect(await t.mutation(internal.schedulingCustomerNotices.internalDeliver, { noticeId: row._id, version: row.version })).toBe("noop");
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
      await ctx.db.patch(id, { status: "scheduled" });
      const a = (await ctx.db.get(id))!;
      const member = (await ctx.db.get(s.admin.memberId))!;
      await maybeQueueCustomerNotice(ctx, {
        appointment: a, action: "update", actor: { type: "human", member, via: "app" },
        before: { status: "pending_approval" }, metadata: { statusChange: true }, now: 779,
      });
      expect(await suppressCustomerNoticesOfAct(ctx, { reason: "already_told_in_chat", now: 779 })).toBe(1);
    });
    // A escolha fica na linha; a entrega decide (e registra o que o cliente passou a conhecer).
    expect((await rowsOf(s)).find((r) => r.createdAt === 779)).toMatchObject({ status: "pending", choice: "already_told_in_chat" });
    await drain();
    expect((await rowsOf(s)).find((r) => r.createdAt === 779)).toMatchObject({ status: "skipped", reason: "already_told_in_chat", toldStatus: "booked" });
    expect(await noticeMessages(s)).toHaveLength(0);
  });

  test("'não avisar' só atinge o aviso que ESTA transação criou (nunca outro do mesmo relógio)", async () => {
    const s = await setup();
    const id = await book(s);
    // Aviso de outro ato, mesmo relógio, em outra transação.
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: id });
    const [other] = await rowsOf(s);
    expect(other.status).toBe("pending");
    expect(await t.run((ctx) => suppressCustomerNoticesOfAct(ctx, { reason: "skipped_by_actor", now: other.createdAt }))).toBe(0);
    expect((await rowsOf(s))[0].status).toBe("pending");
  });

  test("envio que lança (fuso quebrado): subtransação desfeita, linha vai a 'error' (não fica pendente)", async () => {
    const s = await setup();
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: await book(s) });
    await t.run(async (ctx) => {
      const org = (await ctx.db.get(s.orgId))!;
      await ctx.db.patch(s.orgId, { settings: { ...org.settings, timezone: "Fuso/Inexistente" } });
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await drain();
    warn.mockRestore();
    expect((await rowsOf(s))[0]).toMatchObject({ status: "skipped", reason: "error" });
    expect(await noticeMessages(s)).toHaveLength(0);
  });

  test("grupo: cancelar conta só quem ESTE ato cancelou (acompanhante cancelado antes fica fora do 'N pessoas')", async () => {
    const s = await setup();
    const ids = await t.run(async (ctx) => {
      const member = (await ctx.db.get(s.admin.memberId))!;
      const r = await bookPartyCore(ctx, {
        organizationId: s.orgId, serviceId: s.serviceId, startTime: at(10), contactId: s.contactId, conversationId: s.conversationId,
        companions: [{ guestName: "A1" }, { guestName: "A2" }], actor: { type: "human", member, via: "app" }, origin: "staff", now: Date.now(),
      });
      if (!r.ok) throw new Error("grupo não marcado");
      return r.appointmentIds;
    });
    // Um acompanhante cancelado antes (pela equipe, "Não avisar desta vez"), depois o titular e o outro.
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: ids[2], notifyCustomer: false });
    vi.setSystemTime(Date.now() + 1000);
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: ids[0] });
    vi.setSystemTime(Date.now() + 1000);
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: ids[1], notifyCustomer: false });
    await drain();
    const msgs = await noticeMessages(s);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].content).toContain("Seu horário de Corte de segunda-feira");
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

  test("REST/MCP: padrão NÃO avisa (api_not_requested); true avisa; false = skipped_by_actor; não booleano = 400", async () => {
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
    const a3 = await book(s, at(13));
    expect((await cancel({ appointmentId: a3, notifyCustomer: true })).status).toBe(200);
    await drain();
    const rows = await rowsOf(s);
    expect(rows.find((r) => r.appointmentId === a1)).toMatchObject({ status: "skipped", reason: "skipped_by_actor", actorVia: "rest" });
    expect(rows.find((r) => r.appointmentId === a2)).toMatchObject({ status: "skipped", reason: "api_not_requested", actorVia: "rest" });
    expect(rows.find((r) => r.appointmentId === a3)).toMatchObject({ status: "sent", actorVia: "rest" });
    expect(await noticeMessages(s)).toHaveLength(1);
  });
});

describe("revisão: dois atos antes do envio, desfazer, canal e permissões", () => {
  const reschedule = (s: S, id: Id<"schedAppointments">, startTime: number) =>
    admin(s).mutation(api.schedulingMutations.rescheduleAppointment, { organizationId: s.orgId, appointmentId: id, startTime });

  test("T0 → T1 → T2 em segundos: UMA mensagem 'de T0 para T2' (o cliente só conhecia T0)", async () => {
    const s = await setup();
    const id = await book(s);
    const r1 = await reschedule(s, id, at(14));
    vi.setSystemTime(Date.now() + 2_000);
    await reschedule(s, r1.appointmentId, at(15));
    await drain();
    const msgs = await noticeMessages(s);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].content).toContain("de segunda-feira, 15/06, às 10:00 para segunda-feira, 15/06, às 15:00");
    const rows = await rowsOf(s);
    expect(rows.map((r) => `${r.status}:${r.reason ?? ""}`)).toEqual(["sent:"]); // uma linha por cadeia
  });

  test("remarcar T0 → T1 e logo cancelar: 'seu horário de T0 foi cancelado'", async () => {
    const s = await setup();
    const id = await book(s);
    const r1 = await reschedule(s, id, at(14));
    vi.setSystemTime(Date.now() + 2_000);
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: r1.appointmentId });
    await drain();
    const msgs = await noticeMessages(s);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].content).toBe("Olá! Seu horário de Corte de segunda-feira, 15/06, às 10:00 foi cancelado. Se quiser marcar outro horário, é só responder por aqui.");
  });

  test("A → B → A antes do envio: nenhuma mensagem (reverted_to_known_time)", async () => {
    const s = await setup();
    const id = await book(s);
    const r1 = await reschedule(s, id, at(14));
    vi.setSystemTime(Date.now() + 2_000);
    await reschedule(s, r1.appointmentId, at(10));
    await drain();
    expect(await noticeMessages(s)).toHaveLength(0);
    expect((await rowsOf(s)).map((r) => r.reason)).toEqual(["reverted_to_known_time"]);
  });

  test("aprovar e logo cancelar: o cliente só conhecia o PEDIDO → recusa do pedido", async () => {
    const s = await setup();
    const p = await bookPending(s);
    await admin(s).mutation(api.schedulingMutations.setAppointmentStatus, { organizationId: s.orgId, appointmentId: p, to: "scheduled" });
    vi.setSystemTime(Date.now() + 2_000);
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: p });
    await drain();
    const msgs = await noticeMessages(s);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].content).toContain("Não foi possível confirmar seu pedido de Corte para segunda-feira, 15/06, às 10:00");
  });

  test("desfazer depois do envio: getUndoNoticeState e a prévia do Copiloto dizem que o cliente já foi avisado", async () => {
    const s = await setup();
    const id = await book(s);
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: id });
    expect(await admin(s).query(api.schedulingCustomerNotices.getUndoNoticeState, { organizationId: s.orgId, appointmentId: id })).toEqual({});
    await drain();
    const after = await admin(s).query(api.schedulingCustomerNotices.getUndoNoticeState, { organizationId: s.orgId, appointmentId: id });
    assertMatchesReturns(after, notices.getUndoNoticeState);
    expect(after?.customerAlreadyNotified).toMatchObject({ event: "cancelled", conversationId: s.conversationId });
    expect(await t.withIdentity(identityOf(s.viewAll)).query(api.schedulingCustomerNotices.getUndoNoticeState, { organizationId: s.orgId, appointmentId: id })).toBeNull();
  });

  test("Copiloto: a prévia do desfazer do cancelamento diz que o cliente já recebeu o aviso", async () => {
    const s = await setup();
    const id = await book(s);
    const thread = await t.run((ctx) => ctx.db.insert("copilotThreads", { organizationId: s.orgId, memberId: s.admin.memberId, createdAt: NOW, updatedAt: NOW }));
    // A referência vem da leitura ANTES de cancelar (cancelado não aparece no dia).
    const day: any = await t.query(internal.copilot.internalRunCopilotReadTool, {
      name: "getAgendaDay", argsJson: JSON.stringify({ date: "2026-06-15" }), organizationId: s.orgId, memberId: s.admin.memberId, now: Date.now(), threadId: thread,
    });
    const ref = day.itens[0].ref as string;
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: id });
    const undo = () =>
      t.mutation(internal.copilot.internalRunCopilotWriteTool, {
        name: "undoAppointmentChange", argsJson: JSON.stringify({ ref }), organizationId: s.orgId, memberId: s.admin.memberId, threadId: thread,
      }) as Promise<any>;
    expect((await undo()).preview).not.toContain("já recebeu");
    await drain();
    expect((await undo()).preview).toContain("O cliente já recebeu o aviso de cancelamento. Combine com ele pela conversa");
  });

  test("conversa do agendamento falha no canal: tenta a outra 1:1 apta do contato", async () => {
    const s = await setup();
    const id = await book(s);
    const other = await t.run(async (ctx) => {
      const now = Date.now();
      return await ctx.db.insert("conversations", {
        organizationId: s.orgId, leadId: s.leadId, channel: "whatsapp", channelConfigId: s.configId, status: "active", messageCount: 0, lastInboundAt: now - 60_000, createdAt: now, updatedAt: now,
      });
    });
    await t.run(async (ctx) => {
      const now = Date.now();
      const dead = await ctx.db.insert("channelConfigs", {
        organizationId: s.orgId, channel: "whatsapp", provider: "bridge", displayName: "Antigo", bridgeSessionState: "logged_out", status: "active", createdAt: now, updatedAt: now,
      });
      await ctx.db.patch(s.conversationId, { channelConfigId: dead, lastInboundAt: now });
    });
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: id });
    await drain();
    expect((await rowsOf(s))[0]).toMatchObject({ status: "sent", conversationId: other });
  });

  test("Instagram/Messenger sem identidade do contato no config: não envia (no_channel_identity)", async () => {
    const s = await setup();
    const id = await book(s);
    const igConfig = await t.run(async (ctx) => {
      const now = Date.now();
      const org = (await ctx.db.get(s.orgId))!;
      await ctx.db.patch(s.orgId, { settings: { ...org.settings, modules: { ...org.settings.modules, metaMessaging: true } } });
      const cfg = (await ctx.db.insert("channelConfigs", { organizationId: s.orgId, channel: "instagram", displayName: "IG", status: "active", createdAt: now, updatedAt: now } as never)) as Id<"channelConfigs">;
      await ctx.db.patch(s.conversationId, { channel: "instagram", channelConfigId: cfg, lastInboundAt: now });
      return cfg;
    });
    const plan = () => admin(s).query(api.schedulingCustomerNotices.getCustomerNoticePlan, { organizationId: s.orgId, appointmentId: id, action: "cancel", now: Date.now() });
    expect(await plan()).toMatchObject({ willNotify: false, reason: "no_channel_identity" });
    await t.run((ctx) =>
      ctx.db.insert("contactChannelIdentities", { organizationId: s.orgId, contactId: s.contactId, channelConfigId: igConfig, kind: "instagram", externalId: "ig-1", createdAt: Date.now() } as never)
    );
    expect(await plan()).toMatchObject({ willNotify: true, channel: "Instagram" });
  });

  test("ligar exige conta com e-mail (como o aceite do 'marca sozinha')", async () => {
    const s = await setup({ ack: false });
    const noEmail = await t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", { name: "Sem email" });
      await ctx.db.insert("teamMembers", { organizationId: s.orgId, userId, name: "Sem email", role: "admin", type: "human", status: "active", createdAt: Date.now(), updatedAt: Date.now() });
      return userId;
    });
    await expect(
      t.withIdentity({ subject: `${noEmail}|s1` }).mutation(api.schedulingConfig.updateSettings, { organizationId: s.orgId, patch: { customerNotices: { enabled: true } } })
    ).rejects.toThrow(/conta com e-mail/);
  });

  test("histórico para view_own: motivo sobre o contato vira 'não avisado' genérico; view_all vê o motivo", async () => {
    const s = await setup();
    const appointmentId = await book(s);
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId });
    await t.run((ctx) => ctx.db.patch(s.contactId, { relation: "supplier" }));
    await drain();
    await t.run((ctx) => ctx.db.patch(appointmentId, { createdBy: s.viewOwn.memberId }));
    const own = await t.withIdentity(identityOf(s.viewOwn)).query(api.schedulingCustomerNotices.listForAppointment, { organizationId: s.orgId, appointmentId });
    expect(own).toHaveLength(1);
    expect((own[0] as { reason?: string }).reason).toBeUndefined();
    expect((own[0] as { reasonLabel?: string }).reasonLabel).toBe("não foi possível avisar o cliente");
    const all = await t.withIdentity(identityOf(s.viewAll)).query(api.schedulingCustomerNotices.listForAppointment, { organizationId: s.orgId, appointmentId });
    expect(all[0]).toMatchObject({ reason: "not_a_client" });
  });

  test("última mensagem do cliente: o aviso não troca a prévia/direção da lista (a pergunta dele não some)", async () => {
    const s = await setup();
    const id = await book(s);
    await t.run((ctx) => ctx.db.patch(s.conversationId, { lastMessageDirection: "inbound", lastMessagePreview: "Posso levar meu filho?" }));
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: id });
    await drain();
    expect(await noticeMessages(s)).toHaveLength(1);
    const conv = await t.run((ctx) => ctx.db.get(s.conversationId));
    expect(conv).toMatchObject({ lastMessageDirection: "inbound", lastMessagePreview: "Posso levar meu filho?" });
  });
});

describe("re-revisão: desfazer o 2º ato devolve a palavra ao 1º aviso; grupo; prévia do desfazer", () => {
  const reschedule = (s: S, id: Id<"schedAppointments">, startTime: number) =>
    admin(s).mutation(api.schedulingMutations.rescheduleAppointment, { organizationId: s.orgId, appointmentId: id, startTime });
  const later = () => vi.setSystemTime(Date.now() + 2_000);
  const undoState = (s: S, id: Id<"schedAppointments">) =>
    admin(s).query(api.schedulingCustomerNotices.getUndoNoticeState, { organizationId: s.orgId, appointmentId: id });

  test("T0 → T1 → T2 e desfazer a 2ª (undoBooking): sai 'de T0 para T1' (o 1º aviso não foi apagado)", async () => {
    const s = await setup();
    const id = await book(s);
    const r1 = await reschedule(s, id, at(14));
    later();
    const r2 = await reschedule(s, r1.appointmentId, at(15));
    await admin(s).mutation(api.schedulingMutations.undoBooking, { organizationId: s.orgId, appointmentIds: [r2.appointmentId] });
    await drain();
    expect((await appt(r1.appointmentId))).toMatchObject({ status: "scheduled", startTime: at(14) });
    const msgs = await noticeMessages(s);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].content).toContain("de segunda-feira, 15/06, às 10:00 para segunda-feira, 15/06, às 14:00");
    // Uma linha só para a cadeia, apontando para o agendamento vivo.
    const rows = await rowsOf(s);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "sent", appointmentId: r1.appointmentId, event: "rescheduled", knownStartTime: at(10) });
  });

  test("T0 → T1, cancelar e desfazer o cancelamento: sai 'de T0 para T1'", async () => {
    const s = await setup();
    const id = await book(s);
    const r1 = await reschedule(s, id, at(14));
    later();
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: r1.appointmentId });
    later();
    await admin(s).mutation(api.schedulingMutations.undoAppointmentStatus, { organizationId: s.orgId, appointmentId: r1.appointmentId });
    await drain();
    expect((await appt(r1.appointmentId))?.status).toBe("scheduled");
    const msgs = await noticeMessages(s);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].content).toContain("de segunda-feira, 15/06, às 10:00 para segunda-feira, 15/06, às 14:00");
  });

  test("aprovar, cancelar e desfazer o cancelamento: o cliente recebe a aprovação", async () => {
    const s = await setup();
    const p = await bookPending(s);
    await admin(s).mutation(api.schedulingMutations.setAppointmentStatus, { organizationId: s.orgId, appointmentId: p, to: "scheduled" });
    later();
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: p });
    later();
    await admin(s).mutation(api.schedulingMutations.undoAppointmentStatus, { organizationId: s.orgId, appointmentId: p });
    await drain();
    expect((await appt(p))?.status).toBe("scheduled");
    const msgs = await noticeMessages(s);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].content).toBe("Olá! Seu pedido de Corte foi aprovado: está marcado para segunda-feira, 15/06, às 10:00.");
  });

  test("cadeia de três (T0 → T1 → T2 → T3) e desfazer a 3ª: UMA mensagem 'de T0 para T2'", async () => {
    const s = await setup();
    const id = await book(s);
    const r1 = await reschedule(s, id, at(13));
    later();
    const r2 = await reschedule(s, r1.appointmentId, at(14));
    later();
    const r3 = await reschedule(s, r2.appointmentId, at(15));
    await admin(s).mutation(api.schedulingMutations.undoBooking, { organizationId: s.orgId, appointmentIds: [r3.appointmentId] });
    await drain();
    const msgs = await noticeMessages(s);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].content).toContain("de segunda-feira, 15/06, às 10:00 para segunda-feira, 15/06, às 14:00");
    expect((await rowsOf(s)).map((r) => `${r.status}:${r.reason ?? ""}`)).toEqual(["sent:"]);
  });

  test("cadeia de três sem desfazer: UMA mensagem 'de T0 para T3'", async () => {
    const s = await setup();
    const id = await book(s);
    const r1 = await reschedule(s, id, at(13));
    later();
    const r2 = await reschedule(s, r1.appointmentId, at(14));
    later();
    await reschedule(s, r2.appointmentId, at(15));
    await drain();
    const msgs = await noticeMessages(s);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].content).toContain("de segunda-feira, 15/06, às 10:00 para segunda-feira, 15/06, às 15:00");
  });

  test("grupo: remarcar o titular e logo cancelar o acompanhante não funde avisos de pessoas diferentes", async () => {
    const s = await setup();
    const ids = await t.run(async (ctx) => {
      const member = (await ctx.db.get(s.admin.memberId))!;
      const r = await bookPartyCore(ctx, {
        organizationId: s.orgId, serviceId: s.serviceId, startTime: at(10), contactId: s.contactId, conversationId: s.conversationId,
        companions: [{ guestName: "A1" }], actor: { type: "human", member, via: "app" }, origin: "staff", now: Date.now(),
      });
      if (!r.ok) throw new Error("grupo não marcado");
      return r.appointmentIds;
    });
    const r1 = await reschedule(s, ids[0], at(14));
    later();
    const companion = (await appt(ids[1]))!;
    if (companion.status !== "cancelled") {
      await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: ids[1] });
    }
    await drain();
    const rows = await rowsOf(s);
    const titularRow = rows.find((r) => r.appointmentId === r1.appointmentId);
    expect(titularRow?.status).toBe("sent");
    expect((await noticeMessages(s)).some((m) => m.content.includes("para segunda-feira, 15/06, às 14:00"))).toBe(true);
  });

  test("getUndoNoticeState: cancelar avisado, desfazer, cancelar de novo sem avisar → ainda avisa que o cliente sabe do cancelamento", async () => {
    const s = await setup();
    const id = await book(s);
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: id });
    await drain();
    later();
    await admin(s).mutation(api.schedulingMutations.undoAppointmentStatus, { organizationId: s.orgId, appointmentId: id });
    later();
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: id, notifyCustomer: false });
    await drain();
    const state = await undoState(s, id);
    assertMatchesReturns(state, notices.getUndoNoticeState);
    expect(state?.customerAlreadyNotified).toMatchObject({ event: "cancelled", conversationId: s.conversationId });
  });

  test("X1: desfazer ENTRE as duas entregas (T0 → T1, T1 → T2, entrega do 1º, desfaz o 2º): sai 'de T0 para T1'", async () => {
    const s = await setup();
    const id = await book(s);
    const r1 = await reschedule(s, id, at(14));
    vi.setSystemTime(Date.now() + 8_000);
    const r2 = await reschedule(s, r1.appointmentId, at(15));
    // A entrega agendada pelo 1º ato vence aqui (carimbo velho = no-op).
    vi.setSystemTime(Date.now() + 2_500);
    await admin(s).mutation(api.schedulingMutations.undoBooking, { organizationId: s.orgId, appointmentIds: [r2.appointmentId] });
    await drain();
    const msgs = await noticeMessages(s);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].content).toContain("de segunda-feira, 15/06, às 10:00 para segunda-feira, 15/06, às 14:00");
  });

  test("X2: cancelar, desfazer, cancelar de novo (na janela) = UMA mensagem; remarcar, cancelar, desfazer, cancelar = UMA citando T0", async () => {
    const s = await setup();
    const id = await book(s);
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: id });
    later();
    await admin(s).mutation(api.schedulingMutations.undoAppointmentStatus, { organizationId: s.orgId, appointmentId: id });
    later();
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: id });
    await drain();
    expect((await noticeMessages(s)).map((m) => m.content)).toEqual([
      "Olá! Seu horário de Corte de segunda-feira, 15/06, às 10:00 foi cancelado. Se quiser marcar outro horário, é só responder por aqui.",
    ]);

    // (Desfazer uma aprovação não existe no produto: "Não há o que desfazer".)
    const s2 = await setup();
    const id2 = await book(s2);
    const r1 = await reschedule(s2, id2, at(14));
    later();
    await admin(s2).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s2.orgId, appointmentId: r1.appointmentId });
    later();
    await admin(s2).mutation(api.schedulingMutations.undoAppointmentStatus, { organizationId: s2.orgId, appointmentId: r1.appointmentId });
    later();
    await admin(s2).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s2.orgId, appointmentId: r1.appointmentId });
    await drain();
    expect((await noticeMessages(s2)).map((m) => m.content)).toEqual([
      "Olá! Seu horário de Corte de segunda-feira, 15/06, às 10:00 foi cancelado. Se quiser marcar outro horário, é só responder por aqui.",
    ]);
  });

  test("getUndoNoticeState: aviso enviado que continua verdade depois do desfazer não alerta", async () => {
    const s = await setup();
    const id = await book(s);
    const r1 = await reschedule(s, id, at(14));
    await drain();
    // Remarcação avisada; cancelar sem avisar: desfazer o cancelamento volta ao horário que o cliente conhece.
    later();
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: r1.appointmentId, notifyCustomer: false });
    await drain();
    expect(await undoState(s, r1.appointmentId)).toEqual({});
  });
});

describe("rodada 5: proposta reconciliada, 'não avisar' = avisou por outro meio, ato do cliente na janela", () => {
  const reschedule = (s: S, id: Id<"schedAppointments">, startTime: number, extra: Record<string, unknown> = {}) =>
    admin(s).mutation(api.schedulingMutations.rescheduleAppointment, { organizationId: s.orgId, appointmentId: id, startTime, ...extra });
  const later = () => vi.setSystemTime(Date.now() + 2_000);
  const aiMember = (s: S) =>
    t.run((ctx) => ctx.db.insert("teamMembers", { organizationId: s.orgId, name: "IA", role: "ai", type: "ai", status: "active", createdAt: Date.now(), updatedAt: Date.now() }));
  /** Agendamento marcado às 10:00 + proposta de remarcação (pedido do cliente pela IA) para as 14:00. */
  const withProposal = async (s: S) => {
    const old = await book(s);
    const aiId = await aiMember(s);
    const r = (await t.mutation(internal.schedulingMutations.internalBookAppointment, {
      organizationId: s.orgId, serviceId: s.serviceId, startTime: at(14), contactId: s.contactId, conversationId: s.conversationId,
      actor: { type: "ai", memberId: aiId, conversationId: s.conversationId }, origin: "ai", rescheduleOfId: old,
    } as never)) as { ok: boolean; status?: string; appointmentId?: Id<"schedAppointments"> };
    expect(r).toMatchObject({ ok: true, status: "pending_approval" });
    return { old, proposal: r.appointmentId!, aiId };
  };

  test("Y1: recusar a proposta, desfazer, recusar de novo (na janela) = UMA mensagem de recusa", async () => {
    const s = await setup();
    const { proposal } = await withProposal(s);
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: proposal });
    later();
    await admin(s).mutation(api.schedulingMutations.undoAppointmentStatus, { organizationId: s.orgId, appointmentId: proposal });
    later();
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: proposal });
    await drain();
    const msgs = await noticeMessages(s);
    expect(msgs.map((m) => m.content)).toEqual([
      "Olá! Não foi possível remarcar seu horário de Corte para segunda-feira, 15/06, às 14:00. O horário de segunda-feira, 15/06, às 10:00 continua marcado.",
    ]);
  });

  test("Y1: recusar e desfazer a recusa na janela = nada (o pedido voltou a aguardar); aprovar = 'a remarcação foi aprovada'", async () => {
    const s = await setup();
    const { proposal } = await withProposal(s);
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: proposal });
    later();
    await admin(s).mutation(api.schedulingMutations.undoAppointmentStatus, { organizationId: s.orgId, appointmentId: proposal });
    await drain();
    expect(await noticeMessages(s)).toHaveLength(0);
    expect((await rowsOf(s)).map((r) => r.reason)).toEqual(["reverted_to_known_time"]);
    await admin(s).mutation(api.schedulingMutations.setAppointmentStatus, { organizationId: s.orgId, appointmentId: proposal, to: "scheduled" });
    await drain();
    expect((await noticeMessages(s)).map((m) => m.content)).toEqual([
      "Olá! A remarcação foi aprovada: seu horário de Corte passou de segunda-feira, 15/06, às 10:00 para segunda-feira, 15/06, às 14:00.",
    ]);
  });

  test("Y2: remarcar 10 → 14 'não avisar' e, depois, 14 → 15 avisando = 'de 14:00 para 15:00' (você avisou por outro meio)", async () => {
    const s = await setup();
    const id = await book(s);
    const r1 = await reschedule(s, id, at(14), { notifyCustomer: false });
    await drain();
    expect(await noticeMessages(s)).toHaveLength(0);
    expect((await rowsOf(s))[0]).toMatchObject({ status: "skipped", reason: "skipped_by_actor", toldStatus: "booked", toldStartTime: at(14) });
    vi.setSystemTime(Date.now() + 24 * 3_600_000 - 1);
    await reschedule(s, r1.appointmentId, at(15, 0, 15));
    await drain();
    const msgs = await noticeMessages(s);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].content).toContain("de segunda-feira, 15/06, às 14:00 para segunda-feira, 15/06, às 15:00");
  });

  test("Y2 na janela: remarcar avisando e logo 'não avisar' = nada sai e o conhecido passa a ser o atual", async () => {
    const s = await setup();
    const id = await book(s);
    const r1 = await reschedule(s, id, at(14));
    later();
    await reschedule(s, r1.appointmentId, at(15), { notifyCustomer: false });
    await drain();
    expect(await noticeMessages(s)).toHaveLength(0);
    expect((await rowsOf(s))[0]).toMatchObject({ reason: "skipped_by_actor", toldStartTime: at(15) });
  });

  test("ato do cliente na janela: a equipe remarca T0 → T1 e a IA cancela a pedido do cliente = nada sai (customer_changed)", async () => {
    const s = await setup();
    const id = await book(s);
    const aiId = await aiMember(s);
    const r1 = await reschedule(s, id, at(14));
    later();
    await t.mutation(internal.schedulingMutations.internalCancelAppointment, {
      organizationId: s.orgId, appointmentId: r1.appointmentId, actor: { type: "ai", memberId: aiId, conversationId: s.conversationId }, byClass: "ai",
    } as never);
    await aiReplied(s, aiId);
    await drain();
    expect(await noticeMessages(s)).toHaveLength(0);
    expect((await rowsOf(s))[0]).toMatchObject({ status: "skipped", reason: "customer_changed", toldStatus: "cancelled" });
  });

  test("Z1: equipe cancela T0 (proposta segue aguardando) e a IA cancela a PROPOSTA na janela = o cancelamento de T0 sai", async () => {
    const s = await setup();
    const { old, proposal, aiId } = await withProposal(s);
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: old });
    expect((await appt(proposal))?.status).toBe("pending_approval");
    later();
    await t.mutation(internal.schedulingMutations.internalCancelAppointment, {
      organizationId: s.orgId, appointmentId: proposal, actor: { type: "ai", memberId: aiId, conversationId: s.conversationId }, byClass: "ai",
    } as never);
    await drain();
    expect((await noticeMessages(s)).map((m) => m.content)).toEqual([
      "Olá! Seu horário de Corte de segunda-feira, 15/06, às 10:00 foi cancelado. Se quiser marcar outro horário, é só responder por aqui.",
    ]);
    expect((await rowsOf(s)).map((r) => r.reason ?? r.status)).not.toContain("customer_changed");
  });

  test("Z1: ato do cliente SÓ na proposta não apaga o que ele sabe de T0 (cancelamento enviado, IA cancela a proposta, desfazer, cancelar = nada repete)", async () => {
    const s = await setup();
    const { old, proposal, aiId } = await withProposal(s);
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: old });
    await drain();
    expect(await noticeMessages(s)).toHaveLength(1);
    await t.mutation(internal.schedulingMutations.internalCancelAppointment, {
      organizationId: s.orgId, appointmentId: proposal, actor: { type: "ai", memberId: aiId, conversationId: s.conversationId }, byClass: "ai",
    } as never);
    later();
    await admin(s).mutation(api.schedulingMutations.undoAppointmentStatus, { organizationId: s.orgId, appointmentId: old });
    later();
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: old });
    await drain();
    expect(await noticeMessages(s)).toHaveLength(1);
  });

  test("cancelar (enviado), desfazer, remarcar = 'remarcado de 10:00 para 14:00' (o cliente achava cancelado)", async () => {
    const s = await setup();
    const id = await book(s);
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: id });
    await drain();
    later();
    await admin(s).mutation(api.schedulingMutations.undoAppointmentStatus, { organizationId: s.orgId, appointmentId: id });
    await drain();
    later();
    await reschedule(s, id, at(14));
    await drain();
    const msgs = await noticeMessages(s);
    expect(msgs).toHaveLength(2);
    expect(msgs[0].content).toContain("foi cancelado");
    expect(msgs[1].content).toContain("remarcado: de segunda-feira, 15/06, às 10:00 para segunda-feira, 15/06, às 14:00");
  });

  test("dois agendamentos diferentes do mesmo cliente na mesma janela = duas mensagens, cada uma correta", async () => {
    const s = await setup();
    const a1 = await book(s, at(9));
    const a2 = await book(s, at(11));
    await reschedule(s, a1, at(13));
    later();
    await admin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: a2 });
    await drain();
    const texts = (await noticeMessages(s)).map((m) => m.content).sort();
    expect(texts).toEqual([
      "Olá! Seu horário de Corte de segunda-feira, 15/06, às 11:00 foi cancelado. Se quiser marcar outro horário, é só responder por aqui.",
      "Olá! Seu horário de Corte foi remarcado: de segunda-feira, 15/06, às 09:00 para segunda-feira, 15/06, às 13:00. Se esse horário não for bom, é só responder por aqui.",
    ]);
  });
});
