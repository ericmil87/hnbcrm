/// <reference types="vite/client" />
/**
 * Agenda v2, melhorias B2 item 9: LEMBRETE ao cliente antes do horário. Passada `internalRemindersOrg` (agendada pela
 * passada horária só para a org que ligou), envio idempotente `sendReminderCore`, janelas pelo fuso da org.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { identityOf, seedAgenda } from "./lib/schedTestSeed.test-helper";
import { assertMatchesReturns } from "./lib/assertMatchesValidator.test-helper";
import { updateSchedSettingsCore } from "./lib/schedConfigOps";
import { buildReminderText, reminderWindows, REMINDER_REASON_LABEL, REMINDER_SKIP_REASONS } from "./lib/schedReminder";
import * as reminders from "./schedulingReminders";
import * as config from "./schedulingConfig";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

/** Sexta 12/06/2026, 10:30 em São Paulo (13:30Z). */
const NOW = Date.UTC(2026, 5, 12, 13, 30);
/** `h:m` em São Paulo (UTC-3) do dia `day` de junho/2026 (13 = sábado). */
const at = (h: number, m = 0, day = 13) => Date.UTC(2026, 5, day, h + 3, m);

let t: TestConvex<typeof schema>;
const KILL = "AGENDA_REMINDERS_DISABLED";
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

type Rem = { enabled?: boolean; dayBefore?: boolean; dayBeforeAtMin?: number; hoursBefore?: number; dayBeforeFrom?: number; hoursBeforeFrom?: number };

async function setup(opts: { reminders?: Rem | false; tz?: string; provider?: string } = {}) {
  const s = await seedAgenda(t);
  const extra = await t.run(async (ctx) => {
    const now = Date.now();
    const org = (await ctx.db.get(s.orgId))!;
    await ctx.db.patch(s.orgId, { settings: { ...org.settings, demoMode: true, ...(opts.tz ? { timezone: opts.tz } : {}) } });
    const configId = await ctx.db.insert("channelConfigs", {
      organizationId: s.orgId, channel: "whatsapp", provider: (opts.provider ?? "bridge") as "bridge", displayName: "WhatsApp Loja",
      bridgeSessionState: "connected", status: "active", ...(opts.provider === "meta" ? { phoneNumberId: "555000111" } : {}), createdAt: now, updatedAt: now,
    });
    await ctx.db.patch(s.conversationId, { channelConfigId: configId, lastInboundAt: now - 3_600_000 });
    await ctx.db.patch(s.contactId, { phone: "5511988887777", firstName: "Ana" });
    const serviceId = await ctx.db.insert("schedServices", {
      organizationId: s.orgId, name: "Corte", durationMin: 60, bufferBeforeMin: 0, bufferAfterMin: 0, priceCents: 9900,
      requirements: [], sortOrder: 0, active: true, createdAt: now, updatedAt: now,
    });
    if (opts.reminders !== false) {
      await ctx.db.insert("schedSettings", {
        organizationId: s.orgId,
        reminders: { enabled: true, ack: { by: s.admin.memberId, at: now - 7 * 86_400_000 }, dayBeforeFrom: now - 7 * 86_400_000, hoursBeforeFrom: now - 7 * 86_400_000, ...(opts.reminders ?? {}) },
        updatedAt: now,
      });
    }
    return { configId, serviceId };
  });
  return { ...s, ...extra };
}
type S = Awaited<ReturnType<typeof setup>>;
const admin = (s: S) => t.withIdentity(identityOf(s.admin));
const drain = () => t.finishAllScheduledFunctions(vi.runAllTimers);

/** Agendamento direto (os estados são o que o job lê; marcar/remarcar de verdade é coberto na porta). */
const insertAppt = (s: S, startTime: number, extra: Partial<Doc<"schedAppointments">> = {}) =>
  t.run(async (ctx) =>
    ctx.db.insert("schedAppointments", {
      organizationId: s.orgId, serviceId: s.serviceId, serviceName: "Corte", kind: "normal", startTime, endTime: startTime + 3_600_000,
      blockStart: startTime, blockEnd: startTime + 3_600_000, localDate: "2026-06-13", status: "scheduled", origin: "staff",
      contactId: s.contactId, conversationId: s.conversationId, resources: [], statusChangedAt: 1, createdAt: NOW - 3 * 86_400_000, updatedAt: 1,
      ...extra,
    } as never)
  );

const pass = async (s: S, now: number) => {
  vi.setSystemTime(now); // o tick não pode ser velho (> 30 min)
  await t.mutation(internal.schedulingReminders.internalRemindersOrg, { organizationId: s.orgId, now });
  // Drena a cadeia SEM correr os timers longos do bridge (runAllTimers avançaria o relógio além dos 30 min do tick).
  for (let i = 0; i < 60; i++) {
    vi.advanceTimersByTime(1);
    await t.finishInProgressScheduledFunctions();
  }
};
const rowsOf = (s: S) => t.run((ctx) => ctx.db.query("schedReminders").withIndex("by_organization_and_created", (q) => q.eq("organizationId", s.orgId)).collect());
const reminderMessages = (s: S) =>
  t.run(async (ctx) =>
    (await ctx.db.query("messages").withIndex("by_conversation", (q) => q.eq("conversationId", s.conversationId)).collect()).filter(
      (m) => (m.metadata as { schedNotice?: unknown } | undefined)?.schedNotice !== undefined
    )
  );
const scheduledNames = () =>
  t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).map((f) => f.name));

