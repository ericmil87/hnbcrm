/// <reference types="vite/client" />
import { convexTest, type TestConvex } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { DEFAULT_PERMISSIONS } from "./lib/permissions";
import { returnsMismatch } from "./lib/returnsParity.test-helper";
import { MIN_COMPLETED_FOR_MEDIAN, MY_TASKS_PER_BUCKET } from "./lib/taskReport";
import { DUE_TASKS_CAP, TASK_REPORT_FORBIDDEN, myTasksReturns, taskPeriodReturns, taskTeamReturns } from "./taskReports";
import { TEAM_DISABLED, TEAM_FORBIDDEN } from "./team";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
type T = TestConvex<typeof schema>;

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** 15/12/2026, 12:00 em São Paulo. O dia local vai de 03:00Z do dia 15 a 03:00Z do dia 16. */
const NOW = Date.UTC(2026, 11, 15, 15, 0);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.stubEnv("REPORTS_V2", "on");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

type Member = { memberId: Id<"teamMembers">; userId: Id<"users"> };
const as = (t: T, m: { userId: Id<"users"> }) => t.withIdentity({ subject: `${m.userId}|s1` });

async function seedOrg(t: T, name = "Clínica Exemplo") {
  return await t.run((ctx) =>
    ctx.db.insert("organizations", {
      name,
      slug: name.toLowerCase().replace(/\W+/g, "-"),
      settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
      createdAt: 0,
      updatedAt: 0,
    }),
  );
}
async function addMember(
  t: T,
  organizationId: Id<"organizations">,
  name: string,
  role: Doc<"teamMembers">["role"],
  extra: Partial<Doc<"teamMembers">> = {},
): Promise<Member> {
  return await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", { email: `${name.toLowerCase()}@example.test` });
    const memberId = await ctx.db.insert("teamMembers", {
      organizationId, userId, name, role, type: role === "ai" ? "ai" : "human", status: "active", createdAt: 0, updatedAt: 0, ...extra,
    });
    return { userId, memberId };
  });
}
/** Tarefa aberta, sem prazo e sem responsável; `extra` põe o que o caso precisa. Criada no instante do relógio do teste. */
const addTask = (t: T, organizationId: Id<"organizations">, by: Member, extra: Partial<Doc<"tasks">> = {}) =>
  t.run((ctx) =>
    ctx.db.insert("tasks", {
      organizationId, title: "Ligar para o cliente", type: "task", status: "pending", priority: "medium",
      createdBy: by.memberId, createdAt: Date.now(), updatedAt: Date.now(), ...extra,
    }),
  );

async function seedTeam(t: T) {
  const organizationId = await seedOrg(t);
  const ana = await addMember(t, organizationId, "Ana", "admin");
  const bruno = await addMember(t, organizationId, "Bruno", "agent");
  const carla = await addMember(t, organizationId, "Carla", "agent");
  const robo = await addMember(t, organizationId, "Assistente", "ai");
  const saiu = await addMember(t, organizationId, "Zeca", "agent", { removedAt: 1 });
  return { organizationId, ana, bruno, carla, robo, saiu };
}

describe("taskReports: acesso", () => {
  test("com REPORTS_V2 desligada, tudo recusa", async () => {
    const t = convexTest(schema, modules);
    const s = await seedTeam(t);
    vi.stubEnv("REPORTS_V2", "");
    const org = { organizationId: s.organizationId };
    await expect(as(t, s.ana).query(api.taskReports.getMine, { ...org, now: NOW })).rejects.toThrow(TEAM_DISABLED);
    await expect(as(t, s.ana).query(api.taskReports.getTeam, { ...org, now: NOW })).rejects.toThrow(TEAM_DISABLED);
    await expect(as(t, s.ana).query(api.taskReports.getPeriod, { ...org, fromDay: "2026-12-09", toDay: "2026-12-15" })).rejects.toThrow(TEAM_DISABLED);
    await expect(
      t.query(internal.taskReports.internalGetTaskReport, { ...org, actorMemberId: s.ana.memberId, keyReportsFull: true, view: "tasks", now: NOW }),
    ).rejects.toThrow(TEAM_DISABLED);
  });

  test("a equipe é só de quem vê a equipe; `now` fora do minuto cheio é recusado; sem `tasks` não lê", async () => {
    const t = convexTest(schema, modules);
    const s = await seedTeam(t);
    const org = { organizationId: s.organizationId };
    await expect(as(t, s.bruno).query(api.taskReports.getTeam, { ...org, now: NOW })).rejects.toThrow(TEAM_FORBIDDEN);
    await expect(as(t, s.ana).query(api.taskReports.getTeam, { ...org, now: NOW + 1 })).rejects.toThrow("Horário de referência inválido");
    const semTarefas = await addMember(t, s.organizationId, "Dora", "agent", {
      permissions: { ...DEFAULT_PERMISSIONS.agent, tasks: "none" },
    });
    await expect(as(t, semTarefas).query(api.taskReports.getMine, { ...org, now: NOW })).rejects.toThrow(TASK_REPORT_FORBIDDEN);
    // Quem não é da conta não lê.
    const outra = await seedOrg(t, "Outra Conta");
    const fora = await addMember(t, outra, "Fabio", "admin");
    await expect(as(t, fora).query(api.taskReports.getTeam, { ...org, now: NOW })).rejects.toThrow();
  });
});

