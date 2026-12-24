/// <reference types="vite/client" />
/** Quem pode LIGAR o catálogo: modo global da plataforma, exceção por organização, painel /admin e ops. */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  canEnableCatalog,
  catalogReleaseStateOf,
  type ModuleReleaseMode,
  type ModuleReleaseState,
} from "./lib/catalogRelease";
import type { OrgCatalogSettings } from "./lib/catalogTypes";
import { PLATFORM_ADMIN_DENIED } from "./lib/platformAdmin";
import schema from "./schema";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const NOW = Date.UTC(2026, 11, 10, 15, 0, 0);
const ADMIN_EMAIL = "dono@exemplo.test";
const REFUSED = /não está liberado/;

const MODES = ["closed", "selected", "all"] as const;
const STORED: Record<ModuleReleaseState, OrgCatalogSettings | undefined> = {
  released: { released: true },
  blocked: { blocked: true },
  default: undefined,
};
/** [modo, estado da organização, pode ligar]. */
const MATRIX: [ModuleReleaseMode, ModuleReleaseState, boolean][] = [
  ["closed", "released", false],
  ["closed", "blocked", false],
  ["closed", "default", false],
  ["selected", "released", true],
  ["selected", "blocked", false],
  ["selected", "default", false],
  ["all", "released", true],
  ["all", "blocked", false],
  ["all", "default", true],
];

let t: TestConvex<typeof schema>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubEnv("PLATFORM_ADMIN_EMAILS", ADMIN_EMAIL);
  t = convexTest(schema, modules);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const as = (userId: Id<"users">) => t.withIdentity({ subject: `${userId}|s1` });

async function seedOrg(slug: string, opts: { enabled?: boolean; catalog?: OrgCatalogSettings } = {}) {
  return await t.run(async (ctx) => {
    const organizationId = await ctx.db.insert("organizations", {
      name: slug,
      slug,
      settings: {
        timezone: "America/Sao_Paulo",
        currency: "BRL",
        ...(opts.enabled ? { modules: { catalog: true } } : {}),
        ...(opts.catalog ? { catalog: opts.catalog } : {}),
      },
      createdAt: NOW,
      updatedAt: NOW,
    });
    const admin = await ctx.db.insert("users", { email: `${slug}@example.test`, emailVerificationTime: NOW });
    await ctx.db.insert("teamMembers", {
      organizationId, userId: admin, name: "Ana", role: "admin", type: "human", status: "active", createdAt: NOW, updatedAt: NOW,
    });
    return { organizationId, admin };
  });
}
type Org = Awaited<ReturnType<typeof seedOrg>>;

const seedPlatformAdmin = () =>
  t.run((ctx) => ctx.db.insert("users", { email: ADMIN_EMAIL, name: "Dono", emailVerificationTime: NOW }));
const setMode = (mode: ModuleReleaseMode) =>
  t.mutation(internal.opsCatalog.internalSetCatalogReleaseMode, { mode, dryRun: false });
const toggle = (o: Org, catalog: boolean) =>
  as(o.admin).mutation(api.orgModules.setOrgModules, { organizationId: o.organizationId, modules: { catalog } });
const offered = (o: Org) => as(o.admin).query(api.orgModules.getModuleReleases, { organizationId: o.organizationId });
const orgDoc = (o: Org) => t.run(async (ctx) => (await ctx.db.get(o.organizationId))!);
const moduleOn = async (o: Org) => (await orgDoc(o)).settings.modules?.catalog === true;
const modeDocs = () => t.run((ctx) => ctx.db.query("platformModuleReleases").collect());
const adminAudit = () => t.run((ctx) => ctx.db.query("platformAdminAudit").collect());
const releaseAudits = (o: Org) =>
  t.run(async (ctx) =>
    (await ctx.db.query("auditLogs").withIndex("by_organization", (q) => q.eq("organizationId", o.organizationId)).collect()).filter(
      (l) => (l.metadata as { catalogRelease?: boolean } | undefined)?.catalogRelease === true,
    ),
  );

