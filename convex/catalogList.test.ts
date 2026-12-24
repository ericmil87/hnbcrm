// @vitest-environment node
/// <reference types="vite/client" />
/**
 * `catalog.listItems` e os filtros de `searchProducts`: cada filtro devolve o que casa e só o que a pessoa vê, e nem o
 * tamanho das páginas nem `isDone` denunciam item de gestão de outro.
 */
import { beforeEach, describe, expect, test } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { normalizeProduct, type CatalogProductInput } from "./lib/catalog";
import { aiCatalogViewer, listVisibleItems, searchVisibleItems, takeVisibleItems } from "./lib/catalogAccess";
import { openItemWrites } from "./lib/catalogItemStore";
import { boundedPage, LIST_PAGE } from "./lib/catalogListFilter";
import { scopeFields } from "./lib/catalogScope";
import { searchFormBudget, searchForms } from "./lib/wordForms";
import schema from "./schema";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const NOW = Date.UTC(2027, 0, 10);

let t: TestConvex<typeof schema>;
let organizationId: Id<"organizations">;
let who: Record<"owner" | "other" | "admin", { userId: Id<"users">; memberId: Id<"teamMembers"> }>;

type Extra = Partial<Pick<Doc<"catalogItems">, "visibility" | "ownerMemberId" | "fields" | "scheduledPrices">>;
const add = (name: string, input: Partial<CatalogProductInput> = {}, extra: Extra = {}) =>
  t.run(async (ctx) => {
    const items = openItemWrites(ctx, organizationId);
    const id = await items.insert({
      organizationId, ...normalizeProduct({ code: name.toUpperCase(), name, priceCents: 1000, ...input }), ...extra, ...scopeFields(extra), createdAt: 1, updatedAt: 1,
    });
    await items.flush();
    return id;
  });

beforeEach(async () => {
  t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    const at = { createdAt: 1, updatedAt: 1 };
    organizationId = await ctx.db.insert("organizations", {
      name: "Loja", slug: "loja", settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { catalog: true } }, ...at,
    });
    const member = async (name: string, role: "agent" | "admin") => {
      const userId = await ctx.db.insert("users", { email: `${name}@loja.test` });
      return { userId, memberId: await ctx.db.insert("teamMembers", { organizationId, userId, name, role, type: "human", status: "active", ...at }) };
    };
    who = { owner: await member("dona", "agent"), other: await member("colega", "agent"), admin: await member("chefe", "admin") };
    await ctx.db.insert("catalogFieldDefs", { organizationId, key: "quartos", label: "Quartos", type: "number", filterable: true, order: 0, ...at });
    await ctx.db.insert("catalogFieldDefs", { organizationId, key: "obs", label: "Observação", type: "text", order: 1, ...at });
  });
  const mine = { ownerMemberId: who.owner.memberId };
  await add("casa", { category: "Imóvel", priceCents: 5000 }, { fields: { quartos: 3 } });
  await add("apto", { category: "Imóvel", priceCents: 3000, visible: false }, { fields: { quartos: 1 }, ...mine });
  await add("visita", { category: "Serviço", itemType: "service", priceMode: "on_quote", priceCents: 0 });
  await add("vaga", { availability: "unavailable", priceCents: 2000 }, { scheduledPrices: [{ priceCents: 4500, startsAt: NOW - 10, endsAt: NOW + 10 }] });
  await add("cofre", { category: "Imóvel", priceCents: 5000 }, { visibility: "admins", fields: { quartos: 3 }, ...mine });
  await add("galpao", { category: "Imóvel", priceCents: 5000, availability: "unavailable", visible: false }, { visibility: "admins", fields: { quartos: 3 } });
});

type Who = keyof typeof who;
type ListArgs = Omit<FunctionArgs<typeof api.catalog.listItems>, "organizationId" | "paginationOpts">;
const as = (name: Who) => t.withIdentity({ subject: `${who[name].userId}|s1` });

/** Todas as páginas até o fim: nomes por página, para comparar também o formato. */
async function pages(name: Who, args: ListArgs = {}, numItems = 2): Promise<string[][]> {
  const out: string[][] = [];
  for (let cursor: string | null = null, guard = 0; guard < 30; guard++) {
    const result: FunctionReturnType<typeof api.catalog.listItems> = await as(name).query(api.catalog.listItems, { organizationId, ...args, paginationOpts: { numItems, cursor } });
    expect(result.page.length).toBeLessThanOrEqual(numItems);
    out.push(result.page.map((p) => p.name));
    if (result.isDone) return out;
    cursor = result.continueCursor;
  }
  throw new Error("a paginação não termina");
}
const names = async (name: Who, args: ListArgs = {}) => (await pages(name, args)).flat();

