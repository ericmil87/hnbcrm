/// <reference types="vite/client" />
/** Configurações do módulo Catálogo, liberação por organização (D-I) e os ops de liberação. */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { CATALOG_MANAGE_DENIED } from "./lib/catalogAccess";
import schema from "./schema";
import { DEFAULT_PERMISSIONS, type Permissions } from "./lib/permissions";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

type OrgOpts = { enabled?: boolean; released?: boolean };

async function seed(t: TestConvex<typeof schema>, slug: string, opts: OrgOpts = {}) {
  const { enabled = true, released = true } = opts;
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: slug,
      slug,
      settings: {
        timezone: "America/Sao_Paulo",
        currency: "BRL",
        modules: { catalog: enabled },
        catalog: { released },
      },
      createdAt: now,
      updatedAt: now,
    });
    const mk = async (name: string, role: "admin" | "manager" | "agent", permissions?: Permissions) => {
      const userId = await ctx.db.insert("users", { email: `${slug}-${name}@example.test` });
      await ctx.db.insert("teamMembers", {
        organizationId, userId, name, email: `${slug}-${name}@example.test`, role, type: "human", status: "active",
        ...(permissions ? { permissions } : {}), createdAt: now, updatedAt: now,
      });
      return userId;
    };
    return {
      organizationId,
      admin: await mk("admin", "admin"),
      manager: await mk("gerente", "manager"),
      agent: await mk("atendente", "agent"),
      blind: await mk("sem", "agent", { ...DEFAULT_PERMISSIONS.agent, catalog: "none" }),
    };
  });
}

const as = (t: TestConvex<typeof schema>, userId: Id<"users">) => t.withIdentity({ subject: `${userId}|s1` });
const storedCatalog = (t: TestConvex<typeof schema>, id: Id<"organizations">) =>
  t.run(async (ctx) => (await ctx.db.get(id))!.settings.catalog);
const audits = (t: TestConvex<typeof schema>, id: Id<"organizations">) =>
  t.run(async (ctx) =>
    (await ctx.db.query("auditLogs").withIndex("by_organization", (q) => q.eq("organizationId", id)).collect()).filter(
      (l) => l.entityType === "organization",
    ),
  );

describe("catalogSettings.getSettings", () => {
  test("membro com catalog:view recebe o objeto completo com os padrões", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, "org-a");
    const out = await as(t, s.agent).query(api.catalogSettings.getSettings, { organizationId: s.organizationId });
    expect(out).toEqual({
      enabled: true,
      released: true,
      labels: { singular: "Item", plural: "Itens" },
      customLabels: false,
      template: null,
      memberItems: { enabled: false, allowAdmins: false, allowTeam: false, defaultVisibility: "team", teamUpdatesAvailability: false },
      extensions: { shop: false },
      aiSharesQuantity: false,
    });
  });

  test("módulo desligado ou sem catalog:view: nada gravado aparece, só enabled e released", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, "org-a");
    await as(t, s.admin).mutation(api.catalogSettings.updateSettings, {
      organizationId: s.organizationId, patch: { labels: { singular: "Imóvel", plural: "Imóveis" }, aiSharesQuantity: true },
    });
    const blind = await as(t, s.blind).query(api.catalogSettings.getSettings, { organizationId: s.organizationId });
    expect(blind).toMatchObject({ enabled: true, released: true, customLabels: false, aiSharesQuantity: false });

    const off = await seed(t, "org-b", { enabled: false, released: false });
    expect(await as(t, off.admin).query(api.catalogSettings.getSettings, { organizationId: off.organizationId })).toMatchObject({
      enabled: false, released: false, customLabels: false,
    });
  });

  test("outra organização é recusada", async () => {
    const t = convexTest(schema, modules);
    const a = await seed(t, "org-a");
    const b = await seed(t, "org-b");
    await expect(as(t, b.admin).query(api.catalogSettings.getSettings, { organizationId: a.organizationId })).rejects.toThrow();
  });
});

