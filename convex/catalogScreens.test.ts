// @vitest-environment node
/// <reference types="vite/client" />
/** O que as telas da Etapa 2 leem do servidor: acesso da pessoa, permissão por linha, ficha e opções de filtro. */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { DEFAULT_PERMISSIONS, type CatalogLevel, type Role } from "./lib/permissions";
import schema from "./schema";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

let t: TestConvex<typeof schema>;
beforeEach(() => {
  vi.useFakeTimers();
  t = convexTest(schema, modules);
});
afterEach(() => vi.useRealTimers());

type Rules = { enabled?: boolean; allowAdmins?: boolean; allowTeam?: boolean; defaultVisibility?: "team" | "admins"; teamUpdatesAvailability?: boolean };
const ALL_RULES: Rules = { enabled: true, allowAdmins: true, allowTeam: true, teamUpdatesAvailability: true };
type Who = { userId: Id<"users">; memberId: Id<"teamMembers"> };

async function seed(rules: Rules = ALL_RULES, slug = "loja", catalog = true) {
  return await t.run(async (ctx) => {
    const at = { createdAt: 1, updatedAt: 1 };
    const organizationId = await ctx.db.insert("organizations", {
      name: slug, slug, settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { catalog }, catalog: { memberItems: rules } }, ...at,
    });
    const member = async (name: string, role: Role, level?: CatalogLevel): Promise<Who> => {
      const userId = await ctx.db.insert("users", { email: `${name}@${slug}.test` });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId, name, role, type: role === "ai" ? "ai" : "human", status: "active",
        ...(level ? { permissions: { ...DEFAULT_PERMISSIONS[role], catalog: level } } : {}), ...at,
      });
      return { userId, memberId };
    };
    return {
      organizationId,
      dona: await member("Dona", "agent"), colega: await member("Colega", "agent"),
      gerente: await member("Gerente", "manager"), chefe: await member("Chefe", "admin"), sem: await member("Sem", "agent", "none"),
    };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;

const as = (who: Who) => t.withIdentity({ subject: `${who.userId}|s1` });
const NOW = Date.UTC(2026, 5, 1);

/** Cadastra pela função de verdade, em nome de quem pede. */
const add = (s: Seed, who: Who, product: { name: string; priceCents?: number } & Record<string, unknown>, args: Record<string, unknown> = {}) =>
  as(who).mutation(api.catalog.createProduct, {
    organizationId: s.organizationId, product: { priceCents: 1000, ...product }, ...args,
  } as never) as Promise<Id<"catalogItems">>;

describe("getViewerAccess", () => {
  const access = (s: Seed, who: Who) => as(who).query(api.catalog.getViewerAccess, { organizationId: s.organizationId });

  test("cada papel, com as regras da equipe ligadas", async () => {
    const s = await seed();
    const BOTH = ["team", "admins"];
    expect(await access(s, s.dona)).toEqual({
      canWrite: true, canEditAll: false, canManage: false, canImport: true, canExport: false, seesManagement: false,
      allowedNewItem: { own: BOTH, company: [] },
      memberItems: { enabled: true, allowAdmins: true, allowTeam: true, defaultVisibility: "team", teamUpdatesAvailability: true },
      labels: { singular: "Item", plural: "Itens" }, customLabels: false, extensions: { shop: true },
    });
    const all = { canWrite: true, canEditAll: true, canImport: true, canExport: true, seesManagement: true, allowedNewItem: { own: BOTH, company: BOTH } };
    expect(await access(s, s.gerente)).toMatchObject({ ...all, canManage: false });
    expect(await access(s, s.chefe)).toMatchObject({ ...all, canManage: true });
  });

  test("sem as regras da equipe, quem só edita os próprios não cadastra nem importa", async () => {
    const s = await seed({});
    expect(await access(s, s.dona)).toMatchObject({ canWrite: false, canImport: false, allowedNewItem: { own: [], company: [] } });
  });

  test("ligado mas sem nível permitido: edita os que já tem, não cadastra nem importa", async () => {
    const s = await seed({ enabled: true });
    expect(await access(s, s.dona)).toMatchObject({ canWrite: true, canImport: false, allowedNewItem: { own: [] } });
  });

  test("null com o módulo desligado ou `catalog: none`; outra organização recusa", async () => {
    const s = await seed();
    const off = await seed(ALL_RULES, "desligada", false);
    expect(await access(s, s.sem)).toBeNull();
    expect(await access(off, off.chefe)).toBeNull();
    await expect(access(off, s.chefe)).rejects.toThrow();
  });
});

