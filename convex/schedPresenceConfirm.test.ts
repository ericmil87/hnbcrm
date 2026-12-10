/// <reference types="vite/client" />
/**
 * Bloco 3: o cliente CONFIRMA PRESENÇA respondendo ao lembrete. Ponta a ponta com convex-test: lembrete com a pergunta canônica,
 * resposta pelo recebimento real (`conversations.internalReceiveMessage`), confirmação pela porta, resposta do servidor, painel,
 * operação, corrida com a equipe e o contrato "desligado = como antes".
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { identityOf, seedAgenda } from "./lib/schedTestSeed.test-helper";
import { assertMatchesReturns } from "./lib/assertMatchesValidator.test-helper";
import { PRESENCE_PROMPT } from "./lib/schedReminder";
import { maybeSchedulePresenceConfirm } from "./lib/schedReminderOps";
import * as scheduling from "./scheduling";
import * as config from "./schedulingConfig";
import * as ops from "./opsSchedPresenceConfirm";
import * as ai from "./schedulingAi";
import { seedAiAgenda } from "./lib/schedAiTestSeed.test-helper";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
// Arquivo pesado (passada do lembrete + recebimento real + drenagem por teste): sob carga o primeiro teste encostou nos 5 s.
vi.setConfig({ testTimeout: 30_000 });

/** Sexta 12/06/2026, 10:30 em São Paulo (13:30Z). */
const NOW = Date.UTC(2026, 5, 12, 13, 30);
/** `h:m` em São Paulo (UTC-3) do dia `day` de junho/2026 (13 = sábado). */
const at = (h: number, m = 0, day = 13) => Date.UTC(2026, 5, day, h + 3, m);

let t: TestConvex<typeof schema>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  delete process.env.AGENDA_REMINDERS_DISABLED;
  t = convexTest(schema, modules);
});
afterEach(() => {
  vi.useRealTimers();
});

async function setup(opts: { confirm?: boolean; hoursBefore?: number } = {}) {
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
    await ctx.db.patch(s.contactId, { phone: "5511988887777", firstName: "Ana" });
    const serviceId = await ctx.db.insert("schedServices", {
      organizationId: s.orgId, name: "Corte", durationMin: 60, bufferBeforeMin: 0, bufferAfterMin: 0, priceCents: 9900,
      requirements: [], sortOrder: 0, active: true, createdAt: now, updatedAt: now,
    });
    await ctx.db.insert("schedSettings", {
      organizationId: s.orgId,
      reminders: {
        enabled: true, ack: { by: s.admin.memberId, at: now - 7 * 86_400_000 }, dayBeforeFrom: now - 7 * 86_400_000, hoursBeforeFrom: now - 7 * 86_400_000,
        ...(opts.hoursBefore ? { hoursBefore: opts.hoursBefore } : {}),
        ...(opts.confirm !== false ? { confirmByReply: true } : {}),
      },
      updatedAt: now,
    });
    return { configId, serviceId };
  });
  return { ...s, ...extra };
}
type S = Awaited<ReturnType<typeof setup>>;

const insertAppt = (s: S, startTime: number, extra: Partial<Doc<"schedAppointments">> = {}) =>
  t.run(async (ctx) =>
    ctx.db.insert("schedAppointments", {
      organizationId: s.orgId, serviceId: s.serviceId, serviceName: "Corte", kind: "normal", startTime, endTime: startTime + 3_600_000,
      blockStart: startTime, blockEnd: startTime + 3_600_000, localDate: "2026-06-13", status: "scheduled", origin: "staff",
      contactId: s.contactId, leadId: s.leadId, conversationId: s.conversationId, resources: [], statusChangedAt: 1, createdAt: NOW - 3 * 86_400_000, updatedAt: 1,
      ...extra,
    } as never)
  );

/** Drena sem `runAllTimers` (o tick do lembrete não pode envelhecer e o despacho do bridge não precisa correr). */
const settle = async () => {
  for (let i = 0; i < 40; i++) {
    vi.advanceTimersByTime(1);
    await t.finishInProgressScheduledFunctions();
  }
};
const pass = async (s: S, now: number) => {
  vi.setSystemTime(now);
  await t.mutation(internal.schedulingReminders.internalRemindersOrg, { organizationId: s.orgId, now });
  await settle();
};
let ext = 0;
const receive = async (s: S, content: string, opts: { skipAi?: boolean; contentType?: "text" | "audio" } = {}) => {
  ext += 1;
  return (await t.mutation(internal.conversations.internalReceiveMessage, {
    organizationId: s.orgId, leadId: s.leadId, channel: "whatsapp", channelConfigId: s.configId, content, externalId: `PRES${ext}`,
    ...(opts.contentType ? { contentType: opts.contentType } : {}),
    ...(opts.skipAi ? { skipAiEnqueue: true } : {}),
  }))!;
};
const scheduled = () => t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).map((f) => ({ name: f.name, args: f.args })));
/** Funções agendadas para ESTA mensagem (o Atendente recebe `{ messageId }`; a confirmação também). */
const jobsFor = async (messageId: Id<"messages">) => (await scheduled()).filter((f) => JSON.stringify(f.args).includes(messageId)).map((f) => f.name);
const ENQUEUE = "attendant:internalEnqueueFromInbound";
const CONFIRM = "schedulingReminders:internalConfirmPresenceFromReply";
const appt = (id: Id<"schedAppointments">) => t.run((ctx) => ctx.db.get(id));
const agendaMessages = (s: S) =>
  t.run(async (ctx) =>
    (await ctx.db.query("messages").withIndex("by_conversation", (q) => q.eq("conversationId", s.conversationId)).collect()).filter(
      (m) => (m.metadata as { schedNotice?: unknown } | undefined)?.schedNotice !== undefined
    )
  );