describe("catalogSettings.updateSettings", () => {
  test("exige catalog:manage, módulo ligado e a própria organização", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, "org-a");
    const other = await seed(t, "org-b");
    const args = { organizationId: s.organizationId, patch: { aiSharesQuantity: true } };
    for (const who of [s.manager, s.agent, s.blind]) {
      await expect(as(t, who).mutation(api.catalogSettings.updateSettings, args)).rejects.toThrow(CATALOG_MANAGE_DENIED);
    }
    await expect(as(t, other.admin).mutation(api.catalogSettings.updateSettings, args)).rejects.toThrow(/Not authorized/);
    const off = await seed(t, "org-c", { enabled: false });
    await expect(
      as(t, off.admin).mutation(api.catalogSettings.updateSettings, { organizationId: off.organizationId, patch: args.patch }),
    ).rejects.toThrow(/Módulo não habilitado/);
    expect(await storedCatalog(t, s.organizationId)).toEqual({ released: true });
  });

  test("released e template não entram pelo patch", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, "org-a", { released: false });
    for (const patch of [{ released: true }, { template: "loja" }]) {
      await expect(
        as(t, s.admin).mutation(api.catalogSettings.updateSettings, { organizationId: s.organizationId, patch: patch as never }),
      ).rejects.toThrow();
    }
    expect(await storedCatalog(t, s.organizationId)).toEqual({ released: false });
  });

  test("nomes: apara, junta com o gravado, vazio nos dois volta ao padrão; audita antes e depois", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, "org-a");
    const update = (patch: object) =>
      as(t, s.admin).mutation(api.catalogSettings.updateSettings, { organizationId: s.organizationId, patch });

    await update({ labels: { singular: "  Imóvel ", plural: "Imóveis" }, extensions: { shop: true } });
    await update({ labels: { singular: "Casa" } });
    expect(await storedCatalog(t, s.organizationId)).toEqual({
      released: true, labels: { singular: "Casa", plural: "Imóveis" }, extensions: { shop: true },
    });

    const log = (await audits(t, s.organizationId)).at(-1)!;
    expect(log).toMatchObject({
      severity: "medium",
      changes: { before: { labels: { singular: "Imóvel" } }, after: { labels: { singular: "Casa" } } },
      metadata: { catalogSettings: true, fields: ["labels"] },
    });

    await update({ labels: { singular: "", plural: "  " } });
    expect(await storedCatalog(t, s.organizationId)).toEqual({ released: true, extensions: { shop: true } });
  });

  test("nomes inválidos são recusados com mensagem", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, "org-a");
    const update = (labels: object) =>
      as(t, s.admin).mutation(api.catalogSettings.updateSettings, { organizationId: s.organizationId, patch: { labels } });
    await expect(update({ singular: "Só um" })).rejects.toThrow(/singular e no plural/);
    await expect(update({ singular: "", plural: "Itens" })).rejects.toThrow(/singular e no plural/);
    await expect(update({ singular: "a".repeat(41), plural: "b" })).rejects.toThrow(/no máximo 40/);
    await expect(update({ singular: "a\nb", plural: "c" })).rejects.toThrow(/quebra de linha/);
    expect(await storedCatalog(t, s.organizationId)).toEqual({ released: true });
  });

  test("itens dos membros: a visibilidade padrão precisa ser permitida", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, "org-a");
    const update = (memberItems: object) =>
      as(t, s.admin).mutation(api.catalogSettings.updateSettings, { organizationId: s.organizationId, patch: { memberItems } });

    await expect(update({ enabled: true })).rejects.toThrow(/pelo menos um nível/);
    await expect(update({ enabled: true, allowAdmins: true })).rejects.toThrow(/padrão precisa ser/);
    await update({ enabled: true, allowAdmins: true, defaultVisibility: "admins" });
    await expect(update({ allowAdmins: false, allowTeam: true })).rejects.toThrow(/padrão precisa ser/);
    // desligar não confere os níveis, e o resto continua gravado
    await update({ enabled: false });
    await update({ teamUpdatesAvailability: true });
    expect((await storedCatalog(t, s.organizationId))!.memberItems).toEqual({
      enabled: false, allowAdmins: true, defaultVisibility: "admins", teamUpdatesAvailability: true,
    });
  });
});

