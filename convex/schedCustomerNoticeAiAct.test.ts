/// <reference types="vite/client" />
/**
 * Agenda v2, ligação IA remarca/cancela (#231) x aviso ao cliente (#227): o ato da IA a pedido do cliente só conta como
 * "o cliente já sabe" se a resposta da IA daquela rodada SAIU. Resposta descartada depois do commit da mudança (repasse,
 * pausa, teto de respostas, lock perdido, erro, robô) = a mudança entra na fila do aviso como ato da equipe, com as
 * mesmas regras (org sem aceite não grava nada, evento desligado, canal, motivos).
 *
 * A "resposta da IA" aqui é a mensagem de saída `senderType: "ai"` que o commit do Atendente grava; o descarte é a
 * ausência dela (o que `internalCommitAiReply` recusado e o turno que lança deixam na conversa).
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { AI_ACT_NOTICE_MAX_WAIT_MS } from "./lib/schedCustomerNotice";
import { identityOf, seedAgenda } from "./lib/schedTestSeed.test-helper";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

const NOW = new Date("2026-06-12T12:00:00Z").getTime(); // sexta, 09:00 em São Paulo
/** `h:00` em São Paulo (UTC-3) de segunda, 15/06/2026. */
const at = (h: number) => Date.UTC(2026, 5, 15, h + 3, 0);
const WEEKDAYS = [1, 2, 3, 4, 5].map((weekday) => ({ weekday, startMin: 480, endMin: 1080 }));

let t: TestConvex<typeof schema>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  t = convexTest(schema, modules);
});
afterEach(async () => {
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  vi.useRealTimers();
});

async function setup(opts: { notices?: boolean; pending?: boolean } = {}) {
  const s = await seedAgenda(t);
  const extra = await t.run(async (ctx) => {
    const now = Date.now();
    const org = (await ctx.db.get(s.orgId))!;
    await ctx.db.patch(s.orgId, { settings: { ...org.settings, demoMode: true } });
    const configId = await ctx.db.insert("channelConfigs", {
      organizationId: s.orgId, channel: "whatsapp", provider: "bridge", displayName: "WhatsApp Loja",
      bridgeSessionState: "connected", status: "active", createdAt: now, updatedAt: now,
    });
    await ctx.db.patch(s.conversationId, { channelConfigId: configId, lastInboundAt: now - 3_600_000 });
    await ctx.db.patch(s.contactId, { phone: "5511988887777" });
    const room = await ctx.db.insert("schedResources", {
      organizationId: s.orgId, kind: "room", name: "Sala", capacity: 4, weekly: WEEKDAYS, tags: [], sortOrder: 0, active: true, createdAt: now, updatedAt: now,
    });
    const serviceId = await ctx.db.insert("schedServices", {
      organizationId: s.orgId, name: "Corte", durationMin: 60, bufferBeforeMin: 0, bufferAfterMin: 0, priceCents: 9900,
      requirements: [{ role: "Sala", kind: "room", resourceIds: [room] }], sortOrder: 0, active: true, createdAt: now, updatedAt: now,
    });
    await ctx.db.insert("schedSettings", {
      organizationId: s.orgId,
      ...(opts.notices === false ? {} : { customerNotices: { ack: { by: s.admin.memberId, at: now } } }),
      ai: { book: "auto", reschedule: "auto", autoAck: { by: s.admin.memberId, at: now }, firstVisitNeedsApproval: false },
      updatedAt: now,
    } as never);
    const aiId = await ctx.db.insert("teamMembers", { organizationId: s.orgId, name: "IA", role: "ai", type: "ai", status: "active", createdAt: now, updatedAt: now });
    return { serviceId, aiId };
  });
  const admin = t.withIdentity(identityOf(s.admin));
  const booked = await admin.mutation(api.schedulingMutations.bookAppointment, {
    organizationId: s.orgId, serviceId: extra.serviceId, startTime: at(10), contactId: s.contactId, conversationId: s.conversationId,
  });
  const id = booked.appointmentIds[0];
  if (opts.pending) await t.run((ctx) => ctx.db.patch(id, { status: "pending_approval" }));
  const aiActor = { type: "ai" as const, memberId: extra.aiId, conversationId: s.conversationId };
  return { ...s, admin, id, aiId: extra.aiId, aiActor };
}
type Setup = Awaited<ReturnType<typeof setup>>;

/** A IA remarca (troca automática) a pedido do cliente. */
async function aiReschedule(s: Setup, appointmentId: Id<"schedAppointments">, hour: number) {
  const r = (await t.mutation(internal.schedulingMutations.internalRescheduleAppointment, {
    organizationId: s.orgId, appointmentId, actor: s.aiActor, startTime: at(hour),
  } as never)) as { ok: boolean; appointmentId?: Id<"schedAppointments"> };
  if (!r.ok) throw new Error("remarcação da IA recusada");
  return r.appointmentId!;
}

