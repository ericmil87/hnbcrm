// @vitest-environment node
/// <reference types="vite/client" />
/**
 * `/api/v1/catalog/*` de ponta a ponta: chave de verdade (`t.fetch`), caminho feliz e recusas de cada rota, idempotência,
 * fotos por endereço, assinatura da auditoria e webhooks `catalog.item.*` (nunca de item de gestão).
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internalMutationGeneric } from "convex/server";
import { convexTest, type TestConvex } from "convex-test";
import sharp from "sharp";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import * as R from "./catalogRest";
import { normalizeProduct, type CatalogProductInput } from "./lib/catalog";
import { WRITE_CONFLICT_MESSAGE } from "./lib/catalogRestHttp";
import { ITEM_AVAILABILITY_DENIED, ITEM_EDIT_DENIED, ITEM_NOT_FOUND, PRIVATE_NOT_AVAILABLE } from "./lib/catalogAccess";
import { openItemWrites } from "./lib/catalogItemStore";
import { scopeFields } from "./lib/catalogScope";
import { assertMatchesReturns } from "./lib/assertMatchesValidator.test-helper";
import { DEFAULT_PERMISSIONS, type Role } from "./lib/permissions";
import { setSafeFetchDepsForTests } from "./lib/safeFetchNode";
import { useFetchBackedSafeFetchForTests } from "./lib/safeFetchNode.test-helper";
import schema from "./schema";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const KEY = (name: string) => `hnb_test_catalogo_${name}_0001`;

let t: TestConvex<typeof schema>;
let s: Awaited<ReturnType<typeof seed>>;

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Chaves: `admin`, `own` (membro comum, edit_own), `other` (idem), `view` (sem escrita no catálogo), `readonly`, `none`, `ai`, `agent` (admin, chave de agente). */
async function seed() {
  const hashes: Record<string, string> = {};
  for (const name of ["admin", "own", "other", "view", "readonly", "none", "ai", "agent"]) hashes[name] = await sha256Hex(KEY(name));
  return await t.run(async (ctx) => {
    const at = { createdAt: 1, updatedAt: 1 };
    const organizationId = await ctx.db.insert("organizations", {
      name: "Loja", slug: "loja",
      settings: {
        timezone: "America/Sao_Paulo", currency: "BRL", modules: { catalog: true },
        catalog: { memberItems: { enabled: true, allowAdmins: true, allowTeam: true, teamUpdatesAvailability: true } },
      },
      ...at,
    });
    const member = async (name: string, role: Role, permissions?: Record<string, string>) => {
      const userId = await ctx.db.insert("users", { email: `${name}@loja.test` });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId, name, role, type: role === "ai" ? "ai" : "human", status: "active",
        ...(permissions ? { permissions: { ...DEFAULT_PERMISSIONS[role], ...permissions } as never } : {}), ...at,
      });
      return { userId, memberId };
    };
    const key = (name: string, memberId: Id<"teamMembers">, extra: Record<string, unknown> = {}) =>
      ctx.db.insert("apiKeys", { organizationId, teamMemberId: memberId, name, keyHash: hashes[name], isActive: true, createdAt: 1, ...extra } as never);
    const admin = await member("Chefe", "admin");
    const own = await member("Dona", "agent", { catalog: "edit_own" });
    const other = await member("Colega", "agent", { catalog: "edit_own" });
    const view = await member("Leitora", "agent", { catalog: "view" });
    const none = await member("Sem", "agent", { catalog: "none" });
    const ai = await member("Robo", "ai", { catalog: "manage" });
    await key("admin", admin.memberId, { actsAs: "person" });
    await key("agent", admin.memberId, { actsAs: "agent" });
    await key("own", own.memberId);
    await key("other", other.memberId);
    await key("view", view.memberId);
    await key("none", none.memberId);
    await key("ai", ai.memberId);
    const zero = Object.fromEntries(Object.keys(DEFAULT_PERMISSIONS.admin).map((category) => [category, "none"]));
    await key("readonly", admin.memberId, { permissions: { ...zero, catalog: "view" } });
    await ctx.db.insert("eventFeedSettings", { organizationId, enabled: true, updatedAt: 1 });
    const def = (field: Record<string, unknown>, order: number) =>
      ctx.db.insert("catalogFieldDefs", { organizationId, order, createdAt: 1, updatedAt: 1, ...field } as never);
    await def({ key: "quartos", label: "Quartos", type: "number", filterable: true }, 0);
    await def({ key: "antigo", label: "Antigo", type: "text", archivedAt: 1 }, 1);
    return { organizationId, admin, own, other, view, none, ai };
  });
}