describe("liberação por organização (D-I)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const toggle = (t: TestConvex<typeof schema>, s: { admin: Id<"users">; organizationId: Id<"organizations"> }, catalog: boolean) =>
    as(t, s.admin).mutation(api.orgModules.setOrgModules, { organizationId: s.organizationId, modules: { catalog } });

  test("sem liberação não liga; liberada liga; desligar sempre pode", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, "org-a", { enabled: false, released: false });
    const releases = () => as(t, s.admin).query(api.orgModules.getModuleReleases, { organizationId: s.organizationId });
    expect(await releases()).toEqual({ catalog: false });
    await expect(toggle(t, s, true)).rejects.toThrow(/não está liberado/);

    await t.mutation(internal.opsCatalog.internalSetCatalogReleased, {
      organizationId: s.organizationId, released: true, dryRun: false,
    });
    expect(await releases()).toEqual({ catalog: true });
    expect((await toggle(t, s, true)).catalog).toBe(true);
    expect((await toggle(t, s, false)).catalog).toBe(false);
  });

  test("quem já está ligada sem liberação continua; só a religada é recusada", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, "org-a", { enabled: true, released: false });
    expect((await toggle(t, s, true)).catalog).toBe(true);
    expect((await toggle(t, s, false)).catalog).toBe(false);
    await expect(toggle(t, s, true)).rejects.toThrow(/não está liberado/);
  });

  test("internalSetCatalogReleased: prévia por padrão, antes/depois e auditoria alta", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, "org-a", { released: false });
    const run = (args: object) =>
      t.mutation(internal.opsCatalog.internalSetCatalogReleased, { organizationId: s.organizationId, released: true, ...args });
    expect(await run({})).toEqual({
      dryRun: true, applied: false, before: false, after: true,
      stateBefore: "default", stateAfter: "released", moduleEnabled: true,
    });
    expect(await storedCatalog(t, s.organizationId)).toEqual({ released: false });
    expect(await run({ dryRun: false })).toMatchObject({ applied: true });
    expect(await run({ dryRun: false })).toMatchObject({ applied: false, before: true });
    const logs = await audits(t, s.organizationId);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ severity: "high", actorType: "system", changes: { after: { catalogReleased: true } } });
  });

  test("backfill marca só as organizações com o módulo ligado, em páginas, e é idempotente", async () => {
    const t = convexTest(schema, modules);
    const on1 = await seed(t, "org-a", { released: false });
    const off = await seed(t, "org-b", { enabled: false, released: false });
    const on2 = await seed(t, "org-c", { released: false });
    const run = async (args: object) => {
      const out = await t.mutation(internal.opsCatalog.internalBackfillCatalogReleased, { pageSize: 1, ...args });
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      return out;
    };
    await run({ countAll: true });
    expect(await storedCatalog(t, on1.organizationId)).toEqual({ released: false });

    await run({ dryRun: false });
    // Quem já usava o catálogo fica com a extensão Loja ligada: as abas e as ferramentas de pedido não somem.
    expect(await storedCatalog(t, on1.organizationId)).toEqual({ released: true, extensions: { shop: true } });
    expect(await storedCatalog(t, on2.organizationId)).toEqual({ released: true, extensions: { shop: true } });
    expect(await storedCatalog(t, off.organizationId)).toEqual({ released: false });

    // Org liberada depois, que ainda não escolheu: repetir a operação não liga a Loja nela.
    const fresh = await seed(t, "org-d", { released: true });
    await run({ dryRun: false });
    expect(await storedCatalog(t, fresh.organizationId)).toEqual({ released: true });
    expect(await audits(t, on1.organizationId)).toHaveLength(1);
  });

  const shopOn = (t: TestConvex<typeof schema>, s: { agent: Id<"users">; organizationId: Id<"organizations"> }) =>
    as(t, s.agent)
      .query(api.catalogSettings.getSettings, { organizationId: s.organizationId })
      .then((settings) => settings.extensions.shop);

  test.each([true, false])("mudar a liberação (era %s) não liga nem desliga a Loja de quem não escolheu", async (released) => {
    const t = convexTest(schema, modules);
    const s = await seed(t, "org-a", { released });
    const before = await shopOn(t, s);
    expect(before).toBe(!released);
    await t.mutation(internal.opsCatalog.internalSetCatalogReleased, { organizationId: s.organizationId, released: !released, dryRun: false });
    expect(await shopOn(t, s)).toBe(before);
    expect(await storedCatalog(t, s.organizationId)).toEqual({ released: !released, extensions: { shop: before } });
  });

  test("a escolha gravada da Loja sobrevive à liberação", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, "org-a", { released: true });
    await as(t, s.admin).mutation(api.catalogSettings.updateSettings, { organizationId: s.organizationId, patch: { extensions: { shop: true } } });
    await t.mutation(internal.opsCatalog.internalSetCatalogReleased, { organizationId: s.organizationId, released: false, dryRun: false });
    expect(await shopOn(t, s)).toBe(true);
  });

  test("ligar o módulo grava a Loja desligada só se nada foi escolhido; outro módulo não grava nada do catálogo", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, "org-a", { enabled: false });
    await as(t, s.admin).mutation(api.orgModules.setOrgModules, { organizationId: s.organizationId, modules: { units: true } });
    expect(await storedCatalog(t, s.organizationId)).toEqual({ released: true });
    await toggle(t, s, true);
    expect(await storedCatalog(t, s.organizationId)).toEqual({ released: true, extensions: { shop: false } });
    await as(t, s.admin).mutation(api.catalogSettings.updateSettings, { organizationId: s.organizationId, patch: { extensions: { shop: true } } });
    await toggle(t, s, false);
    await toggle(t, s, true);
    expect(await shopOn(t, s)).toBe(true);
  });
});
