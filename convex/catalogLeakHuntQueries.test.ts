// @vitest-environment node
/// <reference types="vite/client" />
/**
 * CAÇA A VAZAMENTO, superfície APP: todas as funções públicas do catálogo que recebem id, código, texto ou lista,
 * chamadas por quem não alcança o item de gestão (Caio `edit_own`, Edu `view`, Nádia `none`, Paula `edit_all` fora da
 * gestão). Um teste por tentativa. Cenário e controles positivos: `catalogLeakHuntSetup.test.ts`.
 */
import { describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { ITEM_NOT_FOUND, PRIVATE_NOT_AVAILABLE } from "./lib/catalogAccess";
import {
  COMPANY_SECRET, drainPages, HIDDEN, NOW, OPEN, OUTSIDERS, page, refusal, scenario, SECRET, told, traces, useLeakHuntClock, type Scenario,
} from "./catalogLeakHuntSetup.test";

useLeakHuntClock();

/** Quem lê o catálogo, mas não o segredo. */
const READERS = ["caio", "edu", "paula"] as const;
/** Quem escreve no catálogo, mas não no segredo. */
const WRITERS = ["caio", "paula"] as const;
const VISIBLE = [OPEN.name, HIDDEN.name].sort();

/** Id de um item que existiu e foi apagado: a resposta para o segredo tem de ser a mesma. */
async function ghost(s: Scenario): Promise<Id<"catalogItems">> {
  const id = await s.plant({ code: "FANTASMA", name: "Fantasma", priceCents: 1 });
  await s.t.run((ctx) => ctx.db.delete(id));
  return id;
}
const productOf = (over: Record<string, unknown> = {}) => ({ code: "NOVO-1", name: "Item Qualquer", priceCents: 1000, ...over });

describe("ficha pelo id", () => {
  test.each(OUTSIDERS)("getProduct: %s", async (who) => {
    const s = await scenario();
    for (const productId of [s.secretId, s.companySecretId]) {
      expect(await s.as(who).query(api.catalog.getProduct, { organizationId: s.organizationId, productId })).toBeNull();
    }
  });

  test.each(OUTSIDERS)("getItemDetail: %s", async (who) => {
    const s = await scenario();
    expect(await s.as(who).query(api.catalog.getItemDetail, { organizationId: s.organizationId, itemId: s.secretId, now: NOW })).toBeNull();
  });

  test("getItemDetail com `now` absurdo responde o mesmo que item inexistente, sem erro que o denuncie", async () => {
    const s = await scenario();
    const itemId = await ghost(s);
    for (const now of [-1, 0, 1e300, Number.MAX_SAFE_INTEGER]) {
      const ask = (id: Id<"catalogItems">) => s.as("caio").query(api.catalog.getItemDetail, { organizationId: s.organizationId, itemId: id, now });
      expect(await ask(s.secretId)).toEqual(await ask(itemId));
    }
  });

  test("getItemDetail pedindo pela organização B, de quem é admin lá", async () => {
    const s = await scenario();
    expect(await s.as(s.olga).query(api.catalog.getItemDetail, { organizationId: s.otherOrgId, itemId: s.secretId, now: NOW })).toBeNull();
    expect(await refusal(s.as(s.olga).query(api.catalog.getItemDetail, { organizationId: s.organizationId, itemId: s.secretId, now: NOW }))).not.toMatch(/Jardim/);
  });

  test.each(OUTSIDERS)("getItemPricing (preço agendado): %s recebe o mesmo que para item inexistente", async (who) => {
    const s = await scenario();
    const ask = (itemId: Id<"catalogItems">) =>
      s.as(who).query(api.catalogPrices.getItemPricing, { itemId, now: NOW }).catch(told);
    const answer = await ask(s.secretId);
    s.clean(answer);
    expect(answer).toEqual(await ask(await ghost(s)));
  });

  test.each(OUTSIDERS)("listAvailabilityHistory e a versão paginada: %s", async (who) => {
    const s = await scenario();
    expect(await s.as(who).query(api.catalogAvailability.listAvailabilityHistory, { itemId: s.secretId })).toEqual([]);
    expect((await s.as(who).query(api.catalogAvailability.listAvailabilityHistoryPage, { itemId: s.secretId, paginationOpts: page() })).page).toEqual([]);
  });
});

describe("listas", () => {
  test.each(READERS)("listItems nas quatro visões: %s só vê os itens da equipe", async (who) => {
    const s = await scenario();
    for (const view of [undefined, "all", "company", "mine", "management"] as const) {
      const rows = await drainPages((cursor) =>
        s.as(who).query(api.catalog.listItems, { organizationId: s.organizationId, ...(view ? { view } : {}), paginationOpts: page(1, cursor) }));
      s.clean(rows);
      expect(rows.map((r) => r.name).sort(), String(view)).toEqual(view === "mine" || view === "management" ? [] : VISIBLE);
    }
  });

  test("listItems: Nádia, sem acesso ao catálogo, não recebe nada", async () => {
    const s = await scenario();
    for (const view of ["all", "management"] as const) {
      expect((await s.as("nadia").query(api.catalog.listItems, { organizationId: s.organizationId, view, paginationOpts: page() })).page).toEqual([]);
    }
  });

  test.each(READERS)("listProducts e listProductRows: %s", async (who) => {
    const s = await scenario();
    const whole = await s.as(who).query(api.catalog.listProducts, { organizationId: s.organizationId, paginationOpts: page() });
    const rows = await s.as(who).query(api.catalog.listProductRows, { organizationId: s.organizationId, paginationOpts: page() });
    s.clean([whole, rows]);
    expect(rows.page.map((r) => r.name).sort()).toEqual(VISIBLE);
  });

  const now = NOW;
  test.each([
    ["categoria", { category: SECRET.category }],
    ["marca", { brand: SECRET.brand }],
    ["etiqueta", { tag: SECRET.tag }],
    ["campo de texto", { fieldFilters: [{ key: "bairro", op: "eq" as const, value: SECRET.bairro }] }],
    ["campo numérico", { fieldFilters: [{ key: "quartos", op: "gte" as const, value: SECRET.quartos }] }],
    ["faixa de preço", { minPriceCents: SECRET.priceCents - 1, maxPriceCents: SECRET.priceCents + 1 }],
    ["o que falta no cadastro", { missing: "categoria" as const, minPriceCents: COMPANY_SECRET.priceCents }],
  ])("filtro que só o segredo atende (%s) responde como um filtro sem ninguém", async (_label, filters) => {
    const s = await scenario();
    for (const who of READERS) {
      for (const view of ["all", "management"] as const) {
        const result = await s.as(who).query(api.catalog.listItems, { organizationId: s.organizationId, view, filters, now, paginationOpts: page() });
        expect(result.page).toEqual([]);
        expect(result.isDone).toBe(true);
      }
      const found = await s.as(who).query(api.catalog.searchProducts, { organizationId: s.organizationId, query: SECRET.name, filters, now });
      expect(found).toEqual([]);
    }
  });

  test.each(OUTSIDERS)("listFilterOptions nas quatro visões: %s não vê categoria, marca, etiqueta nem contagem", async (who) => {
    const s = await scenario();
    for (const view of [undefined, "company", "mine", "management"] as const) {
      const options = await s.as(who).query(api.catalog.listFilterOptions, { organizationId: s.organizationId, ...(view ? { view } : {}) });
      s.clean(options);
      const counted = [...options.categories, ...options.brands, ...options.tags].reduce((sum, row) => sum + row.count, 0);
      expect(counted).toBe(who === "nadia" || view === "mine" || view === "management" ? 0 : 3);
    }
  });

  test.each(READERS)("páginas, contagens, isDone e cursor: %s recebe o mesmo com e sem o segredo no banco", async (who) => {
    const s = await scenario();
    const me = s.as(who);
    const everything = async () => ({
      items: await me.query(api.catalog.listItems, { organizationId: s.organizationId, paginationOpts: page(2) }),
      management: await me.query(api.catalog.listItems, { organizationId: s.organizationId, view: "management", paginationOpts: page(2) }),
      rows: await me.query(api.catalog.listProductRows, { organizationId: s.organizationId, paginationOpts: page(2) }),
      filtered: await me.query(api.catalog.listItems, { organizationId: s.organizationId, filters: { availability: "available" }, paginationOpts: page(2) }),
      options: await me.query(api.catalog.listFilterOptions, { organizationId: s.organizationId }),
      send: await me.query(api.catalogSend.searchForSend, { organizationId: s.organizationId, query: "", includeHidden: true }),
      flags: await me.query(api.catalogFlags.countOpenFlags, { organizationId: s.organizationId }),
      queue: await me.query(api.catalogFlags.listOpenFlags, { organizationId: s.organizationId, scope: "queue", paginationOpts: page(1) }),
      coverage: await me.query(api.catalogProfile.profileCoverage, { organizationId: s.organizationId }),
      traits: await me.query(api.catalogProfile.suggestTraitsFromCatalog, { organizationId: s.organizationId }),
      typo: await me.query(api.catalog.searchProducts, { organizationId: s.organizationId, query: "cobertra casa" }),
    });
    const withSecret = await everything();
    await s.t.run(async (ctx) => {
      for (const id of [s.secretId, s.companySecretId, s.flagId, s.companyFlagId]) await ctx.db.delete(id);
    });
    expect(withSecret).toEqual(await everything());
  });

  test("cursores forjados não abrem a faixa da gestão", async () => {
    const s = await scenario();
    const first = await s.as("ana").query(api.catalog.listItems, { organizationId: s.organizationId, view: "management", paginationOpts: page(1) });
    const forged = [
      first.continueCursor, `faixa:0:${first.continueCursor}`, `faixa:1:${first.continueCursor}`, `faixa:1:inicio:${first.continueCursor}`,
      "faixa:1:inicio:", "faixa:2:inicio:", "faixa:99:inicio:x", "faixa:-1:inicio:", "faixa:1:",
    ];
    for (const who of READERS) {
      for (const view of ["all", "company", "mine", "management"] as const) {
        for (const cursor of forged) {
          // Cursor inválido pode ser recusado; o que não pode é trazer o segredo, nem na resposta nem no erro.
          const answer = await s.as(who).query(api.catalog.listItems, { organizationId: s.organizationId, view, paginationOpts: page(50, cursor) })
            .catch(told);
          s.clean(answer, [cursor]);
        }
      }
    }
  });

  test("`endCursor` da gestão não estica a página até o segredo", async () => {
    const s = await scenario();
    const boss = await s.as("ana").query(api.catalog.listItems, { organizationId: s.organizationId, paginationOpts: page(50) });
    for (const who of READERS) {
      for (const endCursor of [boss.continueCursor, `faixa:1:${boss.continueCursor}`, `faixa:9:inicio:${boss.continueCursor}`]) {
        const answer = await s.as(who)
          .query(api.catalog.listItems, { organizationId: s.organizationId, paginationOpts: { ...page(50), endCursor } as never })
          .catch(told);
        s.clean(answer, [endCursor]);
      }
    }
  });

  test("`now` absurdo com faixa de preço: recusa igual para todos ou lista sem o segredo", async () => {
    const s = await scenario();
    for (const instant of [-1, 1e300, undefined]) {
      const answer = await s.as("caio")
        .query(api.catalog.listItems, { organizationId: s.organizationId, filters: { minPriceCents: SECRET.scheduledCents }, ...(instant === undefined ? {} : { now: instant }), paginationOpts: page() })
        .catch(told);
      s.clean(answer);
    }
  });

  test("pedir a lista da organização A sendo da organização B", async () => {
    const s = await scenario();
    s.clean(await refusal(s.as(s.olga).query(api.catalog.listItems, { organizationId: s.organizationId, view: "management", paginationOpts: page() })));
    s.clean(await refusal(s.as(s.olga).query(api.catalog.searchProducts, { organizationId: s.organizationId, query: SECRET.name })), [SECRET.name]);
  });
});

describe("busca", () => {
  test.each([
    ["nome exato", SECRET.name],
    ["começo do nome", "Cobertura Jard"],
    ["erro de digitação", "Cobertra Jardin Secrto"],
    ["palavra que só o segredo tem", "Miragem"],
    ["apelido", SECRET.alias],
    ["código", SECRET.code],
    ["código externo", SECRET.externalCode],
    ["etiqueta", SECRET.tag],
    ["valor do campo do ramo", SECRET.bairro],
    ["item da empresa", COMPANY_SECRET.name],
  ])("searchProducts e searchForSend por %s", async (_label, query) => {
    const s = await scenario();
    for (const who of READERS) {
      for (const view of [undefined, "management", "mine"] as const) {
        expect(await s.as(who).query(api.catalog.searchProducts, { organizationId: s.organizationId, query, includeHidden: true, limit: 50, ...(view ? { view } : {}) })).toEqual([]);
      }
      expect((await s.as(who).query(api.catalogSend.searchForSend, { organizationId: s.organizationId, query, includeHidden: true, now: NOW })).products).toEqual([]);
    }
    expect(await s.as("nadia").query(api.catalog.searchProducts, { organizationId: s.organizationId, query })).toEqual([]);
    expect((await s.as("nadia").query(api.catalogSend.searchForSend, { organizationId: s.organizationId, query })).products).toEqual([]);
  });
});

describe("envio no chat", () => {
  test.each(OUTSIDERS)("sendProducts com o id do segredo: %s não envia nem grava nada", async (who) => {
    const s = await scenario();
    const send = (productId: Id<"catalogItems">) => refusal(s.as(who).action(api.catalogSend.sendProducts, { conversationId: s.conversationId, items: [{ productId }] }));
    const denied = await send(s.secretId);
    expect(denied).toContain(ITEM_NOT_FOUND);
    expect(denied).toBe(await send(await ghost(s)));
    expect(await s.t.run((ctx) => ctx.db.query("messages").collect())).toEqual([]);
  });

  test("sendProducts misturando um item visível e o segredo não envia o visível nem cita o outro", async () => {
    const s = await scenario();
    s.clean(await refusal(s.as("caio").action(api.catalogSend.sendProducts, { conversationId: s.conversationId, items: [{ productId: s.openId }, { productId: s.secretId, variant: "x" }] })));
    expect(await s.t.run((ctx) => ctx.db.query("messages").collect())).toEqual([]);
  });
});

describe("sinalizações", () => {
  test.each(OUTSIDERS)("listItemFlags e o contador da linha: %s", async (who) => {
    const s = await scenario();
    for (const status of [undefined, "open", "resolved"] as const) {
      expect(await s.as(who).query(api.catalogFlags.listItemFlags, { itemId: s.secretId, ...(status ? { status } : {}) })).toEqual([]);
    }
  });

  test.each(OUTSIDERS)("listOpenFlags (minhas e fila) e countOpenFlags: %s", async (who) => {
    const s = await scenario();
    for (const scope of ["mine", "queue"] as const) {
      const rows = await drainPages((cursor) => s.as(who).query(api.catalogFlags.listOpenFlags, { organizationId: s.organizationId, scope, paginationOpts: page(1, cursor) }));
      s.clean(rows);
    }
    // Só a sinalização da Casa Aurora, na fila de quem edita todos.
    expect(await s.as(who).query(api.catalogFlags.countOpenFlags, { organizationId: s.organizationId })).toEqual({ count: who === "paula" ? 1 : 0, capped: false });
  });

  test.each(OUTSIDERS)("flagItem no segredo: %s é recusado como em item inexistente, sem linha nova", async (who) => {
    const s = await scenario();
    const flag = (itemId: Id<"catalogItems">) => refusal(s.as(who).mutation(api.catalogFlags.flagItem, { itemId, reason: "price" }));
    const denied = await flag(s.secretId);
    s.clean(denied);
    expect(denied).toBe(await flag(await ghost(s)));
    expect(await s.t.run(async (ctx) => (await ctx.db.query("catalogItemFlags").collect()).length)).toBe(3);
  });

  test.each(OUTSIDERS)("resolveFlag da sinalização do segredo: %s é recusado e ela segue aberta", async (who) => {
    const s = await scenario();
    s.clean(await refusal(s.as(who).mutation(api.catalogFlags.resolveFlag, { flagId: s.flagId, resolution: "fixed" })));
    s.clean(await refusal(s.as(who).mutation(api.catalogFlags.resolveFlag, { flagId: s.companyFlagId, resolution: "correct" })));
    expect(await s.t.run(async (ctx) => (await ctx.db.get(s.flagId))?.status)).toBe("open");
  });
});

describe("alterar o segredo", () => {
  type Write = (s: Scenario, who: (typeof OUTSIDERS)[number], itemId: Id<"catalogItems">) => Promise<unknown>;
  const WRITES: [string, Write][] = [
    ["updateProduct", (s, who, productId) => s.as(who).mutation(api.catalog.updateProduct, { organizationId: s.organizationId, productId, product: productOf() })],
    ["updateProduct tomando o dono e abrindo à equipe", (s, who, productId) =>
      s.as(who).mutation(api.catalog.updateProduct, { organizationId: s.organizationId, productId, product: productOf(), ownerMemberId: s.people[who].memberId, visibility: "team" })],
    ["removeProduct", (s, who, productId) => s.as(who).mutation(api.catalog.removeProduct, { organizationId: s.organizationId, productId })],
    ["setItemFields", (s, who, itemId) => s.as(who).mutation(api.catalogFields.setItemFields, { organizationId: s.organizationId, itemId, fields: { quartos: 1 } })],
    ["setScheduledPrices", (s, who, itemId) => s.as(who).mutation(api.catalogPrices.setScheduledPrices, { itemId, scheduledPrices: [] })],
    ["setItemAvailability", (s, who, itemId) => s.as(who).mutation(api.catalogAvailability.setItemAvailability, { itemId, availability: "unavailable" })],
    ["confirmItemAvailability", (s, who, itemId) => s.as(who).mutation(api.catalogAvailability.confirmItemAvailability, { itemId })],
  ];
  test.each(WRITES.flatMap(([label, write]) => OUTSIDERS.map((who) => [label, who, write] as const)))("%s: %s é recusado como em item inexistente", async (_label, who, write) => {
    const s = await scenario();
    const denied = await refusal(write(s, who, s.secretId));
    s.clean(denied);
    expect(denied).toBe(await refusal(write(s, who, await ghost(s))));
    await s.untouched();
  });

  const CHANGES = [
    { kind: "availability", availability: "unavailable" }, { kind: "visible", visible: false }, { kind: "category", category: "X" },
    { kind: "brand", brand: "X" }, { kind: "priceAdjust", percent: 10 }, { kind: "price", priceCents: 1 },
    { kind: "scope", visibility: "team", ownerMemberId: null }, { kind: "delete" },
  ] as const;
  test.each(CHANGES)("bulkUpdateProducts $kind: ignora o segredo em silêncio", async (change) => {
    const s = await scenario();
    for (const who of WRITERS) {
      const result = await s.as(who).mutation(api.catalog.bulkUpdateProducts, { organizationId: s.organizationId, productIds: [s.secretId], change });
      expect(result).toEqual({ updated: 0, unchanged: 0, errors: [] });
    }
    await s.untouched();
  });

  test("bulkUpdateProducts com um item visível no lote: a contagem e os erros não contam o segredo", async () => {
    const s = await scenario();
    const result = await s.as("caio").mutation(api.catalog.bulkUpdateProducts, {
      organizationId: s.organizationId, productIds: [s.openId, s.secretId, s.companySecretId], change: { kind: "category", category: "X" },
    });
    expect(result).toMatchObject({ updated: 0, unchanged: 0, errors: [{ itemId: s.openId }] });
    s.clean(result);
    await s.untouched();
  });

  test.each(["edu", "nadia"] as const)("bulkUpdateProducts: %s não recebe nada do segredo", async (who) => {
    const s = await scenario();
    const answer = await s.as(who)
      .mutation(api.catalog.bulkUpdateProducts, { organizationId: s.organizationId, productIds: [s.secretId], change: { kind: "availability", availability: "unavailable" } })
      .catch(told);
    s.clean(answer);
    await s.untouched();
  });

  test("applyProfiles no segredo: nada muda, nada volta", async () => {
    const s = await scenario();
    for (const who of WRITERS) {
      const result = await s.as(who).mutation(api.catalog.applyProfiles, {
        organizationId: s.organizationId, mode: "replace", items: [{ productId: s.secretId, profile: [{ key: "vista", values: ["rua"] }] }],
      });
      expect(result).toEqual({ updated: 0, unchanged: 0, errors: [] });
    }
    await s.untouched();
  });

  test("a Olga, admin da organização B, não altera nem exclui pela organização dela", async () => {
    const s = await scenario();
    const org = { organizationId: s.otherOrgId, productId: s.secretId };
    expect(await refusal(s.as(s.olga).mutation(api.catalog.updateProduct, { ...org, product: productOf() }))).toBe(ITEM_NOT_FOUND);
    expect(await refusal(s.as(s.olga).mutation(api.catalog.removeProduct, org))).toBe(ITEM_NOT_FOUND);
    expect(await s.as(s.olga).mutation(api.catalog.bulkUpdateProducts, { organizationId: s.otherOrgId, productIds: [s.secretId], change: { kind: "delete" } }))
      .toEqual({ updated: 0, unchanged: 0, errors: [] });
    await s.untouched();
  });
});

describe("código", () => {
  // Resíduo aceito na documentação: o código é único na organização, então a recusa diz que ELE está em uso.
  test("criar com o código do segredo: a recusa não diz de quem é nem o quê", async () => {
    const s = await scenario();
    for (const who of WRITERS) {
      for (const [field, typed] of [["code", SECRET.code], ["externalCode", SECRET.externalCode]] as const) {
        const denied = await refusal(s.as(who).mutation(api.catalog.createProduct, { organizationId: s.organizationId, product: productOf({ [field]: typed }), ...own(s, who) }));
        expect(denied).toMatch(/código/i);
        s.clean(denied, [typed]);
      }
    }
    await s.untouched();
  });

  /** O segredo SEM código digitado: o automático vem do nome e da marca. */
  const plantAuto = (s: Scenario) =>
    s.plant({ name: "Sobrado Velado", priceCents: SECRET.priceCents } as never, { visibility: "admins", ownerMemberId: s.people.bia.memberId });

  test("código automático: o item novo do Caio não denuncia, pelo sufixo, que já existe um item de gestão com o mesmo nome", async () => {
    const s = await scenario();
    const create = async (name: string) => {
      const id = await s.as("caio").mutation(api.catalog.createProduct, { organizationId: s.organizationId, product: { name, priceCents: 1 }, ...own(s, "caio") });
      return (await s.as("caio").query(api.catalog.getProduct, { organizationId: s.organizationId, productId: id }))!.code;
    };
    await plantAuto(s);
    const taken = await create("Sobrado Velado");
    const free = await create("Sobrado Livre");
    expect(/~\d+$/.test(taken)).toBe(/~\d+$/.test(free));
  });

  test("código automático digitado do segredo: mesma resposta que um código automático livre", async () => {
    const s = await scenario();
    const id = await plantAuto(s);
    const code = (await s.t.run((ctx) => ctx.db.get(id)))!.code;
    expect(code).toMatch(/^auto:/);
    const preview = async (typed: string, name: string) => {
      const { created, updated, errors } = await s.as("caio").mutation(api.catalog.importProducts, {
        organizationId: s.organizationId, dryRun: true, products: [{ code: typed, name, priceCents: 5 }],
      });
      return { created, updated, errors: errors.length };
    };
    expect(await preview(code, "Sobrado Velado")).toEqual(await preview(code.replace("velado", "livre"), "Sobrado Livre"));
  });
});

/** Caio só cria em nome próprio; Paula, da empresa. */
const own = (s: Scenario, who: "caio" | "paula") => (who === "caio" ? { ownerMemberId: s.people.caio.memberId } : {});

describe("planilha", () => {
  const line = (over: Record<string, unknown> = {}) => ({ code: SECRET.code, name: SECRET.name, priceCents: 1, ...over });
  test.each(WRITERS.flatMap((who) => [true, false].map((dryRun) => [who, dryRun] as const)))("importProducts com o código do segredo: %s, prévia=%s", async (who, dryRun) => {
    const s = await scenario();
    const result = await s.as(who).mutation(api.catalog.importProducts, { organizationId: s.organizationId, dryRun, products: [line()] });
    // A linha digitada volta no erro; preço, diferença e contagem do item escondido, não.
    s.clean(result, [SECRET.code, SECRET.name]);
    expect(result).toMatchObject({ created: 0, updated: 0, unchanged: 0, diff: { fields: {}, priceChanges: [], priceAlerts: [], priceChangeCount: 0, priceAlertCount: 0 } });
    await s.untouched();
  });

  test.each(WRITERS)("importProducts com o código externo do segredo: %s", async (who) => {
    const s = await scenario();
    const result = await s.as(who).mutation(api.catalog.importProducts, { organizationId: s.organizationId, dryRun: false, products: [line({ code: "OUTRO-1", name: "Outro", externalCode: SECRET.externalCode })] });
    s.clean(result, [SECRET.externalCode]);
    await s.untouched();
  });

  test.each(WRITERS)("importProducts só com o nome do segredo: %s cria o próprio item, sem tocar nem citar o outro", async (who) => {
    const s = await scenario();
    const result = await s.as(who).mutation(api.catalog.importProducts, { organizationId: s.organizationId, dryRun: false, products: [{ name: SECRET.name, priceCents: 5 }] });
    expect(result).toMatchObject({ created: 1, updated: 0, errors: [] });
    s.clean(result, [SECRET.name]);
    await s.untouched();
  });

  async function biaRun(s: Scenario) {
    const me = s.as("bia");
    const runId = await me.mutation(api.catalogImportRuns.startRun, { organizationId: s.organizationId, fileName: "jardim-secreto.xlsx" });
    expect(await me.mutation(api.catalog.importProducts, { organizationId: s.organizationId, runId, dryRun: false, products: [line({ priceCents: 5 })] })).toMatchObject({ updated: 1, errors: [] });
    await me.mutation(api.catalogImportRuns.finishRun, { organizationId: s.organizationId, runId, created: 0, updated: 1, missingChanged: 0 });
    return runId;
  }
  test.each(OUTSIDERS)("listRuns: %s não vê a importação da Bia", async (who) => {
    const s = await scenario();
    await biaRun(s);
    const answer = await s.as(who).query(api.catalogImportRuns.listRuns, { organizationId: s.organizationId }).catch(told);
    s.clean(answer);
    if (Array.isArray(answer)) expect(answer).toEqual([]);
  });

  test.each(OUTSIDERS)("undoRun, finishRun e gravar na rodada da Bia: %s é recusado", async (who) => {
    const s = await scenario();
    const runId = await biaRun(s);
    const after = await s.t.run((ctx) => ctx.db.get(s.secretId));
    s.clean(await refusal(s.as(who).mutation(api.catalogImportRuns.undoRun, { organizationId: s.organizationId, runId })));
    s.clean(await refusal(s.as(who).mutation(api.catalogImportRuns.finishRun, { organizationId: s.organizationId, runId, created: 9, updated: 0, missingChanged: 0 })));
    s.clean(await refusal(s.as(who).mutation(api.catalog.importProducts, { organizationId: s.organizationId, runId, dryRun: false, products: [{ name: "Outro", priceCents: 1 }] })));
    expect(await s.t.run((ctx) => ctx.db.get(s.secretId))).toEqual(after);
  });
});

describe("item privado (Entrega 2): ninguém grava", () => {
  test.each(["ana", "gil", "bia", "caio", "paula"] as const)("criar, editar, em massa e importar: %s", async (who) => {
    const s = await scenario();
    const mine = await s.plant({ code: "MEU-1", name: "Meu Item", priceCents: 100 }, { ownerMemberId: s.people[who].memberId });
    const org = { organizationId: s.organizationId };
    const before = await s.t.run((ctx) => ctx.db.query("catalogItems").collect());
    expect(await refusal(s.as(who).mutation(api.catalog.createProduct, { ...org, product: productOf(), visibility: "private" }))).toBe(PRIVATE_NOT_AVAILABLE);
    expect(await refusal(s.as(who).mutation(api.catalog.updateProduct, { ...org, productId: mine, product: productOf({ code: "MEU-1" }), visibility: "private" }))).toBe(PRIVATE_NOT_AVAILABLE);
    expect(await refusal(s.as(who).mutation(api.catalog.bulkUpdateProducts, { ...org, productIds: [mine], change: { kind: "scope", visibility: "private" } }))).toBe(PRIVATE_NOT_AVAILABLE);
    await s.as(who).mutation(api.catalog.importProducts, { ...org, dryRun: false, products: [productOf()], visibility: "private" }).catch(told);
    await s.as(who).mutation(api.catalog.importProducts, { ...org, dryRun: false, products: [productOf({ visibility: "private" }) as never] }).catch(told);
    expect(await s.t.run((ctx) => ctx.db.query("catalogItems").collect())).toEqual(before);
  });
});

describe("arquivos do segredo pelo id", () => {
  const files = (s: Scenario) => [s.photo.fileId, s.attachment.fileId];

  test.each(OUTSIDERS)("files.getFile: %s", async (who) => {
    const s = await scenario();
    for (const fileId of files(s)) expect(await s.as(who).query(api.files.getFile, { fileId })).toBeNull();
  });

  test.each(OUTSIDERS)("files.getFileUrl: %s", async (who) => {
    const s = await scenario();
    for (const fileId of files(s)) expect(await s.as(who).query(api.files.getFileUrl, { fileId })).toBeNull();
  });

  test.each(OUTSIDERS)("files.deleteFile: %s", async (who) => {
    const s = await scenario();
    for (const fileId of files(s)) await s.as(who).mutation(api.files.deleteFile, { fileId }).catch(told);
    await s.untouched();
  });

  test("a organização B não abre nem apaga os arquivos", async () => {
    const s = await scenario();
    for (const fileId of files(s)) {
      expect(await s.as(s.olga).query(api.files.getFile, { fileId })).toBeNull();
      expect(await s.as(s.olga).query(api.files.getFileUrl, { fileId })).toBeNull();
      s.clean(await refusal(s.as(s.olga).mutation(api.files.deleteFile, { fileId })));
    }
    await s.untouched();
  });

  test("anexar o arquivo do segredo como documento de um lead", async () => {
    const s = await scenario();
    await s.as("caio").mutation(api.leads.addLeadDocument, { leadId: s.leadId, fileId: s.attachment.fileId }).catch(told);
    s.clean(await s.as("caio").query(api.files.getLeadDocuments, { leadId: s.leadId }));
  });

  test("anexar o arquivo do segredo numa mensagem ao cliente", async () => {
    const s = await scenario();
    await s.as("caio").mutation(api.conversations.sendMessage, { conversationId: s.conversationId, content: "segue", contentType: "file", attachments: [s.attachment.fileId] } as never).catch(told);
    const messages = await s.t.run((ctx) => ctx.db.query("messages").collect());
    expect(messages.flatMap((m) => m.attachments ?? [])).toEqual([]);
  });

  test.each(WRITERS)("usar o anexo e a foto do segredo no próprio item: %s não ganha o arquivo", async (who) => {
    const s = await scenario();
    const answer = await s.as(who)
      .mutation(api.catalog.createProduct, {
        organizationId: s.organizationId, product: productOf(), ...own(s, who), uploadedFileIds: [s.photo.fileId], attachments: [{ fileId: s.attachment.fileId, name: "x.pdf" }],
      } as never)
      .catch(told);
    s.clean(answer);
    s.clean(await s.t.run(async (ctx) => (await ctx.db.query("catalogItems").collect()).filter((i) => i.code === "NOVO-1")));
    await s.untouched();
  });

  test("só a foto do segredo em uploadedFileIds: nem anexa nem apaga", async () => {
    const s = await scenario();
    const id = await s.as("caio").mutation(api.catalog.createProduct, { organizationId: s.organizationId, product: productOf(), ...own(s, "caio"), uploadedFileIds: [s.photo.fileId] });
    expect((await s.t.run((ctx) => ctx.db.get(id)))!.imageFiles ?? []).toEqual([]);
    await s.untouched();
  });

  test("a foto recém-enviada pela Bia (ainda sem item) sobrevive ao salvamento de outra pessoa que cita o id dela", async () => {
    const s = await scenario();
    await s.as("caio").mutation(api.catalog.createProduct, { organizationId: s.organizationId, product: productOf(), ...own(s, "caio"), uploadedFileIds: [s.loosePhoto.fileId] });
    expect(await s.t.run((ctx) => ctx.db.get(s.loosePhoto.fileId))).not.toBeNull();
  });

  test.each(OUTSIDERS)("discardProductImages com os arquivos da Bia: %s não apaga", async (who) => {
    const s = await scenario();
    await s.as(who).mutation(api.catalog.discardProductImages, { organizationId: s.organizationId, fileIds: [...files(s), s.loosePhoto.fileId] }).catch(told);
    expect(await s.t.run((ctx) => ctx.db.get(s.loosePhoto.fileId))).not.toBeNull();
    await s.untouched();
  });
});

describe("combinações e perfil", () => {
  const suggestions = [{ kind: "product" as const, code: SECRET.code }, { kind: "search" as const, term: "Miragem" }];
  test.each(OUTSIDERS)("previewPairing oferecendo o segredo por código e por busca: %s", async (who) => {
    const s = await scenario();
    const result = await s.as(who).query(api.catalogPairings.previewPairing, { organizationId: s.organizationId, trigger: "Aurora", suggestions, now: NOW });
    s.clean(result, [SECRET.code, "Miragem"]);
    expect(result.groups.flatMap((g) => g.products)).toEqual([]);
  });

  test("previewPairing com o nome do segredo como gatilho não diz que existe um item", async () => {
    const s = await scenario();
    for (const trigger of [SECRET.name, SECRET.category, SECRET.tag, "Galpão"]) {
      expect(await s.as("paula").query(api.catalogPairings.previewPairing, { organizationId: s.organizationId, trigger, suggestions: [] })).toEqual({ matching: 0, examples: [], groups: [] });
    }
  });

  test.each(OUTSIDERS)("listPairings de regra da Ana que cita o código do segredo: %s", async (who) => {
    const s = await scenario();
    await s.as("ana").mutation(api.catalogPairings.savePairing, { organizationId: s.organizationId, trigger: "Aurora", suggestions });
    s.clean(await s.as(who).query(api.catalogPairings.listPairings, { organizationId: s.organizationId }), ["Miragem"]);
  });

  test("savePairing com o código do segredo por quem gerencia sem ser da gestão: a releitura é a de um código inexistente", async () => {
    const s = await scenario();
    await s.t.run((ctx) => ctx.db.get(s.people.paula.memberId).then((m) => ctx.db.patch(m!._id, { permissions: { ...m!.permissions!, catalog: "manage" } })));
    const save = async (code: string) => {
      const pairingId = await s.as("paula").mutation(api.catalogPairings.savePairing, { organizationId: s.organizationId, trigger: "Aurora", suggestions: [{ kind: "product", code }] });
      const row = (await s.as("paula").query(api.catalogPairings.listPairings, { organizationId: s.organizationId })).find((r) => r._id === pairingId)!;
      return { suggestions: row.suggestions, productNames: row.productNames, unavailable: row.unavailable };
    };
    expect(await save(SECRET.code)).toEqual(await save("NAO-EXISTE"));
  });

  test.each(OUTSIDERS)("perfil: cobertura e sugestão de características não contam o segredo (%s)", async (who) => {
    const s = await scenario();
    const coverage = await s.as(who).query(api.catalogProfile.profileCoverage, { organizationId: s.organizationId });
    expect(coverage).toEqual({ withProfile: 0, total: who === "nadia" ? 0 : 2, partial: false });
    expect((await s.as(who).query(api.catalogProfile.suggestTraitsFromCatalog, { organizationId: s.organizationId })).suggestions).toEqual([]);
  });

  test("suggestProfiles (IA) com o id do segredo: o modelo nunca recebe o item", async () => {
    const s = await scenario();
    await s.t.run((ctx) => ctx.db.get(s.people.paula.memberId).then((m) => ctx.db.patch(m!._id, { permissions: { ...m!.permissions!, catalog: "manage" } })));
    const bodies: string[] = [];
    vi.stubEnv("OPENCODE_GO_API", "sk-test-fake-key-000000");
    vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: { body: string }) => {
      bodies.push(init!.body);
      return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "{}" }, finish_reason: "stop" }], usage: {} }), { status: 200, headers: { "Content-Type": "application/json" } });
    }));
    const answer = await s.as("paula").action(api.catalogProfileAi.suggestProfiles, { organizationId: s.organizationId, productIds: [s.secretId, s.companySecretId] }).catch(told);
    s.clean([bodies, answer]);
  });
});

