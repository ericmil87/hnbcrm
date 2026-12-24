import { describe, expect, it, vi } from "vitest";
import { EMPTY_FILTERS, NONE_VALUE, type CatalogFilters } from "./catalogFilters";
import {
  activeView, collectPages, listPageSize, listPhase, openFlagsLabel, probeHasItems, rowFromItem, serverFilters, shouldLoadNext, visibleViews, type CatalogFoundItem,
} from "./catalogList";
import { fieldFilterError, fieldFiltersParam, serverFieldFilters, withFieldFilter, type CatalogFieldDef } from "./catalogListFields";
import { itemLabel } from "./catalogItemLabel";

const members = (enabled: boolean) => ({ enabled, allowAdmins: true, allowTeam: true, defaultVisibility: "team" as const, teamUpdatesAvailability: false });
const none = { items: false, management: false };

describe("abas de visão", () => {
  it("organização simples: só 'todos' para quem não vê a gestão", () => {
    expect(visibleViews({ seesManagement: false, memberItems: members(false) }, none)).toEqual(["todos"]);
    expect(visibleViews({ seesManagement: true, memberItems: members(false) }, none)).toEqual(["todos", "gestao"]);
  });
  it("itens de membro ligados ou itens próprios abrem 'empresa' e 'meus'", () => {
    expect(visibleViews({ seesManagement: false, memberItems: members(true) }, none)).toEqual(["todos", "empresa", "meus"]);
    expect(visibleViews({ seesManagement: false, memberItems: members(false) }, { items: true, management: true })).toEqual(["todos", "empresa", "meus", "gestao"]);
  });
  it("visão pedida na URL que a pessoa não tem cai em 'todos'", () => {
    expect(activeView("gestao", ["todos", "empresa", "meus"])).toBe("todos");
    expect(activeView("meus", ["todos", "empresa", "meus"])).toBe("meus");
  });
  it("sondagem vazia com mais páginas ainda conta como ter itens", () => {
    expect(probeHasItems(undefined)).toBe(false);
    expect(probeHasItems({ page: [], isDone: true })).toBe(false);
    expect(probeHasItems({ page: [], isDone: false })).toBe(true);
  });
});

describe("filtros enviados ao servidor", () => {
  const build = (over: Partial<CatalogFilters>, shop = true) => serverFilters({ ...EMPTY_FILTERS, ...over }, [], { shop });

  it("nada ligado não manda filtro; cada um vira o argumento certo", () => {
    expect(build({})).toBeUndefined();
    expect(build({ category: "Casas", brand: NONE_VALUE, tag: "Novo", availability: "reserved", visibility: "ocultos", missing: "foto", itemType: "servicos" })).toEqual({
      category: "Casas", brand: null, tag: "Novo", availability: "reserved", visible: false, missing: "foto", itemType: "service",
    });
  });
  it("'sem perfil' só existe com a extensão Loja", () => {
    expect(build({ missing: "perfil" })).toEqual({ missing: "perfil" });
    expect(build({ missing: "perfil" }, false)).toBeUndefined();
  });
  it("valor da URL que o servidor recusaria é ignorado", () => {
    expect(build({ category: "x".repeat(81), brand: "  " })).toBeUndefined();
  });
  it("página pequena só quando o filtro tem índice", () => {
    expect(listPageSize(undefined)).toBe(50);
    expect(listPageSize({ category: "Casas" })).toBe(50);
    expect(listPageSize({ brand: "Aurora" })).toBe(200);
    expect(listPageSize({ category: "Casas", visible: true })).toBe(200);
  });
});