describe("regra", () => {
  test.each(MATRIX)("modo %s, organização %s: %s", (mode, state, expected) => {
    expect(canEnableCatalog(state, mode)).toBe(expected);
  });

  test("o bloqueio vence a liberação gravada junto", () => {
    const org = (catalog?: OrgCatalogSettings) => ({ settings: { timezone: "UTC", currency: "BRL", catalog } });
    expect(catalogReleaseStateOf(org({ released: true, blocked: true }))).toBe("blocked");
    expect(catalogReleaseStateOf(org({ released: false }))).toBe("default");
    expect(catalogReleaseStateOf(org())).toBe("default");
  });
});

describe("ligar o módulo", () => {
  test.each(MATRIX)("modo %s, organização %s: liga = %s, e a tela oferece o mesmo", async (mode, state, expected) => {
    await setMode(mode);
    const o = await seedOrg("org-a", { catalog: STORED[state] });
    expect(await offered(o)).toEqual({ catalog: expected });
    if (expected) expect((await toggle(o, true)).catalog).toBe(true);
    else await expect(toggle(o, true)).rejects.toThrow(REFUSED);
    expect(await moduleOn(o)).toBe(expected);
  });

  test("sem documento do modo: só a liberada liga", async () => {
    const free = await seedOrg("org-a", { catalog: { released: true } });
    const plain = await seedOrg("org-b");
    expect(await modeDocs()).toEqual([]);
    expect(await offered(free)).toEqual({ catalog: true });
    expect(await offered(plain)).toEqual({ catalog: false });
    await toggle(free, true);
    await expect(toggle(plain, true)).rejects.toThrow(REFUSED);
  });

  test("quem já está ligada nunca é recusada nem desligada; desligar sempre pode", async () => {
    const platformAdmin = await seedPlatformAdmin();
    const states = ["released", "default", "blocked"] as const;
    for (const mode of MODES) {
      for (const state of states) {
        const o = await seedOrg(`org-${mode}-${state}`, { enabled: true, catalog: { released: true } });
        await setMode(mode);
        await as(platformAdmin).mutation(api.platformModules.setOrgModuleRelease, {
          organizationId: o.organizationId, module: "catalog", state,
        });
        expect(await moduleOn(o), `${mode}/${state}`).toBe(true);
        expect((await toggle(o, true)).catalog, `${mode}/${state}`).toBe(true);
        expect((await toggle(o, false)).catalog, `${mode}/${state}`).toBe(false);
      }
    }
  });

  test("ligar com o módulo já ligado não grava liberação nem com o modo 'todas'", async () => {
    await setMode("all");
    const o = await seedOrg("org-a", { enabled: true });
    await toggle(o, true);
    expect((await orgDoc(o)).settings.catalog).toBeUndefined();
  });
});

describe("modo 'todas' grava a liberação na organização", () => {
  test("nova: ligada, liberada, Loja desligada, auditada; religa depois que o modo volta", async () => {
    await setMode("all");
    const o = await seedOrg("org-a");
    await toggle(o, true);
    expect((await orgDoc(o)).settings).toMatchObject({
      modules: { catalog: true },
      catalog: { released: true, extensions: { shop: false } },
    });
    const logs = await releaseAudits(o);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      actorType: "system", severity: "high", metadata: { viaGlobalMode: true }, changes: { after: { catalogReleased: true } },
    });

    await setMode("selected");
    await toggle(o, false);
    expect((await toggle(o, true)).catalog).toBe(true);
    expect(await releaseAudits(o)).toHaveLength(1);
  });

  test("a escolha gravada da Loja e o resto das configurações sobrevivem, junto de outro módulo no mesmo envio", async () => {
    await setMode("all");
    const o = await seedOrg("org-a", { catalog: { extensions: { shop: true }, aiSharesQuantity: true } });
    await as(o.admin).mutation(api.orgModules.setOrgModules, { organizationId: o.organizationId, modules: { catalog: true, units: true } });
    expect((await orgDoc(o)).settings).toMatchObject({
      modules: { catalog: true, units: true },
      catalog: { released: true, extensions: { shop: true }, aiSharesQuantity: true },
    });
  });

  test("mexer em outro módulo não libera ninguém", async () => {
    await setMode("all");
    const o = await seedOrg("org-a");
    await as(o.admin).mutation(api.orgModules.setOrgModules, { organizationId: o.organizationId, modules: { units: true } });
    expect((await orgDoc(o)).settings.catalog).toBeUndefined();
  });
});