describe("véspera", () => {
  test("10:30 de sexta, agendamento de sábado 09:00: UM lembrete, texto fixo, não conta como resposta nem acorda a IA", async () => {
    const s = await setup();
    const id = await insertAppt(s, at(9));
    await pass(s, NOW);
    const msgs = await reminderMessages(s);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({ direction: "outbound", senderType: "human" });
    expect(msgs[0].senderId).toBeUndefined();
    expect(msgs[0].content).toBe("Olá, Ana! Lembrete: Corte amanhã, sábado, 13/06, às 09:00. Se precisar mudar ou cancelar, responda por aqui.");
    expect(msgs[0].metadata).toMatchObject({ schedNotice: { event: "reminder_day_before", appointmentId: id } });
    const rows = await rowsOf(s);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "sent", kind: "day_before", appointmentId: id, channel: "WhatsApp", messageId: msgs[0]._id });
    const conv = await t.run((ctx) => ctx.db.get(s.conversationId));
    expect(conv?.firstResponseAt).toBeUndefined();
    expect(conv?.aiPausedUntil).toBeUndefined();
    // Carimbo de contato (PR-B): lembrete é automático, nunca contato da equipe.
    const lead = await t.run((ctx) => ctx.db.get(conv!.leadId!));
    expect(lead?.lastAutomatedMessageAt).toBe(msgs[0].createdAt);
    expect(lead?.lastTeamContactAt).toBeUndefined();
    expect(await t.run(async (ctx) => (await ctx.db.query("aiReplyQueue").collect()).filter((q) => q.conversationId === s.conversationId))).toHaveLength(0);
    const audits = await t.run(async (ctx) => (await ctx.db.query("auditLogs").collect()).filter((l) => (l.metadata as { via?: string })?.via === "reminder"));
    expect(audits).toHaveLength(1);
    expect(JSON.stringify(audits[0])).not.toMatch(/5511988887777|Olá/);
  });

  test("antes da hora configurada (09:30) nada; a partir dela (10:00) sai; passada perdida se recupera até 6 h depois", async () => {
    const s = await setup();
    await insertAppt(s, at(20));
    await pass(s, at(9, 30, 12));
    expect(await reminderMessages(s)).toHaveLength(0);
    await pass(s, at(14, 30, 12)); // passadas das 10h às 14h perdidas: ainda dentro das 6 h de tolerância
    expect(await reminderMessages(s)).toHaveLength(1);
  });

  test("depois do limite (16:30 = 6 h30 depois das 10h) o lembrete da véspera não sai mais", async () => {
    const s = await setup();
    await insertAppt(s, at(20));
    await pass(s, at(16, 30, 12));
    expect(await reminderMessages(s)).toHaveLength(0);
    expect(await rowsOf(s)).toHaveLength(0);
  });

  test("hora da véspera 20:00 manda 20:05 (antecedência de 4 h 30 já serve); a passada das 21:30 não age (silêncio)", async () => {
    const s = await setup({ reminders: { dayBeforeAtMin: 1200 } });
    await insertAppt(s, at(0, 30)); // 00:30 de sábado
    await pass(s, at(21, 30, 12));
    expect(await reminderMessages(s)).toHaveLength(0);
    await pass(s, at(20, 5, 12));
    expect(await reminderMessages(s)).toHaveLength(1);
  });

  test("marcado DEPOIS da hora do lembrete da véspera: não manda (registra o motivo)", async () => {
    const s = await setup();
    await insertAppt(s, at(9), { createdAt: at(10, 15, 12) });
    await pass(s, NOW);
    expect(await reminderMessages(s)).toHaveLength(0);
    expect(await rowsOf(s)).toMatchObject([{ status: "skipped", reason: "booked_after_reminder_time" }]);
  });

  test("marcado ANTES da hora (09:00) para amanhã: manda; agendamento de HOJE nunca recebe o da véspera", async () => {
    const s = await setup();
    await insertAppt(s, at(9), { createdAt: at(9, 0, 12) });
    await insertAppt(s, at(15, 0, 12), { localDate: "2026-06-12" });
    await pass(s, NOW);
    const rows = await rowsOf(s);
    expect(rows).toHaveLength(1);
    expect(rows[0].startTime).toBe(at(9));
  });

  test("IDEMPOTÊNCIA: job duas vezes e continuação reexecutada = um só lembrete", async () => {
    const s = await setup();
    await insertAppt(s, at(9));
    await pass(s, NOW);
    await pass(s, NOW);
    await pass(s, at(11, 30, 12));
    await t.mutation(internal.schedulingReminders.internalRemindersOrg, {
      organizationId: s.orgId, now: NOW, run: { scanIndex: 0, cursor: null, handled: 0, pages: 0 },
    });
    await drain();
    expect(await reminderMessages(s)).toHaveLength(1);
    expect(await rowsOf(s)).toHaveLength(1);
  });

  test("fuso fora do Brasil: Europe/Lisbon (UTC+1 em junho) usa a hora de Lisboa", async () => {
    const s = await setup({ tz: "Europe/Lisbon" });
    await insertAppt(s, Date.UTC(2026, 5, 13, 8, 0)); // sábado 09:00 em Lisboa
    await pass(s, Date.UTC(2026, 5, 12, 8, 30)); // sexta 09:30 em Lisboa: antes das 10h
    expect(await reminderMessages(s)).toHaveLength(0);
    await pass(s, Date.UTC(2026, 5, 12, 9, 30)); // 10:30 em Lisboa
    const [m] = await reminderMessages(s);
    expect(m.content).toContain("amanhã, sábado, 13/06, às 09:00");
  });

  test("janelas: dia civil local no horário de verão (America/New_York, 08/03/2026 tem 23 h)", () => {
    const tz = "America/New_York";
    const now = Date.UTC(2026, 2, 7, 15, 0); // sábado 10:00 EST
    const [w] = reminderWindows({ now, tz, dayBefore: true, dayBeforeAtMin: 600, hoursBefore: undefined });
    expect(w.to - Date.UTC(2026, 2, 8, 5, 0)).toBe(23 * 3_600_000); // domingo local: 05:00Z até 04:00Z de segunda
  });
});

