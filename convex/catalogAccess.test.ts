// @vitest-environment node
/// <reference types="vite/client" />
/**
 * Matriz de acesso do catálogo: visibilidade × quem pergunta × operação, pelas funções de verdade (a regra pura está em
 * `lib/catalogAccess.test.ts`; a cobertura de todas as funções, em `catalogAccessPort.test.ts`).
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { searchCatalog } from "./catalog";
import { normalizeProduct, type CatalogProductInput } from "./lib/catalog";
import {
  aiCatalogViewer,
  assertCanEditItem,
  assertCanSetAvailability,
  AUTO_CODE_AMBIGUOUS,
  AUTO_CODE_UNKNOWN,
  canExportCatalog,
  getVisibleItem,
  ITEM_AVAILABILITY_DENIED,
  ITEM_CREATE_DENIED,
  ITEM_EDIT_DENIED,
  ITEM_NOT_FOUND,
  ITEM_OWNER_DENIED,
  listVisibleItems,
  PRIVATE_NOT_AVAILABLE,
  restCatalogViewer,
  takeVisibleItems,
  VISIBILITY_DENIED,
  type CatalogView,
  type CatalogViewer,
} from "./lib/catalogAccess";
import { openItemWrites } from "./lib/catalogItemStore";
import { scopeFields } from "./lib/catalogScope";
import type { CatalogVisibility } from "./lib/catalogTypes";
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

async function seed(rules: Rules = ALL_RULES, slug = "loja") {
  const s = await t.run(async (ctx) => {
    const at = { createdAt: 1, updatedAt: 1 };
    const organizationId = await ctx.db.insert("organizations", {
      name: slug, slug, settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { catalog: true }, catalog: { memberItems: rules } }, ...at,
    });
    const member = async (name: string, role: Role, catalog?: CatalogLevel): Promise<Who> => {
      const userId = await ctx.db.insert("users", { email: `${name}@${slug}.test` });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId, name, role, type: role === "ai" ? "ai" : "human", status: "active",
        ...(catalog ? { permissions: { ...DEFAULT_PERMISSIONS[role], catalog } } : {}), ...at,
      });
      return { userId, memberId };
    };
    const conversationId = await ctx.db.insert("conversations", { organizationId, channel: "email", status: "active", messageCount: 0, ...at });
    return {
      organizationId, conversationId,
      owner: await member("dona", "agent"), other: await member("colega", "agent"),
      manager: await member("gerente", "manager"), admin: await member("chefe", "admin"),
      none: await member("semcatalogo", "agent", "none"), ai: await member("robo", "ai"),
    };
  });
  return s;
}
type Seed = Awaited<ReturnType<typeof seed>>;

const as = (who: Who) => t.withIdentity({ subject: `${who.userId}|s1` });
const page = (numItems = 50, cursor: string | null = null) => ({ numItems, cursor });

/** Segue o cursor até o fim (a faixa de gestão vem depois da de equipe, então a primeira página pode vir vazia). */
async function drain<T>(read: (cursor: string | null) => Promise<{ page: T[]; isDone: boolean; continueCursor: string }>): Promise<T[]> {
  const out: T[] = [];
  for (let cursor: string | null = null, guard = 0; guard < 20; guard++) {
    const result = await read(cursor);
    out.push(...result.page);
    if (result.isDone) return out;
    cursor = result.continueCursor;
  }
  throw new Error("a paginação não termina");
}

async function addItem(
  s: { organizationId: Id<"organizations"> },
  name: string,
  scope: { visibility?: CatalogVisibility; ownerMemberId?: Id<"teamMembers"> } = {},
  over: Partial<CatalogProductInput> = {},
) {
  return await t.run(async (ctx) => {
    const items = openItemWrites(ctx, s.organizationId);
    const id = await items.insert({
      organizationId: s.organizationId, ...normalizeProduct({ code: name.toUpperCase(), name, priceCents: 1000, ...over }),
      ...(scope.ownerMemberId ? { ownerMemberId: scope.ownerMemberId } : {}), ...scopeFields(scope), createdAt: 1, updatedAt: 1,
    });
    await items.flush();
    // Item de gestão gravado antes de o código automático dele ganhar sufixo aleatório: fica com o código pedido.
    if (over.code) await ctx.db.patch(id, { code: over.code });
    return id;
  });
}
const item = (id: Id<"catalogItems">) => t.run((ctx) => ctx.db.get(id));
const auditNames = () => t.run(async (ctx) => (await ctx.db.query("auditLogs").collect()).map((a) => a.description));

// ── Matriz ────────────────────────────────────────────────────────────────

type Verdict = "ok" | "notFound" | "denied";
const PEOPLE = ["owner", "other", "manager", "admin"] as const;
/** [vê, edita, disponibilidade, exporta] com as regras da equipe todas ligadas; item da `owner`. */
const EXPECTED: Record<"team" | "admins", Record<(typeof PEOPLE)[number], [boolean, Verdict, Verdict, Verdict]>> = {
  team: {
    owner: [true, "ok", "ok", "denied"],
    other: [true, "denied", "ok", "denied"],
    manager: [true, "ok", "ok", "ok"],
    admin: [true, "ok", "ok", "ok"],
  },
  admins: {
    owner: [true, "ok", "ok", "denied"],
    other: [false, "notFound", "notFound", "denied"],
    manager: [true, "ok", "ok", "ok"],
    admin: [true, "ok", "ok", "ok"],
  },
};

