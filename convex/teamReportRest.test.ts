/// <reference types="vite/client" />
/**
 * Números da equipe fora da tela: `GET /api/v1/reports/team` e a tool `getTeamReport` do Copiloto. Os dois leem
 * `team.readTeamReport`; aqui se confere que são os MESMOS números e o MESMO acesso das consultas da tela.
 */
import { convexTest, type TestConvex } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { returnsMismatch } from "./lib/returnsParity.test-helper";
import { MODULE_DISABLED_PREFIX } from "./lib/orgModules";
import { DEFAULT_PERMISSIONS } from "./lib/permissions";
import { compactTeamReport, matchMembersByName, TEAM_REPORT_MAX_ROWS, TEAM_REPORT_SCOPE_NOTE } from "./lib/teamCopilotTool";
import { PERIOD_INVALID, PERIOD_REVERSED, PERIOD_TOO_LONG } from "./lib/teamPeriod";
import {
  TEAM_DISABLED,
  TEAM_FORBIDDEN,
  TEAM_MEMBER_IS_AI,
  TEAM_MEMBER_NOT_FOUND,
  teamReportErrorStatus,
  teamReportReturns,
} from "./team";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
type T = TestConvex<typeof schema>;

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 15, 15, 0);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW + 30_000); // a rota arredonda para o minuto
  vi.stubEnv("REPORTS_V2", "on");
  vi.stubEnv("METRICS_ROLLUP", "on");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function seed(t: T) {
  const base = await t.run(async (ctx) => {
    const organizationId = await ctx.db.insert("organizations", {
      name: "Imobiliária Exemplo",
      slug: "exemplo",
      settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
      createdAt: 0,
      updatedAt: 0,
    });
    const otherOrg = await ctx.db.insert("organizations", {
      name: "Outra Empresa", slug: "outra", settings: { timezone: "America/Sao_Paulo", currency: "BRL" }, createdAt: 0, updatedAt: 0,
    });
    const boardId = await ctx.db.insert("boards", { organizationId, name: "Vendas", color: "#000", isDefault: true, order: 0, createdAt: 0, updatedAt: 0 });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Novo", color: "#111", order: 0, isClosedWon: false, isClosedLost: false, createdAt: 0, updatedAt: 0,
    });
    return { organizationId, otherOrg, boardId, stageId };
  });
  const member = (name: string, role: Doc<"teamMembers">["role"], extra: Partial<Doc<"teamMembers">> = {}) =>
    t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", { email: `${name.toLowerCase()}@example.test` });
      const organizationId = extra.organizationId ?? base.organizationId;
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId, name, role, type: role === "ai" ? "ai" : "human", status: "active", createdAt: 0, updatedAt: 0, ...extra,
      });
      const key = `hnb_${name}`;
      await ctx.db.insert("apiKeys", {
        organizationId, teamMemberId: memberId, name, keyHash: await sha256Hex(key), isActive: true, createdAt: NOW,
      });
      return { userId, memberId, key };
    });
  const ana = await member("Ana", "admin");
  const davi = await member("Davi", "agent");
  const eva = await member("Eva", "agent");
  const robo = await member("Robo", "ai");
  const robofull = await member("Robofull", "ai", {
    permissions: {
      leads: "full", contacts: "full", inbox: "full", tasks: "full", reports: "full", team: "view", settings: "none",
      auditLogs: "none", apiKeys: "none", campaigns: "none", agenda: "view_all", catalog: "view",
    },
  });
  const fora = await member("Fora", "admin", { organizationId: base.otherOrg });
  await t.run(async (ctx) => {
    for (const assignedTo of [davi.memberId, davi.memberId, eva.memberId]) {
      await ctx.db.insert("leads", {
        organizationId: base.organizationId, title: "Lead fictício", boardId: base.boardId, stageId: base.stageId, value: 100,
        currency: "BRL", priority: "medium", temperature: "warm", tags: [], customFields: {}, conversationStatus: "new",
        assignedTo, stageEnteredAt: NOW - HOUR, lastActivityAt: NOW - HOUR, createdAt: NOW - HOUR, updatedAt: NOW - HOUR,
      });
    }
  });
  return { ...base, ana, davi, eva, robo, robofull, fora };
}
type Seed = Awaited<ReturnType<typeof seed>>;