beforeEach(async () => {
  vi.useFakeTimers();
  t = convexTest(schema, modules);
  s = await seed();
});
afterEach(async () => {
  try {
    await t.finishAllScheduledFunctions(vi.runAllTimers);
  } finally {
    setSafeFetchDepsForTests(null);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

type Json = Record<string, any>;
async function call(key: string, method: "GET" | "POST", path: string, body?: unknown, headers: Record<string, string> = {}) {
  const resp = await t.fetch(`/api/v1/catalog${path}`, {
    method,
    headers: { "X-API-Key": KEY(key), ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: resp.status, json: (await resp.json()) as Json };
}
const get = (key: string, path: string) => call(key, "GET", path);
const post = (key: string, path: string, body: unknown, headers?: Record<string, string>) => call(key, "POST", path, body, headers);

async function addItem(name: string, scope: { visibility?: "team" | "admins"; ownerMemberId?: Id<"teamMembers"> } = {}, over: Partial<CatalogProductInput> = {}, more: Json = {}) {
  return await t.run(async (ctx) => {
    const items = openItemWrites(ctx, s.organizationId);
    const id = await items.insert({
      organizationId: s.organizationId, ...normalizeProduct({ code: name.toUpperCase(), name, priceCents: 1000, ...over }),
      ...(scope.ownerMemberId ? { ownerMemberId: scope.ownerMemberId } : {}), ...scopeFields(scope), createdAt: 1, updatedAt: 1, ...more,
    });
    await items.flush();
    for (const row of await ctx.db.query("eventFeed").collect()) await ctx.db.delete(row._id);
    return id;
  });
}
const item = (id: string) => t.run((ctx) => ctx.db.get(id as Id<"catalogItems">));
const allItems = () => t.run((ctx) => ctx.db.query("catalogItems").collect());
const events = () => t.run(async (ctx) => (await ctx.db.query("eventFeed").collect()).map((row) => ({ event: row.event, payload: row.payload as Json })));
const audits = () => t.run(async (ctx) => (await ctx.db.query("auditLogs").collect()).filter((log) => log.entityType === "catalogItem"));
const names = (json: Json) => json.items.map((row: Json) => row.name).sort();

const ROUTES: [method: "GET" | "POST", path: string, body?: Json][] = [
  ["GET", "/items"],
  ["GET", "/items/get?code=SALA"],
  ["GET", "/fields"],
  ["POST", "/items/create", { name: "Novo", priceCents: 100 }],
  ["POST", "/items/update", { code: "SALA", name: "Outro" }],
  ["POST", "/items/availability", { code: "SALA", availability: "reserved" }],
  ["POST", "/items/upsert", { items: [{ code: "SALA", name: "Outro" }] }],
  ["POST", "/items/archive", { code: "SALA" }],
  ["POST", "/items/flag", { code: "SALA", reason: "info" }],
];

describe("recusas comuns a todas as rotas", () => {
  test.each(ROUTES)("%s %s: sem catalog, módulo desligado e sem chave", async (method, path, body) => {
    await addItem("Sala");
    const denied = await call("none", method, path, body);
    expect(denied).toMatchObject({ status: 403, json: { error: "Permissão insuficiente" } });
    expect((await call("inexistente", method, path, body)).status).toBe(401);
    await t.run(async (ctx) => {
      const org = (await ctx.db.get(s.organizationId))!;
      await ctx.db.patch(org._id, { settings: { ...org.settings, modules: { catalog: false } } });
    });
    // Desligado = a mesma resposta de quem não tem a categoria, até para o administrador.
    expect(await call("admin", method, path, body)).toEqual(denied);
    expect((await allItems()).map((row) => row.name)).toEqual(["Sala"]);
  });

  test.each(ROUTES.filter(([method]) => method === "POST"))("%s %s: chave somente leitura não grava", async (method, path, body) => {
    await addItem("Sala");
    expect(await call("readonly", method, path, body)).toMatchObject({ status: 403, json: { error: expect.stringContaining("somente leitura") } });
    expect(await events()).toEqual([]);
  });

  test("quem só vê o catálogo lê e sinaliza, mas não escreve", async () => {
    await addItem("Sala");
    for (const [method, path, body] of ROUTES) {
      const allowed = method === "GET" || path.endsWith("/flag");
      expect((await call("view", method, path, body)).status, path).toBe(allowed ? 200 : 403);
    }
  });

  test("item de gestão alheio responde como o que não existe, em toda rota por item", async () => {
    await addItem("Segredo", { visibility: "admins" });
    for (const [method, path, body] of ROUTES.filter(([, path]) => !["/items", "/fields", "/items/create", "/items/upsert"].includes(path))) {
      const at = (code: string) => call("own", method, path.replace("SALA", code), body && { ...body, code });
      const hidden = await at("SEGREDO");
      expect(hidden, path).toEqual({ status: 404, json: { error: ITEM_NOT_FOUND, code: 404 } });
      expect(await at("NAOEXISTE"), path).toEqual(hidden);
    }
    expect((await get("own", "/items")).json.items).toEqual([]);
    expect((await get("own", "/items?q=segredo")).json.items).toEqual([]);
  });

  test("membro IA nunca edita, mesmo com permissão gravada: a recusa da porta, em português", async () => {
    await addItem("Sala");
    expect(await post("ai", "/items/update", { code: "SALA", name: "X" })).toMatchObject({ status: 403, json: { error: ITEM_EDIT_DENIED } });
    expect(await post("ai", "/items/availability", { code: "SALA", quantity: 1 })).toMatchObject({ status: 403, json: { error: ITEM_AVAILABILITY_DENIED } });
    expect((await post("ai", "/items/create", { name: "X", priceCents: 1 })).status).toBe(403);
    expect((await post("ai", "/items/upsert", { items: [{ code: "A", name: "X", priceCents: 1 }] })).status).toBe(403);
    expect((await allItems()).length).toBe(1);
  });

  test("conflito de escrita na marca de uso da chave: 503 em toda rota, sem tabela nem id", async () => {
    const conflict = 'Documents read from or written to the "apiKeys" table changed while this mutation was being run and on every subsequent retry. Another call to this mutation changed the document with ID "jh7abc123".';
    t = convexTest(schema, {
      ...modules,
      "./apiKeys.ts": async () => ({
        ...((await modules["./apiKeys.ts"]()) as object),
        updateLastUsed: internalMutationGeneric({ handler: () => { throw new Error(conflict); } }),
      }),
    });
    s = await seed();
    for (const [method, path, body] of ROUTES) {
      expect(await call("admin", method, path, body), path).toEqual({ status: 503, json: { error: WRITE_CONFLICT_MESSAGE, code: 503 } });
    }
  });

  test("corpo que não é JSON, id malformado e campo desconhecido são 400", async () => {
    const broken = await t.fetch("/api/v1/catalog/items/create", { method: "POST", headers: { "X-API-Key": KEY("admin") }, body: "{" });
    expect(broken.status).toBe(400);
    expect((await get("admin", "/items/get?id=abc")).status).toBe(400);
    expect((await get("admin", "/items/get")).status).toBe(400);
    expect((await get("admin", "/items/get?code=A&externalCode=B")).status).toBe(400);
    expect(await post("admin", "/items/create", { name: "A", price: 10 })).toMatchObject({ status: 400, json: { error: expect.stringContaining("Campo desconhecido: price") } });
    expect((await post("admin", "/items/create", { name: "A", priceCents: "10" })).status).toBe(400);
    expect((await get("admin", "/items?page=2")).status).toBe(400);
  });
});

describe("leitura", () => {
  test("lista com cursor, filtros (inclusive do ramo), visão, busca e arquivados", async () => {
    await addItem("Alfa", {}, { category: "Casas" }, { fields: { quartos: 3 }, quantity: 2 });
    await addItem("Beta", {}, { visible: false });
    await addItem("Gama", { ownerMemberId: s.own.memberId, visibility: "admins" }, {}, { fields: { quartos: 1 } });
    const first = await get("admin", "/items?limit=2");
    expect(first.status).toBe(200);
    expect(names(first.json)).toEqual(["Alfa", "Beta"]);
    expect(first.json.hasMore).toBe(true);
    const rest = await get("admin", `/items?limit=2&cursor=${encodeURIComponent(first.json.nextCursor)}`);
    expect(names(rest.json)).toEqual(["Gama"]);
    expect(rest.json).toMatchObject({ hasMore: false, nextCursor: null });

    expect(first.json.items[0]).toMatchObject({ code: "ALFA", priceCents: 1000, currentPriceCents: 1000, quantity: 2, fields: { quartos: 3 }, visibility: "team", canEdit: true, itemType: "product" });
    expect(names((await get("admin", "/items?category=Casas")).json)).toEqual(["Alfa"]);
    expect(names((await get("admin", "/items?visible=false")).json)).toEqual(["Beta"]);
    expect(names((await get("admin", "/items?minPriceCents=2000")).json)).toEqual([]);
    expect(names((await get("own", "/items?view=mine")).json)).toEqual([]);
    const byField = `/items?fieldFilters=${encodeURIComponent(JSON.stringify([{ key: "quartos", op: "gte", value: 2 }]))}`;
    expect(names((await get("admin", byField)).json)).toEqual(["Alfa"]);
    expect(names((await get("admin", "/items?q=beta")).json)).toEqual(["Beta"]);
    expect(names((await get("admin", "/items?q=beta&visible=true")).json)).toEqual([]);
  });

  test("limite tem piso e teto; cursor inventado e filtro inválido são 400", async () => {
    await addItem("Alfa");
    expect((await get("admin", "/items?limit=100000")).status).toBe(200);
    for (const query of ["limit=0", "limit=-1", "limit=abc", "cursor=a%20b", "visible=talvez", "view=tudo", "minPriceCents=1.5", "fieldFilters=x", "q=a&cursor=b"]) {
      expect((await get("admin", `/items?${query}`)).status, query).toBe(400);
    }
    expect((await get("admin", "/items?q=a&cursor=b")).json).toEqual({ error: "A busca (q) não tem páginas: tire o cursor", code: 400 });
    const unknown = await get("admin", `/items?fieldFilters=${encodeURIComponent('[{"key":"nada","op":"eq","value":1}]')}`);
    expect(unknown).toMatchObject({ status: 400, json: { error: expect.stringContaining("Campo desconhecido") } });
  });

  test("ficha por id, código ou código externo; retorno bate com o validador", async () => {
    const id = await addItem("Sala", {}, { externalCode: "ERP-1", imageUrls: ["https://fotos.test/a.jpg"], variants: [{ name: "M", priceCents: 900 }] }, { fields: { quartos: 2 }, link: "https://loja.test/sala" });
    const byId = await get("own", `/items/get?id=${id}`);
    expect(byId.status).toBe(200);
    expect(byId.json.item).toMatchObject({
      id, code: "SALA", externalCode: "ERP-1", imageUrls: ["https://fotos.test/a.jpg"], link: "https://loja.test/sala",
      fieldDetails: [{ key: "quartos", label: "Quartos", value: 2, text: "2" }], openFlags: 0, canEdit: false, canSetAvailability: false,
    });
    expect((await get("own", "/items/get?code=SALA")).json).toEqual(byId.json);
    expect((await get("own", "/items/get?externalCode=ERP-1")).json).toEqual(byId.json);
    assertMatchesReturns(byId.json.item, R.internalGetItem);
    assertMatchesReturns((await get("own", "/items")).json, R.internalListItems);
  });

  test("campos do ramo: só os ativos, com o que a chave pode fazer", async () => {
    const { status, json } = await get("own", "/fields");
    expect(status).toBe(200);
    expect(json.fields).toEqual([{ key: "quartos", label: "Quartos", type: "number", required: false, filterable: true, aiVisible: true }]);
    expect(json.access).toMatchObject({ canWrite: true, canEditAll: false, allowedNewItem: { company: [] } });
    assertMatchesReturns(json, R.internalListFields);
  });
});

describe("cadastrar", () => {
  test("cria com campos do ramo; auditoria assina api; evento criado", async () => {
    const created = await post("admin", "/items/create", { name: "Casa azul", code: "C1", priceCents: 5000, quantity: 2, availabilityNote: "chave na portaria", fields: { quartos: 3 }, brand: null });
    expect(created).toMatchObject({ status: 201, json: { success: true, code: "C1", photoWarnings: [] } });
    expect(await item(created.json.id)).toMatchObject({ name: "Casa azul", priceCents: 5000, quantity: 2, fields: { quartos: 3 }, visible: true });
    expect(await audits()).toMatchObject([{ action: "create", actorType: "api", actorId: s.admin.memberId, metadata: { via: "api" } }]);
    const [event] = await events();
    expect(event).toMatchObject({ event: "catalog.item.created", payload: { itemId: created.json.id, name: "Casa azul", priceCents: 5000, visibility: "team" } });
    expect(JSON.stringify(event)).not.toContain("portaria");
  });

  test("edit_own cadastra em nome próprio; da empresa, privado e preço faltando são recusados", async () => {
    const created = await post("own", "/items/create", { name: "Meu", priceCents: 100 });
    expect((await item(created.json.id))!.ownerMemberId).toBe(s.own.memberId);
    expect((await post("own", "/items/create", { name: "Da casa", priceCents: 100, ownerMemberId: null })).status).toBe(403);
    expect(await post("admin", "/items/create", { name: "P", priceCents: 100, visibility: "private" })).toMatchObject({ status: 400, json: { error: PRIVATE_NOT_AVAILABLE } });
    expect((await post("admin", "/items/create", { name: "P" })).status).toBe(400);
    expect((await post("admin", "/items/create", { name: "Sob consulta", priceMode: "on_quote" })).status).toBe(201);
    expect(await post("own", "/items/create", { name: "Outro", code: "MEU", priceCents: 1 })).toMatchObject({ status: 201 });
    expect((await post("own", "/items/create", { name: "Outro 2", code: "MEU", priceCents: 1 })).status).toBe(400);
  });

  test("campo do ramo obrigatório é cobrado, com ou sem `fields` no corpo", async () => {
    await t.run(async (ctx) => {
      const def = (await ctx.db.query("catalogFieldDefs").collect()).find((d) => d.key === "quartos")!;
      await ctx.db.patch(def._id, { required: true });
    });
    expect(await post("admin", "/items/create", { name: "Casa", priceCents: 1 })).toMatchObject({ status: 400, json: { error: expect.stringContaining("Quartos") } });
    expect((await post("admin", "/items/create", { name: "Casa", priceCents: 1, fields: { quartos: 1 } })).status).toBe(201);
  });

  test("Idempotency-Key: repetir devolve o mesmo e não duplica; outro corpo é 409; erro solta a chave", async () => {
    const headers = { "Idempotency-Key": "criar-1" };
    const body = { name: "Casa", priceCents: 100 };
    const first = await post("admin", "/items/create", body, headers);
    const again = await post("admin", "/items/create", body, headers);
    expect(again).toEqual({ status: 201, json: { ...first.json, replayed: true } });
    // No corpo vale igual.
    expect((await post("admin", "/items/create", { ...body, idempotencyKey: "criar-1" })).json.id).toBe(first.json.id);
    expect(await allItems()).toHaveLength(1);
    expect(await post("admin", "/items/create", { ...body, name: "Outra" }, headers)).toMatchObject({ status: 409, json: { code: "idempotency_key_reused" } });
    const retry = { "Idempotency-Key": "criar-2" };
    const bad = { name: "Ruim", code: "X", priceCents: 1, visibility: "private" };
    expect((await post("admin", "/items/create", bad, retry)).status).toBe(400);
    expect((await post("admin", "/items/create", { ...bad, visibility: "team" }, retry)).status).toBe(201);
  });
});

describe("alterar, arquivar, disponibilidade e sinalizar", () => {
  test("só o que veio muda; null apaga; o código novo vai em newCode", async () => {
    const id = await addItem("Sala", {}, { brand: "Marca A", category: "Casas", compareAtPriceCents: 2000, tags: ["a"] }, { fields: { quartos: 2 }, quantity: 4 });
    const updated = await post("admin", "/items/update", { code: "SALA", priceCents: 1500, brand: null, compareAtPriceCents: null, fields: { quartos: 5 }, newCode: "S2" });
    expect(updated).toMatchObject({ status: 200, json: { id, code: "S2" } });
    const after = (await item(id))!;
    expect(after).toMatchObject({ name: "Sala", category: "Casas", priceCents: 1500, tags: ["a"], fields: { quartos: 5 }, quantity: 4 });
    expect(after.brand).toBeUndefined();
    expect(after.compareAtPriceCents).toBeUndefined();
    expect(await events()).toMatchObject([
      { event: "catalog.item.updated", payload: { itemId: id, changedFields: ["brand", "code", "compareAtPriceCents", "fields", "priceCents"] } },
    ]);
    expect((await post("admin", "/items/update", { id })).status).toBe(400);
    expect((await post("admin", "/items/update", { id, name: null })).status).toBe(400);
  });

  test("alteração parcial não apaga campo obrigatório preenchido; o que já faltava não trava", async () => {
    await t.run(async (ctx) => {
      const def = (await ctx.db.query("catalogFieldDefs").collect()).find((d) => d.key === "quartos")!;
      await ctx.db.patch(def._id, { required: true });
    });
    const filled = await addItem("Sala", {}, {}, { fields: { quartos: 2 } });
    for (const empty of [null, ""]) {
      expect(await post("admin", "/items/update", { id: filled, fields: { quartos: empty } })).toMatchObject({
        status: 400,
        json: { error: expect.stringContaining("Quartos: preenchimento obrigatório") },
      });
    }
    expect((await item(filled))!.fields).toEqual({ quartos: 2 });
    expect((await post("admin", "/items/update", { id: filled, name: "Sala 2" })).status).toBe(200);
    const missing = await addItem("Casa");
    expect((await post("admin", "/items/update", { id: missing, name: "Casa 2", fields: { quartos: null } })).status).toBe(200);
    // O upsert segue a mesma porta: a linha é recusada e o valor fica.
    const upsert = await post("admin", "/items/upsert", { items: [{ code: "SALA", name: "Sala 3", fields: { quartos: null } }] });
    expect(JSON.stringify(upsert.json)).toContain("Quartos: preenchimento obrigatório");
    expect((await item(filled))!.fields).toEqual({ quartos: 2 });
  });

  test("vê e não edita = 403; o dono edita o seu", async () => {
    await addItem("Sala");
    const mine = await addItem("Minha", { ownerMemberId: s.own.memberId });
    expect(await post("own", "/items/update", { code: "SALA", name: "X" })).toMatchObject({ status: 403, json: { error: ITEM_EDIT_DENIED } });
    expect((await post("own", "/items/update", { id: mine, name: "Nossa" })).status).toBe(200);
    expect((await post("other", "/items/archive", { id: mine })).status).toBe(403);
    expect((await item(mine))!.name).toBe("Nossa");
  });

  test("arquivar esconde e volta; repetir não grava nada", async () => {
    const id = await addItem("Sala");
    expect((await post("admin", "/items/archive", { id })).json).toMatchObject({ archived: true, changed: true });
    expect((await item(id))!.visible).toBe(false);
    expect((await post("admin", "/items/archive", { id })).json.changed).toBe(false);
    expect(await audits()).toHaveLength(1);
    expect((await post("admin", "/items/archive", { id, archived: false })).json.changed).toBe(true);
    expect((await item(id))!.visible).toBe(true);
  });

  test("disponibilidade: por chave exige editar o item, mesmo com o atalho da equipe ligado no app", async () => {
    const id = await addItem("Sala");
    expect(await post("own", "/items/availability", { id, availability: "reserved" })).toMatchObject({ status: 403, json: { error: ITEM_AVAILABILITY_DENIED } });
    await t.withIdentity({ subject: `${s.own.userId}|s1` }).mutation(api.catalogAvailability.setItemAvailability, { itemId: id, availability: "reserved" });
    const zero = await post("admin", "/items/availability", { id, availability: "available", quantity: 3, note: "no depósito" });
    expect(zero.json).toMatchObject({ availability: "available", quantity: 3, note: "no depósito", changed: true });
    expect((await post("admin", "/items/availability", { id, quantity: 0 })).json).toMatchObject({ availability: "unavailable", quantity: 0 });
    expect((await post("admin", "/items/availability", { id, quantity: 2 })).json).toMatchObject({ availability: "unavailable", needsReopenConfirm: true });
    expect((await post("admin", "/items/availability", { id })).status).toBe(400);
    expect((await post("admin", "/items/availability", { id, quantity: -1 })).status).toBe(400);
    expect((await audits()).map((log) => log.actorType)).toEqual(["human", "api", "api", "api"]);
    const sent = await events();
    expect(sent.map((e) => e.event)).toEqual(Array(4).fill("catalog.item.availability_changed"));
    expect(sent[1].payload).toMatchObject({ previousAvailability: "reserved", availability: "available", quantity: 3, changedFields: ["availability", "availabilityNote", "quantity"] });
    expect(JSON.stringify(sent)).not.toContain("depósito");
  });

  test("sinalizar é idempotente por motivo; chave de agente e membro IA assinam diferente", async () => {
    const id = await addItem("Sala");
    const first = await post("ai", "/items/flag", { id, reason: "info", note: "metragem" });
    expect(first).toMatchObject({ status: 200, json: { created: true } });
    expect((await post("ai", "/items/flag", { id, reason: "info" })).json).toMatchObject({ created: false, flagId: first.json.flagId });
    await post("agent", "/items/update", { id, name: "Sala 2" });
    expect(await audits()).toMatchObject([
      { actorType: "ai", actorId: s.ai.memberId, metadata: { via: "api", actsAs: "agent" } },
      { actorType: "api", actorId: s.admin.memberId, metadata: { via: "api", actsAs: "agent" } },
    ]);
    expect((await post("ai", "/items/flag", { id, reason: "nada" })).status).toBe(400);
    expect((await post("ai", "/items/flag", { id })).status).toBe(400);
  });
});

describe("lote", () => {
  const upsert = (key: string, items: Json[], more: Json = {}, headers?: Record<string, string>) => post(key, "/items/upsert", { items, ...more }, headers);

  test("acha pelo código externo, atualiza só o que veio e cria o que falta; dryRun não grava", async () => {
    const id = await addItem("Sala", {}, { externalCode: "ERP-1", brand: "Marca A" });
    const lines = [
      { externalCode: "ERP-1", quantity: 0, brand: null },
      { externalCode: "ERP-2", name: "Nova", priceCents: 700, fields: { quartos: 1 } },
      { name: "Sem código", priceCents: 1 },
      { externalCode: "ERP-3", name: "Sem preço" },
    ];
    const preview = await upsert("admin", lines, { dryRun: true });
    expect(preview.json).toMatchObject({ dryRun: true, created: 1, updated: 1, errors: [{ index: 2 }, { index: 3 }] });
    expect(await allItems()).toHaveLength(1);
    expect(await events()).toEqual([]);

    const done = await upsert("admin", lines);
    expect(done).toMatchObject({ status: 200, json: { dryRun: false, created: 1, updated: 1, items: [{ index: 0, outcome: "updated", id }, { index: 1, outcome: "created" }] } });
    assertMatchesReturns((({ success: _ok, ...result }) => result)(done.json), R.internalUpsertItems);
    const sala = (await item(id))!;
    expect(sala).toMatchObject({ name: "Sala", priceCents: 1000, quantity: 0, availability: "unavailable" });
    expect(sala.brand).toBeUndefined();
    expect(await item(done.json.items[1].id)).toMatchObject({ code: "ERP-2", externalCode: "ERP-2", name: "Nova" });
    expect((await events()).map((e) => e.event).sort()).toEqual(["catalog.item.availability_changed", "catalog.item.created", "catalog.item.updated"]);
    expect((await upsert("admin", lines.slice(0, 2))).json).toMatchObject({ created: 0, updated: 0, unchanged: 2 });
  });

  test("item homônimo nunca é sobrescrito por um código externo novo", async () => {
    const id = await addItem("Sala", {}, { code: undefined, externalCode: "ERP-1" });
    const result = await upsert("admin", [{ externalCode: "ERP-9", name: "Sala", priceCents: 5 }]);
    expect(result.json).toMatchObject({ created: 1, updated: 0 });
    expect(await item(id)).toMatchObject({ externalCode: "ERP-1", priceCents: 1000 });
    // O texto do código externo já é o CÓDIGO de outro item: recusa a linha em vez de adivinhar.
    await addItem("Mesa", {}, { code: "ERP-5" });
    expect((await upsert("admin", [{ externalCode: "ERP-5", name: "Outra", priceCents: 5 }])).json).toMatchObject({ created: 0, updated: 0, errors: [{ index: 0 }] });
  });

  test("mais de 100, vazio e privado são recusados; 100 passam", async () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ code: `L${i}`, name: `Item ${i}`, priceCents: 1 }));
    expect(await upsert("admin", many(101))).toMatchObject({ status: 400, json: { error: expect.stringContaining("100") } });
    expect((await upsert("admin", [])).status).toBe(400);
    expect(await upsert("admin", many(1), { visibility: "private" })).toMatchObject({ status: 400, json: { error: PRIVATE_NOT_AVAILABLE } });
    const headers = { "Idempotency-Key": "lote-1" };
    const done = await upsert("admin", many(100), {}, headers);
    expect(done.json.created).toBe(100);
    // A resposta cheia cabe no registro da chave: repetir devolve a mesma, sem gravar de novo.
    expect((await upsert("admin", many(100), {}, headers)).json).toEqual({ ...done.json, replayed: true });
    expect(await allItems()).toHaveLength(100);
    expect((await events()).filter((e) => e.event === "catalog.item.created")).toHaveLength(100);
  });

  test("a prévia não gasta a chave de idempotência", async () => {
    const headers = { "Idempotency-Key": "lote-2" };
    const lines = [{ code: "A", name: "A", priceCents: 1 }];
    expect((await upsert("admin", lines, { dryRun: true }, headers)).status).toBe(200);
    expect((await upsert("admin", lines, {}, headers)).json.created).toBe(1);
  });

  test("item sob consulta: só a forma ou só o valor é recusado; os dois juntos trocam", async () => {
    const own = { ownerMemberId: s.own.memberId };
    const id = await addItem("Projeto", own, { priceMode: "on_quote", priceCents: 0 });
    const update = (body: Json) => post("own", "/items/update", { code: "PROJETO", ...body });
    expect(await update({ priceMode: "fixed" })).toMatchObject({ status: 400, json: { error: expect.stringContaining("maior que zero") } });
    expect(await update({ priceMode: "from" })).toMatchObject({ status: 400 });
    expect(await update({ priceCents: 5000 })).toMatchObject({ status: 400, json: { error: expect.stringContaining("sob consulta") } });
    expect((await update({ category: "Obras" })).status).toBe(200);
    const lines = async (line: Json) => (await upsert("own", [{ code: "PROJETO", ...line }])).json;
    expect(await lines({ priceMode: "fixed" })).toMatchObject({ updated: 0, errors: [{ message: expect.stringContaining("maior que zero") }] });
    expect(await lines({ priceCents: 5000 })).toMatchObject({ updated: 0, errors: [{ message: expect.stringContaining("sob consulta") }] });
    expect(await lines({ brand: "Aurora" })).toMatchObject({ updated: 1, errors: [] });
    expect(await item(id)).toMatchObject({ priceMode: "on_quote", priceCents: 0, category: "Obras", brand: "Aurora" });
    expect((await update({ priceMode: "from", priceCents: 5000 })).status).toBe(200);
    expect(await item(id)).toMatchObject({ priceMode: "from", priceCents: 5000 });
  });

  test("edit_own: linha de item alheio é erro da linha, sem dizer de quem é o invisível", async () => {
    await addItem("Sala");
    await addItem("Segredo", { visibility: "admins" }, { externalCode: "ERP-S" });
    const { json } = await upsert("own", [
      { code: "SALA", name: "X", priceCents: 1 },
      { code: "SEGREDO", name: "X", priceCents: 1 },
      { externalCode: "ERP-S", name: "X", priceCents: 1 },
      { code: "MEU", name: "Meu", priceCents: 1 },
    ]);
    expect(json).toMatchObject({ created: 1, updated: 0 });
    expect(json.errors.map((e: Json) => e.index)).toEqual([0, 1, 2]);
    expect(JSON.stringify(json.errors)).not.toMatch(/segredo/i);
    expect((await allItems()).find((row) => row.code === "SEGREDO")!.name).toBe("Segredo");
  });
});

describe("fotos por endereço", () => {
  const files = () => t.run((ctx) => ctx.db.query("files").collect());
  async function serve(resolveTo?: Record<string, string>) {
    // Conteúdo diferente por endereço: o armazenamento de teste dá o mesmo endereço a bytes iguais.
    const png = async (width: number) => new Uint8Array(await sharp({ create: { width, height: 4, channels: 3, background: "#fff" } }).png().toBuffer());
    const fetched: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      fetched.push(url);
      if (url.includes("html")) return new Response("<html>", { headers: { "content-type": "text/html" } });
      if (url.includes("falsa")) return new Response("não é foto", { headers: { "content-type": "image/png" } });
      if (url.includes("grande")) return new Response(new Uint8Array(6 * 1024 * 1024), { headers: { "content-type": "image/png" } });
      return new Response(await png(4 + Number(/(\d)\.png/.exec(url)?.[1] ?? 0)), { headers: { "content-type": "image/png" } });
    });
    useFetchBackedSafeFetchForTests({ resolveTo: (host) => [resolveTo?.[host] ?? "93.184.216.34"] });
    return fetched;
  }

  test("baixa e guarda a boa; cada ruim vira um aviso e o item é criado", async () => {
    const fetched = await serve({ "interno.fotos.test": "10.0.0.5" });
    const bad = ["https://127.0.0.1/a.png", "https://interno.fotos.test/a.png", "https://fotos.test/html", "https://fotos.test/falsa.png", "https://fotos.test/grande.png"];
    const created = await post("admin", "/items/create", { name: "Casa", priceCents: 1, imageUrls: [...bad, "https://fotos.test/boa.png"] });
    expect(created.status).toBe(201);
    expect(created.json.photoWarnings.map((w: Json) => w.url)).toEqual(bad);
    expect(created.json.photoWarnings.every((w: Json) => typeof w.message === "string" && w.message)).toBe(true);
    // Rede interna: nem chega a conectar.
    expect(fetched.some((url) => /127\.0\.0\.1|interno/.test(url))).toBe(false);
    const saved = (await item(created.json.id))!;
    expect(saved.imageUrls).toHaveLength(1);
    expect(saved.imageUrls[0]).not.toContain("fotos.test");
    expect(await files()).toMatchObject([{ mimeType: "image/png", uploadedBy: s.admin.memberId, metadata: { kind: "catalog_image", productId: created.json.id } }]);
  });

  test("na alteração, a foto que o item já tem não é baixada de novo, e falha total mantém a galeria", async () => {
    await serve();
    const created = await post("admin", "/items/create", { name: "Casa", code: "C", priceCents: 1, imageUrls: ["https://fotos.test/1.png"] });
    const [current] = (await item(created.json.id))!.imageUrls;
    const fetched = await serve();
    await post("admin", "/items/update", { code: "C", imageUrls: [current, "https://fotos.test/2.png"] });
    expect(fetched).toEqual(["https://fotos.test/2.png"]);
    expect((await item(created.json.id))!.imageUrls).toHaveLength(2);
    const failed = await post("admin", "/items/update", { code: "C", imageUrls: ["https://fotos.test/html"] });
    expect(failed.json.photoWarnings).toHaveLength(1);
    expect((await item(created.json.id))!.imageUrls).toHaveLength(2);
    await post("admin", "/items/update", { code: "C", imageUrls: null });
    expect((await item(created.json.id))!.imageUrls).toEqual([]);
    expect(await files()).toEqual([]);
  });

  test("quem não pode gravar não faz o servidor baixar nada; recusa ao gravar não deixa arquivo solto", async () => {
    await addItem("Sala");
    const fetched = await serve();
    const imageUrls = ["https://fotos.test/1.png"];
    expect((await post("own", "/items/update", { code: "SALA", imageUrls })).status).toBe(403);
    expect((await post("admin", "/items/create", { name: "", priceCents: 1, imageUrls })).status).toBe(400);
    expect((await post("admin", "/items/create", { name: "X", priceCents: 1, imageUrls: Array.from({ length: 11 }, (_, i) => `https://fotos.test/${i}.png`) })).status).toBe(400);
    expect(fetched).toEqual([]);
    // O código repetido só é conferido ao gravar.
    expect((await post("admin", "/items/create", { name: "X", code: "SALA", priceCents: 1, imageUrls })).status).toBe(400);
    expect(fetched).toHaveLength(1);
    expect(await files()).toEqual([]);
  });
});