describe.each(["team", "admins"] as const)("matriz: item %s da dona", (visibility) => {
  test.each(PEOPLE)("%s no app", async (who) => {
    const s = await seed();
    const id = await addItem(s, "sobrado", { visibility, ownerMemberId: s.owner.memberId });
    const [sees, edits, availability, exports] = EXPECTED[visibility][who];
    const me = as(s[who]);
    const org = { organizationId: s.organizationId };
    const shown = sees ? [id] : [];

    // Listar, buscar (nome, código e erro de digitação), ler por id, escolher para enviar.
    for (const list of [api.catalog.listProducts, api.catalog.listProductRows, api.catalog.listItems]) {
      const rows = await drain<{ _id: string }>((cursor) => me.query(list, { ...org, paginationOpts: page(50, cursor) }));
      expect(rows.map((p) => p._id)).toEqual(shown);
    }
    const search = async (query: string) =>
      (await me.query(api.catalog.searchProducts, { ...org, query, includeHidden: true })).map((r) => r.product._id);
    for (const query of ["sobrado", "SOBRADO"]) expect(await search(query), query).toEqual(shown);
    // Item de gestão não entra no vocabulário: nem quem o vê tem correção a partir dele.
    expect(await search("sobrdao")).toEqual(visibility === "team" ? [id] : []);
    for (const query of ["", "sobrado"]) {
      const picked = (await me.query(api.catalogSend.searchForSend, { ...org, query })).products;
      expect(picked.map((p) => p._id), `envio "${query}"`).toEqual(shown);
      // A linha de gestão sai marcada, para a tela avisar quem vai enviar; a da equipe não leva o campo.
      expect(picked.map((p) => p.visibility), `selo "${query}"`).toEqual(shown.map(() => (visibility === "admins" ? "admins" : undefined)));
    }
    expect((await me.query(api.catalog.getProduct, { ...org, productId: id }))?._id ?? null).toBe(sees ? id : null);

    // Enviar pela conversa.
    const send = me.action(api.catalogSend.sendProducts, { conversationId: s.conversationId, items: [{ productId: id }] });
    if (sees) expect(await send).toEqual({ messages: 1, products: 1 });
    else await expect(send).rejects.toThrow(ITEM_NOT_FOUND);

    // Exportar: quem pode recebe o item no arquivo.
    const exporting = me.mutation(api.catalogExport.createExport, { ...org, format: "csv" });
    if (exports === "ok") {
      const jobId = await exporting;
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      expect(await t.run((ctx) => ctx.db.get(jobId))).toMatchObject({ status: "completed", rowCount: 1 });
    } else await expect(exporting).rejects.toThrow(/não tem permissão para exportar/);

    // Disponibilidade (a edição rápida da linha): invisível é ignorado, como item de outra organização.
    const bulk = await me.mutation(api.catalog.bulkUpdateProducts, { ...org, productIds: [id], change: { kind: "availability", availability: "reserved" } });
    expect(bulk).toEqual({
      ok: { updated: 1, unchanged: 0, errors: [] },
      notFound: { updated: 0, unchanged: 0, errors: [] },
      denied: { updated: 0, unchanged: 0, errors: [{ itemId: id, name: "sobrado", message: ITEM_AVAILABILITY_DENIED }] },
    }[availability]);
    expect((await item(id))!.availability).toBe(availability === "ok" ? "reserved" : "available");

    // Editar e excluir, com o erro certo.
    const product = { name: "sobrado", priceCents: 2000 };
    const error = edits === "notFound" ? ITEM_NOT_FOUND : ITEM_EDIT_DENIED;
    const update = () => me.mutation(api.catalog.updateProduct, { ...org, productId: id, product });
    const remove = () => me.mutation(api.catalog.removeProduct, { ...org, productId: id });
    if (edits === "ok") {
      await update();
      expect(await item(id)).toMatchObject({ priceCents: 2000, visibility, scopeKey: visibility, ownerMemberId: s.owner.memberId });
      await remove();
      expect(await item(id)).toBeNull();
    } else {
      await expect(update()).rejects.toThrow(error);
      await expect(remove()).rejects.toThrow(error);
      const priced = await me.mutation(api.catalog.bulkUpdateProducts, { ...org, productIds: [id], change: { kind: "price", priceCents: 1 } });
      expect(priced).toEqual({ updated: 0, unchanged: 0, errors: edits === "denied" ? [{ itemId: id, name: "sobrado", message: ITEM_EDIT_DENIED }] : [] });
      expect((await item(id))!.priceCents).toBe(1000);
    }
  });

  test("chaves de API: a do membro comum age como ele; a do administrador com `catalog` rebaixado perde a escrita", async () => {
    const s = await seed();
    const id = await addItem(s, "sobrado", { visibility, ownerMemberId: s.owner.memberId });
    const verdict = (run: () => void): Verdict => {
      try {
        run();
        return "ok";
      } catch (e) {
        return String(e).includes(ITEM_NOT_FOUND) ? "notFound" : "denied";
      }
    };
    const probe = (who: Who, permissions: (typeof DEFAULT_PERMISSIONS)[Role]) =>
      t.run(async (ctx) => {
        const viewer = await restCatalogViewer(ctx, s.organizationId, who.memberId, permissions);
        const current = await ctx.db.get(id);
        return {
          list: (await drain((cursor) => listVisibleItems(ctx, viewer, { paginationOpts: page(50, cursor) }))).length,
          search: (await searchCatalog(ctx as unknown as QueryCtx, viewer, { query: "sobrado" })).length,
          get: (await getVisibleItem(ctx, viewer, id)) !== null,
          edit: verdict(() => assertCanEditItem(viewer, current)),
          availability: verdict(() => assertCanSetAvailability(viewer, current)),
          exports: canExportCatalog(viewer),
        };
      });
    const full = DEFAULT_PERMISSIONS.admin;
    const hidden = { list: 0, search: 0, get: false, edit: "notFound", availability: "notFound", exports: false };
    const seen = { list: 1, search: 1, get: true };
    const isTeam = visibility === "team";
    expect(await probe(s.owner, full)).toEqual({ ...seen, edit: "ok", availability: "ok", exports: false });
    expect(await probe(s.other, full)).toEqual(isTeam ? { ...seen, edit: "denied", availability: "denied", exports: false } : hidden);
    expect(await probe(s.admin, full)).toEqual({ ...seen, edit: "ok", availability: "ok", exports: true });
    expect(await probe(s.admin, { ...full, catalog: "view" })).toEqual({ ...seen, edit: "denied", availability: "denied", exports: false });
    expect(await probe(s.admin, { ...full, catalog: "none" })).toEqual(hidden);
  });

  test("IA: só o da equipe, em busca, recomendação, pedido, pedido salvo e combinação", async () => {
    const s = await seed();
    const org = { organizationId: s.organizationId };
    const id = await addItem(s, "sobrado", { visibility, ownerMemberId: s.owner.memberId }, { attributes: [{ name: "Vista", value: "mar" }] });
    await addItem(s, "terreno");
    await as(s.admin).mutation(api.catalogProfile.saveTrait, { ...org, name: "Vista", values: [{ value: "mar" }], multi: false });
    await as(s.admin).mutation(api.catalogPairings.savePairing, { ...org, trigger: "terreno", suggestions: [{ kind: "product", code: "SOBRADO" }] });
    const shown = visibility === "team" ? [id] : [];
    const ids = (rows: { _id: string }[]) => rows.map((r) => r._id);

    for (const query of ["sobrado", "SOBRADO", "sobrdao"]) {
      expect(ids((await t.query(internal.catalog.internalSearchForAttendant, { ...org, query })).products), query).toEqual(shown);
    }
    const paired = await t.query(internal.catalog.internalSearchForAttendant, { ...org, query: "terreno" });
    expect(paired.pairs.flatMap((p) => ids(p.products))).toEqual(shown);
    const recommended = await t.query(internal.catalog.internalRecommendForAttendant, { ...org, profile: [{ caracteristica: "Vista", valores: ["mar"] }] });
    expect(ids(recommended.products)).toEqual(shown);
    const resolved = await t.query(internal.catalog.internalResolveOrderItems, { ...org, names: ["sobrado", "SOBRADO"], savedCodes: ["SOBRADO"] });
    expect(resolved.items.map((i) => ids([...i.matches, ...i.suggestions]))).toEqual([shown, shown]);
    expect(ids(resolved.saved)).toEqual(shown);

    // A prévia de combinação mostra o que a IA ofereceria, a quem quer que pergunte.
    const preview = await as(s.admin).query(api.catalogPairings.previewPairing, { ...org, trigger: "terreno", suggestions: [{ kind: "product", code: "SOBRADO" }] });
    expect(preview.groups.flatMap((g) => g.products.map((p) => p.name))).toEqual(visibility === "team" ? ["sobrado"] : []);

    await t.run(async (ctx) => {
      const ai: CatalogViewer = aiCatalogViewer(s.organizationId);
      expect(ids((await listVisibleItems(ctx, ai, { paginationOpts: page() })).page).includes(id)).toBe(visibility === "team");
      const current = await ctx.db.get(id);
      expect(() => assertCanEditItem(ai, current)).toThrow(visibility === "team" ? ITEM_EDIT_DENIED : ITEM_NOT_FOUND);
      expect(() => assertCanSetAvailability(ai, current)).toThrow(visibility === "team" ? ITEM_AVAILABILITY_DENIED : ITEM_NOT_FOUND);
    });
  });
});

// ── Lista, contagem e paginação ───────────────────────────────────────────