async function get(t: T, key: string, query = "") {
  const res = await t.fetch(`/api/v1/reports/team${query}`, { method: "GET", headers: { "X-API-Key": key } });
  return { status: res.status, body: (await res.json()) as any };
}
const PERIOD = "?view=period&from=2026-12-09&to=2026-12-15";
const as = (t: T, m: { userId: Id<"users"> }) => t.withIdentity({ subject: `${m.userId}|s1` });

/** O corpo sem o campo que só a resposta para integração tem: o resto é idêntico à tela. */
const asScreen = ({ notMeasured, ...body }: Record<string, unknown>) => {
  expect(notMeasured).toBeInstanceOf(Array);
  return body;
};
/** Algum dos formatos declarados aceita a resposta. */
const matchesReturns = (body: unknown) => teamReportReturns.some((validator) => returnsMismatch(validator, body) === null);

describe("GET /api/v1/reports/team", () => {
  test("gestor: a equipe agora e no período, iguais às consultas da tela", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const screen = as(t, s.ana);
    const org = { organizationId: s.organizationId, now: NOW };

    const now = await get(t, s.ana.key);
    expect(now.status).toBe(200);
    expect(asScreen(now.body)).toEqual(await screen.query(api.team.getTeamSnapshot, org));
    expect(now.body.totals.open).toBe(3);
    expect(matchesReturns(now.body)).toBe(true);

    const period = await get(t, s.ana.key, PERIOD);
    expect(period.status).toBe(200);
    expect(asScreen(period.body)).toEqual(await screen.query(api.team.getTeamPeriod, { ...org, fromDay: "2026-12-09", toDay: "2026-12-15" }));
    expect(period.body.previous).toBeNull();
    expect(matchesReturns(period.body)).toBe(true);

    const one = await get(t, s.ana.key, `${PERIOD}&memberId=${s.davi.memberId}`);
    expect(asScreen(one.body)).toEqual(
      await screen.query(api.team.getMemberPeriod, { ...org, fromDay: "2026-12-09", toDay: "2026-12-15", memberId: s.davi.memberId }),
    );
    expect(matchesReturns(one.body)).toBe(true);
    for (const body of [now.body, period.body, one.body]) expect(JSON.stringify(body)).not.toContain("@example.test");
  });

  test("atendente: só o próprio dado", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    for (const query of ["", PERIOD, `?memberId=${s.robo.memberId}`, `?memberId=${s.eva.memberId}`, `?memberId=${s.fora.memberId}`, "?memberId=xyz", `${PERIOD}&memberId=${s.eva.memberId}`]) {
      const res = await get(t, s.davi.key, query);
      expect(res.status, query).toBe(403);
      expect(res.body.error, query).toMatch(/Só a gestão|sua própria ficha/);
    }
    const mine = await get(t, s.davi.key, `?memberId=${s.davi.memberId}`);
    expect(mine.status).toBe(200);
    expect(mine.body).toMatchObject({ access: "self", isSelf: true, member: { name: "Davi", open: 2 } });
    expect(JSON.stringify(mine.body)).not.toContain("Eva");
  });

  test("pessoa de outra conta e id inexistente: 404 igual", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const other = await get(t, s.ana.key, `?memberId=${s.fora.memberId}`);
    const junk = await get(t, s.ana.key, "?memberId=xyz");
    expect(other.status).toBe(404);
    expect(junk).toEqual(other);
    for (const query of ["", PERIOD]) {
      const ai = await get(t, s.ana.key, `${query}${query ? "&" : "?"}memberId=${s.robo.memberId}`);
      expect(ai.status, query).toBe(404);
      expect(ai.body.error).toContain("não para a IA");
    }
  });

  test("status da recusa sai das constantes de onde a mensagem nasce", () => {
    for (const [message, status] of [
      [TEAM_MEMBER_IS_AI, 404], [TEAM_MEMBER_NOT_FOUND, 404], [TEAM_DISABLED, 403], [TEAM_FORBIDDEN, 403],
      [`${MODULE_DISABLED_PREFIX}: Relatórios`, 403], [PERIOD_INVALID, 400], [PERIOD_REVERSED, 400], [PERIOD_TOO_LONG, 400], ["boom", 500],
    ] as const) {
      expect(teamReportErrorStatus(`Uncaught ConvexError: ${message}`), message).toBe(status);
    }
  });

  test("motivo de perda escrito à mão: por extenso só com leitura de leads", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("leads", {
        organizationId: s.organizationId, title: "Lead perdido", boardId: s.boardId, stageId: s.stageId, value: 0, currency: "BRL",
        priority: "medium", temperature: "warm", tags: [], customFields: {}, conversationStatus: "closed", assignedTo: s.davi.memberId,
        closedType: "lost", closedAt: NOW - HOUR, closedReason: "achou caro", stageEnteredAt: NOW - HOUR, lastActivityAt: NOW - HOUR,
        createdAt: NOW - HOUR, updatedAt: NOW - HOUR,
      });
    });
    const query = `${PERIOD}&memberId=${s.davi.memberId}`;
    expect((await get(t, s.ana.key, query)).body.current.loss).toMatchObject({ reasons: [{ text: "achou caro", count: 1 }], others: 0 });
    await t.run(async (ctx) => {
      const member = (await ctx.db.get(s.ana.memberId))!;
      const key = (await ctx.db.query("apiKeys").collect()).find((k) => k.teamMemberId === member._id)!;
      await ctx.db.patch(key._id, { permissions: { ...DEFAULT_PERMISSIONS.admin, leads: "none" } });
    });
    const cut = await get(t, s.ana.key, query);
    expect(cut.body.current.loss).toMatchObject({ reasons: [], others: 1 });
    expect(JSON.stringify(cut.body)).not.toContain("achou caro");
  });

  test("IA: só com reports:full", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    expect((await get(t, s.robo.key)).status).toBe(403);
    expect((await get(t, s.robo.key, `?memberId=${s.robo.memberId}`)).status).toBe(403);
    expect((await get(t, s.robofull.key)).status).toBe(200);
    // A chave estreitada para reports:view não herda o full do membro.
    await t.run(async (ctx) => {
      const member = (await ctx.db.get(s.robofull.memberId))!;
      const key = (await ctx.db.query("apiKeys").collect()).find((k) => k.teamMemberId === member._id)!;
      await ctx.db.patch(key._id, { permissions: { ...member.permissions!, reports: "view" } });
    });
    expect((await get(t, s.robofull.key)).status).toBe(403);
  });

  test("tarefas: view=tasks e view=tasks_period iguais aos cartões, com tasks: view_own na chave", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("tasks", {
        organizationId: s.organizationId, title: "Retornar a ligação", type: "task", status: "pending", priority: "medium",
        dueDate: NOW - HOUR, assignedTo: s.davi.memberId, createdBy: s.ana.memberId, createdAt: NOW - HOUR, updatedAt: NOW - HOUR,
      });
    });
    const org = { organizationId: s.organizationId };

    const team = await get(t, s.ana.key, "?view=tasks");
    expect(team.status).toBe(200);
    expect(team.body).toEqual(await as(t, s.ana).query(api.taskReports.getTeam, { ...org, now: NOW }));
    expect(team.body.totals.overdue).toBe(1);
    expect(team.body.rows.find((r: any) => r.memberId === s.robo.memberId)).toMatchObject({ type: "ai", open: 0 });

    const mine = await get(t, s.davi.key, "?view=tasks");
    expect(mine.body).toEqual(await as(t, s.davi).query(api.taskReports.getMine, { ...org, now: NOW }));
    expect(mine.body.view).toBe("mine");

    const period = await get(t, s.ana.key, "?view=tasks_period&from=2026-12-09&to=2026-12-15");
    expect(period.status).toBe(200);
    expect(period.body).toEqual(await as(t, s.ana).query(api.taskReports.getPeriod, { ...org, fromDay: "2026-12-09", toDay: "2026-12-15" }));

    expect((await get(t, s.ana.key, "?view=tasks_period")).status).toBe(400);
    expect((await get(t, s.ana.key, "?view=tasks&from=2026-12-09&to=2026-12-15")).status).toBe(400);
    expect((await get(t, s.ana.key, `?view=tasks&memberId=${s.davi.memberId}`)).status).toBe(400);
    expect((await get(t, s.ana.key, "?view=tasks_period&from=2026-01-01&to=2026-12-15")).status).toBe(400);
    expect((await get(t, s.robo.key, "?view=tasks")).status).toBe(403);
    expect((await get(t, s.fora.key, "?view=tasks")).body.totals.open).toBe(0);

    // Chave de pessoa que age como agente: sem reports:full na chave, só as tarefas do próprio membro.
    const setAna = (patch: Record<string, unknown>) =>
      t.run(async (ctx) => {
        const key = (await ctx.db.query("apiKeys").collect()).find((k) => k.teamMemberId === s.ana.memberId)!;
        await ctx.db.patch(key._id, patch);
      });
    await setAna({ actsAs: "agent", permissions: { ...DEFAULT_PERMISSIONS.admin, reports: "view" } });
    const narrowed = await get(t, s.ana.key, "?view=tasks");
    expect(narrowed.body).toMatchObject({ view: "mine", memberId: s.ana.memberId });
    expect(JSON.stringify(narrowed.body)).not.toMatch(/Davi|Retornar a ligação/);
    const narrowedPeriod = (await get(t, s.ana.key, "?view=tasks_period&from=2026-12-09&to=2026-12-15")).body;
    expect(narrowedPeriod).toMatchObject({ access: "self", byKind: null });
    await setAna({ actsAs: "agent", permissions: DEFAULT_PERMISSIONS.admin });
    expect((await get(t, s.ana.key, "?view=tasks")).body.view).toBe("team");
    await setAna({ actsAs: "person" });

    // Chave estreitada sem tarefas: recusa antes de ler.
    await t.run(async (ctx) => {
      const key = (await ctx.db.query("apiKeys").collect()).find((k) => k.teamMemberId === s.ana.memberId)!;
      await ctx.db.patch(key._id, { permissions: { ...DEFAULT_PERMISSIONS.admin, tasks: "none" } });
    });
    expect((await get(t, s.ana.key, "?view=tasks")).status).toBe(403);
    expect((await get(t, s.ana.key)).status).toBe(200);
    vi.stubEnv("REPORTS_V2", "");
    expect((await get(t, s.davi.key, "?view=tasks")).status).toBe(403);
  });

  test("chave de pessoa que age como agente: equipe só com reports:full na chave; com view, só o próprio dado", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const setKey = (reports: "view" | "full", actsAs: "agent" | "person") =>
      t.run(async (ctx) => {
        const key = (await ctx.db.query("apiKeys").collect()).find((k) => k.teamMemberId === s.ana.memberId)!;
        await ctx.db.patch(key._id, { actsAs, permissions: { ...DEFAULT_PERMISSIONS.admin, reports } });
      });
    await t.run((ctx) =>
      ctx.db.insert("leads", {
        organizationId: s.organizationId, title: "Lead perdido", boardId: s.boardId, stageId: s.stageId, value: 0, currency: "BRL",
        priority: "medium", temperature: "warm", tags: [], customFields: {}, conversationStatus: "closed", assignedTo: s.davi.memberId,
        closedType: "lost", closedAt: NOW - HOUR, closedReason: "achou caro", stageEnteredAt: NOW - HOUR, lastActivityAt: NOW - HOUR,
        createdAt: NOW - HOUR, updatedAt: NOW - HOUR,
      })
    );
    const daviPeriod = `${PERIOD}&memberId=${s.davi.memberId}`;

    await setKey("view", "agent");
    for (const query of ["", PERIOD, `?memberId=${s.davi.memberId}`, daviPeriod]) {
      const res = await get(t, s.ana.key, query);
      expect(res.status, query).toBe(403);
      expect(JSON.stringify(res.body), query).not.toMatch(/achou caro|Davi/);
    }
    const mine = await get(t, s.ana.key, `?memberId=${s.ana.memberId}`);
    expect(mine).toMatchObject({ status: 200, body: { access: "self", isSelf: true, member: { name: "Ana" } } });

    await setKey("full", "agent");
    expect((await get(t, s.ana.key)).body.access).toBe("team");
    expect((await get(t, s.ana.key, daviPeriod)).body.current.loss.reasons).toMatchObject([{ text: "achou caro" }]);

    // A mesma chave como pessoa: a régua é a da tela, `view` basta.
    await setKey("view", "person");
    expect((await get(t, s.ana.key)).status).toBe(200);
  });

  test("notMeasured diz quais campos não foram medidos; com a coleta em dia, nenhum", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const never = (await get(t, s.ana.key, PERIOD)).body;
    expect(never.measuredSince).toMatchObject({ assignments: null, metrics: null });
    expect(never.notMeasured).toEqual(expect.arrayContaining(["received", "firstReply", "messages", "won", "lost"]));
    expect((await get(t, s.ana.key)).body.notMeasured).toEqual(["noFirstReply"]);

    vi.stubEnv("METRICS_MEMBER_ROLLUP", "on");
    vi.stubEnv("LEAD_ASSIGNMENT_LEDGER", "on");
    await t.run(async (ctx) => {
      const leadId = (await ctx.db.query("leads").first())!._id;
      await ctx.db.insert("leadAssignments", {
        organizationId: s.organizationId, leadId, memberId: s.davi.memberId, assignedAt: NOW - 30 * 24 * HOUR, via: "app",
      });
      await ctx.db.insert("metricsMemberDaily", {
        organizationId: s.organizationId, day: "2026-11-15", memberKey: s.davi.memberId, msgsApp: 1, msgsDevice: 0, replyCount: 0,
        replySumMs: 0, replyBuckets: [0, 0, 0, 0, 0, 0, 0], won: 0, lost: 0, updatedAt: 0,
      });
    });
    expect((await get(t, s.ana.key, PERIOD)).body.notMeasured).toEqual([]);
  });

  test("REPORTS_V2 desligada: 403", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    vi.stubEnv("REPORTS_V2", "");
    const res = await get(t, s.ana.key);
    expect(res.status).toBe(403);
    expect(res.body.error).toContain("não estão ligados");
  });

  test("parâmetros inválidos: 400", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    for (const query of [
      "?view=ontem",
      "?view=period",
      "?view=period&from=2026-12-01",
      "?from=2026-12-01&to=2026-12-02",
      "?view=period&from=2026-09-01&to=2026-12-15",
      "?view=period&from=2026-12-15&to=2026-12-01",
      "?view=period&from=15/12/2026&to=2026-12-15",
    ]) {
      expect((await get(t, s.ana.key, query)).status, query).toBe(400);
    }
  });

  test("ficha fora de 7 ou 30 dias sem o módulo Relatórios: 403", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const res = await get(t, s.ana.key, `?view=period&from=2026-12-01&to=2026-12-03&memberId=${s.davi.memberId}`);
    expect(res.status).toBe(403);
    expect(res.body.error).toContain("Módulo não habilitado");
  });
});