describe("permissão e responsável em cada linha", () => {
  test("lista, busca e item: quem edita, quem só marca disponibilidade e o nome do dono", async () => {
    const s = await seed();
    const org = { organizationId: s.organizationId };
    const id = await add(s, s.dona, { name: "Sobrado" }, { visibility: "team" });
    const hidden = await add(s, s.dona, { name: "Sobrado secreto" }, { visibility: "admins" });
    const read = async (who: Who) => {
      const { page } = await as(who).query(api.catalog.listItems, { ...org, paginationOpts: { numItems: 50, cursor: null } });
      const found = (await as(who).query(api.catalog.searchProducts, { ...org, query: "sobrado", includeHidden: true })).map((r) => r.product);
      const one = await as(who).query(api.catalog.getProduct, { ...org, productId: id });
      return [page.find((p) => p._id === id)!, found.find((p) => p._id === id)!, one!];
    };
    const flags = (canEdit: boolean) => ({ canEdit, canSetAvailability: true, ownerName: "Dona", visibility: "team" });
    for (const row of await read(s.dona)) expect(row).toMatchObject(flags(true));
    for (const row of await read(s.colega)) expect(row).toMatchObject(flags(false));
    for (const row of await read(s.gerente)) expect(row).toMatchObject(flags(true));
    // O item de gestão da dona não chega ao colega por nenhum caminho (nem o nome dela junto).
    expect(await as(s.colega).query(api.catalog.getProduct, { ...org, productId: hidden })).toBeNull();
    expect(JSON.stringify(await as(s.colega).query(api.catalog.searchProducts, { ...org, query: "secreto", includeHidden: true }))).not.toContain("secreto");
    // E-mail nunca.
    expect(JSON.stringify(await read(s.colega))).not.toContain("@loja.test");
  });

  test("sem `teamUpdatesAvailability`, o colega não marca; item da empresa não tem dono; item antigo volta como `team`", async () => {
    const s = await seed({ enabled: true, allowTeam: true });
    const id = await add(s, s.chefe, { name: "Antigo" });
    await t.run((ctx) => ctx.db.patch(id, { visibility: undefined }));
    const row = await as(s.colega).query(api.catalog.getProduct, { organizationId: s.organizationId, productId: id });
    expect(row).toMatchObject({ canEdit: false, canSetAvailability: false, visibility: "team" });
    expect(row).not.toHaveProperty("ownerName");
  });
});

describe("sinalizações abertas por linha", () => {
  test("lista e item contam as abertas até 10; resolvida sai; item invisível não conta nem aparece", async () => {
    const s = await seed();
    const org = { organizationId: s.organizationId };
    const id = await add(s, s.dona, { name: "Sobrado" }, { visibility: "team" });
    const clean = await add(s, s.dona, { name: "Terreno" }, { visibility: "team" });
    const hidden = await add(s, s.dona, { name: "Cofre" }, { visibility: "admins" });
    const flag = (itemId: Id<"catalogItems">, status: "open" | "resolved") =>
      t.run((ctx) =>
        ctx.db.insert("catalogItemFlags", {
          organizationId: s.organizationId, itemId, itemScopeKey: "team", reason: "price", status, createdBy: s.colega.memberId, createdAt: 1,
        } as never),
      );
    for (let i = 0; i < 12; i++) await flag(id, "open");
    await flag(id, "resolved");
    await flag(hidden, "open");
    const rows = async (who: Who) => {
      const { page } = await as(who).query(api.catalog.listItems, { ...org, paginationOpts: { numItems: 50, cursor: null } });
      return Object.fromEntries(page.map((p) => [p.name, p.openFlags]));
    };
    expect(await rows(s.colega)).toEqual({ Sobrado: 10, Terreno: 0 });
    expect(await rows(s.gerente)).toEqual({ Cofre: 1, Sobrado: 10, Terreno: 0 });
    expect(await as(s.colega).query(api.catalog.getProduct, { ...org, productId: id })).toMatchObject({ openFlags: 10 });
    expect(await as(s.colega).query(api.catalog.getProduct, { ...org, productId: clean })).toMatchObject({ openFlags: 0 });
    expect(await as(s.colega).query(api.catalog.getProduct, { ...org, productId: hidden })).toBeNull();
    const found = await as(s.colega).query(api.catalog.searchProducts, { ...org, query: "sobrado" });
    expect(found.map((r) => r.product.openFlags)).toEqual([10]);
  });
});