describe("paginação e contagem não denunciam item de gestão", () => {
  async function mixed() {
    const s = await seed();
    for (const name of ["a1", "c1", "e1", "g1"]) await addItem(s, name);
    for (const name of ["b1", "d1", "f1"]) await addItem(s, name, { visibility: "admins", ownerMemberId: s.owner.memberId });
    return s;
  }
  async function pages(s: Seed, who: Who, numItems: number) {
    const out: { names: string[]; isDone: boolean }[] = [];
    let cursor: string | null = null;
    for (let guard = 0; guard < 20; guard++) {
      const r: { page: { name: string }[]; isDone: boolean; continueCursor: string } = await as(who).query(api.catalog.listProductRows, {
        organizationId: s.organizationId, paginationOpts: page(numItems, cursor),
      });
      out.push({ names: r.page.map((p) => p.name), isDone: r.isDone });
      if (r.isDone) return out;
      cursor = r.continueCursor;
    }
    throw new Error("a paginação não termina");
  }

  test("a página e o isDone do colega são os mesmos de uma organização sem os itens de gestão", async () => {
    const s = await mixed();
    const clean = await seed(ALL_RULES, "limpa");
    for (const name of ["a1", "c1", "e1", "g1"]) await addItem(clean, name);
    for (const size of [1, 2, 3, 4, 50]) {
      expect(await pages(s, s.other, size), `página de ${size}`).toEqual(await pages(clean, clean.other, size));
    }
    expect((await pages(s, s.other, 2))[0]).toEqual({ names: ["a1", "c1"], isDone: false });
  });

  test("a dona recebe todos, uma vez cada; a gestão, em ordem de nome", async () => {
    const s = await mixed();
    for (const size of [1, 2, 3, 4, 50]) {
      const own = (await pages(s, s.owner, size)).flatMap((p) => p.names);
      expect(own, `página de ${size}`).toEqual(["a1", "c1", "e1", "g1", "b1", "d1", "f1"]);
      for (const who of [s.manager, s.admin]) expect((await pages(s, who, size)).flatMap((p) => p.names)).toEqual(["a1", "b1", "c1", "d1", "e1", "f1", "g1"]);
    }
  });

  test("abas e varredura com teto: intercaladas por nome, sem o item alheio", async () => {
    const s = await mixed();
    await addItem(s, "h1", { ownerMemberId: s.owner.memberId });
    await addItem(s, "i1", { visibility: "admins" });
    const names = (who: Who, view: CatalogView) =>
      t.run(async (ctx) => {
        const viewer = await restCatalogViewer(ctx, s.organizationId, who.memberId, DEFAULT_PERMISSIONS.admin);
        const listed = (await drain((cursor) => listVisibleItems(ctx, viewer, { view, paginationOpts: page(50, cursor) }))).map((p) => p.name);
        const taken = (await takeVisibleItems(ctx, viewer, { view, limit: 3 })).map((p) => p.name);
        return { listed, taken };
      });
    expect((await names(s.owner, "all")).taken).toEqual(["a1", "b1", "c1"]);
    expect((await names(s.other, "all")).taken).toEqual(["a1", "c1", "e1"]);
    expect((await names(s.other, "mine")).listed).toEqual([]);
    expect((await names(s.other, "management")).listed).toEqual([]);
    expect((await names(s.other, "company")).listed).toEqual(["a1", "c1", "e1", "g1"]);
    expect((await names(s.owner, "management")).listed).toEqual(["b1", "d1", "f1"]);
    expect((await names(s.owner, "mine")).taken).toEqual(["b1", "d1", "f1"]);
    expect((await names(s.manager, "management")).listed).toEqual(["b1", "d1", "f1", "i1"]);
  });

  test("a primeira página da dona termina na equipe e a seguinte traz a gestão; cursor de página dividida é aceito", async () => {
    const s = await mixed();
    const org = { organizationId: s.organizationId };
    const first = await as(s.owner).query(api.catalog.listProductRows, { ...org, paginationOpts: page() });
    expect([first.page.length, first.isDone]).toEqual([4, false]);
    const again = await as(s.owner).query(api.catalog.listProductRows, { ...org, paginationOpts: { ...page(), endCursor: first.continueCursor } as never });
    expect(again.page).toEqual(first.page);
  });

  test("cobertura do perfil e sugestão de características contam só o que a pessoa vê", async () => {
    const s = await seed();
    await addItem(s, "a1", {}, { attributes: [{ name: "Vista", value: "mar" }] });
    await addItem(s, "b1", { visibility: "admins", ownerMemberId: s.owner.memberId }, { attributes: [{ name: "Segredo", value: "sim" }] });
    const read = async (who: Who) => {
      const org = { organizationId: s.organizationId };
      const suggested = await as(who).query(api.catalogProfile.suggestTraitsFromCatalog, org);
      return [(await as(who).query(api.catalogProfile.profileCoverage, org)).total, suggested.scanned, suggested.suggestions.map((x) => x.name).sort()];
    };
    expect(await read(s.other)).toEqual([1, 1, ["Vista"]]);
    expect(await read(s.owner)).toEqual([2, 2, ["Segredo", "Vista"]]);
    expect(await read(s.manager)).toEqual([2, 2, ["Segredo", "Vista"]]);
  });

  test("defesa: um item privado gravado à força não aparece nem para o administrador", async () => {
    const s = await seed();
    const id = await addItem(s, "sobrado", { visibility: "private", ownerMemberId: s.owner.memberId });
    const org = { organizationId: s.organizationId };
    for (const who of [s.admin, s.manager, s.other]) {
      expect((await as(who).query(api.catalog.listProductRows, { ...org, paginationOpts: page() })).page).toEqual([]);
      expect(await as(who).query(api.catalog.searchProducts, { ...org, query: "sobrado" })).toEqual([]);
      expect(await as(who).query(api.catalog.getProduct, { ...org, productId: id })).toBeNull();
      await expect(as(who).mutation(api.catalog.removeProduct, { ...org, productId: id })).rejects.toThrow(ITEM_NOT_FOUND);
    }
  });
});

describe("sem permissão de catálogo e outra organização", () => {
  test("catalog: none não vê nada, nem configuração", async () => {
    const s = await seed();
    const id = await addItem(s, "sobrado");
    const me = as(s.none);
    const org = { organizationId: s.organizationId };
    await as(s.admin).mutation(api.catalogProfile.saveTrait, { ...org, name: "Vista", values: [{ value: "mar" }], multi: false });
    await as(s.admin).mutation(api.catalogPairings.savePairing, { ...org, trigger: "sobrado", suggestions: [{ kind: "search", term: "sobrado" }] });
    expect(await me.query(api.catalog.listProducts, { ...org, paginationOpts: page() })).toEqual({ page: [], isDone: true, continueCursor: "" });
    expect((await me.query(api.catalog.listProductRows, { ...org, paginationOpts: page() })).page).toEqual([]);
    expect(await me.query(api.catalog.searchProducts, { ...org, query: "sobrado" })).toEqual([]);
    expect((await me.query(api.catalogSend.searchForSend, { ...org, query: "sobrado" })).products).toEqual([]);
    expect(await me.query(api.catalog.getProduct, { ...org, productId: id })).toBeNull();
    expect(await me.query(api.catalogPairings.listPairings, org)).toEqual([]);
    expect(await me.query(api.catalogPairings.previewPairing, { ...org, trigger: "sobrado", suggestions: [] })).toMatchObject({ matching: 0 });
    expect(await me.query(api.catalogProfile.listTraits, org)).toEqual([]);
    expect(await me.query(api.catalogProfile.profileCoverage, org)).toMatchObject({ total: 0 });
    expect(await me.query(api.catalogProfile.suggestTraitsFromCatalog, org)).toMatchObject({ scanned: 0 });
    await expect(me.mutation(api.catalog.removeProduct, { ...org, productId: id })).rejects.toThrow(ITEM_NOT_FOUND);
    await expect(me.mutation(api.catalog.createProduct, { ...org, product: { name: "x", priceCents: 1 } })).rejects.toThrow(ITEM_CREATE_DENIED);
    await expect(me.action(api.catalogSend.sendProducts, { conversationId: s.conversationId, items: [{ productId: id }] })).rejects.toThrow(ITEM_NOT_FOUND);
  });

  test("item de outra organização é sempre não encontrado", async () => {
    const s = await seed();
    const b = await seed(ALL_RULES, "outra");
    const foreign = await addItem(b, "alheio");
    const me = as(s.admin);
    const org = { organizationId: s.organizationId };
    expect(await me.query(api.catalog.getProduct, { ...org, productId: foreign })).toBeNull();
    for (const run of [
      me.mutation(api.catalog.updateProduct, { ...org, productId: foreign, product: { name: "x", priceCents: 1 } }),
      me.mutation(api.catalog.removeProduct, { ...org, productId: foreign }),
      me.action(api.catalogSend.sendProducts, { conversationId: s.conversationId, items: [{ productId: foreign }] }),
    ]) await expect(run).rejects.toThrow(ITEM_NOT_FOUND);
    for (const change of [{ kind: "delete" as const }, { kind: "scope" as const, visibility: "admins" as const }]) {
      expect(await me.mutation(api.catalog.bulkUpdateProducts, { ...org, productIds: [foreign], change })).toEqual({ updated: 0, unchanged: 0, errors: [] });
    }
    expect(await item(foreign)).toMatchObject({ name: "alheio", visibility: "team" });
    await expect(
      t.run((ctx) => restCatalogViewer(ctx, s.organizationId, b.admin.memberId, DEFAULT_PERMISSIONS.admin)),
    ).rejects.toThrow("Team member not found");
  });
});

// ── Cadastro, dono e visibilidade ─────────────────────────────────────────

