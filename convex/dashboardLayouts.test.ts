/// <reference types="vite/client" />
import { convexTest, type TestConvex } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { BACKUP_TABLES } from "./exports";
import { EXCLUDED_BACKUP_TABLES } from "./lib/exportSanitize";
import { DEFAULT_PERMISSIONS } from "./lib/permissions";
import {
  resolveLayout,
  validateLayoutItems,
  type LayoutItem,
  type LayoutItemConfig,
} from "./lib/dashboardLayout";
import { LAYOUT_TEMPLATES, MAX_PAGES_PER_ORG } from "./lib/widgetCatalog";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

beforeEach(() => vi.stubEnv("REPORTS_V2", "on"));
afterEach(() => vi.unstubAllEnvs());

const card = (key: string, widgetId = "new_leads", size: LayoutItem["size"] = "P"): LayoutItem => ({ key, widgetId, size });
const many = (n: number) => Array.from({ length: n }, (_, i) => card(`k${i}`));
const config = (extra: Partial<LayoutItemConfig> = {}): LayoutItemConfig => ({
  metric: "sales", splitBy: "total", period: "page", view: "number", ...extra,
});
const custom = (key: string, extra: Partial<LayoutItemConfig> = {}, size: LayoutItem["size"] = "M"): LayoutItem => ({
  key, widgetId: "custom_card", size, config: config(extra),
});
const manager = { canSeeTeam: true, reportsModuleOn: true, surface: "painel" as const, existingItems: [] as LayoutItem[] };

describe("validateLayoutItems", () => {
  test("30 cartões aceitos, 31 recusados", () => {
    expect(validateLayoutItems(many(30), manager).ok).toBe(true);
    expect(validateLayoutItems(many(31), manager)).toEqual({ ok: false, error: "Cada página aceita até 30 cartões" });
  });

  test.each<[string, LayoutItem]>([
    ["combinação fora do registro", custom("a", { metric: "response_time", splitBy: "member", view: "bars" })],
    ["forma que não serve à divisão", custom("a", { view: "line" })],
    ["campo personalizado sem fieldKey", custom("a", { splitBy: "custom_field", view: "bars" })],
    ["fieldKey grande demais", custom("a", { splitBy: "custom_field", view: "bars", fieldKey: "x".repeat(101) })],
    ["cartão criado sem config", card("a", "custom_card", "M")],
    ["config em cartão pronto", { ...card("a"), config: config() }],
    ["tamanho não permitido", card("a", "new_leads", "G")],
    ["cartão da ficha no Painel", card("a", "member_pending", "M")],
  ])("recusa %s", (_, item) => {
    expect(validateLayoutItems([item], manager).ok).toBe(false);
  });

  test("chave repetida", () => {
    expect(validateLayoutItems([card("a"), card("a")], manager).ok).toBe(false);
  });

  test("splitBy ausente vira total; título é aparado", () => {
    const result = validateLayoutItems([custom("a", { splitBy: undefined, title: "  Meu  " })], manager);
    expect(result.ok && result.items[0].config).toMatchObject({ splitBy: "total", title: "Meu" });
  });

  test("desconhecido novo entra sem config; o salvo mantém a dele", () => {
    const future: LayoutItem = { key: "f", widgetId: "do_futuro", size: "M", config: config({ metric: "outra" }) };
    const fresh = validateLayoutItems([future], manager);
    expect(fresh.ok && fresh.items).toEqual([{ key: "f", widgetId: "do_futuro", size: "M" }]);
    const kept = validateLayoutItems([{ ...future, size: "G", hidden: true, config: config() }], {
      ...manager,
      existingItems: [future],
    });
    expect(kept.ok && kept.items).toEqual([{ ...future, size: "G", hidden: true }]);
  });

  test("módulo desligado: o cartão criado já salvo é preservado, um novo ou alterado não entra", () => {
    const stored = [card("a"), custom("c"), card("b")];
    const off = { ...manager, reportsModuleOn: false, existingItems: stored };
    const result = validateLayoutItems([card("b"), card("a")], off);
    expect(result.ok && result.items.map((i) => i.key)).toEqual(["b", "c", "a"]);
    expect(validateLayoutItems([custom("c")], off).ok).toBe(true);
    expect(validateLayoutItems([custom("c", { metric: "new_leads" })], off).ok).toBe(false);
    expect(validateLayoutItems([custom("novo")], off).ok).toBe(false);
  });

  test("preservado não colide com chave nova e tem teto", () => {
    const stored = [card("a", "do_futuro")];
    const result = validateLayoutItems([card("a")], { ...manager, existingItems: stored });
    expect(result.ok && result.items.map((i) => i.key).sort()).toEqual(["a", "a~2"]);
    const huge = Array.from({ length: 31 }, (_, i) => card(`u${i}`, "do_futuro"));
    expect(validateLayoutItems(many(30), { ...manager, existingItems: huge }).ok).toBe(false);
  });
});