describe("taskReports.getTeam", () => {
  test("por pessoa e IA, em ordem alfabética, com sem responsável, quem saiu e o total sem repetir", async () => {
    const t = convexTest(schema, modules);
    const s = await seedTeam(t);
    const { organizationId, ana, bruno, carla, robo, saiu } = s;
    await addTask(t, organizationId, ana, { assignedTo: bruno.memberId, dueDate: NOW - DAY }); // atrasada
    await addTask(t, organizationId, ana, { assignedTo: bruno.memberId, dueDate: NOW - 5 * HOUR }); // 07:00 de hoje: atrasada e de hoje
    await addTask(t, organizationId, ana, { assignedTo: bruno.memberId, dueDate: NOW + 10 * HOUR, status: "in_progress" }); // 22:00 de hoje
    await addTask(t, organizationId, ana, { assignedTo: bruno.memberId, dueDate: NOW + 13 * HOUR }); // 01:00 de amanhã
    await addTask(t, organizationId, ana, { assignedTo: bruno.memberId }); // sem prazo
    await addTask(t, organizationId, ana, { assignedTo: bruno.memberId, dueDate: NOW - DAY, status: "completed", completedAt: NOW - HOUR });
    await addTask(t, organizationId, ana, { assignedTo: bruno.memberId, dueDate: NOW - DAY, status: "cancelled" });
    // Duas pessoas: conta para as duas, uma vez no total.
    await addTask(t, organizationId, ana, { assignedTo: carla.memberId, assigneeIds: [carla.memberId, bruno.memberId], dueDate: NOW - 2 * DAY });
    await addTask(t, organizationId, ana, { assignedTo: robo.memberId, dueDate: NOW - HOUR });
    await addTask(t, organizationId, ana, { assignedTo: saiu.memberId, dueDate: NOW + 3 * DAY });
    await addTask(t, organizationId, ana, { dueDate: NOW - 3 * DAY });
    await addTask(t, organizationId, ana, {});
    // Outra conta não entra.
    const outra = await seedOrg(t, "Outra Conta");
    const fora = await addMember(t, outra, "Fabio", "admin");
    await addTask(t, outra, fora, { assignedTo: fora.memberId, dueDate: NOW - DAY });

    const data = await as(t, ana).query(api.taskReports.getTeam, { organizationId, now: NOW });
    expect(returnsMismatch(taskTeamReturns, data)).toBeNull();
    expect(data.today).toBe("2026-12-15");
    expect(data.rows.map((r) => [r.name, r.type, r.removed, r.open, r.overdue, r.dueToday, r.noDueDate])).toEqual([
      ["Ana", "human", false, 0, 0, 0, 0],
      ["Assistente", "ai", false, 1, 1, 1, 0],
      ["Bruno", "human", false, 6, 3, 2, 1],
      ["Carla", "human", false, 1, 1, 0, 0],
      ["Zeca", "human", true, 1, 0, 0, 0],
    ]);
    expect(data.unassigned).toEqual({ open: 2, overdue: 1, dueToday: 0, noDueDate: 1 });
    expect(data.totals).toEqual({ open: 10, overdue: 5, dueToday: 3, noDueDate: 2 });
    // Ana, Bruno e Carla: a IA e quem saiu ficam fora da mediana.
    expect(data.median).toEqual({ people: 3, open: 1, overdue: 1 });
    expect(data.truncated).toEqual({ due: false, open: false, people: false });
  });

  test("menos de 3 pessoas: sem mediana; quem saiu sem tarefa aberta não aparece", async () => {
    const t = convexTest(schema, modules);
    const organizationId = await seedOrg(t);
    const ana = await addMember(t, organizationId, "Ana", "admin");
    await addMember(t, organizationId, "Bruno", "agent");
    await addMember(t, organizationId, "Assistente", "ai");
    await addMember(t, organizationId, "Zeca", "agent", { removedAt: 1 });
    const data = await as(t, ana).query(api.taskReports.getTeam, { organizationId, now: NOW });
    expect(data.rows.map((r) => r.name)).toEqual(["Ana", "Assistente", "Bruno"]);
    expect(data.median).toBeNull();
  });

  test("mais vencidas do que o teto: avisa o corte e mantém as mais recentes", async () => {
    const t = convexTest(schema, modules);
    const organizationId = await seedOrg(t);
    const ana = await addMember(t, organizationId, "Ana", "admin");
    await t.run(async (ctx) => {
      for (let i = 0; i <= DUE_TASKS_CAP; i++) {
        await ctx.db.insert("tasks", {
          organizationId, title: `Tarefa ${i}`, type: "task", status: "pending", priority: "medium", assignedTo: ana.memberId,
          dueDate: NOW - (i + 1) * HOUR, createdBy: ana.memberId, createdAt: 0, updatedAt: 0,
        });
      }
    });
    const data = await as(t, ana).query(api.taskReports.getTeam, { organizationId, now: NOW });
    expect(data.truncated.due).toBe(true);
    expect(data.totals.overdue).toBe(DUE_TASKS_CAP);
    // A de 1 h atrás (a mais recente) ficou: as 12 de hoje desde as 03:00Z estão todas.
    expect(data.totals.dueToday).toBe(12);
  });
});

