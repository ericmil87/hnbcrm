// @vitest-environment node
/// <reference types="vite/client" />
/** Importação: quem só edita os próprios itens, e as colunas quantidade, quem vê e responsável. */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { ITEM_EDIT_DENIED, VISIBILITY_DENIED } from "./lib/catalogAccess";
import { parseCsv } from "./lib/csv";
import { suggestCatalogMapping, rowToProduct } from "./lib/catalogImport";
import { IMPORT_OWNER_DENIED } from "./lib/catalogImportOwner";
import { DEFAULT_PERMISSIONS, type CatalogLevel, type Role } from "./lib/permissions";
import schema from "./schema";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

let t: TestConvex<typeof schema>;
beforeEach(() => {
  vi.useFakeTimers();
  t = convexTest(schema, modules);
});
afterEach(() => vi.useRealTimers());

type Who = { userId: Id<"users">; memberId: Id<"teamMembers"> };
async function seed(rules: Record<string, unknown> = { enabled: true, allowTeam: true, allowAdmins: true }) {
  return await t.run(async (ctx) => {
    const at = { createdAt: 1, updatedAt: 1 };
    const organizationId = await ctx.db.insert("organizations", {
      name: "loja", slug: "loja", settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { catalog: true }, catalog: { memberItems: rules } }, ...at,
    });
    const member = async (name: string, role: Role, level?: CatalogLevel): Promise<Who> => {
      const userId = await ctx.db.insert("users", { email: `${name.replace(/\W/g, "")}@loja.test` });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId, name, role, type: "human", status: "active", ...(level ? { permissions: { ...DEFAULT_PERMISSIONS[role], catalog: level } } : {}), ...at,
      });
      return { userId, memberId };
    };
    return { organizationId, ana: await member("Ana Lima", "agent"), bia: await member("Bia", "agent"), edita: await member("Edu", "agent", "edit_all"), chefe: await member("Chefe", "admin") };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;
const as = (who: Who) => t.withIdentity({ subject: `${who.userId}|s1` });
const items = () => t.run((ctx) => ctx.db.query("catalogItems").collect());
const byCode = async (code: string) => (await items()).find((p) => p.code === code);
type Row = { name: string; priceCents?: number } & Record<string, unknown>;
const load = (s: Seed, who: Who, rows: Row[], args: Record<string, unknown> = {}) =>
  as(who).mutation(api.catalog.importProducts, {
    organizationId: s.organizationId, dryRun: false, products: rows.map((row) => ({ priceCents: 100, ...row })), ...args,
  } as never) as Promise<{ created: number; updated: number; unchanged: number; skipped: number; errors: { index: number; name: string; message: string }[]; diff: { fields: Record<string, number> } }>;
const add = (s: Seed, who: Who, code: string, args: Record<string, unknown> = {}) =>
  as(who).mutation(api.catalog.createProduct, { organizationId: s.organizationId, product: { code, name: code, priceCents: 100 }, ...args } as never) as Promise<Id<"catalogItems">>;