describe("Loja, auditoria e outras escritas", () => {
  const setState = (admin: Id<"users">, o: Org, state: ModuleReleaseState) =>
    as(admin).mutation(api.platformModules.setOrgModuleRelease, { organizationId: o.organizationId, module: "catalog", state });
  const shopOf = async (o: Org) =>
    (await as(o.admin).query(api.catalogSettings.getSettings, { organizationId: o.organizationId })).extensions.shop;

  test.each([
    [true, ["released", "default", "released"]],
    [true, ["blocked", "default"]],
    [false, ["released", "default", "released"]],
    [false, ["blocked", "default"]],
  ] as const)("catálogo em uso sem escolha da Loja (released %s): %j nunca vira a Loja", async (released, steps) => {
    const admin = await seedPlatformAdmin();
    const o = await seedOrg("org-a", { enabled: true, catalog: { released } });
    const initial = await shopOf(o);
    expect(initial).toBe(!released);
    for (const state of steps) {
      await setState(admin, o, state);
      expect(await shopOf(o), state).toBe(initial);
    }
  });

  test("descrição da auditoria: retirar bloqueio, liberar bloqueada e modo 'todas'", async () => {
    const admin = await seedPlatformAdmin();
    const last = async (o: Org) => (await releaseAudits(o)).at(-1)!.description;

    const unblocked = await seedOrg("org-a", { catalog: { blocked: true } });
    await setState(admin, unblocked, "default");
    expect(await last(unblocked)).toBe("A plataforma retirou o bloqueio do catálogo");

    const released = await seedOrg("org-b", { catalog: { blocked: true } });
    await setState(admin, released, "released");
    expect(await last(released)).toBe("A plataforma liberou o catálogo para a organização");

    await setMode("all");
    const viaMode = await seedOrg("org-c");
    await toggle(viaMode, true);
    expect(await last(viaMode)).toBe("Liberação do catálogo aplicada pelo modo global da plataforma");
  });

  test.each(["blocked", "released"] as const)("%s sobrevive às outras escritas de settings", async (state) => {
    const o = await seedOrg("org-a", { enabled: true, catalog: STORED[state] });
    const organizationId = o.organizationId;
    const expectState = async (step: string) => expect(catalogReleaseStateOf(await orgDoc(o)), step).toBe(state);

    await as(o.admin).mutation(api.catalogSettings.updateSettings, { organizationId, patch: { aiSharesQuantity: true } });
    await expectState("catalogSettings.updateSettings");
    await as(o.admin).mutation(api.organizations.updateOrganization, {
      organizationId, settings: { timezone: "America/Sao_Paulo", currency: "USD" },
    });
    await expectState("organizations.updateOrganization");
    // O modelo "Loja" é o que escreve em `settings.catalog` (nome do item e extensão).
    await as(o.admin).mutation(api.catalogFields.applyTemplate, { organizationId, template: "loja" });
    await expectState("catalogFields.applyTemplate");

    expect((await orgDoc(o)).settings).toMatchObject({
      currency: "USD",
      catalog: { ...STORED[state], aiSharesQuantity: true, template: "loja", extensions: { shop: true } },
    });
  });
});

