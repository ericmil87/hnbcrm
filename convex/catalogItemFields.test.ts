/// <reference types="vite/client" />
/** Campos do ramo nos caminhos completos do item: cadastro, edição, importação, desfazer e exportação. */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

let t: TestConvex<typeof schema>;
beforeEach(() => {
  vi.useFakeTimers();
  t = convexTest(schema, modules);
});
afterEach(async () => {
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  vi.useRealTimers();
});

async function setup() {
  const { organizationId, adminId, agentId } = await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Loja", slug: "loja", settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { catalog: true } }, createdAt: now, updatedAt: now,
    });
    const member = async (role: "admin" | "agent") => {
      const userId = await ctx.db.insert("users", { email: `${role}@loja.test` });
      await ctx.db.insert("teamMembers", { organizationId, userId, name: role, role, type: "human", status: "active", createdAt: now, updatedAt: now });
      return userId;
    };
    return { organizationId, adminId: await member("admin"), agentId: await member("agent") };
  });
  const as = (id: string) => t.withIdentity({ subject: `${id}|s1` });
  const admin = as(adminId);
  const def = (label: string, type: "text" | "number" | "select", extra: { options?: string[]; required?: boolean } = {}) =>
    admin.mutation(api.catalogFields.createFieldDef, { organizationId, label, type, ...extra });
  await def("Quartos", "number");
  await def("Vista", "select", { options: ["Mar", "Serra"] });
  const antigoId = await def("Antigo", "text");
  const product = { code: "A1", name: "Sala Comercial", priceCents: 1000 };
  const read = async (code = "A1") =>
    (await t.run((ctx) => ctx.db.query("catalogItems").collect())).find((p) => p.code === code)!;
  const create = (fields?: Record<string, string | number | null>, code = "A1") =>
    admin.mutation(api.catalog.createProduct, { organizationId, product: { ...product, code }, ...(fields ? { fields } : {}) });
  const update = (productId: Id<"catalogItems">, fields?: Record<string, string | number | null>, who = admin) =>
    who.mutation(api.catalog.updateProduct, { organizationId, productId, product: { ...product, name: "Sala Nova" }, ...(fields ? { fields } : {}) });
  const importar = (
    rows: { code: string; priceCents?: number; fields?: Record<string, string | null> }[],
    extra: { dryRun?: boolean; runId?: Id<"catalogImportRuns">; updateFields?: ("price" | "fields")[] } = {},
  ) =>
    admin.mutation(api.catalog.importProducts, {
      organizationId,
      products: rows.map((r) => ({ name: "Sala Comercial", priceCents: 1000, ...r })),
      dryRun: extra.dryRun ?? false,
      ...(extra.runId ? { runId: extra.runId } : {}),
      ...(extra.updateFields ? { options: { updateFields: extra.updateFields } } : {}),
    });
  return { organizationId, admin, agent: as(agentId), def, antigoId, read, create, update, importar };
}

describe("cadastro e edição", () => {
  test("grava validado, mescla na edição, null apaga e a auditoria leva só o que mudou", async () => {
    const s = await setup();
    const id = await s.create({ quartos: "3", vista: "mar" });
    expect((await s.read()).fields).toEqual({ quartos: 3, vista: "Mar" });
    await s.update(id, { quartos: 4, vista: null });
    expect((await s.read()).fields).toEqual({ quartos: 4 });
    const audit = (await t.run((ctx) => ctx.db.query("auditLogs").collect())).find((l) => l.entityId === id && l.action === "update")!;
    expect(audit.changes).toMatchObject({ before: { fields: { quartos: 3, vista: "Mar" } }, after: { fields: { quartos: 4, vista: null } } });
    await s.update(id, { quartos: null });
    expect(await s.read()).not.toHaveProperty("fields");
  });

  test("tela antiga, sem `fields`, não perde valores nem é cobrada por obrigatório", async () => {
    const s = await setup();
    const id = await s.create({ quartos: 3 });
    await s.def("Matrícula", "text", { required: true });
    await s.update(id);
    expect(await s.read()).toMatchObject({ name: "Sala Nova", fields: { quartos: 3 } });
    await s.create(undefined, "B2");
    expect(await s.read("B2")).not.toHaveProperty("fields");
  });

  test("valor inválido, campo desconhecido, arquivado e obrigatório vazio recusam sem gravar nada", async () => {
    const s = await setup();
    await s.admin.mutation(api.catalogFields.archiveFieldDef, { organizationId: s.organizationId, fieldId: s.antigoId });
    const id = await s.create({ quartos: 3 });
    await expect(s.update(id, { quartos: "muitos" })).rejects.toThrow(/Quartos: informe um número/);
    await expect(s.update(id, { nada: "x" })).rejects.toThrow(/Campo desconhecido/);
    await expect(s.update(id, { antigo: "x" })).rejects.toThrow(/arquivado/);
    await s.def("Matrícula", "text", { required: true });
    await expect(s.update(id, { quartos: 5 })).rejects.toThrow(/Matrícula: preenchimento obrigatório/);
    await expect(s.create({ quartos: 5 }, "B2")).rejects.toThrow(/Matrícula: preenchimento obrigatório/);
    expect(await s.read()).toMatchObject({ name: "Sala Comercial", fields: { quartos: 3 } });
    expect(await s.read("B2")).toBeUndefined();
  });

  test("quem só vê o catálogo não grava campo pela edição", async () => {
    const s = await setup();
    const id = await s.create({ quartos: 3 });
    await expect(s.update(id, { quartos: 9 }, s.agent)).rejects.toThrow();
    expect((await s.read()).fields).toEqual({ quartos: 3 });
  });
});