describe("cadastrar", () => {
  const product = { name: "Sobrado", priceCents: 1000 };
  const create = (s: Seed, who: Who, scope: { ownerMemberId?: Id<"teamMembers"> | null; visibility?: CatalogVisibility } = {}, name = "Sobrado") =>
    as(who).mutation(api.catalog.createProduct, { organizationId: s.organizationId, product: { ...product, name }, ...scope });

  test("gestão: padrão é item da empresa para a equipe; pode ser de outra pessoa, nos dois níveis", async () => {
    const s = await seed({});
    const plain = await item(await create(s, s.manager));
    expect(plain).toMatchObject({ visibility: "team", scopeKey: "team" });
    expect(plain!.ownerMemberId).toBeUndefined();
    const forOther = await create(s, s.manager, { ownerMemberId: s.other.memberId, visibility: "admins" }, "Casa");
    expect(await item(forOther)).toMatchObject({ visibility: "admins", scopeKey: "admins", ownerMemberId: s.other.memberId });
    expect(await item(await create(s, s.admin, { visibility: "admins" }, "Loft"))).toMatchObject({ scopeKey: "admins" });
  });

  test("dono precisa ser pessoa ativa da organização", async () => {
    const s = await seed();
    const b = await seed(ALL_RULES, "outra");
    await t.run((ctx) => ctx.db.patch(s.other.memberId, { removedAt: 1 }));
    await expect(create(s, s.admin, { ownerMemberId: s.other.memberId })).rejects.toThrow(/removido/);
    await expect(create(s, s.admin, { ownerMemberId: b.other.memberId })).rejects.toThrow(/não encontrado nesta organização/);
    await expect(create(s, s.admin, { ownerMemberId: s.ai.memberId })).rejects.toThrow(/precisa ser uma pessoa/);
  });

  test("membro: em nome próprio, no nível padrão da organização; nunca da empresa nem de outro", async () => {
    const s = await seed({ ...ALL_RULES, defaultVisibility: "admins" });
    expect(await item(await create(s, s.owner))).toMatchObject({ ownerMemberId: s.owner.memberId, visibility: "admins", scopeKey: "admins" });
    expect(await item(await create(s, s.owner, { visibility: "team" }, "Casa"))).toMatchObject({ ownerMemberId: s.owner.memberId, scopeKey: "team" });
    await expect(create(s, s.owner, { ownerMemberId: null }, "Loft")).rejects.toThrow(ITEM_CREATE_DENIED);
    await expect(create(s, s.owner, { ownerMemberId: s.other.memberId }, "Loft")).rejects.toThrow(ITEM_CREATE_DENIED);
  });

  test("membro: sem memberItems.enabled, ou sem nenhum nível liberado, não cadastra", async () => {
    for (const [i, rules] of [{}, { allowTeam: true, allowAdmins: true }, { enabled: true }].entries()) {
      const s = await seed(rules, `org${i}`);
      await expect(create(s, s.owner)).rejects.toThrow(ITEM_CREATE_DENIED);
      const enabled = "enabled" in rules;
      const upload = as(s.owner).mutation(api.catalog.generateImageUploadUrl, { organizationId: s.organizationId });
      if (enabled) await upload;
      else await expect(upload).rejects.toThrow(/não tem permissão/);
    }
  });

  test("organização que só libera gestão: o membro só cadastra na gestão, mesmo com o padrão `team`", async () => {
    const s = await seed({ enabled: true, allowAdmins: true, defaultVisibility: "team" });
    expect(await item(await create(s, s.owner))).toMatchObject({ visibility: "admins" });
    await expect(create(s, s.owner, { visibility: "team" }, "Casa")).rejects.toThrow(VISIBILITY_DENIED);
  });

  test("código em uso por item invisível é recusado sem dizer o nome dele", async () => {
    const s = await seed();
    await addItem(s, "secreto", { visibility: "admins", ownerMemberId: s.owner.memberId }, { externalCode: "EXT1" });
    const add = (who: Who, over: Partial<CatalogProductInput>) =>
      as(who).mutation(api.catalog.createProduct, { organizationId: s.organizationId, product: { ...product, ...over } });
    await expect(add(s.other, { code: "SECRETO" })).rejects.toThrow("Este código já está em uso");
    const refusal = await add(s.other, { externalCode: "EXT1" }).catch((e) => String(e));
    expect(refusal).toContain("O código externo EXT1 já está em uso");
    expect(refusal).not.toMatch(/secreto/i);
    await expect(add(s.owner, { externalCode: "EXT1" })).rejects.toThrow(/já está no produto 'secreto'/);
  });
});

/** Código de item de gestão: o derivado com sufixo aleatório. */
const RANDOM = (base: string) => new RegExp(`^${base}~[a-z][a-z0-9]{5}$`);

describe("sem código digitado, item de gestão alheio de mesmo nome não é denunciado", () => {
  const codes = () => t.run(async (ctx) => (await ctx.db.query("catalogItems").collect()).map((p) => p.code).sort());
  const create = (s: Seed, who: Who, over: Partial<CatalogProductInput> = {}) =>
    as(who).mutation(api.catalog.createProduct, { organizationId: s.organizationId, product: { name: "Casa Ipê", priceCents: 1000, ...over }, visibility: "admins" });

  test("cadastro: cada pessoa tem o seu; quem já vê um igual continua recusado", async () => {
    const s = await seed();
    const first = await create(s, s.owner);
    const own = await create(s, s.other);
    const [firstCode, ownCode] = [(await item(first))!.code, (await item(own))!.code];
    for (const code of [firstCode, ownCode]) expect(code).toMatch(RANDOM("auto:casa-ipe"));
    expect(ownCode).not.toBe(firstCode);
    await expect(create(s, s.owner)).rejects.toThrow(`Já existe um produto com o código ${firstCode}`);
    await expect(create(s, s.other)).rejects.toThrow(`Já existe um produto com o código ${ownCode}`);
    await expect(create(s, s.manager)).rejects.toThrow(AUTO_CODE_AMBIGUOUS);
    // Código automático digitado: o mesmo que não digitar, e a resposta fala do item que a pessoa vê.
    await expect(create(s, s.other, { name: "Loft", code: "auto:casa-ipe" })).rejects.toThrow(`Já existe um produto com o código ${ownCode}`);
    // Editar mantém o código e o texto de busca não ganha o sufixo.
    await as(s.other).mutation(api.catalog.updateProduct, { organizationId: s.organizationId, productId: own, product: { name: "Casa Ipê", priceCents: 2000 } });
    expect(await item(own)).toMatchObject({ code: ownCode, priceCents: 2000, searchText: "casa ipe" });
  });

  test("editar: renomear para o nome de um item invisível não esbarra em nada", async () => {
    const s = await seed();
    await create(s, s.owner);
    const own = await create(s, s.other, { name: "Loft" });
    const { code } = (await item(own))!;
    await as(s.other).mutation(api.catalog.updateProduct, { organizationId: s.organizationId, productId: own, product: { name: "Casa Ipê", priceCents: 1000 } });
    expect(await item(own)).toMatchObject({ code, name: "Casa Ipê" });
  });

  test("nome no limite do código: o sufixo cabe e as gravações seguintes aceitam", async () => {
    const s = await seed();
    const name = "Casa ".repeat(30).trim();
    await create(s, s.owner, { name });
    const own = await create(s, s.other, { name });
    expect((await item(own))!.code).toMatch(/^auto:.{75}~[a-z][a-z0-9]{5}$/);
    const bulk = await as(s.other).mutation(api.catalog.bulkUpdateProducts, { organizationId: s.organizationId, productIds: [own], change: { kind: "price", priceCents: 5 } });
    expect(bulk).toMatchObject({ updated: 1, errors: [] });
  });

  test("importação: a prévia diz que cria, a gravação cria e reimportar atualiza o mesmo item", async () => {
    const s = await seed();
    await t.run((ctx) => ctx.db.patch(s.other.memberId, { permissions: { ...DEFAULT_PERMISSIONS.agent, catalog: "edit_all" } }));
    const hidden = await create(s, s.owner);
    const run = (priceCents: number, dryRun: boolean, extra: CatalogProductInput[] = []) =>
      as(s.other).mutation(api.catalog.importProducts, { organizationId: s.organizationId, dryRun, products: [{ name: "Casa Ipê", priceCents }, ...extra] });
    for (const dryRun of [true, false]) expect(await run(10, dryRun)).toMatchObject({ created: 1, updated: 0, errors: [] });
    expect(await run(10, true)).toMatchObject({ created: 0, unchanged: 1, errors: [] });
    expect(await run(20, false)).toMatchObject({ created: 0, updated: 1, errors: [] });
    // O item novo da equipe fica com o código sem sufixo: o de gestão não o ocupa. E segue o mesmo depois de ele sair.
    await as(s.owner).mutation(api.catalog.removeProduct, { organizationId: s.organizationId, productId: hidden });
    expect(await run(30, false)).toMatchObject({ created: 0, updated: 1 });
    expect(await codes()).toEqual(["auto:casa-ipe"]);
    // Com e sem o código completo no mesmo arquivo: é o mesmo item, repetido.
    const twice = await run(40, true, [{ code: "auto:casa-ipe", name: "Casa Ipê", priceCents: 50 }]);
    expect(twice.errors).toHaveLength(1);
  });
});