describe("resolveLayout", () => {
  const base = { industry: "imobiliaria", surface: "painel" as const };
  const ids = (items: LayoutItem[]) => items.map((i) => i.widgetId);

  test("pessoa, depois conta, depois modelo do ramo por papel", () => {
    const personal = { items: [card("p")] };
    const org = { items: [card("o")] };
    expect(resolveLayout({ ...base, role: "gestor", personal, org })).toMatchObject({ source: "member", items: personal.items });
    expect(resolveLayout({ ...base, role: "gestor", org })).toMatchObject({ source: "org", items: org.items });
    const boss = resolveLayout({ ...base, role: "gestor" });
    expect(boss.source).toBe("template");
    expect(ids(boss.items)).toEqual(ids(LAYOUT_TEMPLATES.imobiliaria.gestor.painel as LayoutItem[]));
    expect(ids(resolveLayout({ ...base, role: "atendente" }).items)).toContain("my_waiting");
  });

  test("sem ramo cai no modelo padrão; página própria não tem modelo", () => {
    const fallback = resolveLayout({ industry: undefined, surface: "relatorios", role: "gestor" });
    expect(ids(fallback.items)).toEqual(ids(LAYOUT_TEMPLATES.servicos.gestor.relatorios.overview as LayoutItem[]));
    expect(resolveLayout({ industry: undefined, surface: "relatorios", role: "gestor", pageKey: "p_x" }).items).toEqual([]);
  });
});

// ── Funções ─────────────────────────────────────────────────────────────────

type T = TestConvex<typeof schema>;
type Person = { userId: Id<"users">; memberId: Id<"teamMembers"> };

async function seed(t: T, opts: { central?: boolean; industry?: string; slug?: string } = {}) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const slug = opts.slug ?? "org-a";
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org",
      slug,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { central: opts.central === true } },
      ...(opts.industry ? { onboardingMeta: { industry: opts.industry } } : {}),
      createdAt: now,
      updatedAt: now,
    });
    const add = async (role: "admin" | "manager" | "agent" | "ai", extra: { removedAt?: number } = {}): Promise<Person> => {
      const userId = await ctx.db.insert("users", { email: `${role}-${slug}@example.test` });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId, name: `Pessoa ${role}`, role, type: role === "ai" ? "ai" : "human",
        status: "active", createdAt: now, updatedAt: now, ...extra,
      });
      return { userId, memberId };
    };
    return {
      organizationId,
      admin: await add("admin"),
      agent: await add("agent"),
      other: await add("agent"),
      ai: await add("ai"),
      removed: await add("admin", { removedAt: now }),
    };
  });
}

const as = (t: T, p: Person) => t.withIdentity({ subject: `${p.userId}|s1` });
const rows = (t: T) => t.run(async (ctx) => await ctx.db.query("dashboardLayouts").collect());