describe("Copiloto: getTeamReport", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const run = (t: T, s: Seed, m: { memberId: Id<"teamMembers"> }, args: object): Promise<any> =>
    t.query(internal.copilot.internalRunCopilotReadTool, {
      name: "getTeamReport",
      argsJson: JSON.stringify(args),
      organizationId: s.organizationId,
      memberId: m.memberId,
      now: NOW + 30_000,
    });

  test("gestor vê a equipe e uma pessoa pelo nome; atendente só a si", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const team = await run(t, s, s.ana, {});
    expect(team.report.totals.open).toBe(3);
    expect(team.report.rows.map((r: { name: string }) => r.name)).toContain("Eva");
    expect(team.report.totals.byStage).toEqual([{ stage: "Novo", count: 3 }]);
    expect(JSON.stringify(team)).not.toMatch(/memberId|stageId|"since"/);
    expect((await run(t, s, s.ana, { memberName: "eva" })).report.member.open).toBe(1);
    expect((await run(t, s, s.ana, { view: "period", from: "2026-12-09", to: "2026-12-15" })).report.current.rows).toBeDefined();

    const own = await run(t, s, s.davi, {});
    expect(own.report).toMatchObject({ access: "self", member: { name: "Davi", open: 2 } });
    expect(await run(t, s, s.davi, { memberName: "Eva" })).toEqual(await run(t, s, s.davi, { memberName: "Ninguém" }));
    expect((await run(t, s, s.davi, { memberName: "Eva" })).error).toContain("própria ficha");

    vi.stubEnv("REPORTS_V2", "");
    // Com a env desligada nem o nome é procurado.
    expect((await run(t, s, s.ana, { memberName: "Ninguém" })).error).toContain("não estão ligados");
  });

  test("tarefas: a equipe para a gestão, as próprias para o atendente, sem ids", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("tasks", {
        organizationId: s.organizationId, title: "Retornar a ligação", type: "task", status: "pending", priority: "medium",
        dueDate: NOW - HOUR, assignedTo: s.davi.memberId, createdBy: s.ana.memberId, createdAt: NOW - HOUR, updatedAt: NOW - HOUR,
      });
    });
    const team = await run(t, s, s.ana, { view: "tasks" });
    expect(team.report).toMatchObject({ view: "team", totals: { open: 1, overdue: 1 } });
    expect(team.report.rows.find((r: { name: string }) => r.name === "Davi")).toMatchObject({ type: "human", open: 1, overdue: 1 });
    expect(team.report.rows.find((r: { name: string }) => r.name === "Robo")).toMatchObject({ type: "ai", open: 0 });
    expect(JSON.stringify(team)).not.toMatch(/memberId|taskId/);

    const own = await run(t, s, s.davi, { view: "tasks" });
    expect(own.report).toMatchObject({ view: "mine", counts: { open: 1, overdue: 1 }, items: [{ title: "Retornar a ligação", bucket: "overdue" }] });
    expect(JSON.stringify(own)).not.toMatch(/memberId|taskId/);

    const period = await run(t, s, s.ana, { view: "tasks_period", from: "2026-12-09", to: "2026-12-15" });
    expect(period.report).toMatchObject({ view: "period", fromDay: "2026-12-09", toDay: "2026-12-15", completed: 0 });
    expect((await run(t, s, s.ana, { view: "tasks_period" })).error).toContain("Período inválido");
    expect((await run(t, s, s.ana, { view: "tasks", from: "2026-12-09" })).error).toContain("tasks_period");
    expect((await run(t, s, s.ana, { view: "tasks", memberName: "Davi" })).error).toContain("memberName");
  });

  test("datas sem view viram período; view=now com datas é erro", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const res = await run(t, s, s.ana, { from: "2026-12-09", to: "2026-12-15" });
    expect(res.report.current).toMatchObject({ fromDay: "2026-12-09", toDay: "2026-12-15" });
    expect((await run(t, s, s.ana, { from: "2026-12-09" })).error).toContain("Período inválido");
    expect((await run(t, s, s.ana, { view: "now", to: "2026-12-15" })).error).toContain("view=period");
  });

  test("aviso de quem é restrito fala dos próprios números e da mediana da equipe", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await t.run(async (ctx) => {
      const org = (await ctx.db.get(s.organizationId))!;
      await ctx.db.patch(s.organizationId, { settings: { ...org.settings, modules: { memberScope: true } } });
    });
    expect((await run(t, s, s.davi, {})).escopo).toBe(TEAM_REPORT_SCOPE_NOTE);
    expect(await run(t, s, s.ana, {})).not.toHaveProperty("escopo");
  });

  test("nome: acento, caixa, palavras inteiras, empate e quem saiu", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const add = (name: string, extra: Partial<Doc<"teamMembers">> = {}) =>
      t.run((ctx) =>
        ctx.db.insert("teamMembers", {
          organizationId: s.organizationId, name, role: "agent", type: "human", status: "active", createdAt: 0, updatedAt: 0, ...extra,
        }),
      );
    const joao = await add("João");
    await add("Mariana Souza");
    await add("Bruno Lima");
    await add("Bruno Reis", { status: "inactive" });
    await add("Carla Dias");
    await add("Carla Melo", { role: "manager" });
    await add("Otávio", { removedAt: 1 });
    const name = async (memberName: string, extra: object = {}) => {
      const res = await run(t, s, s.ana, { memberName, ...extra });
      return res.error ?? res.report.member.name;
    };
    expect(await name("JOAO silva")).toBe("João");
    expect(await name("mari")).toBe("Mariana Souza");
    expect(await name("Ana")).toBe("Ana"); // nunca a Mariana
    expect(await name("bruno")).toBe("Bruno Lima");
    expect(await name("Carla")).toContain("Carla Dias (atendente, ativo); Carla Melo (gestor, ativo)");
    expect(await name("Otavio")).toContain("não encontrada");
    expect(await name("Otavio", { includeRemoved: true })).toBe("Otávio");

    // Quem só vê o próprio dado: nome igual ou palavras inteiras.
    const own = async (memberName: string) => (await run(t, s, { memberId: joao }, { memberName })).error ?? "ok";
    expect(await own("joao")).toBe("ok");
    expect(await own("João Silva")).toBe("ok");
    expect(await own("Jo")).toContain("própria ficha");
    expect(matchMembersByName([{ name: "Mariana", status: "active" as const }], "Ana", { prefixes: false })).toEqual([]);
  });

  test("equipe grande: 30 linhas na ordem da tela, sem faixas por pessoa, com o total", () => {
    const reply = { count: 1, buckets: [1, 0, 0, 0, 0, 0, 0] };
    const rows = Array.from({ length: 40 }, (_, i) => ({ kind: "person", name: `P${i}`, received: i, reply }));
    rows.push({ kind: "none", name: "sem", received: 999, reply });
    const out = compactTeamReport({ current: { rows }, totals: { reply } }, NOW) as any;
    expect(out.current.rows).toHaveLength(TEAM_REPORT_MAX_ROWS);
    expect(out.current.rows[0]).toEqual({ kind: "person", name: "P39", received: 39, reply: { count: 1 } });
    expect(out.current.rowsTotal).toBe(41);
    expect(out.current.rowsNote).toContain("30 de 41");
    expect(out.totals.reply.buckets).toHaveLength(7);
  });

  test.each([["on", true], ["", false]])("oferta ao modelo com REPORTS_V2=%j", async (flag, offered) => {
    vi.useRealTimers();
    vi.stubEnv("REPORTS_V2", flag);
    vi.stubEnv("OPENROUTER_API_KEY", "sk-or-FAKE-test-key");
    vi.stubEnv("LLM_PLATFORM_ORDER", "openrouter-only");
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await t.run(async (ctx) => {
      const org = (await ctx.db.get(s.organizationId))!;
      await ctx.db.patch(s.organizationId, {
        settings: {
          ...org.settings,
          aiConfig: { enabled: true, autoAssign: false, handoffThreshold: 0.8, lgpdAck: { acceptedAt: NOW, acceptedBy: s.ana.memberId } },
        },
      });
    });
    let names: string[] = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let moveLead: any;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        moveLead = JSON.parse(String(init?.body)).tools.find((x: any) => x.function.name === "moveLead").function;
        names = (JSON.parse(String(init?.body)).tools as { function: { name: string } }[]).map((x) => x.function.name);
        const frame = { choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] };
        return new Response(`data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
      }),
    );
    const res = await as(t, s.davi).fetch("/api/copilot/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ organizationId: s.organizationId, message: "oi" }),
    });
    await res.text();
    expect(names).toContain("getDashboardStats");
    expect(names.includes("getTeamReport")).toBe(offered);
    expect("lossReasonKey" in moveLead.parameters.properties).toBe(offered);
  });
});