describe("webhooks catalog.item.*", () => {
  test("item de gestão não emite nada, nem id; virar da gestão emite só id e visibilidade", async () => {
    const secret = await addItem("Segredo", { visibility: "admins" });
    await post("admin", "/items/create", { name: "Outro segredo", priceCents: 1, visibility: "admins" });
    await post("admin", "/items/update", { id: secret, priceCents: 9 });
    await post("admin", "/items/availability", { id: secret, availability: "reserved" });
    await post("admin", "/items/upsert", { items: [{ code: "SEGREDO", priceCents: 8 }] });
    expect(await events()).toEqual([]);

    const sala = await addItem("Sala");
    await post("admin", "/items/update", { id: sala, visibility: "admins", name: "Sala do sócio", priceCents: 77 });
    expect(await events()).toEqual([{ event: "catalog.item.updated", payload: { itemId: sala, visibility: "admins", changedFields: ["visibility"] } }]);
    await post("admin", "/items/update", { id: sala, visibility: "team" });
    expect((await events())[1]).toMatchObject({ event: "catalog.item.updated", payload: { name: "Sala do sócio", visibility: "team", changedFields: ["visibility"] } });
  });

  test("app emite igual à API: cadastro, massa, campos, preço agendado; salvar sem mudar não emite", async () => {
    const app = t.withIdentity({ subject: `${s.admin.userId}|s1` });
    const { organizationId } = s;
    const product = { code: "A1", name: "Casa", priceCents: 100 };
    const id = await app.mutation(api.catalog.createProduct, { organizationId, product });
    await app.mutation(api.catalog.updateProduct, { organizationId, productId: id, product });
    await app.mutation(api.catalog.bulkUpdateProducts, { organizationId, productIds: [id], change: { kind: "category", category: "Casas" } });
    await app.mutation(api.catalogFields.setItemFields, { organizationId, itemId: id, fields: { quartos: 2 } });
    await app.mutation(api.catalogPrices.setScheduledPrices, { itemId: id, scheduledPrices: [{ priceCents: 90, startsAt: Date.now() + 1000 }] });
    expect((await events()).map((e) => [e.event, e.payload.changedFields])).toEqual([
      ["catalog.item.created", undefined],
      ["catalog.item.updated", ["category"]],
      ["catalog.item.updated", ["fields"]],
      ["catalog.item.updated", ["scheduledPrices"]],
    ]);
    expect((await audits()).every((log) => log.actorType === "human")).toBe(true);
  });

  test("excluir (um, em massa ou desfazendo a importação) emite só id e código; item de gestão, nada", async () => {
    const app = t.withIdentity({ subject: `${s.admin.userId}|s1` });
    const { organizationId } = s;
    const [sala, casa, secret] = [await addItem("Sala"), await addItem("Casa"), await addItem("Segredo", { visibility: "admins" })];
    const auto = await addItem("Quarto azul", {}, { code: undefined });
    await app.mutation(api.catalog.removeProduct, { organizationId, productId: sala });
    await app.mutation(api.catalog.removeProduct, { organizationId, productId: secret });
    await app.mutation(api.catalog.bulkUpdateProducts, { organizationId, productIds: [casa, auto], change: { kind: "delete" } });
    expect(await events()).toEqual([
      { event: "catalog.item.removed", payload: { itemId: sala, code: "SALA" } },
      { event: "catalog.item.removed", payload: { itemId: casa, code: "CASA" } },
      { event: "catalog.item.removed", payload: { itemId: auto } },
    ]);

    const runId = await app.mutation(api.catalogImportRuns.startRun, { organizationId });
    await app.mutation(api.catalog.importProducts, {
      organizationId, runId, dryRun: false,
      products: [{ code: "N1", name: "Novo", priceCents: 1 }, { code: "N2", name: "Da gestão", priceCents: 1, visibility: "admins" }],
    });
    const created = (await allItems()).find((p) => p.code === "N1")!._id;
    await app.mutation(api.catalogImportRuns.undoRun, { organizationId, runId });
    expect(await allItems()).toEqual([]);
    // Um por lote, como na importação: o item da gestão nem entra na conta.
    expect((await events()).slice(4)).toEqual([
      {
        event: "catalog.items.imported",
        payload: { runId, created: 0, updated: 0, removed: 1, createdItemIds: [], updatedItemIds: [], removedItemIds: [created] },
      },
    ]);
  });

  test("item antigo com preço 0: arquiva, muda de texto e de estoque; a forma e o preço continuam cobrados", async () => {
    const id = await addItem("Legado");
    await t.run((ctx) => ctx.db.patch(id, { priceCents: 0 }));
    expect((await post("admin", "/items/archive", { code: "LEGADO" })).status).toBe(200);
    expect(await item(id)).toMatchObject({ visible: false, priceCents: 0 });
    expect((await post("admin", "/items/upsert", { items: [{ code: "LEGADO", quantity: 3 }] })).json).toMatchObject({ updated: 1, errors: [] });
    expect((await item(id))!.quantity).toBe(3);
    expect((await post("admin", "/items/upsert", { items: [{ code: "LEGADO", priceCents: 0, priceMode: "from" }] })).json.errors).toHaveLength(1);
    expect((await post("admin", "/items/upsert", { items: [{ code: "NOVO", name: "Novo", priceCents: 0 }] })).json.errors).toHaveLength(1);
  });

  test("estoque com código automático antigo: acha o item recodificado, ou diz que o código não existe", async () => {
    const stock = async (code: string) => (await post("admin", "/items/upsert", { items: [{ code, quantity: 7 }] })).json;
    const id = await addItem("Base X", { visibility: "admins" }, { code: undefined });
    expect((await item(id))!.code).toMatch(/^auto:base-x~[a-z]/);
    for (const code of ["auto:base-x", "auto:base-x~2"]) expect(await stock(code), code).toMatchObject({ created: 0, errors: [] });
    expect((await item(id))!.quantity).toBe(7);
    for (const code of ["auto:sumiu", "auto:sumiu~2"]) {
      expect((await stock(code)).errors, code).toEqual([{ index: 0, message: expect.stringMatching(/código automático/) }]);
    }
    // Quem não vê o item de gestão recebe o mesmo que para um código que não existe.
    const blind = async (code: string) => (await post("own", "/items/upsert", { items: [{ code, quantity: 7 }] })).json;
    expect(await blind("auto:base-x")).toEqual(await blind("auto:sumiu"));
    expect((await stock("SEM-ITEM")).errors[0].message).toMatch(/Preço é obrigatório/);
  });

  test("importação por planilha no app: um evento por lote, sem item de gestão; a API segue um por item", async () => {
    const app = t.withIdentity({ subject: `${s.admin.userId}|s1` });
    const { organizationId } = s;
    const sala = await addItem("Sala");
    const casa = await addItem("Casa");
    await addItem("Igual");
    const runId = await app.mutation(api.catalogImportRuns.startRun, { organizationId });
    const run = (dryRun: boolean, products: { code: string; name: string; priceCents: number; visibility?: "team" | "admins" }[]) =>
      app.mutation(api.catalog.importProducts, { organizationId, runId, dryRun, products });
    const rows = [
      { code: "SALA", name: "Sala", priceCents: 9 },
      { code: "CASA", name: "Casa", priceCents: 1000, visibility: "admins" as const },
      { code: "IGUAL", name: "Igual", priceCents: 1000 },
      { code: "N1", name: "Novo", priceCents: 1 },
      { code: "N2", name: "Reservado da gestão", priceCents: 1, visibility: "admins" as const },
    ];
    await run(true, rows);
    expect(await events()).toEqual([]);
    expect(await run(false, rows)).toMatchObject({ created: 2, updated: 2, unchanged: 1, errors: [] });
    const [event, ...rest] = await events();
    expect(rest).toEqual([]);
    const created = await t.run(async (ctx) => (await ctx.db.query("catalogItems").collect()).find((p) => p.code === "N1")!._id);
    expect(event).toEqual({
      event: "catalog.items.imported",
      payload: { runId, created: 1, updated: 1, removed: 1, createdItemIds: [created], updatedItemIds: [sala], removedItemIds: [casa] },
    });
    expect(JSON.stringify(event)).not.toMatch(/Reservado|priceCents|Sala/);
    // Lote só com item de gestão: nada sai, nem a contagem.
    await run(false, [{ code: "N2", name: "Reservado da gestão", priceCents: 2 }]);
    expect(await events()).toHaveLength(1);
    await post("admin", "/items/upsert", { items: [{ code: "SALA", priceCents: 11 }] });
    expect((await events()).map((e) => e.event)).toEqual(["catalog.items.imported", "catalog.item.updated"]);
  });

  test("webhook inscrito recebe; o de outro evento não", async () => {
    const hook = (url: string, list: string[]) =>
      t.run((ctx) => ctx.db.insert("webhooks", { organizationId: s.organizationId, name: url, url, events: list, isActive: true, createdAt: 1 }));
    await hook("https://ganchos.test/a", ["catalog.item.created"]);
    await hook("https://ganchos.test/b", ["lead.created"]);
    await post("admin", "/items/create", { name: "Casa", priceCents: 1 });
    const scheduled = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    const queued = scheduled.filter((job) => job.name.includes("internalEnqueueEvent"));
    expect(queued.map((job) => (job.args[0] as Json).event)).toEqual(["catalog.item.created"]);
  });

  test("ler os eventos no feed exige ver o catálogo", async () => {
    await post("admin", "/items/create", { name: "Casa", priceCents: 1 });
    vi.setSystemTime(Date.now() + 60_000); // o feed só entrega o que já assentou
    const read = (key: string) => t.fetch("/api/v1/events", { headers: { "X-API-Key": KEY(key) } }).then((r) => r.text());
    expect(await read("view")).toContain("catalog.item.created");
    expect(await read("none")).not.toContain("catalog.item");
  });
});

test("internals recusam membro de outra organização e não ampliam a permissão do membro", async () => {
  const id = await addItem("Sala");
  const args = { organizationId: s.organizationId, ref: { id }, actorPermissions: DEFAULT_PERMISSIONS.admin };
  const outsider = await t.run(async (ctx) => {
    const organizationId = await ctx.db.insert("organizations", { name: "Outra", slug: "outra", settings: { timezone: "UTC", currency: "BRL" }, createdAt: 1, updatedAt: 1 });
    return await ctx.db.insert("teamMembers", { organizationId, name: "Fora", role: "admin", type: "human", status: "active", createdAt: 1, updatedAt: 1 });
  });
  await expect(t.query(internal.catalogRest.internalGetItem, { ...args, actorMemberId: outsider, now: Date.now() })).rejects.toThrow("Team member not found");
  await expect(t.mutation(internal.catalogRest.internalUpdateItem, { ...args, actorMemberId: s.view.memberId, item: { name: "X" } })).rejects.toThrow(ITEM_EDIT_DENIED);
});
