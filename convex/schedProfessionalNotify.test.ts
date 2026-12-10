/// <reference types="vite/client" />
/**
 * Agenda v2: aviso ao PROFISSIONAL dono do horário quando OUTRA pessoa marca, remarca ou cancela (`appointment_changed_by_other`,
 * `lib/schedProfessionalNotify.ts`). Os atos passam pelas mutations internas da porta (a mesma de tela, Copiloto, API e IA).
 * O aviso nasce na MESMA transação do ato: um ato que falha (ou é repetido com a mesma chave) nunca deixa aviso solto.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { DEFAULT_PERMISSIONS } from "./lib/permissions";
import { cancelAppointmentsOfDeletedContactCore, undoHumanConfirmBookingCore } from "./lib/schedBookingOps";
import { notifyProfessionalsOfAct } from "./lib/schedProfessionalNotify";
import { PREF_DEFAULTS } from "./lib/notificationPrefs";
import { notificationCopy } from "./lib/notificationCopy";
import { ACTIONABLE_FLAGS, NON_PERSONAL_FLAGS, PREFERENCE_FLAG, shouldDeliver } from "./lib/notificationPolicy";
import { pushTemplateOf } from "./lib/webPush";
import { notificationTargetPath } from "./lib/notificationTargets";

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

async function seed(ai: NonNullable<Doc<"schedSettings">["ai"]> | null = null) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const mkOrg = (name: string) =>
      ctx.db.insert("organizations", {
        name, slug: `org-${Math.random().toString(36).slice(2)}`,
        settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { scheduling: true } }, createdAt: now, updatedAt: now,
      });
    const organizationId = await mkOrg("Clínica");
    const otherOrgId = await mkOrg("Outra");
    const member = async (orgId: Id<"organizations">, name: string, agenda: "none" | "view_own" | "edit" | "manage", extra: Partial<Doc<"teamMembers">> = {}) => {
      const userId = await ctx.db.insert("users", {});
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId: orgId, userId, name, role: "agent", type: "human", status: "active",
        permissions: { ...DEFAULT_PERMISSIONS.agent, agenda }, createdAt: now, updatedAt: now, ...extra,
      });
      return { userId, memberId };
    };
    const marina = await member(organizationId, "Marina", "edit");
    const pro1 = await member(organizationId, "Dra. Ana", "edit");
    const pro2 = await member(organizationId, "Dr. Beto", "edit");
    const removedPro = await member(organizationId, "Dr. Removido", "view_own", { removedAt: now } as never);
    const noAgendaPro = await member(organizationId, "Sem Agenda", "none");
    const otherOrgPro = await member(otherOrgId, "Pro de Fora", "view_own");
    const aiMemberId = await ctx.db.insert("teamMembers", { organizationId, name: "IA", role: "ai", type: "ai", status: "active", createdAt: now, updatedAt: now });
    const contact = await ctx.db.insert("contacts", { organizationId, firstName: "Cliente", lastName: "Teste", tags: [], createdAt: now, updatedAt: now });
    const boardId = await ctx.db.insert("boards", { organizationId, name: "Funil", color: "#3b82f6", isDefault: true, order: 0, createdAt: now, updatedAt: now });
    const stageId = await ctx.db.insert("stages", { organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now });
    const leadId = await ctx.db.insert("leads", {
      organizationId, title: "Lead", contactId: contact, boardId, stageId, value: 0, currency: "BRL", priority: "low", temperature: "cold", tags: [], customFields: {},
      conversationStatus: "active", lastActivityAt: now, createdAt: now, updatedAt: now,
    });
    const conversationId = await ctx.db.insert("conversations", { organizationId, leadId, channel: "whatsapp", status: "active", messageCount: 0, createdAt: now, updatedAt: now });
    const res = (name: string, teamMemberId: Id<"teamMembers"> | undefined, orgId = organizationId, sortOrder = 0) =>
      ctx.db.insert("schedResources", { organizationId: orgId, kind: "person", name, capacity: 1, weekly: WEEKDAYS, tags: [], sortOrder, active: true, ...(teamMemberId ? { teamMemberId } : {}), createdAt: now, updatedAt: now });
    const r1 = await res("Dra. Ana", pro1.memberId, organizationId, 0);
    const r2 = await res("Dr. Beto", pro2.memberId, organizationId, 1);
    const rRemoved = await res("Dr. Removido", removedPro.memberId, organizationId, 2);
    const rNoAgenda = await res("Sem Agenda", noAgendaPro.memberId, organizationId, 3);
    const rFree = await res("Sem login", undefined, organizationId, 4);
    const rOther = await res("Pro de Fora", otherOrgPro.memberId, otherOrgId, 0);
    const service = (orgId: Id<"organizations">, name: string, resourceIds: Id<"schedResources">[]) =>
      ctx.db.insert("schedServices", {
        organizationId: orgId, name, durationMin: 60, bufferBeforeMin: 0, bufferAfterMin: 0,
        requirements: [{ role: "Profissional", kind: "person", resourceIds }], sortOrder: 0, active: true, createdAt: now, updatedAt: now,
      });
    const corte = await service(organizationId, "Corte", [r1, r2, rRemoved, rNoAgenda, rFree]);
    const foreign = await service(otherOrgId, "Corte de fora", [rOther]);
    if (ai) await ctx.db.insert("schedSettings", { organizationId, ai: { book: "auto", autoAck: { by: marina.memberId, at: now }, firstVisitNeedsApproval: false, ...ai }, updatedAt: now });
    return { organizationId, otherOrgId, marina, pro1, pro2, removedPro, noAgendaPro, otherOrgPro, aiMemberId, contact, conversationId, r1, r2, rRemoved, rNoAgenda, rFree, rOther, corte, foreign };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;

const human = (m: { memberId: Id<"teamMembers"> }) => ({ type: "human" as const, memberId: m.memberId });
const book = (s: Seed, actor: unknown, extra: Record<string, unknown> = {}) =>
  t.mutation(internal.schedulingMutations.internalBookAppointment, {
    organizationId: s.organizationId, serviceId: s.corte, startTime: at(10), contactId: s.contact, resourceIds: [s.r1], origin: "staff", actor, ...extra,
  } as never) as Promise<{ ok: boolean; status?: string; appointmentId?: Id<"schedAppointments"> }>;
const resched = (s: Seed, id: Id<"schedAppointments">, actor: unknown, extra: Record<string, unknown> = {}) =>
  t.mutation(internal.schedulingMutations.internalRescheduleAppointment, { organizationId: s.organizationId, appointmentId: id, actor, startTime: at(14), allowResourceFallback: false, ...extra } as never);
const cancel = (s: Seed, id: Id<"schedAppointments">, actor: unknown, byClass: "staff" | "client" | "ai" | "system" = "staff") =>
  t.mutation(internal.schedulingMutations.internalCancelAppointment, { organizationId: s.organizationId, appointmentId: id, actor, byClass } as never);

const changed = (orgId?: Id<"organizations">) =>
  t.run(async (ctx) => (await ctx.db.query("notifications").collect()).filter((n) => n.type === "appointment_changed_by_other" && (!orgId || n.organizationId === orgId)));
const forMember = async (m: { memberId: Id<"teamMembers"> }) => (await changed()).filter((n) => n.memberId === m.memberId);

describe("marcar", () => {
  test("outra pessoa marca o horário do profissional: um aviso a ele, com serviço, data e hora no fuso da org e quem fez, sem dado do cliente", async () => {
    const s = await seed();
    const r = await book(s, human(s.marina));
    expect(r.status).toBe("scheduled");
    const notes = await changed();
    expect(notes).toHaveLength(1);
    expect(notes[0].memberId).toBe(s.pro1.memberId);
    expect(notes[0].title).toBe("Marina marcou: Corte, seg, 15/06/2026 às 10:00");
    expect(notes[0].body).toBe("Já está na sua agenda.");
    expect(JSON.stringify(notes[0])).not.toMatch(/Cliente|Teste|@|\+55/);
    expect(notes[0].data).toMatchObject({ appointmentId: r.appointmentId, change: "booked" });
    expect(notificationTargetPath("appointment_changed_by_other", { data: notes[0].data as Record<string, unknown> })).toBe(`/app/calendario?appt=${r.appointmentId}`);
  });

  test("ator = o próprio profissional não avisa", async () => {
    const s = await seed();
    await book(s, human(s.pro1));
    expect(await changed()).toHaveLength(0);
  });

  test("IA marcando sozinha: só o aviso próprio (`appointment_ai_booked`), nenhum `appointment_changed_by_other` duplicado", async () => {
    const s = await seed({});
    const r = await book(s, { type: "ai", memberId: s.aiMemberId, conversationId: s.conversationId }, { origin: "ai", initialStatus: "scheduled", conversationId: s.conversationId });
    expect(r.status).toBe("scheduled");
    const all = await t.run(async (ctx) => await ctx.db.query("notifications").collect());
    expect(all.filter((n) => n.type === "appointment_ai_booked" && n.memberId === s.pro1.memberId)).toHaveLength(1);
    expect(all.filter((n) => n.type === "appointment_changed_by_other")).toHaveLength(0);
  });

  test("pedido pending_approval criado não avisa por este tipo; aprovar por outra pessoa conta como marcado", async () => {
    const s = await seed();
    const r = await book(s, { type: "ai", memberId: s.aiMemberId, conversationId: s.conversationId }, { origin: "ai", conversationId: s.conversationId });
    expect(r.status).toBe("pending_approval");
    expect(await changed()).toHaveLength(0);
    await t.mutation(internal.schedulingMutations.internalSetAppointmentStatus, { organizationId: s.organizationId, appointmentId: r.appointmentId!, actor: human(s.marina), to: "scheduled" } as never);
    const notes = await changed();
    expect(notes).toHaveLength(1);
    expect(notes[0].memberId).toBe(s.pro1.memberId);
    expect(notes[0].title).toMatch(/^Marina marcou: Corte/);
  });

  test("ator de sistema (confirmação pelo WhatsApp, link, job) não avisa por este tipo", async () => {
    const s = await seed();
    await book(s, { type: "system", via: "human_message" }, { origin: "human_message", initialStatus: "scheduled" });
    expect(await changed()).toHaveLength(0);
  });

  test("grupo: UM aviso por ato (\"grupo de N pessoas\"), mesmo com dois profissionais no grupo cada um recebe só um", async () => {
    const s = await seed();
    const r = await t.mutation(internal.schedulingMutations.internalBookParty, {
      organizationId: s.organizationId, serviceId: s.corte, startTime: at(10), contactId: s.contact, resourceIds: [s.r1], origin: "staff", actor: human(s.marina),
      companions: [{ guestName: "Acompanhante 1", resourceIds: [s.r2] }, { guestName: "Acompanhante 2", resourceIds: [s.rFree] }],
    } as never);
    expect(r.appointmentIds).toHaveLength(3);
    const a = await forMember(s.pro1);
    const b = await forMember(s.pro2);
    expect(a).toHaveLength(1);
    expect(b).toHaveLength(1);
    expect(a[0].body).toBe("Grupo de 3 pessoas. Já está na sua agenda.");
  });

  test("profissional removido, sem acesso à agenda ou de outra org não recebe; recurso sem login ninguém", async () => {
    const s = await seed();
    await book(s, human(s.marina), { resourceIds: [s.rRemoved] });
    await book(s, human(s.marina), { resourceIds: [s.rNoAgenda], startTime: at(11) });
    await book(s, human(s.marina), { resourceIds: [s.rFree], startTime: at(12) });
    expect(await changed()).toHaveLength(0);
    // Recurso da Clínica ligado a um membro de OUTRA org (dado corrompido): nunca recebe.
    const rCross = await t.run((ctx) =>
      ctx.db.insert("schedResources", { organizationId: s.organizationId, kind: "person", name: "Cruzado", capacity: 1, weekly: WEEKDAYS, tags: [], sortOrder: 9, active: true, teamMemberId: s.otherOrgPro.memberId, createdAt: NOW, updatedAt: NOW })
    );
    await t.run(async (ctx) => {
      const svc = (await ctx.db.get(s.corte))!;
      await ctx.db.patch(s.corte, { requirements: [{ ...svc.requirements[0], resourceIds: [...(svc.requirements[0].resourceIds ?? []), rCross] }] });
    });
    await book(s, human(s.marina), { resourceIds: [rCross], startTime: at(13) });
    expect(await changed(s.organizationId)).toHaveLength(0);
  });

  test("horário passado não avisa (ato sobre agendamento que já começou)", async () => {
    const s = await seed();
    const r = await book(s, human(s.marina));
    const appt = (await t.run((ctx) => ctx.db.get(r.appointmentId!)))!;
    await t.run(async (ctx) => {
      for (const n of await ctx.db.query("notifications").collect()) await ctx.db.delete(n._id);
      const member = (await ctx.db.get(s.marina.memberId))!;
      const actor = { type: "human" as const, member };
      // Mesmo ato, agora com o horário já começado: nada. Antes de começar, avisa.
      expect(await notifyProfessionalsOfAct(ctx, { act: { kind: "cancelled", before: [appt] }, actor, tz: "America/Sao_Paulo", now: appt.startTime + 1 })).toBe(0);
      expect(await notifyProfessionalsOfAct(ctx, { act: { kind: "cancelled", before: [appt] }, actor, tz: "America/Sao_Paulo", now: appt.startTime - 1 })).toBe(1);
    });
  });

  test("preferência própria: com push e Telegram desligados o aviso só fica no sino (acionável, como `appointment_ai_booked`)", async () => {
    const s = await seed();
    await t.run((ctx) =>
      ctx.db.insert("notificationPreferences", {
        organizationId: s.organizationId, teamMemberId: s.pro1.memberId, ...PREF_DEFAULTS,
        channels: { push: { agendaChanged: false }, telegram: { agendaChanged: false } }, createdAt: NOW, updatedAt: NOW,
      } as never)
    );
    await book(s, human(s.marina));
    expect(await changed()).toHaveLength(1);
    const prefs = { channels: { push: { agendaChanged: false }, telegram: { agendaChanged: false } } } as never;
    expect(shouldDeliver({ type: "appointment_changed_by_other", channel: "push", prefs, now: NOW })).toBe("off");
    expect(shouldDeliver({ type: "appointment_changed_by_other", channel: "telegram", prefs, now: NOW })).toBe("off");
    const scheduled = await t.run(async (ctx) => await ctx.db.system.query("_scheduled_functions").collect());
    expect(scheduled.filter((f) => /telegram|push|email/i.test(f.name))).toHaveLength(0);
  });
});

describe("ato por integração (REST/MCP)", () => {
  test("remarcar e cancelar por chave de API: o aviso fica no sino, sem push nem Telegram; pelo app segue com os canais", async () => {
    const s = await seed();
    // Telegram vinculado do profissional: o ato pelo app agenda a entrega; o de integração não.
    await t.run(async (ctx) => {
      const org = await ctx.db.get(s.organizationId);
      await ctx.db.patch(s.organizationId, { settings: { ...org!.settings, modules: { scheduling: true, telegram: true } } });
      await ctx.db.insert("telegramLinks", {
        organizationId: s.organizationId, teamMemberId: s.pro1.memberId, userId: s.pro1.userId, chatId: 1, telegramUserId: 1, status: "active",
        prefs: { relayAssignedConversations: true, mediaInbound: true },
        assistant: { mode: "suggest", suggestOnEvents: false, autoSendDelaySeconds: 15, autoAllowed: { instructAi: true, createTask: true, moveStage: true, acceptHandoff: true, replyCustomer: false } },
        reports: { enabled: false, morningHour: 8, eveningHour: 18 }, linkedAt: NOW, lastSeenAt: NOW,
      } as never);
    });
    const r = await book(s, human(s.marina));
    const scheduledChannels = async () =>
      (await t.run(async (ctx) => await ctx.db.system.query("_scheduled_functions").collect())).filter((f) => /telegram|push/i.test(f.name)).length;
    const baseline = await scheduledChannels();
    expect(baseline).toBeGreaterThan(0); // ato pelo app: push/Telegram agendados
    for (const via of ["rest", "mcp"] as const) {
      const before = await scheduledChannels();
      const id = via === "rest" ? r.appointmentId! : (await t.run(async (ctx) => (await ctx.db.query("schedAppointments").collect()).find((a) => a.status === "scheduled")))!._id;
      if (via === "rest") await resched(s, id, { ...human(s.marina), via });
      else await cancel(s, id, { ...human(s.marina), via });
      expect(await scheduledChannels()).toBe(before);
    }
    const notes = await forMember(s.pro1);
    expect(notes.map((n) => n.data?.change)).toEqual(["booked", "rescheduled", "cancelled"]); // os três no sino
  });
});

describe("remarcar e cancelar", () => {
  test("remarcar: texto \"de ... para ...\" ao profissional; o próprio profissional remarcando não avisa", async () => {
    const s = await seed();
    const r = await book(s, human(s.pro1));
    await resched(s, r.appointmentId!, human(s.marina));
    const notes = await changed();
    expect(notes).toHaveLength(1);
    expect(notes[0].memberId).toBe(s.pro1.memberId);
    expect(notes[0].title).toBe("Marina remarcou: Corte, de seg, 15/06/2026 às 10:00 para seg, 15/06/2026 às 14:00");
    expect(notes[0].data).toMatchObject({ change: "rescheduled" });
    // O próprio profissional remarca de novo: nada novo.
    const next = (await t.run(async (ctx) => (await ctx.db.query("schedAppointments").collect()).find((a) => a.status === "scheduled")))!;
    await resched(s, next._id, human(s.pro1), { startTime: at(16) });
    expect(await changed()).toHaveLength(1);
  });

  test("troca de profissional na remarcação: o antigo recebe \"tirou da sua agenda\", o novo \"passou para a sua agenda\"", async () => {
    const s = await seed();
    const r = await book(s, human(s.marina));
    await t.run(async (ctx) => {
      for (const n of await ctx.db.query("notifications").collect()) await ctx.db.delete(n._id);
    });
    await resched(s, r.appointmentId!, human(s.marina), { resourceIds: [s.r2] });
    const a = await forMember(s.pro1);
    const b = await forMember(s.pro2);
    expect(a).toHaveLength(1);
    expect(b).toHaveLength(1);
    expect(a[0].title).toMatch(/^Marina tirou da sua agenda: Corte, seg, 15\/06\/2026 às 10:00$/);
    expect(b[0].title).toMatch(/^Marina passou para a sua agenda: Corte, seg, 15\/06\/2026 às 14:00$/);
  });

  test("cancelar: avisa o profissional; a IA cancelando aparece como \"A IA\"; recusar pedido pendente não avisa", async () => {
    const s = await seed();
    const r = await book(s, human(s.marina));
    await cancel(s, r.appointmentId!, human(s.marina));
    const notes = await changed();
    expect(notes.filter((n) => n.title === "Marina cancelou: Corte, seg, 15/06/2026 às 10:00")).toHaveLength(1);
    const r2 = await book(s, human(s.marina), { startTime: at(11), conversationId: s.conversationId });
    await cancel(s, r2.appointmentId!, { type: "ai", memberId: s.aiMemberId, conversationId: s.conversationId }, "ai");
    expect((await changed()).some((n) => n.title === "A IA cancelou: Corte, seg, 15/06/2026 às 11:00")).toBe(true);
    const before = (await changed()).length;
    const pending = await book(s, { type: "ai", memberId: s.aiMemberId, conversationId: s.conversationId }, { origin: "ai", conversationId: s.conversationId, startTime: at(12) });
    await cancel(s, pending.appointmentId!, human(s.marina));
    expect(await changed()).toHaveLength(before);
  });

  test("cascatas não avisam: contato excluído (systemReason) e resolver conflito", async () => {
    const s = await seed();
    const r = await book(s, human(s.marina));
    await t.run(async (ctx) => {
      for (const n of await ctx.db.query("notifications").collect()) await ctx.db.delete(n._id);
    });
    await t.run((ctx) => cancelAppointmentsOfDeletedContactCore(ctx, { appointmentId: r.appointmentId!, now: Date.now() }));
    expect(await changed()).toHaveLength(0);

    const r2 = await book(s, human(s.marina), { startTime: at(13) });
    await t.run(async (ctx) => {
      for (const n of await ctx.db.query("notifications").collect()) await ctx.db.delete(n._id);
      await ctx.db.insert("schedConflicts", { organizationId: s.organizationId, appointmentId: r2.appointmentId!, kind: "human_confirm", status: "open", localDate: "2026-06-15", createdAt: NOW });
    });
    const conflict = (await t.run(async (ctx) => await ctx.db.query("schedConflicts").first()))!;
    await t.withIdentity({ subject: `${s.marina.userId}|s1` }).mutation(api.schedulingExceptions.resolveConflict, {
      organizationId: s.organizationId, conflictId: conflict._id, action: { type: "cancel" },
    } as never);
    expect(await changed()).toHaveLength(0);
  });

  test("mutation que falha depois do aviso não deixa aviso (mesma transação): remarcar para horário ocupado", async () => {
    const s = await seed();
    const r = await book(s, human(s.pro1)); // 10h
    await book(s, human(s.pro1), { startTime: at(14) }); // 14h ocupado
    const res = (await resched(s, r.appointmentId!, human(s.marina))) as { ok: boolean };
    expect(res.ok).toBe(false);
    expect(await changed()).toHaveLength(0);
    // Nada mudou no agendamento e nenhum aviso ficou.
    expect((await t.run((ctx) => ctx.db.get(r.appointmentId!)))?.status).toBe("scheduled");
  });
});

describe("desfazer", () => {
  test("desfazer a marcação de outra pessoa avisa a reversão ao profissional; se ele mesmo fez o ato original, nada", async () => {
    const s = await seed();
    const r = await book(s, human(s.marina));
    const as = (m: { userId: Id<"users"> }) => t.withIdentity({ subject: `${m.userId}|s1` });
    await as(s.marina).mutation(api.schedulingMutations.undoBooking, { organizationId: s.organizationId, appointmentIds: [r.appointmentId!] });
    const notes = await forMember(s.pro1);
    expect(notes.map((n) => (n.data as { change: string }).change).sort()).toEqual(["booked", "undone"]);
    expect(notes.find((n) => (n.data as { change: string }).change === "undone")!.title).toBe("Marina desfez a marcação: Corte, seg, 15/06/2026 às 10:00");
    // O profissional fez a marcação e OUTRA pessoa a desfaz: ele fica sabendo. Se ele mesmo desfaz, nada (ele sabe).
    const mine = await book(s, human(s.pro1), { startTime: at(15) });
    const count = (await changed()).length;
    await as(s.marina).mutation(api.schedulingMutations.undoBooking, { organizationId: s.organizationId, appointmentIds: [mine.appointmentId!] });
    expect(await changed()).toHaveLength(count + 1);
    const own = await book(s, human(s.pro1), { startTime: at(16) });
    await as(s.pro1).mutation(api.schedulingMutations.undoBooking, { organizationId: s.organizationId, appointmentIds: [own.appointmentId!] });
    expect(await changed()).toHaveLength(count + 1);
  });

  test("desfazer o CANCELAMENTO devolve o horário: aviso de que voltou; desfazer a APROVAÇÃO: aviso de que saiu", async () => {
    const s = await seed();
    const r = await book(s, human(s.marina));
    await cancel(s, r.appointmentId!, human(s.marina));
    await t.mutation(internal.schedulingMutations.internalUndoAppointmentStatus, { organizationId: s.organizationId, appointmentId: r.appointmentId!, actor: human(s.marina) } as never);
    const notes = await forMember(s.pro1);
    expect(notes.map((n) => (n.data as { change: string }).change)).toEqual(["booked", "cancelled", "reinstated"]);
    expect(notes.at(-1)!.title).toBe("Marina desfez o cancelamento: Corte, seg, 15/06/2026 às 10:00");
  });

  test("desfazer a APROVAÇÃO feita pelo sistema (confirmação pelo WhatsApp): o profissional é avisado de que saiu", async () => {
    const s = await seed();
    const p = await book(s, { type: "ai", memberId: s.aiMemberId, conversationId: s.conversationId }, { origin: "ai", conversationId: s.conversationId });
    await t.mutation(internal.schedulingMutations.internalSetAppointmentStatus, { organizationId: s.organizationId, appointmentId: p.appointmentId!, actor: { type: "system", via: "human_message" }, to: "scheduled" } as never);
    expect(await changed()).toHaveLength(0); // aprovação do sistema: sem aviso por este tipo
    await t.run(async (ctx) => {
      const member = (await ctx.db.get(s.marina.memberId))!;
      await undoHumanConfirmBookingCore(ctx, { organizationId: s.organizationId, appointmentId: p.appointmentId!, actor: { type: "human", member }, now: Date.now() });
    });
    const notes = await changed();
    expect(notes).toHaveLength(1);
    expect(notes[0].title).toBe("Marina desfez a aprovação: Corte, seg, 15/06/2026 às 10:00");
    expect(notes[0].data).toMatchObject({ change: "unapproved" });
  });

  test("desfazer a remarcação: \"voltou para\" o horário anterior", async () => {
    const s = await seed();
    const r = await book(s, human(s.pro1));
    const rr = (await resched(s, r.appointmentId!, human(s.marina))) as { appointmentId: Id<"schedAppointments"> };
    await t.withIdentity({ subject: `${s.marina.userId}|s1` }).mutation(api.schedulingMutations.undoBooking, { organizationId: s.organizationId, appointmentIds: [rr.appointmentId] });
    const notes = await forMember(s.pro1);
    expect(notes.at(-1)!.title).toBe("Marina desfez a remarcação: Corte, voltou para seg, 15/06/2026 às 10:00");
  });
});

describe("trocar o profissional sem mudar a hora", () => {
  test("o antigo recebe \"tirou\", o novo \"passou para\"; trocar só a sala não avisa; quem fica não é avisado; em lote (conflito) não avisa", async () => {
    const s = await seed();
    const r = await book(s, human(s.marina));
    const clear = () =>
      t.run(async (ctx) => {
        for (const n of await ctx.db.query("notifications").collect()) await ctx.db.delete(n._id);
      });
    await clear();
    await t.mutation(internal.schedulingMutations.internalReassignResources, { organizationId: s.organizationId, appointmentId: r.appointmentId!, actor: human(s.marina), resourceIds: [s.r2] } as never);
    const a = await forMember(s.pro1);
    const b = await forMember(s.pro2);
    expect(a.map((n) => n.title)).toEqual(["Marina tirou da sua agenda: Corte, seg, 15/06/2026 às 10:00"]);
    expect(b.map((n) => n.title)).toEqual(["Marina passou para a sua agenda: Corte, seg, 15/06/2026 às 10:00"]);
    // Trocar para o MESMO profissional (nada muda no conjunto): ninguém é avisado (nunca "remarcou de X para X").
    await clear();
    await t.mutation(internal.schedulingMutations.internalReassignResources, { organizationId: s.organizationId, appointmentId: r.appointmentId!, actor: human(s.marina), resourceIds: [s.r2] } as never);
    expect(await changed()).toHaveLength(0);
    // O ator é o profissional que entra: não se avisa; o que saiu recebe.
    await t.mutation(internal.schedulingMutations.internalReassignResources, { organizationId: s.organizationId, appointmentId: r.appointmentId!, actor: human(s.pro1), resourceIds: [s.r1] } as never);
    expect((await changed()).map((n) => n.memberId)).toEqual([s.pro2.memberId]);
  });

  test("resolver conflito trocando o recurso não avisa (lote)", async () => {
    const s = await seed();
    const r = await book(s, human(s.marina));
    await t.run(async (ctx) => {
      for (const n of await ctx.db.query("notifications").collect()) await ctx.db.delete(n._id);
      await ctx.db.insert("schedConflicts", { organizationId: s.organizationId, appointmentId: r.appointmentId!, kind: "human_confirm", status: "open", localDate: "2026-06-15", createdAt: NOW });
    });
    const conflict = (await t.run(async (ctx) => await ctx.db.query("schedConflicts").first()))!;
    await t.withIdentity({ subject: `${s.marina.userId}|s1` }).mutation(api.schedulingExceptions.resolveConflict, {
      organizationId: s.organizationId, conflictId: conflict._id, action: { type: "resource", resourceIds: [s.r2] },
    } as never);
    expect(await changed()).toHaveLength(0);
  });
});

describe("destino do aviso e preferência própria", () => {
  test("destino: marcado abre o agendamento; saiu da agenda dele abre a Agenda no dia, sem appt", () => {
    const base = { appointmentId: "abc", localDate: "2026-06-15" };
    expect(notificationTargetPath("appointment_changed_by_other", { data: { ...base, change: "booked" } })).toBe("/app/calendario?appt=abc");
    for (const change of ["cancelled", "moved_out", "undone"]) {
      expect(notificationTargetPath("appointment_changed_by_other", { data: { ...base, change } })).toBe("/app/calendario?data=2026-06-15");
    }
  });

  test("usa a preferência própria agendaChanged (fora de \"não pessoal\", com push) e não a de atividade", () => {
    expect(PREFERENCE_FLAG.appointment_changed_by_other).toBe("agendaChanged");
    expect(NON_PERSONAL_FLAGS.has("agendaChanged")).toBe(false);
    expect(pushTemplateOf("appointment_changed_by_other")).not.toBeNull();
    expect(ACTIONABLE_FLAGS).not.toContain("agendaActivity");
  });
});

describe("texto e paridade", () => {
  test("copy sem telefone/e-mail no nome de quem fez e do serviço", () => {
    const c = notificationCopy({ type: "appointment_changed_by_other", kind: "cancelled", actorName: "joao@x.com", serviceName: "Corte", whenLabel: "seg, 15/06 às 10:00" });
    expect(c.title).not.toMatch(/@/);
  });
});