describe("listas antigas (`listProducts`, `listProductRows`)", () => {
  test("pedido acima do teto recebe a página do teto e segue pelo cursor, sem erro", async () => {
    await t.run(async (ctx) => {
      const items = openItemWrites(ctx, organizationId);
      for (let i = 0; i < LIST_PAGE.max; i++) {
        await items.insert({ organizationId, ...normalizeProduct({ name: `Lote ${i}`, priceCents: 1 }), ...scopeFields(), createdAt: 1, updatedAt: 1 });
      }
      await items.flush();
    });
    for (const list of [api.catalog.listProducts, api.catalog.listProductRows]) {
      for (const numItems of [1e6, Infinity]) {
        const first = await as("admin").query(list, { organizationId, paginationOpts: { numItems, cursor: null } });
        expect(first.page.length).toBe(numItems === Infinity ? LIST_PAGE.standard : LIST_PAGE.max);
        expect(first.isDone).toBe(false);
      }
      const first = await as("admin").query(list, { organizationId, paginationOpts: { numItems: 1e6, cursor: null } });
      const rest = await as("admin").query(list, { organizationId, paginationOpts: { numItems: 1e6, cursor: first.continueCursor } });
      expect([rest.page.length, rest.isDone]).toEqual([6, true]);
    }
  });
});

describe("filtros", () => {
  const CASES: [string, ListArgs, admin: string[], owner: string[], other: string[]][] = [
    ["sem filtro", {}, ["apto", "casa", "cofre", "galpao", "vaga", "visita"], ["apto", "casa", "vaga", "visita", "cofre"], ["apto", "casa", "vaga", "visita"]],
    ["categoria", { filters: { category: "Imóvel" } }, ["apto", "casa", "cofre", "galpao"], ["apto", "casa", "cofre"], ["apto", "casa"]],
    ["sem categoria", { filters: { category: null } }, ["vaga"], ["vaga"], ["vaga"]],
    ["disponibilidade", { filters: { availability: "unavailable" } }, ["vaga", "galpao"], ["vaga"], ["vaga"]],
    ["ocultos", { filters: { visible: false } }, ["apto", "galpao"], ["apto"], ["apto"]],
    ["visíveis", { filters: { visible: true } }, ["casa", "vaga", "visita", "cofre"], ["casa", "vaga", "visita", "cofre"], ["casa", "vaga", "visita"]],
    ["dois com índice", { filters: { category: "Imóvel", visible: false, availability: "available" } }, ["apto"], ["apto"], ["apto"]],
    ["ocultos e indisponíveis", { filters: { visible: false, availability: "unavailable" } }, ["galpao"], [], []],
    ["tipo", { filters: { itemType: "service" } }, ["visita"], ["visita"], ["visita"]],
    ["tipo produto", { filters: { itemType: "product", category: "Serviço" } }, [], [], []],
    ["preço vigente", { filters: { minPriceCents: 4000 }, now: NOW }, ["casa", "cofre", "galpao", "vaga"], ["casa", "vaga", "cofre"], ["casa", "vaga"]],
    ["preço fora da vigência", { filters: { minPriceCents: 4000 }, now: NOW + 10 }, ["casa", "cofre", "galpao"], ["casa", "cofre"], ["casa"]],
    ["preço máximo deixa de fora o sob consulta", { filters: { maxPriceCents: 3000 }, now: NOW }, ["apto"], ["apto"], ["apto"]],
    ["campo do ramo", { filters: { fieldFilters: [{ key: "quartos", op: "gte", value: 2 }] } }, ["casa", "cofre", "galpao"], ["casa", "cofre"], ["casa"]],
    ["da empresa", { view: "company" }, ["casa", "vaga", "visita", "galpao"], ["casa", "vaga", "visita"], ["casa", "vaga", "visita"]],
    ["da empresa, por categoria", { view: "company", filters: { category: "Imóvel" } }, ["casa", "galpao"], ["casa"], ["casa"]],
    ["meus", { view: "mine" }, [], ["apto", "cofre"], []],
    ["meus, por categoria", { view: "mine", filters: { category: "Imóvel" } }, [], ["apto", "cofre"], []],
    ["gestão", { view: "management" }, ["cofre", "galpao"], ["cofre"], []],
    ["gestão, por disponibilidade", { view: "management", filters: { availability: "unavailable" } }, ["galpao"], [], []],
  ];
  test.each(CASES)("%s", async (_label, args, admin, owner, other) => {
    expect(await names("admin", args)).toEqual(admin);
    expect(await names("owner", args)).toEqual(owner);
    expect(await names("other", args)).toEqual(other);
  });

  test("a linha traz dono, visibilidade e campos, e não o texto de busca", async () => {
    const { page } = await as("owner").query(api.catalog.listItems, { organizationId, view: "management", paginationOpts: { numItems: 5, cursor: null } });
    expect(page).toEqual([expect.objectContaining({ name: "cofre", visibility: "admins", ownerMemberId: who.owner.memberId, fields: { quartos: 3 } })]);
    expect(page[0]).not.toHaveProperty("searchText");
  });
});