describe("taskReports.getMine", () => {
  test("as minhas, inclusive como segunda responsável, em três blocos sem sobreposição", async () => {
    const t = convexTest(schema, modules);
    const { organizationId, ana, bruno, carla } = await seedTeam(t);
    const antiga = await addTask(t, organizationId, ana, { title: "Antiga", assignedTo: bruno.memberId, dueDate: NOW - 3 * DAY });
    const ontem = await addTask(t, organizationId, ana, { title: "Ontem", assignedTo: bruno.memberId, dueDate: NOW - DAY, priority: "urgent" });
    const logo = await addTask(t, organizationId, ana, { title: "Logo", assignedTo: bruno.memberId, dueDate: NOW + HOUR });
    const amanha = await addTask(t, organizationId, ana, { title: "Amanhã", assignedTo: bruno.memberId, dueDate: NOW + DAY, status: "in_progress" });
    const dividida = await addTask(t, organizationId, ana, {
      title: "Dividida", assignedTo: carla.memberId, assigneeIds: [carla.memberId, bruno.memberId], dueDate: NOW + 2 * HOUR,
    });
    await addTask(t, organizationId, ana, { title: "Sem prazo", assignedTo: bruno.memberId });
    await addTask(t, organizationId, ana, { title: "Feita", assignedTo: bruno.memberId, dueDate: NOW - DAY, status: "completed", completedAt: NOW });
    await addTask(t, organizationId, ana, { title: "Da Carla", assignedTo: carla.memberId, dueDate: NOW - DAY });

    const data = await as(t, bruno).query(api.taskReports.getMine, { organizationId, now: NOW });
    expect(returnsMismatch(myTasksReturns, data)).toBeNull();
    expect(data.access).toBe("self");
    expect(data.memberId).toBe(bruno.memberId);
    expect(data.counts).toEqual({ open: 6, overdue: 2, dueToday: 2, noDueDate: 1 });
    // O fuso que separou "hoje" de "próximas" vai junto: a tela escreve a hora nele.
    expect(data).toMatchObject({ today: "2026-12-15", timeZone: "America/Sao_Paulo" });
    expect(data.items.map((i) => [i.taskId, i.bucket])).toEqual([
      [ontem, "overdue"],
      [antiga, "overdue"],
      [logo, "today"],
      [dividida, "today"],
      [amanha, "upcoming"],
    ]);
    expect(data.items[0]).toMatchObject({ title: "Ontem", priority: "urgent", status: "pending", dueDate: NOW - DAY });
    expect(data.truncated).toBe(false);

    // A linha da pessoa na equipe dá os mesmos números.
    const team = await as(t, ana).query(api.taskReports.getTeam, { organizationId, now: NOW });
    const row = team.rows.find((r) => r.memberId === bruno.memberId)!;
    expect({ open: row.open, overdue: row.overdue, dueToday: row.dueToday, noDueDate: row.noDueDate }).toEqual(data.counts);
  });

  test("cada bloco mostra até o limite; o número conta todas", async () => {
    const t = convexTest(schema, modules);
    const { organizationId, ana } = await seedTeam(t);
    for (let i = 0; i < MY_TASKS_PER_BUCKET + 2; i++) await addTask(t, organizationId, ana, { assignedTo: ana.memberId, dueDate: NOW - (i + 1) * DAY });
    const data = await as(t, ana).query(api.taskReports.getMine, { organizationId, now: NOW });
    expect(data.access).toBe("team");
    expect(data.counts.overdue).toBe(MY_TASKS_PER_BUCKET + 2);
    expect(data.items).toHaveLength(MY_TASKS_PER_BUCKET);
  });
});

