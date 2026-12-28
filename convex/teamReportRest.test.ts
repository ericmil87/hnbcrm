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
import { memberPeriodReturns, teamPeriodReturns } from "./lib/teamPeriodReturns";
import { teamSnapshotReturns } from "./team";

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

describe("GET /api/v1/reports/team", () => {
  test("gestor: a equipe agora e no período, iguais às consultas da tela", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const screen = as(t, s.ana);
    const org = { organizationId: s.organizationId, now: NOW };

    const now = await get(t, s.ana.key);
    expect(now.status).toBe(200);
    expect(now.body).toEqual(await screen.query(api.team.getTeamSnapshot, org));
    expect(now.body.totals.open).toBe(3);
    expect(returnsMismatch(teamSnapshotReturns, now.body)).toBeNull();

    const period = await get(t, s.ana.key, PERIOD);
    expect(period.status).toBe(200);
    expect(period.body).toEqual(await screen.query(api.team.getTeamPeriod, { ...org, fromDay: "2026-12-09", toDay: "2026-12-15" }));
    expect(period.body.previous).toBeNull();
    expect(returnsMismatch(teamPeriodReturns, period.body)).toBeNull();

    const one = await get(t, s.ana.key, `${PERIOD}&memberId=${s.davi.memberId}`);
    expect(one.body).toEqual(
      await screen.query(api.team.getMemberPeriod, { ...org, fromDay: "2026-12-09", toDay: "2026-12-15", memberId: s.davi.memberId }),
    );
    expect(returnsMismatch(memberPeriodReturns, one.body)).toBeNull();
    for (const body of [now.body, period.body, one.body]) expect(JSON.stringify(body)).not.toContain("@example.test");
  });

  test("atendente: só o próprio dado", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    for (const query of ["", PERIOD, `?memberId=${s.eva.memberId}`, `?memberId=${s.fora.memberId}`, "?memberId=xyz", `${PERIOD}&memberId=${s.eva.memberId}`]) {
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
    expect((await run(t, s, s.ana, {})).error).toContain("não estão ligados");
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
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: RequestInit) => {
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
  });
});
