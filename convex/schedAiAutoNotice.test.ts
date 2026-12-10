/// <reference types="vite/client" />
/**
 * Agenda v2: "IA marca sozinha" na porta de reserva.
 * (1) Aviso `appointment_ai_booked` quando a IA marca SOZINHA (`aiAutoBooked`; profissional do horário + `agenda >= edit`;
 *     nunca para equipe, rascunho aprovado por humano nem grupo, que nasce sempre pendente).
 * (2) Teto diário do que a IA marca sozinha (`ai.maxAiBookingsPerOrgPerDay`): acima dele nasce `pending_approval`, com o
 *     aviso de "teto atingido" uma vez por dia local por org e o motivo na auditoria; `0` = sem teto.
 * O `convex-test` roda uma função por vez: a corrida entre duas marcações concorrentes é garantida pelo read set da
 * faixa lida (cabeçalho de `lib/schedBookingOps.ts`), não por este arquivo.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { DEFAULT_PERMISSIONS } from "./lib/permissions";
import { bookAppointmentCore } from "./lib/schedBookingOps";
import { resolveSchedSettings } from "./lib/schedSettingsDefaults";
import { assertMatchesReturns } from "./lib/assertMatchesValidator.test-helper";
import * as config from "./schedulingConfig";
import * as notificationPreferences from "./notificationPreferences";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

const NOW = new Date("2026-06-12T12:00:00Z").getTime(); // sexta, 09:00 em São Paulo
/** Instante de `h:m` (São Paulo, UTC-3) do dia `day` de junho/2026 (15 = segunda-feira). */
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