describe("taskReports.getPeriod", () => {
  const PERIOD = { fromDay: "2026-12-09", toDay: "2026-12-15" };

  async function seedPeriod(t: T) {
    // O `_creationTime` do convex-test só anda para a frente: a conta nasce antes e as tarefas vêm em ordem.
    vi.setSystemTime(Date.UTC(2026, 10, 1));
    const s = await seedTeam(t);
    const { organizationId, ana, bruno, robo } = s;
    const at = (day: number, hourUtc: number) => Date.UTC(2026, 11, day, hourUtc, 0);
    const create = async (createdAt: number, extra: Partial<Doc<"tasks">>) => {
      vi.setSystemTime(createdAt);
      return await addTask(t, organizationId, ana, extra);
    };
    // Antes do período: criada dia 1, concluída dia 10 no prazo (9 dias).
    await create(at(1, 12), { assignedTo: bruno.memberId, status: "completed", completedAt: at(10, 12), dueDate: at(11, 12) });
    // Criada dia 9 às 02:00Z = dia 8 em São Paulo: fora do período. Concluída dia 9 com atraso.
    await create(at(9, 2), { assignedTo: bruno.memberId, status: "completed", completedAt: at(9, 20), dueDate: at(9, 10) });
    // Criadas no período.
    await create(at(10, 12), { assignedTo: bruno.memberId, status: "completed", completedAt: at(10, 14), dueDate: at(10, 14) }); // no prazo, 2 h
    await create(at(10, 13), { assignedTo: robo.memberId, status: "completed", completedAt: at(12, 13) }); // sem prazo, 2 dias
    await create(at(12, 12), { status: "completed", completedAt: at(15, 12), dueDate: at(13, 12) }); // sem responsável, atraso, 3 dias
    await create(at(14, 12), { assignedTo: bruno.memberId }); // aberta
    await create(at(15, 12), { assignedTo: ana.memberId, status: "cancelled" });
    // Concluída depois do período não conta como concluída.
    await create(at(15, 13), { assignedTo: bruno.memberId, status: "completed", completedAt: at(16, 12) });
    vi.setSystemTime(NOW);
    return s;
  }

  test("criadas e concluídas por dia local, prazo, tempo mediano e responsável", async () => {
    const t = convexTest(schema, modules);
    const { organizationId, ana } = await seedPeriod(t);
    const data = await as(t, ana).query(api.taskReports.getPeriod, { organizationId, ...PERIOD });
    expect(returnsMismatch(taskPeriodReturns, data)).toBeNull();
    expect(data.access).toBe("team");
    expect(data.days).toEqual([
      { day: "2026-12-09", created: 0, completed: 1 },
      { day: "2026-12-10", created: 2, completed: 2 },
      { day: "2026-12-11", created: 0, completed: 0 },
      { day: "2026-12-12", created: 1, completed: 1 },
      { day: "2026-12-13", created: 0, completed: 0 },
      { day: "2026-12-14", created: 1, completed: 0 },
      { day: "2026-12-15", created: 2, completed: 1 },
    ]);
    expect(data).toMatchObject({ created: 6, completed: 5, onTime: 2, late: 2, noDueDate: 1 });
    // 2 h, 18 h, 2 dias, 3 dias, 9 dias: a do meio.
    expect(data.completed).toBe(MIN_COMPLETED_FOR_MEDIAN);
    expect(data.medianMs).toBe(2 * DAY);
    expect(data.byKind).toEqual({ human: 3, ai: 1, unassigned: 1 });
    expect(data.truncated).toEqual({ created: false, completed: false });
  });

  test("quem só vê o próprio recebe só as tarefas em que é responsável, sem a divisão por tipo e sem mediana de poucos casos", async () => {
    const t = convexTest(schema, modules);
    const { organizationId, bruno } = await seedPeriod(t);
    const data = await as(t, bruno).query(api.taskReports.getPeriod, { organizationId, ...PERIOD });
    expect(data.access).toBe("self");
    expect(data).toMatchObject({ created: 3, completed: 3, onTime: 2, late: 1, noDueDate: 0, medianMs: null, byKind: null });
  });

  test("período inválido é recusado", async () => {
    const t = convexTest(schema, modules);
    const { organizationId, ana } = await seedTeam(t);
    const q = (fromDay: string, toDay: string) => as(t, ana).query(api.taskReports.getPeriod, { organizationId, fromDay, toDay });
    await expect(q("2026-12-15", "2026-12-09")).rejects.toThrow();
    await expect(q("2026-01-01", "2026-12-15")).rejects.toThrow();
    await expect(q("ontem", "hoje")).rejects.toThrow();
  });
});