describe("código automático de item de gestão", () => {
  const edit = (s: Seed, id: Id<"catalogItems">, visibility: CatalogVisibility, code?: string) =>
    as(s.manager).mutation(api.catalog.updateProduct, { organizationId: s.organizationId, productId: id, product: { ...(code ? { code } : {}), name: "Casa Ipê", priceCents: 1000 }, visibility });
  const team = (s: Seed) => as(s.manager).mutation(api.catalog.createProduct, { organizationId: s.organizationId, product: { name: "Casa Ipê", priceCents: 1000 } });

  test("da equipe para a gestão: troca o código; de volta: mantém o que tem, e o derivado fica livre", async () => {
    const s = await seed();
    const id = await team(s);
    expect((await item(id))!.code).toBe("auto:casa-ipe");
    // A tela manda o código que o item tinha ao abrir.
    await edit(s, id, "admins", "auto:casa-ipe");
    const { code } = (await item(id))!;
    expect(code).toMatch(RANDOM("auto:casa-ipe"));
    await edit(s, id, "admins", "auto:casa-ipe");
    expect((await item(id))!.code).toBe(code);
    await edit(s, id, "team");
    expect(await item(id)).toMatchObject({ code, visibility: "team" });
  });

  test("em massa também troca; código digitado não muda", async () => {
    const s = await seed();
    const [auto, typed] = [await team(s), await addItem(s, "Loft", {}, { code: "SKU-1" })];
    await as(s.manager).mutation(api.catalog.bulkUpdateProducts, { organizationId: s.organizationId, productIds: [auto, typed], change: { kind: "scope", visibility: "admins" } });
    expect((await item(auto))!.code).toMatch(RANDOM("auto:casa-ipe"));
    expect((await item(typed))!.code).toBe("SKU-1");
  });

  test("a planilha de antes, com ou sem o código antigo, atualiza o item da gestão em vez de duplicar", async () => {
    const s = await seed();
    const id = await team(s);
    await edit(s, id, "admins");
    const run = (code?: string) => as(s.manager).mutation(api.catalog.importProducts, { organizationId: s.organizationId, dryRun: false, products: [{ ...(code ? { code } : {}), name: "Casa Ipê", priceCents: code ? 7 : 8 }] });
    expect(await run("auto:casa-ipe")).toMatchObject({ created: 0, updated: 1, errors: [] });
    expect(await run()).toMatchObject({ created: 0, updated: 1, errors: [] });
  });

  test("desfazer a importação que levou o item à gestão não toma o código que outro item já usa", async () => {
    const s = await seed();
    const id = await team(s);
    const runId = await as(s.manager).mutation(api.catalogImportRuns.startRun, { organizationId: s.organizationId, fileName: "a.xlsx" });
    await as(s.manager).mutation(api.catalog.importProducts, { organizationId: s.organizationId, runId, dryRun: false, products: [{ name: "Casa Ipê", priceCents: 1000, visibility: "admins" }] });
    await as(s.manager).mutation(api.catalogImportRuns.finishRun, { organizationId: s.organizationId, runId, created: 0, updated: 1, missingChanged: 0 });
    const twin = await addItem(s, "Casa Ipê", {}, { code: "auto:casa-ipe" });
    await as(s.manager).mutation(api.catalogImportRuns.undoRun, { organizationId: s.organizationId, runId });
    expect(await item(id)).toMatchObject({ visibility: "team" });
    expect((await item(id))!.code).not.toBe((await item(twin))!.code);
  });

  test("operação: prévia só conta; gravando, recodifica só a gestão, é idempotente e o derivado fica livre para a equipe", async () => {
    const s = await seed();
    const admins = { visibility: "admins" as const, ownerMemberId: s.owner.memberId };
    const [base, numbered] = [await addItem(s, "Casa Ipê", admins, { code: "auto:casa-ipe" }), await addItem(s, "Casa Ipê", admins, { code: "auto:casa-ipe~2" })];
    const kept = [await addItem(s, "Loft", {}, { code: "auto:loft" }), await addItem(s, "Vila", admins, { code: "SKU-9" })];
    const before = await Promise.all(kept.map(item));
    const run = (dryRun?: boolean) => t.mutation(internal.opsCatalog.internalRecodeManagementAutoCodes, { organizationId: s.organizationId, ...(dryRun === undefined ? {} : { dryRun }) });
    expect(await run()).toMatchObject({ dryRun: true, wouldWrite: 2, written: 0 });
    expect((await item(base))!.code).toBe("auto:casa-ipe");
    expect(await run(false)).toMatchObject({ dryRun: false, written: 2, isDone: true });
    for (const id of [base, numbered]) expect(await item(id)).toMatchObject({ code: expect.stringMatching(RANDOM("auto:casa-ipe")), updatedAt: 1 });
    expect(await Promise.all(kept.map(item))).toEqual(before);
    expect(await run(false)).toMatchObject({ wouldWrite: 0, written: 0 });
    const own = await as(s.other).mutation(api.catalog.createProduct, { organizationId: s.organizationId, product: { name: "Casa Ipê", priceCents: 1 }, visibility: "team" });
    expect((await item(own))!.code).toBe("auto:casa-ipe");
  });
});

describe("código automático digitado não testa nomes", () => {
  const secret = { visibility: "admins" as const };
  const editAll = (who: Who) => t.run((ctx) => ctx.db.patch(who.memberId, { permissions: { ...DEFAULT_PERMISSIONS.agent, catalog: "edit_all" } }));
  const send = (s: Seed, who: Who, products: CatalogProductInput[], dryRun = true) =>
    as(who).mutation(api.catalog.importProducts, { organizationId: s.organizationId, dryRun, products });

  test("prévia e gravação: a mesma resposta com e sem o item invisível, com ou sem sufixo e com linhas repetidas", async () => {
    const files: string[][] = [
      ["auto:casa-secreta"], ["auto:casa-secreta~2"], ["auto:casa-secreta~7"], ["", "auto:casa-secreta~2"],
      ["auto:casa-secreta", "auto:casa-secreta~2"], ["auto:casa-secreta~2", "auto:casa-secreta"], ["auto:casa-secreta~3", ""],
    ];
    const rows = (codes: string[]) => codes.map((code) => ({ ...(code ? { code } : {}), name: "Casa Secreta", priceCents: 1 }));
    let n = 0;
    for (const file of files) {
      for (const taken of [["auto:casa-secreta"], ["auto:casa-secreta", "auto:casa-secreta~2"]]) {
        const [s, clean] = [await seed(ALL_RULES, `a${n}`), await seed(ALL_RULES, `b${n++}`)];
        for (const code of taken) await addItem(s, "Casa Secreta", { ...secret, ownerMemberId: s.owner.memberId }, { code });
        for (const org of [s, clean]) await editAll(org.other);
        for (const dryRun of [true, false]) {
          expect(await send(s, s.other, rows(file), dryRun), `${file} × ${taken}`).toEqual(await send(clean, clean.other, rows(file), dryRun));
        }
      }
    }
    const s = await seed();
    await editAll(s.other);
    await addItem(s, "Casa Secreta", { ...secret, ownerMemberId: s.owner.memberId }, { code: "auto:casa-secreta" });
    expect(await send(s, s.other, rows(["auto:casa-secreta"]))).toMatchObject({ created: 1, errors: [] });
    // Código comum continua recusando.
    await addItem(s, "Outra", { ...secret, ownerMemberId: s.owner.memberId }, { code: "SKU-1" });
    expect((await send(s, s.other, [{ code: "SKU-1", name: "x", priceCents: 1 }])).errors).toHaveLength(1);
  });

  test("quem já vê um do mesmo nome: sufixo livre ou de item invisível dá a mesma recusa e não atualiza o que ele vê", async () => {
    const s = await seed();
    await editAll(s.other);
    const company = await addItem(s, "Casa", {}, { code: "auto:casa" });
    await addItem(s, "Casa", { ...secret, ownerMemberId: s.owner.memberId }, { code: "auto:casa~k3x9pa" });
    const result = await send(s, s.other, [{ code: "auto:casa~k3x9pa", name: "Casa", priceCents: 5 }, { code: "auto:casa~m4x9pa", name: "Casa", priceCents: 5 }], false);
    expect(result).toMatchObject({ created: 0, updated: 0 });
    expect(result.errors.map((e) => e.message)).toEqual([AUTO_CODE_UNKNOWN, AUTO_CODE_UNKNOWN]);
    expect((await item(company))!.priceCents).toBe(1000);
    // A gestão vê tudo: restaurar um item excluído pelo código dele continua criando.
    expect(await send(s, s.manager, [{ code: "auto:casa~m4x9pa", name: "Casa", priceCents: 5 }], false)).toMatchObject({ created: 1, errors: [] });
  });

  test("sufixo numérico de planilha antiga vale como linha sem código: atualiza o item recodificado, não cria outro", async () => {
    const s = await seed();
    const id = await addItem(s, "Casa", secret, { code: "auto:casa~k3x9pa" });
    const old = (code: string, priceCents: number) => send(s, s.manager, [{ code, name: "Casa", priceCents }], false);
    expect(await old("auto:casa~2", 5)).toMatchObject({ created: 0, updated: 1, errors: [] });
    expect(await item(id)).toMatchObject({ code: "auto:casa~k3x9pa", priceCents: 5 });
    // Com dois do mesmo nome não dá para saber qual: recusa, como na linha sem código.
    const second = await addItem(s, "Casa", {}, { code: "auto:casa~3" });
    expect((await old("auto:casa~2", 6)).errors.map((e) => e.message)).toEqual([AUTO_CODE_AMBIGUOUS]);
    // O sufixo numérico que ainda é de um item continua sendo dele.
    expect(await old("auto:casa~3", 7)).toMatchObject({ updated: 1, errors: [] });
    expect([(await item(id))!.priceCents, (await item(second))!.priceCents]).toEqual([5, 7]);
  });

  test("cadastro de quem só edita os próprios: ganha o seu, sem recusa", async () => {
    const s = await seed();
    await addItem(s, "Casa Secreta", { ...secret, ownerMemberId: s.owner.memberId }, { code: "auto:casa-secreta" });
    const id = await as(s.other).mutation(api.catalog.createProduct, { organizationId: s.organizationId, product: { code: "auto:casa-secreta", name: "x", priceCents: 1 } });
    expect((await item(id))!.code).toMatch(RANDOM("auto:casa-secreta"));
  });

  test("edição: só o próprio código automático; livre ou tomado, a mesma recusa", async () => {
    const s = await seed();
    await addItem(s, "Casa Secreta", { ...secret, ownerMemberId: s.owner.memberId }, { code: "auto:casa-secreta" });
    const own = await addItem(s, "Loft", { ownerMemberId: s.other.memberId }, { code: "auto:loft" });
    const save = (code: string) =>
      as(s.other).mutation(api.catalog.updateProduct, { organizationId: s.organizationId, productId: own, product: { code, name: "Loft", priceCents: 7 } });
    const refusals = await Promise.all(["auto:casa-secreta", "auto:nao-existe"].map((code) => save(code).then(() => "ok", (e) => String(e.data))));
    expect(refusals[0]).toMatch(/gerado pelo sistema/);
    expect(refusals[1]).toBe(refusals[0]);
    await save("auto:loft");
    expect(await item(own)).toMatchObject({ code: "auto:loft", priceCents: 7 });
  });
});

