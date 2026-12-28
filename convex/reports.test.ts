/// <reference types="vite/client" />
import { convexTest, type TestConvex } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { resolveReportsAccess, assertReportsModule } from "./lib/reportsAccess";
import { DEFAULT_PERMISSIONS } from "./lib/permissions";
import { PLANS, TRIAL } from "./lib/plans";
import { assertCanSeeMember, teamReportAccess, type ReportViewer } from "./lib/teamCredit";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

afterEach(() => {
  vi.unstubAllEnvs();
});

const viewer = (role: ReportViewer["role"], extra: Partial<ReportViewer> = {}): ReportViewer => ({
  role,
  type: role === "ai" ? "ai" : "human",
  status: "active",
  ...extra,
});

describe("teamReportAccess", () => {
  test.each<[string, ReportViewer, string]>([
    ["admin", viewer("admin"), "team"],
    ["gerente", viewer("manager"), "team"],
    ["gerente sem reports", viewer("manager", { permissions: { ...DEFAULT_PERMISSIONS.manager, reports: "none" } }), "self"],
    ["atendente", viewer("agent"), "self"],
    ["atendente sem reports", viewer("agent", { permissions: { ...DEFAULT_PERMISSIONS.agent, reports: "none" } }), "self"],
    ["atendente com reports:full", viewer("agent", { permissions: { ...DEFAULT_PERMISSIONS.agent, reports: "full" } }), "self"],
    ["membro IA", viewer("ai"), "none"],
    ["IA com permissões gravadas em view", viewer("ai", { permissions: { ...DEFAULT_PERMISSIONS.ai } }), "none"],
    ["IA com papel admin, sem reports:full gravado", viewer("admin", { type: "ai" }), "none"],
    ["IA com reports:full", viewer("ai", { permissions: { ...DEFAULT_PERMISSIONS.ai, reports: "full" } }), "team"],
    ["removido", viewer("admin", { removedAt: 1 }), "none"],
    ["inativo legado", viewer("manager", { status: "inactive" }), "none"],
  ])("%s", (_, member, expected) => {
    expect(teamReportAccess(member)).toBe(expected);
  });

  test("assertCanSeeMember", () => {
    const me = { _id: "eu" as Id<"teamMembers"> };
    const other = "outro" as Id<"teamMembers">;
    expect(() => assertCanSeeMember("self", me, me._id)).not.toThrow();
    expect(() => assertCanSeeMember("self", me, other)).toThrow(/própria ficha/);
    expect(() => assertCanSeeMember("team", me, other)).not.toThrow();
    expect(() => assertCanSeeMember("none", me, me._id)).toThrow();
  });
});

type Billing = NonNullable<Doc<"organizations">["billing"]>;

async function seed(t: TestConvex<typeof schema>, opts: { billing?: Billing; central?: boolean; memberScope?: boolean } = {}) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org",
      slug: "org",
      settings: {
        timezone: "America/Sao_Paulo",
        currency: "BRL",
        modules: { central: opts.central === true, memberScope: opts.memberScope === true },
      },
      ...(opts.billing ? { billing: opts.billing } : {}),
      createdAt: now,
      updatedAt: now,
    });
    const add = async (role: "admin" | "manager" | "agent") => {
      const userId = await ctx.db.insert("users", { email: `${role}@example.test` });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId, name: role, role, type: "human", status: "active", createdAt: now, updatedAt: now,
      });
      return { userId, memberId };
    };
    return { organizationId, admin: await add("admin"), manager: await add("manager"), agent: await add("agent") };
  });
}

const as = (t: TestConvex<typeof schema>, m: { userId: Id<"users"> }) => t.withIdentity({ subject: `${m.userId}|s1` });
const plan = (p: Billing["plan"], status: Billing["status"] = "active"): Billing => ({ status, plan: p, updatedAt: 0 });
/** Teste grátis que acaba `days` dias a partir de agora (negativo = já vencido). */
const trial = (days: number): Billing => ({ ...plan("profissional", "trial"), trialEndsAt: Date.now() + days * 86_400_000 });