describe("pedidos", () => {
  /** Não há "criar pedido" público: o pedido nasce do atendente. Aqui ele já existe, com o item citado, como após um envio da Bia. */
  const plantOrder = (s: Scenario) =>
    s.t.run((ctx) =>
      ctx.db.insert("catalogOrders", {
        organizationId: s.organizationId, conversationId: s.conversationId, leadId: s.leadId, status: "sent", delivery: false,
        items: [{ code: SECRET.code, quantity: 1, name: SECRET.name, unitPriceCents: SECRET.priceCents }],
        summaryText: `1x ${SECRET.name}`, totalCents: SECRET.priceCents, createdAt: NOW, updatedAt: NOW,
      }));

  // DECISÃO PENDENTE: nome e preço guardados no pedido aparecem a quem vê a conversa, mesmo sem ver o item no catálogo.
  test.each(OUTSIDERS)("getOrderDetail: %s lê o nome e o preço do pedido, e nada além deles (comportamento atual)", async (who) => {
    const s = await scenario();
    const detail = await s.as(who).query(api.catalogOrders.getOrderDetail, { orderId: await plantOrder(s), now: NOW });
    expect(traces(detail).filter((sign) => !["jardim secreto", "98765400", "987.654", "cjs-777"].includes(sign))).toEqual([]);
    expect(traces(detail)).toContain("jardim secreto");
    // O cadastro vivo (foto, id, situação) não acompanha.
    expect(JSON.stringify(detail)).not.toContain(s.secretId);
    expect(JSON.stringify(detail)).not.toContain(s.photo.url);
  });

  // DECISÃO PENDENTE: o ranking de vendas mostra o nome guardado no pedido a quem não vê o item.
  test("getSalesSummary: o nome do pedido fechado aparece no ranking (comportamento atual)", async () => {
    const s = await scenario();
    const orderId = await plantOrder(s);
    await s.t.run((ctx) => ctx.db.patch(orderId, { status: "closed" }));
    const summary = await s.as("caio").query(api.catalogOrders.getSalesSummary, { organizationId: s.organizationId, from: NOW - 1000, to: NOW + 1000, now: NOW });
    expect(traces(summary)).toContain("jardim secreto");
    expect(traces(summary).filter((sign) => !["jardim secreto", "98765400", "987.654", "cjs-777"].includes(sign))).toEqual([]);
  });

  test("a organização B não lê nem encerra o pedido", async () => {
    const s = await scenario();
    const orderId = await plantOrder(s);
    const detail = await s.as(s.olga).query(api.catalogOrders.getOrderDetail, { orderId, now: NOW }).catch(told);
    s.clean(detail);
    s.clean(await refusal(s.as(s.olga).mutation(api.catalogOrders.finishOrder, { orderId, status: "discarded" })));
    expect((await s.t.run((ctx) => ctx.db.get(orderId)))!.status).toBe("sent");
  });
});

