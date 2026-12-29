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
  MAX_PERSONAL_PAGES,
  MAX_STORED_ITEMS,
  renderableItems,
  resolveLayout,
  validateLayoutItems,
  type LayoutItem,
  type LayoutItemConfig,
} from "./lib/dashboardLayout";
import { LAYOUT_TEMPLATES, MAX_FIELD_KEY_LENGTH, MAX_PAGES_PER_ORG } from "./lib/widgetCatalog";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

beforeEach(() => vi.stubEnv("REPORTS_V2", "on"));
afterEach(() => vi.unstubAllEnvs());

const card = (key: string, widgetId = "new_leads", size: LayoutItem["size"] = "P"): LayoutItem => ({ key, widgetId, size });
const many = (n: number, prefix = "k") => Array.from({ length: n }, (_, i) => card(`${prefix}${i}`));
const hidden = (items: LayoutItem[]) => items.map((i) => ({ ...i, hidden: true }));
const config = (extra: Partial<LayoutItemConfig> = {}): LayoutItemConfig => ({
  metric: "sales", splitBy: "total", period: "page", view: "number", ...extra,
});
const custom = (key: string, extra: Partial<LayoutItemConfig> = {}, size: LayoutItem["size"] = "M"): LayoutItem => ({
  key, widgetId: "custom_card", size, config: config(extra),
});
const manager = { canSeeTeam: true, reportsModuleOn: true, surface: "painel" as const, existingItems: [] as LayoutItem[] };