describe("dashboardLayouts", () => {
  test("cartão desconhecido sobrevive a salvar", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("dashboardLayouts", {
        organizationId: s.organizationId, surface: "painel", scope: "member", memberId: s.admin.memberId,
        schemaVersion: 1, updatedAt: 0, updatedBy: s.admin.memberId,
        items: [card("a"), { key: "f", widgetId: "do_futuro", size: "M", config: config() }, card("b", "sales")],
      });
    });
    const before = await as(t, s.admin).query(api.dashboardLayouts.get, { organizationId: s.organizationId, surface: "painel" });
    expect(before.pages[0].items.map((i) => i.key)).toEqual(["a", "b"]);

    await as(t, s.admin).mutation(api.dashboardLayouts.saveMine, {
      organizationId: s.organizationId, surface: "painel", items: [card("b", "sales"), card("a")],
    });
    const [doc] = await rows(t);
    expect(doc.items.map((i) => i.key)).toEqual(["b", "f", "a"]);
    expect(doc.items[1]).toEqual({ key: "f", widgetId: "do_futuro", size: "M", config: config() });
  });

  test("o primeiro salvar pessoal carrega o desconhecido do padrão da conta", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("dashboardLayouts", {
        organizationId: s.organizationId, surface: "painel", scope: "org", schemaVersion: 1,
        updatedAt: 0, updatedBy: s.admin.memberId, items: [card("a"), card("f", "do_futuro")],
      });
    });
    await as(t, s.agent).mutation(api.dashboardLayouts.saveMine, {
      organizationId: s.organizationId, surface: "painel", items: [card("a")],
    });
    const mine = (await rows(t)).find((d) => d.scope === "member")!;
    expect(mine.items.map((i) => i.widgetId)).toEqual(["new_leads", "do_futuro"]);
  });

  test("resolução: modelo do ramo, padrão da conta, pessoal e restaurar", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { industry: "saude" });
    const get = (p: Person) =>
      as(t, p).query(api.dashboardLayouts.get, { organizationId: s.organizationId, surface: "painel" });

    const first = await get(s.agent);
    expect(first).toMatchObject({ canSeeTeam: false, canSaveOrgDefault: false, template: { segment: "clinica", role: "atendente" } });
    expect(first.pages[0].source).toBe("template");
    expect((await get(s.admin)).template.role).toBe("gestor");

    const base = { organizationId: s.organizationId, surface: "painel" as const };
    await as(t, s.admin).mutation(api.dashboardLayouts.saveOrgDefault, {
      ...base, items: [card("t", "team_now", "M"), card("o")],
    });
    const fromOrg = await get(s.agent);
    expect(fromOrg.pages[0].source).toBe("org");
    // Cartão de equipe do padrão da conta não chega a quem não vê a equipe.
    expect(fromOrg.pages[0].items.map((i) => i.key)).toEqual(["o"]);

    await as(t, s.agent).mutation(api.dashboardLayouts.saveMine, { ...base, items: [card("m")], baseTemplate: "clinica" });
    const mine = await get(s.agent);
    expect(mine.pages[0]).toMatchObject({ source: "member", baseTemplate: "clinica" });
    expect(mine.pages[0].orgItems?.map((i) => i.key)).toEqual(["o"]);
    expect((await get(s.other)).pages[0].source).toBe("org");

    await as(t, s.agent).mutation(api.dashboardLayouts.resetMine, base);
    expect((await get(s.agent)).pages[0].source).toBe("org");

    const audit = await t.run(async (ctx) => await ctx.db.query("auditLogs").collect());
    expect(audit.map((a) => [a.entityType, a.action])).toEqual([["dashboardLayout", "create"]]);
  });

  test("atendente não salva padrão da conta nem cartão de equipe ou por pessoa", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { central: true });
    const base = { organizationId: s.organizationId, surface: "painel" as const };
    const agent = as(t, s.agent);
    await expect(agent.mutation(api.dashboardLayouts.saveOrgDefault, { ...base, items: [card("a")] })).rejects.toThrow(/Permissão/);
    await expect(agent.mutation(api.dashboardLayouts.saveMine, { ...base, items: [card("t", "team_now", "M")] })).rejects.toThrow(/equipe/);
    await expect(
      agent.mutation(api.dashboardLayouts.saveMine, { ...base, items: [custom("c", { splitBy: "member", view: "bars" })] })
    ).rejects.toThrow(/equipe/);
    expect(await rows(t)).toEqual([]);
  });

  test("outra conta, membro IA e removido são recusados em tudo", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { central: true });
    const b = await seed(t, { central: true, slug: "org-b" });
    for (const person of [b.admin, s.ai, s.removed]) {
      const who = as(t, person);
      const base = { organizationId: s.organizationId, surface: "painel" as const };
      const org = { organizationId: s.organizationId };
      await expect(who.query(api.dashboardLayouts.get, base)).rejects.toThrow();
      await expect(who.mutation(api.dashboardLayouts.saveMine, { ...base, items: [] })).rejects.toThrow();
      await expect(who.mutation(api.dashboardLayouts.saveOrgDefault, { ...base, items: [] })).rejects.toThrow();
      await expect(who.mutation(api.dashboardLayouts.resetMine, base)).rejects.toThrow();
      await expect(who.mutation(api.dashboardLayouts.createPage, { ...org, title: "x", visibility: "member" })).rejects.toThrow();
      await expect(who.mutation(api.dashboardLayouts.renamePage, { ...org, pageKey: "p_x", title: "y" })).rejects.toThrow();
      await expect(who.mutation(api.dashboardLayouts.deletePage, { ...org, pageKey: "p_x" })).rejects.toThrow();
    }
    expect(await rows(t)).toEqual([]);
  });

  test("uma conta nunca vê o layout nem a página da outra", async () => {
    const t = convexTest(schema, modules);
    const a = await seed(t, { central: true });
    const b = await seed(t, { central: true, slug: "org-b" });
    const { pageKey } = await as(t, a.admin).mutation(api.dashboardLayouts.createPage, {
      organizationId: a.organizationId, title: "Só da A", visibility: "org",
    });
    const view = await as(t, b.admin).query(api.dashboardLayouts.get, { organizationId: b.organizationId, surface: "relatorios" });
    expect(view.pages.some((p) => p.pageKey === pageKey)).toBe(false);
    await expect(
      as(t, b.admin).mutation(api.dashboardLayouts.deletePage, { organizationId: b.organizationId, pageKey })
    ).rejects.toThrow(/não encontrada/);
  });

  test("sem o módulo Relatórios: Painel livre; página e cartão criado recusados", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const admin = as(t, s.admin);
    const base = { organizationId: s.organizationId, surface: "painel" as const };
    await admin.mutation(api.dashboardLayouts.saveMine, {
      ...base, items: [{ ...card("b", "sales", "M"), hidden: true }, card("a")],
    });
    await admin.mutation(api.dashboardLayouts.saveOrgDefault, { ...base, items: [card("a")] });
    await expect(admin.mutation(api.dashboardLayouts.saveMine, { ...base, items: [custom("c")] })).rejects.toThrow(/Relatórios/);
    await expect(
      admin.mutation(api.dashboardLayouts.createPage, { organizationId: s.organizationId, title: "x", visibility: "org" })
    ).rejects.toThrow(/Módulo não habilitado/);
    await expect(
      admin.mutation(api.dashboardLayouts.saveMine, { ...base, surface: "relatorios", items: [] })
    ).rejects.toThrow(/Módulo não habilitado/);
    const view = await admin.query(api.dashboardLayouts.get, { ...base, surface: "relatorios" });
    expect(view).toMatchObject({ reportsModuleOn: false, pages: [] });
  });

  test("com o módulo: páginas próprias e cartão criado", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { central: true });
    const admin = as(t, s.admin);
    const agent = as(t, s.agent);
    const org = { organizationId: s.organizationId };
    const relatorios = { ...org, surface: "relatorios" as const };

    await admin.mutation(api.dashboardLayouts.saveMine, { ...org, surface: "painel", items: [custom("c")] });
    await expect(
      agent.mutation(api.dashboardLayouts.createPage, { ...org, title: "Da conta", visibility: "org" })
    ).rejects.toThrow(/Permissão/);
    const shared = await admin.mutation(api.dashboardLayouts.createPage, {
      ...org, title: "  Lançamentos ", visibility: "org", items: [custom("c")],
    });
    const own = await agent.mutation(api.dashboardLayouts.createPage, { ...org, title: "Minha", visibility: "member" });

    await agent.mutation(api.dashboardLayouts.saveMine, { ...relatorios, pageKey: shared.pageKey, items: [card("a")] });
    await agent.mutation(api.dashboardLayouts.saveMine, { ...relatorios, pageKey: own.pageKey, items: [card("a")] });
    const agentView = await agent.query(api.dashboardLayouts.get, relatorios);
    expect(agentView.pages.map((p) => [p.pageKey, p.kind, p.title])).toEqual([
      [undefined, "builtin", undefined],
      ["service", "builtin", undefined],
      ["sources", "builtin", undefined],
      ["units", "builtin", undefined],
      [shared.pageKey, "org", "Lançamentos"],
      [own.pageKey, "member", "Minha"],
    ]);
    // Página pessoal é só de quem criou.
    const adminView = await admin.query(api.dashboardLayouts.get, relatorios);
    expect(adminView.pages.some((p) => p.pageKey === own.pageKey)).toBe(false);
    await expect(admin.mutation(api.dashboardLayouts.saveMine, { ...relatorios, pageKey: own.pageKey, items: [] }))
      .rejects.toThrow(/não encontrada/);
    await expect(agent.mutation(api.dashboardLayouts.renamePage, { ...org, pageKey: shared.pageKey, title: "z" }))
      .rejects.toThrow(/Permissão/);
    await expect(agent.mutation(api.dashboardLayouts.resetMine, { ...relatorios, pageKey: own.pageKey }))
      .rejects.toThrow(/só sua/);
    await expect(admin.mutation(api.dashboardLayouts.renamePage, { ...org, pageKey: shared.pageKey, title: "x".repeat(31) }))
      .rejects.toThrow(/30/);
    await admin.mutation(api.dashboardLayouts.renamePage, { ...org, pageKey: shared.pageKey, title: "Vendas" });
    await agent.mutation(api.dashboardLayouts.resetMine, { ...relatorios, pageKey: shared.pageKey });
    await agent.mutation(api.dashboardLayouts.saveMine, { ...relatorios, pageKey: shared.pageKey, items: [] });
    // Apagar a página da conta leva os ajustes pessoais sobre ela.
    await admin.mutation(api.dashboardLayouts.deletePage, { ...org, pageKey: shared.pageKey });
    expect((await rows(t)).filter((d) => d.pageKey === shared.pageKey)).toEqual([]);
    await agent.mutation(api.dashboardLayouts.deletePage, { ...org, pageKey: own.pageKey });
    expect((await rows(t)).filter((d) => d.surface === "relatorios")).toEqual([]);
  });

  test("a 11ª página da conta é recusada", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { central: true });
    const create = (p: Person, n: number, visibility: "org" | "member") =>
      as(t, p).mutation(api.dashboardLayouts.createPage, { organizationId: s.organizationId, title: `P${n}`, visibility });
    for (let n = 1; n < MAX_PAGES_PER_ORG; n++) await create(s.admin, n, "org");
    await create(s.agent, MAX_PAGES_PER_ORG, "member");
    await expect(create(s.admin, 11, "org")).rejects.toThrow(/até 10/);
    await expect(create(s.other, 11, "member")).rejects.toThrow(/até 10/);
    // Página pessoal de quem saiu não ocupa vaga.
    await t.run(async (ctx) => await ctx.db.patch(s.agent.memberId, { removedAt: Date.now() }));
    await create(s.admin, 11, "org");
  });

  test("atendente sem reports:view não entra em Relatórios, mas usa o Painel", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { central: true });
    await t.run(async (ctx) =>
      await ctx.db.patch(s.agent.memberId, { permissions: { ...DEFAULT_PERMISSIONS.agent, reports: "none" } })
    );
    const get = (surface: "painel" | "relatorios") =>
      as(t, s.agent).query(api.dashboardLayouts.get, { organizationId: s.organizationId, surface });
    await expect(get("relatorios")).rejects.toThrow(/Permissão/);
    expect((await get("painel")).pages).toHaveLength(1);
  });

  test("REPORTS_V2 desligado recusa tudo; orgs:<id> liga só a conta listada", async () => {
    const t = convexTest(schema, modules);
    const a = await seed(t, { central: true });
    const b = await seed(t, { central: true, slug: "org-b" });
    vi.stubEnv("REPORTS_V2", "");
    const who = as(t, a.admin);
    const base = { organizationId: a.organizationId, surface: "painel" as const };
    const org = { organizationId: a.organizationId };
    for (const call of [
      () => who.query(api.dashboardLayouts.get, base),
      () => who.mutation(api.dashboardLayouts.saveMine, { ...base, items: [] }),
      () => who.mutation(api.dashboardLayouts.saveOrgDefault, { ...base, items: [] }),
      () => who.mutation(api.dashboardLayouts.resetMine, base),
      () => who.mutation(api.dashboardLayouts.createPage, { ...org, title: "x", visibility: "org" }),
      () => who.mutation(api.dashboardLayouts.renamePage, { ...org, pageKey: "p_x", title: "y" }),
      () => who.mutation(api.dashboardLayouts.deletePage, { ...org, pageKey: "p_x" }),
    ]) {
      await expect(call()).rejects.toThrow(/ainda não disponível/);
    }
    expect(await rows(t)).toEqual([]);

    vi.stubEnv("REPORTS_V2", `orgs:${a.organizationId}`);
    await expect(who.query(api.dashboardLayouts.get, base)).resolves.toMatchObject({ surface: "painel" });
    await expect(
      as(t, b.admin).query(api.dashboardLayouts.get, { organizationId: b.organizationId, surface: "painel" })
    ).rejects.toThrow(/ainda não disponível/);
  });
});

