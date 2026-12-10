/// <reference types="vite/client" />
/**
 * Agenda v2, PR A4: job horário "sem desfecho" (`schedulingJobs.ts`) e o aviso diário agrupado.
 * O `convex-test` não valida `returns`: o retorno do aviso é conferido por chaves.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { DEFAULT_PERMISSIONS } from "./lib/permissions";
import { PREF_DEFAULTS } from "./lib/notificationPrefs";
import { ACTIONABLE_TYPES, PREFERENCE_FLAG } from "./lib/notificationPolicy";
import * as config from "./schedulingConfig";
import * as jobs from "./schedulingJobs";
import { resolveSchedSettings } from "./lib/schedSettingsDefaults";
import { assertMatchesReturns } from "./lib/assertMatchesValidator.test-helper";

// Injeção de falha por item: os núcleos reais, com um gancho que lança em ids escolhidos (antes ou depois de escrever).
const failing = vi.hoisted(() => ({ mark: new Set<string>(), markAfter: new Set<string>(), expire: new Set<string>() }));
vi.mock("./lib/schedBookingOps", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./lib/schedBookingOps")>();
  return {
    ...actual,
    markOutcomePendingCore: async (ctx: any, args: any) => {
      if (failing.mark.has(args.appointmentId)) throw new Error("falha injetada (nome Fulano, 5511999990000)");
      const r = await actual.markOutcomePendingCore(ctx, args);
      if (failing.markAfter.has(args.appointmentId)) throw new Error("falha injetada depois do patch");
      return r;
    },
    expireProposalCore: async (ctx: any, args: any) => {
      const r = await actual.expireProposalCore(ctx, args);
      if (failing.expire.has(args.appointmentId)) throw new Error("falha injetada depois de escrever");
      return r;
    },
  };
});

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

/** Terça 16/06/2026, 08:30 em São Paulo (UTC-3). "Ontem" = 15/06. */
const NOW = Date.UTC(2026, 5, 16, 11, 30);
/** Instante de `h:m` (São Paulo) do dia `day` de junho/2026. */
const at = (h: number, m = 0, day = 15) => Date.UTC(2026, 5, day, h + 3, m);
const HOUR = 3600_000;
const DAY = 24 * HOUR;

let t: TestConvex<typeof schema>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  t = convexTest(schema, modules);
});
afterEach(() => {
  failing.mark.clear();
  failing.markAfter.clear();
  failing.expire.clear();
  delete process.env.CRONS_DISABLED;
  vi.useRealTimers();
});

type Status = Doc<"schedAppointments">["status"];

