/// <reference types="vite/client" />
import { convexTest, type TestConvex } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { IDS_PER_CATEGORY } from "./opsReportsMigration";
import schema from "./schema";
import { LAYOUT_TEMPLATES } from "./lib/widgetCatalog";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

type T = TestConvex<typeof schema>;
type Billing = NonNullable<Doc<"organizations">["billing"]>;
type OrgOpts = {
  billing?: Billing;
  central?: boolean;
  units?: boolean;
  industry?: string;
  team?: "active" | "removed" | "none";
};

const plan = (p: Billing["plan"], status: Billing["status"] = "active"): Billing => ({ status, plan: p, updatedAt: 0 });

async function addOrg(t: T, slug: string, opts: OrgOpts = {}) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: `Conta ${slug}`,
      slug,
      settings: {
        timezone: "America/Sao_Paulo",
        currency: "BRL",
        // Formato antigo: conta que nunca mexeu em módulos não tem o objeto.
        ...(opts.central || opts.units ? { modules: { central: opts.central === true, units: opts.units === true } } : {}),
      },
      ...(opts.industry ? { onboardingMeta: { industry: opts.industry } } : {}),
      ...(opts.billing ? { billing: opts.billing } : {}),
      createdAt: now,
      updatedAt: now,
    });
    let userId: Id<"users"> | undefined;
    let memberId: Id<"teamMembers"> | undefined;
    if (opts.team !== "none") {
      userId = await ctx.db.insert("users", { email: `${slug}@example.test` });
      memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId, name: "Pessoa Exemplo", role: "admin", type: "human", status: "active",
        ...(opts.team === "removed" ? { removedAt: now } : {}),
        createdAt: now, updatedAt: now,
      });
    }
    return { organizationId, userId: userId!, memberId: memberId! };
  });
}

/** Uma conta de cada tipo. */
async function world(t: T) {
  return {
    old: await addOrg(t, "antiga"),
    legacy: await addOrg(t, "legacy", { billing: { status: "legacy", updatedAt: 0 } }),
    noModule: await addOrg(t, "sem-modulo", { billing: plan("profissional") }),
    withModule: await addOrg(t, "com-modulo", { billing: plan("empresa"), industry: "imobiliaria" }),
    hotel: await addOrg(t, "pousada", { central: true, units: true }),
    stopped: await addOrg(t, "parada", { billing: plan("empresa", "canceled"), central: true }),
    removed: await addOrg(t, "removida", { team: "removed", central: true }),
    empty: await addOrg(t, "sem-equipe", { team: "none" }),
  };
}

const snapshot = (t: T) =>
  t.run(async (ctx) => ({
    orgs: await ctx.db.query("organizations").collect(),
    layouts: await ctx.db.query("dashboardLayouts").collect(),
    audits: await ctx.db.query("auditLogs").collect(),
    notifications: await ctx.db.query("notifications").collect(),
    activities: await ctx.db.query("activities").collect(),
    scheduled: (await ctx.db.system.query("_scheduled_functions").collect()).filter((j) => j.state.kind === "pending"),
  }));

const orgDoc = (t: T, id: Id<"organizations">) => t.run(async (ctx) => (await ctx.db.get(id))!);
const drain = (t: T) => t.finishAllScheduledFunctions(vi.runAllTimers);

const ops = internal.opsReportsMigration;
const WRITERS = [ops.internalEnableReportsModule, ops.internalApplyReportsDefaults, ops.internalMarkCentralUsers] as const;

async function migrate(t: T, pageSize?: number) {
  for (const op of WRITERS) {
    await t.mutation(op, { dryRun: false, ...(pageSize ? { pageSize } : {}) });
    await drain(t);
  }
}