const confirmReplies = async (s: S) => (await agendaMessages(s)).filter((m) => (m.metadata as { schedNotice: { event: string } }).schedNotice.event === "presence_confirmed");

describe("desligado = comportamento de antes (contrato)", () => {
  test("lembrete sem a pergunta e sem marca; o SIM vai ao Atendente e nada muda na agenda", async () => {
    const s = await setup({ confirm: false });
    const id = await insertAppt(s, at(9));
    await pass(s, NOW);
    const [reminder] = await agendaMessages(s);
    expect(reminder.content).toBe("Olá, Ana! Lembrete: Corte amanhã, sábado, 13/06, às 09:00. Se precisar mudar ou cancelar, responda por aqui.");
    // `demo: true` é do despacho em org de demonstração (fora deste PR); a marca da agenda é a de sempre, sem campo novo.
    expect((reminder.metadata as { schedNotice: unknown }).schedNotice).toEqual({ event: "reminder_day_before", appointmentId: id });
    vi.setSystemTime(NOW + 60_000);
    const msg = await receive(s, "Sim");
    expect(await jobsFor(msg)).toEqual([ENQUEUE]);
    await settle();
    expect((await appt(id))?.status).toBe("scheduled");
    expect(await confirmReplies(s)).toHaveLength(0);
  });

  test("ligado na org mas com o lembrete desligado: nada (o efetivo exige o lembrete)", async () => {
    const s = await setup();
    await t.run(async (ctx) => {
      const doc = (await ctx.db.query("schedSettings").first())!;
      await ctx.db.patch(doc._id, { reminders: { ...doc.reminders!, enabled: false } });
    });
    const id = await insertAppt(s, at(9));
    // lembrete forjado com a marca (como se tivesse saído antes de desligar)
    await t.run(async (ctx) => {
      await ctx.db.insert("messages", {
        organizationId: s.orgId, conversationId: s.conversationId, leadId: s.leadId, direction: "outbound", senderType: "human",
        content: `Lembrete. ${PRESENCE_PROMPT}`, contentType: "text", isInternal: false,
        metadata: { schedNotice: { event: "reminder_day_before", appointmentId: id, presencePrompt: true, startTime: at(9) } }, createdAt: NOW - 1000,
      });
    });
    const msg = await receive(s, "sim");
    expect(await jobsFor(msg)).toEqual([ENQUEUE]);
    await settle();
    expect((await appt(id))?.status).toBe("scheduled");
  });
});

describe("caminho quente: o gancho do recebimento lê o mínimo (contrato de leituras)", () => {
  /** Roda o gancho com um `db` que conta `get`/`query` (tabela de cada query) e devolve o resultado e as leituras. */
  const hookReads = (orgId: Id<"organizations">, messageId: Id<"messages">, content: string) =>
    t.run(async (ctx) => {
      const reads: string[] = [];
      const db = new Proxy(ctx.db, {
        get(target, prop, recv) {
          if (prop === "get") return (id: string) => (reads.push("get"), target.get(id as never));
          if (prop === "query") return (table: string) => (reads.push(`query:${table}`), target.query(table as never));
          return Reflect.get(target, prop, recv);
        },
      });
      const ok = await maybeSchedulePresenceConfirm({ ...ctx, db } as never, { organizationId: orgId, messageId, content, contentType: "text", enqueueAi: true, now: Date.now() });
      return { ok, reads };
    });
  const forgedReminderAndReply = async (s: S, id: Id<"schedAppointments">) =>
    t.run(async (ctx) => {
      await ctx.db.insert("messages", {
        organizationId: s.orgId, conversationId: s.conversationId, leadId: s.leadId, direction: "outbound", senderType: "human",
        content: `Lembrete. ${PRESENCE_PROMPT}`, contentType: "text", isInternal: false,
        metadata: { schedNotice: { event: "reminder_day_before", appointmentId: id, presencePrompt: true, startTime: at(9) } }, createdAt: NOW - 1000,
      });
      return ctx.db.insert("messages", {
        organizationId: s.orgId, conversationId: s.conversationId, leadId: s.leadId, direction: "inbound", senderType: "contact",
        content: "sim", contentType: "text", isInternal: false, createdAt: NOW,
      });
    });

  test("texto fora da lista branca: nenhuma leitura", async () => {
    const s = await setup();
    const msg = await forgedReminderAndReply(s, await insertAppt(s, at(9)));
    expect(await hookReads(s.orgId, msg, "quero remarcar")).toEqual({ ok: false, reads: [] });
  });

  test("org com módulo e SEM a função: só org + schedSettings (nenhuma mensagem lida); sem módulo: só a org", async () => {
    const s = await setup({ confirm: false });
    const msg = await forgedReminderAndReply(s, await insertAppt(s, at(9)));
    expect(await hookReads(s.orgId, msg, "sim")).toEqual({ ok: false, reads: ["get", "query:schedSettings"] });
    await t.run(async (ctx) => {
      const org = (await ctx.db.get(s.orgId))!;
      await ctx.db.patch(s.orgId, { settings: { ...org.settings, modules: { ...org.settings.modules, scheduling: false } } });
    });
    expect(await hookReads(s.orgId, msg, "sim")).toEqual({ ok: false, reads: ["get"] });
  });

  test("com a função: só então lê a mensagem e as anteriores (e confirma)", async () => {
    const s = await setup();
    const msg = await forgedReminderAndReply(s, await insertAppt(s, at(9)));
    const r = await hookReads(s.orgId, msg, "sim");
    expect(r.ok).toBe(true);
    expect(r.reads.slice(0, 4)).toEqual(["get", "query:schedSettings", "get", "query:messages"]);
  });
});