describe("planilha sem código e mais de um item visível com o mesmo nome", () => {
  test("recusa a linha na prévia e na gravação, sem tocar em nenhum; com o código, atualiza o certo", async () => {
    const s = await seed();
    await t.run((ctx) => ctx.db.patch(s.other.memberId, { permissions: { ...DEFAULT_PERMISSIONS.agent, catalog: "edit_all" } }));
    const broker = await addItem(s, "Apto 101", { visibility: "admins", ownerMemberId: s.owner.memberId }, { code: "auto:apto-101" });
    const send = (who: Who, dryRun: boolean, over: Partial<CatalogProductInput> = {}) =>
      as(who).mutation(api.catalog.importProducts, { organizationId: s.organizationId, dryRun, products: [{ name: "Apto 101", priceCents: 77, ...over }] });
    expect(await send(s.other, false)).toMatchObject({ created: 1 });
    // B só vê o da empresa: segue atualizando, sem saber do outro.
    expect(await send(s.other, true)).toMatchObject({ unchanged: 1, errors: [] });
    const refused = { created: 0, updated: 0, unchanged: 0, errors: [{ index: 0, message: AUTO_CODE_AMBIGUOUS }], diff: { priceChangeCount: 0 } };
    for (const dryRun of [true, false]) expect(await send(s.manager, dryRun, { priceCents: 5 })).toMatchObject(refused);
    await t.run((ctx) => ctx.db.patch(broker, scopeFields({ visibility: "team" })));
    for (const dryRun of [true, false]) expect(await send(s.other, dryRun, { priceCents: 5 })).toMatchObject(refused);
    expect((await item(broker))!.priceCents).toBe(1000);
    const company = (await t.run((ctx) => ctx.db.query("catalogItems").collect())).find((p) => p._id !== broker)!;
    expect(await send(s.other, false, { priceCents: 5, code: company.code })).toMatchObject({ updated: 1, errors: [] });
    expect((await item(broker))!.priceCents).toBe(1000);
  });
});

describe("mudar dono e visibilidade", () => {
  const update = (s: Seed, who: Who, productId: Id<"catalogItems">, scope: { ownerMemberId?: Id<"teamMembers"> | null; visibility?: CatalogVisibility }) =>
    as(who).mutation(api.catalog.updateProduct, { organizationId: s.organizationId, productId, product: { name: "sobrado", priceCents: 1000 }, ...scope });

  test("membro muda o nível do próprio item dentro do permitido, mas não o passa adiante nem tira o nome dele", async () => {
    const s = await seed();
    const id = await addItem(s, "sobrado", { ownerMemberId: s.owner.memberId });
    await update(s, s.owner, id, { visibility: "admins" });
    expect(await item(id)).toMatchObject({ visibility: "admins", scopeKey: "admins", ownerMemberId: s.owner.memberId });
    await expect(update(s, s.owner, id, { ownerMemberId: s.other.memberId })).rejects.toThrow(ITEM_OWNER_DENIED);
    await expect(update(s, s.owner, id, { ownerMemberId: null })).rejects.toThrow(ITEM_OWNER_DENIED);
    const strict = await seed({ enabled: true, allowAdmins: true }, "rigida");
    const own = await addItem(strict, "sobrado", { visibility: "admins", ownerMemberId: strict.owner.memberId });
    await expect(update(strict, strict.owner, own, { visibility: "team" })).rejects.toThrow(VISIBILITY_DENIED);
    // Nível que a organização deixou de liberar: o item segue editável como está.
    const old = await addItem(strict, "casa", { ownerMemberId: strict.owner.memberId });
    await update(strict, strict.owner, old, { visibility: "team", ownerMemberId: strict.owner.memberId });
  });

  test("gestão transfere e devolve à empresa; o histórico guarda antes e depois", async () => {
    const s = await seed({});
    const id = await addItem(s, "sobrado");
    await update(s, s.manager, id, { ownerMemberId: s.owner.memberId, visibility: "admins" });
    expect(await item(id)).toMatchObject({ ownerMemberId: s.owner.memberId, scopeKey: "admins" });
    await update(s, s.manager, id, { ownerMemberId: null });
    expect((await item(id))!.ownerMemberId).toBeUndefined();
    const [first] = await t.run((ctx) => ctx.db.query("auditLogs").collect());
    expect(first.changes).toMatchObject({
      before: { visibility: "team", ownerMemberId: null }, after: { visibility: "admins", ownerMemberId: s.owner.memberId },
    });
  });

  test("em massa: cada linha com a sua regra", async () => {
    const s = await seed();
    const own = await addItem(s, "a1", { ownerMemberId: s.owner.memberId });
    const company = await addItem(s, "b1");
    const hidden = await addItem(s, "c1", { visibility: "admins", ownerMemberId: s.other.memberId });
    const bulk = (who: Who, change: { ownerMemberId?: Id<"teamMembers"> | null; visibility?: CatalogVisibility }) =>
      as(who).mutation(api.catalog.bulkUpdateProducts, { organizationId: s.organizationId, productIds: [own, company, hidden], change: { kind: "scope", ...change } });
    expect(await bulk(s.owner, { visibility: "admins" })).toEqual({ updated: 1, unchanged: 0, errors: [{ itemId: company, name: "b1", message: ITEM_EDIT_DENIED }] });
    expect(await item(own)).toMatchObject({ scopeKey: "admins" });
    expect((await item(hidden))!.updatedAt).toBe(1);
    expect(await bulk(s.manager, { ownerMemberId: s.other.memberId })).toEqual({ updated: 2, unchanged: 1, errors: [] });
    expect(await bulk(s.manager, { ownerMemberId: s.ai.memberId })).toMatchObject({ updated: 0, errors: [{ name: "a1" }, { name: "b1" }, { name: "c1" }] });
    expect(await auditNames()).toContain("Catálogo: responsável e quem vê em 2 produtos");
  });

  test("private é recusado em cadastro, edição, massa e importação, até para o administrador", async () => {
    const s = await seed();
    const id = await addItem(s, "sobrado", { ownerMemberId: s.owner.memberId });
    const org = { organizationId: s.organizationId };
    for (const who of [s.owner, s.admin]) {
      const me = as(who);
      await expect(me.mutation(api.catalog.createProduct, { ...org, product: { name: "x", priceCents: 1 }, visibility: "private" })).rejects.toThrow(PRIVATE_NOT_AVAILABLE);
      await expect(update(s, who, id, { visibility: "private" })).rejects.toThrow(PRIVATE_NOT_AVAILABLE);
      await expect(
        me.mutation(api.catalog.bulkUpdateProducts, { ...org, productIds: [id], change: { kind: "scope", visibility: "private" } }),
      ).rejects.toThrow(PRIVATE_NOT_AVAILABLE);
    }
    await expect(
      as(s.admin).mutation(api.catalog.importProducts, { ...org, products: [{ name: "x", priceCents: 1 }], visibility: "private" }),
    ).rejects.toThrow(PRIVATE_NOT_AVAILABLE);
    expect(await item(id)).toMatchObject({ scopeKey: "team" });
  });
});

// ── Leituras derivadas ────────────────────────────────────────────────────