describe("N horas antes", () => {
  test("independente da véspera: só 'horas antes' ligado; sai quando faltam <= N h e diz 'hoje'", async () => {
    const s = await setup({ reminders: { dayBefore: false, hoursBefore: 2 } });
    await insertAppt(s, at(15, 0, 12), { localDate: "2026-06-12", createdAt: at(8, 0, 12) });
    await insertAppt(s, at(9)); // amanhã: a véspera está desligada
    await pass(s, at(12, 0, 12)); // faltam 3 h
    expect(await reminderMessages(s)).toHaveLength(0);
    await pass(s, at(13, 30, 12)); // faltam 1 h30
    const msgs = await reminderMessages(s);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].content).toBe("Olá, Ana! Lembrete: Corte hoje, sexta-feira, 12/06, às 15:00. Se precisar mudar ou cancelar, responda por aqui.");
    expect((await rowsOf(s))[0]).toMatchObject({ kind: "hours_before", status: "sent" });
  });

  test("os dois ligados mandam UM de cada tipo quando há mais de 12 h entre eles (sem repetir)", async () => {
    const s = await setup({ reminders: { hoursBefore: 4 } });
    await insertAppt(s, at(20)); // sábado 20:00: véspera sexta 10:30; 4 h antes = sábado 16:00
    await pass(s, NOW);
    await pass(s, NOW);
    await pass(s, at(16, 5));
    await pass(s, at(16, 5));
    expect((await rowsOf(s)).map((r) => r.kind).sort()).toEqual(["day_before", "hours_before"]);
    expect(await reminderMessages(s)).toHaveLength(2);
  });

  test("B1: véspera já enviada há menos de 12 h: o 'N horas antes' vira already_reminded (nunca duas mensagens 'amanhã')", async () => {
    const s = await setup({ reminders: { hoursBefore: 12 } });
    await insertAppt(s, at(6)); // sábado 06:00: véspera sexta 10:30; 12 h antes = sexta 18:00
    await pass(s, NOW);
    expect(await reminderMessages(s)).toHaveLength(1);
    await pass(s, at(18, 5, 12));
    expect(await reminderMessages(s)).toHaveLength(1);
    expect((await rowsOf(s)).map((r) => [r.kind, r.reason])).toEqual([["day_before", undefined], ["hours_before", "already_reminded"]]);
  });

  test("B2: silêncio. 07:00 com 4 h antes: 03:05 nada; a última passada ativa da véspera (20:05) manda", async () => {
    const s = await setup({ reminders: { dayBefore: false, hoursBefore: 4 } });
    await insertAppt(s, at(7));
    await pass(s, at(3, 5));
    await pass(s, at(19, 5, 12));
    expect(await reminderMessages(s)).toHaveLength(0); // ainda há passada ativa depois (20:05)
    await pass(s, at(20, 5, 12));
    const msgs = await reminderMessages(s);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].content).toContain("amanhã, sábado, 13/06, às 07:00");
    expect(msgs[0].createdAt).toBe(at(20, 5, 12));
  });

  test("B2: sem a passada deslocada (job parado) o 'horas antes' grava quiet_hours; nunca manda de madrugada", async () => {
    const s = await setup({ reminders: { dayBefore: false, hoursBefore: 2 } });
    await insertAppt(s, at(8, 30)); // momento = 06:30 (silêncio)
    await pass(s, at(6, 35));
    expect(await rowsOf(s)).toHaveLength(0);
    await pass(s, at(8, 5));
    expect(await rowsOf(s)).toMatchObject([{ status: "skipped", reason: "quiet_hours" }]);
    expect(await reminderMessages(s)).toHaveLength(0);
  });

  test("N=2, passada às :59, horário 09:00: lembrado na véspera às 20:59 (a janela deslocada cobre o piso de 15 min)", async () => {
    const s = await setup({ reminders: { dayBefore: false, hoursBefore: 2 } });
    await insertAppt(s, at(9));
    await pass(s, at(20, 59, 12));
    const msgs = await reminderMessages(s);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].createdAt).toBe(at(20, 59, 12));
  });

  test("B2: janela de silêncio: nenhuma janela às 21:30 nem às 07:30", () => {
    const tz = "America/Sao_Paulo";
    for (const now of [at(21, 30, 12), at(7, 30, 12)]) expect(reminderWindows({ now, tz, dayBefore: true, dayBeforeAtMin: 600, hoursBefore: 4 })).toEqual([]);
  });

  test("B2: janela do 'horas antes' é [N-2, N] horas (piso de 15 min), não tudo até N", () => {
    const [w] = reminderWindows({ now: NOW, tz: "America/Sao_Paulo", dayBefore: false, dayBeforeAtMin: 600, hoursBefore: 6 });
    expect([w.from - NOW, w.to - NOW]).toEqual([4 * 3_600_000, 6 * 3_600_000]);
  });

  test("B1 na borda: véspera 08:00 + '4 h antes' + horário 07:00: o deslocado das 20:30 NÃO manda a segunda mensagem", async () => {
    const s = await setup({ reminders: { dayBeforeAtMin: 480, hoursBefore: 4 } });
    await insertAppt(s, at(7));
    await pass(s, at(8, 30, 12));
    await pass(s, at(20, 30, 12)); // exatamente 12 h depois
    expect(await reminderMessages(s)).toHaveLength(1);
    expect((await rowsOf(s)).map((r) => [r.kind, r.reason])).toEqual([["day_before", undefined], ["hours_before", "already_reminded"]]);
  });

  test("deslocado cedo demais: só '12 h antes', horário sábado 19:00 sai sábado 08:05 (11 h antes), nunca sexta 20:05", async () => {
    const s = await setup({ reminders: { dayBefore: false, hoursBefore: 12 } });
    await insertAppt(s, at(19));
    await pass(s, at(20, 5, 12));
    expect(await reminderMessages(s)).toHaveLength(0);
    await pass(s, at(8, 5));
    const msgs = await reminderMessages(s);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].content).toContain("hoje, sábado, 13/06, às 19:00");
    expect(msgs[0].createdAt).toBe(at(8, 5));
  });

  test("2: mudar SÓ a hora da véspera não apaga o lembrete de amanhã (10:00 -> 08:00 às 09:00; 18:00 -> 10:00 à tarde)", async () => {
    const s = await setup({ reminders: { dayBeforeAtMin: 600 } });
    await insertAppt(s, at(9));
    vi.setSystemTime(at(9, 0, 12));
    await admin(s).mutation(api.schedulingConfig.updateSettings, { organizationId: s.orgId, patch: { reminders: { dayBeforeAtMin: 480 } } });
    const rem = (await t.run((ctx) => ctx.db.query("schedSettings").first()))?.reminders;
    expect(rem?.dayBeforeFrom).toBe(NOW - 7 * 86_400_000); // nada carimbado
    await pass(s, at(9, 5, 12));
    expect(await reminderMessages(s)).toHaveLength(1);

    const s2 = await setup({ reminders: { dayBeforeAtMin: 1080 } });
    await insertAppt(s2, at(9));
    vi.setSystemTime(at(14, 0, 12));
    await admin(s2).mutation(api.schedulingConfig.updateSettings, { organizationId: s2.orgId, patch: { reminders: { dayBeforeAtMin: 600, hoursBefore: 4 } } });
    await pass(s2, at(14, 5, 12));
    expect((await rowsOf(s2)).map((r) => [r.kind, r.status])).toEqual([["day_before", "sent"]]);
  });

  test("2: desligar e religar carimba de novo (nada retroativo); ligar o 'horas antes' carimba só ele", async () => {
    const s = await setup({ reminders: {} });
    const sch = () => t.run((ctx) => ctx.db.query("schedSettings").first());
    vi.setSystemTime(at(14, 0, 12));
    await admin(s).mutation(api.schedulingConfig.updateSettings, { organizationId: s.orgId, patch: { reminders: { hoursBefore: 4 } } });
    expect((await sch())?.reminders).toMatchObject({ dayBeforeFrom: NOW - 7 * 86_400_000, hoursBeforeFrom: at(14, 0, 12) });
    await admin(s).mutation(api.schedulingConfig.updateSettings, { organizationId: s.orgId, patch: { reminders: { enabled: false } } });
    vi.setSystemTime(at(15, 0, 12));
    await admin(s).mutation(api.schedulingConfig.updateSettings, { organizationId: s.orgId, patch: { reminders: { enabled: true } } });
    expect((await sch())?.reminders).toMatchObject({ dayBeforeFrom: at(15, 0, 12), hoursBeforeFrom: at(15, 0, 12) });
    await insertAppt(s, at(9));
    await pass(s, at(15, 30, 12)); // a véspera (10:00) já tinha passado quando religou
    expect(await rowsOf(s)).toMatchObject([{ status: "skipped", reason: "before_activation" }]);
  });

  test("B2: nada retroativo ao ligar: ligado às 15h, a véspera (10h) de amanhã 09:00 não sai (before_activation)", async () => {
    const s = await setup({ reminders: { dayBeforeFrom: at(15, 0, 12) } });
    await insertAppt(s, at(9));
    await pass(s, at(15, 30, 12));
    expect(await reminderMessages(s)).toHaveLength(0);
    expect(await rowsOf(s)).toMatchObject([{ status: "skipped", reason: "before_activation" }]);
  });

  test("M1: tick velho (> 30 min) não envia; M2: fuso inválido não envia nem grava", async () => {
    const s = await setup();
    const id = await insertAppt(s, at(9));
    vi.setSystemTime(NOW + 31 * 60_000);
    expect(await t.mutation(internal.schedulingReminders.internalReminderItem, { organizationId: s.orgId, appointmentId: id, kind: "day_before", now: NOW })).toBe("noop");
    vi.setSystemTime(NOW);
    await t.run(async (ctx) => {
      const org = (await ctx.db.get(s.orgId))!;
      await ctx.db.patch(s.orgId, { settings: { ...org.settings, timezone: "Nao/Existe" } });
    });
    await pass(s, NOW);
    expect(await rowsOf(s)).toHaveLength(0);
    expect(await reminderMessages(s)).toHaveLength(0);
  });

  test("marcado já dentro do prazo (depois de início - N h) não recebe", async () => {
    const s = await setup({ reminders: { dayBefore: false, hoursBefore: 2 } });
    await insertAppt(s, at(15, 0, 12), { localDate: "2026-06-12", createdAt: at(13, 15, 12) });
    await pass(s, at(13, 30, 12));
    expect(await reminderMessages(s)).toHaveLength(0);
    expect(await rowsOf(s)).toMatchObject([{ status: "skipped", reason: "booked_after_reminder_time" }]);
  });

  test("validação: horas fora de 2..48 e hora da véspera inválida são recusadas; null desliga", async () => {
    const s = await setup({ reminders: false });
    for (const bad of [1, 13, 48]) {
      await expect(admin(s).mutation(api.schedulingConfig.updateSettings, { organizationId: s.orgId, patch: { reminders: { hoursBefore: bad } } })).rejects.toThrow();
    }
    for (const bad of [420, 1260, 1440]) {
      await expect(admin(s).mutation(api.schedulingConfig.updateSettings, { organizationId: s.orgId, patch: { reminders: { dayBeforeAtMin: bad } } })).rejects.toThrow();
    }
    await admin(s).mutation(api.schedulingConfig.updateSettings, { organizationId: s.orgId, patch: { reminders: { hoursBefore: 4 } } });
    await admin(s).mutation(api.schedulingConfig.updateSettings, { organizationId: s.orgId, patch: { reminders: { hoursBefore: null } } });
    const cfg = await admin(s).query(api.schedulingConfig.getConfig, { organizationId: s.orgId, closuresFrom: "2026-06-12" });
    expect(cfg?.settings.reminders?.hoursBefore).toBeUndefined();
  });
});