describe("ligado: o SIM confirma pela porta e o servidor responde", () => {
  test("lembrete termina com a pergunta canônica e leva a marca do agendamento", async () => {
    const s = await setup();
    const id = await insertAppt(s, at(9));
    await pass(s, NOW);
    const [reminder] = await agendaMessages(s);
    expect(reminder.content).toBe(`Olá, Ana! Lembrete: Corte amanhã, sábado, 13/06, às 09:00. Se precisar mudar ou cancelar, responda por aqui. ${PRESENCE_PROMPT}`);
    expect((reminder.metadata as { schedNotice: unknown }).schedNotice).toEqual({ event: "reminder_day_before", appointmentId: id, presencePrompt: true, startTime: at(9) });
  });

  test("SIM: confirmado (carimbo, auditoria do cliente, atividade, webhook), resposta do servidor, sem Atendente, sem repasse, sem pausa", async () => {
    const s = await setup();
    const id = await insertAppt(s, at(9));
    await pass(s, NOW);
    vi.setSystemTime(NOW + 60_000);
    const msg = await receive(s, "Sim!");
    expect(await jobsFor(msg)).toEqual([CONFIRM]);
    await settle();
    expect(await jobsFor(msg)).not.toContain(ENQUEUE);
    const a = await appt(id);
    expect(a?.status).toBe("confirmed");
    expect(a?.clientConfirmedAt).toBeGreaterThanOrEqual(NOW + 60_000);
    const replies = await confirmReplies(s);
    expect(replies).toHaveLength(1);
    expect(replies[0]).toMatchObject({ direction: "outbound", senderType: "human", content: "Presença confirmada: Corte amanhã, sábado, 13/06, às 09:00. Obrigado!" });
    expect(replies[0].senderId).toBeUndefined();
    expect((replies[0].metadata as { schedNotice: unknown }).schedNotice).toEqual({ event: "presence_confirmed", appointmentId: id });
    const logs = await t.run(async (ctx) => ctx.db.query("auditLogs").withIndex("by_entity", (q) => q.eq("entityType", "schedAppointment").eq("entityId", id)).collect());
    const statusLog = logs.find((l) => l.metadata?.statusChange === true);
    expect(statusLog).toMatchObject({ actorType: "system", metadata: { via: "reminder_reply" }, changes: { before: { status: "scheduled" }, after: { status: "confirmed" } } });
    expect(logs.find((l) => l.metadata?.presenceReply)?.metadata?.presenceReply).toMatchObject({ sent: true });
    expect(JSON.stringify(logs)).not.toMatch(/5511988887777/);
    const acts = await t.run(async (ctx) => (await ctx.db.query("activities").collect()).filter((x) => x.leadId === s.leadId).map((x) => x.content ?? ""));
    expect(acts.some((c) => c.startsWith("Confirmou o horário"))).toBe(true);
    expect(acts.some((c) => c.startsWith("Cliente confirmou presença pelo"))).toBe(true);
    // O webhook `appointment.confirmed` sai do mesmo `setAppointmentStatusCore` (sem assinatura na org de teste, nada é agendado).
    const conv = await t.run((ctx) => ctx.db.get(s.conversationId));
    expect(conv?.aiPausedUntil).toBeUndefined();
    expect(conv?.firstResponseAt).toBeUndefined();
    expect(await t.run(async (ctx) => (await ctx.db.query("handoffs").collect()).length)).toBe(0);
    // Ninguém da equipe é notificado (só aparece no painel).
    expect(await t.run(async (ctx) => (await ctx.db.query("notifications").collect()).filter((n) => JSON.stringify(n).includes(id)).length)).toBe(0);
  });

  test("painel: getAppointment mostra o carimbo e 'Cliente (resposta ao lembrete)' e bate com o returns; restrito sem carteira não vê", async () => {
    const s = await setup();
    const id = await insertAppt(s, at(9));
    await pass(s, NOW);
    vi.setSystemTime(NOW + 60_000);
    await receive(s, "confirmo");
    await settle();
    const detail = await t.withIdentity(identityOf(s.admin)).query(api.scheduling.getAppointment, { appointmentId: id });
    assertMatchesReturns(detail, scheduling.getAppointment);
    expect(detail?.appointment.status).toBe("confirmed");
    expect(detail?.appointment.clientConfirmedAt).toBeGreaterThanOrEqual(NOW + 60_000);
    expect(detail?.statusActors.find((x) => x.status === "confirmed")?.actorName).toBe("Cliente (resposta ao lembrete)");
    // Leitor só da PRÓPRIA agenda (sem recurso-pessoa neste horário): não vê o agendamento (mesma regra de sempre).
    expect(await t.withIdentity(identityOf(s.viewOwn)).query(api.scheduling.getAppointment, { appointmentId: id })).toBeNull();
  });

  test("idempotente: duas mensagens seguidas = UMA confirmação e UMA resposta; a segunda vai ao Atendente", async () => {
    const s = await setup();
    const id = await insertAppt(s, at(9));
    await pass(s, NOW);
    vi.setSystemTime(NOW + 60_000);
    await receive(s, "sim");
    vi.setSystemTime(NOW + 61_000);
    const second = await receive(s, "sim");
    expect(await jobsFor(second)).toEqual([ENQUEUE]); // a anterior visível é o "sim", não o lembrete
    await settle();
    expect((await appt(id))?.status).toBe("confirmed");
    expect(await confirmReplies(s)).toHaveLength(1);
    // A tentativa repetida (scheduler reexecutado) também não manda de novo.
    const firstMsg = (await t.run(async (ctx) => (await ctx.db.query("messages").withIndex("by_conversation", (q) => q.eq("conversationId", s.conversationId)).collect()).find((m) => m.direction === "inbound")))!;
    expect(await t.mutation(internal.schedulingReminders.internalConfirmPresenceAttempt, { organizationId: s.orgId, messageId: firstMsg._id })).toBe("already_replied");
    expect(await confirmReplies(s)).toHaveLength(1);
  });

  test("dois horários no mesmo dia: a MARCA do lembrete decide qual é confirmado", async () => {
    const s = await setup();
    const a9 = await insertAppt(s, at(9));
    const a15 = await insertAppt(s, at(15));
    await pass(s, NOW);
    const reminders = await agendaMessages(s);
    expect(reminders).toHaveLength(2);
    const last = reminders.sort((x, y) => x._creationTime - y._creationTime)[1];
    const marked = (last.metadata as { schedNotice: { appointmentId: string } }).schedNotice.appointmentId;
    vi.setSystemTime(NOW + 60_000);
    await receive(s, "sim");
    await settle();
    const [s9, s15] = [(await appt(a9))!.status, (await appt(a15))!.status];
    expect(marked === a9 ? [s9, s15] : [s15, s9]).toEqual(["confirmed", "scheduled"]);
  });

  test("nota interna no meio não atrapalha; leitura de horário passado/áudio não confirma", async () => {
    const s = await setup();
    const id = await insertAppt(s, at(9));
    await pass(s, NOW);
    await t.run(async (ctx) => {
      await ctx.db.insert("messages", {
        organizationId: s.orgId, conversationId: s.conversationId, leadId: s.leadId, direction: "outbound", senderType: "human",
        content: "nota da equipe", contentType: "text", isInternal: true, createdAt: NOW + 1,
      });
    });
    vi.setSystemTime(NOW + 60_000);
    const audio = await receive(s, "sim", { contentType: "audio" });
    expect(await jobsFor(audio)).toEqual([ENQUEUE]);
    await settle();
    expect((await appt(id))?.status).toBe("scheduled");
  });

  test("com nota interna e sem outra fala visível, confirma", async () => {
    const s = await setup();
    const id = await insertAppt(s, at(9));
    await pass(s, NOW);
    await t.run(async (ctx) => {
      await ctx.db.insert("messages", {
        organizationId: s.orgId, conversationId: s.conversationId, leadId: s.leadId, direction: "outbound", senderType: "human",
        content: "nota da equipe", contentType: "text", isInternal: true, createdAt: NOW + 1,
      });
    });
    vi.setSystemTime(NOW + 60_000);
    await receive(s, "sim");
    await settle();
    expect((await appt(id))?.status).toBe("confirmed");
  });

  test("skipAiEnqueue (REST sem identidade): confirma igual e o fallback também não enfileira", async () => {
    const s = await setup();
    const id = await insertAppt(s, at(9));
    await pass(s, NOW);
    vi.setSystemTime(NOW + 60_000);
    const msg = await receive(s, "sim", { skipAi: true });
    expect(await jobsFor(msg)).toEqual([CONFIRM]);
    await settle();
    expect((await appt(id))?.status).toBe("confirmed");
  });
});