async function aiCancel(s: Setup, appointmentId: Id<"schedAppointments">) {
  await t.mutation(internal.schedulingMutations.internalCancelAppointment, {
    organizationId: s.orgId, appointmentId, actor: s.aiActor, byClass: "ai",
  } as never);
}

/** A resposta da IA daquela rodada SAIU (o que `internalCommitAiReply` grava). */
async function aiReplied(s: Setup, extra: Record<string, unknown> = {}) {
  await t.run(async (ctx) => {
    await ctx.db.insert("messages", {
      organizationId: s.orgId, conversationId: s.conversationId, direction: "outbound", senderType: "ai", senderId: s.aiId,
      content: "Pronto!", contentType: "text", isInternal: false, createdAt: Date.now() + 1, ...extra,
    } as never);
  });
}

async function drain(ms: number) {
  vi.setSystemTime(Date.now() + ms);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
}

async function notices(s: Setup) {
  return await t.run(async (ctx) => ({
    rows: await ctx.db.query("schedCustomerNotices").withIndex("by_organization_and_created", (q) => q.eq("organizationId", s.orgId)).collect(),
    sent: (await ctx.db.query("messages").withIndex("by_conversation", (q) => q.eq("conversationId", s.conversationId)).collect())
      .filter((m) => (m.metadata as { schedNotice?: unknown } | undefined)?.schedNotice !== undefined)
      .map((m) => m.content),
  }));
}