describe("estados que NÃO lembram", () => {
  test.each(["cancelled", "no_show", "completed", "pending_approval", "rescheduled", "checked_in"])("%s", async (status) => {
    const s = await setup();
    await insertAppt(s, at(9), { status: status as never });
    await pass(s, NOW);
    expect(await reminderMessages(s)).toHaveLength(0);
    expect(await rowsOf(s)).toHaveLength(0);
  });

  test("sem lugar (needsAttention) e pedido vencido não lembram", async () => {
    const s = await setup();
    await insertAppt(s, at(9), { needsAttention: { code: "no_resource", at: 1 } });
    await insertAppt(s, at(10), { status: "pending_approval", needsAttention: { code: "proposal_expired", at: 1 } });
    await pass(s, NOW);
    expect(await reminderMessages(s)).toHaveLength(0);
  });

  test("cancelado ENTRE a varredura e o envio: o envio reconfere o estado", async () => {
    const s = await setup();
    const id = await insertAppt(s, at(9));
    await t.run((ctx) => ctx.db.patch(id, { status: "cancelled" }));
    const out = await t.mutation(internal.schedulingReminders.internalReminderItem, { organizationId: s.orgId, appointmentId: id, kind: "day_before", now: NOW });
    expect(out).toBe("noop");
    expect(await rowsOf(s)).toHaveLength(0);
  });

  test("remarcado depois do lembrete: o documento NOVO recebe o lembrete próprio; o antigo (rescheduled) não", async () => {
    const s = await setup();
    const oldId = await insertAppt(s, at(9));
    await pass(s, NOW);
    await t.run((ctx) => ctx.db.patch(oldId, { status: "rescheduled" }));
    const newId = await insertAppt(s, at(11), { rescheduledFromId: oldId, createdAt: at(10, 40, 12) });
    // O novo foi marcado depois do momento da véspera (10:00): o motivo é gravado; sem o da véspera, vale o "horas antes".
    await pass(s, at(11, 30, 12));
    expect((await rowsOf(s)).map((r) => [r.appointmentId, r.status, r.reason])).toEqual([
      [oldId, "sent", undefined],
      [newId, "skipped", "booked_after_reminder_time"],
    ]);
    expect(await reminderMessages(s)).toHaveLength(1);
  });

  test("remarcado para amanhã ANTES da hora da véspera: o novo recebe o seu", async () => {
    const s = await setup();
    const oldId = await insertAppt(s, at(9), { status: "rescheduled" });
    const newId = await insertAppt(s, at(14), { rescheduledFromId: oldId, createdAt: at(9, 0, 12) });
    await pass(s, NOW);
    expect(await rowsOf(s)).toMatchObject([{ appointmentId: newId, status: "sent" }]);
  });
});