describe("gates", () => {
  test("módulo desligado: nenhuma leitura devolve dado, nem à gestão nem à dona", async () => {
    const s = await scenario({ catalog: false });
    const org = { organizationId: s.organizationId };
    for (const who of ["ana", "bia", "caio"] as const) {
      const me = s.as(who);
      const reads: Promise<unknown>[] = [
        me.query(api.catalog.getViewerAccess, org), me.query(api.catalog.listItems, { ...org, paginationOpts: page() }),
        me.query(api.catalog.listProducts, { ...org, paginationOpts: page() }), me.query(api.catalog.listProductRows, { ...org, paginationOpts: page() }),
        me.query(api.catalog.listFilterOptions, org), me.query(api.catalog.getProduct, { ...org, productId: s.secretId }),
        me.query(api.catalog.getItemDetail, { ...org, itemId: s.secretId, now: NOW }), me.query(api.catalog.searchProducts, { ...org, query: SECRET.name }),
        me.query(api.catalogSend.searchForSend, { ...org, query: SECRET.name }), me.query(api.catalogPrices.getItemPricing, { itemId: s.secretId, now: NOW }),
        me.query(api.catalogAvailability.listAvailabilityHistory, { itemId: s.secretId }), me.query(api.catalogFlags.listItemFlags, { itemId: s.secretId }),
        me.query(api.catalogFlags.listOpenFlags, { ...org, scope: "mine", paginationOpts: page() }), me.query(api.catalogFlags.countOpenFlags, org),
        me.query(api.catalogPairings.listPairings, org), me.query(api.catalogImportRuns.listRuns, org), me.query(api.catalogProfile.profileCoverage, org),
      ];
      for (const [index, read] of reads.entries()) {
        const answer = await read.catch(told);
        s.clean(answer);
        expect(JSON.stringify(answer), `${who} #${index}`).not.toContain("Aurora");
      }
    }
  });

  test("módulo desligado: nenhuma escrita passa, nem da dona", async () => {
    const s = await scenario({ catalog: false });
    const org = { organizationId: s.organizationId };
    const me = s.as("bia");
    await refusal(me.mutation(api.catalog.updateProduct, { ...org, productId: s.secretId, product: productOf() }));
    await refusal(me.mutation(api.catalog.removeProduct, { ...org, productId: s.secretId }));
    await refusal(me.mutation(api.catalog.bulkUpdateProducts, { ...org, productIds: [s.secretId], change: { kind: "delete" } }));
    await refusal(me.mutation(api.catalog.importProducts, { ...org, dryRun: false, products: [productOf()] }));
    await refusal(me.mutation(api.catalogAvailability.setItemAvailability, { itemId: s.secretId, availability: "unavailable" }));
    await refusal(me.mutation(api.catalogFlags.flagItem, { itemId: s.openId, reason: "price" }));
    await refusal(me.action(api.catalogSend.sendProducts, { conversationId: s.conversationId, items: [{ productId: s.secretId }] }));
    await s.untouched();
  });

  test("extensão Loja desligada: combinações, perfil e pedidos não respondem", async () => {
    const s = await scenario({ shop: false });
    const org = { organizationId: s.organizationId };
    const orderId = await s.t.run((ctx) =>
      ctx.db.insert("catalogOrders", { ...org, conversationId: s.conversationId, leadId: s.leadId, status: "sent", delivery: false, items: [{ code: OPEN.code, quantity: 1, name: OPEN.name }], summaryText: OPEN.name, totalCents: 1, createdAt: NOW, updatedAt: NOW }));
    const me = s.as("ana");
    expect(await me.query(api.catalogPairings.listPairings, org)).toEqual([]);
    expect(await me.query(api.catalogPairings.previewPairing, { ...org, trigger: "Aurora", suggestions: [] })).toEqual({ matching: 0, examples: [], groups: [] });
    expect((await me.query(api.catalogProfile.profileCoverage, org)).total).toBe(0);
    expect((await me.query(api.catalogOrders.listOrders, { ...org, filter: "all", from: 0, to: NOW * 2, now: NOW, paginationOpts: page() } as never)).page).toEqual([]);
    for (const read of [
      me.query(api.catalogOrders.getOrderDetail, { orderId, now: NOW }), me.query(api.catalogOrders.getForConversation, { conversationId: s.conversationId }),
      me.query(api.catalogOrders.listForLead, { leadId: s.leadId, now: NOW }), me.query(api.catalogOrders.getSalesSummary, { ...org, from: 0, to: NOW * 2, now: NOW }),
    ]) {
      expect(JSON.stringify(await read)).not.toContain("Aurora");
    }
    await refusal(me.mutation(api.catalogPairings.savePairing, { ...org, trigger: "x", suggestions: [{ kind: "search", term: "y" }] }));
    await refusal(me.mutation(api.catalog.applyProfiles, { ...org, mode: "add", items: [{ productId: s.openId, profile: [] }] }));
  });

  // Comportamento atual: `released` controla só o que a organização pode LIGAR; com o módulo já ligado, o acesso é o de sempre.
  test("organização não liberada, módulo ligado: o segredo segue escondido de quem não o vê", async () => {
    const s = await scenario({ released: false });
    for (const who of READERS) {
      s.clean(await s.as(who).query(api.catalog.listItems, { organizationId: s.organizationId, paginationOpts: page() }));
      expect(await s.as(who).query(api.catalog.getProduct, { organizationId: s.organizationId, productId: s.secretId })).toBeNull();
    }
  });
});