test("o plano do teste grátis não inclui central", () => {
  expect(
    PLANS[TRIAL.plan].modules,
    "O teste grátis passou a incluir `central`: reveja `resolveReportsAccess` (lib/reportsAccess.ts chama " +
      "resolveEntitlements com now = 0 e não enxerga teste vencido) e o `stopped` de lib/orgModulesOps.ts " +
      "(teste vencido precisa pedir renovação, não outro plano)."
  ).not.toContain("central");
});

describe("reports.getAccess", () => {
  test("membro de outra conta é recusado", async () => {
    const t = convexTest(schema, modules);
    const a = await seed(t);
    const b = await seed(t);
    await expect(as(t, a.admin).query(api.reports.getAccess, { organizationId: b.organizationId })).rejects.toThrow(/Not authorized/);
    await expect(
      t.run((ctx) => resolveReportsAccess(ctx, { organizationId: b.organizationId, actorMemberId: a.admin.memberId }))
    ).rejects.toThrow(/Membro não encontrado/);
  });

  test("env desligada: enabled false e hidden", async () => {
    vi.stubEnv("REPORTS_V2", "");
    const t = convexTest(schema, modules);
    const s = await seed(t, { central: true });
    expect(await as(t, s.admin).query(api.reports.getAccess, { organizationId: s.organizationId })).toEqual({
      enabled: false,
      access: "team",
      canSeeTeam: true,
      reports: "hidden",
      memberId: s.admin.memberId,
    });
  });

  test("env desligada com o membro em mãos: mesma resposta, sem ler conta nem membro", async () => {
    vi.stubEnv("REPORTS_V2", "");
    const t = convexTest(schema, modules);
    const s = await seed(t, { central: true });
    const member = (await t.run((ctx) => ctx.db.get(s.admin.memberId)))!;
    const get = vi.fn();
    const result = await resolveReportsAccess(
      { db: { get } as unknown as Parameters<typeof resolveReportsAccess>[0]["db"] },
      { organizationId: s.organizationId, actorMemberId: member._id, member }
    );
    expect(get).not.toHaveBeenCalled();
    expect(result).toEqual(await as(t, s.admin).query(api.reports.getAccess, { organizationId: s.organizationId }));
  });

  test("orgs:<id> liga só a conta listada", async () => {
    const t = convexTest(schema, modules);
    const a = await seed(t);
    const b = await seed(t);
    vi.stubEnv("REPORTS_V2", `orgs:${a.organizationId}`);
    expect((await as(t, a.admin).query(api.reports.getAccess, { organizationId: a.organizationId })).enabled).toBe(true);
    expect((await as(t, b.admin).query(api.reports.getAccess, { organizationId: b.organizationId })).enabled).toBe(false);
  });

  test.each<[string, Billing | undefined]>([
    ["sem billing", undefined],
    ["legacy sem plano", { status: "legacy", updatedAt: 0 }],
    ["legacy com plano gravado", plan("essencial", "legacy")],
  ])("%s nunca recebe needs_plan", async (_, billing) => {
    vi.stubEnv("REPORTS_V2", "on");
    const t = convexTest(schema, modules);
    const s = await seed(t, { billing });
    const get = (m: { userId: Id<"users"> }) => as(t, m).query(api.reports.getAccess, { organizationId: s.organizationId });
    expect((await get(s.admin)).reports).toBe("can_enable");
    expect((await get(s.manager)).reports).toBe("hidden");
    expect((await get(s.agent)).reports).toBe("hidden");
  });

  test("plano sem central: needs_plan só para settings:manage", async () => {
    vi.stubEnv("REPORTS_V2", "on");
    const t = convexTest(schema, modules);
    const s = await seed(t, { billing: plan("profissional"), memberScope: true });
    const get = (m: { userId: Id<"users"> }) => as(t, m).query(api.reports.getAccess, { organizationId: s.organizationId });
    expect(await get(s.admin)).toMatchObject({ reports: "needs_plan", upgradeTo: "empresa", access: "team" });
    const agent = await get(s.agent);
    expect(agent).toMatchObject({ reports: "hidden", access: "self", canSeeTeam: false, memberId: s.agent.memberId });
    expect(agent.upgradeTo).toBeUndefined();
  });

  test("conta que não recebe aviso de plano (quiet) nunca vê oferta", async () => {
    vi.stubEnv("REPORTS_V2", "on");
    const t = convexTest(schema, modules);
    const quiet = async (billing: Billing) => {
      const s = await seed(t, { billing: { ...billing, quiet: true } });
      return await as(t, s.admin).query(api.reports.getAccess, { organizationId: s.organizationId });
    };
    const offered = await quiet(plan("profissional"));
    expect(offered.reports).toBe("hidden");
    expect(offered.upgradeTo).toBeUndefined();
    // O que o plano já inclui segue podendo ser ligado.
    expect((await quiet(plan("empresa"))).reports).toBe("can_enable");
  });

  test.each<[string, Billing, string]>([
    ["plano com central", plan("empresa"), "can_enable"],
    ["teste grátis em curso", trial(+1), "needs_plan"],
    ["teste grátis vencido", trial(-1), "needs_plan"],
    ["cancelada com central no plano", plan("empresa", "canceled"), "hidden"],
    ["cancelada sem central no plano", plan("profissional", "canceled"), "needs_plan"],
    ["modo leitura de plano com central", plan("empresa", "read_only"), "hidden"],
  ])("%s -> %s", async (_, billing, expected) => {
    vi.stubEnv("REPORTS_V2", "on");
    const t = convexTest(schema, modules);
    const s = await seed(t, { billing });
    expect((await as(t, s.admin).query(api.reports.getAccess, { organizationId: s.organizationId })).reports).toBe(expected);
  });

  test("módulo ligado é on para todos, mesmo sem central no plano", async () => {
    vi.stubEnv("REPORTS_V2", "on");
    const t = convexTest(schema, modules);
    const s = await seed(t, { central: true, billing: plan("essencial") });
    for (const m of [s.admin, s.agent]) {
      expect((await as(t, m).query(api.reports.getAccess, { organizationId: s.organizationId })).reports).toBe("on");
    }
    await t.run((ctx) => assertReportsModule(ctx, s.organizationId));
  });
});