describe("platformModules", () => {
  test("só o super-admin", async () => {
    const o = await seedOrg("org-a");
    for (const who of [t, as(o.admin)]) {
      await expect(who.query(api.platformModules.getModuleReleases, {})).rejects.toThrow(PLATFORM_ADMIN_DENIED);
      await expect(who.mutation(api.platformModules.setModuleReleaseMode, { module: "catalog", mode: "all" })).rejects.toThrow(PLATFORM_ADMIN_DENIED);
      await expect(
        who.mutation(api.platformModules.setOrgModuleRelease, { organizationId: o.organizationId, module: "catalog", state: "released" }),
      ).rejects.toThrow(PLATFORM_ADMIN_DENIED);
    }
    expect(await modeDocs()).toEqual([]);
    expect((await orgDoc(o)).settings.catalog).toBeUndefined();
  });

  test("membro comum e e-mail da lista sem confirmação são recusados nas três funções", async () => {
    const o = await seedOrg("org-a");
    const { member, unverified } = await t.run(async (ctx) => {
      const member = await ctx.db.insert("users", { email: "bia@example.test", emailVerificationTime: NOW });
      await ctx.db.insert("teamMembers", {
        organizationId: o.organizationId, userId: member, name: "Bia", role: "agent", type: "human", status: "active",
        createdAt: NOW, updatedAt: NOW,
      });
      const unverified = await ctx.db.insert("users", { email: ADMIN_EMAIL, name: "Sem confirmação" });
      return { member, unverified };
    });
    for (const who of [as(member), as(unverified)]) {
      await expect(who.query(api.platformModules.getModuleReleases, {})).rejects.toThrow(PLATFORM_ADMIN_DENIED);
      await expect(who.mutation(api.platformModules.setModuleReleaseMode, { module: "catalog", mode: "all" })).rejects.toThrow(PLATFORM_ADMIN_DENIED);
      await expect(
        who.mutation(api.platformModules.setOrgModuleRelease, { organizationId: o.organizationId, module: "catalog", state: "released" }),
      ).rejects.toThrow(PLATFORM_ADMIN_DENIED);
    }
    expect(await modeDocs()).toEqual([]);
    expect((await orgDoc(o)).settings.catalog).toBeUndefined();
    expect(await adminAudit()).toEqual([]);
  });

  test("modo: grava uma linha só, audita a troca e repetir não faz nada", async () => {
    const admin = await seedPlatformAdmin();
    const set = (mode: ModuleReleaseMode) => as(admin).mutation(api.platformModules.setModuleReleaseMode, { module: "catalog", mode });
    expect(await set("selected")).toEqual({ before: "selected", after: "selected", changed: false });
    expect(await modeDocs()).toEqual([]);
    expect(await set("all")).toEqual({ before: "selected", after: "all", changed: true });
    expect(await set("all")).toEqual({ before: "all", after: "all", changed: false });
    expect(await set("closed")).toEqual({ before: "all", after: "closed", changed: true });
    expect(await modeDocs()).toMatchObject([{ module: "catalog", mode: "closed", updatedAt: NOW }]);
    const audit = await adminAudit();
    expect(audit).toHaveLength(2);
    expect(audit[0]).toMatchObject({ actorUserId: admin, action: "module.release_mode", targetType: "platformModule", targetId: "catalog" });
  });

  test("organização: released, blocked e default trocam entre si; repetir não gera auditoria", async () => {
    const admin = await seedPlatformAdmin();
    const o = await seedOrg("org-a");
    const set = (state: ModuleReleaseState) =>
      as(admin).mutation(api.platformModules.setOrgModuleRelease, { organizationId: o.organizationId, module: "catalog", state });
    const stored = async () => (await orgDoc(o)).settings.catalog;

    expect(await set("default")).toEqual({ before: "default", after: "default", changed: false, moduleEnabled: false });
    expect(await stored()).toBeUndefined();
    expect(await set("released")).toEqual({ before: "default", after: "released", changed: true, moduleEnabled: false });
    expect(await stored()).toEqual({ released: true, extensions: { shop: false } });
    expect(await set("blocked")).toMatchObject({ before: "released", after: "blocked", changed: true });
    expect(await stored()).toEqual({ released: false, blocked: true, extensions: { shop: false } });
    await setMode("all");
    await expect(toggle(o, true)).rejects.toThrow(REFUSED);
    expect(await set("blocked")).toMatchObject({ changed: false });
    expect(await set("released")).toMatchObject({ before: "blocked", after: "released" });
    expect(await stored()).toEqual({ released: true, extensions: { shop: false } });
    await set("blocked");
    expect(await set("default")).toMatchObject({ before: "blocked", after: "default" });
    expect(await stored()).toEqual({ released: false, extensions: { shop: false } });

    expect(await releaseAudits(o)).toHaveLength(5);
    const audit = await adminAudit();
    expect(audit).toHaveLength(5);
    expect(audit[0]).toMatchObject({ actorUserId: admin, action: "module.org_release", targetType: "organization", targetId: o.organizationId });
  });

  test("bloquear não muda a Loja de quem usa o catálogo sem ter escolhido", async () => {
    const admin = await seedPlatformAdmin();
    for (const released of [true, false]) {
      const o = await seedOrg(`org-${released}`, { enabled: true, catalog: { released } });
      const shop = async () =>
        (await as(o.admin).query(api.catalogSettings.getSettings, { organizationId: o.organizationId })).extensions.shop;
      expect(await shop()).toBe(!released);
      await as(admin).mutation(api.platformModules.setOrgModuleRelease, { organizationId: o.organizationId, module: "catalog", state: "blocked" });
      expect(await shop()).toBe(!released);
    }
  });

  test("organização inexistente é recusada", async () => {
    const admin = await seedPlatformAdmin();
    const o = await seedOrg("org-a");
    await t.run((ctx) => ctx.db.delete(o.organizationId));
    await expect(
      as(admin).mutation(api.platformModules.setOrgModuleRelease, { organizationId: o.organizationId, module: "catalog", state: "released" }),
    ).rejects.toThrow(/não encontrada/);
  });

  test("getModuleReleases conta ligadas, liberadas e bloqueadas", async () => {
    const admin = await seedPlatformAdmin();
    const get = () => as(admin).query(api.platformModules.getModuleReleases, {});
    const zero = { organizations: 0, enabled: 0, released: 0, blocked: 0 };
    expect(await get()).toEqual({ modules: [{ module: "catalog", mode: "selected", updatedAt: null, counts: zero, countsTruncated: false }] });
    await seedOrg("org-a", { enabled: true, catalog: { released: true } });
    await seedOrg("org-b", { catalog: { released: true } });
    await seedOrg("org-c", { enabled: true, catalog: { blocked: true } });
    await seedOrg("org-d");
    await setMode("all");
    expect(await get()).toEqual({
      modules: [
        {
          module: "catalog", mode: "all", updatedAt: NOW,
          counts: { organizations: 4, enabled: 2, released: 2, blocked: 1 }, countsTruncated: false,
        },
      ],
    });
  });

  test("getModuleReleases avisa quando há mais organizações do que o teto", async () => {
    const admin = await seedPlatformAdmin();
    await t.run(async (ctx) => {
      for (let i = 0; i < 1001; i++) {
        await ctx.db.insert("organizations", {
          name: "Loja", slug: `loja-${i}`, settings: { timezone: "UTC", currency: "BRL" }, createdAt: NOW, updatedAt: NOW,
        });
      }
    });
    const [catalog] = (await as(admin).query(api.platformModules.getModuleReleases, {})).modules;
    expect(catalog).toMatchObject({ countsTruncated: true, counts: { organizations: 1000 } });
  });

  test("detalhe da organização traz a liberação", async () => {
    const admin = await seedPlatformAdmin();
    const detail = async (o: Org) =>
      (await as(admin).query(api.platformAdmin.getOrganization, { organizationId: o.organizationId }))!.catalogRelease;
    const o = await seedOrg("org-a");
    const blocked = await seedOrg("org-b", { enabled: true, catalog: { blocked: true } });
    expect(await detail(o)).toEqual({ state: "default", moduleEnabled: false, canEnable: false, mode: "selected" });
    await setMode("all");
    expect(await detail(o)).toEqual({ state: "default", moduleEnabled: false, canEnable: true, mode: "all" });
    expect(await detail(blocked)).toEqual({ state: "blocked", moduleEnabled: true, canEnable: false, mode: "all" });
  });
});