describe("grupo", () => {
  test("UM lembrete para o titular, citando 'N pessoas'; acompanhante sem contato: nada", async () => {
    const s = await setup();
    // O acompanhante (sem contato) vem PRIMEIRO na varredura: o titular continua sendo quem tem contato.
    const guest = await insertAppt(s, at(9), { partyKey: "g1", contactId: undefined, conversationId: undefined, guestName: "Bia" });
    const owner = await insertAppt(s, at(9), { partyKey: "g1" });
    await pass(s, NOW);
    const msgs = await reminderMessages(s);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].content).toContain("Corte para 2 pessoas amanhã");
    const rows = await rowsOf(s);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ appointmentId: owner, groupKey: "g1" });
    expect(rows[0].appointmentId).not.toBe(guest);
  });

  test("M7: o acompanhante enxerga o lembrete do grupo na linha do tempo", async () => {
    const s = await setup();
    const guest = await insertAppt(s, at(9), { partyKey: "g3", contactId: undefined, conversationId: undefined, guestName: "Bia" });
    await insertAppt(s, at(9), { partyKey: "g3" });
    await pass(s, NOW);
    const list = await admin(s).query(api.schedulingReminders.listForAppointment, { organizationId: s.orgId, appointmentId: guest });
    expect(list).toMatchObject([{ kind: "day_before", status: "sent" }]);
  });

  test("grupo sem ninguém com contato: no_contact", async () => {
    const s = await setup();
    await insertAppt(s, at(9), { partyKey: "g2", contactId: undefined, conversationId: undefined });
    await pass(s, NOW);
    expect(await rowsOf(s)).toMatchObject([{ status: "skipped", reason: "no_contact" }]);
  });
});

