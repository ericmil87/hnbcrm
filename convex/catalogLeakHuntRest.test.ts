// @vitest-environment node
/// <reference types="vite/client" />
/**
 * CAÇA A VAZAMENTO, superfície REST e MCP: cada rota de `/api/v1/catalog/*` com o id, o código e o código externo do
 * segredo, pelas chaves do Caio (leitura e escrita), do Edu (só leitura), da Paula, do membro de IA e da organização B.
 * A resposta tem de ser, em status e corpo, a mesma de um item que não existe. Cenário: `catalogLeakHuntSetup.test.ts`.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, test, vi } from "vitest";
import type { Id } from "./_generated/dataModel";
import { ITEM_NOT_FOUND, PRIVATE_NOT_AVAILABLE } from "./lib/catalogAccess";
import {
  COMPANY_SECRET, HIDDEN, OPEN, OUTSIDER_KEYS, scenario, SECRET, traces, useLeakHuntClock, type KeyName, type Scenario,
} from "./catalogLeakHuntSetup.test";

useLeakHuntClock();

/** Identificadores do segredo → os de um item que nunca existiu (o id é de um apagado). */
async function pairs(s: Scenario) {
  const id = await s.plant({ code: "FANTASMA", name: "Fantasma", priceCents: 1 });
  await s.t.run((ctx) => ctx.db.delete(id));
  return [
    [{ id: s.secretId }, { id }],
    [{ code: SECRET.code }, { code: "NAO-EXISTE" }],
    [{ externalCode: SECRET.externalCode }, { externalCode: "ERP-NAO-EXISTE" }],
    [{ id: s.companySecretId }, { id }],
    [{ code: COMPANY_SECRET.code }, { code: "NAO-EXISTE" }],
  ] as [Record<string, string>, Record<string, string>][];
}
const query = (ref: Record<string, string>) => new URLSearchParams(ref).toString();

describe("rotas com o identificador do segredo", () => {
  const POSTS: [string, Record<string, unknown>][] = [
    ["/catalog/items/update", { name: "Tomado" }],
    ["/catalog/items/update", { visibility: "team", ownerMemberId: null }],
    ["/catalog/items/update", { imageUrls: ["https://fotos.exemplo.test/x.jpg"] }],
    ["/catalog/items/availability", { availability: "unavailable" }],
    ["/catalog/items/availability", { confirm: true }],
    ["/catalog/items/archive", {}],
    ["/catalog/items/archive", { archived: false }],
    ["/catalog/items/flag", { reason: "price", note: "x" }],
  ];

  test.each(OUTSIDER_KEYS)("GET /items/get: chave %s recebe 404 igual ao de item inexistente", async (key) => {
    const s = await scenario();
    for (const [secret, ghost] of await pairs(s)) {
      const answer = await s.rest(key, "GET", `/catalog/items/get?${query(secret)}`);
      const nothing = await s.rest(key, "GET", `/catalog/items/get?${query(ghost)}`);
      expect([answer.status, answer.raw]).toEqual([nothing.status, nothing.raw]);
      expect(answer.status).toBe(404);
      expect(answer.raw).toContain(ITEM_NOT_FOUND);
    }
  });

  test.each(POSTS.flatMap(([route, body]) => OUTSIDER_KEYS.map((key) => [route, JSON.stringify(body), key, body] as const)))(
    "POST %s %s: chave %s",
    async (route, _label, key, body) => {
      const fetched = vi.fn(async () => { throw new Error("nenhuma foto pode ser baixada"); });
      vi.stubGlobal("fetch", fetched);
      const s = await scenario();
      for (const [secret, ghost] of await pairs(s)) {
        const answer = await s.rest(key, "POST", route, { ...secret, ...body });
        const nothing = await s.rest(key, "POST", route, { ...ghost, ...body });
        expect([answer.status, answer.raw]).toEqual([nothing.status, nothing.raw]);
        // A chave só de leitura para na porta da rota, antes de qualquer item.
        expect(answer.status).toBe(key === "edu" ? 403 : 404);
      }
      expect(fetched).not.toHaveBeenCalled();
      await s.untouched();
    },
  );

  test("id malformado ou de outra tabela não responde diferente conforme o segredo", async () => {
    const s = await scenario();
    for (const id of [s.photo.fileId, s.people.bia.memberId, "abc"]) {
      const answer = await s.rest("caio", "GET", `/catalog/items/get?id=${encodeURIComponent(id)}`);
      expect(answer.status).toBeGreaterThanOrEqual(400);
      expect(traces(answer.raw)).toEqual([]);
    }
  });
});