describe("opsReportsMigration", () => {
  test("plano: uma categoria por conta, sem escrever", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    const before = await snapshot(t);
    const result = await t.mutation(ops.internalPlanReportsMigration, {});
    expect(await snapshot(t)).toEqual(before);
    expect(result.isDone).toBe(true);
    expect(result.totals).toEqual({
      scanned: 8, can_enable: 3, blocked_by_plan: 1, already_on: 1, skipped_inactive: 1, skipped_no_team: 2,
      uses_central: 1, with_segment: 1, without_segment: 4, labels_default: 5, layout_none: 5, needs_hotel_template: 1,
    });
    expect(result.ids.blocked_by_plan).toEqual([w.noModule.organizationId]);
    expect(result.ids.needs_hotel_template).toEqual([w.hotel.organizationId]);
    expect(result.ids.skipped_no_team).toEqual([w.removed.organizationId, w.empty.organizationId]);
    // Só ids e contagens na saída.
    expect(JSON.stringify(result)).not.toMatch(/Conta |Pessoa|example\.test|pousada/);
  });

  test("plano com página de 1 conta soma o mesmo total", async () => {
    const t = convexTest(schema, modules);
    await world(t);
    const whole = await t.mutation(ops.internalPlanReportsMigration, {});
    const sum: Record<string, number> = {};
    let cursor: string | null = null;
    for (let i = 0; i < 20; i++) {
      const page: typeof whole = await t.mutation(ops.internalPlanReportsMigration, { pageSize: 1, cursor });
      for (const [key, n] of Object.entries(page.totals)) sum[key] = (sum[key] ?? 0) + n;
      cursor = page.nextCursor;
      if (page.isDone) break;
    }
    expect(sum).toEqual(whole.totals);
  });

  test("lista de ids tem teto e avisa o corte", async () => {
    const t = convexTest(schema, modules);
    for (let i = 0; i <= IDS_PER_CATEGORY; i++) await addOrg(t, `conta-${i}`, { team: "none" });
    const result = await t.mutation(ops.internalPlanReportsMigration, { pageSize: 100 });
    expect(result.totals.skipped_no_team).toBe(IDS_PER_CATEGORY + 1);
    expect(result.ids.skipped_no_team).toHaveLength(IDS_PER_CATEGORY);
    expect(result.truncated).toEqual(["skipped_no_team"]);
  });

  test("pageSize fora da faixa é recusado", async () => {
    const t = convexTest(schema, modules);
    await expect(t.mutation(ops.internalEnableReportsModule, { pageSize: 101 })).rejects.toThrow(/pageSize/);
    await expect(t.mutation(ops.internalEnableReportsModule, { pageSize: 0 })).rejects.toThrow(/pageSize/);
  });

  test("dry run é o padrão e não escreve nada", async () => {
    const t = convexTest(schema, modules);
    await world(t);
    const before = await snapshot(t);
    for (const op of [...WRITERS, ops.internalDisableReportsModuleFromMigration]) {
      expect((await t.mutation(op, { pageSize: 2 })).dryRun).toBe(true);
    }
    expect(await snapshot(t)).toEqual(before);
    const enable = await t.mutation(ops.internalEnableReportsModule, {});
    expect(enable.totals).toMatchObject({ enabled: 3, blocked_by_plan: 1, already_on: 1 });
  });

  test("execução real em páginas, e a segunda não escreve nada", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    await migrate(t, 1);

    for (const org of [w.old, w.legacy, w.withModule]) {
      const doc = await orgDoc(t, org.organizationId);
      expect(doc.settings.modules?.central).toBe(true);
      expect(doc.reportsEnabledByMigrationAt).toEqual(expect.any(Number));
      expect(doc.reportsModuleChangedByOrgAt).toBeUndefined();
      expect(doc.reportsCohortNoteFrom).toBeUndefined();
      expect(doc.settings.labels).toBeUndefined();
    }
    for (const org of [w.noModule, w.stopped, w.removed, w.empty]) {
      const doc = await orgDoc(t, org.organizationId);
      expect(doc.reportsEnabledByMigrationAt).toBeUndefined();
      expect(doc.reportsCohortNoteFrom).toBeUndefined();
    }
    const hotel = await orgDoc(t, w.hotel.organizationId);
    expect(hotel.reportsEnabledByMigrationAt).toBeUndefined();
    expect(hotel.reportsCohortNoteFrom).toEqual(expect.any(Number));
    expect(hotel.onboardingMeta).toBeUndefined();

    const state = await snapshot(t);
    expect(state.layouts).toHaveLength(1);
    expect(state.layouts[0]).toMatchObject({
      organizationId: w.hotel.organizationId, surface: "relatorios", scope: "org", baseTemplate: "hotelaria",
      updatedBy: w.hotel.memberId,
    });
    expect(state.layouts[0].pageKey).toBeUndefined();
    expect(state.layouts[0].items.map((i) => i.widgetId)).toEqual(
      LAYOUT_TEMPLATES.hotelaria.gestor.relatorios.overview.map((i) => i.widgetId),
    );
    expect(state.audits).toHaveLength(4); // 3 módulos ligados + 1 padrão de página
    for (const audit of state.audits) {
      expect(audit.actorType).toBe("system");
      expect(audit.actorId).toBeUndefined();
      expect(audit.metadata?.op).toBe("opsReportsMigration");
    }
    expect(state.notifications).toEqual([]);
    expect(state.activities).toEqual([]);

    await migrate(t, 1);
    await migrate(t);
    expect(await snapshot(t)).toEqual(state);
  });

  test("os totais acumulados da execução real vão para o log, só com ids e contagens", async () => {
    const t = convexTest(schema, modules);
    await world(t);
    await t.mutation(ops.internalEnableReportsModule, { dryRun: false, pageSize: 1 });
    await drain(t);
    const lines = vi.mocked(console.log).mock.calls.map((c) => String(c[0]));
    const last = JSON.parse(lines.at(-1)!.replace("[opsReportsMigration] ", ""));
    expect(last).toMatchObject({ step: "internalEnableReportsModule", isDone: true, totals: { scanned: 8, enabled: 3 } });
    expect(lines.join()).not.toMatch(/Conta |Pessoa|example\.test|pousada/);
  });

  test("legacy liga sem agendar aviso, e-mail ou webhook; plano sem o módulo fica como está", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    const before = await orgDoc(t, w.noModule.organizationId);
    await t.mutation(ops.internalEnableReportsModule, { dryRun: false });
    const state = await snapshot(t);
    expect(state.scheduled).toEqual([]);
    expect(state.notifications).toEqual([]);
    expect(await orgDoc(t, w.noModule.organizationId)).toEqual(before);
    expect(state.audits.filter((a) => a.organizationId === w.noModule.organizationId)).toEqual([]);
    expect((await orgDoc(t, w.legacy.organizationId)).billing).toEqual({ status: "legacy", updatedAt: 0 });
  });

  test("desfazer desliga só o que a op ligou e a conta não mexeu; o que a conta desligou não é religado", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    await migrate(t);
    const as = (org: { userId: Id<"users"> }) => t.withIdentity({ subject: `${org.userId}|s1` });
    const set = (org: typeof w.old, central: boolean) =>
      as(org).mutation(api.orgModules.setOrgModules, { organizationId: org.organizationId, modules: { central } });
    // Mexeu depois: desligou e religou.
    await set(w.legacy, false);
    await set(w.legacy, true);
    // Desligou e ficou desligada.
    await set(w.withModule, false);

    const enableAgain = await t.mutation(ops.internalEnableReportsModule, { dryRun: false });
    expect(enableAgain.totals.turned_off_by_org).toBe(1);
    expect((await orgDoc(t, w.withModule.organizationId)).settings.modules?.central).toBe(false);

    const undo = await t.mutation(ops.internalDisableReportsModuleFromMigration, { dryRun: false, pageSize: 1 });
    await drain(t);
    expect(undo.dryRun).toBe(false);
    expect((await orgDoc(t, w.old.organizationId)).settings.modules?.central).toBe(false);
    expect((await orgDoc(t, w.old.organizationId)).reportsEnabledByMigrationAt).toBeUndefined();
    expect((await orgDoc(t, w.legacy.organizationId)).settings.modules?.central).toBe(true);
    expect((await orgDoc(t, w.withModule.organizationId)).settings.modules?.central).toBe(false);
    expect((await orgDoc(t, w.hotel.organizationId)).settings.modules?.central).toBe(true);

    const state = await snapshot(t);
    await t.mutation(ops.internalDisableReportsModuleFromMigration, { dryRun: false });
    expect(await snapshot(t)).toEqual(state);

    // Depois do desfazer, a migração pode rodar de novo na conta que ela mesma desligou.
    await t.mutation(ops.internalEnableReportsModule, { dryRun: false });
    expect((await orgDoc(t, w.old.organizationId)).settings.modules?.central).toBe(true);
  });

  test("reenviar o mesmo valor de Relatórios, ou mexer em outro módulo, não conta como mexer", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    await migrate(t);
    await t.withIdentity({ subject: `${w.old.userId}|s1` }).mutation(api.orgModules.setOrgModules, {
      organizationId: w.old.organizationId, modules: { central: true, units: true },
    });
    expect((await orgDoc(t, w.old.organizationId)).reportsModuleChangedByOrgAt).toBeUndefined();
  });

  test("padrões: ramo definido, ramo de hotelaria e padrão já salvo não gravam; ramo 'outro' grava", async () => {
    const t = convexTest(schema, modules);
    await addOrg(t, "imobiliaria", { central: true, industry: "imobiliaria" });
    await addOrg(t, "hotel-com-ramo", { central: true, industry: "hotelaria" });
    const saved = await addOrg(t, "com-padrao", { central: true });
    const other = await addOrg(t, "ramo-outro", { central: true, industry: "outro" });
    await t.run((ctx) =>
      ctx.db.insert("dashboardLayouts", {
        organizationId: saved.organizationId, surface: "relatorios", scope: "org", schemaVersion: 1, items: [],
        updatedAt: 1, updatedBy: saved.memberId,
      }),
    );
    const result = await t.mutation(ops.internalApplyReportsDefaults, { dryRun: false });
    expect(result.totals).toEqual({ scanned: 4, resolved_on_read: 3, hotel_template: 1 });
    expect(result.ids.hotel_template).toEqual([other.organizationId]);
  });

  test("a conta que usava a Central recebe o modelo de hotelaria na tela", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    await migrate(t);
    vi.stubEnv("REPORTS_V2", "on");
    const layout = await t
      .withIdentity({ subject: `${w.hotel.userId}|s1` })
      .query(api.dashboardLayouts.get, { organizationId: w.hotel.organizationId, surface: "relatorios" });
    const overview = layout.pages[0];
    expect(overview.items.map((i) => i.widgetId)).toContain("unit_sales");
    expect(overview.items.map((i) => i.widgetId)).toContain("contact_kinds");
  });

  test("getAccess: cohortNote só na conta marcada e só com REPORTS_V2", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    const get = (org: typeof w.old) =>
      t.withIdentity({ subject: `${org.userId}|s1` }).query(api.reports.getAccess, { organizationId: org.organizationId });
    await t.mutation(ops.internalEnableReportsModule, { dryRun: false });
    vi.stubEnv("REPORTS_V2", "on");
    const unmarkedBefore = await get(w.old);
    const hotelBefore = await get(w.hotel);
    expect(hotelBefore).not.toHaveProperty("cohortNote");

    await t.mutation(ops.internalMarkCentralUsers, { dryRun: false });
    expect(await get(w.hotel)).toEqual({ ...hotelBefore, cohortNote: true });
    expect(await get(w.old)).toEqual(unmarkedBefore);

    vi.stubEnv("REPORTS_V2", "");
    const off = await get(w.hotel);
    expect(off.enabled).toBe(false);
    expect(off).not.toHaveProperty("cohortNote");
  });
});