describe("elegibilidade e motivos de não envio", () => {
  const cases: Array<[string, (s: S, ctx: Parameters<Parameters<TestConvex<typeof schema>["run"]>[0]>[0]) => Promise<unknown>]> = [
    ["not_a_client", (s, ctx) => ctx.db.patch(s.contactId, { relation: "supplier" })],
    ["group_conversation", (s, ctx) => ctx.db.patch(s.conversationId, { kind: "group" })],
    ["no_conversation", (s, ctx) => ctx.db.delete(s.conversationId)],
    ["channel_unsupported", (s, ctx) => ctx.db.patch(s.conversationId, { channel: "email" })],
    ["opted_out", (s, ctx) => ctx.db.insert("optOuts", { organizationId: s.orgId, phone: "5511988887777", source: "manual", createdAt: Date.now() } as never)],
    ["not_on_whatsapp", (s, ctx) => ctx.db.patch(s.contactId, { whatsappCheck: { phone: "5511988887777", status: "not_on_whatsapp", checkedAt: Date.now() } })],
  ];
  for (const [reason, mutate] of cases) {
    test(reason, async () => {
      const s = await setup();
      await insertAppt(s, at(9));
      await t.run((ctx) => mutate(s, ctx));
      await pass(s, NOW);
      expect(await rowsOf(s)).toMatchObject([{ status: "skipped", reason }]);
      expect(await reminderMessages(s)).toHaveLength(0);
    });
  }

  test("recent_change_notice: aviso de mudança DESTE horário ENVIADO há < 3 h pula o lembrete; pendente ou mais velho não", async () => {
    const notice = (s: S, appointmentId: Id<"schedAppointments">, status: "sent" | "pending", decidedAt: number) =>
      t.run((ctx) =>
        ctx.db.insert("schedCustomerNotices", {
          organizationId: s.orgId, appointmentId, event: "rescheduled", dedupeKey: `k:${appointmentId}:${decidedAt}`, startTime: at(9),
          actorVia: "app", status, createdAt: decidedAt - 60_000, ...(status === "sent" ? { decidedAt } : {}),
        })
      );
    // Enviado 30 min antes da passada: o lembrete é pulado com o motivo próprio (nenhuma segunda mensagem).
    const s1 = await setup();
    const a1 = await insertAppt(s1, at(9));
    await notice(s1, a1, "sent", NOW - 30 * 60_000);
    await pass(s1, NOW);
    expect(await rowsOf(s1)).toMatchObject([{ status: "skipped", reason: "recent_change_notice", appointmentId: a1 }]);
    expect(await reminderMessages(s1)).toHaveLength(0);
    // Enviado há mais de 3 h: o lembrete sai.
    const s2 = await setup();
    const a2 = await insertAppt(s2, at(9));
    await notice(s2, a2, "sent", NOW - 3 * 3_600_000 - 60_000);
    await pass(s2, NOW);
    expect(await rowsOf(s2)).toMatchObject([{ status: "sent", appointmentId: a2 }]);
  });

  test("ordem certa (acertos): aviso de mudança PENDENTE do mesmo horário faz o lembrete esperar (nada gravado); na última passada sai", async () => {
    const s = await setup();
    const a = await insertAppt(s, at(9));
    const noticeId = await t.run((ctx) =>
      ctx.db.insert("schedCustomerNotices", {
        organizationId: s.orgId, appointmentId: a, event: "rescheduled", dedupeKey: `k:${a}`, startTime: at(9), actorVia: "app", status: "pending", createdAt: NOW - 5_000,
      })
    );
    await pass(s, NOW);
    expect(await rowsOf(s)).toHaveLength(0); // espera: nenhuma linha `skipped`
    expect(await reminderMessages(s)).toHaveLength(0);
    // Na ÚLTIMA passada que ainda cobre a véspera (15:00; a seguinte já passa da tolerância), segue a regra de sempre.
    await pass(s, at(15, 0, 12));
    expect(await rowsOf(s)).toMatchObject([{ status: "sent", appointmentId: a }]);
    expect((await t.run((ctx) => ctx.db.get(noticeId)))?.status).toBe("pending");
  });

  test("ordem certa: o aviso pendente saiu entre as passadas = o lembrete seguinte cai em recent_change_notice (uma mensagem só)", async () => {
    const s = await setup();
    const a = await insertAppt(s, at(9));
    const noticeId = await t.run((ctx) =>
      ctx.db.insert("schedCustomerNotices", {
        organizationId: s.orgId, appointmentId: a, event: "rescheduled", dedupeKey: `k:${a}`, startTime: at(9), actorVia: "app", status: "pending", createdAt: NOW - 5_000,
      })
    );
    await pass(s, NOW);
    expect(await rowsOf(s)).toHaveLength(0);
    await t.run((ctx) => ctx.db.patch(noticeId, { status: "sent", decidedAt: NOW + 60_000 }));
    await pass(s, NOW + 3_600_000);
    expect(await rowsOf(s)).toMatchObject([{ status: "skipped", reason: "recent_change_notice" }]);
  });

  test("interruptor único AGENDA_CUSTOMER_MESSAGES_DISABLED: nada sai, linha `globally_disabled` (rótulo próprio)", async () => {
    const s = await setup();
    const a = await insertAppt(s, at(9));
    process.env.AGENDA_CUSTOMER_MESSAGES_DISABLED = "true";
    try {
      await pass(s, NOW);
    } finally {
      delete process.env.AGENDA_CUSTOMER_MESSAGES_DISABLED;
    }
    expect(await rowsOf(s)).toMatchObject([{ status: "skipped", reason: "globally_disabled", appointmentId: a }]);
    expect(await reminderMessages(s)).toHaveLength(0);
    const list = await admin(s).query(api.schedulingReminders.listForAppointment, { organizationId: s.orgId, appointmentId: a });
    assertMatchesReturns(list, reminders.listForAppointment);
    expect(list[0]).toMatchObject({ reason: "globally_disabled", reasonLabel: REMINDER_REASON_LABEL.globally_disabled });
    expect(REMINDER_SKIP_REASONS).toContain("globally_disabled");
  });

  test("lembrete NÃO reordena o inbox (acertos): `lastMessageAt`, prévia e não lidas ficam; a linha do tempo mostra a entrega real", async () => {
    const s = await setup();
    const a = await insertAppt(s, at(9));
    const before = await t.run(async (ctx) => {
      const mid = await ctx.db.insert("messages", {
        organizationId: s.orgId, conversationId: s.conversationId, direction: "outbound", senderType: "human", content: "Combinado!", contentType: "text", isInternal: false, createdAt: NOW - 5 * 3_600_000,
      } as never);
      await ctx.db.patch(s.conversationId, {
        lastMessageAt: NOW - 5 * 3_600_000, lastMessageId: mid, lastMessageDirection: "outbound", lastMessagePreview: "Combinado!", lastMessagePreviewAt: NOW - 5 * 3_600_000, unreadCount: 2, messageCount: 1,
      });
      return (await ctx.db.get(s.conversationId))!;
    });
    await pass(s, NOW);
    const [msg] = await reminderMessages(s);
    expect(msg).toBeDefined();
    const after = (await t.run((ctx) => ctx.db.get(s.conversationId)))!;
    expect(after.lastMessageAt).toBe(before.lastMessageAt);
    expect(after.lastMessageId).toBe(before.lastMessageId);
    expect(after.lastMessagePreview).toBe("Combinado!");
    expect(after.unreadCount).toBe(2);
    expect(after.messageCount).toBe(2);
    // Entrega real na linha do tempo: o canal recusou depois = "não entregue".
    await t.run((ctx) => ctx.db.patch(msg._id, { deliveryStatus: "failed" }));
    const list = await admin(s).query(api.schedulingReminders.listForAppointment, { organizationId: s.orgId, appointmentId: a });
    assertMatchesReturns(list, reminders.listForAppointment);
    expect(list[0]).toMatchObject({ status: "sent", delivery: "failed" });
  });

  test("sem contato no agendamento: no_contact", async () => {
    const s = await setup();
    await insertAppt(s, at(9), { contactId: undefined });
    await pass(s, NOW);
    expect(await rowsOf(s)).toMatchObject([{ status: "skipped", reason: "no_contact" }]);
  });

  test("API oficial do WhatsApp NÃO envia (official_api_not_supported), mesmo dentro da janela de 24 h", async () => {
    const s = await setup({ provider: "meta" });
    await insertAppt(s, at(9));
    await t.run((ctx) => ctx.db.patch(s.conversationId, { lastInboundAt: Date.now() - 600_000 }));
    await pass(s, NOW);
    expect(await rowsOf(s)).toMatchObject([{ status: "skipped", reason: "official_api_not_supported" }]);
    expect(await reminderMessages(s)).toHaveLength(0);
  });

  test("canal desconectado é passageiro: sem linha enquanto há outra passada; na última chance grava; reconectar a tempo envia", async () => {
    const s = await setup();
    await insertAppt(s, at(20));
    await t.run((ctx) => ctx.db.patch(s.configId, { bridgeSessionState: "logged_out" }));
    await pass(s, NOW);
    expect(await rowsOf(s)).toHaveLength(0);
    await t.run((ctx) => ctx.db.patch(s.configId, { bridgeSessionState: "connected" }));
    await pass(s, at(11, 30, 12));
    expect(await reminderMessages(s)).toHaveLength(1);

    const s2 = await setup();
    await insertAppt(s2, at(20));
    await t.run((ctx) => ctx.db.patch(s2.configId, { bridgeSessionState: "logged_out" }));
    await pass(s2, at(15, 30, 12)); // a próxima passada (16:30) já estaria fora da tolerância
    expect(await rowsOf(s2)).toMatchObject([{ status: "skipped", reason: "channel_disconnected" }]);
  });

  test("modo leitura (plan_readonly) na última chance", async () => {
    const s = await setup();
    await insertAppt(s, at(20));
    await t.run((ctx) => ctx.db.patch(s.orgId, { billing: { plan: "profissional", status: "read_only", updatedAt: 1 } }));
    await pass(s, at(15, 30, 12));
    expect(await rowsOf(s)).toMatchObject([{ status: "skipped", reason: "plan_readonly" }]);
  });

  test("todo motivo tem rótulo PT-BR", () => {
    for (const r of REMINDER_SKIP_REASONS) expect(REMINDER_REASON_LABEL[r].length).toBeGreaterThan(5);
  });
});