describe("validateLayoutItems", () => {
  test("30 cartões visíveis aceitos, 31 recusados", () => {
    expect(validateLayoutItems(many(30), manager).ok).toBe(true);
    expect(validateLayoutItems(many(31), manager)).toEqual({
      ok: false,
      error: "Cada página aceita até 30 cartões visíveis",
    });
  });

  test("ocultos não contam nos 30; o documento vai até MAX_STORED_ITEMS", () => {
    expect(MAX_STORED_ITEMS).toBe(60);
    const full = [...many(30), ...hidden(many(30, "h"))];
    expect(validateLayoutItems(full, manager).ok).toBe(true);
    expect(validateLayoutItems([...full, ...hidden([card("x")])], manager).ok).toBe(false);
  });

  test("30 ids inventados são recusados", () => {
    const invented = Array.from({ length: 30 }, (_, i) => card(`u${i}`, `inventado_${i}`));
    for (const item of invented) expect(validateLayoutItems([item], manager).ok).toBe(false);
    expect(validateLayoutItems(invented, manager).ok).toBe(false);
  });

  test.each<[string, LayoutItem]>([
    ["combinação fora do registro", custom("a", { metric: "response_time", splitBy: "member", view: "bars" })],
    ["forma que não serve à divisão", custom("a", { view: "line" })],
    ["campo personalizado sem fieldKey", custom("a", { splitBy: "custom_field", view: "bars" })],
    ["fieldKey grande demais", custom("a", { splitBy: "custom_field", view: "bars", fieldKey: "x".repeat(MAX_FIELD_KEY_LENGTH + 1) })],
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

  test("desconhecido já salvo mantém a config; do envio vêm posição, tamanho e hidden", () => {
    const future: LayoutItem = { key: "f", widgetId: "do_futuro", size: "M", config: config({ metric: "outra" }) };
    const kept = validateLayoutItems([{ ...future, size: "G", hidden: true, config: config() }], {
      ...manager,
      existingItems: [future],
    });
    expect(kept.ok && kept.items).toEqual([{ ...future, size: "G", hidden: true }]);
  });

  test("cartão criado com título vale para desenhar", () => {
    const titled = custom("c", { title: "Meu cartão" });
    expect(validateLayoutItems([titled], manager).ok).toBe(true);
    expect(renderableItems([titled], manager)).toEqual([titled]);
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

  test("padrão sem nada visível cede ao modelo do papel", () => {
    const org = { items: [card("t", "team_now", "M")] };
    const access = { canSeeTeam: false, reportsModuleOn: false };
    expect(resolveLayout({ ...base, role: "atendente", org, access }).source).toBe("template");
    expect(resolveLayout({ ...base, role: "gestor", org, access: { ...access, canSeeTeam: true } }).source).toBe("org");
    expect(resolveLayout({ ...base, role: "atendente", org: { items: [] }, access }).source).toBe("org");
  });

  test("layout pessoal sem nada visível cede à conta e, na falta, ao modelo", () => {
    const personal = { items: [card("t", "team_now", "M")] };
    const access = { canSeeTeam: false, reportsModuleOn: false };
    const args = { ...base, role: "atendente" as const, personal, access };
    expect(resolveLayout({ ...args, org: { items: [card("o")] } })).toMatchObject({ source: "org" });
    expect(resolveLayout({ ...args, org: personal }).source).toBe("template");
    expect(resolveLayout(args).source).toBe("template");
    expect(resolveLayout({ ...args, access: { ...access, canSeeTeam: true } }).source).toBe("member");
    expect(resolveLayout({ ...args, personal: { items: [] } }).source).toBe("member");
    // Página própria: sem modelo nem padrão para onde ceder.
    expect(resolveLayout({ ...args, surface: "relatorios", pageKey: "p_x" }).source).toBe("member");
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
        organizationId: s.organizationId, surface: "painel", scope: "org", role: "atendente", schemaVersion: 1,
        updatedAt: 0, updatedBy: s.admin.memberId, items: [card("a"), card("f", "do_futuro")],
      });
    });
    await as(t, s.agent).mutation(api.dashboardLayouts.saveMine, {
      organizationId: s.organizationId, surface: "painel", items: [card("a")],
    });
    const mine = (await rows(t)).find((d) => d.scope === "member")!;
    expect(mine.items.map((i) => i.widgetId)).toEqual(["new_leads", "do_futuro"]);
  });

  test("resolução: modelo do ramo, padrão da conta por papel, pessoal e restaurar", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { industry: "saude" });
    const base = { organizationId: s.organizationId, surface: "painel" as const };
    const get = (p: Person, role?: "gestor" | "atendente") =>
      as(t, p).query(api.dashboardLayouts.get, { ...base, ...(role ? { role } : {}) });
    const keys = (items?: LayoutItem[]) => items?.map((i) => i.key);
    const admin = as(t, s.admin);

    const first = await get(s.agent);
    expect(first).toMatchObject({ canSeeTeam: false, canSaveOrgDefault: false, template: { segment: "clinica", role: "atendente" } });
    expect(first.pages[0].source).toBe("template");
    expect((await get(s.admin)).template.role).toBe("gestor");

    // O padrão do gestor não mexe no Painel do atendente.
    await admin.mutation(api.dashboardLayouts.saveOrgDefault, { ...base, items: [card("t", "team_now", "M"), card("g")] });
    expect((await get(s.admin)).pages[0].source).toBe("org");
    const untouched = await get(s.agent);
    expect(untouched.pages[0]).toMatchObject({ source: "template", items: untouched.pages[0].templateItems });
    expect(untouched.pages[0].orgItems).toBeUndefined();

    const editing = await get(s.admin, "atendente");
    expect(editing.orgRole).toBe("atendente");
    expect(editing.pages[0].orgItems).toBeUndefined();
    expect(keys(editing.pages[0].orgTemplateItems)).toEqual(keys(first.pages[0].items));
    await expect(get(s.agent, "gestor")).rejects.toThrow(/Permissão/);
    await expect(
      admin.mutation(api.dashboardLayouts.saveOrgDefault, { ...base, role: "atendente", items: [card("t", "team_now", "M")] })
    ).rejects.toThrow(/equipe/);

    await admin.mutation(api.dashboardLayouts.saveOrgDefault, { ...base, role: "atendente", items: [card("o")] });
    expect((await get(s.agent)).pages[0]).toMatchObject({ source: "org", items: [card("o")] });
    expect(keys((await get(s.admin, "atendente")).pages[0].orgItems)).toEqual(["o"]);
    expect(keys((await get(s.admin)).pages[0].items)).toEqual(["t", "g"]);

    await as(t, s.agent).mutation(api.dashboardLayouts.saveMine, { ...base, items: [card("m")], baseTemplate: "clinica" });
    const mine = await get(s.agent);
    expect(mine.pages[0]).toMatchObject({ source: "member", baseTemplate: "clinica" });
    expect(keys(mine.pages[0].orgItems)).toEqual(["o"]);
    expect((await get(s.other)).pages[0].source).toBe("org");

    await as(t, s.agent).mutation(api.dashboardLayouts.resetMine, base);
    expect((await get(s.agent)).pages[0].source).toBe("org");

    await expect(
      as(t, s.agent).mutation(api.dashboardLayouts.resetOrgDefault, { ...base, role: "atendente" })
    ).rejects.toThrow(/Permissão/);
    await admin.mutation(api.dashboardLayouts.resetOrgDefault, { ...base, role: "atendente" });
    expect((await get(s.agent)).pages[0].source).toBe("template");
    expect((await get(s.admin)).pages[0].source).toBe("org");
    await admin.mutation(api.dashboardLayouts.resetOrgDefault, base);
    expect((await get(s.admin)).pages[0].source).toBe("template");
    expect(await rows(t)).toEqual([]);

    const audit = await t.run(async (ctx) => await ctx.db.query("auditLogs").collect());
    expect(audit.map((a) => [a.entityType, a.action, a.changes?.after?.cards ?? a.changes?.before?.cards])).toEqual([
      ["dashboardLayout", "create", "2 cartões"],
      ["dashboardLayout", "create", "1 cartão"],
      ["dashboardLayout", "delete", "1 cartão"],
      ["dashboardLayout", "delete", "2 cartões"],
    ]);
  });

  test("documento de padrão sem papel é o do gestor", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("dashboardLayouts", {
        organizationId: s.organizationId, surface: "painel", scope: "org", schemaVersion: 1,
        updatedAt: 1, updatedBy: s.admin.memberId, items: [card("a")],
      });
    });
    const base = { organizationId: s.organizationId, surface: "painel" as const };
    expect((await as(t, s.admin).query(api.dashboardLayouts.get, base)).pages[0].source).toBe("org");
    expect((await as(t, s.agent).query(api.dashboardLayouts.get, base)).pages[0].source).toBe("template");
    await as(t, s.admin).mutation(api.dashboardLayouts.saveOrgDefault, { ...base, items: [card("b")] });
    expect((await rows(t)).map((d) => [d.role, d.items[0].key])).toEqual([["gestor", "b"]]);
  });

  test("gestor que vira atendente não fica com o Painel vazio; ao voltar, recupera o layout", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const who = as(t, s.admin);
    const base = { organizationId: s.organizationId, surface: "painel" as const };
    const get = () => who.query(api.dashboardLayouts.get, base);
    const keys = (items: LayoutItem[]) => items.map((i) => i.key);
    const mine = [card("x", "team_now", "M"), card("y", "needs_you", "M")];
    await who.mutation(api.dashboardLayouts.saveMine, { ...base, items: mine });

    await t.run(async (ctx) => await ctx.db.patch(s.admin.memberId, { role: "agent" }));
    const demoted = (await get()).pages[0];
    expect(demoted.source).toBe("template");
    expect(demoted.items.length).toBeGreaterThan(0);
    expect(demoted.items).toEqual(demoted.templateItems);

    // Salvar como atendente preserva o que ele não vê.
    await who.mutation(api.dashboardLayouts.saveMine, {
      ...base, items: demoted.items, expectedUpdatedAt: demoted.updatedAt,
    });
    expect((await get()).pages[0].source).toBe("member");

    await t.run(async (ctx) => await ctx.db.patch(s.admin.memberId, { role: "admin" }));
    const back = (await get()).pages[0];
    expect(back.source).toBe("member");
    expect(keys(back.items)).toEqual(expect.arrayContaining(["x", "y"]));
  });

  test("quem não vê a equipe não mexe no padrão dos gestores", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await t.run(async (ctx) =>
      await ctx.db.patch(s.agent.memberId, { permissions: { ...DEFAULT_PERMISSIONS.agent, settings: "manage" } })
    );
    const who = as(t, s.agent);
    const base = { organizationId: s.organizationId, surface: "painel" as const };
    const refused = /Só quem vê a equipe/;
    const view = await who.query(api.dashboardLayouts.get, base);
    expect(view).toMatchObject({ canSaveOrgDefault: true, canSaveOrgDefaultByRole: { gestor: false, atendente: true } });
    expect((await as(t, s.admin).query(api.dashboardLayouts.get, base)).canSaveOrgDefaultByRole)
      .toEqual({ gestor: true, atendente: true });

    const save = () =>
      who.mutation(api.dashboardLayouts.saveOrgDefault, { ...base, role: "gestor", items: [card("a")] });
    await expect(save()).rejects.toThrow(refused);
    expect(await rows(t)).toEqual([]);
    await as(t, s.admin).mutation(api.dashboardLayouts.saveOrgDefault, { ...base, items: [card("t", "team_now", "M")] });
    const before = await rows(t);
    await expect(save()).rejects.toThrow(refused);
    await expect(who.mutation(api.dashboardLayouts.resetOrgDefault, { ...base, role: "gestor" })).rejects.toThrow(refused);
    expect(await rows(t)).toEqual(before);
    // Sem `role`, vale o papel de quem salva.
    await who.mutation(api.dashboardLayouts.saveOrgDefault, { ...base, items: [card("a")] });
    expect((await rows(t)).map((d) => d.role).sort()).toEqual(["atendente", "gestor"]);
  });

  test("quem não vê a equipe não mexe no padrão da página Equipe nem restaura o que tem cartão que não vê", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { central: true });
    await t.run(async (ctx) =>
      await ctx.db.patch(s.agent.memberId, { permissions: { ...DEFAULT_PERMISSIONS.agent, settings: "manage" } })
    );
    const [who, admin] = [as(t, s.agent), as(t, s.admin)];
    const base = { organizationId: s.organizationId, surface: "relatorios" as const };
    const teamPage = { ...base, pageKey: "team" };
    await admin.mutation(api.dashboardLayouts.saveOrgDefault, { ...teamPage, items: [card("a")] });
    await admin.mutation(api.dashboardLayouts.saveOrgDefault, { ...base, items: [card("a"), card("t", "sales_by_member", "M")] });
    const before = await rows(t);
    await expect(who.mutation(api.dashboardLayouts.saveOrgDefault, { ...teamPage, items: [card("b")] })).rejects.toThrow(/padrão desta página/);
    await expect(who.mutation(api.dashboardLayouts.resetOrgDefault, teamPage)).rejects.toThrow(/padrão desta página/);
    await expect(who.mutation(api.dashboardLayouts.resetOrgDefault, base)).rejects.toThrow(/cartões que você não vê/);
    expect(await rows(t)).toEqual(before);
    for (const page of [teamPage, base]) await admin.mutation(api.dashboardLayouts.resetOrgDefault, page);
    expect(await rows(t)).toEqual([]);
    // Sem nada escondido, segue podendo; cartão que ninguém desenha não trava.
    await admin.mutation(api.dashboardLayouts.saveOrgDefault, { ...base, items: [card("a")] });
    await t.run(async (ctx) => {
      const [doc] = await ctx.db.query("dashboardLayouts").collect();
      await ctx.db.patch(doc._id, { items: [...doc.items, card("f", "do_futuro")] });
    });
    await who.mutation(api.dashboardLayouts.resetOrgDefault, base);
    expect(await rows(t)).toEqual([]);
  });

  test("primeiro padrão de Relatórios salvo por quem não vê a equipe mantém os cartões de equipe", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { central: true });
    await t.run(async (ctx) =>
      await ctx.db.patch(s.agent.memberId, { permissions: { ...DEFAULT_PERMISSIONS.agent, settings: "manage" } })
    );
    const base = { organizationId: s.organizationId, surface: "relatorios" as const };
    const overview = async (p: Person) =>
      (await as(t, p).query(api.dashboardLayouts.get, base)).pages.find((page) => page.pageKey === undefined)!;
    const ids = (items: LayoutItem[]) => items.map((i) => i.widgetId);
    const manager = ids((await overview(s.admin)).items);
    const attendant = (await overview(s.agent)).items;
    expect(manager).toContain("sales_by_member");
    expect(ids(attendant)).not.toContain("sales_by_member");

    await as(t, s.agent).mutation(api.dashboardLayouts.saveOrgDefault, { ...base, items: attendant });

    const after = await overview(s.admin);
    expect(after.source).toBe("org");
    expect(ids(after.items)).toEqual(manager);
    expect(ids((await overview(s.agent)).items)).toEqual(ids(attendant));
  });

  test("cartão criado com título é salvo e volta no get", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { central: true });
    const base = { organizationId: s.organizationId, surface: "painel" as const };
    const titled = custom("c", { title: "Minhas vendas" });
    await as(t, s.admin).mutation(api.dashboardLayouts.saveMine, { ...base, items: [titled] });
    const view = await as(t, s.admin).query(api.dashboardLayouts.get, base);
    expect(view.pages[0].items).toEqual([titled]);
  });

  test("duas abas: escrita com updatedAt velho é recusada", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { central: true });
    const admin = as(t, s.admin);
    const base = { organizationId: s.organizationId, surface: "painel" as const };
    const page = async () => (await admin.query(api.dashboardLayouts.get, base)).pages[0];
    const stale = /mudou em outra aba/;

    for (const [mutation, field] of [
      [api.dashboardLayouts.saveMine, "updatedAt"],
      [api.dashboardLayouts.saveOrgDefault, "orgUpdatedAt"],
    ] as const) {
      const save = (key: string, expectedUpdatedAt?: number) =>
        admin.mutation(mutation, { ...base, items: [card(key)], expectedUpdatedAt });
      await save("a", 0);
      await expect(save("b", 0)).rejects.toThrow(stale);
      const seen = (await page())[field]!;
      await save("b", seen);
      await expect(save("c", seen)).rejects.toThrow(stale);
      await save("d"); // bundle antigo, sem o argumento
      await save("e", (await page())[field]);
    }

    // Sem layout pessoal, `updatedAt` não vem: não é o do padrão da conta.
    await admin.mutation(api.dashboardLayouts.resetMine, base);
    expect((await page()).updatedAt).toBeUndefined();
    expect((await page()).orgUpdatedAt).toBeDefined();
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
    const { pageKey } = await as(t, s.admin).mutation(api.dashboardLayouts.createPage, {
      organizationId: s.organizationId, title: "Real", visibility: "org",
    });
    const before = await rows(t);
    for (const [person, message] of [
      [b.admin, /Not authorized/],
      // Sem `settings:manage`, a IA para na permissão antes de chegar ao "só para pessoas".
      [s.ai, /só para pessoas|Permissão/],
      [s.removed, /Not authorized/],
    ] as const) {
      const who = as(t, person);
      const base = { organizationId: s.organizationId, surface: "painel" as const };
      const org = { organizationId: s.organizationId };
      for (const call of [
        () => who.query(api.dashboardLayouts.get, base),
        () => who.mutation(api.dashboardLayouts.saveMine, { ...base, items: [] }),
        () => who.mutation(api.dashboardLayouts.saveOrgDefault, { ...base, items: [] }),
        () => who.mutation(api.dashboardLayouts.resetMine, base),
        () => who.mutation(api.dashboardLayouts.resetOrgDefault, base),
        () => who.mutation(api.dashboardLayouts.createPage, { ...org, title: "x", visibility: "member" }),
        () => who.mutation(api.dashboardLayouts.renamePage, { ...org, pageKey, title: "y" }),
        () => who.mutation(api.dashboardLayouts.deletePage, { ...org, pageKey }),
      ]) {
        await expect(call()).rejects.toThrow(message);
      }
    }
    expect(await rows(t)).toEqual(before);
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

  test("módulo desligado depois: get esconde o cartão criado e as páginas não mudam", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { central: true });
    const admin = as(t, s.admin);
    const org = { organizationId: s.organizationId };
    const painel = { ...org, surface: "painel" as const };
    await admin.mutation(api.dashboardLayouts.saveMine, { ...painel, items: [card("a"), custom("c")] });
    const { pageKey } = await admin.mutation(api.dashboardLayouts.createPage, { ...org, title: "P", visibility: "org" });
    await admin.mutation(api.dashboardLayouts.saveMine, { ...org, surface: "relatorios", pageKey, items: [] });
    await t.run(async (ctx) =>
      await ctx.db.patch(s.organizationId, {
        settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { central: false } },
      })
    );
    const before = await rows(t);
    const view = await admin.query(api.dashboardLayouts.get, painel);
    expect(view.pages[0].items.map((i) => i.key)).toEqual(["a"]);
    for (const call of [
      () => admin.mutation(api.dashboardLayouts.renamePage, { ...org, pageKey, title: "y" }),
      () => admin.mutation(api.dashboardLayouts.deletePage, { ...org, pageKey }),
      () => admin.mutation(api.dashboardLayouts.resetMine, { ...org, surface: "relatorios", pageKey }),
      () => admin.mutation(api.dashboardLayouts.resetOrgDefault, { ...org, surface: "relatorios" }),
    ]) {
      await expect(call()).rejects.toThrow(/Módulo não habilitado/);
    }
    expect(await rows(t)).toEqual(before);
  });

  test("cartão por pessoa do padrão da conta não chega ao atendente", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { central: true });
    const byMember = custom("v", { splitBy: "member", view: "bars" });
    const org = { organizationId: s.organizationId };
    await t.run(async (ctx) => {
      // Gravado direto: o caminho normal já recusa este cartão no padrão do atendente.
      for (const [surface, role] of [["painel", "atendente"], ["relatorios", undefined]] as const) {
        await ctx.db.insert("dashboardLayouts", {
          organizationId: s.organizationId, surface, scope: "org", ...(role ? { role } : {}), schemaVersion: 1,
          updatedAt: 1, updatedBy: s.admin.memberId, items: [card("a"), byMember],
        });
      }
    });
    for (const surface of ["painel", "relatorios"] as const) {
      const page = (await as(t, s.agent).query(api.dashboardLayouts.get, { ...org, surface })).pages[0];
      expect(page.items.map((i) => i.key)).toEqual(["a"]);
      expect(page.orgItems?.map((i) => i.key)).toEqual(["a"]);
    }
  });

  test("renomear não muda o updatedAt da página", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { central: true });
    const admin = as(t, s.admin);
    const org = { organizationId: s.organizationId };
    const { pageKey } = await admin.mutation(api.dashboardLayouts.createPage, { ...org, title: "A", visibility: "org" });
    const [before] = await rows(t);
    await admin.mutation(api.dashboardLayouts.renamePage, { ...org, pageKey, title: "B" });
    const [after] = await rows(t);
    expect([after.title, after.updatedAt]).toEqual(["B", before.updatedAt]);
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

  test("cotas separadas: 10 páginas da conta e 5 por pessoa", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { central: true });
    const create = (p: Person, n: number, visibility: "org" | "member") =>
      as(t, p).mutation(api.dashboardLayouts.createPage, { organizationId: s.organizationId, title: `P${n}`, visibility });
    for (let n = 1; n <= MAX_PERSONAL_PAGES; n++) await create(s.agent, n, "member");
    await expect(create(s.agent, 6, "member")).rejects.toThrow(/até 5/);
    await create(s.other, 1, "member");
    for (let n = 1; n <= MAX_PAGES_PER_ORG; n++) await create(s.admin, n, "org");
    await expect(create(s.admin, 11, "org")).rejects.toThrow(/até 10/);
    await create(s.admin, 1, "member");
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
      () => who.mutation(api.dashboardLayouts.resetOrgDefault, base),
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