describe("não denuncia o que a pessoa não vê", () => {
  const PROBES: ListArgs[] = [
    {}, { view: "management" }, { view: "company" }, { filters: { category: "Imóvel" } }, { filters: { category: "Segredo" } },
    { filters: { availability: "unavailable" } }, { filters: { visible: false } }, { view: "management", filters: { category: "Imóvel" } },
    { filters: { minPriceCents: 4000 }, now: NOW }, { filters: { fieldFilters: [{ key: "quartos", op: "gte", value: 2 }] } },
  ];
  test("mais itens de gestão de outros não mudam página, número de páginas nem isDone", async () => {
    const before = await Promise.all(PROBES.map(async (args) => [await pages("other", args), await pages("owner", args)]));
    for (let i = 0; i < 9; i++) {
      await add(`a${i}`, { category: i % 2 ? "Imóvel" : "Segredo", priceCents: 5000, visible: i % 3 > 0, availability: i % 2 ? "unavailable" : "available" }, {
        visibility: "admins", fields: { quartos: 3 }, ...(i % 2 ? { ownerMemberId: who.admin.memberId } : {}),
      });
    }
    const after = await Promise.all(PROBES.map(async (args) => [await pages("other", args), await pages("owner", args)]));
    expect(after).toEqual(before);
    expect((await names("admin", { filters: { category: "Segredo" } })).length).toBe(5);
  });

  test("busca com visão e filtro: só o que a pessoa vê, inclusive pelo código exato", async () => {
    const search = async (name: Who, query: string, args: Omit<FunctionArgs<typeof api.catalog.searchProducts>, "organizationId" | "query"> = {}) =>
      (await as(name).query(api.catalog.searchProducts, { organizationId, query, includeHidden: true, ...args })).map((r) => r.product.name).sort();
    expect(await search("admin", "imovel")).toEqual(["apto", "casa", "cofre", "galpao"]);
    expect(await search("owner", "imovel")).toEqual(["apto", "casa", "cofre"]);
    expect(await search("other", "imovel")).toEqual(["apto", "casa"]);
    expect(await search("other", "GALPAO")).toEqual([]);
    expect(await search("other", "GALPAO", { view: "management" })).toEqual([]);
    expect(await search("admin", "imovel", { view: "company" })).toEqual(["casa", "galpao"]);
    expect(await search("owner", "imovel", { view: "mine" })).toEqual(["apto", "cofre"]);
    expect(await search("owner", "CASA", { view: "mine" })).toEqual([]);
    expect(await search("admin", "imovel", { includeHidden: false, filters: { visible: false } })).toEqual(["apto", "galpao"]);
    expect(await search("other", "imovel", { filters: { minPriceCents: 4000 }, now: NOW })).toEqual(["casa"]);
    expect(await search("admin", "imovel", { limit: 2 })).toHaveLength(2);
  });

  test("IA: só visível da equipe, em lista e busca, mesmo pedindo ocultos ou gestão", async () => {
    await t.run(async (ctx) => {
      const ai = aiCatalogViewer(organizationId);
      const paginationOpts = { numItems: 50, cursor: null };
      const list = async (args: object) => (await listVisibleItems(ctx, ai, { ...args, paginationOpts })).page.map((p) => p.name);
      expect(await list({})).toEqual(["casa", "vaga", "visita"]);
      expect(await list({ select: { narrow: { visible: false } } })).toEqual(["casa", "vaga", "visita"]);
      expect(await list({ select: { narrow: { category: "Imóvel" } } })).toEqual(["casa"]);
      expect(await list({ view: "management" })).toEqual([]);
      expect((await takeVisibleItems(ctx, ai, { limit: 2 })).map((p) => p.name)).toEqual(["casa", "vaga"]);
      const found = async (query: string) => (await searchVisibleItems(ctx, ai, { query, includeHidden: true, limit: 10 })).map((r) => r.item.name);
      expect(await found("imovel")).toEqual(["casa"]);
      for (const query of ["APTO", "COFRE", "galpoa"]) expect(await found(query), query).toEqual([]);
    });
  });
});