describe("interruptores", () => {
  test("org sem lembrete ligado: a passada horária NÃO agenda nada de lembrete; com ele, agenda", async () => {
    const off = await setup({ reminders: false });
    await t.mutation(internal.schedulingJobs.internalOutcomePendingOrg, { organizationId: off.orgId, now: NOW });
    expect(await scheduledNames()).not.toContain("schedulingReminders:internalRemindersOrg");
    // Sem aceite (enabled sem `ack`) também é desligado.
    const noAck = await setup({ reminders: false });
    await t.run((ctx) => ctx.db.insert("schedSettings", { organizationId: noAck.orgId, reminders: { enabled: true }, updatedAt: 1 }));
    await t.mutation(internal.schedulingJobs.internalOutcomePendingOrg, { organizationId: noAck.orgId, now: NOW });
    expect(await scheduledNames()).not.toContain("schedulingReminders:internalRemindersOrg");
    const on = await setup();
    await t.mutation(internal.schedulingJobs.internalOutcomePendingOrg, { organizationId: on.orgId, now: NOW });
    expect(await scheduledNames()).toContain("schedulingReminders:internalRemindersOrg");
  });

  test("org com lembrete desligado: a passada direta não lê nem envia nada", async () => {
    const s = await setup({ reminders: { enabled: false } });
    await insertAppt(s, at(9));
    await pass(s, NOW);
    expect(await rowsOf(s)).toHaveLength(0);
    expect(await reminderMessages(s)).toHaveLength(0);
  });

  test("AGENDA_REMINDERS_DISABLED=true: nada agenda nem envia (nem o envio direto)", async () => {
    const s = await setup();
    const id = await insertAppt(s, at(9));
    process.env[KILL] = "true";
    await t.mutation(internal.schedulingJobs.internalOutcomePendingOrg, { organizationId: s.orgId, now: NOW });
    await drain();
    expect(await scheduledNames()).not.toContain("schedulingReminders:internalRemindersOrg");
    await pass(s, NOW);
    expect(await t.mutation(internal.schedulingReminders.internalReminderItem, { organizationId: s.orgId, appointmentId: id, kind: "day_before", now: NOW })).toBe("noop");
    expect(await rowsOf(s)).toHaveLength(0);
    delete process.env[KILL];
    await pass(s, NOW);
    expect(await reminderMessages(s)).toHaveLength(1);
  });

  test("outra org com os mesmos horários nunca é tocada", async () => {
    const s = await setup();
    await insertAppt(s, at(9));
    const other = await setup();
    await pass(s, NOW);
    expect(await rowsOf(other)).toHaveLength(0);
  });
});

describe("volume", () => {
  test("1: 600 horários de amanhã (scheduled e confirmed) + 'horas antes' com a véspera cheia: todos lembrados dentro das 6 h; o 'horas antes' sai na primeira passada", async () => {
    const s = await setup({ reminders: { hoursBefore: 4 } });
    for (let i = 0; i < 600; i++) await insertAppt(s, at(12) + i * 1000, { status: i % 2 === 0 ? "scheduled" : "confirmed" });
    const today = await insertAppt(s, at(14, 0, 12), { localDate: "2026-06-12", createdAt: at(8, 0, 12) });
    await pass(s, at(10, 5, 12));
    const first = await rowsOf(s);
    expect(first.some((r) => r.appointmentId === today && r.kind === "hours_before" && r.status === "sent")).toBe(true); // a faixa curta vem primeiro
    expect(first.filter((r) => r.kind === "day_before")).toHaveLength(600); // abaixo do teto de 1.000 por passada: tudo na primeira
    for (const [h, m] of [[11, 5]]) await pass(s, at(h, m, 12));
    const all = await rowsOf(s);
    expect(all.filter((r) => r.kind === "day_before" && r.status === "sent")).toHaveLength(600);
    expect(all.filter((r) => r.kind === "hours_before" && r.status === "sent")).toHaveLength(1);
  }, 300_000);

  test("150 agendamentos: a continuação paginada envia todos, uma vez cada (e uma segunda passada não repete)", async () => {
    const s = await setup();
    for (let i = 0; i < 150; i++) await insertAppt(s, at(9) + i * 60_000);
    await pass(s, NOW);
    expect(await reminderMessages(s)).toHaveLength(150);
    await pass(s, NOW);
    expect(await reminderMessages(s)).toHaveLength(150);
    expect(await rowsOf(s)).toHaveLength(150);
  }, 60_000);

  test("teto por passada (1.000): 1.500 agendamentos mandam 1.000 na primeira passada (com aviso só com contagem e id) e o resto na seguinte", async () => {
    const s = await setup();
    for (let i = 0; i < 1500; i++) await insertAppt(s, at(9) + i * 1000, { status: i % 2 === 0 ? "scheduled" : "confirmed" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await pass(s, NOW);
    expect(await rowsOf(s)).toHaveLength(1000);
    const cut = warn.mock.calls.map((c) => String(c[0])).filter((m) => m.includes("teto de 1000"));
    expect(cut.length).toBeGreaterThan(0);
    expect(cut[0]).toContain(s.orgId);
    expect(cut[0]).not.toMatch(/Ana|5511/);
    warn.mockRestore();
    await pass(s, at(11, 30, 12));
    expect(await rowsOf(s)).toHaveLength(1500);
    expect(await reminderMessages(s)).toHaveLength(1500);
  }, 900_000);
});

describe("porta única (B3)", () => {
  // LIMITAÇÃO: é um ALARME, não uma prova. Casa o texto `schedNotice:` nos arquivos fonte; quem montar a chave de outro jeito
  // (variável, spread, string dinâmica) passa. Serve para falhar quando alguém copia o padrão da mensagem sem passar pelas portas.
  test("mensagem com metadata.schedNotice só é escrita pelas duas portas (aviso e lembrete)", () => {
    const root = __dirname;
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.name === "_generated" || e.name === "node_modules") continue;
        const full = join(dir, e.name);
        if (e.isDirectory()) walk(full);
        else if (e.name.endsWith(".ts") && !e.name.includes(".test")) files.push(full);
      }
    };
    walk(root);
    const writers = files.filter((f) => /schedNotice\s*:/.test(readFileSync(f, "utf8"))).map((f) => f.slice(root.length + 1));
    expect(writers.sort()).toEqual(["lib/schedCustomerNoticeOps.ts", "lib/schedReminderOps.ts"]);
  });
});

