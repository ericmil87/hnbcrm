/// <reference types="vite/client" />
import { convexTest, type TestConvex } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { IDS_PER_CATEGORY } from "./opsReportsMigration";
import schema from "./schema";
import { setOrgModulesCore } from "./lib/orgModulesOps";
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
      uses_central: 2, with_segment: 1, without_segment: 5, labels_default: 6, layout_none: 6, needs_hotel_template: 2, needs_hotel_labels: 2,
      uses_central_without_segment: 2,
    });
    expect(result.ids.blocked_by_plan).toEqual([w.noModule.organizationId]);
    expect(result.ids.needs_hotel_template).toEqual([w.hotel.organizationId, w.stopped.organizationId]);
    expect(result.ids.needs_hotel_labels).toEqual([w.hotel.organizationId, w.stopped.organizationId]);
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
    // A parada não é ligada (já estava), mas quem usava a Central recebe o modelo e a marca.
    const stopped = await orgDoc(t, w.stopped.organizationId);
    expect(stopped.reportsEnabledByMigrationAt).toBeUndefined();
    expect(stopped.reportsCohortNoteFrom).toEqual(expect.any(Number));
    expect(stopped.reportsDefaultsAppliedAt).toEqual(expect.any(Number));
    for (const org of [w.noModule, w.removed, w.empty]) {
      const doc = await orgDoc(t, org.organizationId);
      expect(doc.reportsEnabledByMigrationAt).toBeUndefined();
      expect(doc.reportsCohortNoteFrom).toBeUndefined();
    }
    const hotel = await orgDoc(t, w.hotel.organizationId);
    expect(hotel.reportsEnabledByMigrationAt).toBeUndefined();
    expect(hotel.reportsCohortNoteFrom).toEqual(expect.any(Number));
    expect(hotel.onboardingMeta).toBeUndefined();
    expect(hotel.settings.labels).toMatchObject({ deal: { one: "reserva", many: "reservas" }, member: { one: "atendente" } });

    const state = await snapshot(t);
    expect(state.layouts.map((l) => l.organizationId)).toEqual([w.hotel.organizationId, w.stopped.organizationId]);
    expect(state.layouts[0]).toMatchObject({
      organizationId: w.hotel.organizationId, surface: "relatorios", scope: "org", baseTemplate: "hotelaria",
      updatedBy: w.hotel.memberId,
    });
    expect(state.layouts[0].pageKey).toBeUndefined();
    expect(state.layouts[0].items.map((i) => i.widgetId)).toEqual(
      LAYOUT_TEMPLATES.hotelaria.gestor.relatorios.overview.map((i) => i.widgetId),
    );
    expect(state.audits).toHaveLength(7); // 3 módulos ligados + 2 padrões de página + 2 vocabulários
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
    // Com webhook ativo para tudo, um evento emitido apareceria agendado.
    await t.run((ctx) =>
      ctx.db.insert("webhooks", {
        organizationId: w.legacy.organizationId, name: "Exemplo", url: "https://example.test/hook", events: ["*"],
        isActive: true, createdAt: 1,
      }),
    );
    const before = await orgDoc(t, w.noModule.organizationId);
    for (const op of WRITERS) await t.mutation(op, { dryRun: false });
    const state = await snapshot(t);
    // Nada agendado = nenhum webhook, e-mail ou push.
    expect(state.scheduled).toEqual([]);
    expect(state.notifications).toEqual([]);
    expect(state.activities).toEqual([]);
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
    expect(result.totals).toEqual({ scanned: 4, resolved_on_read: 2, hotel_template: 1, hotel_labels: 2 });
    expect((await orgDoc(t, saved.organizationId)).reportsDefaultsAppliedAt).toEqual(expect.any(Number));
    expect(result.ids.hotel_template).toEqual([other.organizationId]);
    expect(result.ids.hotel_labels).toEqual([saved.organizationId, other.organizationId]);
  });

  test("vocabulário de hotelaria: dry run lista só ids; a palavra que a conta já escolheu fica; outro ramo não recebe", async () => {
    const t = convexTest(schema, modules);
    const blank = await addOrg(t, "pousada-exemplo", { central: true });
    const chosen = await addOrg(t, "pousada-com-palavra", { central: true });
    const other = await addOrg(t, "clinica-exemplo", { central: true, industry: "saude" });
    const own = { one: "estadia", many: "estadias", gender: "f" as const };
    await t.run(async (ctx) => {
      const org = (await ctx.db.get(chosen.organizationId))!;
      await ctx.db.patch(org._id, { settings: { ...org.settings, labels: { deal: own } } });
    });
    const dry = await t.mutation(ops.internalApplyReportsDefaults, {});
    expect(dry.ids.hotel_labels).toEqual([blank.organizationId, chosen.organizationId]);
    expect(JSON.stringify(dry)).not.toMatch(/pousada|estadia|Conta /);
    expect((await orgDoc(t, blank.organizationId)).settings.labels).toBeUndefined();

    await t.mutation(ops.internalApplyReportsDefaults, { dryRun: false });
    expect((await orgDoc(t, blank.organizationId)).settings.labels?.deal?.many).toBe("reservas");
    expect((await orgDoc(t, chosen.organizationId)).settings.labels).toMatchObject({ deal: own, member: { one: "atendente" } });
    expect((await orgDoc(t, other.organizationId)).settings.labels).toBeUndefined();
    const audits = (await snapshot(t)).audits.filter((a) => a.entityType === "organization" && a.organizationId === blank.organizationId);
    expect(audits).toMatchObject([{ actorType: "system", metadata: { op: "opsReportsMigration" } }]);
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

  test.each<[string, Billing, string]>([
    ["teste válido (plano do teste sem o módulo)", { ...plan("profissional", "trial"), trialEndsAt: Date.parse("2027-06-01") }, "blocked_by_plan"],
    ["teste vencido", { ...plan("profissional", "trial"), trialEndsAt: 1 }, "skipped_inactive"],
    ["modo leitura com plano que inclui o módulo", plan("empresa", "read_only"), "skipped_inactive"],
    ["pagamento atrasado com plano que inclui o módulo", plan("empresa", "past_due"), "enabled"],
    ["pagamento atrasado sem o módulo", plan("profissional", "past_due"), "blocked_by_plan"],
  ])("plano: %s", async (_, billing, expected) => {
    const t = convexTest(schema, modules);
    vi.setSystemTime(new Date("2026-12-27T12:00:00Z"));
    const org = await addOrg(t, "uma", { billing });
    const result = await t.mutation(ops.internalEnableReportsModule, { dryRun: false });
    expect(result.totals).toEqual({ scanned: 1, [expected]: 1 });
    expect((await orgDoc(t, org.organizationId)).settings.modules?.central === true).toBe(expected === "enabled");
  });

  test("ator de sistema: só Relatórios, e a regra de plano vale mesmo chamado direto", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    const call = (organizationId: Id<"organizations">, change: Record<string, boolean>) =>
      t.run(async (ctx) =>
        setOrgModulesCore(ctx, { org: (await ctx.db.get(organizationId))!, member: { systemOp: "teste" }, modules: change }),
      );
    const before = await snapshot(t);
    await expect(call(w.old.organizationId, { units: true })).rejects.toThrow(/só liga ou desliga Relatórios/);
    await expect(call(w.old.organizationId, { central: true, memberScope: true })).rejects.toThrow(/só liga ou desliga/);
    await expect(call(w.noModule.organizationId, { central: true })).rejects.toThrow(/plano/);
    expect(await snapshot(t)).toEqual(before);
  });

  test("desligado antes deste código é religado e contado em explicitly_off", async () => {
    const t = convexTest(schema, modules);
    const org = await addOrg(t, "desligou", { units: true });
    const planned = await t.mutation(ops.internalPlanReportsMigration, {});
    expect(planned.ids.explicitly_off).toEqual([org.organizationId]);
    const result = await t.mutation(ops.internalEnableReportsModule, { dryRun: false });
    expect(result.totals).toEqual({ scanned: 1, enabled: 1, explicitly_off: 1 });
    // O desfazer também grava desligado: a contagem passa a incluir a conta.
    await t.mutation(ops.internalDisableReportsModuleFromMigration, { dryRun: false });
    expect((await t.mutation(ops.internalEnableReportsModule, {})).totals.explicitly_off).toBe(1);
  });

  test("reexecução: quem ligou à mão depois não passa por usuário antigo", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    await migrate(t);
    const set = (org: typeof w.old, central: boolean) =>
      t.withIdentity({ subject: `${org.userId}|s1` })
        .mutation(api.orgModules.setOrgModules, { organizationId: org.organizationId, modules: { central } });
    // Upgrade e liga à mão; religar depois de desligar.
    await t.run((ctx) => ctx.db.patch(w.noModule.organizationId, { billing: plan("empresa") }));
    await set(w.noModule, true);
    await set(w.old, false);
    await set(w.old, true);
    const newcomer = await addOrg(t, "nova");
    await set(newcomer, true);
    const layouts = (await snapshot(t)).layouts.length;
    await migrate(t);
    for (const org of [w.noModule, w.old, newcomer]) {
      const doc = await orgDoc(t, org.organizationId);
      expect(doc.reportsCohortNoteFrom).toBeUndefined();
      expect(doc.reportsDefaultsAppliedAt).toBeUndefined();
    }
    expect((await snapshot(t)).layouts).toHaveLength(layouts);
  });

  test("reexecução: o padrão que o admin restaurou não volta", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    await migrate(t);
    await t.run(async (ctx) => {
      for (const layout of await ctx.db.query("dashboardLayouts").collect()) await ctx.db.delete(layout._id);
    });
    const again = await t.mutation(ops.internalApplyReportsDefaults, { dryRun: false });
    expect(again.totals.already_applied).toBe(2);
    expect((await orgDoc(t, w.hotel.organizationId)).reportsDefaultsAppliedAt).toEqual(expect.any(Number));
    expect((await snapshot(t)).layouts).toEqual([]);
  });

  test("passos 2 e 3 depois de um desfazer não tratam como usuário quem a op tinha ligado", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    await t.mutation(ops.internalEnableReportsModule, { dryRun: false });
    await t.mutation(ops.internalDisableReportsModuleFromMigration, { dryRun: false });
    const defaults = await t.mutation(ops.internalApplyReportsDefaults, { dryRun: false });
    const marked = await t.mutation(ops.internalMarkCentralUsers, { dryRun: false });
    expect(defaults.ids.hotel_template).toEqual([w.hotel.organizationId, w.stopped.organizationId]);
    expect(marked.ids.marked).toEqual([w.hotel.organizationId, w.stopped.organizationId]);
  });

  test("conta sem admin ativo: o padrão leva outra pessoa ativa", async () => {
    const t = convexTest(schema, modules);
    const org = await addOrg(t, "sem-admin", { central: true });
    await t.run((ctx) => ctx.db.patch(org.memberId, { role: "manager" }));
    await t.mutation(ops.internalApplyReportsDefaults, { dryRun: false });
    expect((await snapshot(t)).layouts[0].updatedBy).toBe(org.memberId);
  });

  test("conversa: getUserOrganizations entrega só o resultado da regra de hotelaria", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    const mine = async (org: typeof w.old) =>
      (await t.withIdentity({ subject: `${org.userId}|s1` }).query(api.organizations.getUserOrganizations, {}))[0]!;
    await migrate(t);
    for (const flag of ["", "on"]) {
      vi.stubEnv("REPORTS_V2", flag);
      expect((await mine(w.old)).hospitalityInbox).toBe(false);
      expect((await mine(w.hotel)).hospitalityInbox).toBe(true);
      expect(await mine(w.noModule)).not.toHaveProperty("hospitalityInbox");
    }
    const hotel = await mine(w.hotel);
    for (const key of ["reportsCohortNoteFrom", "reportsDefaultsAppliedAt", "billing"]) expect(hotel).not.toHaveProperty(key);
    expect(await mine(w.old)).not.toHaveProperty("reportsEnabledByMigrationAt");
  });

  test("plano: listas para conferir à mão", async () => {
    const t = convexTest(schema, modules);
    const other = await addOrg(t, "imob", { central: true, industry: "imobiliaria" });
    const hotel = await addOrg(t, "com-ramo", { central: true, industry: "hotelaria" });
    const toggled = await addOrg(t, "religou", { central: true });
    const withUnits = await addOrg(t, "religou-com-unidades", { central: true, units: true });
    for (const id of [toggled.organizationId, withUnits.organizationId]) {
      await t.run((ctx) => ctx.db.patch(id, { reportsModuleChangedByOrgAt: 1 }));
    }
    const result = await t.mutation(ops.internalPlanReportsMigration, {});
    expect(result.ids.uses_central_other_segment).toEqual([other.organizationId]);
    expect(result.ids.uses_central_without_segment).toBeUndefined();
    expect(result.ids.changed_by_org_not_hotel).toEqual([toggled.organizationId]);
    expect(result.totals.uses_central).toBe(2);
    expect(result.ids.uses_central).toContain(hotel.organizationId);
  });

  test("ordem da virada (marcar, padrões, ligar) dá o mesmo que ligar primeiro, e o hotel nunca muda de tela", async () => {
    const outcome = async (order: readonly (typeof WRITERS)[number][]) => {
      vi.stubEnv("REPORTS_V2", "");
      const t = convexTest(schema, modules);
      const w = await world(t);
      // Sem unidades e sem ramo: só a marca do passo 2 segura os textos quando a env liga.
      const plain = await addOrg(t, "so-central", { central: true });
      const hotelSees = async () => {
        for (const who of [w.hotel, plain]) {
          const [org] = await t
            .withIdentity({ subject: `${who.userId}|s1` })
            .query(api.organizations.getUserOrganizations, {});
          expect(org).toMatchObject({ hotelReports: true, hospitalityInbox: true });
        }
      };
      await hotelSees();
      for (const op of order) {
        await t.mutation(op, { dryRun: false, pageSize: 2 });
        await drain(t);
        await hotelSees();
      }
      vi.stubEnv("REPORTS_V2", "on");
      await hotelSees();
      const state = await snapshot(t);
      return {
        orgs: state.orgs.map((o) => ({
          slug: o.slug,
          central: o.settings.modules?.central,
          byOp: o.reportsEnabledByMigrationAt !== undefined,
          marked: o.reportsCohortNoteFrom !== undefined,
          defaults: o.reportsDefaultsAppliedAt !== undefined,
        })),
        layouts: state.layouts.map((l) => state.orgs.find((o) => o._id === l.organizationId)!.slug),
      };
    };
    const [enable, defaults, mark] = WRITERS;
    const newOrder = await outcome([mark, defaults, enable]);
    expect(newOrder).toEqual(await outcome([enable, defaults, mark]));
    expect(newOrder.layouts).toEqual(["pousada", "parada", "so-central"]);
  });

  test("conta ligada pela op: a tela Central não é dela, mesmo com setores", async () => {
    const t = convexTest(schema, modules);
    const org = await addOrg(t, "setores");
    await t.run((ctx) =>
      ctx.db.patch(org.organizationId, { settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { departments: true } } }),
    );
    await t.mutation(ops.internalEnableReportsModule, { dryRun: false });
    const [mine] = await t.withIdentity({ subject: `${org.userId}|s1` }).query(api.organizations.getUserOrganizations, {});
    expect(mine).toMatchObject({ hotelReports: false, hospitalityInbox: true });
  });

  test("tela Central: unidades não a dão a quem a op ligou; religar à mão dá; o desfazer tira o campo", async () => {
    const t = convexTest(schema, modules);
    const clinic = await addOrg(t, "clinica", { units: true, industry: "saude" });
    const mine = async () =>
      (await t.withIdentity({ subject: `${clinic.userId}|s1` }).query(api.organizations.getUserOrganizations, {}))[0]!;
    const set = (central: boolean) =>
      t.withIdentity({ subject: `${clinic.userId}|s1` })
        .mutation(api.orgModules.setOrgModules, { organizationId: clinic.organizationId, modules: { central } });
    await migrate(t);
    expect(await mine()).toMatchObject({ hotelReports: false, hospitalityInbox: true });
    await t.mutation(ops.internalDisableReportsModuleFromMigration, { dryRun: false });
    expect(await mine()).not.toHaveProperty("hotelReports");
    await set(true);
    expect((await mine()).hotelReports).toBe(true);

    const other = await addOrg(t, "religada", { units: true });
    await t.mutation(ops.internalEnableReportsModule, { dryRun: false });
    for (const central of [false, true]) {
      await t.withIdentity({ subject: `${other.userId}|s1` })
        .mutation(api.orgModules.setOrgModules, { organizationId: other.organizationId, modules: { central } });
    }
    const [org] = await t.withIdentity({ subject: `${other.userId}|s1` }).query(api.organizations.getUserOrganizations, {});
    expect(org!.hotelReports).toBe(true);
  });
});