describe("IA remarca/cancela e a resposta dela não sai: o aviso ao cliente cobre", () => {
  test("remarcação da IA sem resposta entregue = aviso de remarcação (de 10:00 para 11:00)", async () => {
    const s = await setup();
    await aiReschedule(s, s.id, 11);
    await drain(4 * 60_000);
    const n = await notices(s);
    expect(n.sent).toHaveLength(1);
    expect(n.sent[0]).toMatch(/foi remarcado: de .*10:00 para .*11:00/);
    expect(n.rows.map((r) => r.status)).toEqual(["sent"]);
  });

  test("remarcação da IA COM a resposta entregue = nada sai (o cliente soube pela conversa; customer_changed)", async () => {
    const s = await setup();
    await aiReschedule(s, s.id, 11);
    await aiReplied(s);
    await drain(4 * 60_000);
    const n = await notices(s);
    expect(n.sent).toEqual([]);
    expect(n.rows).toHaveLength(1);
    expect(n.rows[0]).toMatchObject({ status: "skipped", reason: "customer_changed", toldStatus: "booked", toldStartTime: at(11) });
  });

  test("cancelamento da IA sem resposta = aviso de cancelamento; resposta com falha de entrega registrada conta como não entregue", async () => {
    const s = await setup();
    await aiCancel(s, s.id);
    await aiReplied(s, { deliveryStatus: "failed" });
    await drain(4 * 60_000);
    const n = await notices(s);
    expect(n.sent).toHaveLength(1);
    expect(n.sent[0]).toMatch(/10:00 foi cancelado/);
  });

  test("rascunho/nota interna da IA não é resposta entregue", async () => {
    const s = await setup();
    await aiCancel(s, s.id);
    await aiReplied(s, { isInternal: true });
    await drain(4 * 60_000);
    expect((await notices(s)).sent).toHaveLength(1);
  });

  test("org sem o aceite do aviso: o ato da IA não grava nada", async () => {
    const s = await setup({ notices: false });
    await aiReschedule(s, s.id, 11);
    await drain(4 * 60_000);
    const n = await notices(s);
    expect(n.rows).toEqual([]);
    expect(n.sent).toEqual([]);
  });

  test("evento desligado na org: a linha fecha event_disabled, nada sai", async () => {
    const s = await setup();
    await t.run(async (ctx) => {
      const doc = (await ctx.db.query("schedSettings").withIndex("by_organization", (q) => q.eq("organizationId", s.orgId)).first())!;
      await ctx.db.patch(doc._id, { customerNotices: { ...doc.customerNotices!, cancelled: false } });
    });
    await aiCancel(s, s.id);
    await drain(4 * 60_000);
    const n = await notices(s);
    expect(n.sent).toEqual([]);
    expect(n.rows[0]).toMatchObject({ status: "skipped", reason: "event_disabled" });
  });

  test("turno da IA ainda na fila: a entrega adia; a resposta saindo depois = nada sai", async () => {
    const s = await setup();
    await aiCancel(s, s.id);
    const queueId = await t.run(async (ctx) => {
      const msg = await ctx.db.insert("messages", {
        organizationId: s.orgId, conversationId: s.conversationId, direction: "inbound", senderType: "contact", content: "sim",
        contentType: "text", isInternal: false, createdAt: Date.now(),
      } as never);
      return await ctx.db.insert("aiReplyQueue", {
        organizationId: s.orgId, conversationId: s.conversationId, triggerMessageId: msg, agentMemberId: s.aiId,
        status: "pending", attempts: 1, nextAttemptAt: Date.now() + 120_000, createdAt: Date.now(), updatedAt: Date.now(),
      } as never);
    });
    // Primeira entrega (3 min): a nova tentativa ainda está na fila → adia (linha segue pendente).
    vi.setSystemTime(Date.now() + 3 * 60_000 + 1_000);
    await t.finishInProgressScheduledFunctions();
    await vi.advanceTimersByTimeAsync(3 * 60_000 + 1_000);
    await t.finishInProgressScheduledFunctions();
    let n = await notices(s);
    expect(n.rows[0].status).toBe("pending");
    // A nova tentativa responde.
    await aiReplied(s);
    await t.run((ctx) => ctx.db.patch(queueId, { status: "done" }));
    await drain(4 * 60_000);
    n = await notices(s);
    expect(n.sent).toEqual([]);
    expect(n.rows[0]).toMatchObject({ status: "skipped", reason: "customer_changed" });
  });

  test("fila presa além do teto de espera: o aviso sai", async () => {
    const s = await setup();
    await aiCancel(s, s.id);
    await t.run(async (ctx) => {
      const msg = await ctx.db.insert("messages", {
        organizationId: s.orgId, conversationId: s.conversationId, direction: "inbound", senderType: "contact", content: "sim",
        contentType: "text", isInternal: false, createdAt: Date.now(),
      } as never);
      await ctx.db.insert("aiReplyQueue", {
        organizationId: s.orgId, conversationId: s.conversationId, triggerMessageId: msg, agentMemberId: s.aiId,
        status: "processing", attempts: 0, nextAttemptAt: Date.now(), createdAt: Date.now(), updatedAt: Date.now(),
      } as never);
    });
    // Adia a cada 3 min enquanto a fila estiver ocupada; passado o teto, decide "não saiu" e avisa.
    for (let i = 0; i < Math.ceil(AI_ACT_NOTICE_MAX_WAIT_MS / (3 * 60_000)) + 2; i++) {
      await vi.advanceTimersByTimeAsync(3 * 60_000 + 1_000);
      await t.finishInProgressScheduledFunctions();
      // Antes do teto, cada entrega só adia (a linha segue pendente e nada sai).
      if (i === 0) expect((await notices(s)).rows[0].status).toBe("pending");
    }
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const n = await notices(s);
    expect(n.sent).toHaveLength(1);
    expect(n.rows[0].status).toBe("sent");
  });

  test("desistência de pedido pendente pela IA fica fora (nenhuma linha: o texto seria o da recusa)", async () => {
    const s = await setup({ pending: true });
    await aiCancel(s, s.id);
    await drain(4 * 60_000);
    const n = await notices(s);
    expect(n.rows).toEqual([]);
    expect(n.sent).toEqual([]);
  });

  test("equipe remarca 10 → 11 avisando e, na janela, a IA cancela a pedido do cliente sem resposta = UMA mensagem: cancelado o das 10:00", async () => {
    const s = await setup();
    const r = await s.admin.mutation(api.schedulingMutations.rescheduleAppointment, { organizationId: s.orgId, appointmentId: s.id, startTime: at(11), notifyCustomer: true });
    vi.setSystemTime(Date.now() + 2_000);
    await aiCancel(s, r.appointmentId);
    await drain(4 * 60_000);
    const n = await notices(s);
    expect(n.sent).toHaveLength(1);
    expect(n.sent[0]).toMatch(/10:00 foi cancelado/);
  });

  test("a mesma sequência COM a resposta da IA entregue = nada sai (como antes)", async () => {
    const s = await setup();
    const r = await s.admin.mutation(api.schedulingMutations.rescheduleAppointment, { organizationId: s.orgId, appointmentId: s.id, startTime: at(11), notifyCustomer: true });
    vi.setSystemTime(Date.now() + 2_000);
    await aiCancel(s, r.appointmentId);
    await aiReplied(s);
    await drain(4 * 60_000);
    const n = await notices(s);
    expect(n.sent).toEqual([]);
    expect(n.rows).toHaveLength(1);
    expect(n.rows[0]).toMatchObject({ status: "skipped", reason: "customer_changed" });
  });

  test("a IA remarca (resposta entregue) e a equipe remarca de novo na janela avisando = 'de 11:00 para 12:00' (o cliente conhece o que a IA disse)", async () => {
    const s = await setup();
    const n1 = await aiReschedule(s, s.id, 11);
    await aiReplied(s);
    vi.setSystemTime(Date.now() + 5_000);
    await s.admin.mutation(api.schedulingMutations.rescheduleAppointment, { organizationId: s.orgId, appointmentId: n1, startTime: at(12), notifyCustomer: true });
    await drain(4 * 60_000);
    const n = await notices(s);
    expect(n.sent).toHaveLength(1);
    expect(n.sent[0]).toMatch(/de .*11:00 para .*12:00/);
  });
});
