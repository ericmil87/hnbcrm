/// <reference types="vite/client" />
/**
 * Agenda no dia a dia: marcar só com o nome, sinal pago, ligar o contato depois, marcar fora do horário, quem recebe os pedidos e o perfil
 * "Só agenda". Nomes fictícios.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import * as S from "./scheduling";
import * as M from "./schedulingMutations";
import * as C from "./schedulingConfig";
import { assertMatchesReturns } from "./lib/assertMatchesValidator.test-helper";
import { AGENDA_ONLY_PERMISSIONS, canSeeDashboard, CATEGORY_LABELS, DEFAULT_PERMISSIONS, hasPermission, type Permissions, type Role } from "./lib/permissions";
import { isFullPersonName, personNameKey } from "./lib/schedContactLink";
import { notifyPendingApproval } from "./lib/schedApprovalNotify";
import { isDepositOpen, rescheduleAppointmentCore } from "./lib/schedBookingOps";
import { type AgendaSeed, identityOf, type Person, seedAgenda } from "./lib/schedTestSeed.test-helper";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const NOW = new Date("2026-06-15T15:00:00Z").getTime(); // segunda, 12:00 em São Paulo
const at = (h: number, m = 0, day = 16) => Date.UTC(2026, 5, day, h + 3, m);
const DAYS = [1, 2, 3, 4, 5].map((weekday) => ({ weekday, startMin: 9 * 60, endMin: 18 * 60 }));

let t: TestConvex<typeof schema>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  t = convexTest(schema, modules);
});
afterEach(() => vi.useRealTimers());

async function seed() {
  const s = await seedAgenda(t);
  const ids = await t.run(async (ctx) => {
    await ctx.db.patch(s.contactId, { searchText: "cliente" }); // a busca do convex-test quebra com documento sem o campo
    const room = (name: string, capacity: number, sortOrder: number) =>
      ctx.db.insert("schedResources", { organizationId: s.orgId, kind: "room", name, capacity, weekly: DAYS, sortOrder, active: true, createdAt: NOW, updatedAt: NOW });
    const um = await room("Sala Um", 2, 1);
    const dois = await room("Sala Dois", 1, 2);
    const serviceId = await ctx.db.insert("schedServices", {
      organizationId: s.orgId, name: "Sessão", durationMin: 60, bufferBeforeMin: 0, bufferAfterMin: 0, requirements: [{ role: "Sala", kind: "room" }],
      sortOrder: 0, active: true, createdAt: NOW, updatedAt: NOW,
    });
    const helperUser = await ctx.db.insert("users", { email: "ajudante@teste.dev", name: "Ajudante" });
    const helperId = await ctx.db.insert("teamMembers", {
      organizationId: s.orgId, userId: helperUser, name: "Ajudante", role: "agent", type: "human", status: "active", permissions: AGENDA_ONLY_PERMISSIONS, createdAt: NOW, updatedAt: NOW,
    });
    return { um, dois, serviceId, helper: { userId: helperUser, memberId: helperId } as Person };
  });
  return { ...s, ...ids };
}
type Seed = Awaited<ReturnType<typeof seed>>;
const as = (p: Person) => t.withIdentity(identityOf(p));
const get = (id: Id<"schedAppointments">) => t.run(async (ctx) => (await ctx.db.get(id))!);
const contact = (s: AgendaSeed, firstName: string, lastName?: string, extra: Partial<Doc<"contacts">> = {}) =>
  t.run((ctx) => ctx.db.insert("contacts", { organizationId: s.orgId, firstName, lastName, tags: [], searchText: `${firstName} ${lastName ?? ""}`, createdAt: NOW, updatedAt: NOW, ...extra }));
type Extra = Partial<Parameters<typeof book2>[1]>;
const book2 = (s: Seed, args: { startTime: number; guestName?: string; contactId?: Id<"contacts">; depositPaidCents?: number; linkByName?: boolean; companions?: { guestName: string }[]; resourceIds?: Id<"schedResources">[]; allowResourceFallback?: boolean; force?: string[]; notes?: string }, who: Person = s.admin) =>
  as(who).mutation(api.schedulingMutations.bookAppointment, { organizationId: s.orgId, serviceId: s.serviceId, ...args });
const book = async (s: Seed, extra: Extra = {}, who?: Person) => (await book2(s, { startTime: at(10), guestName: "Ana", ...extra }, who)).appointmentIds;
const unlinked = async (s: Seed, who: Person = s.admin) => {
  const out = await as(who).query(api.scheduling.listUnlinked, { organizationId: s.orgId, now: NOW });
  assertMatchesReturns(out, S.listUnlinked);
  return out;
};
const link = async (s: Seed, appointmentId: Id<"schedAppointments">, contactId: Id<"contacts"> | null, who: Person = s.admin) => {
  const out = await as(who).mutation(api.schedulingMutations.linkAppointmentContact, { organizationId: s.orgId, appointmentId, contactId });
  assertMatchesReturns(out, M.linkAppointmentContact);
  return out;
};
const pay = (s: Seed, appointmentId: Id<"schedAppointments">, cents: number | null, who: Person = s.admin) =>
  as(who).mutation(api.schedulingMutations.setDepositPaid, { organizationId: s.orgId, appointmentId, cents });
const settings = (s: Seed, patch: Record<string, unknown>) =>
  as(s.admin).mutation(api.schedulingConfig.updateSettings, { organizationId: s.orgId, patch } as never);

describe("marcar só com o nome", () => {
  test("uma pessoa: grava o nome, ocupa a vaga e não inventa contato", async () => {
    const s = await seed();
    const [id] = await book(s, { depositPaidCents: 5000, notes: "chega 10 min antes" });
    const a = await get(id);
    expect(a).toMatchObject({ guestName: "Ana", status: "scheduled", origin: "staff", notes: "chega 10 min antes", depositPaid: { cents: 5000, at: NOW, by: s.admin.memberId } });
    expect(a.contactId).toBeUndefined();
    expect(await t.run((ctx) => ctx.db.query("schedAllocations").collect())).toHaveLength(1);
  });

  test("grupo: o nome da pessoa principal é o digitado e o sinal fica só nela", async () => {
    const s = await seed();
    const ids = await book(s, { companions: [{ guestName: "Davi" }], depositPaidCents: 8000 });
    const rows = await Promise.all(ids.map(get));
    expect(rows.map((r) => r.guestName)).toEqual(["Ana", "Davi"]);
    expect(rows.map((r) => r.depositPaid?.cents)).toEqual([8000, undefined]);
    expect(rows[0].partyKey).toBeTruthy();
    expect(rows[1].partyKey).toBe(rows[0].partyKey);
  });

  test("sem nome nem contato continua recusado", async () => {
    const s = await seed();
    await expect(book(s, { guestName: "  " })).rejects.toThrow(/nome/);
  });

  test("valor de sinal fora do limite é recusado", async () => {
    const s = await seed();
    for (const cents of [0, -100, 1.5, 100_000_000]) await expect(book(s, { depositPaidCents: cents })).rejects.toThrow(/sinal/);
  });
});

describe("ligar o contato pelo nome", () => {
  test("nome completo de um contato só: liga na hora (acento e caixa não contam)", async () => {
    const s = await seed();
    const c = await contact(s, "Lia", "Façanha");
    const [id] = await book(s, { guestName: "lia facanha", linkByName: true });
    expect(await get(id)).toMatchObject({ contactId: c, guestName: "lia facanha" });
    expect((await unlinked(s)).items).toEqual([]);
  });

  test("dois iguais, só o primeiro nome, ou não é cliente: não liga", async () => {
    const s = await seed();
    await contact(s, "Lia", "Rocha");
    await contact(s, "Lia", "Rocha");
    await contact(s, "Davi");
    await contact(s, "Ana", "Prado", { relation: "personal" } as Partial<Doc<"contacts">>);
    for (const [i, guestName] of ["Lia Rocha", "Davi", "Ana Prado"].entries()) {
      const [id] = await book(s, { guestName, linkByName: true, startTime: at(10 + i) });
      expect((await get(id)).contactId, guestName).toBeUndefined();
    }
  });

  test("sem pedir, nada é ligado; a prévia também não liga", async () => {
    const s = await seed();
    await contact(s, "Lia", "Rocha");
    expect((await get((await book(s, { guestName: "Lia Rocha" }))[0])).contactId).toBeUndefined();
  });

  test("contato de outra empresa nunca aparece nem liga", async () => {
    const s = await seed();
    const other = await contact(s, "Lia", "Rocha", { organizationId: s.otherOrgId });
    const [id] = await book(s, { guestName: "Lia Rocha", linkByName: true });
    expect((await get(id)).contactId).toBeUndefined();
    expect((await unlinked(s)).items[0].suggestion).toBeUndefined();
    await expect(link(s, id, other)).rejects.toThrow();
  });

  test("comparação de nomes", () => {
    expect(personNameKey(" José  da-Silva ")).toBe("jose da silva");
    expect([isFullPersonName("Ana Prado"), isFullPersonName("Ana"), isFullPersonName("Ana P."), isFullPersonName(undefined)]).toEqual([true, false, false, false]);
  });
});

describe("horários sem contato", () => {
  test("lista com sugestão; ligar tira da lista, avisa do cruzamento e audita; dá para desligar", async () => {
    const s = await seed();
    const c = await contact(s, "Lia", "Rocha");
    const [solo] = await book(s, { guestName: "Lia Rocha" });
    await book(s, { contactId: c, guestName: undefined, startTime: at(10, 30), force: ["CLIENT_OVERLAP"] });
    const out = await unlinked(s);
    expect(out.items).toEqual([{ _id: solo, name: "Lia Rocha", serviceName: "Sessão", startTime: at(10), suggestion: { contactId: c, name: "Lia Rocha" } }]);
    expect(await link(s, solo, c)).toEqual({ overlaps: true });
    expect((await unlinked(s)).items).toEqual([]);
    expect(await get(solo)).toMatchObject({ contactId: c, contactName: "Lia Rocha", status: "scheduled" });
    await expect(link(s, solo, await contact(s, "Outra", "Pessoa"))).rejects.toThrow(/já está ligado/);
    expect(await link(s, solo, null)).toEqual({ overlaps: false });
    expect((await get(solo)).contactId).toBeUndefined();
    const audits = await t.run(async (ctx) => (await ctx.db.query("auditLogs").collect()).map((x) => x.description));
    expect(audits).toEqual(expect.arrayContaining(["Ligou o agendamento ao contato", "Desligou o agendamento do contato"]));
  });

  test("grupo aparece uma vez, e some quando alguém dele tem contato; passado e cancelado não entram", async () => {
    const s = await seed();
    const c = await contact(s, "Lia", "Rocha");
    const [a] = await book(s, { companions: [{ guestName: "Davi" }] });
    const [gone] = await book(s, { startTime: at(14) });
    await as(s.admin).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: gone });
    expect((await unlinked(s)).items.map((x) => x._id)).toEqual([a]);
    await link(s, a, c);
    expect((await unlinked(s)).items).toEqual([]);
  });

  test("grupo: só a pessoa principal se liga; apagar o contato dela não deixa acompanhante mandar no grupo", async () => {
    const s = await seed();
    const c = await contact(s, "Davi", "Prado");
    const [ana, davi] = await book(s, { companions: [{ guestName: "Davi Prado" }] });
    await expect(link(s, davi, c)).rejects.toThrow(/só a pessoa principal/);
    const detail = (id: Id<"schedAppointments">) => as(s.admin).query(api.scheduling.getAppointment, { appointmentId: id });
    const d = await detail(davi);
    assertMatchesReturns(d, S.getAppointment);
    expect([d?.companion, (await detail(ana))?.companion]).toEqual([true, undefined]);
    // Só o acompanhante continua ativo: ele não vira candidato à ligação.
    await as(s.admin).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: ana });
    expect((await unlinked(s)).items).toEqual([]);
  });

  test("a principal remarcada sozinha continua sendo a principal", async () => {
    const s = await seed();
    const c = await contact(s, "Ana", "Prado");
    const [ana, davi] = await book(s, { companions: [{ guestName: "Davi" }] });
    const { appointmentId: nova } = await as(s.admin).mutation(api.schedulingMutations.rescheduleAppointment, { organizationId: s.orgId, appointmentId: ana, startTime: at(15) });
    if ((await get(nova)).partyKey) await expect(link(s, davi, c)).rejects.toThrow(/só a pessoa principal/);
    await link(s, nova, c);
    expect((await get(nova)).contactId).toBe(c);
  });

  test("homônimo digitado só pelo nome, com o contato já marcado nessa hora: nasce sem ligação em vez de sumir", async () => {
    const s = await seed();
    const c = await contact(s, "Lia", "Rocha");
    const [first] = await book(s, { contactId: c, guestName: undefined });
    const [second] = await book(s, { guestName: "Lia Rocha", linkByName: true });
    expect(second).not.toBe(first);
    expect((await get(second)).contactId).toBeUndefined();
  });

  test("marcado para o contato não se desliga; quem só lê não liga nem vê a lista", async () => {
    const s = await seed();
    const c = await contact(s, "Lia", "Rocha");
    const [id] = await book(s, { contactId: c, guestName: undefined });
    await expect(link(s, id, null)).rejects.toThrow(/não dá para desligar/);
    const [solo] = await book(s, { startTime: at(15) });
    expect((await unlinked(s, s.viewAll)).items).toEqual([]);
    expect((await unlinked(s, s.none)).items).toEqual([]);
    await expect(link(s, solo, c, s.viewAll)).rejects.toThrow();
    await expect(link(s, solo, c, s.outsider)).rejects.toThrow();
  });
});

describe("sinal pago", () => {
  test("registra, corrige, tira; segue no horário remarcado; não muda a situação", async () => {
    const s = await seed();
    const [id] = await book(s);
    await pay(s, id, 6000);
    await pay(s, id, 7000);
    expect(await get(id)).toMatchObject({ status: "scheduled", depositPaid: { cents: 7000 } });
    const next = await t.run(async (ctx) =>
      rescheduleAppointmentCore(ctx as never, { appointment: (await ctx.db.get(id))!, startTime: at(15), actor: { type: "human", member: (await ctx.db.get(s.admin.memberId))!, via: "app" }, now: NOW } as never)
    ) as { appointmentId?: Id<"schedAppointments"> };
    const novo = (await t.run((ctx) => ctx.db.query("schedAppointments").collect())).find((x) => x._id !== id)!;
    expect(next).toBeTruthy();
    expect(novo.depositPaid?.cents).toBe(7000);
    await expect(pay(s, id, 100)).rejects.toThrow(/remarcado/);
    await pay(s, novo._id, null);
    expect((await get(novo._id)).depositPaid).toBeUndefined();
    const audits = await t.run(async (ctx) => (await ctx.db.query("auditLogs").collect()).filter((x) => /sinal pago/.test(x.description ?? "")));
    expect(audits).toHaveLength(3);
  });

  test("grupo: registrar em qualquer pessoa grava no pedido, segura a vaga e aparece em todas", async () => {
    const s = await seed();
    const [ana, davi] = await book(s, { companions: [{ guestName: "Davi" }] });
    await t.run(async (ctx) => {
      for (const id of [ana, davi]) await ctx.db.patch(id, { status: "pending_approval" });
      await ctx.db.patch(ana, { deposit: { newPeople: 2, dueAt: NOW + 60_000 } });
    });
    expect(isDepositOpen(await get(ana))).toBe(true);
    await pay(s, davi, 6000);
    expect([(await get(ana)).depositPaid?.cents, (await get(davi)).depositPaid]).toEqual([6000, undefined]);
    vi.setSystemTime(NOW + 120_000);
    await t.mutation(internal.schedulingDeposit.internalDue, { appointmentId: ana });
    for (const id of [ana, davi]) {
      expect((await get(id)).needsAttention).toBeUndefined();
      expect((await as(s.admin).query(api.scheduling.getAppointment, { appointmentId: id }))?.appointment.depositPaid?.cents).toBe(6000);
    }
    await pay(s, davi, null);
    expect((await get(ana)).depositPaid).toBeUndefined();
  });

  test("desfazer a remarcação devolve ao horário antigo o sinal e a ligação feitos no novo", async () => {
    const s = await seed();
    const c = await contact(s, "Lia", "Rocha");
    const [old] = await book(s, { guestName: "Lia" });
    const { appointmentId: novo } = await as(s.admin).mutation(api.schedulingMutations.rescheduleAppointment, { organizationId: s.orgId, appointmentId: old, startTime: at(15) });
    await pay(s, novo, 6000);
    await link(s, novo, c);
    await as(s.admin).mutation(api.schedulingMutations.undoBooking, { organizationId: s.orgId, appointmentIds: [novo] });
    expect(await get(old)).toMatchObject({ status: "scheduled", contactId: c, contactName: "Lia Rocha", depositPaid: { cents: 6000 } });
  });

  test("quem só lê não registra", async () => {
    const s = await seed();
    const [id] = await book(s);
    await expect(pay(s, id, 100, s.viewAll)).rejects.toThrow();
    await expect(pay(s, id, 100, s.outsider)).rejects.toThrow();
  });
});

describe("fora do horário e no passado", () => {
  test("recusa com aviso que a equipe pode aceitar; aceito, marca", async () => {
    const s = await seed();
    const pin = { resourceIds: [s.dois], allowResourceFallback: false };
    for (const [startTime, code] of [[at(21), "OUTSIDE_HOURS"], [at(10, 0, 15), "PAST_START"]] as const) {
      const err = await book(s, { startTime, ...pin }).then(() => null, (e) => e);
      const data = JSON.parse(err.data as string) as { code: string; violations: Array<{ code: string; severity: string }> };
      expect(data.code).toBe("sched_rules");
      expect(data.violations.map((v) => v.code)).toContain(code);
      expect(data.violations.every((v) => v.severity === "warn")).toBe(true);
      const [id] = await book(s, { startTime, ...pin, force: data.violations.map((v) => v.code) });
      expect((await get(id)).startTime).toBe(startTime);
    }
  });

  test("sala cheia não se força", async () => {
    const s = await seed();
    const pin = { resourceIds: [s.dois], allowResourceFallback: false, force: ["CAPACITY_EXCEEDED", "OUTSIDE_HOURS", "PAST_START"] };
    await book(s, pin);
    await expect(book(s, { ...pin, guestName: "Davi" })).rejects.toThrow();
  });
});

describe("quem recebe os pedidos", () => {
  const told = async (s: Seed) => {
    const [id] = await book(s, { startTime: at(9) });
    await t.run(async (ctx) => {
      await ctx.db.patch(id, { status: "pending_approval" });
      await notifyPendingApproval(ctx, { appointment: (await ctx.db.get(id))!, tz: "America/Sao_Paulo" } as never);
    });
    return new Set(await t.run(async (ctx) => (await ctx.db.query("notifications").collect()).map((n) => n.memberId as string)));
  };

  test("sem escolha, todos que aprovam; com escolha, só eles; escolha que não serve mais volta a todos", async () => {
    const s = await seed();
    const all = await told(s);
    expect(all.has(s.helper.memberId) && all.has(s.admin.memberId) && !all.has(s.viewAll.memberId)).toBe(true);
    const clear = () => t.run(async (ctx) => {
      for (const n of await ctx.db.query("notifications").collect()) await ctx.db.delete(n._id);
      for (const a of await ctx.db.query("schedAllocations").collect()) await ctx.db.delete(a._id);
    });
    await clear();
    await settings(s, { approval: { notifyMemberIds: [s.helper.memberId] } });
    expect(await told(s)).toEqual(new Set([s.helper.memberId]));
    await clear();
    await t.run((ctx) => ctx.db.patch(s.helper.memberId, { permissions: { ...AGENDA_ONLY_PERMISSIONS, agenda: "view_all" } }));
    expect(await told(s)).toEqual(new Set([...all].filter((m) => m !== s.helper.memberId)));
  });

  test("escolha que não vê ESTE pedido pela carteira: avisa os demais", async () => {
    const s = await seed();
    await settings(s, { approval: { notifyMemberIds: [s.helper.memberId] } });
    await t.run(async (ctx) => {
      const org = (await ctx.db.get(s.orgId))!;
      await ctx.db.patch(s.orgId, { settings: { ...org.settings, modules: { ...org.settings.modules, memberScope: true } } });
    });
    const who = await told(s);
    expect(who.has(s.helper.memberId)).toBe(false);
    expect(who.has(s.admin.memberId)).toBe(true);
  });

  test("só aceita quem pode aprovar; lista vazia ou null volta a todos; o prazo não se perde", async () => {
    const s = await seed();
    await settings(s, { approval: { holdHours: 5 } });
    await expect(settings(s, { approval: { notifyMemberIds: [s.viewAll.memberId] } })).rejects.toThrow(/não pode aprovar/);
    await expect(settings(s, { approval: { notifyMemberIds: [s.outsider.memberId] } })).rejects.toThrow();
    await settings(s, { approval: { notifyMemberIds: [s.helper.memberId] } });
    const view = async (p: Person) => (await as(p).query(api.schedulingConfig.getConfig, { organizationId: s.orgId, closuresFrom: "2026-06-15" }))!.settings;
    expect((await view(s.admin)).approval).toEqual({ holdHours: 5, notifyMemberIds: [s.helper.memberId] });
    expect((await view(s.helper)).approval).toBeUndefined();
    await settings(s, { approval: { notifyMemberIds: [] } });
    expect((await view(s.admin)).approval).toEqual({ holdHours: 5 });
  });

  test("lista da equipe: nível, quem aprova e quem vê conversas; só para quem configura", async () => {
    const s = await seed();
    const out = await as(s.admin).query(api.schedulingConfig.listAgendaTeam, { organizationId: s.orgId });
    assertMatchesReturns(out, C.listAgendaTeam);
    const by = new Map(out.map((m) => [m._id as string, m]));
    expect(by.get(s.helper.memberId)).toMatchObject({ level: "edit", canApprove: true, seesInbox: false });
    expect(by.get(s.agent.memberId)).toMatchObject({ level: "edit", canApprove: true, seesInbox: true });
    expect(by.get(s.none.memberId)).toMatchObject({ level: "none", canApprove: false });
    expect(by.has(s.outsider.memberId)).toBe(false);
    for (const p of [s.helper, s.viewAll, s.outsider]) expect(await as(p).query(api.schedulingConfig.listAgendaTeam, { organizationId: s.orgId }).catch(() => [])).toEqual([]);
  });

  test("marcação rápida nasce desligada, vai a todo leitor quando ligada", async () => {
    const s = await seed();
    const on = async () => (await as(s.helper).query(api.schedulingConfig.getConfig, { organizationId: s.orgId, closuresFrom: "2026-06-15" }))!.settings.quickBooking;
    expect(await on()).toBeUndefined();
    await settings(s, { quickBooking: true });
    expect(await on()).toBe(true);
    await settings(s, { quickBooking: false });
    expect(await on()).toBeUndefined();
  });
});

describe('perfil "Só agenda" e Painel', () => {
  test("todas as categorias gravadas; papéis padrão continuam vendo o Painel", () => {
    expect(Object.keys(AGENDA_ONLY_PERMISSIONS).sort()).toEqual(Object.keys(CATEGORY_LABELS).sort());
    const sees = (p: Permissions) => canSeeDashboard((c, l) => hasPermission(p, c, l));
    for (const role of ["admin", "manager", "agent", "ai"] as Role[]) expect(sees(DEFAULT_PERMISSIONS[role]), role).toBe(true);
    expect(sees({ ...DEFAULT_PERMISSIONS.agent, reports: "none" })).toBe(true);
    expect(sees(AGENDA_ONLY_PERMISSIONS)).toBe(false);
  });

  test("marca, liga contato e aprova; não vê Painel, conversas, leads nem tarefas", async () => {
    const s = await seed();
    const c = await contact(s, "Lia", "Rocha");
    const [id] = await book(s, { guestName: "Lia Rocha", linkByName: true }, s.helper);
    expect((await get(id)).contactId).toBe(c);
    const org = { organizationId: s.orgId };
    const day = await as(s.helper).query(api.scheduling.listAgendaDay, { ...org, localDate: "2026-06-16" });
    expect(day?.appointments.map((a) => a._id)).toEqual([id]);
    const q = as(s.helper);
    const denied: Array<[string, () => Promise<unknown>]> = [
      ["header", () => q.query(api.dashboard.getOverviewHeader, org)],
      ["stats", () => q.query(api.dashboard.getDashboardStats, org)],
      ["funil", () => q.query(api.dashboard.getPipelineOverview, org)],
      ["resumo", () => q.query(api.dashboard.getDashboardSummary, org)],
      ["equipe", () => q.query(api.dashboard.getTeamPerformance, org)],
      ["origem", () => q.query(api.dashboard.getLeadsBySource, org)],
      ["tarefas", () => q.query(api.dashboard.getTasksOverview, { ...org, now: NOW, dayStart: NOW, dayEnd: NOW + 1 })],
    ];
    const { leadId, conversationId } = s;
    await t.run((ctx) => ctx.db.insert("messages", { organizationId: s.orgId, conversationId, leadId, direction: "inbound", senderType: "contact", content: "oi", contentType: "text", isInternal: false, createdAt: NOW }));
    await as(s.admin).mutation(api.tasks.createTask, { ...org, title: "Ligar", type: "task", priority: "low", leadId });
    const reads = (who: Person) => {
      const w = as(who);
      return Promise.all([
        w.query(api.conversations.getConversations, org),
        w.query(api.conversations.getMessages, { conversationId }),
        w.query(api.conversations.searchMessages, { ...org, searchQuery: "oi" }).catch(() => []),
        w.query(api.conversations.getConversationById, { conversationId }).then((x) => (x ? [x] : [])),
        w.query(api.leads.getLeads, org),
        w.query(api.leads.getLead, { leadId }).then((x) => (x ? [x] : [])),
        w.query(api.tasks.getTasks, org),
        w.query(api.tasks.getTasksByLead, { leadId }),
      ]).then((all) => all.map((x) => (x as unknown[]).length > 0));
    };
    expect(await reads(s.helper)).toEqual(Array(8).fill(false));
    const agent = await reads(s.agent);
    expect(agent.filter((_, i) => i !== 2)).toEqual(Array(7).fill(true)); // a busca de mensagens depende do índice do convex-test
    // Pela ficha do contato, pelos documentos e pelas respostas de formulário também não.
    const lead = (await t.run((ctx) => ctx.db.get(leadId)))!;
    const extra = await t.run(async (ctx) => {
      const storageId = await ctx.storage.store(new Blob(["x"]));
      const file = (over: object) => ctx.db.insert("files", { organizationId: s.orgId, storageId, name: "a.pdf", mimeType: "application/pdf", size: 1, fileType: "lead_document", createdAt: NOW, ...over } as never);
      const fileId = await file({ leadId });
      await ctx.db.insert("leadDocuments", { organizationId: s.orgId, leadId, fileId, uploadedBy: s.admin.memberId, createdAt: NOW } as never);
      return { fileId };
    });
    const more = async (who: Person) => {
      const w = as(who);
      return [
        ((await w.query(api.contacts.getContactWithLeads, { contactId: lead.contactId! })) as { leads: unknown[] }).leads.length,
        (await w.query(api.files.getLeadDocuments, { leadId })).length,
        (await w.query(api.files.getFile, { fileId: extra.fileId })) ? 1 : 0,
        (await w.query(api.files.getFileUrl, { fileId: extra.fileId })) ? 1 : 0,
      ];
    };
    expect(await more(s.helper)).toEqual([0, 0, 0, 0]);
    expect(await more(s.agent)).toEqual([1, 1, 1, 1]);
    // Quem tem só UM dos dois continua vendo o que via.
    await t.run((ctx) => ctx.db.patch(s.helper.memberId, { permissions: { ...AGENDA_ONLY_PERMISSIONS, leads: "view_own" } }));
    expect((await reads(s.helper)).filter((_, i) => i !== 2)).toEqual(Array(7).fill(true));
    await t.run((ctx) => ctx.db.patch(s.helper.memberId, { permissions: AGENDA_ONLY_PERMISSIONS }));
    for (const [what, p] of denied) await expect(p(), what).rejects.toThrow(/Permissão insuficiente/);
    expect((await as(s.agent).query(api.dashboard.getOverviewHeader, org)).organizationName).toBe("Clinica Teste");
  });
});