describe("ops", () => {
  test("prévia por padrão não grava nada", async () => {
    const o = await seedOrg("org-a");
    expect(await t.mutation(internal.opsCatalog.internalSetCatalogReleaseMode, { mode: "all" })).toEqual({
      dryRun: true, applied: false, before: "selected", after: "all",
    });
    expect(
      await t.mutation(internal.opsCatalog.internalSetCatalogReleaseState, { organizationId: o.organizationId, state: "blocked" }),
    ).toEqual({ dryRun: true, applied: false, before: "default", after: "blocked", moduleEnabled: false });
    expect(await modeDocs()).toEqual([]);
    expect((await orgDoc(o)).settings.catalog).toBeUndefined();
    expect(await releaseAudits(o)).toEqual([]);
  });

  test("aplicam, e repetir não aplica de novo", async () => {
    const o = await seedOrg("org-a");
    expect(await setMode("closed")).toMatchObject({ applied: true, before: "selected", after: "closed" });
    expect(await setMode("closed")).toMatchObject({ applied: false, before: "closed" });
    const block = () =>
      t.mutation(internal.opsCatalog.internalSetCatalogReleaseState, { organizationId: o.organizationId, state: "blocked", dryRun: false });
    expect(await block()).toEqual({ dryRun: false, applied: true, before: "default", after: "blocked", moduleEnabled: false });
    expect(await block()).toMatchObject({ applied: false });
    expect(await releaseAudits(o)).toHaveLength(1);
  });

  test("internalSetCatalogReleased: retirar não desbloqueia, liberar desbloqueia", async () => {
    const o = await seedOrg("org-a", { catalog: { blocked: true } });
    const run = (released: boolean) =>
      t.mutation(internal.opsCatalog.internalSetCatalogReleased, { organizationId: o.organizationId, released, dryRun: false });
    expect(await run(false)).toMatchObject({ applied: false, before: false, stateBefore: "blocked", stateAfter: "blocked" });
    expect((await orgDoc(o)).settings.catalog).toEqual({ blocked: true });
    expect(await run(true)).toMatchObject({ applied: true, before: false, after: true, stateBefore: "blocked", stateAfter: "released" });
    expect((await orgDoc(o)).settings.catalog).toEqual({ released: true, extensions: { shop: false } });
  });

  test("internalSetCatalogReleased: a prévia de organização bloqueada mostra o bloqueio e não grava", async () => {
    const o = await seedOrg("org-a", { catalog: { blocked: true } });
    const preview = (released: boolean) =>
      t.mutation(internal.opsCatalog.internalSetCatalogReleased, { organizationId: o.organizationId, released });
    expect(await preview(true)).toEqual({
      dryRun: true, applied: false, before: false, after: true,
      stateBefore: "blocked", stateAfter: "released", moduleEnabled: false,
    });
    expect(await preview(false)).toMatchObject({ applied: false, stateBefore: "blocked", stateAfter: "blocked" });
    expect((await orgDoc(o)).settings.catalog).toEqual({ blocked: true });
    expect(await releaseAudits(o)).toEqual([]);
  });

  test("internalSetCatalogReleased: estados fora do bloqueio", async () => {
    const o = await seedOrg("org-a");
    const run = (released: boolean) =>
      t.mutation(internal.opsCatalog.internalSetCatalogReleased, { organizationId: o.organizationId, released, dryRun: false });
    expect(await run(false)).toMatchObject({ applied: false, stateBefore: "default", stateAfter: "default" });
    expect(await run(true)).toMatchObject({ applied: true, stateBefore: "default", stateAfter: "released" });
    expect(await run(false)).toMatchObject({ applied: true, stateBefore: "released", stateAfter: "default" });
  });

  test("uma segunda linha do modo não derruba a leitura nem o ligar", async () => {
    await t.run(async (ctx) => {
      for (const mode of ["all", "closed"] as const) {
        await ctx.db.insert("platformModuleReleases", { module: "catalog", mode, updatedAt: NOW });
      }
    });
    const o = await seedOrg("org-a");
    expect(await offered(o)).toEqual({ catalog: true });
    expect((await toggle(o, true)).catalog).toBe(true);
    expect(await setMode("selected")).toMatchObject({ applied: true, before: "all", after: "selected" });
    expect((await modeDocs()).map((d) => d.mode)).toEqual(["selected", "closed"]);
  });

  test("o backfill de liberação pula organização bloqueada", async () => {
    const o = await seedOrg("org-a", { enabled: true, catalog: { blocked: true } });
    expect(await t.mutation(internal.opsCatalog.internalBackfillCatalogReleased, { dryRun: false })).toMatchObject({ written: 0 });
    expect((await orgDoc(o)).settings.catalog).toEqual({ blocked: true });
  });
});

test("blocked não entra pelas configurações da organização", async () => {
  const o = await seedOrg("org-a", { enabled: true, catalog: { blocked: true } });
  await expect(
    as(o.admin).mutation(api.catalogSettings.updateSettings, { organizationId: o.organizationId, patch: { blocked: false } as never }),
  ).rejects.toThrow();
  await as(o.admin).mutation(api.catalogSettings.updateSettings, { organizationId: o.organizationId, patch: { aiSharesQuantity: true } });
  expect((await orgDoc(o)).settings.catalog).toEqual({ blocked: true, aiSharesQuantity: true });
});