describe("quem só edita os próprios itens", () => {
  test("cria em nome próprio no nível padrão, atualiza os seus e desfaz a rodada", async () => {
    const s = await seed({ enabled: true, allowTeam: true, allowAdmins: true, defaultVisibility: "admins" });
    await add(s, s.ana, "MEU", { visibility: "team" });
    const org = { organizationId: s.organizationId };
    const runId = await as(s.ana).mutation(api.catalogImportRuns.startRun, org);
    const rows = [{ code: "NOVO", name: "Novo" }, { code: "TIME", name: "Time", visibility: "team", owner: "ana lima" }, { code: "MEU", name: "Mudou", quantity: 0 }];
    const preview = await load(s, s.ana, rows, { dryRun: true });
    const result = await load(s, s.ana, rows, { runId });
    expect({ ...preview, dryRun: false }).toEqual(result);
    expect(result).toMatchObject({ created: 2, updated: 1, errors: [] });
    expect(await byCode("NOVO")).toMatchObject({ ownerMemberId: s.ana.memberId, visibility: "admins", scopeKey: "admins" });
    expect(await byCode("TIME")).toMatchObject({ ownerMemberId: s.ana.memberId, visibility: "team" });
    expect(await byCode("MEU")).toMatchObject({ name: "Mudou", quantity: 0, availability: "unavailable", visibility: "team" });
    await as(s.ana).mutation(api.catalogImportRuns.finishRun, { ...org, runId, created: 2, updated: 1, missingChanged: 0 });
    expect(await as(s.ana).mutation(api.catalogImportRuns.undoRun, { ...org, runId })).toMatchObject({ done: true, reverted: 3, skipped: 0 });
    expect((await items()).map((p) => [p.code, p.name, p.quantity, p.availability])).toEqual([["MEU", "MEU", undefined, "available"]]);
  });

  test("linha que casa com item de outra pessoa ou da empresa é erro, mesmo visível, por código ou por nome, e nada muda", async () => {
    const s = await seed();
    await add(s, s.bia, "DABIA", { visibility: "team" });
    await add(s, s.bia, "SEGREDO", { visibility: "admins" });
    await add(s, s.chefe, "EMPRESA");
    await as(s.bia).mutation(api.catalog.createProduct, { organizationId: s.organizationId, product: { name: "Sala Azul", priceCents: 100 }, visibility: "team" });
    const before = await items();
    const rows = [
      { code: "DABIA", name: "Tomado", priceCents: 1 }, { code: "SEGREDO", name: "Tomado", priceCents: 1 }, { code: "EMPRESA", name: "Tomado", priceCents: 1 }, { name: "Sala Azul", priceCents: 1 },
    ];
    for (const options of [undefined, { duplicates: "skip" }]) {
      const result = await load(s, s.ana, rows, options ? { options } : {});
      expect(result).toMatchObject({ created: 0, updated: 0, skipped: 0 });
      expect(result.errors.map((e) => e.message)).toEqual([ITEM_EDIT_DENIED, "Este código já está em uso. Informe outro código.", ITEM_EDIT_DENIED, ITEM_EDIT_DENIED]);
    }
    expect(await items()).toEqual(before);
  });

  test("responsável: só o próprio nome; de colega, inexistente ou \"Empresa\", a mesma recusa", async () => {
    const s = await seed();
    const result = await load(s, s.ana, ["Bia", "Ninguém", "Empresa", "Bia@loja.test"].map((owner, i) => ({ code: `N${i}`, name: `N${i}`, owner })));
    expect(result.errors.map((e) => e.message)).toEqual(Array(4).fill(IMPORT_OWNER_DENIED));
    expect(await items()).toEqual([]);
    // Pela chamada inteira também não.
    await expect(load(s, s.ana, [{ name: "X" }], { ownerMemberId: s.bia.memberId })).rejects.toThrow();
    await expect(load(s, s.ana, [{ name: "X" }], { ownerMemberId: null })).rejects.toThrow();
  });

  test("nível que a organização não permite é erro da linha; sem nível nenhum, não importa", async () => {
    const s = await seed({ enabled: true, allowTeam: true });
    const result = await load(s, s.ana, [{ code: "A", name: "A", visibility: "admins" }, { code: "B", name: "B" }]);
    expect(result).toMatchObject({ created: 1, errors: [{ index: 0, message: VISIBILITY_DENIED }] });
    await t.run(async (ctx) => {
      const org = (await ctx.db.get(s.organizationId))!;
      await ctx.db.patch(org._id, { settings: { ...org.settings, catalog: { memberItems: { enabled: true } } } });
    });
    await expect(load(s, s.ana, [{ name: "C" }])).rejects.toThrow(/não tem permissão para importar/);
  });

  test("as rodadas de uma pessoa não apagam o desfazer da gestão", async () => {
    const s = await seed();
    const org = { organizationId: s.organizationId };
    const start = async (who: Who) => {
      const runId = await as(who).mutation(api.catalogImportRuns.startRun, org);
      await as(who).mutation(api.catalogImportRuns.finishRun, { ...org, runId, created: 0, updated: 0, missingChanged: 0 });
      vi.advanceTimersByTime(5);
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      return runId;
    };
    const boss = await start(s.chefe);
    for (let i = 0; i < 12; i++) await start(s.ana);
    expect(await t.run((ctx) => ctx.db.get(boss))).not.toBeNull();
    expect(await as(s.ana).query(api.catalogImportRuns.listRuns, org)).toHaveLength(10);
  });
});