describe("configuração e telas", () => {
  test("ligar: aceite próprio gravado uma vez (auditoria high); Copiloto não liga; getConfig e a linha do tempo batem com o returns", async () => {
    const s = await setup({ reminders: false });
    const cfg0 = await admin(s).query(api.schedulingConfig.getConfig, { organizationId: s.orgId, closuresFrom: "2026-06-12" });
    expect(cfg0?.settings.reminders).toMatchObject({ enabled: false, dayBefore: true, dayBeforeAtMin: 600 });
    assertMatchesReturns(cfg0, config.getConfig);
    await expect(
      t.run(async (ctx) =>
        updateSchedSettingsCore(ctx, { organizationId: s.orgId, member: (await ctx.db.get(s.admin.memberId))!, patch: { reminders: { enabled: true } }, via: "copilot", now: Date.now() })
      )
    ).rejects.toThrow(/tela de configurações/);
    await expect(t.withIdentity(identityOf(s.agent)).mutation(api.schedulingConfig.updateSettings, { organizationId: s.orgId, patch: { reminders: { enabled: true } } })).rejects.toThrow();
    // `enabled: true` sozinho NÃO liga (I2): o aceite é um argumento explícito.
    await expect(admin(s).mutation(api.schedulingConfig.updateSettings, { organizationId: s.orgId, patch: { reminders: { enabled: true } } })).rejects.toThrow(/aceite/);
    await admin(s).mutation(api.schedulingConfig.updateSettings, { organizationId: s.orgId, patch: { reminders: { enabled: true, hoursBefore: 3 } }, remindersAck: true });
    const stamped = (await t.run((ctx) => ctx.db.query("schedSettings").first()))?.reminders;
    expect(stamped).toMatchObject({ dayBeforeFrom: Date.now(), hoursBeforeFrom: Date.now() });
    await admin(s).mutation(api.schedulingConfig.updateSettings, { organizationId: s.orgId, patch: { reminders: { enabled: false } } });
    vi.setSystemTime(NOW + 60_000);
    await admin(s).mutation(api.schedulingConfig.updateSettings, { organizationId: s.orgId, patch: { reminders: { enabled: true } } }); // religar: o aceite já existe
    const cfg = await admin(s).query(api.schedulingConfig.getConfig, { organizationId: s.orgId, closuresFrom: "2026-06-12" });
    expect(cfg?.settings.reminders).toMatchObject({ enabled: true, hoursBefore: 3, ack: { by: s.admin.memberId }, dayBeforeFrom: NOW + 60_000, hoursBeforeFrom: NOW + 60_000 });
    assertMatchesReturns(cfg, config.getConfig);
    const high = await t.run(async (ctx) =>
      (await ctx.db.query("auditLogs").collect()).filter((l) => l.organizationId === s.orgId && (l.metadata as { remindersAck?: string })?.remindersAck === "granted")
    );
    expect(high).toHaveLength(1);
    expect(high[0].severity).toBe("high");
    // O aceite do aviso ao cliente é OUTRO: ligar o lembrete não o concede.
    expect(cfg?.settings.customerNotices?.enabled).toBe(false);
  });

  test("listForAppointment e previewReminderTexts", async () => {
    const s = await setup();
    const id = await insertAppt(s, at(9));
    await pass(s, NOW);
    const list = await admin(s).query(api.schedulingReminders.listForAppointment, { organizationId: s.orgId, appointmentId: id });
    expect(list).toMatchObject([{ kind: "day_before", status: "sent", channel: "WhatsApp" }]);
    assertMatchesReturns(list, reminders.listForAppointment);
    const pv = await admin(s).query(api.schedulingReminders.previewReminderTexts, { organizationId: s.orgId, now: NOW });
    expect(pv?.dayBefore).toBe("Olá, Ana! Lembrete: Corte amanhã, sábado, 13/06, às 10:00. Se precisar mudar ou cancelar, responda por aqui.");
    assertMatchesReturns(pv, reminders.previewReminderTexts);
    expect(await t.withIdentity(identityOf(s.agent)).query(api.schedulingReminders.previewReminderTexts, { organizationId: s.orgId, now: NOW })).toBeNull();
  });

  test("texto: sem nome vira 'Olá!'; nome do serviço limpo; nunca profissional/preço", () => {
    const txt = buildReminderText({ kind: "day_before", serviceName: "  *Corte*\n_x_ ", startTime: at(9), now: NOW, tz: "America/Sao_Paulo" });
    expect(txt).toBe("Olá! Lembrete: Corte x amanhã, sábado, 13/06, às 09:00. Se precisar mudar ou cancelar, responda por aqui.");
  });
});