describe("quem edita tudo sem ser da gestão", () => {
  const promote = (who: Who, catalog: CatalogLevel) =>
    t.run((ctx) => ctx.db.patch(who.memberId, { permissions: { ...DEFAULT_PERMISSIONS.agent, catalog } }));

  test("exporta só o que vê e não baixa o arquivo do gerente", async () => {
    const s = await seed();
    await promote(s.other, "edit_all");
    await addItem(s, "a1");
    await addItem(s, "secreto", { visibility: "admins", ownerMemberId: s.owner.memberId });
    const org = { organizationId: s.organizationId };
    const exportAs = async (who: Who) => {
      const jobId = await as(who).mutation(api.catalogExport.createExport, { ...org, format: "csv" });
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      const text = await t.run(async (ctx) => await (await ctx.storage.get((await ctx.db.get(jobId))!.resultStorageId!))!.text());
      return { jobId, text };
    };
    const full = await exportAs(s.manager);
    expect(full.text).toContain("secreto");
    const partial = await exportAs(s.other);
    expect(partial.text).toContain("a1");
    expect(partial.text).not.toContain("secreto");
    const jobs = (who: Who) => as(who).query(api.catalogExport.listExports, org).then((rows) => rows.map((j: { _id: string }) => j._id));
    expect(await jobs(s.other)).toEqual([partial.jobId]);
    expect((await jobs(s.manager)).sort()).toEqual([full.jobId, partial.jobId].sort());
    expect(await as(s.other).query(api.catalogExport.downloadUrl, { ...org, jobId: full.jobId })).toBeNull();
    expect(await as(s.other).query(api.catalogExport.downloadUrl, { ...org, jobId: partial.jobId })).toEqual(expect.any(String));
  });

  test("não manda para a gestão o que deixaria de ver: só em nome próprio", async () => {
    const s = await seed({});
    await promote(s.other, "edit_all");
    const org = { organizationId: s.organizationId };
    const me = as(s.other);
    const company = await addItem(s, "a1");
    const product = { name: "a1", priceCents: 1000 };
    const update = (scope: { ownerMemberId?: Id<"teamMembers"> | null; visibility?: CatalogVisibility }) =>
      me.mutation(api.catalog.updateProduct, { ...org, productId: company, product, ...scope });
    await expect(update({ visibility: "admins" })).rejects.toThrow(VISIBILITY_DENIED);
    await expect(update({ visibility: "admins", ownerMemberId: s.owner.memberId })).rejects.toThrow(VISIBILITY_DENIED);
    expect(await me.mutation(api.catalog.bulkUpdateProducts, { ...org, productIds: [company], change: { kind: "scope", visibility: "admins" } })).toEqual({
      updated: 0, unchanged: 0, errors: [{ itemId: company, name: "a1", message: VISIBILITY_DENIED }],
    });
    const novo = { ...org, product: { name: "Loft", priceCents: 1 } };
    await expect(me.mutation(api.catalog.createProduct, { ...novo, visibility: "admins" })).rejects.toThrow(VISIBILITY_DENIED);
    await expect(me.mutation(api.catalog.importProducts, { ...org, products: [novo.product], visibility: "admins" })).rejects.toThrow(VISIBILITY_DENIED);
    await update({ visibility: "admins", ownerMemberId: s.other.memberId });
    expect(await item(company)).toMatchObject({ scopeKey: "admins", ownerMemberId: s.other.memberId });
    // Passar adiante um item de gestão próprio também o esconderia de quem passa.
    await expect(update({ ownerMemberId: s.owner.memberId })).rejects.toThrow(VISIBILITY_DENIED);
    await update({ ownerMemberId: s.owner.memberId, visibility: "team" });
  });

  test("permissão retirada depois do pedido: o arquivo não sai", async () => {
    const s = await seed();
    await promote(s.other, "edit_all");
    await addItem(s, "a1");
    const jobId = await as(s.other).mutation(api.catalogExport.createExport, { organizationId: s.organizationId, format: "csv" });
    await promote(s.other, "view");
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const job = await t.run((ctx) => ctx.db.get(jobId));
    expect(job).toMatchObject({ status: "failed" });
    expect(job!.resultStorageId).toBeUndefined();
  });

  test("importar não altera item de gestão alheio nem conta quem ele é; os novos saem da empresa, `team`", async () => {
    const s = await seed();
    await promote(s.other, "edit_all");
    const hidden = await addItem(s, "secreto", { visibility: "admins", ownerMemberId: s.owner.memberId }, { externalCode: "EXT1" });
    const result = await as(s.other).mutation(api.catalog.importProducts, {
      organizationId: s.organizationId, dryRun: false,
      products: [{ code: "SECRETO", name: "Tomado", priceCents: 1 }, { code: "N1", name: "Outro", externalCode: "EXT1", priceCents: 1 }, { code: "N2", name: "Novo", priceCents: 1 }],
    });
    expect(result).toMatchObject({ created: 1, updated: 0 });
    expect(result.errors.map((e) => e.name)).toEqual(["Tomado", "Outro"]);
    expect(JSON.stringify(result)).not.toMatch(/secreto/i);
    expect(await item(hidden)).toMatchObject({ name: "secreto", updatedAt: 1 });
    const created = await t.run(async (ctx) => (await ctx.db.query("catalogItems").collect()).find((p) => p.code === "N2"));
    expect(created).toMatchObject({ visibility: "team", scopeKey: "team" });
    expect(created!.ownerMemberId).toBeUndefined();
  });

  test("rodada de outra pessoa é como inexistente: não lista, não grava nela, não fecha nem desfaz", async () => {
    const s = await seed();
    await promote(s.other, "edit_all");
    const org = { organizationId: s.organizationId };
    const id = await addItem(s, "secreto", { visibility: "admins", ownerMemberId: s.owner.memberId });
    const company = await addItem(s, "a1");
    const runs = (who: Who) => as(who).query(api.catalogImportRuns.listRuns, org).then((rows) => rows.map((r) => r._id));
    const mine = await as(s.other).mutation(api.catalogImportRuns.startRun, org);
    const runId = await as(s.manager).mutation(api.catalogImportRuns.startRun, org);
    await as(s.manager).mutation(api.catalog.importProducts, { ...org, runId, dryRun: false, products: [{ code: "SECRETO", name: "secreto", priceCents: 5 }] });
    expect(await runs(s.other)).toEqual([mine]);
    expect((await runs(s.admin)).sort()).toEqual([mine, runId].sort());

    const me = as(s.other);
    const missing = /Importação não encontrada/;
    await expect(me.mutation(api.catalogImportRuns.undoRun, { ...org, runId })).rejects.toThrow(missing);
    await expect(me.mutation(api.catalogImportRuns.finishRun, { ...org, runId, created: 0, updated: 0, missingChanged: 0 })).rejects.toThrow(missing);
    await expect(me.mutation(api.catalog.importProducts, { ...org, runId, dryRun: false, products: [{ name: "Novo", priceCents: 1 }] })).rejects.toThrow(missing);
    await expect(
      me.mutation(api.catalog.bulkUpdateProducts, { ...org, runId, productIds: [company], change: { kind: "visible", visible: false } }),
    ).rejects.toThrow(missing);
    expect(await t.run((ctx) => ctx.db.get(runId))).toMatchObject({ status: "running" });
    expect(await item(id)).toMatchObject({ priceCents: 5 });
    // A gestão alcança a rodada de quem quer que seja.
    expect(await as(s.admin).mutation(api.catalogImportRuns.undoRun, { ...org, runId })).toMatchObject({ done: true, reverted: 1, skipped: 0, partial: false, status: "undone" });
    expect(await item(id)).toMatchObject({ priceCents: 1000 });
  });

  test("desfazer pula o item que passou a ser invisível sem dá-lo por desfeito nem contá-lo; a gestão termina", async () => {
    const s = await seed();
    await promote(s.other, "edit_all");
    const org = { organizationId: s.organizationId };
    const moved = await addItem(s, "a1");
    const gone = await addItem(s, "b1");
    const kept = await addItem(s, "c1");
    const runId = await as(s.other).mutation(api.catalogImportRuns.startRun, org);
    const products = ["A1", "B1", "C1"].map((code) => ({ code, name: code.toLowerCase(), priceCents: 5 }));
    await as(s.other).mutation(api.catalog.importProducts, { ...org, runId, dryRun: false, products });
    await as(s.other).mutation(api.catalogImportRuns.finishRun, { ...org, runId, created: 0, updated: 3, missingChanged: 0 });
    await t.run(async (ctx) => {
      await ctx.db.patch(moved, { ...scopeFields({ visibility: "admins" }), ownerMemberId: s.owner.memberId });
      await ctx.db.delete(gone);
    });
    const undo = (who: Who) => as(who).mutation(api.catalogImportRuns.undoRun, { ...org, runId });
    const list = async (who: Who) => (await as(who).query(api.catalogImportRuns.listRuns, org))[0];
    // Apagado e invisível não aparecem na conta de quem não é da gestão, então um não se distingue do outro.
    expect(await undo(s.other)).toMatchObject({ done: true, reverted: 1, skipped: 0, partial: true, status: "completed", totalReverted: 1, totalSkipped: 0 });
    expect(await list(s.other)).toMatchObject({ status: "completed", undoPartial: true, undoReverted: 1, undoSkipped: 0 });
    expect([(await item(moved))!.priceCents, (await item(kept))!.priceCents]).toEqual([5, 1000]);
    // Tentar de novo não termina nem trava.
    expect(await undo(s.other)).toMatchObject({ done: true, reverted: 0, skipped: 0, partial: true, totalReverted: 1 });

    // Para a gestão, o apagado conta como o que ficou.
    expect(await undo(s.manager)).toMatchObject({ done: true, reverted: 1, skipped: 1, partial: false, status: "undone", totalReverted: 2, totalSkipped: 1 });
    const run = await list(s.manager);
    expect(run).toMatchObject({ status: "undone", undoReverted: 2 });
    expect(run.undoPartial).toBeUndefined();
    expect((await item(moved))!.priceCents).toBe(1000);
  });

  test("desfazer a própria rodada: apagado e escondido terminam no mesmo estado para quem não é da gestão", async () => {
    const outcome = async (slug: string, change: (id: Id<"catalogItems">, s: Seed) => Promise<void>) => {
      const s = await seed(ALL_RULES, slug);
      await promote(s.other, "edit_all");
      const org = { organizationId: s.organizationId };
      const id = await addItem(s, "a1");
      const runId = await as(s.other).mutation(api.catalogImportRuns.startRun, org);
      await as(s.other).mutation(api.catalog.importProducts, { ...org, runId, dryRun: false, products: [{ code: "A1", name: "a1", priceCents: 5 }] });
      await change(id, s);
      const steps = [];
      for (let i = 0; i < 2; i++) steps.push(await as(s.other).mutation(api.catalogImportRuns.undoRun, { ...org, runId }));
      const [{ _id, createdAt, ...run }] = await as(s.other).query(api.catalogImportRuns.listRuns, org);
      const end = await as(s.manager).mutation(api.catalogImportRuns.undoRun, { ...org, runId });
      return { seen: { steps, run }, end, final: (await t.run((ctx) => ctx.db.get(runId)))!.status };
    };
    const gone = await outcome("apagado", (id) => t.run((ctx) => ctx.db.delete(id)));
    const hidden = await outcome("escondido", (id, s) => t.run((ctx) => ctx.db.patch(id, { ...scopeFields({ visibility: "admins" }), ownerMemberId: s.owner.memberId })));
    expect(gone.seen).toEqual(hidden.seen);
    // A gestão distingue os dois, e termina a rodada.
    expect([gone.end, hidden.end]).toMatchObject([{ done: true, reverted: 0, skipped: 1 }, { done: true, reverted: 1, skipped: 0 }]);
    expect([gone.final, hidden.final]).toEqual(["undone", "undone"]);
  });

  test("mais itens invisíveis que um lote: o desfazer passa por eles e chega aos seguintes", async () => {
    const s = await seed();
    await promote(s.other, "edit_all");
    const org = { organizationId: s.organizationId };
    const runId = await as(s.other).mutation(api.catalogImportRuns.startRun, org);
    const send = (prefix: string, n: number) =>
      as(s.other).mutation(api.catalog.importProducts, {
        ...org, runId, dryRun: false, products: Array.from({ length: n }, (_, i) => ({ code: `${prefix}${i}`, name: `${prefix} ${i}`, priceCents: 1 })),
      });
    await send("X", 100);
    await send("Y", 5);
    await t.run(async (ctx) => {
      for (const p of await ctx.db.query("catalogItems").collect()) if (p.code.startsWith("X")) await ctx.db.patch(p._id, scopeFields({ visibility: "admins" }));
    });
    const undo = () => as(s.other).mutation(api.catalogImportRuns.undoRun, { ...org, runId });
    expect(await undo()).toMatchObject({ done: false, reverted: 0, skipped: 0, partial: false, status: "undoing" });
    expect(await undo()).toMatchObject({ done: true, reverted: 5, skipped: 0, partial: true, status: "completed" });
    expect(await t.run((ctx) => ctx.db.get(runId))).toMatchObject({ status: "completed", undoPartial: true });
  });
});