describe("importação", () => {
  test("cria e atualiza; a prévia conta os campos sem gravar; valor igual não é mudança", async () => {
    const s = await setup();
    await s.create({ quartos: 3, vista: "Mar" });
    const rows: Parameters<typeof s.importar>[0] = [{ code: "A1", fields: { quartos: "4" } }, { code: "B2", fields: { vista: "serra" } }];
    const preview = await s.importar(rows, { dryRun: true });
    expect(preview).toMatchObject({ created: 1, updated: 1, errors: [] });
    expect(preview.diff.fields).toEqual({ fields: 1 });
    expect((await s.read()).fields).toEqual({ quartos: 3, vista: "Mar" });
    await s.importar(rows);
    expect((await s.read()).fields).toEqual({ quartos: 4, vista: "Mar" });
    expect((await s.read("B2")).fields).toEqual({ vista: "Serra" });
    expect(await s.importar(rows)).toMatchObject({ unchanged: 2, updated: 0 });
  });

  test("valor inválido recusa só a linha dele; obrigatório vazio não trava a planilha", async () => {
    const s = await setup();
    await s.def("Matrícula", "text", { required: true });
    const result = await s.importar([{ code: "A1", fields: { vista: "Lago" } }, { code: "B2", fields: { quartos: "2" } }]);
    expect(result).toMatchObject({ created: 1, errors: [{ index: 0, message: expect.stringMatching(/Vista: 'Lago' não é uma opção/) }] });
    expect(await s.read("A1")).toBeUndefined();
    expect((await s.read("B2")).fields).toEqual({ quartos: 2 });
  });

  test("fora de `updateFields`, os campos do item ficam como estão", async () => {
    const s = await setup();
    await s.create({ quartos: 3 });
    await s.importar([{ code: "A1", priceCents: 2000, fields: { quartos: "9" } }], { updateFields: ["price"] });
    expect(await s.read()).toMatchObject({ priceCents: 2000, fields: { quartos: 3 } });
    await s.importar([{ code: "A1", priceCents: 3000, fields: { quartos: "9" } }], { updateFields: ["fields"] });
    expect(await s.read()).toMatchObject({ priceCents: 2000, fields: { quartos: 9 } });
  });

  test("desfazer devolve os campos apagados e os trocados", async () => {
    const s = await setup();
    await s.create({ quartos: 3, vista: "Mar" });
    const org = { organizationId: s.organizationId };
    const runId = await s.admin.mutation(api.catalogImportRuns.startRun, org);
    await s.importar([{ code: "A1", fields: { quartos: "4", vista: null } }], { runId });
    expect((await s.read()).fields).toEqual({ quartos: 4 });
    await s.admin.mutation(api.catalogImportRuns.finishRun, { ...org, runId, created: 0, updated: 1, missingChanged: 0 });
    vi.advanceTimersByTime(5);
    expect(await s.admin.mutation(api.catalogImportRuns.undoRun, { ...org, runId })).toMatchObject({ done: true, reverted: 1 });
    expect((await s.read()).fields).toEqual({ quartos: 3, vista: "Mar" });
  });
});