describe("não confirma: segue o fluxo normal (IA ou equipe)", () => {
  test.each(["não vou", "Não", "cancela", "sim, mas vou atrasar", "sim?", "ok", "👍", "quero remarcar", "vou"])("%j: nada muda e a mensagem vai ao Atendente", async (text) => {
    const s = await setup();
    const id = await insertAppt(s, at(9));
    await pass(s, NOW);
    vi.setSystemTime(NOW + 60_000);
    const msg = await receive(s, text);
    expect(await jobsFor(msg)).toEqual([ENQUEUE]);
    await settle();
    expect((await appt(id))?.status).toBe("scheduled");
    expect(await confirmReplies(s)).toHaveLength(0);
  });

  test("não é a PRIMEIRA mensagem do cliente depois do lembrete", async () => {
    const s = await setup();
    const id = await insertAppt(s, at(9));
    await pass(s, NOW);
    vi.setSystemTime(NOW + 30_000);
    await receive(s, "oi");
    vi.setSystemTime(NOW + 60_000);
    const msg = await receive(s, "sim");
    expect(await jobsFor(msg)).toEqual([ENQUEUE]);
    await settle();
    expect((await appt(id))?.status).toBe("scheduled");
  });

  test("a equipe (ou a IA) falou depois do lembrete: o SIM responde a ela, não ao lembrete", async () => {
    const s = await setup();
    const id = await insertAppt(s, at(9));
    await pass(s, NOW);
    await t.run(async (ctx) => {
      await ctx.db.insert("messages", {
        organizationId: s.orgId, conversationId: s.conversationId, leadId: s.leadId, direction: "outbound", senderType: "human",
        content: "Quer remarcar para as 10h?", contentType: "text", isInternal: false, createdAt: NOW + 1,
      });
    });
    vi.setSystemTime(NOW + 60_000);
    const msg = await receive(s, "sim");
    expect(await jobsFor(msg)).toEqual([ENQUEUE]);
    await settle();
    expect((await appt(id))?.status).toBe("scheduled");
  });

  test.each<[string, Partial<Doc<"schedAppointments">>]>([
    ["pedido aguardando aprovação", { status: "pending_approval" }],
    ["cancelado", { status: "cancelled" }],
    ["com atenção pendente", { needsAttention: { code: "conflict", at: NOW } }],
  ])("lembrete marcado e o agendamento virou %s: não confirma", async (_l, patch) => {
    const s = await setup();
    const id = await insertAppt(s, at(9));
    await pass(s, NOW);
    await t.run((ctx) => ctx.db.patch(id, patch as never));
    vi.setSystemTime(NOW + 60_000);
    const msg = await receive(s, "sim");
    expect(await jobsFor(msg)).toEqual([ENQUEUE]);
    await settle();
    expect((await appt(id))?.status).toBe(patch.status ?? "scheduled");
  });

  test("depois do horário (janela = até o início): não confirma", async () => {
    const s = await setup();
    const id = await insertAppt(s, at(9));
    await pass(s, NOW);
    vi.setSystemTime(at(9, 1));
    const msg = await receive(s, "sim");
    expect(await jobsFor(msg)).toEqual([ENQUEUE]);
    await settle();
    expect((await appt(id))?.status).toBe("scheduled");
  });

  test("agendamento de OUTRO contato na marca (forjada): não confirma", async () => {
    const s = await setup();
    const other = await t.run((ctx) => ctx.db.insert("contacts", { organizationId: s.orgId, firstName: "Outro", tags: [], createdAt: NOW, updatedAt: NOW }));
    const id = await insertAppt(s, at(9), { contactId: other });
    await t.run(async (ctx) => {
      await ctx.db.insert("messages", {
        organizationId: s.orgId, conversationId: s.conversationId, leadId: s.leadId, direction: "outbound", senderType: "human",
        content: `Lembrete. ${PRESENCE_PROMPT}`, contentType: "text", isInternal: false,
        metadata: { schedNotice: { event: "reminder_day_before", appointmentId: id, presencePrompt: true, startTime: at(9) } }, createdAt: NOW + 1,
      });
    });
    vi.setSystemTime(NOW + 60_000);
    const msg = await receive(s, "sim");
    expect(await jobsFor(msg)).toEqual([ENQUEUE]);
    await settle();
    expect((await appt(id))?.status).toBe("scheduled");
  });

  test("grupo: o lembrete sai SEM a pergunta (uma pessoa não confirma pelas outras)", async () => {
    const s = await setup();
    await insertAppt(s, at(9), { partyKey: "p1" });
    await insertAppt(s, at(9), { partyKey: "p1", contactId: undefined, guestName: "Acompanhante 1" });
    await pass(s, NOW);
    const [reminder] = await agendaMessages(s);
    expect(reminder.content.endsWith(PRESENCE_PROMPT)).toBe(false);
    expect((reminder.metadata as { schedNotice: Record<string, unknown> }).schedNotice.presencePrompt).toBeUndefined();
  });
});