describe("gate de plano ao ligar central", () => {
  const set = (t: TestConvex<typeof schema>, s: Awaited<ReturnType<typeof seed>>, m: Record<string, boolean>) =>
    as(t, s.admin).mutation(api.orgModules.setOrgModules, { organizationId: s.organizationId, modules: m });

  test.each<[string, Billing, RegExp]>([
    ["plano sem central", plan("profissional"), /faz parte do plano Empresa/],
    ["teste grátis em curso", trial(+1), /Relatórios faz parte do plano Empresa/],
    ["teste grátis vencido", trial(-1), /Relatórios faz parte do plano Empresa/],
    ["cancelada com central no plano", plan("empresa", "canceled"), /renove o plano para ligar Relatórios\./],
    ["cancelada sem central no plano", plan("profissional", "canceled"), /faz parte do plano Empresa/],
    ["modo leitura de plano com central", plan("empresa", "read_only"), /renove o plano/],
    ["modo leitura de plano sem central", plan("essencial", "read_only"), /faz parte do plano Empresa/],
  ])("%s é recusado", async (_, billing, message) => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { billing });
    await expect(set(t, s, { central: true })).rejects.toThrow(message);
    await expect(t.run((ctx) => assertReportsModule(ctx, s.organizationId))).rejects.toThrow(/Módulo não habilitado/);
  });

  test("quem já ligou salva outros módulos; desligar nunca recusa; religar volta a conferir", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { central: true, billing: plan("profissional") });
    expect(await set(t, s, { central: true, units: true })).toMatchObject({ central: true, units: true });
    expect((await set(t, s, { central: false })).central).toBe(false);
    expect((await set(t, s, { central: false })).central).toBe(false);
    await expect(set(t, s, { central: true })).rejects.toThrow(/Empresa/);
  });

  test.each<[string, Billing | undefined]>([
    ["sem billing", undefined],
    ["legacy", { status: "legacy", updatedAt: 0 }],
    ["Empresa", plan("empresa")],
  ])("%s liga", async (_, billing) => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { billing });
    expect((await set(t, s, { central: true })).central).toBe(true);
  });
});