describe("getItemDetail", () => {
  const detail = (s: Seed, who: Who, itemId: Id<"catalogItems">, now = NOW) =>
    as(who).query(api.catalog.getItemDetail, { organizationId: s.organizationId, itemId, now });

  test("campos ativos na ordem, preço vigente e sinalizações abertas", async () => {
    const s = await seed();
    await t.run(async (ctx) => {
      const def = (key: string, label: string, order: number, extra = {}) =>
        ctx.db.insert("catalogFieldDefs", { organizationId: s.organizationId, key, label, type: "number", order, createdAt: 1, updatedAt: 1, ...extra } as never);
      await def("vagas", "Vagas", 2);
      await def("area", "Área", 1, { unit: "m²" });
      await def("velho", "Velho", 0, { archivedAt: 5 });
    });
    const id = await add(s, s.dona, { name: "Sobrado", priceCents: 5000 }, { visibility: "team", fields: { area: 80 } });
    await t.run((ctx) => ctx.db.patch(id, { fields: { area: 80, velho: 1 }, scheduledPrices: [{ priceCents: 4000, startsAt: NOW - 1, endsAt: NOW + 1000 }] }));
    await as(s.colega).mutation(api.catalogFlags.flagItem, { itemId: id, reason: "price" });
    const seen = await detail(s, s.colega, id);
    expect(seen).toMatchObject({
      item: { _id: id, name: "Sobrado", ownerName: "Dona", canEdit: false, canSetAvailability: true, visibility: "team" },
      pricing: { basePriceCents: 5000, current: { priceCents: 4000, source: "scheduled" }, nextChangeAt: NOW + 1000 },
      attachments: [], openFlags: 1,
    });
    expect(seen!.fields).toEqual([
      { key: "area", label: "Área", type: "number", unit: "m²", value: 80, text: "80 m²" },
      { key: "vagas", label: "Vagas", type: "number" },
    ]);
  });

  test("item invisível é null, igual a inexistente e a módulo desligado; data fora do limite recusa", async () => {
    const s = await seed();
    const id = await add(s, s.dona, { name: "Secreto" }, { visibility: "admins" });
    expect(await detail(s, s.colega, id)).toBeNull();
    expect(await detail(s, s.colega, id, -1)).toBeNull();
    expect(await detail(s, s.gerente, id)).toMatchObject({ item: { name: "Secreto", canEdit: true } });
    await expect(detail(s, s.gerente, id, -1)).rejects.toThrow();
    const other = await seed(ALL_RULES, "outra");
    expect(await as(other.chefe).query(api.catalog.getItemDetail, { organizationId: other.organizationId, itemId: id, now: NOW })).toBeNull();
    await t.run((ctx) => ctx.db.delete(id));
    expect(await detail(s, s.gerente, id)).toBeNull();
  });
});

describe("getItemDetail: id vindo da URL", () => {
  test("malformado, de outra tabela e de gestão alheia são o mesmo null; válido devolve o item", async () => {
    const s = await seed();
    const secret = await add(s, s.dona, { name: "Secreto" }, { visibility: "admins" });
    const open = await add(s, s.dona, { name: "Mesa" }, { visibility: "team" });
    const ask = (itemId: string) => as(s.colega).query(api.catalog.getItemDetail, { organizationId: s.organizationId, itemId, now: NOW });
    for (const bad of ["x", "", s.organizationId, secret]) expect(await ask(bad)).toBeNull();
    expect(await ask(open)).toMatchObject({ item: { _id: open, name: "Mesa" } });
  });
});