describe("taskReports.internalGetTaskReport (REST, MCP e Copiloto)", () => {
  test("gestor recebe a equipe; atendente, as suas; IA só com reports:full no membro e na chave", async () => {
    const t = convexTest(schema, modules);
    const { organizationId, ana, bruno, robo } = await seedTeam(t);
    await addTask(t, organizationId, ana, { assignedTo: bruno.memberId, dueDate: NOW - DAY });
    const call = (actorMemberId: Id<"teamMembers">, keyReportsFull = false) =>
      t.query(internal.taskReports.internalGetTaskReport, { organizationId, actorMemberId, keyReportsFull, view: "tasks", now: NOW });

    expect(await call(ana.memberId)).toEqual(await as(t, ana).query(api.taskReports.getTeam, { organizationId, now: NOW }));
    expect(await call(bruno.memberId)).toEqual(await as(t, bruno).query(api.taskReports.getMine, { organizationId, now: NOW }));
    await expect(call(robo.memberId, true)).rejects.toThrow(TEAM_FORBIDDEN);

    const roboFull = await addMember(t, organizationId, "Analista", "ai", {
      permissions: { ...DEFAULT_PERMISSIONS.ai, reports: "full" },
    });
    await expect(call(roboFull.memberId, false)).rejects.toThrow(TEAM_FORBIDDEN);
    expect((await call(roboFull.memberId, true)).view).toBe("team");

    const period = await t.query(internal.taskReports.internalGetTaskReport, {
      organizationId, actorMemberId: ana.memberId, keyReportsFull: false, view: "tasks_period", now: NOW, fromDay: "2026-12-09", toDay: "2026-12-15",
    });
    expect(period).toEqual(await as(t, ana).query(api.taskReports.getPeriod, { organizationId, fromDay: "2026-12-09", toDay: "2026-12-15" }));
  });
});