async function seedOrg(opts: { scheduling?: boolean; billing?: Doc<"organizations">["billing"]; settings?: Partial<Doc<"schedSettings">> } = {}) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Clínica Teste",
      slug: `org-${Math.random().toString(36).slice(2)}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { scheduling: opts.scheduling ?? true } },
      ...(opts.billing ? { billing: opts.billing } : {}),
      createdAt: now,
      updatedAt: now,
    });
    const member = async (name: string, role: "admin" | "agent", extra: Partial<Doc<"teamMembers">> = {}) => {
      const userId = await ctx.db.insert("users", {});
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId, name, role, type: "human", status: "active", createdAt: now, updatedAt: now, ...extra,
      });
      return { userId, memberId };
    };
    const level = (agenda: "none" | "view_own" | "view_all" | "edit") => ({ permissions: { ...DEFAULT_PERMISSIONS.agent, agenda } });
    const admin = await member("Admin", "admin");
    const agent = await member("Agente", "agent");
    const viewAll = await member("VeTudo", "agent", level("view_all"));
    const none = await member("SemAgenda", "agent", level("none"));
    const removed = await member("Removido", "agent", { removedAt: now, status: "inactive" });
    const pending = await member("Convidado", "agent", { userId: undefined });
    const ai = await ctx.db.insert("teamMembers", { organizationId, name: "IA", role: "ai", type: "ai", status: "active", createdAt: now, updatedAt: now });
    const serviceId = await ctx.db.insert("schedServices", {
      organizationId, name: "Consulta", durationMin: 60, bufferBeforeMin: 0, bufferAfterMin: 0,
      requirements: [], sortOrder: 0, active: true, createdAt: now, updatedAt: now,
    });
    const resourceId = await ctx.db.insert("schedResources", {
      organizationId, kind: "room", name: "Sala", capacity: 1, weekly: [], tags: [], sortOrder: 0, active: true, createdAt: now, updatedAt: now,
    });
    if (opts.settings) await ctx.db.insert("schedSettings", { organizationId, updatedAt: now, ...opts.settings });
    return { organizationId, serviceId, resourceId, admin, agent, viewAll, none, removed, pending, ai };
  });
}
type Seed = Awaited<ReturnType<typeof seedOrg>>;

/** Agendamento direto no banco (a aplicação só escreve pela porta; o teste prepara o estado). */
async function seedAppt(s: Seed, status: Status, startTime: number, endTime = startTime + HOUR, extra: Partial<Doc<"schedAppointments">> = {}) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const id = await ctx.db.insert("schedAppointments", {
      organizationId: s.organizationId, serviceId: s.serviceId, serviceName: "Consulta", kind: "normal",
      startTime, endTime, blockStart: startTime, blockEnd: endTime, localDate: "2026-06-15", status, origin: "staff",
      resources: [{ resourceId: s.resourceId, role: "Sala", name: "Sala", allocated: true }],
      statusChangedAt: now, createdAt: now, updatedAt: now, ...extra,
    });
    if (status !== "pending_approval" && status !== "cancelled" && status !== "no_show" && status !== "rescheduled") {
      await ctx.db.insert("schedAllocations", {
        organizationId: s.organizationId, appointmentId: id, resourceId: s.resourceId, role: "Sala",
        blockStart: startTime, blockEnd: endTime, coreStart: startTime, coreEnd: endTime, units: 1,
      });
    }
    return id;
  });
}

const getAppt = (id: Id<"schedAppointments">) => t.run((ctx) => ctx.db.get(id));
const allocCount = (id: Id<"schedAppointments">) =>
  t.run(async (ctx) => (await ctx.db.query("schedAllocations").withIndex("by_appointment", (q) => q.eq("appointmentId", id)).collect()).length);
const notices = (memberId: Id<"teamMembers">) =>
  t.run((ctx) => ctx.db.query("notifications").withIndex("by_member_and_created", (q) => q.eq("memberId", memberId)).collect());

const stampOf = (s: Seed) =>
  t.run(async (ctx) => (await ctx.db.query("schedJobState").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).first())?.lastOutcomeNoticeDate);
const scheduledNames = () =>
  t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).map((f) => f.name));

async function runTick() {
  await t.mutation(internal.schedulingJobs.internalOutcomePendingTick, {});
  await t.finishAllScheduledFunctions(vi.runAllTimers);
}

describe("marca de pendência", () => {
  test("marca só os ativos vencidos além da folga; não muda status nem alocação", async () => {
    const s = await seedOrg();
    const confirmed = await seedAppt(s, "confirmed", at(10));
    const scheduled = await seedAppt(s, "scheduled", at(14));
    const checkedIn = await seedAppt(s, "checked_in", at(9));
    const inGrace = await seedAppt(s, "confirmed", at(7, 0, 16)); // acabou às 08:00, há 30 min: ainda na folga
    const pendingApproval = await seedAppt(s, "pending_approval", at(10));
    const completed = await seedAppt(s, "completed", at(11));
    const cancelled = await seedAppt(s, "cancelled", at(12));
    const stale = await seedAppt(s, "confirmed", NOW - 20 * DAY); // fora da janela de 14 dias

    await runTick();

    for (const id of [confirmed, scheduled, checkedIn]) expect((await getAppt(id))!.outcomePendingSince).toBe(NOW);
    for (const id of [inGrace, pendingApproval, completed, cancelled, stale]) expect((await getAppt(id))!.outcomePendingSince).toBeUndefined();
    // status e alocações intactos
    expect((await getAppt(confirmed))!.status).toBe("confirmed");
    expect((await getAppt(scheduled))!.status).toBe("scheduled");
    expect((await getAppt(checkedIn))!.status).toBe("checked_in");
    for (const id of [confirmed, scheduled, checkedIn]) expect(await allocCount(id)).toBe(1);
    // nenhum ato do cliente: nada além do que o job grava (nenhuma activity, nenhuma mensagem)
    expect(await t.run((ctx) => ctx.db.query("messages").collect())).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("activities").collect())).toEqual([]);
  });

  test("a folga é configurável (schedSettings.outcome.graceMin)", async () => {
    const s = await seedOrg({ settings: { outcome: { graceMin: 12 * 60 } } });
    const a = await seedAppt(s, "confirmed", at(10)); // acabou 11:00 de ontem; 12 h de folga vão até 23:00
    const recent = await seedAppt(s, "confirmed", at(21, 0, 15), at(22, 0, 15)); // acabou 22:00 de ontem: ainda na folga às 08:30
    await runTick();
    expect((await getAppt(a))!.outcomePendingSince).toBe(NOW);
    expect((await getAppt(recent))!.outcomePendingSince).toBeUndefined();
  });

  test("idempotente: segunda execução não regrava a marca", async () => {
    const s = await seedOrg();
    const a = await seedAppt(s, "confirmed", at(10));
    await runTick();
    const first = await getAppt(a);
    vi.setSystemTime(NOW + 30 * 60_000);
    await runTick();
    const second = await getAppt(a);
    expect(second!.outcomePendingSince).toBe(NOW);
    expect(second!._creationTime).toBe(first!._creationTime);
    expect(second!.updatedAt).toBe(first!.updatedAt);
  });

  test("módulo desligado: nada é marcado; flag de crons desliga o job", async () => {
    const off = await seedOrg({ scheduling: false });
    const offAppt = await seedAppt(off, "confirmed", at(10));
    const on = await seedOrg();
    const onAppt = await seedAppt(on, "confirmed", at(10));

    process.env.CRONS_DISABLED = "1";
    await runTick();
    expect((await getAppt(onAppt))!.outcomePendingSince).toBeUndefined();
    delete process.env.CRONS_DISABLED;

    await runTick();
    expect((await getAppt(offAppt))!.outcomePendingSince).toBeUndefined();
    expect((await getAppt(onAppt))!.outcomePendingSince).toBe(NOW);
  });

  test("teto por página e continuação por cursor: 130 agendamentos, todos marcados", async () => {
    const s = await seedOrg();
    const ids: Id<"schedAppointments">[] = [];
    for (let i = 0; i < 130; i++) ids.push(await seedAppt(s, "scheduled", at(0, 0, 15) + i * 60_000, at(0, 0, 15) + i * 60_000 + 30 * 60_000));
    // Uma única execução da mutation de org lê no máximo 100 linhas e agenda a continuação.
    await t.mutation(internal.schedulingJobs.internalOutcomePendingOrg, { organizationId: s.organizationId, now: NOW }); // scheduled
    const afterOne = await t.run(async (ctx) => (await ctx.db.query("schedAppointments").collect()).filter((a) => a.outcomePendingSince !== undefined).length);
    expect(afterOne).toBe(100);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const marked = await t.run(async (ctx) => (await ctx.db.query("schedAppointments").collect()).filter((a) => a.outcomePendingSince !== undefined).length);
    expect(marked).toBe(130);
  });

  test("isolamento entre orgs: a marca só vai para a org processada, com folga própria", async () => {
    const a = await seedOrg({ settings: { outcome: { graceMin: 24 * 60 } } });
    const b = await seedOrg();
    const apptA = await seedAppt(a, "confirmed", at(21), at(22)); // acabou há 10,5 h; a folga de A é 12 h (24 h é limitada a 720 min)
    const apptB = await seedAppt(b, "confirmed", at(10));
    await runTick();
    expect((await getAppt(apptA))!.outcomePendingSince).toBeUndefined(); // folga de 24 h na org A
    expect((await getAppt(apptB))!.outcomePendingSince).toBe(NOW);
  });
});

const orgRun = (s: Seed, now = NOW) => t.mutation(internal.schedulingJobs.internalOutcomePendingOrg, { organizationId: s.organizationId, now });
const markedCount = () => t.run(async (ctx) => (await ctx.db.query("schedAppointments").collect()).filter((a) => a.outcomePendingSince !== undefined).length);
const scheduledRuns = () =>
  t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).filter((f) => f.name === "schedulingJobs:internalOutcomePendingOrg").map((f) => f.args[0] as any));
const BEFORE_NOTICE = Date.UTC(2026, 5, 16, 10, 30); // 07:30 locais: passada horária (sem aviso)

describe("custo: 1 invocação no caso comum; continuação paginada só acima do teto", () => {
  test("org sem nada a marcar (horária e diária) = exatamente 1 invocação, sem continuação", async () => {
    const s = await seedOrg();
    await orgRun(s, BEFORE_NOTICE);
    expect(await scheduledRuns()).toHaveLength(0);
    await orgRun(s); // diária: só o aviso é agendado
    expect(await scheduledRuns()).toHaveLength(0);
    expect(await scheduledNames()).toEqual(["schedulingJobs:internalOutcomePendingNotice"]);
  });

  test("todos os status na MESMA invocação quando nenhum passa do teto", async () => {
    const s = await seedOrg();
    const ids = [await seedAppt(s, "scheduled", at(10)), await seedAppt(s, "confirmed", at(10)), await seedAppt(s, "checked_in", at(10))];
    await orgRun(s, BEFORE_NOTICE);
    for (const id of ids) expect((await getAppt(id))!.outcomePendingSince).toBe(BEFORE_NOTICE);
    expect(await scheduledRuns()).toHaveLength(0);
  });

  test("status acima do teto: continuação paginada em série; aviso só depois da última da cadeia", async () => {
    const s = await seedOrg();
    const base = at(0, 0, 15);
    for (let i = 0; i < 105; i++) await seedAppt(s, "scheduled", base + i * 60_000, base + i * 60_000 + 30 * 60_000);
    for (let i = 0; i < 103; i++) await seedAppt(s, "confirmed", base + i * 60_000, base + i * 60_000 + 30 * 60_000);
    await seedAppt(s, "checked_in", base, base + 30 * 60_000);
    await orgRun(s); // 08:30: diária (full + noticeDue)
    expect(await markedCount()).toBe(201); // 100 + 100 + 1 na primeira invocação
    let runs = await scheduledRuns();
    expect(runs).toHaveLength(1);
    expect(runs[0].run).toMatchObject({ statusIndex: 0, cursor: null, overflow: [1] });
    expect(await scheduledNames()).not.toContain("schedulingJobs:internalOutcomePendingNotice");
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await markedCount()).toBe(209);
    expect(await stampOf(s)).toBe("2026-06-16"); // o aviso rodou uma vez, depois de tudo
    const noticeRuns = (await scheduledNames()).filter((n) => n === "schedulingJobs:internalOutcomePendingNotice");
    expect(noticeRuns).toHaveLength(1);
  });

  test("continuação em voo da versão antiga (sem overflow) percorre os status seguintes e o aviso sai uma vez", async () => {
    const s = await seedOrg();
    const ids = [await seedAppt(s, "scheduled", at(10)), await seedAppt(s, "confirmed", at(10)), await seedAppt(s, "checked_in", at(10))];
    const p = await seedAppt(s, "pending_approval", at(10));
    await t.mutation(internal.schedulingJobs.internalOutcomePendingOrg, {
      organizationId: s.organizationId, now: NOW,
      run: { graceMin: 120, full: true, noticeDue: true, statusIndex: 1, cursor: null },
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await getAppt(ids[0]))!.outcomePendingSince).toBeUndefined(); // o status 0 não faz parte da continuação
    expect((await getAppt(ids[1]))!.outcomePendingSince).toBe(NOW);
    expect((await getAppt(ids[2]))!.outcomePendingSince).toBe(NOW);
    expect((await getAppt(p))!.needsAttention?.code).toBe("proposal_expired");
    expect((await scheduledNames()).filter((n) => n === "schedulingJobs:internalOutcomePendingNotice")).toHaveLength(1);
    expect(await stampOf(s)).toBe("2026-06-16");
  });

  test("a continuação relê a primeira página sem regravar e chega ao 101º", async () => {
    const s = await seedOrg();
    const base = at(7, 0, 15);
    for (let i = 0; i < 101; i++) await seedAppt(s, "scheduled", base + i * 60_000, base + i * 60_000 + 30 * 60_000);
    await orgRun(s, BEFORE_NOTICE);
    expect(await markedCount()).toBe(100);
    const [first] = await scheduledRuns();
    expect(first.run).toMatchObject({ statusIndex: 0, cursor: null, overflow: [] });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await markedCount()).toBe(101);
    const rows = await t.run((ctx) => ctx.db.query("schedAppointments").collect());
    expect(rows.every((a) => a.outcomePendingSince === BEFORE_NOTICE)).toBe(true); // nenhuma regravada
  });

  test("propostas acima do teto (diária): continuação idempotente, cada uma vence uma vez", async () => {
    const s = await seedOrg();
    const ids: Id<"schedAppointments">[] = [];
    for (let i = 0; i < 102; i++) ids.push(await seedAppt(s, "pending_approval", at(7, 0, 15) + i * 60_000));
    await orgRun(s);
    expect((await scheduledRuns())[0].run).toMatchObject({ statusIndex: 3, cursor: null, overflow: [] });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    for (const id of ids) expect((await getAppt(id))!.needsAttention).toEqual({ code: "proposal_expired", at: NOW });
    const audits = await t.run((ctx) => ctx.db.query("auditLogs").collect());
    expect(audits.filter((a) => a.metadata?.proposalExpired === true)).toHaveLength(102);
  });
});

describe("falha por item isolada", () => {
  test("passada horária: o item que lança é pulado e contado; os demais são marcados e a continuação segue", async () => {
    const s = await seedOrg();
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const a = await seedAppt(s, "scheduled", at(9));
    const bad = await seedAppt(s, "scheduled", at(10));
    const c = await seedAppt(s, "scheduled", at(11));
    const d = await seedAppt(s, "confirmed", at(10));
    failing.mark.add(bad);
    await orgRun(s, BEFORE_NOTICE);
    expect((await getAppt(a))!.outcomePendingSince).toBe(BEFORE_NOTICE);
    expect((await getAppt(c))!.outcomePendingSince).toBe(BEFORE_NOTICE);
    expect((await getAppt(bad))!.outcomePendingSince).toBeUndefined();
    const line = err.mock.calls.map((x) => String(x[0])).find((m) => m.includes("[sched-outcome-job]"))!;
    expect(line).toContain("failed=1/3");
    expect(line).toContain(bad);
    expect(line).not.toMatch(/Fulano|5511999990000|falha injetada/);
    expect(line).toContain("errors=Error");
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await getAppt(d))!.outcomePendingSince).toBe(BEFORE_NOTICE); // status seguinte processado
    failing.mark.clear();
    await orgRun(s, BEFORE_NOTICE + HOUR); // a hora seguinte tenta o item de novo
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await getAppt(bad))!.outcomePendingSince).toBe(BEFORE_NOTICE + HOUR);
    err.mockRestore();
  });

  test("falha DEPOIS do patch de markOutcomePendingCore: a marca idempotente fica gravada e o item conta como falha", async () => {
    const s = await seedOrg();
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const id = await seedAppt(s, "scheduled", at(9));
    const other = await seedAppt(s, "scheduled", at(10));
    failing.markAfter.add(id);
    await orgRun(s, BEFORE_NOTICE);
    expect((await getAppt(id))!.outcomePendingSince).toBe(BEFORE_NOTICE); // escrita única persiste: resultado desejado
    expect((await getAppt(other))!.outcomePendingSince).toBe(BEFORE_NOTICE);
    expect(err.mock.calls.some((x) => String(x[0]).includes("failed=1/2"))).toBe(true);
    err.mockRestore();
  });

  test("falha na primeira página não prende a continuação (101 itens, o 1o lança)", async () => {
    const s = await seedOrg();
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const base = at(7, 0, 15);
    const ids: Id<"schedAppointments">[] = [];
    for (let i = 0; i < 101; i++) ids.push(await seedAppt(s, "scheduled", base + i * 60_000, base + i * 60_000 + 30 * 60_000));
    failing.mark.add(ids[0]);
    await orgRun(s, BEFORE_NOTICE);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await markedCount()).toBe(100);
    expect((await getAppt(ids[100]))!.outcomePendingSince).toBeDefined();
    err.mockRestore();
  });

  test("proposta que lança DEPOIS de escrever desfaz as escritas parciais dela; as outras vencem", async () => {
    const s = await seedOrg();
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const bad = await seedAppt(s, "pending_approval", at(9));
    const ok = await seedAppt(s, "pending_approval", at(10));
    failing.expire.add(bad);
    await orgRun(s); // diária
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await getAppt(ok))!.needsAttention?.code).toBe("proposal_expired");
    const b = (await getAppt(bad))!;
    expect(b.needsAttention).toBeUndefined();
    expect(b.resources[0].allocated).toBe(true);
    const logs = await t.run((ctx) => ctx.db.query("auditLogs").collect());
    expect(logs.filter((x) => x.entityId === bad)).toHaveLength(0);
    expect(err.mock.calls.map((x) => String(x[0])).some((m) => m.includes("status=pending_approval") && m.includes("failed=1/2"))).toBe(true);
    expect(await stampOf(s)).toBe("2026-06-16"); // o aviso diário segue
    err.mockRestore();
  });
});

describe("passada diária com pending_approval", () => {
  test("proposta vencida vira proposal_expired (sem cancelar, sem outcomePendingSince, alocação solta); futura e fora da janela ficam", async () => {
    const s = await seedOrg();
    const expired = await seedAppt(s, "pending_approval", at(10));
    await t.run(async (ctx) => {
      await ctx.db.insert("schedAllocations", {
        organizationId: s.organizationId, appointmentId: expired, resourceId: s.resourceId, role: "Sala",
        blockStart: at(10), blockEnd: at(11), coreStart: at(10), coreEnd: at(11), units: 1,
      });
    });
    const future = await seedAppt(s, "pending_approval", at(14, 0, 16));
    const old = await seedAppt(s, "pending_approval", NOW - 20 * DAY);
    await orgRun(s);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const e = (await getAppt(expired))!;
    expect(e.status).toBe("pending_approval");
    expect(e.needsAttention).toEqual({ code: "proposal_expired", at: NOW });
    expect(e.outcomePendingSince).toBeUndefined();
    expect(e.resources.every((r) => !r.allocated)).toBe(true);
    expect(await allocCount(expired)).toBe(0);
    expect((await getAppt(future))!.needsAttention).toBeUndefined();
    expect((await getAppt(old))!.needsAttention).toBeUndefined();
    // idempotente: segunda passada não regrava
    const before = e.updatedAt;
    await orgRun(s, NOW + 5000);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await getAppt(expired))!.updatedAt).toBe(before);
  });

  test("passada horária NÃO expira proposta (só a diária)", async () => {
    const s = await seedOrg();
    const p = await seedAppt(s, "pending_approval", at(9));
    await orgRun(s, BEFORE_NOTICE);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await getAppt(p))!.needsAttention).toBeUndefined();
  });

  test("internalExpireProposalItem devolve o que o validator descreve", async () => {
    const s = await seedOrg();
    const p = await seedAppt(s, "pending_approval", at(9));
    const r = await t.mutation(internal.schedulingJobs.internalExpireProposalItem, { organizationId: s.organizationId, appointmentId: p, now: NOW });
    assertMatchesReturns(r, jobs.internalExpireProposalItem);
    expect(r).toEqual({ expired: true, professionalIds: [] });
    const again = await t.mutation(internal.schedulingJobs.internalExpireProposalItem, { organizationId: s.organizationId, appointmentId: p, now: NOW });
    expect(again).toEqual({ expired: false, professionalIds: [] }); // idempotente
  });
});

describe("desfecho registrado limpa a marca (porta)", () => {
  const asAdmin = (s: Seed) => t.withIdentity({ subject: `${s.admin.userId}|s1` });

  test.each(["completed", "no_show"] as const)("setAppointmentStatus %s", async (to) => {
    const s = await seedOrg();
    const id = await seedAppt(s, "confirmed", at(10));
    await runTick();
    expect((await getAppt(id))!.outcomePendingSince).toBe(NOW);
    await asAdmin(s).mutation(api.schedulingMutations.setAppointmentStatus, { organizationId: s.organizationId, appointmentId: id, to });
    const after = await getAppt(id);
    expect(after!.status).toBe(to);
    expect(after!.outcomePendingSince).toBeUndefined();
    await runTick();
    expect((await getAppt(id))!.outcomePendingSince).toBeUndefined(); // não volta: status já não espera desfecho
  });

  test("cancelAppointment", async () => {
    const s = await seedOrg();
    const id = await seedAppt(s, "confirmed", at(10));
    await runTick();
    await asAdmin(s).mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.organizationId, appointmentId: id });
    const after = await getAppt(id);
    expect(after!.status).toBe("cancelled");
    expect(after!.outcomePendingSince).toBeUndefined();
    expect(await allocCount(id)).toBe(0);
  });
});

describe("aviso diário agrupado", () => {
  test("um por org por dia local, só para quem pode agir, com a contagem de ontem", async () => {
    const s = await seedOrg();
    await seedAppt(s, "confirmed", at(10));
    await seedAppt(s, "scheduled", at(14));
    await seedAppt(s, "checked_in", at(9));
    await seedAppt(s, "confirmed", at(10, 0, 13)); // 3 dias atrás: está na fila, não no aviso de ontem

    // 07:30 locais: antes da hora configurada (8h) só marca
    vi.setSystemTime(Date.UTC(2026, 5, 16, 10, 30));
    await runTick();
    expect(await notices(s.admin.memberId)).toHaveLength(0);

    // 08:30: avisa
    vi.setSystemTime(NOW);
    await runTick();
    const adminNotices = await notices(s.admin.memberId);
    expect(adminNotices).toHaveLength(1);
    expect(adminNotices[0].type).toBe("appointment_no_outcome");
    expect(adminNotices[0].title).toBe("3 atendimentos de ontem ainda sem desfecho");
    expect(adminNotices[0].data).toMatchObject({ localDate: "2026-06-15", count: 3 });
    expect(adminNotices[0].coalesceKey).toBeUndefined(); // sem agrupamento: o carimbo diário é a idempotência
    expect(await notices(s.agent.memberId)).toHaveLength(1); // agente tem agenda:edit por padrão
    for (const m of [s.viewAll, s.none, s.removed, s.pending]) expect(await notices(m.memberId)).toHaveLength(0);
    expect(await notices(s.ai)).toHaveLength(0);

    // mesmo dia local, outras execuções: nada novo
    vi.setSystemTime(Date.UTC(2026, 5, 16, 18, 0));
    await runTick();
    vi.setSystemTime(Date.UTC(2026, 5, 16, 22, 0));
    await runTick();
    expect(await notices(s.admin.memberId)).toHaveLength(1);
    expect(await stampOf(s)).toBe("2026-06-16");
  });

  test("N = 0: nenhuma notificação (e o dia fica carimbado)", async () => {
    const s = await seedOrg();
    await seedAppt(s, "completed", at(10));
    await runTick();
    expect(await t.run((ctx) => ctx.db.query("notifications").collect())).toEqual([]);
    expect(await stampOf(s)).toBe("2026-06-16");
  });

  test("dia seguinte avisa de novo (fuso da org: virou o dia local)", async () => {
    const s = await seedOrg();
    await seedAppt(s, "confirmed", at(10));
    await runTick();
    expect(await notices(s.admin.memberId)).toHaveLength(1);
    // 02:00 UTC de 17/06 ainda é 16/06 em São Paulo (23:00): mesmo dia local, sem novo aviso
    vi.setSystemTime(Date.UTC(2026, 5, 17, 2, 0));
    await runTick();
    expect(await notices(s.admin.memberId)).toHaveLength(1);
    // 17/06 08:30 local: ontem (16/06) tem um pendente
    await seedAppt(s, "scheduled", at(10, 0, 16), at(11, 0, 16));
    vi.setSystemTime(Date.UTC(2026, 5, 17, 11, 30));
    await runTick();
    const list = await notices(s.admin.memberId);
    expect(list).toHaveLength(2);
    expect(list.map((n) => n.title).sort()).toEqual(["1 atendimento de ontem ainda sem desfecho", "1 atendimento de ontem ainda sem desfecho"]);
  });

  test("hora configurável e preferência do membro", async () => {
    const s = await seedOrg({ settings: { outcome: { noticeHour: 10 } } });
    await seedAppt(s, "confirmed", at(10));
    await t.run((ctx) =>
      ctx.db.insert("notificationPreferences", {
        organizationId: s.organizationId, teamMemberId: s.agent.memberId, ...PREF_DEFAULTS, agendaActivity: false, createdAt: Date.now(), updatedAt: Date.now(),
      } as never),
    );
    await runTick(); // 08:30 < 10h
    expect(await notices(s.admin.memberId)).toHaveLength(0);
    vi.setSystemTime(Date.UTC(2026, 5, 16, 13, 5)); // 10:05 locais
    await runTick();
    expect(await notices(s.admin.memberId)).toHaveLength(1);
    expect(await notices(s.agent.memberId)).toHaveLength(0); // desligou o tipo
  });

  test("org quieta e plano em modo leitura não recebem aviso (a marca continua)", async () => {
    const quiet = await seedOrg({ billing: { status: "active", plan: "profissional", quiet: true, updatedAt: NOW } as Doc<"organizations">["billing"] });
    const ro = await seedOrg({ billing: { status: "read_only", plan: "profissional", updatedAt: NOW } as Doc<"organizations">["billing"] });
    const qa = await seedAppt(quiet, "confirmed", at(10));
    const ra = await seedAppt(ro, "confirmed", at(10));
    await runTick();
    expect((await getAppt(qa))!.outcomePendingSince).toBe(NOW);
    expect((await getAppt(ra))!.outcomePendingSince).toBe(NOW);
    expect(await t.run((ctx) => ctx.db.query("notifications").collect())).toEqual([]);
  });

  test("isolamento: cada org avisa só os seus membros e conta só os seus agendamentos", async () => {
    const a = await seedOrg();
    const b = await seedOrg();
    await seedAppt(a, "confirmed", at(10));
    await seedAppt(b, "confirmed", at(10));
    await seedAppt(b, "scheduled", at(11));
    await runTick();
    expect((await notices(a.admin.memberId))[0].title).toBe("1 atendimento de ontem ainda sem desfecho");
    expect((await notices(b.admin.memberId))[0].title).toBe("2 atendimentos de ontem ainda sem desfecho");
    expect(await t.run((ctx) => ctx.db.query("notifications").collect())).toHaveLength(4);
  });

  test("internalOutcomePendingNotice devolve exatamente as chaves do validator", async () => {
    const s = await seedOrg();
    await seedAppt(s, "confirmed", at(10));
    await t.mutation(internal.schedulingJobs.internalOutcomePendingOrg, { organizationId: s.organizationId, now: NOW });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const again = await t.mutation(internal.schedulingJobs.internalOutcomePendingNotice, { organizationId: s.organizationId, now: NOW });
    expect(Object.keys(again).sort()).toEqual(["count", "notified", "skipped"]);
    expect(again.skipped).toBe(true); // o aviso do dia já saiu pela cadeia
  });
});

describe("custo e janelas", () => {
  test("o tick só agenda orgs com o módulo ligado (índice aninhado); zero orgs = nada agendado", async () => {
    const off = await seedOrg({ scheduling: false });
    await seedAppt(off, "confirmed", at(10));
    await t.mutation(internal.schedulingJobs.internalOutcomePendingTick, {});
    expect(await scheduledNames()).toEqual([]);
    const on = await seedOrg();
    await t.mutation(internal.schedulingJobs.internalOutcomePendingTick, {});
    expect(await scheduledNames()).toEqual(["schedulingJobs:internalOutcomePendingOrg"]);
    void on;
  });

  test("passada horária olha só 1 dia atrás da folga; a de 14 dias roda junto do aviso", async () => {
    const s = await seedOrg();
    const old = await seedAppt(s, "confirmed", at(10, 0, 12)); // 4 dias atrás, nunca marcado
    const yesterday = await seedAppt(s, "confirmed", at(10));
    vi.setSystemTime(Date.UTC(2026, 5, 16, 10, 30)); // 07:30 locais: antes do aviso
    await runTick();
    expect((await getAppt(yesterday))!.outcomePendingSince).toBeDefined();
    expect((await getAppt(old))!.outcomePendingSince).toBeUndefined();
    vi.setSystemTime(NOW); // 08:30: passada diária
    await runTick();
    expect((await getAppt(old))!.outcomePendingSince).toBe(NOW);
  });

  test("mudança de fuso para um dia local anterior não gera segundo aviso", async () => {
    const s = await seedOrg();
    await seedAppt(s, "confirmed", at(10));
    await runTick();
    expect(await notices(s.admin.memberId)).toHaveLength(1);
    expect(await stampOf(s)).toBe("2026-06-16");
    // O fuso passa a Honolulu (UTC-10) e o relógio local da org volta para 15/06 19:00: carimbo (16/06) >= hoje.
    await t.run(async (ctx) => {
      const org = await ctx.db.get(s.organizationId);
      await ctx.db.patch(s.organizationId, { settings: { ...org!.settings, timezone: "Pacific/Honolulu" } });
    });
    await seedAppt(s, "confirmed", Date.UTC(2026, 5, 14, 15, 0), Date.UTC(2026, 5, 14, 16, 0), { outcomePendingSince: NOW }); // ontem em Honolulu
    vi.setSystemTime(Date.UTC(2026, 5, 16, 5, 0));
    await runTick();
    expect(await notices(s.admin.memberId)).toHaveLength(1);
    // Dia local seguinte de verdade (17/06 08:30 em Honolulu): avisa de novo.
    await seedAppt(s, "scheduled", Date.UTC(2026, 5, 16, 20, 0), Date.UTC(2026, 5, 16, 21, 0), { outcomePendingSince: NOW });
    vi.setSystemTime(Date.UTC(2026, 5, 17, 18, 30));
    await runTick();
    expect(await notices(s.admin.memberId)).toHaveLength(2);
  });

  test("org de demonstração: o aviso não vai ao Telegram; org normal vai", async () => {
    const mk = async (demo: boolean) => {
      const s = await seedOrg();
      await t.run(async (ctx) => {
        const org = await ctx.db.get(s.organizationId);
        await ctx.db.patch(s.organizationId, { settings: { ...org!.settings, ...(demo ? { demoMode: true } : {}), modules: { scheduling: true, telegram: true } } });
        const now = Date.now();
        await ctx.db.insert("telegramLinks", {
          organizationId: s.organizationId, teamMemberId: s.admin.memberId, userId: s.admin.userId, chatId: 1, telegramUserId: 1, status: "active",
          prefs: { relayAssignedConversations: true, mediaInbound: true },
          assistant: { mode: "suggest", suggestOnEvents: false, autoSendDelaySeconds: 15, autoAllowed: { instructAi: true, createTask: true, moveStage: true, acceptHandoff: true, replyCustomer: false } },
          reports: { enabled: false, morningHour: 8, eveningHour: 18 }, linkedAt: now, lastSeenAt: now,
        } as never);
      });
      await seedAppt(s, "confirmed", at(10), at(11), { outcomePendingSince: NOW - HOUR });
      await t.mutation(internal.schedulingJobs.internalOutcomePendingNotice, { organizationId: s.organizationId, now: NOW });
      return s;
    };
    const demo = await mk(true);
    expect(await notices(demo.admin.memberId)).toHaveLength(1); // sino sim
    expect(await scheduledNames()).not.toContain("telegram:internalDeliverNotification");
    await mk(false);
    expect(await scheduledNames()).toContain("telegram:internalDeliverNotification");
  });
});

describe("configuração: folga e hora do aviso", () => {
  const asAdmin = (s: Seed) => t.withIdentity({ subject: `${s.admin.userId}|s1` });
  const update = (s: Seed, patch: Record<string, unknown>) =>
    asAdmin(s).mutation(api.schedulingConfig.updateSettings, { organizationId: s.organizationId, patch } as never);

  test("valida limites, grava e devolve na leitura; salvar outro grupo preserva `outcome`", async () => {
    const s = await seedOrg();
    await expect(update(s, { outcome: { graceMin: 29 } })).rejects.toThrow(/entre 30 e 720/);
    await expect(update(s, { outcome: { graceMin: 721 } })).rejects.toThrow(/entre 30 e 720/);
    await expect(update(s, { outcome: { noticeHour: 24 } })).rejects.toThrow(/entre 0 e 23/);
    await expect(update(s, { outcome: { noticeHour: 7.5 } })).rejects.toThrow(/entre 0 e 23/);
    await update(s, { outcome: { graceMin: 180, noticeHour: 9 } });
    await update(s, { gridMinutes: 15 }); // o replace do salvamento não pode apagar `outcome`
    const doc = await t.run((ctx) => ctx.db.query("schedSettings").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).first());
    expect(doc!.outcome).toEqual({ graceMin: 180, noticeHour: 9 });
    const cfg = await asAdmin(s).query(api.schedulingConfig.getConfig, { organizationId: s.organizationId, closuresFrom: "2026-01-01" });
    assertMatchesReturns(cfg, config.getConfig);
    expect(cfg!.settings.outcome).toEqual({ graceMin: 180, noticeHour: 9 });
    await update(s, { outcome: { graceMin: null } }); // volta ao padrão
    const doc2 = await t.run((ctx) => ctx.db.query("schedSettings").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).first());
    expect(doc2!.outcome).toEqual({ noticeHour: 9 });
  });

  test("resolveSchedSettings limita valores fora da faixa gravados direto", () => {
    const base = { outcome: { graceMin: 5, noticeHour: 99 } } as Doc<"schedSettings">;
    expect(resolveSchedSettings(base).outcome).toEqual({ graceMin: 30, noticeHour: 23 });
    expect(resolveSchedSettings({ outcome: { graceMin: 9999 } } as Doc<"schedSettings">).outcome.graceMin).toBe(720);
    expect(resolveSchedSettings(null).outcome).toEqual({ graceMin: 120, noticeHour: 8 });
  });
});


// ---------------------------------------------------------------------------
// Melhorias B2: prazo do pedido sem resposta (`schedSettings.approval.holdHours`)
// ---------------------------------------------------------------------------

describe("prazo do pedido sem resposta (approval.holdHours)", () => {
  /** Passadas HORÁRIAS: o aviso diário (hora 23) não chega; só o prazo vence propostas. */
  const hold = (hours?: number) => ({ outcome: { noticeHour: 23 }, ...(hours !== undefined ? { approval: { holdHours: hours } } : {}) });
  /** Pedido criado em NOW (ter 16/06 08:30 SP) para quinta 18/06 10:00, com a alocação da sala. */
  async function seedHeld(s: Seed, startTime = at(10, 0, 18), extra: Partial<Doc<"schedAppointments">> = {}) {
    const id = await seedAppt(s, "pending_approval", startTime, startTime + HOUR, { createdAt: NOW, statusChangedAt: NOW, localDate: "2026-06-18", ...extra });
    await t.run((ctx) =>
      ctx.db.insert("schedAllocations", {
        organizationId: s.organizationId, appointmentId: id, resourceId: s.resourceId, role: "Sala",
        blockStart: startTime, blockEnd: startTime + HOUR, coreStart: startTime, coreEnd: startTime + HOUR, units: 1,
      }),
    );
    return id;
  }
  const expiredNotices = async (memberId: Id<"teamMembers">) =>
    (await notices(memberId)).filter((n) => n.type === "appointment_pending_approval" && n.data?.reason === "proposals_expired");
  const LATER = NOW + DAY + 2 * HOUR; // 25 h depois, 10:30 do dia seguinte (antes da hora 23 do aviso diário): passada horária

  test("sem prazo configurado: nada vence antes do horário (comportamento de antes) e não há leitura nem continuação a mais", async () => {
    const s = await seedOrg({ settings: hold() });
    const p = await seedHeld(s);
    await orgRun(s, LATER);
    await orgRun(s, NOW + 2 * DAY + 2 * HOUR);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await getAppt(p))!.needsAttention).toBeUndefined();
    expect(await allocCount(p)).toBe(1);
    expect(await expiredNotices(s.admin.memberId)).toHaveLength(0);
    expect(await scheduledRuns()).toHaveLength(0);
    expect(resolveSchedSettings(null).approval.holdHours).toBeUndefined();
    expect(resolveSchedSettings({ approval: { holdHours: 0 } } as Doc<"schedSettings">).approval.holdHours).toBeUndefined();
    expect(resolveSchedSettings({ approval: { holdHours: 999 } } as Doc<"schedSettings">).approval.holdHours).toBe(168);
  });

  test("dentro do prazo fica intacto; esgotado vence pelo núcleo (sem cancelar), solta a vaga e audita com o motivo", async () => {
    const s = await seedOrg({ settings: hold(24) });
    const p = await seedHeld(s);
    await orgRun(s, NOW + 23 * HOUR);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await getAppt(p))!.needsAttention).toBeUndefined();
    expect(await allocCount(p)).toBe(1);

    await orgRun(s, LATER);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const e = (await getAppt(p))!;
    expect(e.status).toBe("pending_approval"); // NÃO cancela
    expect(e.needsAttention).toEqual({ code: "proposal_expired", at: LATER });
    expect(e.resources.every((r) => !r.allocated)).toBe(true);
    expect(await allocCount(p)).toBe(0);
    const audits = (await t.run((ctx) => ctx.db.query("auditLogs").collect())).filter((a) => a.entityId === p && a.metadata?.proposalExpired === true);
    expect(audits).toHaveLength(1);
    expect(audits[0].metadata).toMatchObject({ expiredReason: "hold_expired", holdHours: 24, statusChange: false });
    expect(audits[0].description).toMatch(/prazo de resposta esgotado/);
  });

  test("ligar o prazo NÃO vence em massa os pedidos antigos: conta de max(pedido, ligou); mudar só as horas não recarimba", async () => {
    const s = await seedOrg({ settings: { outcome: { noticeHour: 23 } } });
    const start = at(10, 0, 25); // quinta 25/06, bem no futuro
    const old = await seedHeld(s, start, { localDate: "2026-06-25" }); // pedido de NOW, aguardando há 3 dias quando o prazo liga
    const update = (patch: Record<string, unknown>) =>
      t.withIdentity({ subject: `${s.admin.userId}|s1` }).mutation(api.schedulingConfig.updateSettings, { organizationId: s.organizationId, patch } as never);
    const ON = NOW + 3 * DAY;
    vi.setSystemTime(ON);
    await update({ approval: { holdHours: 24 } });
    const doc = await t.run((ctx) => ctx.db.query("schedSettings").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).first());
    expect(doc!.approval).toEqual({ holdHours: 24, holdFrom: ON });

    await orgRun(s, ON + HOUR); // passada seguinte: o pedido tem 3 dias, mas o prazo só conta desde que ligou
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await getAppt(old))!.needsAttention).toBeUndefined();
    expect(await allocCount(old)).toBe(1);

    vi.setSystemTime(ON + 2 * HOUR);
    await update({ approval: { holdHours: 30 } }); // já ligado: só muda as horas, o carimbo fica
    await update({ approval: { holdHours: 24 } });
    const doc2 = await t.run((ctx) => ctx.db.query("schedSettings").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).first());
    expect(doc2!.approval).toEqual({ holdHours: 24, holdFrom: ON });

    await orgRun(s, ON + 23 * HOUR);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await getAppt(old))!.needsAttention).toBeUndefined();
    await orgRun(s, ON + 24 * HOUR); // 24 h depois de ligar: vence pelo prazo
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await getAppt(old))!.needsAttention).toMatchObject({ code: "proposal_expired" });
    expect(await allocCount(old)).toBe(0);

    // Desligar e ligar de novo recarimba (nova transição desligado->ligado).
    vi.setSystemTime(ON + 30 * HOUR);
    await update({ approval: { holdHours: null } });
    await update({ approval: { holdHours: 12 } });
    const doc3 = await t.run((ctx) => ctx.db.query("schedSettings").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).first());
    expect(doc3!.approval).toEqual({ holdHours: 12, holdFrom: ON + 30 * HOUR });
  });

  test("o horário que passou segue com o motivo start_passed (diária), mesmo com prazo, e também avisa", async () => {
    const s = await seedOrg({ settings: { approval: { holdHours: 168 } } });
    const p = await seedAppt(s, "pending_approval", at(7), at(8), { createdAt: NOW - 3 * HOUR, statusChangedAt: NOW - 3 * HOUR });
    await orgRun(s); // diária (08:30, hora do aviso padrão 8)
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const audit = (await t.run((ctx) => ctx.db.query("auditLogs").collect())).find((a) => a.entityId === p && a.metadata?.proposalExpired === true);
    expect(audit!.metadata).toMatchObject({ expiredReason: "start_passed" });
    expect(await expiredNotices(s.admin.memberId)).toHaveLength(1);
  });

  test("aviso: UM por passada, com a contagem, para o profissional e quem tem agenda:edit", async () => {
    const s = await seedOrg({ settings: hold(24) });
    await t.run((ctx) => ctx.db.patch(s.resourceId, { kind: "person", teamMemberId: s.viewAll.memberId }));
    const ids = [await seedHeld(s), await seedHeld(s, at(11, 0, 18)), await seedHeld(s, at(12, 0, 18))];
    await orgRun(s, LATER);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    for (const id of ids) expect((await getAppt(id))!.needsAttention?.code).toBe("proposal_expired");
    for (const m of [s.admin, s.agent]) {
      const n = await expiredNotices(m.memberId);
      expect(n).toHaveLength(1);
      expect(n[0].title).toBe("3 pedidos de horário venceram sem resposta");
      expect(n[0].data).toMatchObject({ reason: "proposals_expired", expiredCount: 3 });
    }
    // O profissional que não edita a agenda não recebe a contagem da org.
    const pro = await expiredNotices(s.viewAll.memberId);
    expect(pro).toHaveLength(1);
    expect(pro[0].title).toBe("Seus pedidos de horário venceram sem resposta");
    expect(pro[0].data?.expiredCount).toBeUndefined();
    for (const m of [s.none, s.removed, s.pending]) expect(await expiredNotices(m.memberId)).toHaveLength(0);
    expect(await expiredNotices(s.ai)).toHaveLength(0);
    // Idempotência: rodar de novo não vence nem avisa outra vez.
    const before = (await getAppt(ids[0]))!.updatedAt;
    await orgRun(s, LATER + HOUR);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await getAppt(ids[0]))!.updatedAt).toBe(before);
    expect(await expiredNotices(s.admin.memberId)).toHaveLength(1);
  });

  test("o aviso é do tipo do pedido para aprovar: flag `agendaApproval` (canais externos) e sino acionável", () => {
    expect(PREFERENCE_FLAG.appointment_pending_approval).toBe("agendaApproval");
    expect(ACTIONABLE_TYPES).toContain("appointment_pending_approval");
  });

  test("o prazo conta da última mudança para pendente (o Desfazer da aprovação reinicia), não só da criação", async () => {
    const s = await seedOrg({ settings: hold(24) });
    const p = await seedHeld(s, at(10, 0, 18), { createdAt: NOW - 3 * DAY, statusChangedAt: NOW + 20 * HOUR });
    await orgRun(s, LATER); // só 5 h desde a última mudança
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await getAppt(p))!.needsAttention).toBeUndefined();
    await orgRun(s, NOW + 45 * HOUR + 60_000);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await getAppt(p))!.needsAttention?.code).toBe("proposal_expired");
  });

  test("mais de uma página: continuação em série, cada um vence uma vez e UM aviso com o total", async () => {
    const s = await seedOrg({ settings: hold(24) });
    const ids: Id<"schedAppointments">[] = [];
    for (let i = 0; i < 102; i++) {
      const start = at(10, 0, 18) + i * 60_000;
      ids.push(await seedAppt(s, "pending_approval", start, start + HOUR, { createdAt: NOW, statusChangedAt: NOW }));
    }
    await orgRun(s, LATER);
    expect((await scheduledRuns())[0].run).toMatchObject({ statusIndex: 3, cursor: null, overflow: [], holdHours: 24, expired: 100 });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    for (const id of ids) expect((await getAppt(id))!.needsAttention).toEqual({ code: "proposal_expired", at: LATER });
    const n = await expiredNotices(s.admin.memberId);
    expect(n).toHaveLength(1);
    expect(n[0].data).toMatchObject({ expiredCount: 102 });
  });

  test("falha por item isolada: as escritas parciais do que lança desfazem, os outros vencem e o aviso conta só os vencidos", async () => {
    const s = await seedOrg({ settings: hold(24) });
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const bad = await seedHeld(s);
    const ok = await seedHeld(s, at(11, 0, 18));
    failing.expire.add(bad);
    await orgRun(s, LATER);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await getAppt(ok))!.needsAttention?.code).toBe("proposal_expired");
    expect((await getAppt(bad))!.needsAttention).toBeUndefined();
    expect(await allocCount(bad)).toBe(1);
    expect(err.mock.calls.map((x) => String(x[0])).some((m) => m.includes("status=pending_hold") && m.includes("failed=1/2"))).toBe(true);
    const n = await expiredNotices(s.admin.memberId);
    expect(n).toHaveLength(1);
    expect(n[0].data).toMatchObject({ expiredCount: 1 });
    // A próxima passada tenta de novo o que falhou.
    failing.expire.clear();
    await orgRun(s, LATER + HOUR);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await getAppt(bad))!.needsAttention?.code).toBe("proposal_expired");
    err.mockRestore();
  });

  test("agendamento ativo e pedido de outra org não são tocados", async () => {
    const s = await seedOrg({ settings: hold(24) });
    const other = await seedOrg({ settings: hold(24) });
    const active = await seedAppt(s, "scheduled", at(10, 0, 18), at(11, 0, 18), { createdAt: NOW - 5 * DAY });
    const foreign = await seedHeld(other);
    await orgRun(s, LATER);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await getAppt(active))!.needsAttention).toBeUndefined();
    expect((await getAppt(foreign))!.needsAttention).toBeUndefined();
  });

  test("internalExpiredProposalsNotice devolve o que o validator descreve e respeita o módulo", async () => {
    const s = await seedOrg();
    const sent = await t.mutation(internal.schedulingJobs.internalExpiredProposalsNotice, { organizationId: s.organizationId, count: 2, professionalIds: [] });
    assertMatchesReturns(sent, jobs.internalExpiredProposalsNotice);
    expect(sent).toBe(2); // admin + agente
    const off = await seedOrg({ scheduling: false });
    expect(await t.mutation(internal.schedulingJobs.internalExpiredProposalsNotice, { organizationId: off.organizationId, count: 2, professionalIds: [] })).toBe(0);
  });
});

describe("configuração: prazo do pedido sem resposta", () => {
  const asAdmin = (s: Seed) => t.withIdentity({ subject: `${s.admin.userId}|s1` });
  const update = (s: Seed, patch: Record<string, unknown>) =>
    asAdmin(s).mutation(api.schedulingConfig.updateSettings, { organizationId: s.organizationId, patch } as never);
  const read = (s: Seed) => asAdmin(s).query(api.schedulingConfig.getConfig, { organizationId: s.organizationId, closuresFrom: "2026-01-01" });

  test("valida a faixa, grava, devolve só ao `manage`, `null` volta a 'só quando o horário passar' e outro grupo preserva", async () => {
    const s = await seedOrg();
    await expect(update(s, { approval: { holdHours: 0 } })).rejects.toThrow(/entre 1 e 168/);
    await expect(update(s, { approval: { holdHours: 169 } })).rejects.toThrow(/entre 1 e 168/);
    await expect(update(s, { approval: { holdHours: 1.5 } })).rejects.toThrow(/entre 1 e 168/);
    await update(s, { approval: { holdHours: 24 } });
    await update(s, { gridMinutes: 15 }); // o replace do salvamento não apaga `approval`
    const doc = await t.run((ctx) => ctx.db.query("schedSettings").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).first());
    expect(doc!.approval).toEqual({ holdHours: 24, holdFrom: NOW }); // carimbo da transição desligado->ligado (fica fora da visão)
    const cfg = await read(s);
    assertMatchesReturns(cfg, config.getConfig);
    expect(cfg!.settings.approval).toEqual({ holdHours: 24 });
    await update(s, { approval: { holdHours: null } });
    const cfg2 = await read(s);
    assertMatchesReturns(cfg2, config.getConfig);
    expect(cfg2!.settings.approval).toEqual({});
    // Sem `manage` (agente: edit) não grava.
    await expect(
      t.withIdentity({ subject: `${s.agent.userId}|s1` }).mutation(api.schedulingConfig.updateSettings, { organizationId: s.organizationId, patch: { approval: { holdHours: 5 } } } as never),
    ).rejects.toThrow();
  });
});