describe("listFilterOptions", () => {
  const options = (s: Seed, who: Who, view?: "all" | "company" | "mine" | "management") =>
    as(who).query(api.catalog.listFilterOptions, { organizationId: s.organizationId, ...(view ? { view } : {}) });
  const values = (list: { value: string; count: number }[]) => list.map((o) => `${o.value}:${o.count}`);
  const stored = () => t.run(async (ctx) => (await ctx.db.query("catalogFacets").collect()).map(({ _id, _creationTime, ...row }) => row));

  async function catalog() {
    const s = await seed();
    await add(s, s.chefe, { name: "Mesa", category: "Móvel", brand: "Orla", tags: ["Promoção"] });
    const cadeira = await add(s, s.dona, { name: "Cadeira", category: "Móvel", tags: ["promocao", "Novo"] }, { visibility: "team" });
    const cofre = await add(s, s.dona, { name: "Cofre", category: "Segredo da Dona", brand: "Marca Secreta", tags: ["oculta"] }, { visibility: "admins" });
    await add(s, s.chefe, { name: "Contrato", category: "Só gestão" }, { visibility: "admins" });
    return { s, cadeira, cofre };
  }

  test("cada pessoa recebe só os valores dos itens que vê; valor de item de gestão alheio nunca sai", async () => {
    const { s } = await catalog();
    const seen = await options(s, s.colega);
    expect(seen).toEqual({
      categories: [{ value: "Móvel", count: 2 }], brands: [{ value: "Orla", count: 1 }],
      tags: [{ value: "Novo", count: 1 }, { value: "Promoção", count: 2 }], partial: false,
    });
    for (const view of ["all", "company", "mine", "management"] as const) {
      expect(JSON.stringify(await options(s, s.colega, view)), view).not.toMatch(/Secreta|Segredo|oculta|gestão/);
    }
    expect(values((await options(s, s.dona)).categories)).toEqual(["Móvel:2", "Segredo da Dona:1"]);
    expect(values((await options(s, s.dona, "management")).categories)).toEqual(["Segredo da Dona:1"]);
    expect(values((await options(s, s.dona, "mine")).categories)).toEqual(["Móvel:1", "Segredo da Dona:1"]);
    expect(values((await options(s, s.gerente)).categories)).toEqual(["Móvel:2", "Segredo da Dona:1", "Só gestão:1"]);
    expect(values((await options(s, s.gerente, "company")).categories)).toEqual(["Móvel:1", "Só gestão:1"]);
    expect(await options(s, s.sem)).toEqual({ categories: [], brands: [], tags: [], partial: false });
  });

  test("acompanha edição, mudança de quem vê, massa e exclusão, e sempre bate com os itens", async () => {
    const { s, cadeira, cofre } = await catalog();
    const org = { organizationId: s.organizationId };
    // O item sai da equipe: a categoria dele deixa de contar para o colega.
    await as(s.chefe).mutation(api.catalog.bulkUpdateProducts, { ...org, productIds: [cadeira], change: { kind: "scope", visibility: "admins" } });
    expect(values((await options(s, s.colega)).categories)).toEqual(["Móvel:1"]);
    expect(values((await options(s, s.colega)).tags)).toEqual(["Promoção:1"]);
    await as(s.chefe).mutation(api.catalog.bulkUpdateProducts, { ...org, productIds: [cadeira, cofre], change: { kind: "category", category: "Casa" } });
    expect(values((await options(s, s.dona, "mine")).categories)).toEqual(["Casa:2"]);
    await as(s.dona).mutation(api.catalog.removeProduct, { ...org, productId: cofre });
    expect(values((await options(s, s.dona, "mine")).categories)).toEqual(["Casa:1"]);
    expect((await options(s, s.dona, "mine")).brands).toEqual([]);
    // Preço e disponibilidade não regravam as opções.
    const before = await stored();
    await as(s.chefe).mutation(api.catalog.bulkUpdateProducts, { ...org, productIds: [cadeira], change: { kind: "availability", availability: "unavailable" } });
    expect(await stored()).toEqual(before);
    const ids = (await t.run((ctx) => ctx.db.query("catalogItems").collect())).map((p) => p._id);
    await as(s.chefe).mutation(api.catalog.bulkUpdateProducts, { ...org, productIds: ids, change: { kind: "delete" } });
    expect(await stored()).toEqual([]);
  });

  test("item anterior às opções entra pelo backfill do vocabulário, uma vez só; outra organização não mistura", async () => {
    const { s } = await catalog();
    const other = await seed(ALL_RULES, "outra");
    await add(other, other.chefe, { name: "Mesa", category: "Alheia" });
    const whole = (await options(s, s.gerente)).categories;
    await t.run(async (ctx) => {
      for (const table of ["catalogFacets", "catalogWords", "catalogTotals"] as const) for (const row of await ctx.db.query(table).collect()) await ctx.db.delete(row._id);
      for (const p of await ctx.db.query("catalogItems").collect()) await ctx.db.patch(p._id, { countedAs: undefined });
    });
    expect((await options(s, s.gerente)).categories).toEqual([]);
    for (let i = 0; i < 2; i++) await t.mutation(internal.opsCatalog.internalBackfillCatalogWords, { dryRun: false });
    expect((await options(s, s.gerente)).categories).toEqual(whole);
    expect(values((await options(other, other.chefe)).categories)).toEqual(["Alheia:1"]);
  });

  test("linha cheia recusa valor novo e avisa", async () => {
    const s = await seed();
    await add(s, s.chefe, { name: "Um", category: "A" });
    await t.run(async (ctx) => {
      const row = (await ctx.db.query("catalogFacets").first())!;
      await ctx.db.patch(row._id, { categories: Array.from({ length: 300 }, (_, i) => ({ value: `C${i}`, count: 1 })) });
    });
    await add(s, s.chefe, { name: "Dois", category: "Nova", brand: "Cabe" });
    const seen = await options(s, s.chefe);
    expect([seen.categories.length, seen.partial, values(seen.brands)]).toEqual([300, true, ["Cabe:1"]]);
  });
});