describe("entrada do cliente", () => {
  test("valores inválidos são recusados com texto", async () => {
    const list = (args: ListArgs) => as("admin").query(api.catalog.listItems, { organizationId, ...args, paginationOpts: { numItems: 5, cursor: null } });
    await expect(list({ filters: { minPriceCents: 1 } })).rejects.toThrow("Informe a data");
    for (const bad of [-1, 1.5, NaN, Infinity, 2_000_000_000]) {
      await expect(list({ filters: { maxPriceCents: bad }, now: NOW }), String(bad)).rejects.toThrow("Preço máximo inválido");
    }
    await expect(list({ filters: { minPriceCents: 5, maxPriceCents: 1 }, now: NOW })).rejects.toThrow("maior que o máximo");
    await expect(list({ now: NaN })).rejects.toThrow("Data inválida");
    for (const category of ["", "x".repeat(81)]) await expect(list({ filters: { category } })).rejects.toThrow("Categoria inválida");
    await expect(list({ filters: { fieldFilters: [{ key: "nada", op: "eq", value: 1 }] } })).rejects.toThrow("Campo desconhecido");
    await expect(list({ filters: { fieldFilters: [{ key: "obs", op: "eq", value: "x" }] } })).rejects.toThrow("não aceita filtro");
  });

  test("tamanho de página e orçamentos com piso e teto; o resto das opções passa intacto", () => {
    const opts = (o: object) => boundedPage({ cursor: "c", numItems: 10, ...o } as never);
    expect(opts({ id: 7, endCursor: "f" })).toEqual({ cursor: "c", numItems: 10, id: 7, endCursor: "f", maximumRowsRead: LIST_PAGE.max, maximumBytesRead: LIST_PAGE.bytes });
    expect(opts({ numItems: 1e9, maximumRowsRead: Infinity, maximumBytesRead: 1e12 })).toMatchObject({ numItems: 200, maximumRowsRead: 200, maximumBytesRead: LIST_PAGE.bytes });
    expect(opts({ numItems: -3 })).toMatchObject({ numItems: 1 });
    expect(opts({ numItems: NaN })).toMatchObject({ numItems: 50 });
  });

  test("módulo desligado, sem permissão e fora da organização", async () => {
    const list = () => as("admin").query(api.catalog.listItems, { organizationId, filters: { minPriceCents: -1 }, paginationOpts: { numItems: 5, cursor: null } });
    await t.run(async (ctx) => {
      const org = (await ctx.db.get(organizationId))!;
      await ctx.db.patch(organizationId, { settings: { ...org.settings, modules: { catalog: false } } });
    });
    expect(await list()).toEqual({ page: [], isDone: true, continueCursor: "" });
    const stranger = await t.run((ctx) => ctx.db.insert("users", { email: "fora@loja.test" }));
    await expect(
      t.withIdentity({ subject: `${stranger}|s1` }).query(api.catalog.listItems, { organizationId, paginationOpts: { numItems: 5, cursor: null } }),
    ).rejects.toThrow();
  });
});