describe("registros da tabela dashboardLayouts", () => {
  const read = (file: string) => readFileSync(path.join(__dirname, file), "utf8");

  test("purga da conta e backup", async () => {
    expect(read("opsPurge.ts")).toContain('{ table: "dashboardLayouts", index: "by_organization" }');
    expect(BACKUP_TABLES).toContain("dashboardLayouts");
    expect(EXCLUDED_BACKUP_TABLES).not.toContain("dashboardLayouts");

    const t = convexTest(schema, modules);
    const s = await seed(t);
    await as(t, s.admin).mutation(api.dashboardLayouts.saveOrgDefault, {
      organizationId: s.organizationId, surface: "painel", items: [card("a")],
    });
    const page = await t.query(internal.exports.internalCollectPage, {
      organizationId: s.organizationId, table: "dashboardLayouts",
    });
    expect(page.docs).toHaveLength(1);
  });

  test("purga de membro apaga o pessoal; padrão da conta salvo por ele é rastro", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { central: true });
    const purge = (p: Person) =>
      t.mutation(internal.opsMemberPurge.internalPurgeMistakenMember, {
        organizationId: s.organizationId, teamMemberId: p.memberId, dryRun: false,
      });
    const base = { organizationId: s.organizationId, surface: "painel" as const, items: [card("a")] };
    await as(t, s.agent).mutation(api.dashboardLayouts.saveMine, base);
    await as(t, s.other).mutation(api.dashboardLayouts.saveMine, base);
    await t.run(async (ctx) => await ctx.db.patch(s.agent.memberId, { removedAt: Date.now() }));

    const result = await purge(s.agent);
    expect(result).toMatchObject({ ok: true, deleted: true });
    expect(result.ephemeral).toContainEqual({ table: "dashboardLayouts", count: 1 });
    expect((await rows(t)).map((d) => d.memberId)).toEqual([s.other.memberId]);

    await as(t, s.admin).mutation(api.dashboardLayouts.saveOrgDefault, base);
    await t.run(async (ctx) => await ctx.db.patch(s.admin.memberId, { removedAt: Date.now() }));
    const blocked = await purge(s.admin);
    expect(blocked).toMatchObject({ ok: false, reason: "has_footprint" });
    expect(blocked.blocking.map((b) => b.table)).toContain("dashboardLayouts");
  });
});