describe("concorrência e segundo lembrete", () => {
  test("a equipe cancela entre o recebimento e a confirmação: não confirma e a mensagem volta ao Atendente", async () => {
    const s = await setup();
    const id = await insertAppt(s, at(9));
    await pass(s, NOW);
    vi.setSystemTime(NOW + 60_000);
    const msg = await receive(s, "sim");
    expect(await jobsFor(msg)).toEqual([CONFIRM]);
    // Cancelamento da equipe no intervalo (aqui direto no documento: a corrida real é serializada pelo OCC; o que importa é a releitura).
    await t.run((ctx) => ctx.db.patch(id, { status: "cancelled", cancelledAt: NOW + 60_500 }));
    await settle();
    expect((await appt(id))?.status).toBe("cancelled");
    expect(await confirmReplies(s)).toHaveLength(0);
    expect(await jobsFor(msg)).toEqual([CONFIRM, ENQUEUE]);
  });

  test("véspera confirmada; o 'horas antes' do dia ainda sai, SEM a pergunta; SIM a ele vai ao Atendente", async () => {
    const s = await setup({ hoursBefore: 3 });
    const id = await insertAppt(s, at(13));
    await pass(s, NOW); // véspera (sexta 10:30)
    vi.setSystemTime(NOW + 60_000);
    await receive(s, "sim");
    await settle();
    expect((await appt(id))?.status).toBe("confirmed");
    await pass(s, at(10, 30)); // sábado 10:30: faltam 2h30
    const hours = (await agendaMessages(s)).filter((m) => (m.metadata as { schedNotice: { event: string } }).schedNotice.event === "reminder_hours_before");
    expect(hours).toHaveLength(1);
    expect(hours[0].content).toContain("hoje");
    expect(hours[0].content.endsWith(PRESENCE_PROMPT)).toBe(false);
    vi.setSystemTime(at(10, 31));
    const msg = await receive(s, "sim");
    expect(await jobsFor(msg)).toEqual([ENQUEUE]);
  });

  test("véspera NÃO respondida; o 'horas antes' do dia leva a pergunta e o SIM a ele confirma", async () => {
    const s = await setup({ hoursBefore: 3 });
    const id = await insertAppt(s, at(13));
    await pass(s, NOW);
    await pass(s, at(10, 30));
    const hours = (await agendaMessages(s)).filter((m) => (m.metadata as { schedNotice: { event: string } }).schedNotice.event === "reminder_hours_before");
    expect(hours[0].content.endsWith(PRESENCE_PROMPT)).toBe(true);
    vi.setSystemTime(at(10, 31));
    await receive(s, "Vou sim");
    await settle();
    expect((await appt(id))?.status).toBe("confirmed");
  });
});