describe("campos do ramo como filtro", () => {
  const def = (key: string, type: CatalogFieldDef["type"], over: Partial<CatalogFieldDef> = {}) =>
    ({ _id: key, _creationTime: 0, organizationId: "o", key, label: key, type, filterable: true, aiVisible: true, required: false, order: 0, createdAt: 0, updatedAt: 0, ...over }) as CatalogFieldDef;
  const DEFS = [
    def("quartos", "number"), def("bairro", "select", { options: ["Centro", "Praia"] }), def("mobiliado", "boolean"),
    def("entrega", "date"), def("obs", "text", { filterable: false }), def("antigo", "text", { archivedAt: 1 }),
  ];

  it("vai e volta da URL e descarta o que não entende", () => {
    const values = { quartos: { min: "2", max: "4" }, bairro: { eq: "Vila & Cia = 1" } };
    expect(fieldFiltersParam.parse(fieldFiltersParam.serialize(values))).toEqual(values);
    expect(fieldFiltersParam.serialize({})).toBeNull();
    expect(fieldFiltersParam.parse("__proto__.eq=1&quartos.zzz=1&quartos.min=&solto=1")).toEqual({});
  });
  it("monta a operação pelo tipo e só com campo que filtra", () => {
    expect(serverFieldFilters(DEFS, {
      quartos: { min: "2" }, bairro: { eq: "Praia" }, mobiliado: { eq: "nao" }, entrega: { min: "2027-01-01", max: "2027-02-01" }, obs: { eq: "x" }, antigo: { eq: "x" },
    })).toEqual([
      { key: "quartos", op: "gte", value: "2" },
      { key: "bairro", op: "eq", value: "Praia" },
      { key: "mobiliado", op: "is_false" },
      { key: "entrega", op: "between", value: ["2027-01-01", "2027-02-01"] },
    ]);
  });
  it("valor que o servidor recusaria não é enviado, e a tela diz por quê", () => {
    const bad = { quartos: { min: "5", max: "2" }, bairro: { eq: "Lua" } };
    expect(serverFieldFilters(DEFS, bad)).toEqual([]);
    expect(fieldFilterError(DEFS[0], bad.quartos)).toMatch(/mínimo é maior/);
    expect(fieldFilterError(DEFS[0], { min: "abc" })).toMatch(/número/);
    expect(fieldFilterError(DEFS[0], undefined)).toBeNull();
  });
  it("apagar a última parte tira o campo", () => {
    expect(withFieldFilter({ quartos: { min: "2" } }, "quartos", { max: "3" })).toEqual({ quartos: { min: "2", max: "3" } });
    expect(withFieldFilter({ quartos: { min: "2" } }, "quartos", { min: "" })).toEqual({});
  });
});

describe("páginas", () => {
  it("página curta ou vazia com mais a ler pede a próxima até ter o que a tela quer", () => {
    expect(shouldLoadNext({ status: "CanLoadMore", loaded: 0, wanted: 50 })).toBe(true);
    expect(shouldLoadNext({ status: "CanLoadMore", loaded: 50, wanted: 50 })).toBe(false);
    expect(shouldLoadNext({ status: "LoadingMore", loaded: 0, wanted: 50 })).toBe(false);
    expect(shouldLoadNext({ status: "Exhausted", loaded: 0, wanted: 50 })).toBe(false);
  });
  it("vazio só quando acabou", () => {
    expect(listPhase({ status: "LoadingFirstPage", loaded: 0 })).toBe("loading");
    expect(listPhase({ status: "CanLoadMore", loaded: 0 })).toBe("seeking");
    expect(listPhase({ status: "Exhausted", loaded: 0 })).toBe("empty");
    expect(listPhase({ status: "LoadingMore", loaded: 3 })).toBe("ready");
  });
  it("lê todas as páginas seguindo o cursor, e falha em vez de devolver parte", async () => {
    const pages = [{ page: [1], isDone: false, continueCursor: "a" }, { page: [], isDone: false, continueCursor: "b" }, { page: [2], isDone: true, continueCursor: "" }];
    const fetchPage = vi.fn(async (cursor: string | null) => pages[cursor === null ? 0 : cursor === "a" ? 1 : 2]);
    expect(await collectPages(fetchPage)).toEqual([1, 2]);
    await expect(collectPages(async () => pages[0], 3)).rejects.toThrow();
  });
});

describe("linhas", () => {
  it("resultado da busca vira a mesma linha da lista", () => {
    const row = rowFromItem({
      _id: "p1", code: "1", name: "Casa", priceCents: 100, availability: "available", visible: true, imageUrls: ["https://x.test/a.png"],
      variants: [{ name: "A", priceCents: 5 }, { name: "B" }], tags: [], visibility: "admins", canEdit: false, canSetAvailability: true, quantity: 2, openFlags: 3,
    } as unknown as CatalogFoundItem);
    expect(row).toMatchObject({ image: "https://x.test/a.png", variantCount: 2, ownVariantPrices: [5], visibility: "admins", canEdit: false, canSetAvailability: true, quantity: 2, openFlags: 3 });
  });
  it("nome do item: neutro por padrão, o da organização quando informado", () => {
    expect([itemLabel(1), itemLabel(0), itemLabel(2)]).toEqual(["item", "itens", "itens"]);
    expect(itemLabel(2, { singular: "Imóvel", plural: "Imóveis" })).toBe("imóveis");
  });
});

describe("selo de sinalização", () => {
  it("sem sinalização não há selo; no teto do servidor vira \"9+\"", () => {
    expect([undefined, 0, 1, 9, 10].map(openFlagsLabel)).toEqual([null, null, "1", "9", "9+"]);
  });
});