async function seed(ai: NonNullable<Doc<"schedSettings">["ai"]> | null = {}) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Clínica IA",
      slug: `org-${Math.random().toString(36).slice(2)}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { scheduling: true } },
      createdAt: now,
      updatedAt: now,
    });
    const member = async (name: string, role: "admin" | "agent", agenda?: "none" | "view_own" | "view_all") => {
      const userId = await ctx.db.insert("users", {});
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId, name, role, type: "human", status: "active",
        ...(agenda ? { permissions: { ...DEFAULT_PERMISSIONS.agent, agenda } } : {}),
        createdAt: now, updatedAt: now,
      });
      return { userId, memberId };
    };
    const admin = await member("Admin", "admin"); // manage
    const editor = await member("Editor", "agent"); // edit (padrão do agente)
    const pro = await member("Profissional", "agent", "view_own"); // ligado ao recurso-pessoa
    const viewAll = await member("VeTudo", "agent", "view_all");
    const none = await member("SemAgenda", "agent", "none");
    const aiMemberId = await ctx.db.insert("teamMembers", { organizationId, name: "IA", role: "ai", type: "ai", status: "active", createdAt: now, updatedAt: now });
    const contacts: Id<"contacts">[] = [];
    for (let i = 0; i < 8; i++) {
      contacts.push(await ctx.db.insert("contacts", { organizationId, firstName: `Cliente${i}`, lastName: "Teste", tags: [], createdAt: now, updatedAt: now }));
    }
    const conversationId = await ctx.db.insert("conversations", { organizationId, channel: "whatsapp", status: "active", messageCount: 0, createdAt: now, updatedAt: now });
    const proResource = await ctx.db.insert("schedResources", {
      organizationId, kind: "person", name: "Dra. Pro", capacity: 1, weekly: WEEKDAYS, tags: [], sortOrder: 0, active: true, teamMemberId: pro.memberId, createdAt: now, updatedAt: now,
    });
    const room = await ctx.db.insert("schedResources", {
      organizationId, kind: "room", name: "Salão", capacity: 50, weekly: WEEKDAYS, tags: [], sortOrder: 1, active: true, createdAt: now, updatedAt: now,
    });
    const mkService = (name: string, requirements: Doc<"schedServices">["requirements"]) =>
      ctx.db.insert("schedServices", { organizationId, name, durationMin: 60, bufferBeforeMin: 0, bufferAfterMin: 0, requirements, sortOrder: 0, active: true, createdAt: now, updatedAt: now });
    const withPro = await mkService("Consulta", [{ role: "Profissional", kind: "person", resourceIds: [proResource] }]);
    const roomOnly = await mkService("Aula", [{ role: "Sala", kind: "room", resourceIds: [room] }]);
    if (ai !== null) {
      await ctx.db.insert("schedSettings", {
        organizationId,
        ai: { book: "auto", autoAck: { by: admin.memberId, at: now }, firstVisitNeedsApproval: false, ...ai },
        updatedAt: now,
      });
    }
    return { organizationId, admin, editor, pro, viewAll, none, aiMemberId, contacts, conversationId, proResource, room, services: { withPro, roomOnly } };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;

const aiActor = (s: Seed) => ({ type: "ai" as const, memberId: s.aiMemberId, conversationId: s.conversationId });
const aiBook = (s: Seed, extra: Record<string, unknown> = {}) =>
  t.mutation(internal.schedulingMutations.internalBookAppointment, {
    organizationId: s.organizationId, serviceId: s.services.roomOnly, startTime: at(10), contactId: s.contacts[0],
    actor: aiActor(s), origin: "ai", initialStatus: "scheduled", ...extra,
  } as never) as Promise<{ ok: boolean; status?: string; appointmentId?: Id<"schedAppointments"> }>;


/** IA marca para o contato `i` (cada um no seu horário; a IA assume 1 ativo por serviço por contato). */
const aiBookFor = (s: Seed, i: number, extra: Record<string, unknown> = {}) => aiBook(s, { contactId: s.contacts[i], startTime: at(8 + i), ...extra });

/** Rascunho aprovado por uma pessoa (modo sugestão): a tool chama a porta com `humanApproved` (vindo de `approvedBy`). */
const humanApprovedBook = (s: Seed, i: number) =>
  t.run(async (ctx) =>
    bookAppointmentCore(ctx, {
      organizationId: s.organizationId, serviceId: s.services.roomOnly, startTime: at(8 + i), contactId: s.contacts[i], conversationId: s.conversationId,
      actor: { type: "ai", member: (await ctx.db.get(s.aiMemberId))!, conversationId: s.conversationId }, origin: "ai",
      initialStatus: "scheduled", humanApproved: true, auditMetadata: { approvedBy: s.admin.memberId }, now: Date.now(),
    })
  );

const notificationsOf = (s: Seed, type: string) =>
  t.run(async (ctx) => (await ctx.db.query("notifications").collect()).filter((n) => n.organizationId === s.organizationId && n.type === type));

const createAuditOf = (id: Id<"schedAppointments"> | undefined) =>
  t.run(async (ctx) => (await ctx.db.query("auditLogs").collect()).find((l) => l.entityId === id && l.action === "create"));

const setAi = (s: Seed, patch: Record<string, unknown>) =>
  t.run(async (ctx) => {
    const doc = (await ctx.db.query("schedSettings").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).first())!;
    await ctx.db.patch(doc._id, { ai: { ...doc.ai, ...patch } });
  });

describe("aviso quando a IA marca sozinha", () => {
  test("IA em auto → scheduled avisa o profissional do horário e quem tem agenda >= edit; nada de pedido de aprovação", async () => {
    const s = await seed();
    const r = await aiBook(s, { serviceId: s.services.withPro });
    expect(r.ok).toBe(true);
    expect(r.status).toBe("scheduled");
    const appt = await t.run((ctx) => ctx.db.get(r.appointmentId!));
    expect(appt?.aiAutoBooked).toBe(true);
    const notes = await notificationsOf(s, "appointment_ai_booked");
    expect(notes.map((n) => n.memberId).sort()).toEqual([s.admin.memberId, s.editor.memberId, s.pro.memberId].sort());
    expect(notes.every((n) => (n.data as { appointmentId?: string }).appointmentId === r.appointmentId)).toBe(true);
    expect(notes.every((n) => n.conversationId === s.conversationId)).toBe(true);
    // O texto diz que foi a IA, sem nome de cliente.
    expect(notes[0].title).toBe("A IA marcou um horário sozinha");
    expect(notes[0].body).toMatch(/Consulta/);
    expect(`${notes[0].title} ${notes[0].body}`).not.toMatch(/Cliente0|Teste/);
    expect(await notificationsOf(s, "appointment_pending_approval")).toHaveLength(0);
  });

  test("membro removido (removedAt) ou inativo não recebe, nem sendo o profissional do horário", async () => {
    const s = await seed();
    await t.run(async (ctx) => {
      await ctx.db.patch(s.pro.memberId, { removedAt: NOW });
      await ctx.db.patch(s.editor.memberId, { status: "inactive" });
    });
    await aiBook(s, { serviceId: s.services.withPro });
    expect((await notificationsOf(s, "appointment_ai_booked")).map((n) => n.memberId)).toEqual([s.admin.memberId]);
  });

  test("marcação da equipe (staff) não gera o aviso; IA em pending_approval só gera o aviso de aprovação", async () => {
    const s = await seed();
    const staff = await t.mutation(internal.schedulingMutations.internalBookAppointment, {
      organizationId: s.organizationId, serviceId: s.services.withPro, startTime: at(10), contactId: s.contacts[1],
      actor: { type: "human", memberId: s.editor.memberId }, origin: "staff",
    } as never);
    expect((staff as { status: string }).status).toBe("scheduled");
    expect(await notificationsOf(s, "appointment_ai_booked")).toHaveLength(0);

    const pending = await aiBook(s, { contactId: s.contacts[2], startTime: at(11), initialStatus: "pending_approval" });
    expect(pending.status).toBe("pending_approval");
    expect(await notificationsOf(s, "appointment_ai_booked")).toHaveLength(0);
    expect(await notificationsOf(s, "appointment_pending_approval")).toHaveLength(2); // admin + editor
  });

  test("rascunho aprovado por uma pessoa: nasce scheduled, sem aviso de 'marcou sozinha' e sem carimbo", async () => {
    const s = await seed();
    const r = await humanApprovedBook(s, 0);
    expect(r.ok && "status" in r && r.status).toBe("scheduled");
    const appt = await t.run((ctx) => ctx.db.get((r as { appointmentId: Id<"schedAppointments"> }).appointmentId));
    expect(appt?.aiAutoBooked).toBeUndefined();
    expect(await notificationsOf(s, "appointment_ai_booked")).toHaveLength(0);
  });

  test("grupo da IA (caminho real da tool) = um aviso de aprovação por destinatário; nunca 'marcou sozinha'", async () => {
    const s = await seed();
    const r = await t.mutation(internal.schedulingMutations.internalBookParty, {
      organizationId: s.organizationId, serviceId: s.services.roomOnly, startTime: at(10), contactId: s.contacts[0],
      actor: aiActor(s), origin: "ai", companions: [{ guestName: "Acompanhante 1" }],
    } as never);
    expect((r as { ok: boolean }).ok).toBe(true);
    expect(await notificationsOf(s, "appointment_ai_booked")).toHaveLength(0);
    const notes = await notificationsOf(s, "appointment_pending_approval");
    expect(notes).toHaveLength(2);
    expect(notes.every((n) => /grupo de 2 pessoas/.test(n.body ?? ""))).toBe(true);
  });

  test("preferência própria `agendaAiBooked`: aparece nas preferências efetivas e o retorno confere com o validator", async () => {
    const s = await seed();
    const prefs = await t.withIdentity({ subject: `${s.admin.userId}|s1` }).query(api.notificationPreferences.getMyEffectivePreferences, { organizationId: s.organizationId });
    assertMatchesReturns(prefs, notificationPreferences.getMyEffectivePreferences);
    expect(prefs.flags.agendaAiBooked).toBe(true);
    expect(prefs.channels.push.agendaAiBooked).toBe(true);
    // Desligar o push deste aviso não mexe nos pedidos para aprovar.
    await t.withIdentity({ subject: `${s.admin.userId}|s1` }).mutation(api.notificationPreferences.setChannelPref, {
      organizationId: s.organizationId, channel: "push", flag: "agendaAiBooked", enabled: false,
    } as never);
    const after = await t.withIdentity({ subject: `${s.admin.userId}|s1` }).query(api.notificationPreferences.getMyEffectivePreferences, { organizationId: s.organizationId });
    expect(after.channels.push.agendaAiBooked).toBe(false);
    expect(after.channels.push.agendaApproval).toBe(true);
  });
});

describe("teto diário do que a IA marca sozinha", () => {
  test("padrão 20, faixa 0..200 resolvida", () => {
    expect(resolveSchedSettings(null).ai.maxAiBookingsPerOrgPerDay).toBe(20);
    const doc = (n: number) => ({ ai: { maxAiBookingsPerOrgPerDay: n } }) as unknown as Doc<"schedSettings">;
    expect(resolveSchedSettings(doc(0)).ai.maxAiBookingsPerOrgPerDay).toBe(0);
    expect(resolveSchedSettings(doc(9999)).ai.maxAiBookingsPerOrgPerDay).toBe(200);
  });

  test("até o teto nasce scheduled; acima vira pending_approval; aviso de teto UMA vez no dia; auditoria de todos", async () => {
    const s = await seed({ maxAiBookingsPerOrgPerDay: 2 });
    expect((await aiBookFor(s, 0)).status).toBe("scheduled");
    expect((await aiBookFor(s, 1)).status).toBe("scheduled");
    const third = await aiBookFor(s, 2);
    expect(third.ok).toBe(true);
    expect(third.status).toBe("pending_approval");
    const fourth = await aiBookFor(s, 3);
    expect(fourth.status).toBe("pending_approval");

    const pending = await notificationsOf(s, "appointment_pending_approval");
    const capNotes = pending.filter((n) => (n.data as { reason?: string }).reason === "ai_daily_cap");
    expect(capNotes).toHaveLength(2); // admin + editor, só pelo 3º
    expect(capNotes.every((n) => (n.data as { appointmentId?: string }).appointmentId === third.appointmentId)).toBe(true);
    expect(capNotes[0].title).toBe("A IA atingiu o teto de 2 marcações de hoje");
    const normal = pending.filter((n) => (n.data as { appointmentId?: string }).appointmentId === fourth.appointmentId);
    expect(normal).toHaveLength(2);
    // Admin/editor veem o cliente: o título leva o primeiro nome.
    expect(normal[0].title).toMatch(/^A IA reservou um horário para \S+ e aguarda você$/);
    expect(await notificationsOf(s, "appointment_ai_booked")).toHaveLength(4); // 2 marcações × (admin + editor)

    // Auditoria: TODO rebaixado pelo teto diz por quê; o marcado sozinho, não.
    for (const id of [third.appointmentId, fourth.appointmentId]) {
      expect((await createAuditOf(id))?.metadata).toMatchObject({ pendingReason: "ai_daily_cap", dailyCap: 2 });
    }
    const firstAudit = await createAuditOf((await t.run(async (ctx) => (await ctx.db.query("schedAppointments").collect()).find((a) => a.aiAutoBooked)))?._id);
    expect(firstAudit?.metadata?.pendingReason).toBeUndefined();
  });

  test("teto baixado no meio do dia (contagem já acima): o aviso de teto sai mesmo assim, uma vez", async () => {
    const s = await seed({ maxAiBookingsPerOrgPerDay: 5 });
    for (let i = 0; i < 3; i++) expect((await aiBookFor(s, i)).status).toBe("scheduled");
    await setAi(s, { maxAiBookingsPerOrgPerDay: 1 });
    expect((await aiBookFor(s, 3)).status).toBe("pending_approval");
    expect((await aiBookFor(s, 4)).status).toBe("pending_approval");
    const capNotes = (await notificationsOf(s, "appointment_pending_approval")).filter((n) => (n.data as { reason?: string }).reason === "ai_daily_cap");
    expect(capNotes).toHaveLength(2); // uma rodada (admin + editor), pelo primeiro rebaixado
    expect(capNotes[0].title).toBe("A IA atingiu o teto de 1 marcação de hoje");
  });

  test("pedido pendente da IA (primeira visita, pedido pendente) não consome o teto", async () => {
    const s = await seed({ maxAiBookingsPerOrgPerDay: 1, firstVisitNeedsApproval: true });
    // Primeira visita: pendente, sem carimbo.
    expect((await aiBookFor(s, 0)).status).toBe("pending_approval");
    expect((await aiBookFor(s, 1, { initialStatus: "pending_approval" })).status).toBe("pending_approval");
    // O contato 2 já veio antes: a vaga do dia continua livre para ele.
    await t.run((ctx) =>
      ctx.db.insert("schedAppointments", {
        organizationId: s.organizationId, serviceId: s.services.roomOnly, serviceName: "Aula", kind: "normal", startTime: at(10, 0, 8), endTime: at(11, 0, 8),
        blockStart: at(10, 0, 8), blockEnd: at(11, 0, 8), localDate: "2026-06-08", status: "completed", origin: "staff", contactId: s.contacts[2], resources: [],
        statusChangedAt: NOW, createdAt: NOW - 86_400_000 * 5, updatedAt: NOW,
      })
    );
    expect((await aiBookFor(s, 2)).status).toBe("scheduled");
  });

  test("rascunho aprovado por humano não passa pelo teto nem conta nele", async () => {
    const s = await seed({ maxAiBookingsPerOrgPerDay: 1 });
    expect((await aiBookFor(s, 0)).status).toBe("scheduled"); // teto cheio
    const approved = await humanApprovedBook(s, 1);
    expect(approved.ok && "status" in approved && approved.status).toBe("scheduled"); // o que a pessoa aprovou não volta para pendente
    expect((await aiBookFor(s, 2)).status).toBe("pending_approval");
    // E abaixo do teto o aprovado por humano não gasta a vaga.
    const s2 = await seed({ maxAiBookingsPerOrgPerDay: 1 });
    await humanApprovedBook(s2, 0);
    expect((await aiBookFor(s2, 1)).status).toBe("scheduled");
  });

  test("cancelar não reabre vaga: a conta é do que a IA marcou sozinha hoje, qualquer status atual", async () => {
    const s = await seed({ maxAiBookingsPerOrgPerDay: 1 });
    const first = await aiBookFor(s, 0);
    expect(first.status).toBe("scheduled");
    await t.mutation(internal.schedulingMutations.internalCancelAppointment, {
      organizationId: s.organizationId, appointmentId: first.appointmentId!, actor: { type: "human", memberId: s.admin.memberId }, byClass: "staff",
    } as never);
    expect((await aiBookFor(s, 1)).status).toBe("pending_approval");
  });

  test("a virada do dia LOCAL da org zera a conta e o aviso de teto (23:30 ainda conta no dia; 00:30 já é outro)", async () => {
    const s = await seed({ maxAiBookingsPerOrgPerDay: 1 });
    expect((await aiBookFor(s, 0)).status).toBe("scheduled");
    vi.setSystemTime(Date.UTC(2026, 5, 13, 2, 30)); // sábado 13/06 02:30 UTC = sexta 12/06 23:30 em São Paulo
    expect((await aiBookFor(s, 1)).status).toBe("pending_approval");
    vi.setSystemTime(Date.UTC(2026, 5, 13, 3, 30)); // sábado 13/06 00:30 em São Paulo
    expect((await aiBookFor(s, 2)).status).toBe("scheduled");
    expect((await aiBookFor(s, 3)).status).toBe("pending_approval");
    const capNotes = (await notificationsOf(s, "appointment_pending_approval")).filter((n) => (n.data as { reason?: string }).reason === "ai_daily_cap");
    expect(capNotes).toHaveLength(4); // um aviso de teto por dia (2 dias × admin + editor)
  });

  test("teto 0 = sem teto", async () => {
    const s = await seed({ maxAiBookingsPerOrgPerDay: 0 });
    for (let i = 0; i < 5; i++) expect((await aiBookFor(s, i)).status).toBe("scheduled");
    expect((await notificationsOf(s, "appointment_pending_approval")).length).toBe(0);
  });

  test("o teto não mexe na equipe nem no modo propose", async () => {
    const s = await seed({ maxAiBookingsPerOrgPerDay: 1 });
    for (let i = 0; i < 3; i++) {
      const r = await t.mutation(internal.schedulingMutations.internalBookAppointment, {
        organizationId: s.organizationId, serviceId: s.services.roomOnly, startTime: at(8 + i), contactId: s.contacts[i],
        actor: { type: "human", memberId: s.admin.memberId }, origin: "staff",
      } as never);
      expect((r as { status: string }).status).toBe("scheduled");
    }
    // A equipe marcou 3 e a IA ainda tem a vaga do dia.
    expect((await aiBookFor(s, 4)).status).toBe("scheduled");

    // Modo propose: tudo pendente, sem leitura de teto, sem aviso de teto e sem carimbo.
    const p = await seed({ book: "propose", maxAiBookingsPerOrgPerDay: 1 });
    for (let i = 0; i < 3; i++) expect((await aiBookFor(p, i)).status).toBe("pending_approval");
    const capNotes = (await notificationsOf(p, "appointment_pending_approval")).filter((n) => (n.data as { reason?: string }).reason === "ai_daily_cap");
    expect(capNotes).toHaveLength(0);
    const audits = await t.run(async (ctx) => (await ctx.db.query("auditLogs").collect()).filter((l) => l.organizationId === p.organizationId && l.action === "create"));
    expect(audits.every((l) => l.metadata?.pendingReason === undefined)).toBe(true);
  });
});

describe("configuração: getConfig/updateSettings aceitam e devolvem o teto", () => {
  const asUser = (userId: Id<"users">) => t.withIdentity({ subject: `${userId}|s1` });

  test("grava, valida a faixa e devolve no formato do validator", async () => {
    const s = await seed(null);
    const admin = asUser(s.admin.userId);
    const before = await admin.query(api.schedulingConfig.getConfig, { organizationId: s.organizationId, closuresFrom: "2026-06-12" });
    assertMatchesReturns(before, config.getConfig);
    expect(before!.settings.ai!.maxAiBookingsPerOrgPerDay).toBe(20);

    const saved = await admin.mutation(api.schedulingConfig.updateSettings, { organizationId: s.organizationId, patch: { ai: { maxAiBookingsPerOrgPerDay: 0 } } });
    assertMatchesReturns(saved, config.updateSettings);
    const after = await admin.query(api.schedulingConfig.getConfig, { organizationId: s.organizationId, closuresFrom: "2026-06-12" });
    assertMatchesReturns(after, config.getConfig);
    expect(after!.settings.ai!.maxAiBookingsPerOrgPerDay).toBe(0);

    await admin.mutation(api.schedulingConfig.updateSettings, { organizationId: s.organizationId, patch: { ai: { maxAiBookingsPerOrgPerDay: 35 } } });
    const doc = await t.run((ctx) => ctx.db.query("schedSettings").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).first());
    expect(doc?.ai?.maxAiBookingsPerOrgPerDay).toBe(35);

    for (const bad of [-1, 201, 2.5]) {
      await expect(
        admin.mutation(api.schedulingConfig.updateSettings, { organizationId: s.organizationId, patch: { ai: { maxAiBookingsPerOrgPerDay: bad } } })
      ).rejects.toThrow(/teto de marcações da IA/);
    }
  });
});