/** Mensagem visível direta (IA, equipe ou cliente) com o instante dado. */
const insertMsg = (s: S, createdAt: number, extra: Partial<Doc<"messages">> = {}) =>
  t.run((ctx) =>
    ctx.db.insert("messages", {
      organizationId: s.orgId, conversationId: s.conversationId, leadId: s.leadId, direction: "outbound", senderType: "ai",
      content: "Tenho terça às 15h. Quer que eu marque?", contentType: "text", isInternal: false, createdAt, ...extra,
    } as never)
  );
/** Intenção de cancelamento da IA (#231) viva na conversa. */
const insertPendingCancel = (s: S, apptId: Id<"schedAppointments">, now: number) =>
  t.run((ctx) =>
    ctx.db.insert("schedConversationState", {
      organizationId: s.orgId, conversationId: s.conversationId, offerSeq: 0, offers: [],
      pendingCancel: { appointmentId: apptId, at: now, code: "c1", kind: "cancel", startTime: at(9), expiresAt: now + 30 * 60_000, shownAt: now },
      updatedAt: now,
    } as never)
  );
const reminderOf = async (s: S) => (await agendaMessages(s)).find((m) => (m.metadata as { schedNotice: { event: string } }).schedNotice.event.startsWith("reminder_"))!;

describe("revisão do #251: o SIM que responde a OUTRA pergunta nunca vira presença", () => {
  test("X1 (envio): cancelamento pendente vivo → lembrete SEM a pergunta; o SIM vai ao Atendente e o cancelamento pendente fica intacto", async () => {
    const s = await setup();
    const id = await insertAppt(s, at(9));
    await insertPendingCancel(s, id, NOW - 60_000);
    await pass(s, NOW);
    const reminder = await reminderOf(s);
    expect(reminder.content.endsWith(PRESENCE_PROMPT)).toBe(false);
    expect((reminder.metadata as { schedNotice: Record<string, unknown> }).schedNotice.presencePrompt).toBeUndefined();
    vi.setSystemTime(NOW + 60_000);
    const msg = await receive(s, "sim");
    expect(await jobsFor(msg)).toEqual([ENQUEUE]);
    await settle();
    expect((await appt(id))?.status).toBe("scheduled");
    expect((await t.run((ctx) => ctx.db.query("schedConversationState").first()))?.pendingCancel?.code).toBe("c1");
  });

  test("X1 (recebimento, corrida): a pergunta de cancelamento nasce depois do lembrete com a pergunta → o SIM vai ao Atendente", async () => {
    const s = await setup();
    const id = await insertAppt(s, at(9));
    await pass(s, NOW);
    expect((await reminderOf(s)).content.endsWith(PRESENCE_PROMPT)).toBe(true);
    await insertPendingCancel(s, id, NOW + 30_000);
    vi.setSystemTime(NOW + 60_000);
    const msg = await receive(s, "sim");
    expect(await jobsFor(msg)).toEqual([ENQUEUE]);
    await settle();
    expect((await appt(id))?.status).toBe("scheduled");
  });

  test("X2 (envio): a IA ofereceu um horário 30 min antes → lembrete SEM a pergunta; o SIM chega à IA", async () => {
    const s = await setup();
    const id = await insertAppt(s, at(9));
    await insertMsg(s, NOW - 30 * 60_000);
    await pass(s, NOW);
    expect((await reminderOf(s)).content.endsWith(PRESENCE_PROMPT)).toBe(false);
    vi.setSystemTime(NOW + 60_000);
    const msg = await receive(s, "sim");
    expect(await jobsFor(msg)).toEqual([ENQUEUE]);
    await settle();
    expect((await appt(id))?.status).toBe("scheduled");
  });

  test("X2 (recebimento, corrida): fala da IA gravada com instante anterior ao lembrete (< 3 h) → não confirma", async () => {
    const s = await setup();
    const id = await insertAppt(s, at(9));
    await pass(s, NOW);
    const reminder = await reminderOf(s);
    expect(reminder.content.endsWith(PRESENCE_PROMPT)).toBe(true);
    await insertMsg(s, reminder.createdAt - 60_000);
    vi.setSystemTime(NOW + 60_000);
    const msg = await receive(s, "sim");
    expect(await jobsFor(msg)).toEqual([ENQUEUE]);
    await settle();
    expect((await appt(id))?.status).toBe("scheduled");
  });

  test("Atendente na fila da conversa → lembrete SEM a pergunta", async () => {
    const s = await setup();
    await insertAppt(s, at(9));
    const trigger = await insertMsg(s, NOW - 5 * 3_600_000, { direction: "inbound", senderType: "contact", content: "oi" });
    await t.run((ctx) =>
      ctx.db.insert("aiReplyQueue", {
        organizationId: s.orgId, conversationId: s.conversationId, triggerMessageId: trigger, agentMemberId: s.admin.memberId,
        status: "pending", attempts: 0, nextAttemptAt: NOW, createdAt: NOW, updatedAt: NOW,
      })
    );
    await pass(s, NOW);
    expect((await reminderOf(s)).content.endsWith(PRESENCE_PROMPT)).toBe(false);
  });

  test("conversa PARADA há mais de 3 h: a pergunta sai e o SIM confirma", async () => {
    const s = await setup();
    const id = await insertAppt(s, at(9));
    await insertMsg(s, NOW - 4 * 3_600_000);
    await insertMsg(s, NOW - 3.5 * 3_600_000, { direction: "inbound", senderType: "contact", content: "obrigada" });
    await pass(s, NOW);
    expect((await reminderOf(s)).content.endsWith(PRESENCE_PROMPT)).toBe(true);
    vi.setSystemTime(NOW + 60_000);
    await receive(s, "sim");
    await settle();
    expect((await appt(id))?.status).toBe("confirmed");
  });
});