describe("taskReports: carteira por responsável", () => {
  test("restrito não recebe, nem em número, tarefa de lead fora da carteira; gestor vê tudo; bate com a tela de Tarefas", async () => {
    vi.setSystemTime(Date.UTC(2026, 11, 10, 12, 0));
    const t = convexTest(schema, modules);
    const s = await seedTeam(t);
    const { organizationId, ana, bruno, carla } = s;
    await t.run((ctx) => ctx.db.patch(organizationId, { settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { memberScope: true } } }));
    const [doBruno, daCarla] = await t.run(async (ctx) => {
      const boardId = await ctx.db.insert("boards", { organizationId, name: "Vendas", color: "#000", isDefault: true, order: 0, createdAt: 0, updatedAt: 0 });
      const stageId = await ctx.db.insert("stages", {
        organizationId, boardId, name: "Novo", color: "#111", order: 0, isClosedWon: false, isClosedLost: false, createdAt: 0, updatedAt: 0,
      });
      const lead = (assignedTo: Id<"teamMembers">) =>
        ctx.db.insert("leads", {
          organizationId, title: "Lead fictício", boardId, stageId, value: 0, currency: "BRL", priority: "medium", temperature: "warm",
          tags: [], customFields: {}, conversationStatus: "new", assignedTo, stageEnteredAt: 0, lastActivityAt: 0, createdAt: 0, updatedAt: 0,
        });
      return [await lead(bruno.memberId), await lead(carla.memberId)];
    });
    vi.setSystemTime(Date.UTC(2026, 11, 12, 12, 0));
    const overdue = { dueDate: NOW - DAY };
    // Da Carla, num lead da Carla: fora da carteira do Bruno.
    await addTask(t, organizationId, ana, { ...overdue, title: "Segredo da Carla", assignedTo: carla.memberId, leadId: daCarla });
    // Da Carla, num lead do Bruno: o lead é dele, a tarefa não.
    await addTask(t, organizationId, ana, { ...overdue, title: "Da Carla no lead do Bruno", assignedTo: carla.memberId, leadId: doBruno });
    // Do Bruno, no lead dele e num lead que passou para a Carla: as duas são dele, na tela de Tarefas também.
    const dele = await addTask(t, organizationId, ana, { ...overdue, title: "Do Bruno", assignedTo: bruno.memberId, leadId: doBruno });
    const deleFora = await addTask(t, organizationId, ana, { ...overdue, title: "Do Bruno em lead da Carla", assignedTo: bruno.memberId, leadId: daCarla });
    // Concluída pela Carla no período, fora da carteira.
    await addTask(t, organizationId, ana, {
      title: "Concluída da Carla", assignedTo: carla.memberId, leadId: daCarla, status: "completed", completedAt: Date.UTC(2026, 11, 13, 12, 0),
    });
    const org = { organizationId };
    const range = { ...org, fromDay: "2026-12-09", toDay: "2026-12-15" };

    const mine = await as(t, bruno).query(api.taskReports.getMine, { ...org, now: NOW });
    expect(mine.counts).toMatchObject({ open: 2, overdue: 2 });
    expect(mine.items.map((i) => i.taskId).sort()).toEqual([dele, deleFora].sort());
    expect(JSON.stringify(mine)).not.toMatch(/Carla no lead|Segredo/);
    // O número é o da lista que a tela de Tarefas mostra a ele com o filtro de responsável.
    const listed: { _id: Id<"tasks">; status: string }[] = await as(t, bruno).query(api.tasks.getTasks, { ...org, assigneeId: bruno.memberId });
    expect(listed.filter((task) => task.status === "pending").map((task) => task._id).sort()).toEqual([dele, deleFora].sort());

    const period = await as(t, bruno).query(api.taskReports.getPeriod, range);
    expect(period).toMatchObject({ access: "self", created: 2, completed: 0, byKind: null });
    await expect(as(t, bruno).query(api.taskReports.getTeam, { ...org, now: NOW })).rejects.toThrow(TEAM_FORBIDDEN);
    // Sem JWT (REST, MCP, Copiloto), a mesma coisa.
    const rest = (view: "tasks" | "tasks_period") =>
      t.query(internal.taskReports.internalGetTaskReport, { ...range, actorMemberId: bruno.memberId, keyReportsFull: true, view, now: NOW });
    expect(await rest("tasks")).toEqual(mine);
    expect(await rest("tasks_period")).toEqual(period);

    // Gestor: a conta inteira, com a carteira ligada.
    const team = await as(t, ana).query(api.taskReports.getTeam, { ...org, now: NOW });
    expect(team.totals).toMatchObject({ open: 4, overdue: 4 });
    expect(team.rows.find((r) => r.memberId === carla.memberId)).toMatchObject({ open: 2, overdue: 2 });
    expect(await as(t, ana).query(api.taskReports.getPeriod, range)).toMatchObject({ access: "team", created: 5, completed: 1 });
  });
});