describe("configurar o módulo", () => {
  test("só catalog: manage grava características e combinações", async () => {
    const s = await seed();
    const org = { organizationId: s.organizationId };
    for (const who of [s.owner, s.manager]) {
      await expect(as(who).mutation(api.catalogProfile.saveTrait, { ...org, name: "Vista", values: [{ value: "mar" }], multi: false })).rejects.toThrow(/configurar o catálogo/);
      await expect(as(who).mutation(api.catalogPairings.savePairing, { ...org, trigger: "x", suggestions: [{ kind: "search", term: "y" }] })).rejects.toThrow(/configurar o catálogo/);
    }
    await as(s.admin).mutation(api.catalogProfile.saveTrait, { ...org, name: "Vista", values: [{ value: "mar" }], multi: false });
  });

  test("lista de combinações: a oferta de um item invisível não chega a quem não o vê", async () => {
    const s = await seed();
    const org = { organizationId: s.organizationId };
    await addItem(s, "secreto", { visibility: "admins", ownerMemberId: s.owner.memberId });
    await as(s.admin).mutation(api.catalogPairings.savePairing, {
      ...org, trigger: "sobrado", suggestions: [{ kind: "product", code: "SECRETO" }, { kind: "search", term: "tapete" }],
    });
    const list = (who: Who) => as(who).query(api.catalogPairings.listPairings, org);
    expect((await list(s.other))[0]).toMatchObject({ suggestions: [{ kind: "search", term: "tapete" }], productNames: [] });
    expect(JSON.stringify(await list(s.other))).not.toMatch(/secreto/i);
    for (const who of [s.owner, s.admin]) expect((await list(who))[0].productNames).toEqual([{ code: "SECRETO", name: "secreto" }]);
  });

  test("combinações, quem configura fora da gestão: a oferta invisível sai sem código nem nome e sobrevive à gravação", async () => {
    const s = await seed();
    const org = { organizationId: s.organizationId };
    await t.run((ctx) => ctx.db.patch(s.other.memberId, { permissions: { ...DEFAULT_PERMISSIONS.agent, catalog: "manage" } }));
    await addItem(s, "secreto", { visibility: "admins", ownerMemberId: s.owner.memberId });
    const hidden = { kind: "product" as const, code: "SECRETO" };
    const pairingId = await as(s.admin).mutation(api.catalogPairings.savePairing, { ...org, trigger: "sobrado", suggestions: [hidden, { kind: "product", code: "APAGADO" }] });
    const list = async (who: Who) => (await as(who).query(api.catalogPairings.listPairings, org))[0];
    // Item escondido e item que não existe mais são a mesma coisa.
    expect(await list(s.other)).toMatchObject({ suggestions: [], productNames: [], unavailable: 2 });
    expect(JSON.stringify(await list(s.other))).not.toMatch(/secreto|apagado/i);
    expect((await list(s.admin)).unavailable).toBeUndefined();
    // Ligar/desligar pela tela regrava só o que ela recebeu.
    await as(s.other).mutation(api.catalogPairings.savePairing, { ...org, pairingId, trigger: "sobrado", suggestions: [{ kind: "search", term: "tapete" }], active: false });
    expect((await list(s.admin)).suggestions).toEqual([{ kind: "search", term: "tapete" }, hidden, { kind: "product", code: "APAGADO" }]);
    // A gestão regrava a lista inteira.
    await as(s.admin).mutation(api.catalogPairings.savePairing, { ...org, pairingId, trigger: "sobrado", suggestions: [hidden] });
    expect((await list(s.admin)).suggestions).toEqual([hidden]);
  });

  test("perfil em massa: o membro grava só nos próprios", async () => {
    const s = await seed();
    const org = { organizationId: s.organizationId };
    await as(s.admin).mutation(api.catalogProfile.saveTrait, { ...org, name: "Vista", values: [{ value: "mar" }], multi: false });
    const own = await addItem(s, "a1", { ownerMemberId: s.owner.memberId });
    const company = await addItem(s, "b1");
    const hidden = await addItem(s, "c1", { visibility: "admins", ownerMemberId: s.other.memberId });
    const profile = [{ key: "vista", values: ["mar"] }];
    const result = await as(s.owner).mutation(api.catalog.applyProfiles, { ...org, mode: "add", items: [own, company, hidden].map((productId) => ({ productId, profile })) });
    expect(result).toEqual({ updated: 1, unchanged: 0, errors: [{ name: "b1", message: ITEM_EDIT_DENIED }] });
  });
});

describe("pedido da conversa", () => {
  test("mostra a foto do nome e do preço gravados, mas nada do cadastro que a pessoa não vê", async () => {
    const s = await seed();
    await addItem(s, "secreto", { visibility: "admins", ownerMemberId: s.owner.memberId }, { imageUrls: ["https://img.test/s.jpg"] });
    const orderId = await t.run((ctx) =>
      ctx.db.insert("catalogOrders", {
        organizationId: s.organizationId, conversationId: s.conversationId,
        items: [{ code: "SECRETO", quantity: 1, name: "Combinado", unitPriceCents: 900 }, { code: "SECRETO", variant: "antigo", quantity: 1 }],
        delivery: false, summaryText: "Pedido", totalCents: 900, status: "sent", createdAt: 1, updatedAt: 1,
      }),
    );
    const items = async (who: Who) => (await as(who).query(api.catalogOrders.getOrderDetail, { orderId, now: 1 }))!.items.map((i) => [i.name, i.imageUrl]);
    expect(await items(s.other)).toEqual([["Combinado", undefined], ["Produto que saiu do catálogo", undefined]]);
    expect(await items(s.owner)).toEqual([["Combinado", "https://img.test/s.jpg"], ["secreto", "https://img.test/s.jpg"]]);
    const current = await t.query(internal.catalogOrders.internalCurrentForAttendant, { conversationId: s.conversationId, now: 1 });
    expect(current?.names).toEqual(["Combinado", "produto que saiu do catálogo"]);
  });
});