describe("revisão do #251: pendências", () => {
  test("P1: a equipe confirmou no meio → o SIM ainda recebe 'Presença confirmada' e não vai à IA", async () => {
    const s = await setup();
    const id = await insertAppt(s, at(9));
    await pass(s, NOW);
    vi.setSystemTime(NOW + 60_000);
    const msg = await receive(s, "sim");
    expect(await jobsFor(msg)).toEqual([CONFIRM]);
    await t.run((ctx) => ctx.db.patch(id, { status: "confirmed", clientConfirmedAt: NOW + 60_500 }));
    await settle();
    expect(await confirmReplies(s)).toHaveLength(1);
    expect(await jobsFor(msg)).toEqual([CONFIRM]);
    // a equipe já tinha registrado: nenhuma auditoria de status nova do cliente
    const logs = await t.run((ctx) => ctx.db.query("auditLogs").withIndex("by_entity", (q) => q.eq("entityType", "schedAppointment").eq("entityId", id)).collect());
    expect(logs.filter((l) => l.metadata?.via === "reminder_reply")).toHaveLength(0);
    expect(logs.find((l) => l.metadata?.presenceReply)?.metadata?.presenceReply).toMatchObject({ sent: true, alreadyConfirmed: true });
  });

  test("P2: a resposta vira a prévia da conversa (respondida); não lidas seguem a regra do inbox (só abrir zera)", async () => {
    const s = await setup();
    await insertAppt(s, at(9));
    await pass(s, NOW);
    vi.setSystemTime(NOW + 60_000);
    await receive(s, "sim");
    const unreadBefore = (await t.run((ctx) => ctx.db.get(s.conversationId)))?.unreadCount;
    await settle();
    const conv = await t.run((ctx) => ctx.db.get(s.conversationId));
    expect(conv?.lastMessageDirection).toBe("outbound");
    expect(conv?.lastMessagePreview).toContain("Presença confirmada");
    expect(conv?.unreadCount).toBe(unreadBefore);
  });

  test("P2: lembrete comum continua sem mexer na prévia quando a última era do cliente", async () => {
    const s = await setup();
    await insertAppt(s, at(9));
    await t.run((ctx) => ctx.db.patch(s.conversationId, { lastMessageDirection: "inbound", lastMessagePreview: "oi do cliente" }));
    await pass(s, NOW);
    const conv = await t.run((ctx) => ctx.db.get(s.conversationId));
    expect(conv?.lastMessageDirection).toBe("inbound");
    expect(conv?.lastMessagePreview).toBe("oi do cliente");
  });

  test("P3: confirmar presença não toca o aviso de mudança pendente da equipe (não é mudança de horário)", async () => {
    const s = await setup();
    const id = await insertAppt(s, at(9));
    await pass(s, NOW);
    const noticeId = await t.run((ctx) =>
      ctx.db.insert("schedCustomerNotices", {
        organizationId: s.orgId, appointmentId: id, event: "rescheduled", dedupeKey: "k1", startTime: at(9), chainKey: id, chainIds: [id],
        knownStatus: "booked", knownStartTime: at(8), choice: "notify", version: 1, lastActAt: NOW, actorVia: "app", status: "pending", createdAt: NOW,
      } as never)
    );
    const before = await t.run((ctx) => ctx.db.get(noticeId));
    vi.setSystemTime(NOW + 60_000);
    await receive(s, "sim");
    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(1);
      await t.finishInProgressScheduledFunctions();
    }
    expect((await appt(id))?.status).toBe("confirmed");
    const row = await t.run((ctx) => ctx.db.get(noticeId));
    expect(row?.status).toBe(before?.status);
    expect(row?.reason).toBe(before?.reason);
    expect(row?.knownResetAt).toBeUndefined();
  });

  test("P6: canal da conversa fora do ar → confirma, registra a resposta não enviada e a mensagem segue ao Atendente", async () => {
    const s = await setup();
    const id = await insertAppt(s, at(9));
    await pass(s, NOW);
    await t.run((ctx) => ctx.db.patch(s.configId, { status: "error" }));
    vi.setSystemTime(NOW + 60_000);
    const msg = await receive(s, "sim");
    await settle();
    expect((await appt(id))?.status).toBe("confirmed");
    expect(await confirmReplies(s)).toHaveLength(0);
    expect(await jobsFor(msg)).toEqual([CONFIRM, ENQUEUE]);
    const logs = await t.run((ctx) => ctx.db.query("auditLogs").withIndex("by_entity", (q) => q.eq("entityType", "schedAppointment").eq("entityId", id)).collect());
    expect(logs.find((l) => l.metadata?.presenceReply)?.metadata?.presenceReply).toMatchObject({ sent: false, reason: "channel_disconnected" });
  });
});