describe("marca, etiqueta e cadastro incompleto", () => {
  beforeEach(async () => {
    const mine = { ownerMemberId: who.owner.memberId };
    await add("mesa", { brand: "Orla", category: "Móvel", tags: ["Promoção"], imageUrls: ["https://x.test/1.jpg"], attributes: [{ name: "Estilo", value: "rústico" }] });
    await add("cadeira", { brand: "Orla", tags: ["promocao", "Novo"] });
    await add("cama", { brand: "Orla", tags: ["Promoção"] }, { visibility: "admins", ...mine });
  });
  const only = async (name: Who, filters: NonNullable<ListArgs["filters"]>) => (await names(name, { filters })).filter((n) => ["mesa", "cadeira", "cama"].includes(n));

  test("cada filtro devolve só o que casa e a pessoa vê, também na busca", async () => {
    expect(await names("admin", { filters: { brand: "Orla" } })).toEqual(["cadeira", "cama", "mesa"]);
    expect(await names("owner", { filters: { brand: "Orla" } })).toEqual(["cadeira", "mesa", "cama"]);
    expect(await names("other", { filters: { brand: "Orla" } })).toEqual(["cadeira", "mesa"]);
    expect(await only("admin", { brand: null })).toEqual([]);
    expect(await names("other", { filters: { tag: "PROMOCAO" } })).toEqual(["cadeira", "mesa"]);
    expect(await names("other", { filters: { tag: "Novo" } })).toEqual(["cadeira"]);
    expect(await only("admin", { tag: null })).toEqual([]);
    expect((await names("other", { filters: { tag: null } })).sort()).toEqual(["apto", "casa", "vaga", "visita"]);
    expect(await only("other", { missing: "foto" })).toEqual(["cadeira"]);
    expect(await only("other", { missing: "categoria" })).toEqual(["cadeira"]);
    expect(await names("other", { filters: { missing: "categoria", category: "Imóvel" } })).toEqual([]);
    expect(await names("other", { filters: { missing: "marca" } })).toEqual(["apto", "casa", "vaga", "visita"]);
    const search = (name: Who) => as(name).query(api.catalog.searchProducts, { organizationId, query: "orla", filters: { tag: "promoção" } });
    expect((await search("other")).map((r) => r.product.name).sort()).toEqual(["cadeira", "mesa"]);
    expect((await search("owner")).map((r) => r.product.name).sort()).toEqual(["cadeira", "cama", "mesa"]);
  });

  test("sem perfil: todos enquanto não há vocabulário; depois, os sem característica", async () => {
    expect(await only("other", { missing: "perfil" })).toEqual(["cadeira", "mesa"]);
    await as("admin").mutation(api.catalogProfile.saveTrait, { organizationId, name: "Estilo", values: [{ value: "rústico", synonyms: [] }], multi: false });
    expect(await only("other", { missing: "perfil" })).toEqual(["cadeira"]);
  });

  test("texto vazio ou comprido demais é recusado", async () => {
    for (const filters of [{ brand: " " }, { brand: "x".repeat(81) }, { tag: "" }, { tag: "x".repeat(81) }]) {
      await expect(names("admin", { filters }), JSON.stringify(filters)).rejects.toThrow(/inválida/);
    }
  });
});

describe("singular e plural na busca", () => {
  const search = async (query: string) =>
    (await as("admin").query(api.catalog.searchProducts, { organizationId, query, limit: 50 })).map((r) => r.product.name);

  test("acha nos dois sentidos, com a escrita igual na frente", async () => {
    await add("Avaliação nutricional");
    await add("Plano de avaliações");
    await add("Consulta de fisioterapia");
    await add("Consultas mensais");
    await add("Consultoria");

    expect(await search("avaliação")).toEqual(["Avaliação nutricional", "Plano de avaliações"]);
    expect(await search("avaliações")).toEqual(["Plano de avaliações", "Avaliação nutricional"]);
    expect(await search("avaliacoes")).toEqual(["Plano de avaliações", "Avaliação nutricional"]);
    expect(await search("consultas")).toEqual(["Consultas mensais", "Consulta de fisioterapia"]);
    expect(await search("consulta")).toEqual(["Consulta de fisioterapia", "Consultas mensais"]);
  });

  test("as formas dividem a cota de leitura do termo, sem somar", () => {
    for (const token of ["consulta", "consultas", "avaliacoes", "pinceis", "sais", "x1"]) {
      for (const budget of [20, 33, 200]) {
        const plan = searchFormBudget(token, budget);
        expect(plan.map((p) => p.term)).toEqual(searchForms(token));
        expect(plan.reduce((sum, p) => sum + p.limit, 0), token).toBe(budget);
        expect(plan[0].limit, token).toBeGreaterThanOrEqual(budget / 2);
        expect(plan.every((p) => p.limit >= 1), token).toBe(true);
      }
    }
  });

  test("com erro de digitação continua corrigindo, e o atendente usa a mesma busca", async () => {
    await add("Consulta de fisioterapia");
    expect(await search("fisioterapai")).toEqual(["Consulta de fisioterapia"]);
    const ai = await t.run((ctx) => searchVisibleItems(ctx, aiCatalogViewer(organizationId), { query: "consultas", limit: 10 }));
    expect(ai.map((r) => r.item.name)).toEqual(["Consulta de fisioterapia"]);
  });
});