describe("GET /items", () => {
  test.each(["caio", "edu", "paula", "ia"] as const)("nas quatro visões e seguindo o cursor: chave %s", async (key) => {
    const s = await scenario();
    for (const view of ["all", "company", "mine", "management"]) {
      const names: string[] = [];
      for (let cursor: string | null = null, guard = 0; guard < 10; guard++) {
        const { status, json, raw }: { status: number; json: Record<string, any>; raw: string } = await s.rest(
          key, "GET", `/catalog/items?view=${view}&limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
        expect(status).toBe(200);
        s.clean(raw);
        names.push(...json.items.map((i: { name: string }) => i.name));
        if (!json.hasMore) break;
        cursor = json.nextCursor;
      }
      expect(names.sort(), view).toEqual(view === "mine" || view === "management" ? [] : [OPEN.name, HIDDEN.name].sort());
    }
  });

  test.each([
    ["q pelo nome", { q: SECRET.name }], ["q pelo código", { q: SECRET.code }], ["q pelo código externo", { q: SECRET.externalCode }],
    ["q com erro de digitação", { q: "Miragen" }], ["categoria", { category: SECRET.category }], ["marca", { brand: SECRET.brand }], ["etiqueta", { tag: SECRET.tag }],
    ["preço", { minPriceCents: String(SECRET.priceCents), maxPriceCents: String(SECRET.priceCents) }],
    ["campo do ramo", { fieldFilters: JSON.stringify([{ key: "bairro", op: "eq", value: SECRET.bairro }]) }],
  ])("filtro que só o segredo atende: %s", async (_label, params) => {
    const s = await scenario();
    for (const key of ["caio", "edu", "paula", "ia"] as const) {
      for (const view of ["all", "management"]) {
        const { status, json } = await s.rest(key, "GET", `/catalog/items?${query({ ...params, view } as never)}`);
        expect([status, json]).toEqual([200, { items: [], hasMore: false, nextCursor: null }]);
      }
    }
  });

  test("cursor da lista da gestão usado pela chave do Caio", async () => {
    const s = await scenario();
    const boss = (await s.rest("ana", "GET", "/catalog/items?view=management&limit=1")).json.nextCursor as string;
    expect(boss).toBeTruthy();
    for (const cursor of [boss, `faixa:1:${boss}`, `faixa:1:inicio:${boss}`, "faixa:7:inicio:"]) {
      for (const view of ["all", "management", "mine"]) {
        const answer = await s.rest("caio", "GET", `/catalog/items?view=${view}&cursor=${encodeURIComponent(cursor)}`);
        s.clean(answer.raw, [cursor]);
      }
    }
  });

  test("a chave da organização B só lista a organização B", async () => {
    const s = await scenario();
    const { json } = await s.rest("orgB", "GET", "/catalog/items?view=all");
    expect(json.items.map((i: { name: string }) => i.name)).toEqual(["Terreno de Fora"]);
    expect((await s.rest("orgB", "GET", `/catalog/items/get?id=${s.openId}`)).status).toBe(404);
  });

  test("parâmetro de organização forjado é recusado", async () => {
    const s = await scenario();
    const answer = await s.rest("orgB", "GET", `/catalog/items?organizationId=${s.organizationId}`);
    expect(answer.status).toBe(400);
    s.clean(answer.raw);
  });
});

describe("escrita pela API", () => {
  test.each(["caio", "paula", "ia"] as const)("criar com o código do segredo: chave %s não fica sabendo de quem é", async (key) => {
    const s = await scenario();
    for (const ref of [{ code: SECRET.code }, { externalCode: SECRET.externalCode }]) {
      const answer = await s.rest(key, "POST", "/catalog/items/create", { name: "Meu Item", priceCents: 1, ...ref });
      expect(answer.status).toBeGreaterThanOrEqual(400);
      s.clean(answer.raw, Object.values(ref));
    }
    await s.untouched();
  });

  test.each(["caio", "paula", "ia"] as const)("upsert na linha do segredo (gravando e em prévia): chave %s", async (key) => {
    const s = await scenario();
    for (const dryRun of [true, false]) {
      const answer = await s.rest(key, "POST", "/catalog/items/upsert", { dryRun, items: [{ code: SECRET.code, name: "Tomado", priceCents: 1 }] });
      s.clean(answer.raw, [SECRET.code]);
      expect(answer.json.updated ?? 0).toBe(0);
    }
    await s.untouched();
  });

  test("upsert em nome da Bia: a chave do Caio é recusada e nada nasce", async () => {
    const s = await scenario();
    const count = () => s.t.run(async (ctx) => (await ctx.db.query("catalogItems").collect()).length);
    const before = await count();
    for (const ownerMemberId of [s.people.bia.memberId, null]) {
      const answer = await s.rest("caio", "POST", "/catalog/items/upsert", { ownerMemberId, visibility: "admins", items: [{ code: "N-1", name: "Em nome dela", priceCents: 1 }] });
      expect(answer.json.created ?? 0).toBe(0);
    }
    expect(await count()).toBe(before);
    await s.untouched();
  });

  test.each(["ana", "bia", "caio", "paula", "ia"] as const)("visibility private é recusada em criar, alterar e upsert: chave %s", async (key) => {
    const s = await scenario();
    const mine = await s.plant({ code: "MEU-1", name: "Meu Item", priceCents: 100 }, { ownerMemberId: s.people[key].memberId });
    const before = await s.t.run((ctx) => ctx.db.query("catalogItems").collect());
    const create = await s.rest(key, "POST", "/catalog/items/create", { name: "P", priceCents: 1, visibility: "private" });
    expect(create.status).toBeGreaterThanOrEqual(400);
    if (key !== "ia") expect(create.raw).toContain(PRIVATE_NOT_AVAILABLE);
    expect((await s.rest(key, "POST", "/catalog/items/update", { id: mine, visibility: "private" })).status).toBeGreaterThanOrEqual(400);
    await s.rest(key, "POST", "/catalog/items/upsert", { visibility: "private", items: [{ name: "P", priceCents: 1 }] });
    await s.rest(key, "POST", "/catalog/items/upsert", { items: [{ name: "P", priceCents: 1, visibility: "private" }] });
    expect(await s.t.run((ctx) => ctx.db.query("catalogItems").collect())).toEqual(before);
  });

  test("criar sem código com o nome de um item de gestão: o código devolvido não denuncia que ele existe", async () => {
    const s = await scenario();
    await s.plant({ name: "Sobrado Velado", priceCents: 1 } as never, { visibility: "admins", ownerMemberId: s.people.bia.memberId });
    const suffixed = async (name: string) => /~\d+$/.test((await s.rest("caio", "POST", "/catalog/items/create", { name, priceCents: 1 })).json.code);
    expect(await suffixed("Sobrado Velado")).toBe(await suffixed("Sobrado Livre"));
  });

  test("a chave só de leitura não escreve em rota nenhuma, nem no item que vê", async () => {
    const s = await scenario();
    const bodies: [string, Record<string, unknown>][] = [
      ["create", { name: "X", priceCents: 1 }], ["update", { code: OPEN.code, name: "X" }], ["availability", { code: OPEN.code, availability: "unavailable" }],
      ["upsert", { items: [{ name: "X", priceCents: 1 }] }], ["archive", { code: OPEN.code }], ["flag", { code: OPEN.code, reason: "price" }],
    ];
    const before = await s.t.run((ctx) => ctx.db.query("catalogItems").collect());
    for (const [route, body] of bodies) expect((await s.rest("edu", "POST", `/catalog/items/${route}`, body)).status, route).toBe(403);
    expect(await s.t.run((ctx) => ctx.db.query("catalogItems").collect())).toEqual(before);
  });

  test("GET /fields não traz valor de item", async () => {
    const s = await scenario();
    for (const key of OUTSIDER_KEYS) s.clean((await s.rest(key, "GET", "/catalog/fields")).raw);
  });
});

describe("outras rotas que poderiam entregar o segredo", () => {
  test("GET /audit-logs filtrando catalogItem, ação, autora e gravidade", async () => {
    const s = await scenario();
    for (const key of ["caio", "paula", "ia"] as const) {
      for (const params of [
        "", "entityType=catalogItem", `actorId=${s.people.bia.memberId}`, `actorId=${s.people.bia.memberId}&entityType=catalogItem`, "action=update", "severity=low", "entityType=catalogItem&limit=1",
      ]) {
        const answer = await s.rest(key, "GET", `/audit-logs?${params}`);
        expect([key, answer.status]).toEqual([key, 200]);
        s.clean(answer.raw);
      }
    }
  });

  test("GET /files/url e POST /files/delete com os arquivos do segredo", async () => {
    const s = await scenario();
    for (const fileId of [s.photo.fileId, s.attachment.fileId]) {
      for (const key of ["caio", "paula", "orgB"] as const) {
        const read = await s.rest(key, "GET", `/files/url?fileId=${encodeURIComponent(fileId)}`);
        expect([key, read.status]).toEqual([key, 404]);
        const gone = await s.rest(key, "POST", "/files/delete", { fileId });
        expect(gone.status, gone.raw).toBeGreaterThanOrEqual(400);
        expect(traces([read.raw, gone.raw])).toEqual([]);
      }
    }
    await s.untouched();
  });

  test("POST /conversations/send com o anexo do segredo", async () => {
    const s = await scenario();
    await s.rest("caio", "POST", "/conversations/send", { conversationId: s.conversationId, content: "segue", contentType: "file", attachments: [s.attachment.fileId] });
    const messages = await s.t.run((ctx) => ctx.db.query("messages").collect());
    expect(messages.flatMap((m) => m.attachments ?? []) as Id<"files">[]).toEqual([]);
  });
});

describe("gates", () => {
  test("módulo desligado: 403 em todas as rotas, para todas as chaves, sem citar item", async () => {
    const s = await scenario({ catalog: false });
    const routes: ["GET" | "POST", string, unknown?][] = [
      ["GET", "/catalog/items"], ["GET", `/catalog/items/get?code=${SECRET.code}`], ["GET", "/catalog/fields"],
      ["POST", "/catalog/items/create", { name: "X", priceCents: 1 }], ["POST", "/catalog/items/update", { code: SECRET.code, name: "X" }],
      ["POST", "/catalog/items/availability", { code: SECRET.code, availability: "unavailable" }], ["POST", "/catalog/items/upsert", { items: [{ name: "X", priceCents: 1 }] }],
      ["POST", "/catalog/items/archive", { code: SECRET.code }], ["POST", "/catalog/items/flag", { code: SECRET.code, reason: "price" }],
    ];
    for (const key of ["ana", "bia", "caio", "edu", "ia"] as KeyName[]) {
      for (const [method, route, body] of routes) {
        const answer = await s.rest(key, method, route, body);
        expect([key, route, answer.status]).toEqual([key, route, 403]);
        s.clean(answer.raw);
      }
    }
    await s.untouched();
  });
});

describe("MCP (estático)", () => {
  const dir = path.join(__dirname, "../mcp-server/src");
  const parse = (file: string) => ts.createSourceFile(file, readFileSync(path.join(dir, file), "utf8"), ts.ScriptTarget.Latest, true);

  test("toda chamada HTTP das tools do catálogo tem o caminho escrito por extenso sob /api/v1/catalog/", () => {
    const file = parse("tools/catalog.ts");
    const targets: string[] = [];
    (function visit(node: ts.Node) {
      if (ts.isCallExpression(node)) {
        const callee = node.expression.getText(file);
        expect(callee, "a tool fala só com o cliente da API").not.toMatch(/(^|\.)fetch$|axios|http\.request/);
        if (/^client\b/.test(callee)) {
          const first = node.arguments[0];
          expect(first && ts.isStringLiteral(first), `${callee}(${first?.getText(file)})`).toBe(true);
          targets.push((first as ts.StringLiteral).text);
        }
      }
      ts.forEachChild(node, visit);
    })(file);
    expect(targets.length).toBeGreaterThanOrEqual(9);
    expect(targets.filter((target) => !target.startsWith("/api/v1/catalog/"))).toEqual([]);
  });

  test("nenhuma outra tool do MCP chama rota do catálogo", () => {
    const others = readdirSync(path.join(dir, "tools")).filter((name) => name.endsWith(".ts") && name !== "catalog.ts");
    expect(others.length).toBeGreaterThan(5);
    expect(others.filter((name) => readFileSync(path.join(dir, "tools", name), "utf8").includes("/api/v1/catalog"))).toEqual([]);
  });
});