describe("IA: o contexto só liga a regra de presença do guard com a função ligada", () => {
  test("desligado = contexto sem `presenceConfirm` (contrato); ligado = `presenceConfirm: true`; bate com o returns", async () => {
    const s = await seedAiAgenda(t);
    const ctxOf = () => t.query(internal.schedulingAi.internalContextBlock, { organizationId: s.organizationId, agentMemberId: s.agentId, conversationId: s.ana.conversationId, now: Date.now() });
    const off = await ctxOf();
    assertMatchesReturns(off, ai.internalContextBlock);
    expect(off && "presenceConfirm" in off).toBe(false);
    await t.run(async (ctx) => {
      const doc = await ctx.db.query("schedSettings").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).first();
      const reminders = { enabled: true, ack: { by: s.adminId, at: NOW - 1000 }, confirmByReply: true };
      if (doc) await ctx.db.patch(doc._id, { reminders });
      else await ctx.db.insert("schedSettings", { organizationId: s.organizationId, reminders, updatedAt: NOW });
    });
    const on = await ctxOf();
    assertMatchesReturns(on, ai.internalContextBlock);
    expect(on?.presenceConfirm).toBe(true);
  });
});

describe("configuração (só a operação liga) e prévia", () => {
  test("op: dryRun padrão, recusa sem o lembrete, grava com auditoria high; a tela preserva o campo; getConfig bate com o returns", async () => {
    const s = await setup({ confirm: false });
    const dry = await t.mutation(internal.opsSchedPresenceConfirm.internalSetPresenceConfirmEnabled, { organizationId: s.orgId, enabled: true, operator: "eric" });
    assertMatchesReturns(dry, ops.internalSetPresenceConfirmEnabled);
    expect(dry).toEqual({ dryRun: true, organizationId: s.orgId, before: false, after: false, changed: true, remindersEnabled: true });
    expect((await t.run((ctx) => ctx.db.query("schedSettings").first()))?.reminders?.confirmByReply).toBeUndefined();
    const real = await t.mutation(internal.opsSchedPresenceConfirm.internalSetPresenceConfirmEnabled, { organizationId: s.orgId, enabled: true, operator: "eric", dryRun: false });
    expect(real).toMatchObject({ dryRun: false, before: false, after: true, changed: true });
    const audit = await t.run(async (ctx) => (await ctx.db.query("auditLogs").collect()).find((l) => l.metadata?.op === "internalSetPresenceConfirmEnabled"));
    expect(audit).toMatchObject({ severity: "high", metadata: { operator: "eric" } });
    // Salvar o lembrete na tela (merge do grupo) não apaga o campo.
    await t.withIdentity(identityOf(s.admin)).mutation(api.schedulingConfig.updateSettings, { organizationId: s.orgId, patch: { reminders: { hoursBefore: 4 } } });
    expect((await t.run((ctx) => ctx.db.query("schedSettings").first()))?.reminders).toMatchObject({ confirmByReply: true, hoursBefore: 4 });
    const cfg = await t.withIdentity(identityOf(s.admin)).query(api.schedulingConfig.getConfig, { organizationId: s.orgId, closuresFrom: "2026-06-12" });
    assertMatchesReturns(cfg, config.getConfig);
    expect(cfg?.settings.reminders?.confirmByReply).toBe(true);
    // O patch público NÃO aceita o campo.
    await expect(
      t.withIdentity(identityOf(s.admin)).mutation(api.schedulingConfig.updateSettings, { organizationId: s.orgId, patch: { reminders: { confirmByReply: false } } as never })
    ).rejects.toThrow();
    // Prévia exata com a pergunta.
    const preview = await t.withIdentity(identityOf(s.admin)).query(api.schedulingReminders.previewReminderTexts, { organizationId: s.orgId, now: NOW });
    expect(preview?.dayBefore.endsWith(PRESENCE_PROMPT)).toBe(true);
  });

  test("op: ligar com o lembrete desligado é recusado", async () => {
    const s = await setup({ confirm: false });
    await t.run(async (ctx) => {
      const doc = (await ctx.db.query("schedSettings").first())!;
      await ctx.db.patch(doc._id, { reminders: { ...doc.reminders!, enabled: false } });
    });
    await expect(t.mutation(internal.opsSchedPresenceConfirm.internalSetPresenceConfirmEnabled, { organizationId: s.orgId, enabled: true, operator: "eric" })).rejects.toThrow(/lembrete/);
    const off = await t.mutation(internal.opsSchedPresenceConfirm.internalSetPresenceConfirmEnabled, { organizationId: s.orgId, enabled: false, operator: "eric" });
    expect(off).toMatchObject({ changed: false, remindersEnabled: false });
  });
});