describe("colunas novas para quem edita tudo", () => {
  test("responsável pelo nome, \"Empresa\" tira, vazio mantém; o nome de quem saiu não muda nada", async () => {
    const s = await seed();
    expect(await load(s, s.chefe, [{ code: "A", name: "A", owner: "ANA LIMA", visibility: "admins" }, { code: "B", name: "B" }])).toMatchObject({ created: 2, errors: [] });
    expect(await byCode("A")).toMatchObject({ ownerMemberId: s.ana.memberId, scopeKey: "admins" });
    expect(await byCode("B")).not.toHaveProperty("ownerMemberId");
    expect(await load(s, s.chefe, [{ code: "A", name: "A" }])).toMatchObject({ unchanged: 1 });
    expect((await load(s, s.chefe, [{ code: "A", name: "A", owner: "Bia", visibility: "team" }])).diff.fields).toEqual({ ownerMemberId: 1, visibility: 1 });
    expect(await byCode("A")).toMatchObject({ ownerMemberId: s.bia.memberId, scopeKey: "team" });
    await t.run((ctx) => ctx.db.patch(s.bia.memberId, { status: "inactive", removedAt: 5 }));
    expect(await load(s, s.chefe, [{ code: "A", name: "A", owner: "Bia" }])).toMatchObject({ unchanged: 1, errors: [] });
    expect((await load(s, s.chefe, [{ code: "B", name: "B", owner: "Bia" }])).errors[0].message).toBe('Não encontrei "Bia" na equipe');
    await load(s, s.chefe, [{ code: "A", name: "A", owner: "empresa" }]);
    expect(await byCode("A")).not.toHaveProperty("ownerMemberId");
  });

  test("dois com o mesmo nome: recusa a troca, aceita o que já está", async () => {
    const s = await seed();
    await t.run((ctx) => ctx.db.patch(s.bia.memberId, { name: "Ana  lima" }));
    await add(s, s.chefe, "A", { ownerMemberId: s.bia.memberId });
    expect(await load(s, s.chefe, [{ code: "A", name: "A", owner: "Ana Lima" }])).toMatchObject({ unchanged: 1 });
    expect((await load(s, s.chefe, [{ code: "B", name: "B", owner: "Ana Lima" }])).errors[0].message).toMatch(/mais de uma pessoa/);
  });

  test("quem edita tudo sem ser da gestão não esconde de si o item da empresa", async () => {
    const s = await seed();
    await add(s, s.chefe, "A");
    const result = await load(s, s.edita, [{ code: "A", name: "A", visibility: "admins" }, { code: "B", name: "B", visibility: "admins", owner: "Bia" }, { code: "C", name: "C", visibility: "admins", owner: "Edu" }]);
    expect(result.errors.map((e) => e.message)).toEqual([VISIBILITY_DENIED, VISIBILITY_DENIED]);
    expect(await byCode("C")).toMatchObject({ ownerMemberId: s.edita.memberId, visibility: "admins" });
  });

  test("quantidade: 0 deixa indisponível, voltar não reabre sozinho, `null` tira o controle, fora do limite é erro", async () => {
    const s = await seed();
    await load(s, s.chefe, [{ code: "A", name: "A", quantity: 3 }, { code: "Z", name: "Z", quantity: 0 }]);
    expect(await byCode("Z")).toMatchObject({ quantity: 0, availability: "unavailable" });
    const state = async () => (({ quantity, availability }) => [quantity, availability])((await byCode("A"))!);
    await load(s, s.chefe, [{ code: "A", name: "A", quantity: 0 }]);
    expect(await state()).toEqual([0, "unavailable"]);
    await load(s, s.chefe, [{ code: "A", name: "A", quantity: 4 }]);
    expect(await state()).toEqual([4, "unavailable"]);
    await load(s, s.chefe, [{ code: "A", name: "A", quantity: 5, availability: "available" }]);
    expect(await state()).toEqual([5, "available"]);
    await load(s, s.chefe, [{ code: "A", name: "A", quantity: null }]);
    expect(await state()).toEqual([undefined, "available"]);
    expect((await load(s, s.chefe, [{ code: "A", name: "A", quantity: 1_000_000 }])).errors).toHaveLength(1);
    // Fora dos campos escolhidos, nada das três muda.
    const only = { options: { updateFields: ["name"] } };
    expect(await load(s, s.chefe, [{ code: "A", name: "A", quantity: 0, visibility: "admins", owner: "Bia" }], only)).toMatchObject({ unchanged: 1 });
  });
});

test("exportar leva quantidade, quem vê e o nome do responsável (nunca o e-mail), e reimportar não muda nada", async () => {
  const s = await seed();
  const org = { organizationId: s.organizationId };
  await add(s, s.ana, "A", { quantity: 7, visibility: "admins" });
  await add(s, s.chefe, "B");
  const jobId = await as(s.chefe).mutation(api.catalogExport.createExport, { ...org, format: "csv" });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  const csv = await t.run(async (ctx) => await (await ctx.storage.get((await ctx.db.get(jobId))!.resultStorageId!))!.text());
  expect(csv).not.toContain("@");
  const parsed = parseCsv(csv);
  expect(parsed.rows.map((row) => [row["Código"], row["Quantidade"], row["Quem vê"], row["Responsável"]])).toEqual([["A", "7", "Gestão", "Ana Lima"], ["B", "", "Equipe", ""]]);
  const mapping = suggestCatalogMapping(parsed.headers);
  const rows = parsed.rows.map((row) => rowToProduct(row, mapping)).map((r) => (r.ok ? r.input : null)) as unknown as Row[];
  expect(await load(s, s.chefe, rows)).toMatchObject({ created: 0, updated: 0, unchanged: 2, errors: [] });
});
